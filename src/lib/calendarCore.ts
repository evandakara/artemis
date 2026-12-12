// Pure AOI aggregation core, shared by the main thread (fallback) and the Web Worker.
// Imports only worker-safe modules: h3-js, @/data/historyApi (fetch), @/lib/aoi (pure math).
import { cellToLatLng } from 'h3-js';

import { fetchHexYear, type MonthBaseline } from '@/data/historyApi';
import { aoiBounds, aoiContains, type Aoi } from '@/lib/aoi';

import type { CalendarCell, CalendarData } from './calendarData';

const BASELINE_YEARS: [number, number] = [2001, 2025];
const ARCHIVE_YEARS = Array.from({ length: 2026 - 2000 + 1 }, (_, i) => 2000 + i);

export const cellKey = (year: number, month: number) => `${year}-${month}`;

function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function computeBaseline(cells: Map<string, CalendarCell>): Record<number, MonthBaseline> {
  const out: Record<number, MonthBaseline> = {};
  for (let month = 1; month <= 12; month++) {
    const values: number[] = [];
    for (let y = BASELINE_YEARS[0]; y <= BASELINE_YEARS[1]; y++) values.push(cells.get(cellKey(y, month))?.harmonized ?? 0);
    values.sort((a, b) => a - b);
    const mean = values.reduce((s, v) => s + v, 0) / values.length;
    const std = Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(values.length - 1, 1));
    const q25 = quantile(values, 0.25);
    const q75 = quantile(values, 0.75);
    out[month] = { median: quantile(values, 0.5), q25, q75, iqr: q75 - q25, std, mean };
  }
  return out;
}

export function scoreAgainst(baseline: MonthBaseline, value: number): { z: number | null; pct: number | null } {
  const spread = baseline.iqr > 0 ? baseline.iqr : baseline.std;
  return {
    z: spread > 0 ? (value - baseline.median) / spread : null,
    pct: baseline.median > 0 ? ((value - baseline.median) / baseline.median) * 100 : null,
  };
}

const hexCenterCache = new Map<string, [number, number]>();

function hexCenter(cell: string): [number, number] {
  let c = hexCenterCache.get(cell);
  if (!c) {
    c = cellToLatLng(cell) as [number, number];
    hexCenterCache.set(cell, c);
  }
  return c;
}

/** Aggregate harmonized hex values whose cell centre falls inside the AOI. */
export async function computeAoiCalendar(
  aoi: Aoi,
  onProgress?: (done: number, total: number) => void,
): Promise<CalendarData> {
  const b = aoiBounds(aoi);
  const cells = new Map<string, CalendarCell>();
  let done = 0;
  const now = new Date();
  const currentKey = cellKey(now.getFullYear(), now.getMonth() + 1);
  const elapsed = now.getDate() / new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();

  await Promise.all(ARCHIVE_YEARS.map(async (year) => {
    const hex = await fetchHexYear(year).catch(() => null);
    const sums = new Array(13).fill(0);
    if (hex) {
      const inside = hex.cells.map((id) => {
        const [lat, lng] = hexCenter(id);
        return lat >= b.minLat && lat <= b.maxLat && lng >= b.minLng && lng <= b.maxLng && aoiContains(aoi, lat, lng);
      });
      for (let i = 0; i < hex.value.length; i++) {
        if (inside[hex.cell[i]]) sums[hex.month[i]] += hex.value[i];
      }
    }
    for (let month = 1; month <= 12; month++) {
      if (year === 2000 && month < 11) continue;
      if (year === now.getFullYear() && month > now.getMonth() + 1) continue;
      const key = cellKey(year, month);
      const coverage = key === currentKey ? elapsed : 1;
      cells.set(key, {
        year, month, value: sums[month], harmonized: sums[month],
        projected: coverage > 0 ? sums[month] / coverage : sums[month], coverage, z: null, pct: null,
      });
    }
    onProgress?.(++done, ARCHIVE_YEARS.length);
  }));

  const baseline = computeBaseline(cells);
  for (const cell of cells.values()) Object.assign(cell, scoreAgainst(baseline[cell.month], cell.projected));
  return { source: 'aoi', supportsRaw: false, maskFixed: true, cells, baseline, years: ARCHIVE_YEARS };
}