import type { DesignTokens } from './resumeSchema';

// One-click spacing preset ("Tighten spacing"): pulls Margins, Line spacing,
// and Section spacing to dense, server-valid values without ever widening a
// margin the user already set narrower than 0.50in.

export function tightenPatch(d: DesignTokens): Partial<DesignTokens> {
  return {
    sectionSpacing: 'tight',
    lineSpacing: 0.9,
    margin: Math.min(d.margin, 0.5),
  };
}

export function isTight(d: DesignTokens): boolean {
  return d.sectionSpacing === 'tight' && d.lineSpacing === 0.9 && d.margin <= 0.5;
}
