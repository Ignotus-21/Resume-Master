import { describe, it, expect } from 'vitest';
import { DEFAULT_DESIGN, type ResumeContent } from '../resumeSchema';
import { tightenPatch } from '../designPresets';
import {
  JOB_NOT_FOUND_MESSAGE,
  NO_MUST_HAVE_NOTE,
  PERMANENT_FOOTNOTE,
  RATE_LIMIT_MESSAGE,
} from './constants';
import { filterByDescription } from './keywordMatch';
import {
  buildKeywordKey,
  chipText,
  formatDroppedKeywordsNote,
  formatTokenCount,
  isAdviceStale,
  panelLines,
  scoreResume,
} from './rubric';
import type {
  AdviceEntry,
  Basics,
  BulletInfo,
  KeywordTerm,
  ScoreDisplayState,
  ScoreResult,
  TextUnit,
} from './types';
import { contentToUnits, textToUnits, unitsToPromptText } from './units';

const allBasicsPresent: Basics = {
  name: { present: true },
  email: { present: true },
  phone: { present: true },
  education: { present: true },
  skills: { present: true },
  bullet: { present: true },
};

const makeBullets = (total: number, cleanCount: number, digitCount = total): BulletInfo[] =>
  Array.from({ length: total }, (_, i) => ({
    section: 'experience',
    entry: 0,
    index: i,
    text: i < digitCount ? `Built service ${i + 1} serving active customers daily` : 'Built distributed backend service for active customers daily',
    faults: i < cleanCount ? [] : ['weak-opener'],
    hasDigit: i < digitCount,
  }));

const makeTerms = (mustCount: number, niceCount: number): KeywordTerm[] => [
  ...Array.from({ length: mustCount }, (_, i) => ({
    term: `MustSkill${i + 1}`,
    priority: 'must' as const,
  })),
  ...Array.from({ length: niceCount }, (_, i) => ({
    term: `NiceSkill${i + 1}`,
    priority: 'nice' as const,
  })),
];

const unitsMatching = (mustMatch: number, niceMatch: number): TextUnit[] => {
  const words = [
    ...Array.from({ length: mustMatch }, (_, i) => `MustSkill${i + 1}`),
    ...Array.from({ length: niceMatch }, (_, i) => `NiceSkill${i + 1}`),
  ];
  return words.length > 0 ? [{ section: 'experience', kind: 'bullet', text: words.join(' ') }] : [];
};

const baseDisplay = (overrides: Partial<ScoreDisplayState> = {}): ScoreDisplayState => {
  const result = scoreResume({
    units: unitsMatching(5, 5),
    bullets: makeBullets(10, 8),
    basics: allBasicsPresent,
    keywords: { terms: makeTerms(8, 9) },
    mode: 'resume',
  });
  return {
    isLatex: false,
    hasJob: true,
    hasJd: true,
    loading: false,
    error: null,
    hasKeywordList: true,
    result,
    mode: 'resume',
    tokenEstimate: 2100,
    ...overrides,
  };
};

