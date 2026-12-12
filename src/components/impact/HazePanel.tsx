// Research panel "haze" on the command center. Owner: area 5 (AGENTS.md section 7).
// Phase 0 shell: explains how to draw the downwind cone today. Area 5 replaces it with the
// Haze Shield panel backed by /api/facilities. Keep the default export; DashboardPage
// lazy-loads this file only when the panel is opened.

interface Props {
  /** A downwind cone is currently drawn on the map. */
  coneActive: boolean;
  onClearCone: () => void;
}

export default function HazePanel({ coneActive, onClearCone }: Props) {
  return (
    <div className="grid gap-3 text-sm leading-6 text-white/65 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
      <p className="max-w-2xl">
        Click a hotspot on the map, open its Impact Hub and choose <span className="text-white/85">Downwind haze shield</span>.
        The smoke cone from live OpenWeatherMap wind is then drawn on this map, with schools and clinics inside it
        from OpenStreetMap.
      </p>
      {coneActive && (
        <button
          type="button"
          onClick={onClearCone}
          className="justify-self-start rounded-md border border-white/[0.16] px-3 py-2 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-white/75 transition-colors hover:bg-white/[0.06]"
        >
          Clear cone from map
        </button>
      )}
    </div>
  );
}
