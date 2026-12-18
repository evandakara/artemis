// EUDR post-2020 zero-burn screen and indicative burn-frequency statistics for a
// plot polygon, computed from the harmonized NASA FIRMS archive.
//
// Two evidence levels:
//  - cell level: national H3 res-7 hex files (~5 km² cells, 2000–2026, static heat
//    masked) for every cell that overlaps the plot. Available everywhere in Indonesia.
//  - detection level: 375 m / 1 km detections inside the exact polygon, for the five
//    provinces with detection archives, from 2021 (the EUDR window) onward.
import { cellToBoundary, latLngToCell, polygonToCells } from 'h3-js';

import { fetchArchiveHotspots, fetchHexYear } from '@/data/historyApi';
import { INDONESIA_PROVINCES } from '@/data/regions';
import { aoiAreaKm2, aoiContains, archiveCell, haversineKm, type LatLng } from '@/lib/aoi';
import { platformName } from '@/lib/platforms';

export const EUDR_CUTOFF = '2020-12-31';
const FIRST_POST_YEAR = 2021;
const ARCHIVE_YEARS = Array.from({ length: 2026 - 2000 + 1 }, (_, i) => 2000 + i);
/** Complete years used for burn frequency (2000 starts in November; 2026 is partial). */
const FULL_YEARS = ARCHIVE_YEARS.filter((y) => y >= 2001 && y <= 2025);
const INDONESIA_BBOX = { minLat: -11.5, maxLat: 6.5, minLng: 94.5, maxLng: 141.5 };
export const MAX_AREA_KM2 = 10_000;

export interface AuditPlot {
  name: string;
  source: 'demo' | 'upload' | 'dashboard';
  ring: LatLng[];
  note?: string;
}

export interface AuditDetection {
  date: string;
  time: string;
  lat: number;
  lng: number;
  sensor: string;
  satellite: string;
  confidence: number;
  frp: number;
  /** Distance from the detection centre to the plot boundary, km. */
  edgeKm: number;
  /** Half the detection's pixel size, km: how far the burning area may reach from the centre. */
  halfPixelKm: number;
}

/** Inside the plot and farther from the boundary than half a pixel. */
export const isCore = (d: AuditDetection): boolean => d.edgeKm > d.halfPixelKm;

export interface AuditResult {
  plot: AuditPlot;
  areaKm2: number;
  cells: string[];
  /** Harmonized fire cell-days in overlapping cells, per year and month. */
  monthly: { year: number; month: number; value: number }[];
  yearly: { year: number; value: number }[];
  post: {
    /** Cell-level fire cell-days on or after 2021-01-01. */
    cellDays: number;
    /** Exact in-polygon detections since 2021, or null where no detection archive exists. */
    detections: AuditDetection[] | null;
    /**
     * Detections since 2021 just outside the plot, whose pixel still reaches the boundary.
     * Context only: they never change the verdict. Null where no detection archive exists.
     */
    nearby: AuditDetection[] | null;
    province: { id: string; name: string } | null;
  };
  verdict: 'PASS' | 'FLAGGED';
  verdictBasis: 'detection' | 'cell';
  insurance: {
    burnYears: number;
    years: number;
    rate: number;
    ci: [number, number];
    meanReturnYears: number | null;
    lastBurnYear: number | null;
    tier: 'Low' | 'Moderate' | 'High';
  };
}

/**
 * Plain-language verdict. The screen measures satellite-detected burning, one indicator for
 * EUDR due diligence; it never states that a plot is EUDR compliant or not.
 */
export function verdictLabel(r: Pick<AuditResult, 'verdict'>): { title: string; short: string } {
  return r.verdict === 'PASS'
    ? { title: `No burning detected since ${EUDR_CUTOFF}`, short: 'No burning detected' }
    : { title: `Burning detected after ${EUDR_CUTOFF}: review needed`, short: 'Burning detected · review' };
}

