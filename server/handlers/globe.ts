// GET /api/globe: worldwide 24 h FIRMS summary for the landing page.

import { text, type Env, type ProxyResult } from './shared.js';
import { handleFirms } from './firms.js';

const GLOBE_TTL_MS = 15 * 60 * 1000;
const GLOBE_MAX_POINTS = 20_000;
const GLOBE_CELL_DEG = 0.3;
const GLOBE_PRODUCTS = [
  { product: 'MODIS_NRT', satellite: '' },
  { product: 'VIIRS_NOAA20_NRT', satellite: 'NOAA-20' },
  { product: 'VIIRS_NOAA21_NRT', satellite: 'NOAA-21' },
] as const;
const MODIS_SATELLITES: Record<string, string> = { T: 'Terra', A: 'Aqua', Terra: 'Terra', Aqua: 'Aqua' };
let globeCache: { at: number; body: string } | null = null;

/**
 * GET /api/globe
 * Compact worldwide summary of the last 24 h of FIRMS detections for the landing page:
 * per-satellite counts plus a thinned point set (strongest fire per ~0.3° cell). The
 * three world CSVs are tens of megabytes, so they are parsed here instead of in every
 * visitor's browser.
 */
export async function handleGlobe(env: Env): Promise<ProxyResult> {
  if (globeCache && Date.now() - globeCache.at < GLOBE_TTL_MS) {
    return { status: 200, body: globeCache.body, contentType: 'application/json; charset=utf-8', cacheSeconds: 900 };
  }
  const now = Date.now();
  const from = now - 24 * 60 * 60 * 1000;
  const date = new Date(from).toISOString().slice(0, 10);
  const results = await Promise.all(
    GLOBE_PRODUCTS.map((p) => handleFirms(new URLSearchParams({ product: p.product, area: 'world', days: '2', date }), env)),
  );
  const failed = results.find((r) => r.status !== 200);
  if (failed) return text(failed.status, failed.body.split(/\r?\n/)[0] || 'NASA FIRMS request failed.');

  const counts: Record<string, number> = { Terra: 0, Aqua: 0, 'NOAA-20': 0, 'NOAA-21': 0 };
  const cells = new Map<number, [number, number, number]>();
  results.forEach((result, i) => {
    const lines = result.body.split(/\r?\n/);
    const head = lines[0].split(',').map((h) => h.trim());
    const col = (name: string) => head.indexOf(name);
    const [iLat, iLng, iDate, iTime, iFrp, iSat] = ['latitude', 'longitude', 'acq_date', 'acq_time', 'frp', 'satellite'].map(col);
    if ([iLat, iLng, iDate, iTime, iFrp].some((c) => c < 0)) return;
    for (let r = 1; r < lines.length; r++) {
      const line = lines[r];
      if (!line) continue;
      const v = line.split(',');
      const time = (v[iTime] ?? '').padStart(4, '0');
      const at = Date.parse(`${v[iDate]}T${time.slice(0, 2)}:${time.slice(2, 4)}:00Z`);
      if (!(at > from && at <= now + 60 * 60 * 1000)) continue;
      const lat = Number(v[iLat]);
      const lng = Number(v[iLng]);
      const frp = Number(v[iFrp]);
      if (![lat, lng, frp].every(Number.isFinite)) continue;
      const satellite = GLOBE_PRODUCTS[i].satellite || MODIS_SATELLITES[(v[iSat] ?? '').trim()] || 'Terra';
      counts[satellite] = (counts[satellite] ?? 0) + 1;
      const key = Math.floor((lat + 90) / GLOBE_CELL_DEG) * 100_000 + Math.floor((lng + 180) / GLOBE_CELL_DEG);
      const prev = cells.get(key);
      if (!prev || frp > prev[2]) cells.set(key, [lat, lng, frp]);
    }
  });
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  if (total === 0) return text(502, 'NASA FIRMS returned no detections in the last 24 hours.');
  const points = [...cells.values()]
    .sort((a, b) => b[2] - a[2])
    .slice(0, GLOBE_MAX_POINTS)
    .map(([lat, lng, frp]) => [Math.round(lat * 100) / 100, Math.round(lng * 100) / 100, Math.round(frp * 10) / 10]);
  const body = JSON.stringify({ date, windowStart: new Date(from).toISOString(), windowEnd: new Date(now).toISOString(), total, counts, points });
  globeCache = { at: now, body };
  return { status: 200, body, contentType: 'application/json; charset=utf-8', cacheSeconds: 900 };
}
