import { handleMidtransCharge } from '../server/handlers/midtrans.js';
import { toResponse } from '../server/handlers/shared.js';

export async function POST(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  return toResponse(await handleMidtransCharge(params, process.env, (await request.text()).slice(0, 4000)));
}
