// "Research tools" accordion on the command center (coordinator; AGENTS.md section 5).
//
// The default view stays light: map, live hotspots and the early warning. Heavier tools sit
// here, and a panel's content is only rendered while it is open, so React.lazy components
// inside it download on first open and never for visitors who do not need them.
import { Suspense, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

import type { ResearchPanelId } from '@/state/filters';
import { cn } from '@/lib/utils';

export interface ResearchPanel {
  id: ResearchPanelId;
  title: string;
  /** One line under the title, shown open or closed. */
  summary: string;
  /** Short tag on the right of the header, e.g. "Archive · Indonesia". */
  tag?: string;
  /** Rendered only while open. Wrap lazy components directly; Suspense is provided. */
  content: ReactNode;
  /** Drop the body padding for content that brings its own surface (the calendar). */
  flush?: boolean;
  /** Visually lead the list: the burning calendar is the core of the challenge. */
  primary?: boolean;
}

interface Props {
  panels: ResearchPanel[];
  open: ResearchPanelId[];
  onToggle: (id: ResearchPanelId) => void;
}

function PanelLoading() {
  return (
    <div role="status" className="flex items-center gap-3 px-4 py-6 font-mono text-[11px] uppercase tracking-[0.12em] text-white/55">
      <span aria-hidden className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent-400 motion-reduce:animate-none" />
      Loading tool
    </div>
  );
}

export function ResearchAccordion({ panels, open, onToggle }: Props) {
  return (
    <section aria-labelledby="research-tools-title" className="mt-3">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="research-tools-title" className="terminal-label flex items-center gap-2 text-xs font-semibold text-white/70">
          <span className="h-1.5 w-1.5 rounded-full bg-accent-500" />
          Research tools
        </h2>
        <p className="text-xs text-white/50">Each tool loads when you open it. Open tools are kept in the link you share.</p>
      </div>

      <div className="divide-y divide-white/[0.08] overflow-hidden rounded-[4px] border border-white/[0.1] bg-[#0b0b0b]">
        {panels.map((panel, index) => {
          const isOpen = open.includes(panel.id);
          const bodyId = `research-panel-${panel.id}`;
          return (
            <div key={panel.id}>
              <h3>
                <button
                  type="button"
                  onClick={() => onToggle(panel.id)}
                  aria-expanded={isOpen}
                  aria-controls={bodyId}
                  className={cn(
                    'group flex w-full items-center gap-4 px-4 text-left transition-colors hover:bg-white/[0.03] focus-visible:bg-white/[0.04] focus-visible:outline-none',
                    panel.primary ? 'py-4' : 'py-3',
                    isOpen && 'bg-white/[0.025]',
                  )}
                >
                  <span className="hidden w-6 shrink-0 font-mono sm:inline text-[11px] tabular-nums text-white/40">{String(index + 1).padStart(2, '0')}</span>
                  <span className="min-w-0 flex-1">
                    <span className={cn('block font-mono font-semibold uppercase tracking-[0.06em]', panel.primary ? 'text-[13px] text-white' : 'text-[12px] text-white/85')}>
                      {panel.title}
                    </span>
                    <span className="mt-0.5 block text-xs leading-5 text-white/55">{panel.summary}</span>
                  </span>
                  {panel.tag && (
                    <span className="hidden shrink-0 rounded border border-white/[0.12] px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.1em] text-white/50 sm:inline">
                      {panel.tag}
                    </span>
                  )}
                  <span
                    className={cn(
                      'flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] transition-colors',
                      isOpen
                        ? 'border-white/[0.14] text-white/60'
                        : panel.primary
                          ? 'border-accent-400/50 bg-accent-500/10 text-accent-200 group-hover:bg-accent-500/20'
                          : 'border-white/[0.14] text-white/60 group-hover:text-white/85',
                    )}
                  >
                    {isOpen ? 'Close' : 'Open'}
                    <ChevronDown aria-hidden className={cn('h-3.5 w-3.5 transition-transform motion-reduce:transition-none', isOpen && 'rotate-180')} />
                  </span>
                </button>
              </h3>
              <div id={bodyId} role="region" aria-label={panel.title} hidden={!isOpen} className={cn(isOpen && 'tab-panel-in', !panel.flush && 'px-4 pb-4')}>
                {isOpen && <Suspense fallback={<PanelLoading />}>{panel.content}</Suspense>}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
