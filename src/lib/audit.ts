// EUDR post-2020 zero-burn screen and indicative burn-frequency statistics for a
// plot polygon, computed from the harmonized NASA FIRMS archive.
//
// Two evidence levels:
//  - cell level: national H3 res-7 hex files (~5 km² cells, 2000–2026, static heat
//    masked) for every cell that overlaps the plot. Available everywhere in Indonesia.
//  - detection level: 375 m / 1 km detections inside the exact polygon, for the five
//    provinces with detection archives, from 2021 (the EUDR window) onward.
import { cellToBoundary, cellToLatLng, cellToParent, latLngToCell, polygonToCells } from 'h3-js';

import { fetchArchiveHotspots, fetchHexYear, type HexYear } from '@/data/historyApi';
import { INDONESIA_PROVINCES } from '@/data/regions';
import { aoiAreaKm2, archiveCell, haversineKm, type LatLng } from '@/lib/aoi';
import { platformName } from '@/lib/platforms';
import { hexTilePath, type HexTileIndex } from '@/types/archive';

export const EUDR_CUTOFF = '2020-12-31';
const FIRST_POST_YEAR = 2021;
const ARCHIVE_YEARS = Array.from({ length: 2026 - 2000 + 1 }, (_, i) => 2000 + i);
/** Complete years used for burn frequency (2000 starts in November; 2026 is partial). */
const FULL_YEARS = ARCHIVE_YEARS.filter((y) => y >= 2001 && y <= 2025);
const INDONESIA_BBOX = { minLat: -11.5, maxLat: 6.5, minLng: 94.5, maxLng: 141.5 };
/** Large enough for a whole province (Central Kalimantan is about 154,000 km²). */
export const MAX_AREA_KM2 = 250_000;
/** Plots per batch upload. */
export const MAX_BATCH_PLOTS = 500;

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
    /** In-plot detections per year since 2021, split by position. Null without a detection archive. */
    byYear: { year: number; inside: number; edge: number }[] | null;
    /**
     * Burning cells since 2021 with no point in the detection archive, when detection-level
     * evidence was still used (the gap was under 1% of cell-days and detections were found).
     */
    coverageGap: { cells: number; cellDays: number } | null;
    /** Archive cells (~5 km²) with the most in-plot detections since 2021, busiest first. */
    topCells: { cell: string; lat: number; lng: number; count: number; lastDate: string }[] | null;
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

/**
 * Spatial index over one plot boundary, so large plots with thousands of vertices stay fast:
 * point-in-polygon tests only look at the edges in the point's latitude band, and the
 * distance to the boundary only at edges in nearby grid cells.
 */
export class RingIndex {
  private readonly kx: number;
  private readonly x: Float64Array;
  private readonly y: Float64Array;
  private readonly n: number;
  private readonly minX: number;
  private readonly minY: number;
  private readonly maxX: number;
  private readonly maxY: number;
  private readonly bandH: number;
  private readonly bands: number[][];
  private readonly cell: number;
  private readonly grid = new Map<string, number[]>();

  constructor(ring: LatLng[]) {
    const lat0 = ring.reduce((t, q) => t + q[0], 0) / ring.length;
    this.kx = 111.32 * Math.cos((lat0 * Math.PI) / 180);
    this.n = ring.length;
    this.x = Float64Array.from(ring, (q) => q[1] * this.kx);
    this.y = Float64Array.from(ring, (q) => q[0] * 110.57);
    this.minX = Math.min(...this.x);
    this.maxX = Math.max(...this.x);
    this.minY = Math.min(...this.y);
    this.maxY = Math.max(...this.y);
    const nBands = Math.max(1, Math.min(4096, this.n));
    this.bandH = Math.max((this.maxY - this.minY) / nBands, 1e-9);
    this.bands = Array.from({ length: nBands }, () => []);
    this.cell = Math.max(2, Math.max(this.maxX - this.minX, this.maxY - this.minY) / 400);
    for (let i = 0; i < this.n; i++) {
      const j = (i + 1) % this.n;
      const [y0, y1] = [Math.min(this.y[i], this.y[j]), Math.max(this.y[i], this.y[j])];
      for (let b = this.band(y0); b <= this.band(y1); b++) this.bands[b].push(i);
      const [x0, x1] = [Math.min(this.x[i], this.x[j]), Math.max(this.x[i], this.x[j])];
      for (let gx = Math.floor(x0 / this.cell); gx <= Math.floor(x1 / this.cell); gx++) {
        for (let gy = Math.floor(y0 / this.cell); gy <= Math.floor(y1 / this.cell); gy++) {
          const key = `${gx},${gy}`;
          const list = this.grid.get(key);
          if (list) list.push(i);
          else this.grid.set(key, [i]);
        }
      }
    }
  }

