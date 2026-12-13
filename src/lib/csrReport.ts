// Printable CSR impact certificate for one Midtrans-sandbox contribution (save as PDF from
// the print dialog), with the fire context of the funded region: where the month stands
// against the 25-year baseline and when the region's fire season usually peaks.
import { MONTH_LABELS } from '@/data/historyApi';
import { programLabel } from '@/data/midtransApi';
import { barsSvg, esc } from '@/lib/dossier';
import type { Contribution } from '@/lib/csrLedger';

export interface CsrFireContext {
  /** Whether the harmonized 2001–2025 archive covers the funded point. */
  archiveCovered: boolean;
  /** Month the anomaly refers to. */
  month: { year: number; month: number };
  z: number | null;
  pct: number | null;
  /** The three busiest calendar months by the 2001–2025 median (1–12). */
  peakMonths: number[];
  /** Anomaly (σ) of the same calendar month in each baseline year. */
  sameMonthSeries: { year: number; z: number }[];
}

const idr = (n: number) => new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 }).format(n);

function anomalyWords(z: number): string {
  if (z >= 3) return 'extreme, far above normal';
  if (z >= 1.5) return 'well above normal';
  if (z >= 0.5) return 'above normal';
  if (z > -0.5) return 'about normal';
  return 'below normal';
}

export function csrCertificateHtml(c: Contribution, fire: CsrFireContext): string {
  const generated = new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  const monthName = MONTH_LABELS[fire.month.month - 1];
  const context = !fire.archiveCovered
    ? `<p class="note">The 26-year harmonized archive covers Indonesia only, so there is no anomaly or fire-season calendar for ${esc(c.regionName)} yet. Live detections still apply.</p>`
    : `<dl>
<dt>${monthName} ${fire.month.year} vs 25-year baseline</dt><dd>${fire.z === null ? 'no baseline spread' : `${fire.z >= 0 ? '+' : ''}${fire.z.toFixed(2)}σ (${anomalyWords(fire.z)})${fire.pct === null ? '' : `, ${fire.pct >= 0 ? '+' : ''}${Math.round(fire.pct)}% vs median`}`}</dd>
<dt>Busiest fire months (median 2001–2025)</dt><dd>${fire.peakMonths.length ? fire.peakMonths.map((m) => MONTH_LABELS[m - 1]).join(', ') : 'n/a'}</dd>
</dl>${fire.sameMonthSeries.length ? barsSvg(fire.sameMonthSeries.map((s) => s.z), fire.sameMonthSeries.map((s) => String(s.year)), { title: `${esc(c.regionName)}: ${monthName} anomaly by year (median/IQR, 2001–2025 baseline)`, signed: true, unit: 'σ' }) : ''}`;

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>ARTEMIS CSR impact certificate ${esc(c.orderId)}</title>
<style>
body{font:13px/1.5 Inter,system-ui,sans-serif;color:#111;max-width:760px;margin:24px auto;padding:0 16px;background:#fff}
h1{font-size:22px;margin:0 0 2px}h2{font-size:14px;margin:22px 0 6px;border-bottom:1px solid #ccc;padding-bottom:3px;text-transform:uppercase;letter-spacing:.04em}
.meta{color:#444;font-size:12px}dl{display:grid;grid-template-columns:230px 1fr;gap:3px 12px;margin:0}dt{color:#555}dd{margin:0;font-variant-numeric:tabular-nums}
figure{margin:10px 0}figcaption{font-size:12px;font-weight:600;margin-bottom:4px}.note{border:1px solid #bbb;background:#f7f7f7;padding:8px 10px;font-size:12px}
.sandbox{border:2px dashed #b45309;background:#fffbeb;color:#78350f;padding:8px 10px;font-size:12px;margin:12px 0}
.amount{font-size:26px;font-weight:700;margin:6px 0}
.bar{display:flex;gap:8px;margin:12px 0}.bar button{font:inherit;padding:6px 12px;border:1px solid #111;background:#111;color:#fff;border-radius:3px;cursor:pointer}
@media print{.bar{display:none}body{margin:0}h2{break-after:avoid}figure{break-inside:avoid}}
</style></head><body>
<div class="bar"><button onclick="window.print()">Print / save as PDF</button></div>
<h1>CSR Impact Certificate</h1>
<p class="meta">Wildfire resilience contribution · generated ${generated} by ARTEMIS (NASA Space Apps 2026).</p>
<div class="sandbox"><strong>Sandbox transaction.</strong> This payment was made with Midtrans Sandbox test credentials. No real money moved and no funds were delivered to any programme. This certificate demonstrates the CSR reporting flow only.</div>

<h2>1. Contribution</h2>
<div class="amount">${idr(c.amount)}</div>
<dl>
<dt>Company</dt><dd>${esc(c.companyName)}</dd>
<dt>Contact</dt><dd>${esc(c.email)}</dd>
<dt>Programme</dt><dd>${esc(programLabel(c.program))}</dd>
<dt>Order ID</dt><dd>${esc(c.orderId)}</dd>
<dt>Payment method</dt><dd>${esc(c.paymentType ?? 'n/a')}</dd>
<dt>Paid</dt><dd>${esc(c.paidAt ?? c.at)}</dd>
</dl>

<h2>2. Funded area</h2>
<dl>
<dt>Region</dt><dd>${esc(c.regionName)}</dd>
<dt>Place (OpenStreetMap)</dt><dd>${esc(c.place ?? 'not resolved')}</dd>
<dt>Reference point (WGS84)</dt><dd>${c.lat.toFixed(5)}, ${c.lng.toFixed(5)}</dd>
</dl>

<h2>3. Why this area, and why now</h2>
${context}

<h2>4. Limitations</h2>
<p class="note">Fire figures come from NASA FIRMS MODIS and VIIRS detections, harmonized at the monthly fire cell-day level. They describe satellite observations and a statistical comparison with a 25-year baseline, not a forecast of any specific fire. Field verification by the responsible authority is required before any operational decision.</p>
<p class="meta">Data: NASA FIRMS (MODIS C6.1, VIIRS S-NPP / NOAA-20 / NOAA-21), OpenStreetMap contributors. Payments: Midtrans Sandbox.</p>
</body></html>`;
}
