// Live parameters for CSS glassmorphism panels (controlled via /?tune=1).
export interface GlassParams {
  blurRadius: number;
  tintOpacity: number;
}

/** Defaults tuned for ink text over the KARHUTLA thermal field. */
export const DEFAULT_GLASS: GlassParams = { blurRadius: 12, tintOpacity: 0.36 };

/** Update blur and tint CSS variables on the root element (used by the tuning panel). */
export async function setGlassParams(params: Partial<GlassParams>): Promise<void> {
  if (typeof document === 'undefined') return;
  const style = document.documentElement.style;
  if (params.blurRadius !== undefined) {
    style.setProperty('--glass-blur', `${params.blurRadius}px`);
  }
  if (params.tintOpacity !== undefined) {
    style.setProperty('--glass-tint', String(params.tintOpacity));
  }
}
