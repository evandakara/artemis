// Schools and health facilities from OpenStreetMap, fetched through our /api/facilities
// proxy (server/handlers.ts). The proxy runs a cheap bounding-box query against two
// Overpass servers at once and caches the answer, so a hotspot with a long smoke cone
// no longer sends one huge polygon query to a single public server from the browser.
import { CONE_HALF_ANGLE_DEG, destination, type HazeConeGeometry } from '@/lib/hazeCone';

export type FacilityKind = 'school' | 'health';

export interface Facility {
  id: string;
  name: string;
  kind: FacilityKind;
  /** OSM tag value, e.g. school, kindergarten, clinic, hospital. */
  type: string;
  lat: number;
  lng: number;
}

interface OverpassElement {
  type: string;
  id: number;
  lat?: number;
  lon?: number;
  tags?: Record<string, string>;
}

export const FACILITY_LIMIT = 1500;
/** Facilities are looked up this far downwind at most; the nearest ones matter for an alert. */
export const FACILITY_REACH_KM = 100;
const REQUEST_TIMEOUT_MS = 20_000;
const cache = new Map<string, Promise<Facility[]>>();

/** Bounding box [south, west, north, east] of the cone out to FACILITY_REACH_KM. */
export function coneLookupBounds(cone: HazeConeGeometry): [number, number, number, number] {
  const reach = Math.min(cone.bands[cone.bands.length - 1].toKm, FACILITY_REACH_KM);
  const pts = [cone.origin];
  for (let a = -CONE_HALF_ANGLE_DEG; a <= CONE_HALF_ANGLE_DEG; a += 5) pts.push(destination(cone.origin, cone.bearingDeg + a, reach));
  const lats = pts.map((p) => p[0]);
  const lngs = pts.map((p) => p[1]);
  return [Math.min(...lats), Math.min(...lngs), Math.max(...lats), Math.max(...lngs)];
}

export function fetchFacilitiesInCone(cone: HazeConeGeometry): Promise<Facility[]> {
  const [south, west, north, east] = coneLookupBounds(cone);
  const params = new URLSearchParams({ south: south.toFixed(3), west: west.toFixed(3), north: north.toFixed(3), east: east.toFixed(3) });
  const key = params.toString();
  const hit = cache.get(key);
  if (hit) return hit;
  const request = fetch(`/api/facilities?${key}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
    .then(async (response) => {
      if (!response.ok) throw new Error(response.status === 502 ? 'OpenStreetMap is busy. Try again in a minute.' : `Facility lookup failed (${response.status}).`);
      const data = (await response.json()) as { elements?: OverpassElement[] };
      const seen = new Set<string>();
      return (data.elements ?? []).flatMap((el): Facility[] => {
        const { lat, lon: lng } = el;
        const tags = el.tags ?? {};
        if (lat === undefined || lng === undefined) return [];
        const type = tags.amenity ?? tags.healthcare ?? 'facility';
        const kind: FacilityKind = type === 'school' || type === 'kindergarten' ? 'school' : 'health';
        const name = tags.name ?? tags['name:id'] ?? tags['name:en'] ?? '';
        const dedupe = `${kind}:${name}:${lat.toFixed(3)}:${lng.toFixed(3)}`;
        if (seen.has(dedupe)) return [];
        seen.add(dedupe);
        return [{ id: `${el.type}/${el.id}`, name: name || `Unnamed ${type}`, kind, type, lat, lng }];
      });
    })
    .catch((error: unknown) => {
      cache.delete(key);
      throw error instanceof Error && error.name === 'TimeoutError' ? new Error('OpenStreetMap took too long to answer.') : error;
    });
  cache.set(key, request);
  return request;
}
