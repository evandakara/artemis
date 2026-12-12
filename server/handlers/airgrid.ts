// GET /api/airgrid: AQI grid for the map heatmap (Open-Meteo).

import { text, type ProxyResult } from './shared.js';

const AIRGRID_TTL_MS = 30 * 60 * 1000;
// Open-Meteo bills one call per location (free tier: 600 per minute), so keep the grid small.
const AIRGRID_N = 8;
const STEPS = [0.5, 1, 2, 5, 10, 20, 45];
const airGridCache = new Map<string, { at: number; body: string }>();

/**
 * GET /api/airgrid?south=..&west=..&north=..&east=..
 * An 8×8 grid of current US AQI over a bounding box for the map's AQI heatmap, from the
 * Open-Meteo Air Quality API (CAMS model, no key needed).  The box is snapped outward to a coarse lattice (a third of the view or so) so
 * panning a little reuses the cached grid. Values run row-major from the north-west corner.
 */
export async function handleAirGrid(params: URLSearchParams): Promise<ProxyResult> {
  const [south, west, north, east] = ['south', 'west', 'north', 'east'].map((k) => Number(params.get(k)));
  if (![south, west, north, east].every(Number.isFinite) || south >= north || west >= east || south < -90 || north > 90 || west < -180 || east > 180) {
    return text(400, 'south, west, north and east must form a valid bounding box.');
  }
  const span = Math.max(north - south, east - west);
  const step = STEPS.find((v) => v >= span / 3) ?? 45;
  const snapDown = (v: number) => Math.floor(v / step) * step;
  const snapUp = (v: number) => Math.ceil(v / step) * step;
  // The map client already snaps its view (src/lib/aqiOverlay.ts). Keep such a box as is, so
  // snapping twice does not widen it and every client asks for the same CDN-cacheable URL.
  // The upstream cost is the same 8×8 points whatever the box, so trusting it is safe.
  const aligned = STEPS.some((v) => span <= 5 * v && [south, west, north, east].every((b) => Math.abs(b / v - Math.round(b / v)) < 1e-9));
  const box = aligned
    ? { south, west, north, east }
    : { south: Math.max(-90, snapDown(south)), west: Math.max(-180, snapDown(west)), north: Math.min(90, snapUp(north)), east: Math.min(180, snapUp(east)) };
  const key = `${box.south},${box.west},${box.north},${box.east}`;
  const hit = airGridCache.get(key);
  if (hit && Date.now() - hit.at < AIRGRID_TTL_MS) {
    return { status: 200, body: hit.body, contentType: 'application/json; charset=utf-8', cacheSeconds: 1800 };
  }

  const lats: number[] = [];
  const lngs: number[] = [];
  for (let r = 0; r < AIRGRID_N; r++) {
    for (let c = 0; c < AIRGRID_N; c++) {
      lats.push(Number((box.north - ((box.north - box.south) * r) / (AIRGRID_N - 1)).toFixed(3)));
      lngs.push(Number((box.west + ((box.east - box.west) * c) / (AIRGRID_N - 1)).toFixed(3)));
    }
  }
  const query = new URLSearchParams({ latitude: lats.join(','), longitude: lngs.join(','), current: 'us_aqi' });
  const response = await fetch(`https://air-quality-api.open-meteo.com/v1/air-quality?${query.toString()}`, { signal: AbortSignal.timeout(15_000) });
  if (response.status === 429) return text(429, 'The air quality service is rate-limited right now. Try again in a minute.');
  if (!response.ok) return text(502, `Open-Meteo air quality returned ${response.status}.`);
  const data = (await response.json()) as { current?: { us_aqi?: number | null; time?: string } }[];
  if (!Array.isArray(data) || data.length !== lats.length) return text(502, 'Open-Meteo returned an unexpected air quality response.');
  const values = data.map((d) => (typeof d.current?.us_aqi === 'number' ? d.current.us_aqi : null));
  if (values.every((v) => v === null)) return text(502, 'No air quality data for this area.');
  const body = JSON.stringify({ ...box, rows: AIRGRID_N, cols: AIRGRID_N, values, time: data[0]?.current?.time ?? null });
  if (airGridCache.size > 200) airGridCache.clear();
  airGridCache.set(key, { at: Date.now(), body });
  return { status: 200, body, contentType: 'application/json; charset=utf-8', cacheSeconds: 1800 };
}
