/** Research-tool panels on the command center, in display order (AGENTS.md section 5). */
export const RESEARCH_PANELS = ['calendar', 'archive', 'haze', 'forensics', 'impact'] as const;
export type ResearchPanelId = (typeof RESEARCH_PANELS)[number];