/** Wilson score interval for a binomial proportion. */
export function wilson(k: number, n: number, z = 1.96): [number, number] {
  if (n === 0) return [0, 1];
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

/** Cells whose centre is inside the plot, plus every cell the boundary passes through. */
export function overlappingCells(ring: LatLng[]): string[] {
  const cells = new Set<string>(polygonToCells(ring, 7));
  for (let i = 0; i < ring.length; i++) {
    const [a, b] = [ring[i], ring[(i + 1) % ring.length]];
    const steps = Math.max(1, Math.ceil(haversineKm(a[0], a[1], b[0], b[1]) / 0.3));
    for (let s = 0; s <= steps; s++) {
      const lat = a[0] + ((b[0] - a[0]) * s) / steps;
      const lng = a[1] + ((b[1] - a[1]) * s) / steps;
      cells.add(latLngToCell(lat, lng, 7));
      cells.add(archiveCell(lat, lng)); // pipeline keys cells by the res-8 parent
    }
  }
  return [...cells];
}

export function cellOutline(cell: string): LatLng[] {
  return cellToBoundary(cell) as LatLng[];
}

/**
 * Detection-archive provinces whose bounding box touches the plot. Boxes overlap
 * and spill into neighbouring provinces, so this is only a candidate list: runAudit
 * checks that the loaded points actually cover the plot's burning cells.
 */
function candidateProvinces(ring: LatLng[]): { id: string; name: string }[] {
  const lats = ring.map((p) => p[0]);
  const lngs = ring.map((p) => p[1]);
  const [minLat, maxLat, minLng, maxLng] = [Math.min(...lats), Math.max(...lats), Math.min(...lngs), Math.max(...lngs)];
  return INDONESIA_PROVINCES.filter((r) => maxLat >= r.bbox.minLat && minLat <= r.bbox.maxLat && maxLng >= r.bbox.minLng && minLng <= r.bbox.maxLng).map((p) => ({ id: p.id, name: p.name }));
}

// ─── Geometry checks ───────────────────────────────────────────────────────────

/** Local flat projection in km around a reference latitude; fine at plot scale. */
function projector(lat0: number) {
  const kx = 111.32 * Math.cos((lat0 * Math.PI) / 180);
  return ([lat, lng]: LatLng): [number, number] => [lng * kx, lat * 110.57];
}

/** Shortest distance in km from a point to the plot boundary. */
export function distanceToBoundaryKm(ring: LatLng[], lat: number, lng: number): number {
  const proj = projector(lat);
  const [px, py] = proj([lat, lng]);
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = proj(ring[i]);
    const [bx, by] = proj(ring[(i + 1) % ring.length]);
    const dx = bx - ax;
    const dy = by - ay;
    const len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
    best = Math.min(best, Math.hypot(px - (ax + t * dx), py - (ay + t * dy)));
  }
  return best;
}

const inIndonesia = ([lat, lng]: LatLng) =>
  lat >= INDONESIA_BBOX.minLat && lat <= INDONESIA_BBOX.maxLat && lng >= INDONESIA_BBOX.minLng && lng <= INDONESIA_BBOX.maxLng;

/** True when two edges that do not share a vertex cross. Checked up to 3,000 vertices. */
export function selfIntersects(ring: LatLng[]): boolean {
  const n = ring.length;
  if (n < 4 || n > 3000) return false;
  const proj = projector(ring[0][0]);
  const p = ring.map(proj);
  const orient = (a: number[], b: number[], c: number[]) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  for (let i = 0; i < n; i++) {
    const a = p[i];
    const b = p[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue; // neighbours through the closing edge
      const c = p[j];
      const d = p[(j + 1) % n];
      if (orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0) return true;
    }
  }
  return false;
}

