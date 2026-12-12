import { text, type Env, type ProxyResult } from './shared.js';

/**
 * GET /api/news
 * Wildfire news from NewsData.io with the server-held key. Fixed query, so the
 * endpoint cannot be used as an open NewsData proxy. NEWSDATA_API_KEY is preferred;
 * the legacy VITE_NEWSDATA_API_KEY name is accepted server-side only.
 */
export async function handleNews(_params: URLSearchParams, env: Env): Promise<ProxyResult> {
  const key = env.NEWSDATA_API_KEY || env.VITE_NEWSDATA_API_KEY;
  if (!key) return text(500, 'NEWSDATA_API_KEY is not configured on the server. Add it to .env (local), Codespaces secrets, or the Vercel environment variables.');
  // English only, newest first, from NewsData's top-priority domains (its curated tier of
  // established outlets), with syndicated duplicates removed.
  const query = new URLSearchParams({
    apikey: key,
    qInTitle: 'wildfire OR "forest fire" OR bushfire OR "peat fire" OR "brush fire"',
    language: 'en',
    prioritydomain: 'top',
    removeduplicate: '1',
    size: '10',
  });
  const response = await fetch(`https://newsdata.io/api/1/latest?${query.toString()}`);
  const body = await response.text();
  return {
    status: response.status,
    body,
    contentType: 'application/json; charset=utf-8',
    cacheSeconds: response.ok ? 1800 : undefined,
  };
}
