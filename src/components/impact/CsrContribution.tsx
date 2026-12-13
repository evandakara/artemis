import { useMemo, useState } from 'react';
import { Award, Check, CircleAlert, LoaderCircle, RefreshCw } from 'lucide-react';

import { CSR_PROGRAMS, createCharge, fetchPaymentStatus, payWithSnap, programLabel, type CsrProgram, type PaymentStatus } from '@/data/midtransApi';
import { contributionsFor, upsertContribution, type Contribution } from '@/lib/csrLedger';
import { csrCertificateHtml, type CsrFireContext } from '@/lib/csrReport';
import { readLocal, writeLocal } from '@/lib/localStore';
import { cn } from '@/lib/utils';
import type { HubContext } from './hubContext';
import { btnGhost, btnPrimary, SimTag, SubHead } from './shared';

const idr = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 });
const PRESETS = [5_000_000, 10_000_000, 50_000_000];
/** Midtrans hides QRIS above this amount, and e-wallets above Rp20 juta; cards and bank transfer stay. */
const QRIS_LIMIT = 10_000_000;
const MIN_AMOUNT = 100_000;
const MAX_AMOUNT = 1_000_000_000;
const PROFILE_KEY = 'artemis:csr:profile';

const field =
  'mt-1 w-full rounded-[4px] border border-white/[0.14] bg-[#0b0b0b] px-2.5 py-2 text-[13px] text-white placeholder:text-white/35 focus:border-accent-400/60 focus:outline-none';
const label = 'block font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-white/60';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Fire context for the certificate, from what the Impact Hub already loaded. */
function fireContext(ctx: HubContext): CsrFireContext {
  const medians = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, v: ctx.baseline?.[String(i + 1)]?.median ?? 0 }));
  return {
    archiveCovered: ctx.archive === 'covered',
    month: ctx.month,
    z: ctx.monthRecord?.z ?? null,
    pct: ctx.monthRecord?.pct ?? null,
    peakMonths: medians.filter((m) => m.v > 0).sort((a, b) => b.v - a.v).slice(0, 3).map((m) => m.month),
    sameMonthSeries: ctx.months
      .filter((m) => m.month === ctx.month.month && m.year >= 2001 && m.year <= 2025 && m.z !== null)
      .map((m) => ({ year: m.year, z: m.z as number })),
  };
}

function Badge({ state }: { state: Contribution['state'] }) {
  const tone =
    state === 'paid' ? 'border-[#6ee7b7]/35 bg-[#6ee7b7]/10 text-[#6ee7b7]' : state === 'pending' ? 'border-accent-400/40 bg-accent-500/10 text-accent-200' : 'border-[#fca5a5]/35 bg-[#fca5a5]/10 text-[#fca5a5]';
  return <span className={cn('rounded-[3px] border px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.1em]', tone)}>{state === 'unknown' ? 'not paid' : state}</span>;
}

/**
 * Company CSR contribution paid through Midtrans Snap in sandbox mode. The browser callback
 * is never trusted: every outcome is confirmed against Midtrans through /api/midtrans-status.
 */
