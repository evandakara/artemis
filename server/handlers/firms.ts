// GET /api/firms: NASA FIRMS Area API proxy.

import { text, type Env, type ProxyResult } from './shared.js';

const FIRMS_PRODUCTS = new Set([
  'MODIS_NRT',
  'MODIS_SP',
  'VIIRS_NOAA20_NRT',
  'VIIRS_NOAA20_SP',
  'VIIRS_NOAA21_NRT',
  'VIIRS_NOAA21_SP',
  'VIIRS_SNPP_SP',
]);

const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);
const isArea = (value: string) =>
  value === 'world' || /^-?\d+(\.\d+)?(,-?\d+(\.\d+)?){3}$/.test(value);

/**
 * GET /api/firms?product=VIIRS_NOAA21_NRT&area=world&days=5&date=2026-11-14
 * Proxies the NASA FIRMS Area API (CSV) with the server-held MAP_KEY.
 */
export async function handleFirms(params: URLSearchParams, env: Env): Promise<ProxyResult> {
  const key = env.FIRMS_API_KEY;
  if (!key) return text(500, 'FIRMS_API_KEY is not configured on the server. Add it to .env (local), Codespaces secrets, or the Vercel environment variables.');

  const product = params.get('product') ?? '';
  const area = params.get('area') ?? 'world';
  const days = Number(params.get('days') ?? '1');
  const date = params.get('date') ?? '';

  if (!FIRMS_PRODUCTS.has(product)) return text(400, `Unsupported FIRMS product: ${product}`);
  if (!isArea(area)) return text(400, 'area must be "world" or "west,south,east,north".');
  if (!Number.isInteger(days) || days < 1 || days > 5) return text(400, 'days must be 1–5.');
  if (date && !isDate(date)) return text(400, 'date must be YYYY-MM-DD.');

  // FIRMS limits transactions per MAP_KEY. Identical requests within 15 min share
  // one upstream call (the landing telemetry and the dashboard ask for the same data).
  const cacheKey = `${product}|${area}|${days}|${date}`;
  const hit = firmsCache.get(cacheKey);
  if (hit && Date.now() - hit.at < FIRMS_TTL_MS) {
    return { status: 200, body: hit.body, contentType: 'text/csv; charset=utf-8', cacheSeconds: 900 };
  }
  const url = `https://firms.modaps.eosdis.nasa.gov/api/area/csv/${encodeURIComponent(key)}/${product}/${area}/${days}${date ? `/${date}` : ''}`;
  const response = await fetch(url);
  const body = await response.text();
  if (response.ok) {
    if (firmsCache.size > 20) firmsCache.clear();
    firmsCache.set(cacheKey, { at: Date.now(), body });
  }
  return {
    status: response.status,
    body,
    contentType: 'text/csv; charset=utf-8',
    cacheSeconds: response.ok ? 900 : undefined,
  };
}

const FIRMS_TTL_MS = 15 * 60 * 1000;
const firmsCache = new Map<string, { at: number; body: string }>();
