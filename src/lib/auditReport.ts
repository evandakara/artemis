// Exports for the /audit portal: a printable EUDR due-diligence supporting statement
// (save as PDF) and a 20-year audit log CSV.
import { EUDR_CUTOFF, isCore, verdictLabel, type AuditDetection, type AuditResult } from '@/lib/audit';
import { toCsv } from '@/lib/csvExport';
import { barsSvg, esc } from '@/lib/dossier';

const pct = (v: number) => `${(v * 100).toFixed(0)}%`;
const edgeMetres = (d: AuditDetection) => (Number.isFinite(d.edgeKm) ? Math.round(d.edgeKm * 1000) : '');
const areaText = (km2: number) => (km2 < 1 ? `${(km2 * 100).toFixed(1)} ha` : `${km2.toLocaleString(undefined, { maximumFractionDigits: 2 })} km² (${Math.round(km2 * 100).toLocaleString()} ha)`);
const VERTEX_LIMIT = 40;

export function auditSlug(r: AuditResult): string {
  const [lat, lng] = r.plot.ring[0];
  return `artemis_eudr_${lat.toFixed(3)}_${lng.toFixed(3)}`;
}

export function auditCsv(r: AuditResult): string {
  const rows: unknown[][] = r.monthly.map((m) => [
    'month', `${m.year}-${String(m.month).padStart(2, '0')}`, m.value, '', '', '', '', '', '', '', '', '',
  ]);
  for (const d of r.post.detections ?? []) {
    rows.push(['detection', d.date, '', d.time, d.lat.toFixed(5), d.lng.toFixed(5), d.sensor, d.satellite, d.confidence, d.frp, isCore(d) ? 'inside' : 'edge', edgeMetres(d)]);
  }
  for (const d of r.post.nearby ?? []) {
    rows.push(['nearby', d.date, '', d.time, d.lat.toFixed(5), d.lng.toFixed(5), d.sensor, d.satellite, d.confidence, d.frp, 'outside', edgeMetres(d)]);
  }
  const head = [
    `# ARTEMIS 20-year audit log · ${r.plot.name}`,
    `# Plot vertices (lat lon): ${r.plot.ring.map(([a, b]) => `${a.toFixed(5)} ${b.toFixed(5)}`).join('; ')}`,
    `# Result: ${verdictLabel(r).title} (post-${EUDR_CUTOFF} burn screen, ${r.verdictBasis}-level evidence)`,
    '# Scope: satellite-detected fire only, one indicator for EUDR due diligence; not a compliance decision',
    `# month rows: MODIS-equivalent fire cell-days in ${r.cells.length} H3 res-7 cells overlapping the plot (static heat masked)`,
    `# detection rows: NASA FIRMS detections inside the exact polygon after ${EUDR_CUTOFF}${r.post.detections ? '' : ' (no detection archive for this province: none listed)'}; position "edge" = within half a pixel of the boundary`,
    '# nearby rows: detections just outside whose pixel reaches the boundary (context only, not counted)',
    '# edge_distance_m: distance from the detection centre to the plot boundary (blank = farther than half a pixel)',
  ].join('\n');
  return `${head}\n${toCsv(['record_type', 'period', 'cell_days', 'time_utc', 'lat', 'lon', 'sensor', 'satellite', 'confidence', 'frp_mw', 'position', 'edge_distance_m'], rows)}`;
}

const STYLE = `
body{font:13px/1.5 Inter,system-ui,sans-serif;color:#111;max-width:760px;margin:24px auto;padding:0 16px;background:#fff}
h1{font-size:20px;margin:0 0 2px}h2{font-size:14px;margin:22px 0 6px;border-bottom:1px solid #ccc;padding-bottom:3px;text-transform:uppercase;letter-spacing:.04em}
h3{font-size:16px;margin:0 0 4px}
.meta{color:#444;font-size:12px}table{border-collapse:collapse;width:100%;font-size:11px}td,th{border:1px solid #ccc;padding:3px 5px;text-align:left}th{background:#f2f2f2}
dl{display:grid;grid-template-columns:200px 1fr;gap:2px 12px;margin:0}dt{color:#555}dd{margin:0;font-variant-numeric:tabular-nums}
figure{margin:10px 0}figcaption{font-size:12px;font-weight:600;margin-bottom:4px}.note{border:1px solid #bbb;background:#f7f7f7;padding:8px 10px;font-size:12px}
.verdict{display:inline-block;padding:6px 14px;border:2px solid;font-weight:700;letter-spacing:.04em;border-radius:3px}
.ok{color:#1a7f37;border-color:#1a7f37}.bad{color:#b10026;border-color:#b10026}.fix{color:#9a5b00}
.plot{break-before:page;padding-top:4px}
.bar{display:flex;gap:8px;margin:12px 0}.bar button{font:inherit;padding:6px 12px;border:1px solid #111;background:#111;color:#fff;border-radius:3px;cursor:pointer}
@media print{.bar{display:none}body{margin:0}h2{break-after:avoid}table,figure{break-inside:avoid}}
`;