describe('scoreResume — all 8 Rev 3 worked examples', () => {
  it('Example 1: tailored resume with no keyword list -> score null, bullets & basics still measured', () => {
    const result = scoreResume({
      units: unitsMatching(5, 5),
      bullets: makeBullets(10, 8),
      basics: allBasicsPresent,
      keywords: null,
      mode: 'resume',
    });

    expect(result.available).toBe(true);
    expect(result.score).toBeNull();
    expect(result.basis).toEqual([]);
    expect(result.parts.keywords).toEqual({ measured: false, reason: 'no-keywords' });
    expect(result.parts.bullets.measured).toBe(true);
    if (result.parts.bullets.measured) {
      expect(result.parts.bullets.ratio).toBeCloseTo(0.8);
    }
    expect(result.parts.basics.measured).toBe(true);
    if (result.parts.basics.measured) {
      expect(result.parts.basics.ratio).toBe(1);
    }

    const state = baseDisplay({ hasKeywordList: false, result });
    expect(chipText(state)).toBe('Get keywords');
    expect(panelLines(state).showStructuredBreakdown).toBe(true);
  });

  it('Example 2: 5/8 must + 5/9 nice (0.6), 8/10 clean, 6/6 basics -> 74 · must-have 5/8', () => {
    const result = scoreResume({
      units: unitsMatching(5, 5),
      bullets: makeBullets(10, 8),
      basics: allBasicsPresent,
      keywords: { terms: makeTerms(8, 9) },
      mode: 'resume',
    });

    expect(result.score).toBe(74);
    expect(result.basis).toEqual(['keywords', 'bullets', 'basics']);
    expect(chipText(baseDisplay({ result }))).toBe('74 · must-have 5/8');
  });

  it('Example 3: 3/8 must + 9/9 nice (0.6), 8/10 clean, 6/6 basics -> 74 · must-have 3/8', () => {
    const result = scoreResume({
      units: unitsMatching(3, 9),
      bullets: makeBullets(10, 8),
      basics: allBasicsPresent,
      keywords: { terms: makeTerms(8, 9) },
      mode: 'resume',
    });

    expect(result.score).toBe(74);
    expect(chipText(baseDisplay({ result }))).toBe('74 · must-have 3/8');
  });

  it('Example 4: 0/8 must + 0/4 nice, 10/10 clean, 6/6 basics -> 50 · must-have 0/8 (no floor/band)', () => {
    const result = scoreResume({
      units: unitsMatching(0, 0),
      bullets: makeBullets(10, 10),
      basics: allBasicsPresent,
      keywords: { terms: makeTerms(8, 4) },
      mode: 'resume',
    });

    expect(result.score).toBe(50);
    expect(chipText(baseDisplay({ result }))).toBe('50 · must-have 0/8');
  });

  it('Example 5: n = 0 bullets, 5/8 must + 5/9 nice, 5/6 basics -> 47 · must-have 5/8', () => {
    const result = scoreResume({
      units: unitsMatching(5, 5),
      bullets: [],
      basics: { ...allBasicsPresent, bullet: { present: false, reason: 'missing' } },
      keywords: { terms: makeTerms(8, 9) },
      mode: 'resume',
    });

    expect(result.score).toBe(47);
    expect(result.parts.bullets.measured).toBe(true);
    if (result.parts.bullets.measured) {
      expect(result.parts.bullets.ratio).toBe(0);
      expect(result.parts.bullets.detail.tooFewBullets).toBe(true);
      expect(result.parts.bullets.detail.figureHint).toBe(false);
    }
    expect(chipText(baseDisplay({ result }))).toBe('47 · must-have 5/8');
  });

  it('Example 6: 3 clean of 3 bullets (3/max(3,6) = 0.5), 5/8 must + 5/9 nice, 6/6 basics -> 65', () => {
    const result = scoreResume({
      units: unitsMatching(5, 5),
      bullets: makeBullets(3, 3),
      basics: allBasicsPresent,
      keywords: { terms: makeTerms(8, 9) },
      mode: 'resume',
    });

    expect(result.score).toBe(65);
    if (result.parts.bullets.measured) {
      expect(result.parts.bullets.ratio).toBe(0.5);
      expect(result.parts.bullets.detail.tooFewBullets).toBe(true);
    }
    expect(chipText(baseDisplay({ result }))).toBe('65 · must-have 5/8');
  });

  it('Example 7: all nice keywords (mustTotal === 0; 3/5 nice), 8/10 clean, 6/6 basics -> chip "74" + note', () => {
    const result = scoreResume({
      units: unitsMatching(0, 3),
      bullets: makeBullets(10, 8),
      basics: allBasicsPresent,
      keywords: { terms: makeTerms(0, 5) },
      mode: 'resume',
    });

    expect(result.score).toBe(74);
    const state = baseDisplay({ result });
    expect(chipText(state)).toBe('74');
    expect(panelLines(state).note).toBe(NO_MUST_HAVE_NOTE);
  });

  it('Example 8: flat text (5/8 must + 5/9 nice = 0.6) -> 60 · keywords only', () => {
    const result = scoreResume({
      units: textToUnits(
        'MustSkill1 MustSkill2 MustSkill3 MustSkill4 MustSkill5 NiceSkill1 NiceSkill2 NiceSkill3 NiceSkill4 NiceSkill5',
      ),
      keywords: { terms: makeTerms(8, 9) },
      mode: 'flat',
    });

    expect(result.score).toBe(60);
    expect(result.basis).toEqual(['keywords']);
    expect(result.parts.bullets).toEqual({ measured: false, reason: 'flat-text' });
    expect(result.parts.basics).toEqual({ measured: false, reason: 'flat-text' });

    const state = baseDisplay({ mode: 'flat', result });
    expect(chipText(state)).toBe('60 · keywords only');
    expect(panelLines(state).footnote).toBe(PERMANENT_FOOTNOTE);
    expect(panelLines(state).showStructuredBreakdown).toBe(false);
  });
});

