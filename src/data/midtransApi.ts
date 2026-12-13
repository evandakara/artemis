// Midtrans Snap (SANDBOX) from the browser. The server creates the transaction and checks
// its real status (server/handlers/midtrans.ts); this file only opens the payment popup.

export type CsrProgram = 'prevention' | 'supplies' | 'haze';

export const CSR_PROGRAMS: { id: CsrProgram; label: string; blurb: string }[] = [
  { id: 'prevention', label: 'Fire prevention pool', blurb: 'Canal blocking and community patrols before the fire season peaks.' },
  { id: 'supplies', label: 'Village fire patrol supplies', blurb: 'Fuel, pump parts and tools for the nearest Masyarakat Peduli Api team.' },
  { id: 'haze', label: 'Haze response', blurb: 'N95 masks and air filters for schools and clinics downwind.' },
];

export const programLabel = (id: CsrProgram) => CSR_PROGRAMS.find((p) => p.id === id)?.label ?? id;

export interface ChargeRequest {
  amount: number;
  program: CsrProgram;
  companyName: string;
  email: string;
  regionId: string;
  regionName: string;
}

export interface ChargeResponse {
  orderId: string;
  token: string;
  redirectUrl: string | null;
  clientKey: string;
  amount: number;
}

export type PaymentState = 'paid' | 'pending' | 'failed' | 'unknown';

export interface PaymentStatus {
  orderId: string;
  state: PaymentState;
  status: string;
  paymentType: string | null;
  grossAmount: number | null;
  transactionTime: string | null;
}

async function failure(response: Response, fallback: string): Promise<Error> {
  const message = (await response.text().catch(() => '')).trim();
  return new Error(message && message.length < 300 ? message : `${fallback} (${response.status}).`);
}

export async function createCharge(request: ChargeRequest): Promise<ChargeResponse> {
  const response = await fetch('/api/midtrans-charge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (!response.ok) throw await failure(response, 'Could not start the payment');
  return (await response.json()) as ChargeResponse;
}

export async function fetchPaymentStatus(orderId: string): Promise<PaymentStatus> {
  const response = await fetch(`/api/midtrans-status?${new URLSearchParams({ order_id: orderId })}`);
  if (!response.ok) throw await failure(response, 'Could not check the payment');
  return (await response.json()) as PaymentStatus;
}

interface SnapCallbacks {
  onSuccess?: () => void;
  onPending?: () => void;
  onError?: () => void;
  onClose?: () => void;
}

declare global {
  interface Window {
    snap?: { pay: (token: string, callbacks: SnapCallbacks) => void };
  }
}

const SNAP_SRC = 'https://app.sandbox.midtrans.com/snap/snap.js';
let snapLoading: Promise<void> | null = null;

function loadSnap(clientKey: string): Promise<void> {
  if (window.snap) return Promise.resolve();
  snapLoading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SNAP_SRC;
    script.async = true;
    script.setAttribute('data-client-key', clientKey);
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      snapLoading = null;
      reject(new Error('Could not load the Midtrans payment window. Check your connection and try again.'));
    };
    document.head.appendChild(script);
  });
  return snapLoading;
}

export type SnapOutcome = 'success' | 'pending' | 'error' | 'closed';

/** Opens the Midtrans popup for a transaction token and resolves when the user is done with it. */
export async function payWithSnap(token: string, clientKey: string): Promise<SnapOutcome> {
  await loadSnap(clientKey);
  const snap = window.snap;
  if (!snap) throw new Error('The Midtrans payment window is unavailable.');
  return new Promise<SnapOutcome>((resolve) => {
    snap.pay(token, {
      onSuccess: () => resolve('success'),
      onPending: () => resolve('pending'),
      onError: () => resolve('error'),
      onClose: () => resolve('closed'),
    });
  });
}
