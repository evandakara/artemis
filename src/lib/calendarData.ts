// Builds the Year × Month burning calendar from the harmonized archive, either for an
// exported region (full detail) or for any drawn / point AOI (aggregated from H3 hexes).
import {
  fetchRegionCalendar,
  type CalendarVariant,
  type MonthBaseline,
  type MonthRecord,
} from '@/data/historyApi';
import { type Aoi } from '@/lib/aoi';
import { cellKey, computeAoiCalendar } from './calendarCore';

export type CalendarMode = 'harmonized' | 'raw';

export interface CalendarCell {
  year: number;
  month: number;
  /** Value shown for the active mode (harmonized cell-days or raw detections). */
  value: number;
  harmonized: number;
  /** Full-month projection for the current partial month. */
  projected: number;
  coverage: number;
  z: number | null;
  pct: number | null;
  record?: MonthRecord;
}

export interface CalendarData {
  source: 'region' | 'aoi';
  regionId?: string;
  supportsRaw: boolean;
  /** Custom AOIs only use the masked hex grid. */
  maskFixed: boolean;
  cells: Map<string, CalendarCell>;
  baseline: Record<number, MonthBaseline>;
  years: number[];
}

/** Regions with exported archive files. */
export const ARCHIVE_REGIONS = new Set([
  'indonesia', 'id-riau', 'id-jambi', 'id-south-sumatra', 'id-west-kalimantan', 'id-central-kalimantan',
]);

export { cellKey };

export async function loadRegionCalendar(
  regionId: string,
  variant: CalendarVariant,
  mode: CalendarMode,
): Promise<CalendarData> {
  const cal = await fetchRegionCalendar(regionId);
  const v = cal.variants[variant];
  const cells = new Map<string, CalendarCell>();
  for (const r of v.months) {
    cells.set(cellKey(r.year, r.month), {
      year: r.year,
      month: r.month,
      value: mode === 'raw' ? r.rawPoints : r.harmonized,
      harmonized: r.harmonized,
      projected: r.projected,
      coverage: r.coverage,
      z: r.z,
      pct: r.pct,
      record: r,
    });
  }
  const baseline = Object.fromEntries(Object.entries(v.baseline).map(([m, b]) => [Number(m), b]));
  return {
    source: 'region', regionId, supportsRaw: true, maskFixed: false, cells, baseline,
    years: [...new Set(v.months.map((r) => r.year))].sort((a, b) => a - b),
  };
}

/** Main-thread fallback. The worker (`src/lib/calendar.worker.ts`) calls `computeAoiCalendar` directly. */
export function loadAoiCalendar(aoi: Aoi, onProgress?: (done: number, total: number) => void): Promise<CalendarData> {
  return computeAoiCalendar(aoi, onProgress);
}

/** Plain-language reading of an anomaly Z-score (IQR units). */
export function describeAnomaly(z: number | null): { label: string; tone: 'clear' | 'advisory' | 'watch' | 'warning' | 'extreme' } {
  if (z === null) return { label: 'No baseline spread', tone: 'advisory' };
  if (z >= 3) return { label: 'Extreme · far above normal', tone: 'extreme' };
  if (z >= 1.5) return { label: 'Well above normal', tone: 'warning' };
  if (z >= 0.5) return { label: 'Above normal', tone: 'watch' };
  if (z > -0.5) return { label: 'Near normal', tone: 'clear' };
  return { label: 'Below normal', tone: 'clear' };
}