describe('scoreResume — LaTeX, unmeasured reasons, exact integer figureHint, determinism', () => {
  it('handles units: null (LaTeX mode) cleanly', () => {
    const result = scoreResume({
      units: null,
      keywords: { terms: makeTerms(5, 0) },
      mode: 'resume',
    });
    expect(result).toEqual({
      available: false,
      score: null,
      basis: [],
      parts: {
        keywords: { measured: false, reason: 'latex' },
        bullets: { measured: false, reason: 'latex' },
        basics: { measured: false, reason: 'latex' },
      },
    });
  });

  it('marks keywords unmeasured for no-job, no-description, no-keywords, and <5 usable after merge', () => {
    const noJob = scoreResume({
      units: [],
      bullets: [],
      basics: allBasicsPresent,
      keywords: { terms: makeTerms(5, 0) },
      mode: 'resume',
      hasJob: false,
    });
    expect(noJob.score).toBeNull();
    expect(noJob.basis).toEqual([]);
    expect(noJob.parts.keywords).toEqual({ measured: false, reason: 'no-job' });

    const noJd = scoreResume({
      units: [],
      bullets: [],
      basics: allBasicsPresent,
      keywords: { terms: makeTerms(5, 0) },
      mode: 'resume',
      hasJob: true,
      hasJd: false,
    });
    expect(noJd.score).toBeNull();
    expect(noJd.parts.keywords).toEqual({ measured: false, reason: 'no-description' });

    // 5 pre-merge terms collapsing to 4 usable post-merge -> few-keywords & score null
    const few = scoreResume({
      units: [{ section: 'skills', kind: 'skill', text: 'Kubernetes Python SQL Docker' }],
      bullets: makeBullets(6, 6),
      basics: allBasicsPresent,
      keywords: {
        terms: [
          { term: 'Kubernetes', priority: 'must' },
          { term: 'k8s', priority: 'nice' },
          { term: 'Python', priority: 'must' },
          { term: 'SQL', priority: 'must' },
          { term: 'Docker', priority: 'nice' },
        ],
      },
      mode: 'resume',
    });
    expect(few.score).toBeNull();
    expect(few.basis).toEqual([]);
    expect(few.parts.keywords).toEqual({ measured: false, reason: 'few-keywords' });
  });

  it.each([
    [0, 0, false],
    [1, 3, false],
    [1, 4, true],
    [2, 6, false],
    [2, 7, true],
    [3, 9, false],
    [3, 10, true],
    [4, 10, false],
  ])('checks exact integer figureHint boundary withDigit=%i, n=%i -> %s', (withDigit, n, expected) => {
    const result = scoreResume({
      units: [],
      bullets: makeBullets(n, n, withDigit),
      basics: allBasicsPresent,
      keywords: null,
      mode: 'resume',
    });
    expect(result.parts.bullets.measured).toBe(true);
    if (result.parts.bullets.measured) {
      expect(result.parts.bullets.detail.figureHint).toBe(expected);
      expect(result.parts.bullets.detail.tooFewBullets).toBe(n < 6);
    }
  });

  it('is deterministic and does not mutate inputs', () => {
    const terms = makeTerms(5, 3);
    const units = unitsMatching(3, 2);
    const bullets = makeBullets(8, 7);
    const snapshot = JSON.stringify({ terms, units, bullets, allBasicsPresent });

    const a = scoreResume({ units, bullets, basics: allBasicsPresent, keywords: { terms }, mode: 'resume' });
    const b = scoreResume({ units, bullets, basics: allBasicsPresent, keywords: { terms }, mode: 'resume' });

    expect(a).toEqual(b);
    expect(JSON.stringify({ terms, units, bullets, allBasicsPresent })).toBe(snapshot);
  });
});