const LIMITATIONS = `<p class="note">EUDR requires deforestation-free and legally produced commodities. This report screens one indicator only: satellite-detected burning. "No burning detected" does not prove the absence of deforestation by other means (clearing without fire, logging), and fires under persistent cloud or smaller than the sensor detection limit can be missed. "Burning detected" means thermal anomalies were observed; it does not establish cause or responsibility and needs field and land-cover verification. Detection positions carry pixel-size uncertainty (375 m to 1 km at nadir, larger at swath edges).</p>
<p class="meta">Data: NASA FIRMS (MODIS C6.1; VIIRS S-NPP, NOAA-20, NOAA-21), geoBoundaries. Method: VIIRS cell-days scaled to MODIS-equivalent with a per-month calibration factor (log R² 0.97).</p>`;

const generatedAt = () => new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC';

function shell(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>${STYLE}</style></head><body>
<div class="bar"><button onclick="window.print()">Print / save as PDF</button></div>
${body}
</body></html>`;
}

/** Sections 1–5 for one plot; shared by the single report and each plot of a batch report. */
function plotSections(r: AuditResult, detLimit: number): string {
  const years = r.yearly.map((y) => String(y.year));
  const cutIdx = r.yearly.findIndex((y) => y.year >= 2021);
  const dets = r.post.detections;
  const ins = r.insurance;
  const label = verdictLabel(r);
  const core = dets ? dets.filter(isCore).length : 0;
  const nearby = r.post.nearby;
  const ring = r.plot.ring;
  const vertexList = ring.slice(0, VERTEX_LIMIT).map(([a, b]) => `${a.toFixed(5)}, ${b.toFixed(5)}`).join('<br>')
    + (ring.length > VERTEX_LIMIT ? `<br>… ${ring.length - VERTEX_LIMIT} more; the audit log CSV lists every vertex.` : '');
  const detRows = (dets ?? [])
    .slice(0, detLimit)
    .map((d) => `<tr><td>${d.date}</td><td>${esc(d.time)}</td><td>${d.lat.toFixed(4)}, ${d.lng.toFixed(4)}</td><td>${d.sensor} ${esc(d.satellite)}</td><td>${d.confidence}</td><td>${d.frp.toFixed(1)}</td><td>${isCore(d) ? 'inside' : `edge (${Math.round(d.edgeKm * 1000)} m in)`}</td></tr>`)
    .join('');
  const yearRows = (r.post.byYear ?? []).filter((y) => y.inside + y.edge > 0).map((y) => `<tr><td>${y.year}</td><td>${y.inside}</td><td>${y.edge}</td></tr>`).join('');
  const cellRows = (r.post.topCells ?? []).map((c) => `<tr><td>${c.lat.toFixed(4)}, ${c.lng.toFixed(4)}</td><td>${c.count}</td><td>${c.lastDate}</td></tr>`).join('');

  return `<h2>1. Plot</h2>
<dl>
<dt>Plot</dt><dd>${esc(r.plot.name)}</dd>
<dt>Area</dt><dd>${areaText(r.areaKm2)}</dd>
<dt>Province</dt><dd>${esc(r.post.province?.name ?? 'Outside the five detection-archive provinces')}</dd>
${r.plot.note ? `<dt>Note</dt><dd>${esc(r.plot.note)}</dd>` : ''}
<dt>Vertices (lat, lon, WGS84)</dt><dd>${vertexList}</dd>
</dl>

<h2>2. Post-${EUDR_CUTOFF} burn screen</h2>
<p><span class="verdict ${r.verdict === 'PASS' ? 'ok' : 'bad'}">${esc(label.title)}</span></p>
<p><strong>Rule:</strong> no burning is reported when no satellite fire detection (static industrial and volcanic heat removed) falls ${r.verdictBasis === 'detection' ? 'inside the plot polygon' : 'in any ~5 km² archive cell overlapping the plot'} after ${EUDR_CUTOFF}.</p>
<dl>
<dt>Evidence level</dt><dd>${r.verdictBasis === 'detection' ? 'Detection level: 375 m VIIRS / 1 km MODIS points tested against the exact polygon' : 'Cell level: H3 resolution-7 cells (~5 km²) overlapping the plot. Conservative: fires near but outside the plot also count.'}</dd>
<dt>Detections in plot since 2021</dt><dd>${dets ? `${dets.length.toLocaleString()} on ${new Set(dets.map((d) => d.date)).size} days` : 'not available for this province'}</dd>
${dets && dets.length ? `<dt>Of which at the edge</dt><dd>${(dets.length - core).toLocaleString()} within half a pixel of the boundary (the fire may be just outside); ${core.toLocaleString()} well inside</dd>` : ''}
${nearby && nearby.length ? `<dt>Just outside (not counted)</dt><dd>${nearby.length.toLocaleString()} detections whose pixel reaches the boundary</dd>` : ''}
<dt>Cell-days in overlapping cells since 2021</dt><dd>${r.post.cellDays.toFixed(1)} across ${r.cells.length.toLocaleString()} cells</dd>
${r.post.coverageGap ? `<dt>Coverage gap</dt><dd>${r.post.coverageGap.cells} burning cell(s) with no matching detections (${r.post.coverageGap.cellDays} cell-days, under 1% of the total); a few detections may be missing from the list</dd>` : ''}
</dl>
${yearRows ? `<figure><figcaption>Detections inside the plot per year</figcaption><table><tr><th>Year</th><th>Well inside</th><th>At the edge</th></tr>${yearRows}</table></figure>` : ''}
${cellRows && (dets?.length ?? 0) > 20 ? `<figure><figcaption>Busiest ~5 km² archive cells since 2021</figcaption><table><tr><th>Cell centre (lat, lon)</th><th>Detections</th><th>Latest</th></tr>${cellRows}</table></figure>` : ''}

<h2>3. Twenty-year burn history</h2>
${barsSvg(r.yearly.map((y) => y.value), years, { title: 'MODIS-equivalent fire cell-days per year in cells overlapping the plot (dark = after the EUDR cutoff)', unit: 'cell-days', markFrom: cutIdx })}

<h2>4. Indicative burn frequency</h2>
<dl>
<dt>Years with burning</dt><dd>${ins.burnYears} of ${ins.years} complete years (2001–2025)</dd>
<dt>Annualized burn rate</dt><dd>${pct(ins.rate)} per year (95% Wilson interval ${pct(ins.ci[0])}–${pct(ins.ci[1])})</dd>
<dt>Mean return interval</dt><dd>${ins.meanReturnYears ? `${ins.meanReturnYears.toFixed(1)} years` : 'n/a'}</dd>
<dt>Last burn year</dt><dd>${ins.lastBurnYear ?? 'none in archive'}</dd>
</dl>
<p class="meta">Indicative statistics at cell level, not an underwriting decision.</p>

${dets && dets.length && detLimit > 0 ? `<h2>5. Detections inside the plot since 2021</h2><table><tr><th>Date</th><th>UTC</th><th>Lat, lon</th><th>Sensor</th><th>Conf.</th><th>FRP MW</th><th>Position</th></tr>${detRows}</table>${dets.length > detLimit ? `<p class="meta">Newest ${detLimit} shown; the audit log CSV has all ${dets.length.toLocaleString()}.</p>` : ''}` : ''}`;
}

export function auditStatementHtml(r: AuditResult): string {
  return shell(`Satellite burn screening report · ${r.plot.name}`, `<h1>Satellite Burn Screening Report</h1>
<p class="meta">Supporting evidence for EUDR due diligence (Regulation (EU) 2023/1115). This report screens one indicator, satellite-detected burning; it is not a compliance decision. Generated ${generatedAt()} by ARTEMIS from the harmonized NASA FIRMS MODIS + VIIRS archive (Nov 2000 – present).</p>
${plotSections(r, 150)}
<h2>Limitations</h2>
${LIMITATIONS}`);
}

// ─── Batch exports ─────────────────────────────────────────────────────────────

/** One row per plot of a batch; `result` is missing for plots that were not audited. */
export interface BatchRow {
  name: string;
  areaKm2: number;
  vertices: number;
  status: 'done' | 'needs-fix' | 'error' | 'queued' | 'running';
  problem?: string;
  result?: AuditResult;
}

const statusText = (row: BatchRow) =>
  row.result ? verdictLabel(row.result).short : row.status === 'needs-fix' ? 'Needs a fix' : row.status === 'error' ? 'Audit failed' : 'Not audited';

export function auditBatchCsv(rows: BatchRow[], fileName: string): string {
  const head = [
    `# ARTEMIS batch burn screen · ${fileName} · ${rows.length} plots · generated ${generatedAt()}`,
    `# Post-${EUDR_CUTOFF} burn screen: satellite-detected fire only, one indicator for EUDR due diligence; not a compliance decision`,
    '# detections_inside / detections_edge: in-plot detections since 2021 (edge = within half a pixel of the boundary); blank where no detection archive exists',
  ].join('\n');
  const data = rows.map((row) => {
    const r = row.result;
    const dets = r?.post.detections;
    const core = dets ? dets.filter(isCore).length : null;
    return [
      row.name, row.areaKm2.toFixed(3), row.vertices, statusText(row), r?.verdictBasis ?? '',
      dets ? core : '', dets && core !== null ? dets.length - core : '', r?.post.nearby?.length ?? '',
      r ? r.post.cellDays.toFixed(1) : '', r ? `${r.insurance.burnYears}/${r.insurance.years}` : '', r?.insurance.tier ?? '',
      r?.insurance.lastBurnYear ?? '', row.problem ?? '',
    ];
  });
  return `${head}\n${toCsv(['plot', 'area_km2', 'vertices', 'result', 'evidence_level', 'detections_inside', 'detections_edge', 'detections_just_outside', 'cell_days_since_2021', 'burn_years_2001_2025', 'recurrence_tier', 'last_burn_year', 'problem'], data)}`;
}

