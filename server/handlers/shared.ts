// Shared helpers for the server-side route handlers in server/handlers/. Used by the
// Vercel functions in /api and the Vite dev middleware in vite.config.ts.
// API keys are read in the route files and never reach the browser.

export interface ProxyResult {
  status: number;
  body: string;
  contentType: string;
  cacheSeconds?: number;
}

export type Env = Record<string, string | undefined>;

export const text = (status: number, body: string): ProxyResult => ({
  status,
  body,
  contentType: 'text/plain; charset=utf-8',
});

export function toResponse(result: ProxyResult): Response {
  const headers: Record<string, string> = { 'Content-Type': result.contentType };
  if (result.cacheSeconds) {
    headers['Cache-Control'] = `public, s-maxage=${result.cacheSeconds}, stale-while-revalidate=${result.cacheSeconds}`;
  }
  return new Response(result.body, { status: result.status, headers });
}