/** Vertices re-ordered by angle around their centre: fixes a scrambled vertex list. */
export function sortByAngle(ring: LatLng[]): LatLng[] {
  const cLat = ring.reduce((s, q) => s + q[0], 0) / ring.length;
  const cLng = ring.reduce((s, q) => s + q[1], 0) / ring.length;
  const kx = Math.cos((cLat * Math.PI) / 180);
  return [...ring].sort((a, b) => Math.atan2(a[0] - cLat, (a[1] - cLng) * kx) - Math.atan2(b[0] - cLat, (b[1] - cLng) * kx));
}

/** Convex hull (monotone chain): the outline around a set of points, e.g. field GPS points. */
export function convexHull(points: LatLng[]): LatLng[] {
  const pts = [...new Map(points.map((q) => [`${q[0]},${q[1]}`, q])).values()].sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  if (pts.length < 3) return pts;
  const cross = (o: LatLng, a: LatLng, b: LatLng) => (a[1] - o[1]) * (b[0] - o[0]) - (a[0] - o[0]) * (b[1] - o[1]);
  const lower: LatLng[] = [];
  for (const q of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: LatLng[] = [];
  for (const q of [...pts].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** Consecutive duplicate vertices removed, and a repeated closing vertex dropped. */
export function cleanRing(ring: LatLng[]): LatLng[] {
  const out = ring.filter((q, i) => i === 0 || q[0] !== ring[i - 1][0] || q[1] !== ring[i - 1][1]);
  if (out.length > 3 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1]) out.pop();
  return out;
}

export interface RingFix {
  label: string;
  /** What the fix does, in one sentence. */
  detail: string;
  apply: (ring: LatLng[]) => LatLng[];
}

export interface RingCheck {
  areaKm2: number;
  vertices: number;
  /** Stops the audit until fixed. */
  problem: string | null;
  /** One-click repairs that make sense for this ring, best first. */
  fixes: RingFix[];
  /** Fine to audit, but worth knowing. */
  notes: string[];
}

const SWAP: RingFix = {
  label: 'Swap latitude and longitude',
  detail: 'The columns look reversed: swapped, every vertex falls inside Indonesia.',
  apply: (ring) => ring.map(([a, b]) => [b, a] as LatLng),
};
const SORT: RingFix = {
  label: 'Re-order the vertices',
  detail: 'Keeps every point and connects them in order around the centre, so the outline no longer crosses itself.',
  apply: sortByAngle,
};
const HULL: RingFix = {
  label: 'Use the outer outline',
  detail: 'Draws the tightest outline around all points (for field GPS points rather than a traced boundary).',
  apply: convexHull,
};

/** Everything worth telling the user about a ring before the audit runs. */
export function inspectRing(raw: LatLng[]): RingCheck {
  const ring = cleanRing(raw);
  const base = { vertices: ring.length, areaKm2: ring.length >= 3 ? aoiAreaKm2({ kind: 'polygon', points: ring }) : 0, fixes: [] as RingFix[], notes: [] as string[] };
  if (ring.length < 3) return { ...base, problem: 'A plot needs at least three vertices.' };
  if (!ring.every(([lat, lng]) => Number.isFinite(lat) && Number.isFinite(lng))) {
    return { ...base, problem: 'Some coordinates are not numbers. Check for empty cells or text in the coordinate columns.' };
  }
  if (!ring.every(inIndonesia)) {
    const swapped = ring.every(([a, b]) => inIndonesia([b, a]));
    return swapped
      ? { ...base, problem: 'The coordinates fall outside Indonesia, but they fit if latitude and longitude are swapped.', fixes: [SWAP] }
      : { ...base, problem: 'Part of the plot is outside Indonesia. The 26-year archive covers Indonesia only, so this plot cannot be screened yet.' };
  }
  if (selfIntersects(ring)) {
    const sorted = sortByAngle(ring);
    const fixes = selfIntersects(sorted) ? [HULL] : [SORT, HULL];
    return {
      ...base,
      problem: 'The outline crosses itself, so its area cannot be measured. This usually means the vertices are out of order, or the file lists field points rather than a traced boundary.',
      fixes,
    };
  }
  if (base.areaKm2 > MAX_AREA_KM2) {
    return { ...base, problem: `The plot is ${Math.round(base.areaKm2).toLocaleString()} km². Audit plots must be under ${MAX_AREA_KM2.toLocaleString()} km² for now; split large concessions into parts.` };
  }
  if (raw.length !== ring.length) base.notes.push(`${raw.length - ring.length} repeated vertices were removed.`);
  if (base.areaKm2 < 0.01) base.notes.push('The plot is under 1 ha, smaller than one 375 m satellite pixel. Detections can only be placed to within a pixel.');
  return { ...base, problem: null };
}

/** Problems that stop an audit from running, or null. */
export function validatePlot(ring: LatLng[]): string | null {
  return inspectRing(ring).problem;
}

export async function runAudit(plot: AuditPlot, onProgress?: (done: number, total: number) => void): Promise<AuditResult> {
  const ring = cleanRing(plot.ring);
  const cells = overlappingCells(ring);
  const cellSet = new Set(cells);
  const sums = new Map<string, number>();
  /** Post-cutoff cell-days per overlapping cell, to check detection-archive coverage. */
  const postByCell = new Map<string, number>();
  let done = 0;
  const provinces = candidateProvinces(ring);
  const postYears = ARCHIVE_YEARS.filter((y) => y >= FIRST_POST_YEAR);
  const total = ARCHIVE_YEARS.length + provinces.length * postYears.length;

  await Promise.all(
    ARCHIVE_YEARS.map(async (year) => {
      const hex = await fetchHexYear(year);
      const idx = new Set<number>();
      hex.cells.forEach((c, i) => cellSet.has(c) && idx.add(i));
      for (let i = 0; i < hex.value.length; i++) {
        if (idx.has(hex.cell[i])) {
          const key = `${year}-${hex.month[i]}`;
          sums.set(key, (sums.get(key) ?? 0) + hex.value[i]);
          if (year >= FIRST_POST_YEAR) {
            const cell = hex.cells[hex.cell[i]];
            postByCell.set(cell, (postByCell.get(cell) ?? 0) + hex.value[i]);
          }
        }
      }
      onProgress?.(++done, total);
    }),
  );

  let detections: AuditDetection[] | null = null;
  let nearby: AuditDetection[] | null = null;
  let province: { id: string; name: string } | null = null;
  if (provinces.length) {
    const aoi = { kind: 'polygon' as const, points: ring };
    const coveredCells = new Set<string>();
    const found: AuditDetection[] = [];
    const near: AuditDetection[] = [];
    const lats = ring.map((q) => q[0]);
    const lngs = ring.map((q) => q[1]);
    // Pixels reach at most ~1 km from their centre at swath edges: a cheap box test first.
    const pad = 0.02;
    const box = { minLat: Math.min(...lats) - pad, maxLat: Math.max(...lats) + pad, minLng: Math.min(...lngs) - pad, maxLng: Math.max(...lngs) + pad };
    await Promise.all(
      provinces.flatMap((prov) =>
        postYears.map(async (year) => {
          const pts = await fetchArchiveHotspots(prov.id, year);
          onProgress?.(++done, total);
          for (const p of pts) {
            if (p.static || p.date <= EUDR_CUTOFF) continue;
            const cell = archiveCell(p.lat, p.lon);
            if (cellSet.has(cell)) coveredCells.add(cell);
            if (p.lat < box.minLat || p.lat > box.maxLat || p.lon < box.minLng || p.lon > box.maxLng) continue;
            const modis = p.sensor === 'MODIS';
            const halfPixelKm = (Math.max(p.scan, p.track) || (modis ? 1 : 0.375)) / 2;
            const edgeKm = distanceToBoundaryKm(ring, p.lat, p.lon);
            const inside = aoiContains(aoi, p.lat, p.lon);
            if (!inside && edgeKm > halfPixelKm) continue;
            (inside ? found : near).push({
              date: p.date, time: p.time, lat: p.lat, lng: p.lon, sensor: modis ? 'MODIS' : 'VIIRS',
              satellite: platformName(p.satellite), confidence: p.conf, frp: p.frp, edgeKm, halfPixelKm,
            });
          }
        }),
      ),
    );
    // Detection level is valid only if every overlapping cell that burned after the
    // cutoff has points in the loaded archives. Otherwise part of the plot lies in a
    // province without a detection archive, and the cell-level screen is used instead.
    const uncovered = [...postByCell].some(([cell, v]) => v > 0 && !coveredCells.has(cell));
    if (!uncovered) {
      const newestFirst = (a: AuditDetection, b: AuditDetection) => (a.date + a.time < b.date + b.time ? 1 : -1);
      detections = found.sort(newestFirst);
      nearby = near.sort(newestFirst);
      province = provinces.length === 1 ? provinces[0] : { id: provinces.map((p) => p.id).join('+'), name: provinces.map((p) => p.name).join(' / ') };
    }
  }

  const now = new Date();
  const monthly: AuditResult['monthly'] = [];
  for (const year of ARCHIVE_YEARS) {
    for (let month = 1; month <= 12; month++) {
      if (year === 2000 && month < 11) continue;
      if (year === now.getFullYear() && month > now.getMonth() + 1) continue;
      monthly.push({ year, month, value: Math.round((sums.get(`${year}-${month}`) ?? 0) * 100) / 100 });
    }
  }
  const yearly = ARCHIVE_YEARS.map((year) => ({ year, value: monthly.filter((m) => m.year === year).reduce((s, m) => s + m.value, 0) }));
  const postCellDays = yearly.filter((y) => y.year >= FIRST_POST_YEAR).reduce((s, y) => s + y.value, 0);

  const verdictBasis = detections ? 'detection' : 'cell';
  const flagged = detections ? detections.length > 0 : postCellDays > 0;

  const burnYearList = FULL_YEARS.filter((y) => (yearly.find((r) => r.year === y)?.value ?? 0) > 0);
  const k = burnYearList.length;
  const n = FULL_YEARS.length;
  const rate = k / n;
  const gaps = burnYearList.slice(1).map((y, i) => y - burnYearList[i]);
  const allBurnYears = yearly.filter((y) => y.value > 0).map((y) => y.year);

  return {
    plot,
    areaKm2: aoiAreaKm2({ kind: 'polygon', points: ring }),
    cells,
    monthly,
    yearly,
    post: { cellDays: postCellDays, detections, nearby, province },
    verdict: flagged ? 'FLAGGED' : 'PASS',
    verdictBasis,
    insurance: {
      burnYears: k,
      years: n,
      rate,
      ci: wilson(k, n),
      meanReturnYears: gaps.length ? gaps.reduce((s, g) => s + g, 0) / gaps.length : null,
      lastBurnYear: allBurnYears.length ? allBurnYears[allBurnYears.length - 1] : null,
      tier: rate >= 0.3 ? 'High' : rate >= 0.1 ? 'Moderate' : 'Low',
    },
  };
}

// ─── Input parsing ─────────────────────────────────────────────────────────────

type Position = number[];

function largestRing(rings: Position[][]): Position[] | null {
  let best: Position[] | null = null;
  let bestArea = -1;
  for (const r of rings) {
    const ring = r.map(([lng, lat]) => [lat, lng] as LatLng);
    const a = aoiAreaKm2({ kind: 'polygon', points: ring });
    if (a > bestArea) {
      bestArea = a;
      best = r;
    }
  }
  return best;
}

/** Outer ring of the largest polygon in a GeoJSON document, as [lat, lng]. */
export function parseGeoJson(text: string): { ring: LatLng[]; name?: string; parts: number } {
  const doc = JSON.parse(text) as Record<string, unknown>;
  const outerRings: Position[][] = [];
  let name: string | undefined;
  const visit = (g: Record<string, unknown> | null | undefined, props?: Record<string, unknown>) => {
    if (!g) return;
    if (g.type === 'FeatureCollection') (g.features as Record<string, unknown>[]).forEach((f) => visit(f));
    else if (g.type === 'Feature') visit(g.geometry as Record<string, unknown>, g.properties as Record<string, unknown>);
    else if (g.type === 'Polygon') outerRings.push((g.coordinates as Position[][])[0]);
    else if (g.type === 'MultiPolygon') (g.coordinates as Position[][][]).forEach((p) => outerRings.push(p[0]));
    else if (g.type === 'GeometryCollection') (g.geometries as Record<string, unknown>[]).forEach((x) => visit(x));
    if (!name && props) {
      const n = props.name ?? props.Name ?? props.NAME ?? props.id;
      if (typeof n === 'string' || typeof n === 'number') name = String(n);
    }
  };
  visit(doc);
  const outer = largestRing(outerRings);
  if (!outer) throw new Error('No Polygon or MultiPolygon found in the GeoJSON.');
  const ring = outer.map(([lng, lat]) => [lat, lng] as LatLng);
  if (ring.length > 3 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]) ring.pop();
  return { ring, name, parts: outerRings.length };
}

/** CSV with latitude and longitude columns (any order), one vertex per row. */
export function parseCsvRing(text: string): LatLng[] {
  const lines = text.trim().split(/\r*\n/);
  // Spreadsheets set to Indonesian or European locales write "-2,5;113,4": semicolon columns
  // with decimal commas. Pick the separator from the header row.
  const sep = lines[0].includes('\t') ? '\t' : lines[0].includes(';') ? ';' : ',';
  const rows = lines.map((l) => l.split(sep).map((c) => c.trim().replace(/^"|"$/g, '')));
  const num = (v: string) => Number(sep === ',' ? v : v.replace(',', '.'));
  const header = rows[0].map((h) => h.toLowerCase());
  const latIdx = header.findIndex((h) => ['lat', 'latitude', 'lintang', 'y'].includes(h));
  const lngIdx = header.findIndex((h) => ['lon', 'lng', 'long', 'longitude', 'bujur', 'x'].includes(h));
  if (latIdx < 0 || lngIdx < 0) throw new Error('The CSV needs a header row naming the latitude and longitude columns (for example lat, lon).');
  const ring = rows.slice(1).filter((r) => r.length > Math.max(latIdx, lngIdx) && r[latIdx] !== '').map((r) => [num(r[latIdx]), num(r[lngIdx])] as LatLng);
  if (ring.length > 3 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]) ring.pop();
  return ring;
}

// ─── Demo plots (real coordinates chosen from the processed archive) ───────────

const square = (lat: number, lng: number, h: number): LatLng[] => [
  [lat - h, lng - h], [lat - h, lng + h], [lat + h, lng + h], [lat + h, lng - h],
];

export const DEMO_PLOTS: (AuditPlot & { expect: string })[] = [
  {
    name: 'Demo plot A · Gayo Highlands smallholder plot',
    source: 'demo',
    ring: square(4.63, 96.86, 0.006),
    note: 'Fictional cooperative name; real coordinates near Takengon, Central Aceh (~1.3 × 1.3 km). Its archive cell burned once, in 2018; nothing since.',
    expect: 'No burning since 2020',
  },
  {
    name: 'Demo plot B · Kalimantan concession plot 4',
    source: 'demo',
    ring: [[-3.222, 112.664], [-3.222, 112.69], [-3.205, 112.69], [-3.205, 112.664]],
    note: 'Fictional plot name; real coordinates in Central Kalimantan (~1.9 × 2.9 km). Burned in 2015, 2019, 2023 and 2026.',
    expect: 'Recurring burns',
  },
];
