import { describe, it, expect } from 'vitest';
import { tightenPatch, isTight } from './designPresets';
import { DEFAULT_DESIGN, type DesignTokens } from './resumeSchema';

const withDesign = (overrides: Partial<DesignTokens> = {}): DesignTokens => ({
  ...DEFAULT_DESIGN,
  ...overrides,
});

describe('tightenPatch', () => {
  it('tightens default spacing tokens to tight / 0.9 / 0.5', () => {
    expect(tightenPatch(DEFAULT_DESIGN)).toEqual({
      sectionSpacing: 'tight',
      lineSpacing: 0.9,
      margin: 0.5,
    });
  });

  it('lowers margins above 0.5 to 0.5 and keeps 0.5 unchanged', () => {
    expect(tightenPatch(withDesign({ margin: 1.0 })).margin).toBe(0.5);
    expect(tightenPatch(withDesign({ margin: 0.55 })).margin).toBe(0.5);
    expect(tightenPatch(withDesign({ margin: 0.5 })).margin).toBe(0.5);
  });

  it('never raises margins already narrower than 0.5', () => {
    expect(tightenPatch(withDesign({ margin: 0.45 }))).toEqual({
      sectionSpacing: 'tight',
      lineSpacing: 0.9,
      margin: 0.45,
    });
    expect(tightenPatch(withDesign({ margin: 0.4 }))).toEqual({
      sectionSpacing: 'tight',
      lineSpacing: 0.9,
      margin: 0.4,
    });
  });

  it('returns only the three spacing fields and does not mutate input', () => {
    const original = withDesign({ font: 'FiraSans', fontSize: 10, accentColor: '#1a73e8', margin: 0.8 });
    const snapshot = { ...original };
    const patch = tightenPatch(original);

    expect(Object.keys(patch).sort()).toEqual(['lineSpacing', 'margin', 'sectionSpacing']);
    expect(original).toEqual(snapshot);
  });
});

describe('isTight', () => {
  it('is false for DEFAULT_DESIGN', () => {
    expect(isTight(DEFAULT_DESIGN)).toBe(false);
  });

  it('is true when sectionSpacing is tight, lineSpacing is 0.9, and margin is <= 0.5', () => {
    expect(isTight(withDesign({ sectionSpacing: 'tight', lineSpacing: 0.9, margin: 0.5 }))).toBe(true);
    expect(isTight(withDesign({ sectionSpacing: 'tight', lineSpacing: 0.9, margin: 0.45 }))).toBe(true);
    expect(isTight(withDesign({ sectionSpacing: 'tight', lineSpacing: 0.9, margin: 0.4 }))).toBe(true);
  });

  it('is false when any single spacing control is looser than tight', () => {
    expect(isTight(withDesign({ sectionSpacing: 'tight', lineSpacing: 0.9, margin: 0.55 }))).toBe(false);
    expect(isTight(withDesign({ sectionSpacing: 'tight', lineSpacing: 0.95, margin: 0.5 }))).toBe(false);
    expect(isTight(withDesign({ sectionSpacing: 'tight', lineSpacing: 1.0, margin: 0.5 }))).toBe(false);
    expect(isTight(withDesign({ sectionSpacing: 'normal', lineSpacing: 0.9, margin: 0.5 }))).toBe(false);
    expect(isTight(withDesign({ sectionSpacing: 'airy', lineSpacing: 0.9, margin: 0.4 }))).toBe(false);
  });

  it('is true after applying tightenPatch and remains idempotent across repeat calls', () => {
    for (const start of [
      DEFAULT_DESIGN,
      withDesign({ margin: 0.4, lineSpacing: 1.2, sectionSpacing: 'airy' }),
      withDesign({ margin: 0.45, lineSpacing: 0.95, sectionSpacing: 'normal' }),
      withDesign({ margin: 1.0, lineSpacing: 1.3, sectionSpacing: 'airy' }),
    ]) {
      const next: DesignTokens = { ...start, ...tightenPatch(start) };
      expect(isTight(next)).toBe(true);
      expect(tightenPatch(next)).toEqual({
        sectionSpacing: 'tight',
        lineSpacing: 0.9,
        margin: next.margin,
      });
    }
  });
});
