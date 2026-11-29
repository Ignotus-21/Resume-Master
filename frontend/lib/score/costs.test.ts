import { describe, expect, it } from 'vitest';
import { ADVICE_TOKENS_ESTIMATE, KEYWORD_TOKENS_ESTIMATE } from './costs';
import { formatTokenCount } from './rubric';

describe('score cost estimates', () => {
  it('matches PR 1 live Gemini p80 estimates rounded up to the nearest 100', () => {
    expect(KEYWORD_TOKENS_ESTIMATE).toBe(2100);
    expect(ADVICE_TOKENS_ESTIMATE).toBe(3100);
  });

  it('uses positive integer multiples of 100', () => {
    for (const estimate of [KEYWORD_TOKENS_ESTIMATE, ADVICE_TOKENS_ESTIMATE]) {
      expect(Number.isInteger(estimate)).toBe(true);
      expect(estimate).toBeGreaterThan(0);
      expect(estimate % 100).toBe(0);
    }
  });

  it('formats token counts deterministically with formatTokenCount', () => {
    expect(formatTokenCount(KEYWORD_TOKENS_ESTIMATE)).toBe('2,100');
    expect(formatTokenCount(ADVICE_TOKENS_ESTIMATE)).toBe('3,100');
  });
});