describe('chipText & panelLines — all 9 ordered rows + exhaustive state sweep', () => {
  const unmeasuredResult = (reason: 'latex' | 'no-keywords' | 'few-keywords'): ScoreResult =>
    reason === 'latex'
      ? scoreResume({ units: null, keywords: null, mode: 'resume' })
      : scoreResume({
          units: [],
          bullets: makeBullets(6, 6),
          basics: allBasicsPresent,
          keywords: reason === 'no-keywords' ? null : { terms: makeTerms(2, 0) },
          mode: 'resume',
        });

  it('Row 1: LaTeX mode', () => {
    const state = baseDisplay({ isLatex: true, result: unmeasuredResult('latex') });
    expect(chipText(state)).toBe('Score n/a');
    expect(panelLines(state)).toEqual({
      row: 1,
      status: 'The score is not available for a resume edited as LaTeX.',
      note: null,
      action: null,
      footnote: null,
      showStructuredBreakdown: false,
    });
  });

  it('Row 2: No job (workspace vs resume-check)', () => {
    const ws = baseDisplay({ hasJob: false, surface: 'workspace' });
    expect(chipText(ws)).toBe('Score · no job');
    expect(panelLines(ws)).toMatchObject({
      row: 2,
      status:
        'This resume is not linked to a job, so keywords are not scored. Tailor it for a job, or check it on the Resume check page.',
      action: null,
      footnote: null,
      showStructuredBreakdown: true,
    });

    const rc = baseDisplay({ hasJob: false, surface: 'resume-check', mode: 'flat' });
    expect(chipText(rc)).toBe('Score · no job');
    expect(panelLines(rc)).toMatchObject({
      row: 2,
      status: 'Pick or paste a job description above to score keywords.',
      showStructuredBreakdown: false,
    });
  });

  it('Row 3: No JD (saved vs paste)', () => {
    const saved = baseDisplay({ hasJd: false, jobSource: 'saved' });
    expect(chipText(saved)).toBe('Score · no JD');
    expect(panelLines(saved)).toMatchObject({
      row: 3,
      status: 'Add the job description in the Job Tracker to score keywords.',
      footnote: null,
    });

    const paste = baseDisplay({ hasJd: false, jobSource: 'paste' });
    expect(chipText(paste)).toBe('Score · no JD');
    expect(panelLines(paste)).toMatchObject({
      row: 3,
      status: 'Paste a job description above to score keywords.',
    });
  });

  it('Row 4: Loading overrides Row 6 (no list) and Row 7 (few keywords)', () => {
    const fromEmpty = baseDisplay({
      loading: true,
      hasKeywordList: false,
      result: unmeasuredResult('no-keywords'),
    });
    expect(chipText(fromEmpty)).toBe('Getting keywords…');
    expect(panelLines(fromEmpty)).toEqual({
      row: 4,
      status: 'Getting job keywords…',
      note: null,
      action: { kind: 'fetch', label: 'Getting job keywords…', disabled: true },
      footnote: null,
      showStructuredBreakdown: true,
    });

    const fromFew = baseDisplay({
      loading: true,
      hasKeywordList: true,
      result: unmeasuredResult('few-keywords'),
    });
    expect(panelLines(fromFew).row).toBe(4);
    expect(panelLines(fromFew).action).toEqual({
      kind: 'retry',
      label: 'Getting job keywords…',
      disabled: true,
    });
  });

  it('Row 5: Error overrides Row 6 & Row 7; supports retryable vs 404 (explicit canRetry & implicit Z3)', () => {
    const retryable = baseDisplay({
      error: RATE_LIMIT_MESSAGE,
      hasKeywordList: false,
      result: unmeasuredResult('no-keywords'),
      tokenEstimate: 2100,
    });
    expect(chipText(retryable)).toBe('Score · error');
    expect(panelLines(retryable)).toEqual({
      row: 5,
      status: RATE_LIMIT_MESSAGE,
      note: null,
      action: { kind: 'retry', label: 'Try again (about 2,100 tokens)', disabled: false },
      footnote: null,
      showStructuredBreakdown: true,
    });

    // Explicit canRetry: false omits action
    const explicitNoRetry = baseDisplay({
      error: 'Custom permanent failure',
      canRetry: false,
      hasKeywordList: true,
      result: unmeasuredResult('few-keywords'),
    });
    expect(panelLines(explicitNoRetry).row).toBe(5);
    expect(panelLines(explicitNoRetry).action).toBeNull();

    // Implicit Z3 JOB_NOT_FOUND_MESSAGE omits action even if canRetry omitted
    const implicit404 = baseDisplay({ error: JOB_NOT_FOUND_MESSAGE });
    expect(panelLines(implicit404)).toMatchObject({
      row: 5,
      status: 'This job no longer exists.',
      action: null,
      footnote: null,
    });

    // Z3 404 NEVER shows retry button even when caller explicitly passes canRetry: true
    const explicitTrue404 = baseDisplay({ error: JOB_NOT_FOUND_MESSAGE, canRetry: true });
    expect(panelLines(explicitTrue404)).toEqual({
      row: 5,
      status: 'This job no longer exists.',
      note: null,
      action: null,
      footnote: null,
      showStructuredBreakdown: true,
    });

    const paddedTrue404 = baseDisplay({ error: '  This job no longer exists.  ', canRetry: true });
    expect(panelLines(paddedTrue404).action).toBeNull();
  });

  it('matches verbatim Rev 3 copy strings for footnote, no-must-have note, and 404 message', () => {
    expect(PERMANENT_FOOTNOTE).toBe(
      "Resume Master's own check against this job description. It is not a score from an employer's system. Add only skills and results that are true.",
    );
    expect(NO_MUST_HAVE_NOTE).toBe('No must-have keywords listed for this job.');
    expect(JOB_NOT_FOUND_MESSAGE).toBe('This job no longer exists.');
    expect(RATE_LIMIT_MESSAGE).toBe('Too many AI requests. Try again in a few minutes.');

    const noMustResult = scoreResume({
      units: unitsMatching(0, 3),
      bullets: makeBullets(10, 8),
      basics: allBasicsPresent,
      keywords: { terms: makeTerms(0, 5) },
      mode: 'resume',
    });
    const noMustPanel = panelLines(baseDisplay({ result: noMustResult }));
    expect(noMustPanel.note).toBe('No must-have keywords listed for this job.');
    expect(noMustPanel.footnote).toBe(
      "Resume Master's own check against this job description. It is not a score from an employer's system. Add only skills and results that are true.",
    );
  });

  it('Row 6: No keyword list yet (with and without tokenEstimate)', () => {
    const withEst = baseDisplay({
      hasKeywordList: false,
      result: unmeasuredResult('no-keywords'),
      tokenEstimate: 2100,
    });
    expect(chipText(withEst)).toBe('Get keywords');
    expect(panelLines(withEst)).toEqual({
      row: 6,
      status: "No job keywords yet. Get the job's keyword list to compute your score.",
      note: null,
      action: { kind: 'fetch', label: 'Get job keywords (about 2,100 tokens)', disabled: false },
      footnote: null,
      showStructuredBreakdown: true,
    });

    const noEst = baseDisplay({
      hasKeywordList: false,
      result: unmeasuredResult('no-keywords'),
      tokenEstimate: undefined,
    });
    expect(panelLines(noEst).action?.label).toBe('Get job keywords');
    expect(formatTokenCount(2100)).toBe('2,100');
  });

  it('Row 7: Fewer than 5 usable keywords', () => {
    const state = baseDisplay({
      hasKeywordList: true,
      result: unmeasuredResult('few-keywords'),
      tokenEstimate: 2100,
    });
    expect(chipText(state)).toBe('Score · few keywords');
    expect(panelLines(state)).toEqual({
      row: 7,
      status:
        'This job description gave fewer than 5 usable keywords, so keywords are not scored.',
      note: null,
      action: { kind: 'retry', label: 'Try again (about 2,100 tokens)', disabled: false },
      footnote: null,
      showStructuredBreakdown: true,
    });
  });

  it('Row 9: handles 21-char max chip "100 · must-have 25/25" and mustTotal === 0 cleanly', () => {
    const perfect25 = scoreResume({
      units: unitsMatching(25, 0),
      bullets: makeBullets(6, 6),
      basics: allBasicsPresent,
      keywords: { terms: makeTerms(25, 0) },
      mode: 'resume',
    });
    const state25 = baseDisplay({ result: perfect25 });
    const chip25 = chipText(state25);
    expect(chip25).toBe('100 · must-have 25/25');
    expect(chip25.length).toBe(21);
    expect(panelLines(state25)).toEqual({
      row: 9,
      status: 'Based on job keywords, bullets, and basics.',
      note: null,
      action: null,
      footnote: PERMANENT_FOOTNOTE,
      showStructuredBreakdown: true,
    });
  });

  it('exhaustive state-space sweep: all 9 rows reachable, footnote exclusive to Rows 8-9, breakdown flag exact', () => {
    const seenRows = new Set<number>();
    const resultsByMode: Record<'resume' | 'flat', Record<'latex' | 'none' | 'few' | 'measured', ScoreResult>> = {
      resume: {
        latex: scoreResume({ units: null, keywords: null, mode: 'resume' }),
        none: scoreResume({ units: [], bullets: makeBullets(6, 6), basics: allBasicsPresent, keywords: null, mode: 'resume' }),
        few: scoreResume({ units: [], bullets: makeBullets(6, 6), basics: allBasicsPresent, keywords: { terms: makeTerms(2, 0) }, mode: 'resume' }),
        measured: scoreResume({ units: unitsMatching(5, 5), bullets: makeBullets(10, 8), basics: allBasicsPresent, keywords: { terms: makeTerms(8, 9) }, mode: 'resume' }),
      },
      flat: {
        latex: scoreResume({ units: null, keywords: null, mode: 'flat' }),
        none: scoreResume({ units: [], keywords: null, mode: 'flat' }),
        few: scoreResume({ units: [], keywords: { terms: makeTerms(2, 0) }, mode: 'flat' }),
        measured: scoreResume({ units: unitsMatching(5, 5), keywords: { terms: makeTerms(8, 9) }, mode: 'flat' }),
      },
    };

    for (const mode of ['resume', 'flat'] as const) {
      for (const isLatex of [false, true]) {
        for (const hasJob of [false, true]) {
          for (const hasJd of [false, true]) {
            for (const loading of [false, true]) {
              for (const error of [null, 'Network error', JOB_NOT_FOUND_MESSAGE] as const) {
                for (const canRetry of [undefined, true, false] as const) {
                  for (const kwState of ['none', 'few', 'measured'] as const) {
                    const result = isLatex
                      ? resultsByMode[mode].latex
                      : resultsByMode[mode][kwState];
                    const state: ScoreDisplayState = {
                      isLatex,
                      hasJob,
                      hasJd,
                      loading,
                      error,
                      canRetry,
                      hasKeywordList: kwState !== 'none',
                      result,
                      mode,
                      tokenEstimate: 2100,
                    };
                    const chip = chipText(state);
                    const panel = panelLines(state);
                    seenRows.add(panel.row);

                    expect(chip.length).toBeGreaterThan(0);
                    expect(chip).not.toContain('null');
                    expect(chip).not.toContain('undefined');
                    expect(chip.length).toBeLessThanOrEqual(21);

                    if (panel.row === 5) {
                      if (canRetry === false || error === JOB_NOT_FOUND_MESSAGE) {
                        expect(panel.action).toBeNull();
                      } else {
                        expect(panel.action).toEqual({
                          kind: 'retry',
                          label: 'Try again (about 2,100 tokens)',
                          disabled: false,
                        });
                      }
                    }

                    if (panel.row === 8 || panel.row === 9) {
                      expect(panel.footnote).toBe(PERMANENT_FOOTNOTE);
                    } else {
                      expect(panel.footnote).toBeNull();
                    }

                    expect(panel.showStructuredBreakdown).toBe(
                      mode === 'resume' && !isLatex && result.available,
                    );
                  }
                }
              }
            }
          }
        }
      }
    }

    expect([...seenRows].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });
});

describe('buildKeywordKey & isAdviceStale', () => {
  it('builds deterministic order-independent keys without mutating input', () => {
    const a: KeywordTerm[] = [
      { term: 'TypeScript', priority: 'must' },
      { term: 'Docker', priority: 'nice' },
    ];
    const b: KeywordTerm[] = [
      { term: 'Docker', priority: 'nice' },
      { term: 'TypeScript', priority: 'must' },
    ];
    const snapshot = [...a];

    expect(buildKeywordKey(a)).toBe('Docker:nice|TypeScript:must');
    expect(buildKeywordKey(a)).toBe(buildKeywordKey(b));
    expect(a).toEqual(snapshot);
    expect(buildKeywordKey([])).toBe('');
    expect(buildKeywordKey(null)).toBe('');
    expect(buildKeywordKey(undefined)).toBe('');
  });

  it('tracks staleness across spacing changes, empty-section hides, content edits, and keyword changes', () => {
    const content: ResumeContent = {
      experience: [
        {
          role: 'Engineer',
          bulletPoints: ['Built distributed backend services reducing p99 API latency by 40%'],
        },
      ],
      projects: [],
    };
    const terms: KeywordTerm[] = [
      { term: 'TypeScript', priority: 'must' },
      { term: 'Docker', priority: 'nice' },
    ];

    const initialPrompt = unitsToPromptText(
      contentToUnits(content, DEFAULT_DESIGN.hiddenSections).units,
    ).text;
    const initialKey = buildKeywordKey(terms);

    const entry: AdviceEntry = {
      status: 'done',
      result: {
        fitSummary: 'Strong match',
        strengths: ['Backend depth'],
        gaps: ['Docker'],
        improvements: ['Add Docker metric'],
      },
      promptText: initialPrompt,
      keywordKey: initialKey,
    };

    // Non-done states are never stale
    expect(isAdviceStale(null, initialPrompt, initialKey)).toBe(false);
    expect(isAdviceStale(undefined, initialPrompt, initialKey)).toBe(false);
    expect(isAdviceStale({ ...entry, status: 'idle' }, 'changed', 'changed')).toBe(false);
    expect(isAdviceStale({ ...entry, status: 'loading' }, 'changed', 'changed')).toBe(false);
    expect(isAdviceStale({ ...entry, status: 'error', error: 'fail' }, 'changed', 'changed')).toBe(false);

    // Spacing change ("Tighten spacing") does not mark advice stale
    const tightenedDesign = { ...DEFAULT_DESIGN, ...tightenPatch(DEFAULT_DESIGN) };
    const afterTighten = unitsToPromptText(
      contentToUnits(content, tightenedDesign.hiddenSections).units,
    ).text;
    expect(isAdviceStale(entry, afterTighten, initialKey)).toBe(false);

    // Hiding an empty section does not mark advice stale
    const afterEmptyHide = unitsToPromptText(contentToUnits(content, ['projects']).units).text;
    expect(isAdviceStale(entry, afterEmptyHide, initialKey)).toBe(false);

    // Reordering identical keywords does not mark advice stale
    expect(isAdviceStale(entry, initialPrompt, buildKeywordKey([...terms].reverse()))).toBe(false);

    // Editing a bullet marks advice stale
    const editedContent: ResumeContent = {
      ...content,
      experience: [
        {
          role: 'Engineer',
          bulletPoints: ['Built distributed backend services reducing p99 API latency by 55%'],
        },
      ],
    };
    const afterBulletEdit = unitsToPromptText(contentToUnits(editedContent).units).text;
    expect(isAdviceStale(entry, afterBulletEdit, initialKey)).toBe(true);

    // Hiding a non-empty section marks advice stale
    const afterSectionHide = unitsToPromptText(contentToUnits(content, ['experience']).units).text;
    expect(isAdviceStale(entry, afterSectionHide, initialKey)).toBe(true);

    // Keyword term or priority change marks advice stale
    expect(
      isAdviceStale(
        entry,
        initialPrompt,
        buildKeywordKey([
          { term: 'TypeScript', priority: 'must' },
          { term: 'Docker', priority: 'must' },
        ]),
      ),
    ).toBe(true);
    expect(
      isAdviceStale(
        entry,
        initialPrompt,
        buildKeywordKey([
          { term: 'TypeScript', priority: 'must' },
          { term: 'Kubernetes', priority: 'nice' },
        ]),
      ),
    ).toBe(true);
  });
});

describe('dropped keywords on Row 7 (few-keywords) & formatDroppedKeywordsNote', () => {
  it('propagates dropped > 0 from filterByDescription through scoreResume on Row 7 for both resume and flat modes', () => {
    const jdUnits = textToUnits('We build services with Python, Docker, and PostgreSQL.');
    const rawTerms: KeywordTerm[] = [
      { term: 'Python', priority: 'must' },
      { term: 'Docker', priority: 'must' },
      { term: 'PostgreSQL', priority: 'nice' },
      { term: 'HallucinatedOne', priority: 'must' },
      { term: 'HallucinatedTwo', priority: 'must' },
      { term: 'HallucinatedThree', priority: 'nice' },
      { term: 'HallucinatedFour', priority: 'nice' },
    ];
    const filtered = filterByDescription(rawTerms, jdUnits);
    expect(filtered.terms).toHaveLength(3);
    expect(filtered.dropped).toBe(4);

    // Structured resume mode
    const resumeResult = scoreResume({
      units: [{ section: 'skills', kind: 'skill', text: 'Python Docker PostgreSQL' }],
      bullets: makeBullets(6, 6),
      basics: allBasicsPresent,
      keywords: filtered,
      mode: 'resume',
    });
    expect(resumeResult.score).toBeNull();
    expect(resumeResult.basis).toEqual([]);
    expect(resumeResult.parts.keywords).toEqual({
      measured: false,
      reason: 'few-keywords',
      dropped: 4,
    });
    expect(resumeResult.parts.bullets.measured).toBe(true);
    expect(resumeResult.parts.basics.measured).toBe(true);

    const resumeState = baseDisplay({
      hasKeywordList: true,
      result: resumeResult,
      mode: 'resume',
      tokenEstimate: 2100,
    });
    expect(chipText(resumeState)).toBe('Score · few keywords');
    const resumePanel = panelLines(resumeState);
    expect(resumePanel.row).toBe(7);
    expect(resumePanel.footnote).toBeNull();
    expect(resumePanel.showStructuredBreakdown).toBe(true);
    expect(resumeResult.parts.keywords.measured).toBe(false);
    if (!resumeResult.parts.keywords.measured) {
      expect(formatDroppedKeywordsNote(resumeResult.parts.keywords.dropped)).toBe(
        '4 suggested keyword(s) were not in the job description and were ignored.',
      );
    }

    // Flat text mode
    const flatResult = scoreResume({
      units: textToUnits('Experienced with Python, Docker, and PostgreSQL.'),
      keywords: filtered,
      mode: 'flat',
    });
    expect(flatResult.score).toBeNull();
    expect(flatResult.basis).toEqual([]);
    expect(flatResult.parts.keywords).toEqual({
      measured: false,
      reason: 'few-keywords',
      dropped: 4,
    });
    expect(flatResult.parts.bullets).toEqual({ measured: false, reason: 'flat-text' });
    expect(flatResult.parts.basics).toEqual({ measured: false, reason: 'flat-text' });

    const flatState = baseDisplay({
      hasKeywordList: true,
      result: flatResult,
      mode: 'flat',
      tokenEstimate: 2100,
    });
    expect(chipText(flatState)).toBe('Score · few keywords');
    const flatPanel = panelLines(flatState);
    expect(flatPanel.row).toBe(7);
    expect(flatPanel.footnote).toBeNull();
    expect(flatPanel.showStructuredBreakdown).toBe(false);
  });

  it('handles Row 7 dropped boundary cases: 0 surviving, post-merge < 5, dropped 0/omitted, non-few reasons, and measured >= 5', () => {
    // 0 surviving terms + dropped: 5
    const zeroSurviving = scoreResume({
      units: [],
      bullets: makeBullets(6, 6),
      basics: allBasicsPresent,
      keywords: { terms: [], dropped: 5 },
      mode: 'resume',
    });
    expect(zeroSurviving.score).toBeNull();
    expect(zeroSurviving.parts.keywords).toEqual({
      measured: false,
      reason: 'few-keywords',
      dropped: 5,
    });

    // 5 pre-merge collapsing to 4 post-merge + dropped: 2
    const collapsed = scoreResume({
      units: [{ section: 'skills', kind: 'skill', text: 'Kubernetes Python SQL Docker' }],
      bullets: makeBullets(6, 6),
      basics: allBasicsPresent,
      keywords: {
        terms: [
          { term: 'Kubernetes', priority: 'must' },
          { term: 'k8s', priority: 'nice' },
          { term: 'Python', priority: 'must' },
          { term: 'SQL', priority: 'must' },
          { term: 'Docker', priority: 'nice' },
        ],
        dropped: 2,
      },
      mode: 'resume',
    });
    expect(collapsed.score).toBeNull();
    expect(collapsed.parts.keywords).toEqual({
      measured: false,
      reason: 'few-keywords',
      dropped: 2,
    });

    // dropped: 0 and omitted do NOT attach a dropped property
    const zeroDropped = scoreResume({
      units: [],
      bullets: makeBullets(6, 6),
      basics: allBasicsPresent,
      keywords: { terms: makeTerms(2, 0), dropped: 0 },
      mode: 'resume',
    });
    expect(zeroDropped.parts.keywords).toEqual({ measured: false, reason: 'few-keywords' });
    expect('dropped' in zeroDropped.parts.keywords).toBe(false);

    const omittedDropped = scoreResume({
      units: [],
      bullets: makeBullets(6, 6),
      basics: allBasicsPresent,
      keywords: { terms: makeTerms(2, 0) },
      mode: 'resume',
    });
    expect(omittedDropped.parts.keywords).toEqual({ measured: false, reason: 'few-keywords' });
    expect('dropped' in omittedDropped.parts.keywords).toBe(false);

    // Non-few-keywords unmeasured reasons never attach dropped even if keywords.dropped > 0
    const latex = scoreResume({
      units: null,
      keywords: { terms: makeTerms(2, 0), dropped: 4 },
      mode: 'resume',
    });
    expect(latex.parts.keywords).toEqual({ measured: false, reason: 'latex' });
    expect('dropped' in latex.parts.keywords).toBe(false);

    const noJob = scoreResume({
      units: [],
      bullets: [],
      basics: allBasicsPresent,
      keywords: { terms: makeTerms(2, 0), dropped: 4 },
      mode: 'resume',
      hasJob: false,
    });
    expect(noJob.parts.keywords).toEqual({ measured: false, reason: 'no-job' });
    expect('dropped' in noJob.parts.keywords).toBe(false);

    const noJd = scoreResume({
      units: [],
      bullets: [],
      basics: allBasicsPresent,
      keywords: { terms: makeTerms(2, 0), dropped: 4 },
      mode: 'resume',
      hasJob: true,
      hasJd: false,
    });
    expect(noJd.parts.keywords).toEqual({ measured: false, reason: 'no-description' });
    expect('dropped' in noJd.parts.keywords).toBe(false);

    const noKw = scoreResume({
      units: [],
      bullets: [],
      basics: allBasicsPresent,
      keywords: null,
      mode: 'resume',
    });
    expect(noKw.parts.keywords).toEqual({ measured: false, reason: 'no-keywords' });
    expect('dropped' in noKw.parts.keywords).toBe(false);

    // Measured (>= 5 usable) with dropped: 3 still sets detail.dropped === 3
    const measured = scoreResume({
      units: unitsMatching(5, 0),
      bullets: makeBullets(6, 6),
      basics: allBasicsPresent,
      keywords: { terms: makeTerms(5, 0), dropped: 3 },
      mode: 'resume',
    });
    expect(measured.parts.keywords.measured).toBe(true);
    if (measured.parts.keywords.measured) {
      expect(measured.parts.keywords.detail.dropped).toBe(3);
    }
  });

  it('formats dropped keyword notices accurately and handles edge inputs', () => {
    expect(formatDroppedKeywordsNote(undefined)).toBeNull();
    expect(formatDroppedKeywordsNote(0)).toBeNull();
    expect(formatDroppedKeywordsNote(-2)).toBeNull();
    expect(formatDroppedKeywordsNote(Number.NaN)).toBeNull();
    expect(formatDroppedKeywordsNote(Number.POSITIVE_INFINITY)).toBeNull();
    expect(formatDroppedKeywordsNote(0.5)).toBeNull();
    expect(formatDroppedKeywordsNote(0.99)).toBeNull();
    expect(formatDroppedKeywordsNote(Number.EPSILON)).toBeNull();
    expect(formatDroppedKeywordsNote(1)).toBe(
      '1 suggested keyword(s) were not in the job description and were ignored.',
    );
    expect(formatDroppedKeywordsNote(4)).toBe(
      '4 suggested keyword(s) were not in the job description and were ignored.',
    );
    expect(formatDroppedKeywordsNote(3.9)).toBe(
      '3 suggested keyword(s) were not in the job description and were ignored.',
    );
  });
});
