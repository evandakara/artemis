// GET /api/facilities: schools and health facilities from OpenStreetMap.

import { text, type ProxyResult } from './shared.js';

// Public Overpass instances. Both are asked at once and the first answer wins, so one
// busy server no longer leaves the Haze Shield empty.
// Overpass answers errors (bans, missing databases, overload) with HTTP 200, so a reply only
// counts when it is JSON with an `elements` array. Checked working mirrors, best first.
const OVERPASS_ENDPOINTS = [
  'https://overpass.openstreetmap.fr/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
const FACILITY_TTL_MS = 24 * 60 * 60 * 1000;
const FACILITY_LIMIT = 1500;
const FACILITY_MAX_SPAN_DEG = 3;
const facilityCache = new Map<string, { at: number; body: string }>();

interface OverpassEl {
  type: string;
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

/**
 * GET /api/facilities?south=..&west=..&north=..&east=..
 * Schools and health facilities from OpenStreetMap inside a bounding box. The box is
 * snapped outward to a 0.1° grid so nearby hotspots share one cached upstream query,
 * and a plain bbox query is far cheaper for Overpass than a long polygon.
 */
export async function handleFacilities(params: URLSearchParams): Promise<ProxyResult> {
  const [south, west, north, east] = ['south', 'west', 'north', 'east'].map((k) => Number(params.get(k)));
  if (![south, west, north, east].every(Number.isFinite) || south >= north || west >= east || south < -90 || north > 90 || west < -180 || east > 180) {
    return text(400, 'south, west, north and east must form a valid bounding box.');
  }
  if (north - south > FACILITY_MAX_SPAN_DEG || east - west > FACILITY_MAX_SPAN_DEG) {
    return text(400, `The bounding box may span at most ${FACILITY_MAX_SPAN_DEG}° in each direction.`);
  }
  const snap = (v: number, up: boolean) => ((up ? Math.ceil(v * 10) : Math.floor(v * 10)) / 10).toFixed(1);
  const key = [snap(south, false), snap(west, false), snap(north, true), snap(east, true)].join(',');
  const hit = facilityCache.get(key);
  if (hit && Date.now() - hit.at < FACILITY_TTL_MS) {
    return { status: 200, body: hit.body, contentType: 'application/json; charset=utf-8', cacheSeconds: 86400 };
  }

  const query = `[out:json][timeout:20][bbox:${key}];
(
  nwr["amenity"~"^(school|kindergarten|clinic|hospital|doctors)$"];
  nwr["healthcare"~"^(clinic|hospital|centre)$"];
);
out center tags ${FACILITY_LIMIT};`;

  const ask = async (endpoint: string) => {
    const response = await fetch(endpoint, {
      method: 'POST',
      body: new URLSearchParams({ data: query }),
      headers: { 'User-Agent': 'ArtemisFireApp/1.0' },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`Overpass ${response.status}`);
    let data: { elements?: OverpassEl[] };
    try {
      data = (await response.json()) as { elements?: OverpassEl[] };
    } catch {
      throw new Error('Overpass returned a non-JSON error page');
    }
    if (!Array.isArray(data.elements)) throw new Error('Overpass returned no elements');
    return data.elements.map((el) => ({
      type: el.type,
      id: el.id,
      lat: el.lat ?? el.center?.lat,
      lon: el.lon ?? el.center?.lon,
      tags: {
        amenity: el.tags?.amenity,
        healthcare: el.tags?.healthcare,
        name: el.tags?.name,
        'name:id': el.tags?.['name:id'],
        'name:en': el.tags?.['name:en'],
      },
    }));
  };

  try {
    const elements = await Promise.any(OVERPASS_ENDPOINTS.map(ask));
    const body = JSON.stringify({ elements });
    if (facilityCache.size > 200) facilityCache.clear();
    facilityCache.set(key, { at: Date.now(), body });
    return { status: 200, body, contentType: 'application/json; charset=utf-8', cacheSeconds: 86400 };
  } catch {
    return text(502, 'OpenStreetMap Overpass is busy. Try again in a minute.');
  }
}
