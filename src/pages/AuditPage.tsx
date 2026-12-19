import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  AlertTriangle, ArrowLeft, CheckCircle2, FileDown, FileText, FileUp, Info, Layers, Pause, Play, ShieldAlert, ShieldCheck, Wrench, X,
} from 'lucide-react';

import {
  cellOutline, DEMO_PLOTS, EUDR_CUTOFF, inspectRing, isCore, MAX_BATCH_PLOTS, parsePlots, verdictLabel,
  type AuditDetection, type AuditPlot, type AuditResult, type RingCheck, type RingFix,
} from '@/lib/audit';
import { AuditCancelled, createAuditRunner, type AuditRunner } from '@/lib/auditClient';
import { auditBatchCsv, auditBatchHtml, auditCsv, auditSlug, auditStatementHtml, type BatchRow } from '@/lib/auditReport';
import { downloadText } from '@/lib/csvExport';
import { addCartoBasemap } from '@/lib/basemap';
import { useInView } from '@/lib/useInView';
import { decodeAoi } from '@/lib/aoi';
import { cn } from '@/lib/utils';
import { btnGhost, btnPrimary } from '@/components/impact/shared';

const DEMO_KEYS = ['a', 'b'] as const;
const pct = (v: number) => `${Math.round(v * 100)}%`;
const metres = (km: number) => (km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`);
const area = (km2: number) => (km2 < 1 ? `${(km2 * 100).toFixed(1)} ha` : `${km2.toLocaleString(undefined, { maximumFractionDigits: 2 })} km²`);
/** Rows rendered in a detection table; the CSV always has every row. */
const TABLE_ROWS = 500;
/** Map layers drawn for one plot, so a province-sized plot never freezes the page. */
const MAP_CELL_LIMIT = 1500;
const MAP_POINT_LIMIT = 3000;

function plotFromParams(params: URLSearchParams): AuditPlot | null {
  const demo = params.get('demo');
  const di = DEMO_KEYS.indexOf(demo as (typeof DEMO_KEYS)[number]);
  if (di >= 0) return DEMO_PLOTS[di];
  const aoi = decodeAoi(params);
  if (aoi?.kind === 'polygon') return { name: 'Polygon drawn on the dashboard', source: 'dashboard', ring: aoi.points };
  const cell = params.get('cell');
  if (cell && /^[0-9a-f]{15}$/.test(cell)) {
    return { name: `Archive cell ${cell}`, source: 'dashboard', ring: cellOutline(cell), note: 'The ~5 km² H3 cell opened in the hotspot inspector.' };
  }
  return null;
}

function openHtml(html: string) {
  const win = window.open('', '_blank');
  if (!win) return;
  win.document.open();
  win.document.write(html);
  win.document.close();
}

function Section({ title, children, tag }: { title: string; children: React.ReactNode; tag?: React.ReactNode }) {
  return (
    <section className="rounded-[4px] border border-white/[0.12] bg-[#0f0f0f]">
      <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] px-4 py-2.5">
        <h2 className="font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-white/85">{title}</h2>
        {tag}
      </div>
      <div className="px-4 py-3">{children}</div>
    </section>
  );
}

function ProgressBar({ value }: { value: number }) {
  return (
    <div className="mt-3 h-1 overflow-hidden rounded-[1px] bg-white/[0.08]" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)}>
      <div className="h-full bg-accent-500 transition-[width] motion-reduce:transition-none" style={{ width: `${value * 100}%` }} />
    </div>
  );
}

function AuditMap({ result }: { result: AuditResult }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current) return;
    const map = L.map(ref.current, { scrollWheelZoom: false, preferCanvas: true });
    // The map needs a view before vector layers are added (Leaflet clips against it).
    const outlines = result.cells.length <= MAP_CELL_LIMIT ? result.cells.map(cellOutline) : [];
    map.fitBounds(L.latLngBounds([...result.plot.ring, ...outlines.flat()]), { padding: [12, 12] });
    addCartoBasemap(map);
    outlines.forEach((o) => L.polygon(o, { color: '#9ca3af', weight: 1, dashArray: '3 3', fill: false, interactive: false }).addTo(map));
    L.polygon(result.plot.ring, { color: '#d9831c', weight: 2, fillColor: '#d9831c', fillOpacity: 0.12 }).bindTooltip(result.plot.name).addTo(map);
    (result.post.detections ?? []).slice(0, MAP_POINT_LIMIT).forEach((d) =>
      L.circleMarker([d.lat, d.lng], { radius: 3.5, color: '#000', weight: 1, fillColor: isCore(d) ? '#e31a1c' : '#fdba74', fillOpacity: 1 })
        .bindTooltip(`${d.date} ${d.time} UTC · ${d.satellite} · ${d.frp.toFixed(1)} MW${isCore(d) ? '' : ' · edge'}`)
        .addTo(map),
    );
    return () => {
      map.remove();
    };
  }, [result]);
  const many = (result.post.detections?.length ?? 0) > MAP_POINT_LIMIT;
  return (
    <>
      <div ref={ref} className="h-64 w-full rounded-[4px] border border-white/[0.12] bg-[#0a0a0a] sm:h-72" role="img" aria-label={`Map of ${result.plot.name}, its overlapping archive cells and detections since 2021`} />
      <p className="mt-2 text-[11px] leading-4 text-white/55">
        Orange outline: plot.{result.cells.length <= MAP_CELL_LIMIT ? ' Dashed: ~5 km² archive cells overlapping it.' : ` ${result.cells.length.toLocaleString()} archive cells overlap it (too many to draw).`} Red dots: detections inside since 2021; light orange: at the edge.
        {many ? ` The newest ${MAP_POINT_LIMIT.toLocaleString()} are drawn.` : ''}
      </p>
    </>
  );
}

function Timeline({ result }: { result: AuditResult }) {
  const max = Math.max(1, ...result.yearly.map((y) => y.value));
  const burned = result.yearly.filter((y) => y.value > 0).map((y) => y.year);
  const { ref, inView } = useInView<HTMLDivElement>(0.3);
  return (
    <div>
      <div ref={ref} className={cn('grow-bars relative flex h-36 items-end gap-[3px]', inView && 'is-visible')} role="img" aria-label={`Fire cell-days per year, 2000–2026. Burning in ${burned.length ? burned.join(', ') : 'no year'}.`}>
        {result.yearly.map((y, i) => (
          <div key={y.year} className="group relative flex h-full flex-1 items-end" title={`${y.year}: ${y.value.toFixed(1)} cell-days`}>
            <div
              data-bar
              className={cn('w-full rounded-t-[1px]', y.value === 0 ? 'bg-white/[0.07]' : y.year >= 2021 ? 'bg-[#e31a1c]' : 'bg-[#fdba74]')}
              style={{ height: y.value === 0 ? 2 : `${Math.max(6, (y.value / max) * 100)}%`, ['--i' as string]: i }}
            />
          </div>
        ))}
        <div className="pointer-events-none absolute inset-y-0 border-l border-dashed border-white/60" style={{ left: `${(21 / 27) * 100}%` }}>
          <span className="absolute -top-0.5 left-1 whitespace-nowrap font-mono text-[10px] text-white/75">EUDR cutoff</span>
        </div>
      </div>
      <div className="mt-1 flex justify-between font-mono text-[10px] tabular-nums text-white/55">
        <span>2000</span><span>2010</span><span>2020</span><span>2026</span>
      </div>
      <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-white/60">
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-[1px] bg-[#fdba74]" /> before 2021</span>
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-[1px] bg-[#e31a1c]" /> after the cutoff</span>
        <span>Peak {max.toFixed(1)} cell-days</span>
      </div>
    </div>
  );
}

function DetectionTable({ rows, showPosition }: { rows: AuditDetection[]; showPosition: boolean }) {
  const shown = rows.slice(0, TABLE_ROWS);
  return (
    <>
      <div className="max-h-72 overflow-auto">
        <table className="w-full text-left font-mono text-[11px] tabular-nums">
          <thead className="sticky top-0 bg-[#0f0f0f] text-white/60">
            <tr>
              <th className="py-1.5 pr-3 font-medium">Date</th><th className="pr-3 font-medium">UTC</th><th className="pr-3 font-medium">Lat, lon</th>
              <th className="pr-3 font-medium">Satellite</th><th className="pr-3 font-medium">Conf.</th><th className="pr-3 font-medium">FRP MW</th>
              {showPosition && <th className="font-medium">Position</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.06] text-white/80">
            {shown.map((d, i) => (
              <tr key={i}>
                <td className="py-1.5 pr-3">{d.date}</td><td className="pr-3">{d.time}</td><td className="pr-3">{d.lat.toFixed(4)}, {d.lng.toFixed(4)}</td>
                <td className="pr-3">{d.satellite}</td><td className="pr-3">{d.confidence}</td><td className="pr-3">{d.frp.toFixed(1)}</td>
                {showPosition && (
                  <td className={isCore(d) ? 'text-white/80' : 'text-[#fdba74]'}>{isCore(d) ? 'Inside' : `Edge · ${metres(d.edgeKm)} in`}</td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > TABLE_ROWS && (
        <p className="mt-2 text-[11px] text-white/55">Showing the newest {TABLE_ROWS} of {rows.length.toLocaleString()}. The audit log CSV has every detection.</p>
      )}
    </>
  );
}

function CheckCard({ check, onFix }: { check: RingCheck; onFix: (fix: RingFix) => void }) {
  return (
    <section aria-labelledby="check-title" className="rounded-[4px] border border-[#fdba74]/35 bg-[#fdba74]/[0.05] px-4 py-4">
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[#fdba74]" />
        <div className="min-w-0">
          <h2 id="check-title" className="font-mono text-[11px] font-semibold uppercase tracking-[0.1em] text-[#fdba74]">Check the boundary before the audit</h2>
          <p role="alert" className="mt-1 max-w-2xl text-[13px] leading-5 text-white/80">{check.problem}</p>
          {check.fixes.length > 0 && (
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {check.fixes.map((fix, i) => (
                <button
                  key={fix.label}
                  type="button"
                  onClick={() => onFix(fix)}
                  className={cn('rounded-[4px] border px-3 py-2.5 text-left transition-colors', i === 0 ? 'border-accent-400/60 bg-accent-400/[0.08] hover:bg-accent-400/[0.14]' : 'border-white/[0.14] hover:border-white/30')}
                >
                  <span className="flex items-center gap-2 text-[13px] font-semibold text-white/90"><Wrench className="h-3.5 w-3.5" /> {fix.label}</span>
                  <span className="mt-0.5 block text-[11px] leading-4 text-white/60">{fix.detail}</span>
                </button>
              ))}
            </div>
          )}
          <p className="mt-3 text-[11px] leading-4 text-white/55">Or fix the file and upload it again. Nothing is changed in your original file.</p>
        </div>
      </div>
    </section>
  );
}

/** Everything shown for one audited plot. Keyed by the parent so its filters reset per plot. */
function ResultView({ r }: { r: AuditResult }) {
  const [yearFilter, setYearFilter] = useState<number | null>(null);
  const pass = r.verdict === 'PASS';
  const label = verdictLabel(r);
  const dets = r.post.detections;
  const nearby = r.post.nearby;
  const detDays = useMemo(() => (dets ? new Set(dets.map((d) => d.date)).size : 0), [dets]);
  const coreCount = useMemo(() => (dets ? dets.filter(isCore).length : 0), [dets]);
  const detYears = useMemo(() => (dets ? [...new Set(dets.map((d) => Number(d.date.slice(0, 4))))].sort((a, b) => b - a) : []), [dets]);
  const shownDets = useMemo(() => (dets && yearFilter ? dets.filter((d) => d.date.startsWith(String(yearFilter))) : dets ?? []), [dets, yearFilter]);
  const busyYears = (r.post.byYear ?? []).filter((y) => y.inside + y.edge > 0);
  const yearMax = Math.max(1, ...busyYears.map((y) => y.inside + y.edge));

  return (
    <>
      <section aria-label="Burn screen result" className={cn('rounded-[4px] border px-4 py-4', pass ? 'border-[#6ee7b7]/35 bg-[#6ee7b7]/[0.05]' : 'border-[#fca5a5]/40 bg-[#fca5a5]/[0.06]')}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            {pass ? <ShieldCheck className="mt-0.5 h-8 w-8 shrink-0 text-[#6ee7b7]" /> : <ShieldAlert className="mt-0.5 h-8 w-8 shrink-0 text-[#fca5a5]" />}
            <div>
              <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-white/60">Post-2020 burn screen · EUDR supporting evidence</p>
              <p className={cn('mt-0.5 font-mono text-xl font-bold tracking-[0.02em] sm:text-2xl', pass ? 'text-[#6ee7b7]' : 'text-[#fca5a5]')}>{label.title}</p>
              <p className="mt-1 max-w-xl text-[13px] leading-5 text-white/75">
                {r.verdictBasis === 'detection'
                  ? pass
                    ? `No fire detection inside the plot since ${EUDR_CUTOFF}.`
                    : `${dets?.length.toLocaleString()} detections inside the plot on ${detDays} days since ${EUDR_CUTOFF}${coreCount < (dets?.length ?? 0) ? `; ${((dets?.length ?? 0) - coreCount).toLocaleString()} of them sit within half a pixel of the boundary, so their fire may have been just outside` : ''}.`
                  : pass
                    ? `No fire activity in the ${r.cells.length === 1 ? 'archive cell' : `${r.cells.length.toLocaleString()} archive cells`} overlapping the plot since ${EUDR_CUTOFF}.`
                    : `${r.post.cellDays.toFixed(1)} fire cell-days in the cells overlapping the plot since ${EUDR_CUTOFF}.`}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btnPrimary} onClick={() => openHtml(auditStatementHtml(r))}><FileText className="h-3.5 w-3.5" /> Burn screening report (PDF)</button>
            <button type="button" className={btnGhost} onClick={() => downloadText(`${auditSlug(r)}_audit_log.csv`, auditCsv(r))}><FileDown className="h-3.5 w-3.5" /> 20-year audit log (CSV)</button>
          </div>
        </div>
        <p className="mt-3 flex gap-2 border-t border-white/[0.1] pt-3 text-[12px] leading-5 text-white/65">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            <strong className="font-semibold text-white/80">Scope:</strong> this checks satellite-detected fire only. It is not an EUDR compliance decision: clearing without fire is not visible here, and a detection does not show cause or responsibility.{' '}
            <strong className="font-semibold text-white/80">Rule:</strong> no burning is reported when no satellite fire detection (static industrial and volcanic heat removed) falls{' '}
            {r.verdictBasis === 'detection'
              ? 'inside the exact polygon after 31 Dec 2020, using 375 m VIIRS and 1 km MODIS detections.'
              : `in any ~5 km² archive cell overlapping the plot after 31 Dec 2020. The detection-level archive does not fully cover this plot, so the screen is conservative: fires near the plot count too.`}
            {r.post.coverageGap && ` ${r.post.coverageGap.cells} burning ${r.post.coverageGap.cells === 1 ? 'cell has' : 'cells have'} no matching detections (${r.post.coverageGap.cellDays} cell-days, under 1% of the total), so a few detections may be missing from the list.`}
          </span>
        </p>
      </section>

      <div className="grid gap-4 xl:grid-cols-2">
        <Section title="Plot and archive cells">
          <AuditMap result={r} />
        </Section>
        <Section title="20-year harmonized burn history">
          <Timeline result={r} />
          <p className="mt-2 text-[11px] leading-4 text-white/55">MODIS-equivalent fire cell-days in the overlapping cells, VIIRS calibrated to MODIS so 2000–2011 and 2012–2026 compare directly.</p>
        </Section>
      </div>

      {dets && dets.length > 20 && (
        <Section title="Where and when since 2021">
          <div className="grid gap-4 lg:grid-cols-2">
            <div>
              <h3 className="mb-2 font-mono text-[10px] uppercase tracking-[0.1em] text-white/55">Detections inside the plot per year</h3>
              <ul className="space-y-1.5">
                {busyYears.map((y) => (
                  <li key={y.year} className="grid grid-cols-[3rem_minmax(0,1fr)_4.5rem] items-center gap-2 font-mono text-[11px] tabular-nums text-white/75">
                    <span>{y.year}</span>
                    <span className="flex h-2.5 overflow-hidden rounded-[1px] bg-white/[0.06]" aria-hidden>
                      <span className="bg-[#e31a1c]" style={{ width: `${(y.inside / yearMax) * 100}%` }} />
                      <span className="bg-[#fdba74]" style={{ width: `${(y.edge / yearMax) * 100}%` }} />
                    </span>
                    <span className="text-right">{(y.inside + y.edge).toLocaleString()}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-[11px] text-white/55">Red: well inside. Light orange: at the edge.</p>
            </div>
            <div>
              <h3 className="mb-2 font-mono text-[10px] uppercase tracking-[0.1em] text-white/55">Busiest ~5 km² archive cells</h3>
              <table className="w-full text-left font-mono text-[11px] tabular-nums">
                <thead className="text-white/55"><tr><th className="pb-1 pr-3 font-medium">Cell centre</th><th className="pr-3 font-medium">Detections</th><th className="font-medium">Latest</th></tr></thead>
                <tbody className="divide-y divide-white/[0.06] text-white/80">
                  {(r.post.topCells ?? []).map((c) => (
                    <tr key={c.cell}><td className="py-1 pr-3">{c.lat.toFixed(4)}, {c.lng.toFixed(4)}</td><td className="pr-3">{c.count.toLocaleString()}</td><td>{c.lastDate}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </Section>
      )}

      <Section title="Burn-risk indicators" tag={<span className="rounded-[2px] border border-white/[0.2] px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.1em] text-white/65">Indicative</span>}>
        <dl className="grid gap-px overflow-hidden rounded-[4px] border border-white/[0.1] bg-white/[0.08] sm:grid-cols-4">
          {[
            ['Annual burn rate', `${pct(r.insurance.rate)} / yr`, `95% CI ${pct(r.insurance.ci[0])}–${pct(r.insurance.ci[1])}`],
            ['Years with burning', `${r.insurance.burnYears} of ${r.insurance.years}`, 'complete years 2001–2025'],
            ['Mean return interval', r.insurance.meanReturnYears ? `${r.insurance.meanReturnYears.toFixed(1)} yr` : '—', r.insurance.lastBurnYear ? `last burn ${r.insurance.lastBurnYear}` : 'no burns on record'],
            ['Recurrence tier', r.insurance.tier, r.insurance.tier === 'High' ? '≥ 30% of years' : r.insurance.tier === 'Moderate' ? '10–30% of years' : '< 10% of years'],
          ].map(([lbl, value, sub]) => (
            <div key={lbl} className="bg-[#0d0d0d] px-3 py-3">
              <dt className="font-mono text-[10px] uppercase tracking-[0.1em] text-white/55">{lbl}</dt>
              <dd className={cn('mt-1 font-mono text-lg font-semibold tabular-nums text-white', lbl === 'Recurrence tier' && (r.insurance.tier === 'High' ? 'text-[#fca5a5]' : r.insurance.tier === 'Moderate' ? 'text-[#fdba74]' : 'text-[#6ee7b7]'))}>{value}</dd>
              <dd className="mt-0.5 text-[11px] text-white/55">{sub}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-2 text-[11px] leading-4 text-white/55">
          Share of years with any fire in the overlapping cells, with a Wilson 95% interval. For insurers and lenders as a screening input only, not an underwriting decision.
        </p>
      </Section>

      {dets && dets.length > 0 && (
        <Section title={`Detections inside the plot since 2021 · ${dets.length.toLocaleString()}`}>
          <dl className="mb-3 grid gap-px overflow-hidden rounded-[4px] border border-white/[0.1] bg-white/[0.08] sm:grid-cols-3">
            {[
              ['Well inside', coreCount, 'more than half a pixel from the boundary'],
              ['At the edge', dets.length - coreCount, 'within half a pixel: the fire may be just outside'],
              ['Just outside', nearby?.length ?? 0, 'context only, not counted in the result'],
            ].map(([k, v, sub]) => (
              <div key={k} className="bg-[#0d0d0d] px-3 py-2.5">
                <dt className="font-mono text-[10px] uppercase tracking-[0.1em] text-white/55">{k}</dt>
                <dd className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-white">{v.toLocaleString()}</dd>
                <dd className="text-[11px] leading-4 text-white/55">{sub}</dd>
              </div>
            ))}
          </dl>
          {detYears.length > 1 && (
            <div role="group" aria-label="Filter detections by year" className="mb-2 flex flex-wrap gap-1.5">
              {[null, ...detYears].map((y) => (
                <button
                  key={y ?? 'all'}
                  type="button"
                  aria-pressed={yearFilter === y}
                  onClick={() => setYearFilter(y)}
                  className={cn('rounded-full border px-2.5 py-1 font-mono text-[10px] tabular-nums transition-colors', yearFilter === y ? 'border-accent-400/60 bg-accent-400/[0.1] text-accent-100' : 'border-white/[0.14] text-white/65 hover:text-white')}
                >
                  {y ?? 'All years'}{y ? ` · ${dets.filter((d) => d.date.startsWith(String(y))).length.toLocaleString()}` : ''}
                </button>
              ))}
            </div>
          )}
          <DetectionTable rows={shownDets} showPosition />
          <p className="mt-2 text-[11px] leading-4 text-white/55">A detection marks the centre of a 375 m (VIIRS) or 1 km (MODIS) pixel; the burning area can be anywhere inside that pixel.</p>
        </Section>
      )}
      {nearby && nearby.length > 0 && (
        <details className="rounded-[4px] border border-white/[0.12] bg-[#0f0f0f]">
          <summary className="cursor-pointer px-4 py-2.5 font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-white/75">
            Just outside the plot since 2021 · {nearby.length.toLocaleString()}
          </summary>
          <div className="px-4 pb-3">
            <p className="mb-2 text-[11px] leading-4 text-white/55">Centres outside the boundary whose pixel still reaches it. They do not change the result, but a reviewer may want to see them.</p>
            <DetectionTable rows={nearby} showPosition={false} />
          </div>
        </details>
      )}
      {pass && r.verdictBasis === 'detection' && r.post.cellDays > 0 && (
        <p className="flex gap-2 text-[12px] leading-5 text-white/65">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#6ee7b7]" />
          Fires were detected in the surrounding cells since 2021 ({r.post.cellDays.toFixed(1)} cell-days) but none inside the plot itself.
        </p>
      )}
    </>
  );
}

// ─── Batch ─────────────────────────────────────────────────────────────────────

type ItemStatus = 'needs-fix' | 'queued' | 'running' | 'done' | 'error';

interface BatchItem {
  key: string;
  plot: AuditPlot;
  check: RingCheck;
  status: ItemStatus;
  progress?: number;
  result?: AuditResult;
  error?: string;
}

interface Batch {
  fileName: string;
  items: BatchItem[];
}

type BatchFilter = 'all' | 'burning' | 'clear' | 'fix';
type BatchSort = 'order' | 'detections' | 'area';

const makeItem = (key: string, plot: AuditPlot): BatchItem => {
  const check = inspectRing(plot.ring);
  return { key, plot, check, status: check.problem ? 'needs-fix' : 'queued' };
};

const itemDetections = (i: BatchItem) => i.result?.post.detections?.length ?? (i.result ? -1 : -2);

function StatusPill({ item }: { item: BatchItem }) {
  if (item.result) {
    const pass = item.result.verdict === 'PASS';
    return <span className={cn('whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-[10px]', pass ? 'border-[#6ee7b7]/40 text-[#6ee7b7]' : 'border-[#fca5a5]/45 text-[#fca5a5]')}>{verdictLabel(item.result).short}</span>;
  }
  const map: Record<ItemStatus, [string, string]> = {
    'needs-fix': ['Needs a fix', 'border-[#fdba74]/45 text-[#fdba74]'],
    queued: ['Waiting', 'border-white/[0.16] text-white/55'],
    running: [`Auditing ${Math.round((item.progress ?? 0) * 100)}%`, 'border-accent-400/50 text-accent-200'],
    done: ['Done', 'border-white/[0.16] text-white/60'],
    error: ['Audit failed', 'border-[#fca5a5]/45 text-[#fca5a5]'],
  };
  const [text, cls] = map[item.status];
  return <span className={cn('whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-[10px]', cls)}>{text}</span>;
}

function BatchView({
  batch, paused, selectedKey, onSelect, onFix, onPause, onResume,
}: {
  batch: Batch;
  paused: boolean;
  selectedKey: string | null;
  onSelect: (key: string) => void;
  onFix: (key: string, fix: RingFix) => void;
  onPause: () => void;
  onResume: () => void;
}) {
  const [filter, setFilter] = useState<BatchFilter>('all');
  const [sort, setSort] = useState<BatchSort>('order');
  const { items, fileName } = batch;
  const counts = useMemo(() => ({
    done: items.filter((i) => i.result).length,
    burning: items.filter((i) => i.result && i.result.verdict !== 'PASS').length,
    clear: items.filter((i) => i.result?.verdict === 'PASS').length,
    fix: items.filter((i) => i.status === 'needs-fix' || i.status === 'error').length,
    auditable: items.filter((i) => i.status !== 'needs-fix').length,
  }), [items]);
  const running = items.find((i) => i.status === 'running');
  const waiting = items.some((i) => i.status === 'queued');
  const finishedAuditable = items.filter((i) => i.status === 'done' || i.status === 'error').length;
  const overall = counts.auditable ? (finishedAuditable + (running?.progress ?? 0)) / counts.auditable : 1;
  const rows = useMemo(() => {
    const filtered = items.filter((i) =>
      filter === 'all' ? true
        : filter === 'burning' ? i.result && i.result.verdict !== 'PASS'
          : filter === 'clear' ? i.result?.verdict === 'PASS'
            : i.status === 'needs-fix' || i.status === 'error');
    if (sort === 'detections') return [...filtered].sort((a, b) => itemDetections(b) - itemDetections(a));
    if (sort === 'area') return [...filtered].sort((a, b) => b.check.areaKm2 - a.check.areaKm2);
    return filtered;
  }, [items, filter, sort]);
  const exportRows: BatchRow[] = items.map((i) => ({
    name: i.plot.name, areaKm2: i.check.areaKm2, vertices: i.check.vertices, status: i.status, problem: i.check.problem ?? i.error, result: i.result,
  }));
  const slug = fileName.replace(/\.[^.]+$/, '').replace(/[^a-z0-9]+/gi, '_').toLowerCase();

  return (
    <section aria-labelledby="batch-title" className="rounded-[4px] border border-white/[0.12] bg-[#0f0f0f]">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/[0.08] px-4 py-3">
        <div>
          <h2 id="batch-title" className="flex items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-white/85"><Layers className="h-3.5 w-3.5" /> Batch screen · {items.length} plots</h2>
          <p className="mt-1 text-[12px] text-white/60">
            {counts.done} audited · <span className="text-[#fca5a5]">{counts.burning} burning detected</span> · <span className="text-[#6ee7b7]">{counts.clear} no burning</span>{counts.fix ? <> · <span className="text-[#fdba74]">{counts.fix} need attention</span></> : null}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btnPrimary} disabled={!counts.done} onClick={() => openHtml(auditBatchHtml(exportRows, fileName))}><FileText className="h-3.5 w-3.5" /> Combined report (PDF)</button>
          <button type="button" className={btnGhost} disabled={!counts.done} onClick={() => downloadText(`artemis_batch_${slug}.csv`, auditBatchCsv(exportRows, fileName))}><FileDown className="h-3.5 w-3.5" /> Summary (CSV)</button>
        </div>
      </div>

      {(running || (waiting && paused)) && (
        <div className="border-b border-white/[0.08] px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[12px] text-white/70" aria-live="polite">
              {paused ? `Paused · ${finishedAuditable} of ${counts.auditable} plots audited` : `Auditing plot ${finishedAuditable + 1} of ${counts.auditable} · ${running?.plot.name}`}
            </p>
            {paused
              ? <button type="button" className={btnGhost} onClick={onResume}><Play className="h-3.5 w-3.5" /> Resume</button>
              : <button type="button" className={btnGhost} onClick={onPause}><Pause className="h-3.5 w-3.5" /> Pause</button>}
          </div>
          <ProgressBar value={overall} />
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3">
        <div role="group" aria-label="Filter plots" className="flex flex-wrap gap-1.5">
          {([['all', `All · ${items.length}`], ['burning', `Burning detected · ${counts.burning}`], ['clear', `No burning · ${counts.clear}`], ['fix', `Needs attention · ${counts.fix}`]] as [BatchFilter, string][]).map(([id, text]) => (
            <button
              key={id}
              type="button"
              aria-pressed={filter === id}
              onClick={() => setFilter(id)}
              className={cn('rounded-full border px-2.5 py-1 font-mono text-[10px] transition-colors', filter === id ? 'border-accent-400/60 bg-accent-400/[0.1] text-accent-100' : 'border-white/[0.14] text-white/65 hover:text-white')}
            >
              {text}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.1em] text-white/55">
          Sort
          <select value={sort} onChange={(e) => setSort(e.target.value as BatchSort)} className="rounded-[4px] border border-white/[0.14] bg-[#0a0a0a] px-2 py-1 text-[11px] normal-case tracking-normal text-white/80">
            <option value="order">File order</option>
            <option value="detections">Most detections</option>
            <option value="area">Largest area</option>
          </select>
        </label>
      </div>

      <div className="max-h-[26rem] overflow-auto px-4 pb-3 pt-2">
        <table className="w-full min-w-[36rem] text-left text-[12px]">
          <thead className="sticky top-0 bg-[#0f0f0f] font-mono text-[10px] uppercase tracking-[0.08em] text-white/55">
            <tr><th className="py-2 pr-3 font-medium">#</th><th className="pr-3 font-medium">Plot</th><th className="pr-3 font-medium">Area</th><th className="pr-3 font-medium">Result</th><th className="pr-3 font-medium">In plot</th><th className="font-medium">Recurrence</th></tr>
          </thead>
          <tbody className="divide-y divide-white/[0.06]">
            {rows.map((i) => {
              const dets = i.result?.post.detections;
              const edge = dets ? dets.filter((d) => !isCore(d)).length : 0;
              const selected = selectedKey === i.key;
              return (
                <tr key={i.key} className={cn('align-top', selected && 'bg-accent-400/[0.06]')}>
                  <td className="py-2 pr-3 font-mono text-[11px] tabular-nums text-white/45">{items.indexOf(i) + 1}</td>
                  <td className="max-w-[16rem] py-2 pr-3">
                    {i.result ? (
                      <button type="button" onClick={() => onSelect(i.key)} aria-pressed={selected} className="text-left font-medium text-white/90 underline-offset-2 hover:underline">{i.plot.name}</button>
                    ) : (
                      <span className="font-medium text-white/80">{i.plot.name}</span>
                    )}
                    {i.status === 'needs-fix' && (
                      <div className="mt-1">
                        <p className="text-[11px] leading-4 text-white/55">{i.check.problem}</p>
                        {i.check.fixes[0] && (
                          <button type="button" onClick={() => onFix(i.key, i.check.fixes[0])} className="mt-1 inline-flex items-center gap-1.5 rounded-[4px] border border-accent-400/50 px-2 py-1 text-[11px] text-accent-100 hover:bg-accent-400/[0.1]">
                            <Wrench className="h-3 w-3" /> {i.check.fixes[0].label}
                          </button>
                        )}
                      </div>
                    )}
                    {i.status === 'error' && <p className="mt-1 text-[11px] text-[#fca5a5]">{i.error}</p>}
                  </td>
                  <td className="py-2 pr-3 font-mono text-[11px] tabular-nums text-white/70">{i.check.problem ? '—' : area(i.check.areaKm2)}</td>
                  <td className="py-2 pr-3"><StatusPill item={i} /></td>
                  <td className="py-2 pr-3 font-mono text-[11px] tabular-nums text-white/70">{dets ? `${dets.length.toLocaleString()}${edge ? ` (${edge.toLocaleString()} edge)` : ''}` : i.result ? 'cell level' : ''}</td>
                  <td className="py-2 font-mono text-[11px] text-white/70">{i.result?.insurance.tier ?? ''}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && <p className="py-6 text-center text-[12px] text-white/55">No plots match this filter.</p>}
      </div>
      <p className="border-t border-white/[0.08] px-4 py-2.5 text-[11px] leading-4 text-white/55">Select an audited plot to see its full result below. Plots run one at a time in the background, sharing archive files already downloaded.</p>
    </section>
  );
}

// ─── Page ──────────────────────────────────────────────────────────────────────

type SingleState = { status: 'idle' | 'running' | 'done' | 'error' | 'cancelled'; result?: AuditResult; error?: string; progress?: number };

export function AuditPage() {
  const [params, setParams] = useSearchParams();
  const [plot, setPlot] = useState<AuditPlot | null>(() => plotFromParams(params));
  const [state, setState] = useState<SingleState>({ status: 'idle' });
  const [batch, setBatch] = useState<Batch | null>(null);
  const [paused, setPaused] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);

  // One worker for the page's life: plots audited one after another reuse its archive cache.
  const runnerRef = useRef<AuditRunner | null>(null);
  const runner = useCallback(() => (runnerRef.current ??= createAuditRunner()), []);
  useEffect(() => () => runnerRef.current?.dispose(), []);

  // Every plot is checked before the audit runs; problems come with one-click repairs.
  const check = useMemo(() => (plot ? inspectRing(plot.ring) : null), [plot]);

  useEffect(() => {
    if (!plot || !check || check.problem) {
      setState({ status: 'idle' });
      return;
    }
    let stale = false;
    setState({ status: 'running', progress: 0 });
    runner()
      .run(plot, (f) => !stale && setState((s) => ({ ...s, progress: f })))
      .then((result) => !stale && setState({ status: 'done', result }))
      .catch((e: unknown) => {
        if (stale) return;
        if (e instanceof AuditCancelled) setState({ status: 'cancelled' });
        else setState({ status: 'error', error: e instanceof Error ? e.message : 'The audit failed.' });
      });
    return () => {
      stale = true;
    };
  }, [plot, check, runner]);

  const updateItem = useCallback((key: string, patch: Partial<BatchItem>) => {
    setBatch((b) => (b ? { ...b, items: b.items.map((i) => (i.key === key ? { ...i, ...patch } : i)) } : b));
  }, []);

  // Batch queue: audit the next waiting plot whenever none is running.
  useEffect(() => {
    if (!batch || paused || batch.items.some((i) => i.status === 'running')) return;
    const next = batch.items.find((i) => i.status === 'queued');
    if (!next) return;
    updateItem(next.key, { status: 'running', progress: 0 });
    runner()
      .run(next.plot, (f) => updateItem(next.key, { progress: f }))
      .then((result) => updateItem(next.key, { status: 'done', result, progress: 1 }))
      .catch((e: unknown) => {
        if (e instanceof AuditCancelled) updateItem(next.key, { status: 'queued', progress: 0 });
        else updateItem(next.key, { status: 'error', error: e instanceof Error ? e.message : 'The audit failed.' });
      });
  }, [batch, paused, runner, updateItem]);

  const applyFix = (fix: RingFix) => {
    if (!plot) return;
    const fixed = fix.apply(plot.ring);
    setPlot({ ...plot, ring: fixed, note: [plot.note, `Fixed before the audit: ${fix.label.toLowerCase()} (${fixed.length} vertices).`].filter(Boolean).join(' ') });
  };

  const applyBatchFix = (key: string, fix: RingFix) => {
    setBatch((b) => {
      if (!b) return b;
      return {
        ...b,
        items: b.items.map((i) => {
          if (i.key !== key) return i;
          const ring = fix.apply(i.plot.ring);
          const next = makeItem(i.key, { ...i.plot, ring, note: [i.plot.note, `Fixed: ${fix.label.toLowerCase()}.`].filter(Boolean).join(' ') });
          return next;
        }),
      };
    });
  };

  const stopEverything = () => {
    runnerRef.current?.cancel();
    setBatch(null);
    setSelectedKey(null);
    setPaused(false);
  };

  const chooseDemo = (i: number) => {
    stopEverything();
    setPlot(DEMO_PLOTS[i]);
    setUploadError(null);
    setParams({ demo: DEMO_KEYS[i] }, { replace: true });
  };

  const readFile = useCallback(async (file: File) => {
    setUploadError(null);
    try {
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.zip') || lower.endsWith('.shp')) {
        throw new Error('Shapefiles are not supported yet. Export the boundary as GeoJSON (QGIS: Export → Save Features As → GeoJSON).');
      }
      const plots = parsePlots(await file.text(), file.name);
      if (plots.length === 0 || plots.every((p) => p.ring.length === 0)) throw new Error('No coordinates were found in the file.');
      if (plots.length > MAX_BATCH_PLOTS) throw new Error(`The file has ${plots.length} plots. Upload up to ${MAX_BATCH_PLOTS} at a time.`);
      runnerRef.current?.cancel();
      setSelectedKey(null);
      setPaused(false);
      if (plots.length === 1) {
        setBatch(null);
        setPlot({ name: plots[0].name, source: 'upload', ring: plots[0].ring, note: plots[0].note });
      } else {
        setPlot(null);
        setBatch({ fileName: file.name, items: plots.map((p, i) => makeItem(`${i}`, { name: p.name, source: 'upload', ring: p.ring, note: p.note })) });
      }
      setParams({}, { replace: true });
    } catch (e: unknown) {
      setUploadError(e instanceof SyntaxError ? 'The file is not valid GeoJSON.' : e instanceof Error ? e.message : 'Could not read the file.');
    }
  }, [setParams]);

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) void readFile(file);
  };

  const selectItem = (key: string) => {
    setSelectedKey(key);
    requestAnimationFrame(() => resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  const pauseBatch = () => {
    setPaused(true);
    runnerRef.current?.cancel();
  };

  const r = state.result;
  const selected = batch?.items.find((i) => i.key === selectedKey && i.result);
  const batchArea = batch ? batch.items.reduce((t, i) => t + (i.check.problem ? 0 : i.check.areaKm2), 0) : 0;

  return (
    <div className="min-h-screen bg-[#0a0a0a] text-white/90">
      <header className="border-b border-white/[0.1] bg-[#0c0c0c]">
        <div className="mx-auto flex max-w-[1400px] items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <Link to="/dashboard" className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.1em] text-white/70 hover:text-white">
            <ArrowLeft className="h-3.5 w-3.5" /> Command center
          </Link>
          <span className="font-mono text-sm font-bold tracking-[0.08em] text-white">ARTEMIS <span className="text-white/55">· Audit</span></span>
        </div>
      </header>

      <main className="mx-auto grid max-w-[1400px] gap-4 px-4 py-5 sm:px-6 lg:grid-cols-[22rem_minmax(0,1fr)]">
        <div className="space-y-4">
          <div>
            <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-white/60">EUDR & burn-risk audit</p>
            <h1 className="mt-1 font-mono text-xl font-semibold text-white">Satellite burn screen for a plot</h1>
            <p className="mt-2 text-[13px] leading-5 text-white/65">
              Check one plot, or a file of up to {MAX_BATCH_PLOTS} plots, against 26 years of harmonized MODIS + VIIRS fire detections and the EUDR cutoff of {EUDR_CUTOFF}.
            </p>
          </div>

          <Section title="Demo plots">
            <div className="space-y-2">
              {DEMO_PLOTS.map((d, i) => (
                <button
                  key={d.name}
                  type="button"
                  onClick={() => chooseDemo(i)}
                  aria-pressed={!batch && plot?.name === d.name}
                  className={cn('w-full rounded-[4px] border px-3 py-2.5 text-left transition-colors', !batch && plot?.name === d.name ? 'border-accent-400/60 bg-accent-400/[0.08]' : 'border-white/[0.12] hover:border-white/30')}
                >
                  <span className="block text-[13px] font-semibold text-white/90">{d.name.replace('Demo plot ', 'Plot ')}</span>
                  <span className="mt-0.5 block text-[11px] leading-4 text-white/60">{d.note}</span>
                </button>
              ))}
            </div>
          </Section>

          <Section title="Upload boundaries">
            <div
              onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
              className={cn('rounded-[4px] border border-dashed px-3 py-5 text-center', dragging ? 'border-accent-400 bg-accent-400/[0.06]' : 'border-white/[0.2]')}
            >
              <FileUp className="mx-auto h-5 w-5 text-white/60" />
              <p className="mt-2 text-[12px] text-white/70">Drop a GeoJSON or CSV file here</p>
              <button type="button" className={cn(btnGhost, 'mt-3')} onClick={() => fileRef.current?.click()}>Choose file</button>
              <input ref={fileRef} type="file" accept=".geojson,.json,.csv,.txt" className="sr-only" aria-label="Upload plot boundaries" onChange={(e) => { const f = e.target.files?.[0]; if (f) void readFile(f); e.target.value = ''; }} />
            </div>
            <ul className="mt-2 space-y-1 text-[11px] leading-4 text-white/55">
              <li><strong className="font-semibold text-white/70">One plot:</strong> a GeoJSON Polygon, or a CSV with lat and lon columns, one vertex per row.</li>
              <li><strong className="font-semibold text-white/70">Many plots:</strong> a GeoJSON FeatureCollection (one polygon per plot), or a CSV with a plot_id column.</li>
              <li>Up to {MAX_BATCH_PLOTS} plots and 250,000 km² per plot. Files are read in your browser and never uploaded. Shapefile: export to GeoJSON first.</li>
            </ul>
            {uploadError && <p role="alert" className="mt-2 text-[12px] text-[#fca5a5]">{uploadError}</p>}
          </Section>

          {plot && !batch && (
            <Section title="Plot under audit">
              <p className="text-[13px] font-medium text-white/85">{plot.name}</p>
              {check && (
                <p className="mt-1 font-mono text-[11px] tabular-nums text-white/60">
                  {check.problem ? 'Needs a fix' : area(check.areaKm2)} · {check.vertices.toLocaleString()} vertices{r ? ` · ${r.cells.length.toLocaleString()} archive cells` : ''}
                </p>
              )}
              {plot.note && <p className="mt-1.5 text-[11px] leading-4 text-white/55">{plot.note}</p>}
              {check?.notes.map((n) => <p key={n} className="mt-1.5 text-[11px] leading-4 text-white/55">{n}</p>)}
            </Section>
          )}
          {batch && (
            <Section title="Plots in this file">
              <p className="text-[13px] font-medium text-white/85">{batch.fileName}</p>
              <p className="mt-1 font-mono text-[11px] tabular-nums text-white/60">{batch.items.length} plots · {area(batchArea)} in total</p>
              <button type="button" className={cn(btnGhost, 'mt-3')} onClick={stopEverything}><X className="h-3.5 w-3.5" /> Clear the batch</button>
            </Section>
          )}
        </div>

        <div className="min-w-0 space-y-4">
          {!plot && !batch && (
            <div className="flex h-full min-h-[20rem] items-center justify-center rounded-[4px] border border-dashed border-white/[0.14] px-6 text-center">
              <p className="max-w-sm text-[13px] leading-5 text-white/60">Pick a demo plot or upload a file of boundaries. You can also draw a polygon on the dashboard and use its EUDR Audit link.</p>
            </div>
          )}

          {batch && (
            <>
              <BatchView batch={batch} paused={paused} selectedKey={selectedKey} onSelect={selectItem} onFix={applyBatchFix} onPause={pauseBatch} onResume={() => setPaused(false)} />
              <div ref={resultRef} className="scroll-mt-4 space-y-4">
                {selected?.result && (
                  <>
                    <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-white/60">Plot {batch.items.indexOf(selected) + 1} · {selected.plot.name}</p>
                    <ResultView key={selected.key} r={selected.result} />
                  </>
                )}
              </div>
            </>
          )}

          {!batch && plot && check?.problem && <CheckCard check={check} onFix={applyFix} />}
          {!batch && state.status === 'running' && (
            <div className="rounded-[4px] border border-white/[0.12] bg-[#0f0f0f] px-4 py-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[13px] text-white/70" aria-live="polite">Reading 26 years of archive for this plot… {Math.round((state.progress ?? 0) * 100)}%</p>
                <button type="button" className={btnGhost} onClick={() => runnerRef.current?.cancel()}><X className="h-3.5 w-3.5" /> Cancel</button>
              </div>
              <ProgressBar value={state.progress ?? 0} />
            </div>
          )}
          {!batch && state.status === 'cancelled' && plot && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-white/[0.12] bg-[#0f0f0f] px-4 py-4">
              <p className="text-[13px] text-white/70">The audit was cancelled.</p>
              <button type="button" className={btnGhost} onClick={() => setPlot({ ...plot })}><Play className="h-3.5 w-3.5" /> Run it again</button>
            </div>
          )}
          {!batch && state.status === 'error' && <p role="alert" className="rounded-[4px] border border-[#fca5a5]/30 bg-[#fca5a5]/[0.05] px-4 py-3 text-[13px] text-[#fca5a5]">{state.error}</p>}
          {!batch && r && state.status === 'done' && <ResultView key={`${plot?.name}-${r.areaKm2}`} r={r} />}
        </div>
      </main>
    </div>
  );
}
