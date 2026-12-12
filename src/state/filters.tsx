// Dashboard filter state shared by the control bar, map, calendar and exports.
// Everything except the transient draw mode is mirrored in the URL so a view can be shared.
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';

import { DEFAULT_AOI, decodeAoi, encodeAoi, type Aoi } from '@/lib/aoi';
import { RAMP_IDS, type RampId } from '@/lib/colorRamps';
import { RESEARCH_PANELS, type ResearchPanelId } from '@/state/researchPanels';
import { ARCHIVE_START, clampYm, currentYearMonth, parseYm, ymKey, ymString, type YearMonth } from '@/state/yearMonth';

export type DrawMode = 'none' | 'point' | 'polygon';
export type { ResearchPanelId };

export interface Filters {
  aoi: Aoi;
  start: YearMonth;
  end: YearMonth;
  ramp: RampId;
  maskStatic: boolean;
  /** Month selected on the calendar; drives the map. Null = live view. */
  focus: YearMonth | null;
  /** Calendar value mode. */
  mode: 'harmonized' | 'raw';
  /** Research panels the user has opened (`?open=calendar,haze`); their code loads only then. */
  open: ResearchPanelId[];
}

function readFilters(params: URLSearchParams): Filters {
  const now = currentYearMonth();
  let start = clampYm(parseYm(params.get('from')) ?? ARCHIVE_START);
  let end = clampYm(parseYm(params.get('to')) ?? now);
  if (ymKey(start) > ymKey(end)) [start, end] = [end, start];
  const ramp = params.get('ramp') as RampId | null;
  return {
    aoi: decodeAoi(params) ?? DEFAULT_AOI,
    start,
    end,
    ramp: ramp && RAMP_IDS.includes(ramp) ? ramp : 'viridis',
    maskStatic: params.get('mask') !== '0',
    focus: (() => {
      const f = parseYm(params.get('month'));
      return f ? clampYm(f) : null;
    })(),
    mode: params.get('mode') === 'raw' ? 'raw' : 'harmonized',
    open: (params.get('open') ?? '')
      .split(',')
      .filter((id): id is ResearchPanelId => (RESEARCH_PANELS as readonly string[]).includes(id)),
  };
}

function writeFilters(f: Filters): URLSearchParams {
  const params = new URLSearchParams(encodeAoi(f.aoi));
  params.set('from', ymString(f.start));
  params.set('to', ymString(f.end));
  params.set('ramp', f.ramp);
  if (!f.maskStatic) params.set('mask', '0');
  if (f.focus) params.set('month', ymString(f.focus));
  if (f.mode === 'raw') params.set('mode', 'raw');
  // Kept in display order so the same set of panels always gives the same URL.
  const open = RESEARCH_PANELS.filter((id) => f.open.includes(id));
  if (open.length) params.set('open', open.join(','));
  return params;
}

interface FiltersContextValue extends Filters {
  setFilters: (patch: Partial<Filters>) => void;
  /** Opens or closes one research panel, reading the latest URL so rapid toggles never drop. */
  togglePanel: (id: ResearchPanelId) => void;
  drawMode: DrawMode;
  setDrawMode: (mode: DrawMode) => void;
}

const FiltersContext = createContext<FiltersContextValue | null>(null);

export function FiltersProvider({ children }: { children: ReactNode }) {
  const [params, setParams] = useSearchParams();
  const [drawMode, setDrawMode] = useState<DrawMode>('none');
  const filters = useMemo(() => readFilters(params), [params]);

  // React Router hands functional updates the params of the last render, so two updates in
  // one tick would overwrite each other. Track the latest written params ourselves.
  const latest = useRef(params);
  latest.current = params;
  const update = useCallback((next: (f: Filters) => Filters) => {
    const written = writeFilters(next(readFilters(latest.current)));
    latest.current = written;
    setParams(written, { replace: true });
  }, [setParams]);

  const setFilters = useCallback((patch: Partial<Filters>) => update((f) => ({ ...f, ...patch })), [update]);

  const togglePanel = useCallback(
    (id: ResearchPanelId) => update((f) => ({ ...f, open: f.open.includes(id) ? f.open.filter((p) => p !== id) : [...f.open, id] })),
    [update],
  );

  const value = useMemo(
    () => ({ ...filters, setFilters, togglePanel, drawMode, setDrawMode }),
    [filters, setFilters, togglePanel, drawMode],
  );
  return <FiltersContext.Provider value={value}>{children}</FiltersContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useFilters(): FiltersContextValue {
  const ctx = useContext(FiltersContext);
  if (!ctx) throw new Error('useFilters must be used inside <FiltersProvider>.');
  return ctx;
}