  private band(y: number): number {
    return Math.max(0, Math.min(this.bands.length - 1, Math.floor((y - this.minY) / this.bandH)));
  }

  contains(lat: number, lng: number): boolean {
    const px = lng * this.kx;
    const py = lat * 110.57;
    if (px < this.minX || px > this.maxX || py < this.minY || py > this.maxY) return false;
    let inside = false;
    for (const i of this.bands[this.band(py)]) {
      const j = (i + 1) % this.n;
      const [xi, yi, xj, yj] = [this.x[i], this.y[i], this.x[j], this.y[j]];
      if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  /** Distance in km to the nearest boundary edge, or Infinity when none is within `radiusKm`. */
  distanceWithin(lat: number, lng: number, radiusKm: number): number {
    const px = lng * this.kx;
    const py = lat * 110.57;
    const r = Math.ceil(radiusKm / this.cell);
    const gx0 = Math.floor(px / this.cell);
    const gy0 = Math.floor(py / this.cell);
    let best = Infinity;
    const seen = new Set<number>();
    for (let gx = gx0 - r; gx <= gx0 + r; gx++) {
      for (let gy = gy0 - r; gy <= gy0 + r; gy++) {
        for (const i of this.grid.get(`${gx},${gy}`) ?? []) {
          if (seen.has(i)) continue;
          seen.add(i);
          const j = (i + 1) % this.n;
          const dx = this.x[j] - this.x[i];
          const dy = this.y[j] - this.y[i];
          const len = dx * dx + dy * dy;
          const t = len ? Math.max(0, Math.min(1, ((px - this.x[i]) * dx + (py - this.y[i]) * dy) / len)) : 0;
          best = Math.min(best, Math.hypot(px - (this.x[i] + t * dx), py - (this.y[i] + t * dy)));
        }
      }
    }
    return best <= radiusKm ? best : Infinity;
  }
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
    return { ...base, problem: `The plot is ${Math.round(base.areaKm2).toLocaleString()} km². Audit plots must be under ${MAX_AREA_KM2.toLocaleString()} km², about the size of a large province; split it into parts.` };
  }
  if (raw.length !== ring.length) base.notes.push(`${raw.length - ring.length} repeated vertices were removed.`);
  if (base.areaKm2 < 0.01) base.notes.push('The plot is under 1 ha, smaller than one 375 m satellite pixel. Detections can only be placed to within a pixel.');
  if (base.areaKm2 > 10_000) base.notes.push('Large plot: the first audit reads the whole 26-year archive and can take a minute.');
  return { ...base, problem: null };
}

/** Problems that stop an audit from running, or null. */
export function validatePlot(ring: LatLng[]): string | null {
  return inspectRing(ring).problem;
}

// ─── Archive access ────────────────────────────────────────────────────────────

let tileIndex: Promise<HexTileIndex | null> | null = null;
const tileCache = new Map<string, Promise<HexYear | null>>();

/**
 * The tiled hex layout (AGENTS.md section 5) once area 1 publishes it. The dev server answers
 * a missing file with index.html, so anything that is not JSON counts as "no tiles yet".
 */
function fetchTileIndex(): Promise<HexTileIndex | null> {
  tileIndex ??= fetch('/data/hex/index.json')
    .then(async (r) => (r.ok && (r.headers.get('content-type') ?? '').includes('json') ? ((await r.json()) as HexTileIndex) : null))
    .catch(() => null);
  return tileIndex;
}

function fetchTile(year: number, tile: string): Promise<HexYear | null> {
  const key = `${year}/${tile}`;
  let p = tileCache.get(key);
  if (!p) {
    p = fetch(`/data/${hexTilePath(year, tile)}`).then((r) => (r.ok ? (r.json() as Promise<HexYear>) : null)).catch(() => null);
    tileCache.set(key, p);
  }
  return p;
}

/** One year of hex records for the given cells: only the tiles they touch, else the whole year. */
async function hexRecordsFor(year: number, cells: string[]): Promise<HexYear[]> {
  const index = await fetchTileIndex();
  if (!index) return [await fetchHexYear(year)];
  const available = new Set(index.tiles[String(year)] ?? []);
  const wanted = [...new Set(cells.map((c) => cellToParent(c, index.tileResolution)))].filter((t) => available.has(t));
  const tiles = await Promise.all(wanted.map((t) => fetchTile(year, t)));
  return tiles.filter((t): t is HexYear => t !== null);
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
      for (const hex of await hexRecordsFor(year, cells)) {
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
      }
      onProgress?.(++done, total);
    }),
  );

  let detections: AuditDetection[] | null = null;
  let nearby: AuditDetection[] | null = null;
  let province: { id: string; name: string } | null = null;
  let byYear: AuditResult['post']['byYear'] = null;
  let coverageGap: AuditResult['post']['coverageGap'] = null;
  let topCells: AuditResult['post']['topCells'] = null;
  if (provinces.length) {
    const index = new RingIndex(ring);
    const coveredCells = new Set<string>();
    const found: AuditDetection[] = [];
    const near: AuditDetection[] = [];
    const lats = ring.map((q) => q[0]);
    const lngs = ring.map((q) => q[1]);
    // MODIS pixels reach up to ~2.4 km from their centre at swath edges: a cheap box test first.
    const pad = 0.03;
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
            const inside = index.contains(p.lat, p.lon);
            // Exact distance only matters near the boundary: Infinity means "farther than half a pixel".
            const edgeKm = index.distanceWithin(p.lat, p.lon, halfPixelKm);
            if (!inside && edgeKm === Infinity) continue;
            (inside ? found : near).push({
              date: p.date, time: p.time, lat: p.lat, lng: p.lon, sensor: modis ? 'MODIS' : 'VIIRS',
              satellite: platformName(p.satellite), confidence: p.conf, frp: p.frp, edgeKm, halfPixelKm,
            });
          }
        }),
      ),
    );
    // Detection level needs the detection archive to cover the cells that burned after the
    // cutoff. A large plot can have a stray cell with a fraction of a cell-day and no matching
    // point, so a gap under 1% of the cell-days is tolerated, but only when detections were
    // found: a gap can never turn into "no burning detected". Otherwise part of the plot lies
    // outside the detection archive and the conservative cell-level screen is used instead.
    const gap = [...postByCell].filter(([cell, v]) => v > 0 && !coveredCells.has(cell));
    const gapDays = gap.reduce((t, [, v]) => t + v, 0);
    const totalDays = [...postByCell.values()].reduce((t, v) => t + v, 0);
    const usable = gap.length === 0 || (found.length > 0 && gapDays <= 0.01 * totalDays);
    if (usable) {
      coverageGap = gap.length ? { cells: gap.length, cellDays: Math.round(gapDays * 100) / 100 } : null;
      const newestFirst = (a: AuditDetection, b: AuditDetection) => (a.date + a.time < b.date + b.time ? 1 : -1);
      detections = found.sort(newestFirst);
      nearby = near.sort(newestFirst);
      byYear = postYears.map((year) => {
        const ofYear = found.filter((d) => d.date.startsWith(String(year)));
        const inside = ofYear.filter(isCore).length;
        return { year, inside, edge: ofYear.length - inside };
      });
      const perCell = new Map<string, { count: number; lastDate: string }>();
      for (const d of found) {
        const c = archiveCell(d.lat, d.lng);
        const e = perCell.get(c);
        if (e) {
          e.count++;
          if (d.date > e.lastDate) e.lastDate = d.date;
        } else perCell.set(c, { count: 1, lastDate: d.date });
      }
      topCells = [...perCell]
        .sort((a, b) => b[1].count - a[1].count)
        .slice(0, 8)
        .map(([cell, e]) => {
          const [lat, lng] = cellToLatLng(cell);
          return { cell, lat, lng, ...e };
        });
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
    post: { cellDays: postCellDays, detections, nearby, province, byYear, topCells, coverageGap },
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

// ─── Batch input ───────────────────────────────────────────────────────────────

export interface ParsedPlot {
  name: string;
  ring: LatLng[];
  note?: string;
}

const outerRingOf = (g: Record<string, unknown>): { ring: Position[] | null; parts: number } => {
  if (g.type === 'Polygon') return { ring: (g.coordinates as Position[][])[0] ?? null, parts: 1 };
  if (g.type === 'MultiPolygon') {
    const outers = (g.coordinates as Position[][][]).map((q) => q[0]);
    return { ring: largestRing(outers), parts: outers.length };
  }
  return { ring: null, parts: 0 };
};

const featureName = (props: Record<string, unknown> | undefined, fallback: string): string => {
  const keys = ['plot_id', 'plot', 'name', 'Name', 'NAME', 'nama', 'id', 'ID', 'kode'];
  for (const k of keys) {
    const v = props?.[k];
    if (typeof v === 'string' || typeof v === 'number') return String(v);
  }
  return fallback;
};

/**
 * Every plot in a file. A GeoJSON FeatureCollection gives one plot per polygon feature; a CSV
 * with a plot column (plot_id, plot, id, name, nama, kode) gives one plot per value, in file
 * order. Anything else is a single plot.
 */
export function parsePlots(text: string, fileName: string): ParsedPlot[] {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.csv') || lower.endsWith('.txt')) return parseCsvPlots(text, fileName);
  const doc = JSON.parse(text) as Record<string, unknown>;
  const features = doc.type === 'FeatureCollection' ? (doc.features as Record<string, unknown>[]) : [];
  const polygons = features.filter((f) => {
    const g = f.geometry as Record<string, unknown> | null;
    return g && (g.type === 'Polygon' || g.type === 'MultiPolygon');
  });
  if (polygons.length <= 1) {
    const g = parseGeoJson(text);
    return [{ name: g.name ? `${g.name} (${fileName})` : fileName, ring: g.ring, note: g.parts > 1 ? `The file has ${g.parts} polygons; the largest was audited.` : undefined }];
  }
  return polygons.map((f, i) => {
    const { ring, parts } = outerRingOf(f.geometry as Record<string, unknown>);
    const latLng = cleanRing((ring ?? []).map(([lng, lat]) => [lat, lng] as LatLng));
    return {
      name: featureName(f.properties as Record<string, unknown> | undefined, `Plot ${i + 1}`),
      ring: latLng,
      note: parts > 1 ? `${parts} polygons; the largest was audited.` : undefined,
    };
  });
}

function parseCsvPlots(text: string, fileName: string): ParsedPlot[] {
  const lines = text.trim().split(/\r*\n/);
  const sep = lines[0].includes('\t') ? '\t' : lines[0].includes(';') ? ';' : ',';
  const header = lines[0].split(sep).map((h) => h.trim().replace(/^"|"$/g, '').toLowerCase());
  const plotIdx = header.findIndex((h) => ['plot_id', 'plot', 'id', 'name', 'nama', 'kode', 'plot_name'].includes(h));
  if (plotIdx < 0) return [{ name: fileName, ring: parseCsvRing(text) }];
  const groups = new Map<string, string[]>();
  for (const line of lines.slice(1)) {
    const id = line.split(sep)[plotIdx]?.trim().replace(/^"|"$/g, '');
    if (!id) continue;
    const rows = groups.get(id);
    if (rows) rows.push(line);
    else groups.set(id, [line]);
  }
  return [...groups].map(([id, rows]) => ({ name: id, ring: parseCsvRing([lines[0], ...rows].join('\n')) }));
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
