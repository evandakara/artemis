// POST /api/midtrans-charge and GET /api/midtrans-status: Midtrans Snap, SANDBOX only.
// Keys stay on the server. Only sandbox keys are accepted, so a production key pasted
// into .env by mistake can never move real money from this demo.

import { text, type Env, type ProxyResult } from './shared.js';

const SNAP_URL = 'https://app.sandbox.midtrans.com/snap/v1/transactions';
const STATUS_URL = 'https://api.sandbox.midtrans.com/v2';
const MIN_IDR = 10_000;
const MAX_IDR = 1_000_000_000;
const ORDER_ID = /^ARTEMIS-CSR-[A-Z0-9-]{6,40}$/;

const PROGRAMS: Record<string, string> = {
  prevention: 'Fire prevention pool',
  supplies: 'Village fire patrol supplies',
  haze: 'Haze response (masks, clinics)',
};

const json = (status: number, body: unknown): ProxyResult => ({
  status,
  body: JSON.stringify(body),
  contentType: 'application/json; charset=utf-8',
});

function keys(env: Env): { server: string; client: string } | ProxyResult {
  const server = env.MIDTRANS_SERVER_KEY?.trim();
  const client = env.MIDTRANS_CLIENT_KEY?.trim();
  if (!server || !client) {
    return text(500, 'MIDTRANS_SERVER_KEY and MIDTRANS_CLIENT_KEY are not configured on the server. Add the Sandbox keys to .env (local) or the Vercel environment variables.');
  }
  if (!server.startsWith('SB-Mid-server-') || !client.startsWith('SB-Mid-client-')) {
    return text(500, 'Only Midtrans Sandbox keys (SB-Mid-…) are accepted. This demo never takes real payments.');
  }
  return { server, client };
}

const basic = (serverKey: string) => `Basic ${btoa(`${serverKey}:`)}`;

/**
 * POST /api/midtrans-charge  { amount, program, companyName, email, regionId, regionName }
 * Creates a Snap transaction and returns the token the browser opens with snap.js.
 */
export async function handleMidtransCharge(_params: URLSearchParams, env: Env, body?: string): Promise<ProxyResult> {
  if (body === undefined) return text(405, 'Use POST.');
  const k = keys(env);
  if ('status' in k) return k;

  let input: Record<string, unknown>;
  try {
    input = JSON.parse(body) as Record<string, unknown>;
  } catch {
    return text(400, 'Body must be JSON.');
  }
  const amount = Number(input.amount);
  const program = String(input.program ?? '');
  const company = String(input.companyName ?? '').trim();
  const email = String(input.email ?? '').trim();
  const regionId = String(input.regionId ?? '').trim();
  const regionName = String(input.regionName ?? '').trim();

  if (!Number.isInteger(amount) || amount < MIN_IDR || amount > MAX_IDR) return text(400, `amount must be a whole number of rupiah between ${MIN_IDR.toLocaleString('en-US')} and ${MAX_IDR.toLocaleString('en-US')}.`);
  if (!PROGRAMS[program]) return text(400, 'Unknown CSR program.');
  if (company.length < 2 || company.length > 80) return text(400, 'Company name must be 2–80 characters.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 120) return text(400, 'A valid contact email is required.');
  if (!/^[a-z0-9-]{1,60}$/i.test(regionId) || regionName.length < 1 || regionName.length > 80) return text(400, 'A valid region is required.');

  const orderId = `ARTEMIS-CSR-${Date.now().toString(36).toUpperCase()}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
  const response = await fetch(SNAP_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: basic(k.server) },
    body: JSON.stringify({
      transaction_details: { order_id: orderId, gross_amount: amount },
      item_details: [{ id: program, price: amount, quantity: 1, name: `${PROGRAMS[program]} · ${regionName}`.slice(0, 50) }],
      customer_details: { first_name: company.slice(0, 50), email },
      custom_field1: regionId,
      custom_field2: program,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await response.json().catch(() => ({}))) as { token?: string; redirect_url?: string; error_messages?: string[] };
  if (!response.ok || !data.token) {
    return text(502, `Midtrans sandbox refused the transaction: ${data.error_messages?.join('; ') || response.status}`);
  }
  return json(200, { orderId, token: data.token, redirectUrl: data.redirect_url ?? null, clientKey: k.client, amount });
}

/**
 * GET /api/midtrans-status?order_id=ARTEMIS-CSR-…
 * Asks Midtrans for the real state of an order, so the page never trusts the browser's
 * "success" callback alone.
 */
export async function handleMidtransStatus(params: URLSearchParams, env: Env): Promise<ProxyResult> {
  const k = keys(env);
  if ('status' in k) return k;
  const orderId = params.get('order_id') ?? '';
  if (!ORDER_ID.test(orderId)) return text(400, 'order_id is not a valid ARTEMIS order.');

  const response = await fetch(`${STATUS_URL}/${orderId}/status`, {
    headers: { Accept: 'application/json', Authorization: basic(k.server) },
    signal: AbortSignal.timeout(15_000),
  });
  const d = (await response.json().catch(() => null)) as Record<string, string> | null;
  if (!d) return text(502, `Midtrans status returned ${response.status}.`);
  // Midtrans answers unknown orders with HTTP 200 and status_code "404" in the body.
  if (d.status_code === '404') return json(200, { orderId, state: 'unknown', status: 'not_found' });
  if (Number(d.status_code) >= 400) return text(502, `Midtrans sandbox said: ${d.status_message ?? d.status_code}`);

  const status = d.transaction_status ?? '';
  const paid = status === 'settlement' || (status === 'capture' && d.fraud_status === 'accept');
  const state = paid ? 'paid' : status === 'pending' ? 'pending' : ['deny', 'cancel', 'expire', 'failure'].includes(status) ? 'failed' : 'unknown';
  return json(200, {
    orderId,
    state,
    status,
    paymentType: d.payment_type ?? null,
    grossAmount: Number(d.gross_amount) || null,
    transactionTime: d.transaction_time ?? null,
  });
}
