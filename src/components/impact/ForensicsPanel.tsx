// Research panel "forensics" on the command center. Owner: area 5 (AGENTS.md section 7).
// Phase 0 shell: points to where the signature score lives today. Area 5 can grow it into an
// area-level view. Keep the default export; DashboardPage lazy-loads this file on open.

export default function ForensicsPanel() {
  return (
    <div className="max-w-2xl space-y-2 text-sm leading-6 text-white/65">
      <p>
        Click a hotspot or an archive cell inside Indonesia to open the inspector. It shows the cell&rsquo;s
        <span className="text-white/85"> signature score</span>, a rule-based 0–100 score built from multi-year
        recurrence, off-season burning, geometric regularity and afternoon timing, and its national rank.
      </p>
      <p className="text-xs text-white/50">
        The score describes a burning pattern. It is not a probability and does not say who started a fire.
        Outside the Indonesian archive it shows n/a.
      </p>
    </div>
  );
}
