// Company CSR contributions made in this browser (Midtrans sandbox). The status shown is
// whatever Midtrans last reported for the order; nothing here is a financial record.
import { readLocal, writeLocal } from '@/lib/localStore';
import type { CsrProgram, PaymentState } from '@/data/midtransApi';

const KEY = 'artemis:csr:ledger';

export interface Contribution {
  orderId: string;
  at: string;
  amount: number;
  program: CsrProgram;
  companyName: string;
  email: string;
  regionId: string;
  regionName: string;
  lat: number;
  lng: number;
  place: string | null;
  state: PaymentState;
  paymentType: string | null;
  paidAt: string | null;
}

export const readLedger = (): Contribution[] => readLocal<Contribution[]>(KEY, []);

export function upsertContribution(c: Contribution): Contribution[] {
  const rest = readLedger().filter((x) => x.orderId !== c.orderId);
  const next = [c, ...rest].slice(0, 100);
  writeLocal(KEY, next);
  return next;
}

export const contributionsFor = (regionId: string) => readLedger().filter((c) => c.regionId === regionId);
