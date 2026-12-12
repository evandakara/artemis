// GET /api/air: OpenWeatherMap air pollution at a point.

import { text, type Env, type ProxyResult } from './shared.js';

const AIR_TTL_MS = 30 * 60 * 1000;
const airCache = new Map<string, { at: number; body: string }>();

/**
 * GET /api/air?lat=-0.5&lon=101.4
 * Proxies the OpenWeatherMap Air Pollution API (same key as /api/weather). Coordinates
 * are rounded to 0.1° (~11 km, the model's resolution) so nearby clicks share one call.
 */
export async function handleAir(params: URLSearchParams, env: Env): Promise<ProxyResult> {
  const key = env.OPENWEATHER_API_KEY;
  if (!key) return text(500, 'OPENWEATHER_API_KEY is not configured on the server. Add it to .env (local), Codespaces secrets, or the Vercel environment variables.');
  const lat = Number(params.get('lat'));
  const lon = Number(params.get('lon'));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return text(400, 'lat and lon must be valid coordinates.');
  }
  const cacheKey = `${lat.toFixed(1)},${lon.toFixed(1)}`;
  const hit = airCache.get(cacheKey);
  if (hit && Date.now() - hit.at < AIR_TTL_MS) {
    return { status: 200, body: hit.body, contentType: 'application/json; charset=utf-8', cacheSeconds: 1800 };
  }
  const query = new URLSearchParams({ lat: lat.toFixed(1), lon: lon.toFixed(1), appid: key });
  const response = await fetch(`https://api.openweathermap.org/data/2.5/air_pollution?${query.toString()}`, { signal: AbortSignal.timeout(10_000) });
  const body = await response.text();
  if (response.ok) {
    if (airCache.size > 500) airCache.clear();
    airCache.set(cacheKey, { at: Date.now(), body });
  }
  return { status: response.status, body, contentType: 'application/json; charset=utf-8', cacheSeconds: response.ok ? 1800 : undefined };
}
