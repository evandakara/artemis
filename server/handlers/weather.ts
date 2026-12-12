import { text, type Env, type ProxyResult } from './shared.js';

/**
 * GET /api/weather?lat=-0.5&lon=101.4
 * Proxies OpenWeatherMap current weather (metric) with the server-held key.
 */
export async function handleWeather(params: URLSearchParams, env: Env): Promise<ProxyResult> {
  const key = env.OPENWEATHER_API_KEY;
  if (!key) return text(500, 'OPENWEATHER_API_KEY is not configured on the server. Add it to .env (local), Codespaces secrets, or the Vercel environment variables.');

  const lat = Number(params.get('lat'));
  const lon = Number(params.get('lon'));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return text(400, 'lat and lon must be valid coordinates.');
  }

  const query = new URLSearchParams({
    lat: lat.toString(),
    lon: lon.toString(),
    appid: key,
    units: 'metric',
  });
  const response = await fetch(`https://api.openweathermap.org/data/2.5/weather?${query.toString()}`);
  const body = await response.text();
  return {
    status: response.status,
    body,
    contentType: 'application/json; charset=utf-8',
    cacheSeconds: response.ok ? 600 : undefined,
  };
}
