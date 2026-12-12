import type { CSSProperties, ReactNode } from 'react';

import { DEFAULT_GLASS } from '@/lib/glassParams';
import { cn } from '@/lib/utils';

interface Props {
  children: ReactNode;
  className?: string;
  /** Inner content wrapper classes (padding, layout). */
  contentClassName?: string;
  radius?: number;
  /** A light scrim between glass and text so ink text keeps >= 7:1 contrast. */
  scrim?: string;
}

/**
 * Pure GPU-composited CSS glassmorphism panel (no html2canvas snapshot or extra WebGL contexts).
 * Live-tunable via `--glass-blur` and `--glass-tint` CSS variables.
 */
export function LiquidGlass({ children, className, contentClassName, radius = 14, scrim }: Props) {
  const glassStyle: CSSProperties = {
    borderRadius: radius,
    backdropFilter: `blur(var(--glass-blur, ${DEFAULT_GLASS.blurRadius}px)) saturate(1.35)`,
    WebkitBackdropFilter: `blur(var(--glass-blur, ${DEFAULT_GLASS.blurRadius}px)) saturate(1.35)`,
  };

  const contentBackground =
    scrim ?? `rgba(250, 248, 245, var(--glass-tint, ${DEFAULT_GLASS.tintOpacity}))`;

  return (
    <div
      className={cn(
        'relative overflow-hidden border border-white/50 shadow-[0_18px_40px_rgba(97,44,37,0.16)]',
        className,
      )}
      style={glassStyle}
    >
      {/* Subtle diagonal specular highlight & top rim sheen */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 z-0"
        style={{
          borderRadius: radius,
          background:
            'linear-gradient(135deg, rgba(255,255,255,0.42) 0%, rgba(255,255,255,0.06) 45%, rgba(255,255,255,0.18) 100%)',
          boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.65)',
        }}
      />
      <div
        className={cn('relative z-[1] h-full', contentClassName)}
        style={{ background: contentBackground, borderRadius: radius }}
      >
        {children}
      </div>
    </div>
  );
}