export function CsrContribution({ ctx, onPaid }: { ctx: HubContext; onPaid: (c: Contribution) => void }) {
  const saved = useMemo(() => readLocal<{ companyName: string; email: string }>(PROFILE_KEY, { companyName: '', email: '' }), []);
  const [companyName, setCompanyName] = useState(saved.companyName);
  const [email, setEmail] = useState(saved.email);
  const [program, setProgram] = useState<CsrProgram>('prevention');
  const [amount, setAmount] = useState(PRESETS[1]); // Rp10 juta: still inside the QRIS limit
  const [custom, setCustom] = useState('');
  const [busy, setBusy] = useState<null | 'starting' | 'paying' | 'verifying'>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [history, setHistory] = useState(() => contributionsFor(ctx.calendarRegion.id));

  const regionId = ctx.calendarRegion.id;
  const refreshHistory = () => setHistory(contributionsFor(regionId));
  const chosen = custom.trim() ? Number(custom.replace(/\D/g, '')) : amount;
  const amountOk = Number.isInteger(chosen) && chosen >= MIN_AMOUNT && chosen <= MAX_AMOUNT;
  const nameOk = companyName.trim().length >= 2;
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim());
  const formOk = nameOk && emailOk && amountOk;
  const missing = [!nameOk && 'company name', !emailOk && 'a valid contact email', !amountOk && 'an amount'].filter(Boolean) as string[];

  const record = (base: Omit<Contribution, 'state' | 'paymentType' | 'paidAt'>, status: PaymentStatus): Contribution => {
    const c: Contribution = {
      ...base,
      state: status.state,
      paymentType: status.paymentType,
      paidAt: status.state === 'paid' ? status.transactionTime ?? new Date().toISOString() : null,
    };
    upsertContribution(c);
    refreshHistory();
    if (c.state === 'paid') onPaid(c);
    return c;
  };

  /** Midtrans can take a moment to settle after the popup reports success, so ask a few times. */
  const verify = async (orderId: string, expectSettled: boolean): Promise<PaymentStatus> => {
    let status = await fetchPaymentStatus(orderId);
    for (let i = 0; i < 4 && expectSettled && status.state !== 'paid' && status.state !== 'failed'; i++) {
      await sleep(1500);
      status = await fetchPaymentStatus(orderId);
    }
    return status;
  };

  const pay = async () => {
    if (!formOk || busy) return;
    setError(null);
    setNotice(null);
    writeLocal(PROFILE_KEY, { companyName: companyName.trim(), email: email.trim() });
    try {
      setBusy('starting');
      const charge = await createCharge({ amount: chosen, program, companyName: companyName.trim(), email: email.trim(), regionId, regionName: ctx.calendarRegion.name });
      const base = {
        orderId: charge.orderId,
        at: new Date().toISOString(),
        amount: charge.amount,
        program,
        companyName: companyName.trim(),
        email: email.trim(),
        regionId,
        regionName: ctx.calendarRegion.name,
        lat: ctx.target.lat,
        lng: ctx.target.lng,
        place: ctx.place,
      };
      setBusy('paying');
      const outcome = await payWithSnap(charge.token, charge.clientKey);
      setBusy('verifying');
      const status = await verify(charge.orderId, outcome === 'success');
      if (status.state === 'unknown' && (outcome === 'closed' || outcome === 'error')) {
        setNotice('The payment window was closed before paying. Nothing was charged.');
        return;
      }
      const c = record(base, status);
      setNotice(
        c.state === 'paid'
          ? `Payment confirmed by Midtrans. ${idr.format(c.amount)} recorded for ${c.regionName}.`
          : c.state === 'pending'
            ? 'Payment started and waiting to be completed. Use "Check status" once you have paid.'
            : 'Midtrans reports this payment as not completed.',
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The payment could not be completed.');
    } finally {
      setBusy(null);
    }
  };

  const recheck = async (c: Contribution) => {
    setError(null);
    try {
      const status = await fetchPaymentStatus(c.orderId);
      const { state, paymentType, paidAt, ...base } = c;
      void state; void paymentType; void paidAt;
      record(base, status);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not check the payment.');
    }
  };

  const certificate = (c: Contribution) => {
    const win = window.open('', '_blank');
    if (!win) {
      setError('Allow pop-ups for this site to open the certificate.');
      return;
    }
    win.document.write(csrCertificateHtml(c, fireContext(ctx)));
    win.document.close();
  };

  return (
    <div>
      <SubHead
        right={
          <SimTag
            kind="Demo"
            info="Payments run on Midtrans Sandbox with test credentials. No real money moves, nothing is delivered to a programme, and only sandbox keys are accepted by the server. Contributions are listed from this browser only."
          />
        }
      >
        Company CSR contribution
      </SubHead>

      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <label className={label}>
          Company
          <input className={field} value={companyName} onChange={(e) => setCompanyName(e.target.value)} placeholder="PT Contoh Lestari" maxLength={80} autoComplete="organization" />
        </label>
        <label className={label}>
          Contact email
          <input className={field} aria-invalid={!!email && !emailOk} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="csr@company.co.id" maxLength={120} autoComplete="email" />
        </label>
      </div>

      <fieldset className="mt-2.5">
        <legend className={label}>Programme</legend>
        <div className="mt-1 grid gap-1">
          {CSR_PROGRAMS.map((p) => (
            <label key={p.id} className={cn('cursor-pointer rounded-[4px] border px-2.5 py-1.5 text-[12px] transition-colors', program === p.id ? 'border-accent-400/60 bg-accent-500/10 text-white' : 'border-white/[0.1] text-white/65 hover:text-white/85')}>
              <input type="radio" name="csr-program" className="sr-only" checked={program === p.id} onChange={() => setProgram(p.id)} />
              <span className="font-semibold">{p.label}</span>
              <span className="mt-0.5 block text-[11px] leading-4 text-white/50">{p.blurb}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="mt-2.5">
        <span className={label}>Amount</span>
        <div className="mt-1 grid grid-cols-3 gap-1.5" role="group" aria-label="Amount">
          {PRESETS.map((p) => (
            <button key={p} type="button" aria-pressed={!custom.trim() && amount === p} onClick={() => { setAmount(p); setCustom(''); }} className={cn(btnGhost, 'px-1.5 normal-case tracking-normal', !custom.trim() && amount === p && 'border-accent-400/60 bg-accent-500/10 text-accent-200')}>
              {idr.format(p).replace(/\s/g, ' ')}
            </button>
          ))}
        </div>
        <input
          className={field}
          inputMode="numeric"
          value={custom ? Number(custom.replace(/\D/g, '') || 0).toLocaleString('id-ID') : ''}
          onChange={(e) => setCustom(e.target.value.replace(/\D/g, ''))}
          placeholder={`Or enter another amount in IDR (${MIN_AMOUNT.toLocaleString('id-ID')} to ${MAX_AMOUNT.toLocaleString('id-ID')})`}
          aria-label="Custom amount in rupiah"
        />
        {amountOk && chosen > QRIS_LIMIT && (
          <p className="mt-1 text-[11px] leading-4 text-white/50">
            Above {idr.format(QRIS_LIMIT)} Midtrans hides QRIS{chosen > 20_000_000 ? ' and e-wallets' : ''}. Credit/debit card and bank transfer are still offered.
          </p>
        )}
        {custom.trim() && !amountOk && <p className="mt-1 text-[11px] text-[#fca5a5]">Enter between {idr.format(MIN_AMOUNT)} and {idr.format(MAX_AMOUNT)}.</p>}
      </div>

      <button type="button" className={cn(btnPrimary, 'cta-glow mt-3 w-full py-2.5')} disabled={!formOk || !!busy} onClick={pay}>
        {busy ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : null}
        {busy === 'starting' ? 'Creating order…' : busy === 'paying' ? 'Waiting for payment…' : busy === 'verifying' ? 'Confirming with Midtrans…' : `Pay ${amountOk ? idr.format(chosen) : ''} with Midtrans`}
      </button>
      {missing.length > 0 && !busy && (
        <p className="mt-1.5 text-[11px] leading-4 text-accent-200" role="status">
          To enable payment, enter {missing.join(' and ')} above.
        </p>
      )}
      <p className="mt-1.5 text-[11px] leading-4 text-white/50">
        In the payment window choose <strong className="font-medium text-white/70">Credit/debit card</strong> and use test card: <span className="font-mono text-white/70">4811 1111 1111 1114</span>, any future expiry, CVV <span className="font-mono text-white/70">123</span>, OTP <span className="font-mono text-white/70">112233</span>.
      </p>

      {error && (
        <p role="alert" className="msg-in mt-2 flex items-start gap-1.5 text-[12px] leading-5 text-[#fca5a5]">
          <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
        </p>
      )}
      {notice && !error && (
        <p role="status" className="pop-in mt-2 flex items-start gap-1.5 text-[12px] leading-5 text-[#6ee7b7]">
          <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {notice}
        </p>
      )}

      {history.length > 0 && (
        <div className="mt-4 border-t border-white/[0.08] pt-3">
          <SubHead>Contributions to {ctx.calendarRegion.name}</SubHead>
          <ul className="mt-2 space-y-1.5">
            {history.slice(0, 6).map((c) => (
              <li key={c.orderId} className="rounded-[4px] border border-white/[0.1] px-2.5 py-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate text-[12px] font-semibold text-white/90">{c.companyName}</span>
                  <Badge state={c.state} />
                </div>
                <p className="mt-0.5 font-mono text-[11px] tabular-nums text-white/60">
                  {idr.format(c.amount)} · {programLabel(c.program)}
                </p>
                <p className="font-mono text-[10px] text-white/40">{c.orderId}</p>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {c.state === 'paid' && (
                    <button type="button" className={btnGhost} onClick={() => certificate(c)}>
                      <Award className="h-3.5 w-3.5" /> Impact certificate (PDF)
                    </button>
                  )}
                  {c.state === 'pending' && (
                    <button type="button" className={btnGhost} onClick={() => recheck(c)}>
                      <RefreshCw className="h-3.5 w-3.5" /> Check status
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
