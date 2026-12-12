import { handleGlobe } from '../server/handlers/globe.js';
import { toResponse } from '../server/handlers/shared.js';

export async function GET(): Promise<Response> {
  return toResponse(await handleGlobe(process.env));
}
