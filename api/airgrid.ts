import { handleAirGrid } from '../server/handlers/airgrid.js';
import { toResponse } from '../server/handlers/shared.js';

export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  return toResponse(await handleAirGrid(params));
}