export function auditBatchHtml(rows: BatchRow[], fileName: string): string {
  const done = rows.filter((r) => r.result);
  const burning = done.filter((r) => r.result!.verdict !== 'PASS').length;
  const summary = rows.map((row, i) => {
    const r = row.result;
    const dets = r?.post.detections;
    const cls = r ? (r.verdict === 'PASS' ? 'ok' : 'bad') : 'fix';
    return `<tr><td>${i + 1}</td><td>${esc(row.name)}</td><td>${row.areaKm2 < 1 ? `${(row.areaKm2 * 100).toFixed(1)} ha` : `${row.areaKm2.toFixed(2)} km²`}</td><td class="${cls}">${esc(statusText(row))}</td><td>${dets ? dets.length.toLocaleString() : r ? 'cell level' : ''}</td><td>${r?.insurance.tier ?? ''}</td></tr>`;
  }).join('');
  const plots = done.map((row) => `<section class="plot"><h3>Plot ${rows.indexOf(row) + 1} of ${rows.length} · ${esc(row.name)}</h3>${plotSections(row.result!, 40)}</section>`).join('');
  return shell(`Batch burn screening report · ${fileName}`, `<h1>Batch Satellite Burn Screening Report</h1>
<p class="meta">Supporting evidence for EUDR due diligence (Regulation (EU) 2023/1115). Screens one indicator, satellite-detected burning; not a compliance decision. Source file: ${esc(fileName)}. Generated ${generatedAt()} by ARTEMIS.</p>
<h2>Summary</h2>
<dl>
<dt>Plots in the file</dt><dd>${rows.length}</dd>
<dt>Audited</dt><dd>${done.length}</dd>
<dt>Burning detected after ${EUDR_CUTOFF}</dt><dd>${burning}</dd>
<dt>No burning detected</dt><dd>${done.length - burning}</dd>
${rows.length > done.length ? `<dt>Not audited</dt><dd>${rows.length - done.length} (boundary needs a fix, or the audit failed)</dd>` : ''}
</dl>
<table style="margin-top:10px"><tr><th>#</th><th>Plot</th><th>Area</th><th>Result</th><th>Detections in plot</th><th>Recurrence</th></tr>${summary}</table>
<h2>Limitations</h2>
${LIMITATIONS}
${plots}`);
}
