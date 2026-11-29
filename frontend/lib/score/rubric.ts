import {
  BASICS_COUNT,
  JOB_NOT_FOUND_MESSAGE,
  MIN_BULLETS_DENOMINATOR,
  MIN_KEYWORDS,
  NO_MUST_HAVE_NOTE,
  PERMANENT_FOOTNOTE,
  WEIGHTS,
} from './constants';
import { matchKeywords } from './keywordMatch';
import type {
  AdviceEntry,
  BasicKey,
  Basics,
  BulletDetail,
  KeywordPartResult,
  KeywordTerm,
  PanelLines,
  PartName,
  PartResult,
  ScoreDisplayState,
  ScoreResult,
  ScoreResumeInput,
} from './types';

const BASIC_KEYS: readonly BasicKey[] = [
  'name',
  'email',
  'phone',
  'education',
  'skills',
  'bullet',
];

function emptyBasics(): Basics {
  return {
    name: { present: false, reason: 'missing' },
    email: { present: false, reason: 'missing' },
    phone: { present: false, reason: 'missing' },
    education: { present: false, reason: 'missing' },
    skills: { present: false, reason: 'missing' },
    bullet: { present: false, reason: 'missing' },
  };
}

/**
 * Deterministic Rubric v1 scoring.
 * - `units === null` (LaTeX mode) -> `available: false`, `score: null`, `basis: []`.
 * - `score === null` and `basis === []` whenever `!parts.keywords.measured`, while
 *   structured `bullets` and `basics` remain measured for the free breakdown.
 * - Structured (`mode: 'resume'`): 50/30/20 weighted sum; Flat (`mode: 'flat'`): 100% keywords.
 */
export function scoreResume(input: ScoreResumeInput): ScoreResult {
  const { units, bullets, basics, keywords, mode, hasJob = true, hasJd = true } = input;

  if (units === null) {
    return {
      available: false,
      score: null,
      basis: [],
      parts: {
        keywords: { measured: false, reason: 'latex' },
        bullets: { measured: false, reason: 'latex' },
        basics: { measured: false, reason: 'latex' },
      },
    };
  }

  let keywordsPart: KeywordPartResult;
  if (!hasJob) {
    keywordsPart = { measured: false, reason: 'no-job' };
  } else if (!hasJd) {
    keywordsPart = { measured: false, reason: 'no-description' };
  } else if (keywords == null) {
    keywordsPart = { measured: false, reason: 'no-keywords' };
  } else {
    const dropped =
      typeof keywords.dropped === 'number' &&
      Number.isFinite(keywords.dropped) &&
      keywords.dropped > 0
        ? Math.floor(keywords.dropped)
        : 0;
    const matched = matchKeywords(keywords.terms, units, mode, dropped);
    if (matched.usable < MIN_KEYWORDS) {
      keywordsPart =
        dropped > 0
          ? { measured: false, reason: 'few-keywords', dropped }
          : { measured: false, reason: 'few-keywords' };
    } else {
      keywordsPart = {
        measured: true,
        ratio: matched.ratio,
        detail: matched.detail,
      };
    }
  }

  let bulletsPart: PartResult<BulletDetail>;
  let basicsPart: PartResult<Basics>;

  if (mode === 'flat') {
    bulletsPart = { measured: false, reason: 'flat-text' };
    basicsPart = { measured: false, reason: 'flat-text' };
  } else {
    const bulletList = bullets ?? [];
    const n = bulletList.length;
    const faulty = bulletList.filter((b) => b.faults.length > 0);
    const clean = n - faulty.length;
    const withDigit = bulletList.filter((b) => b.hasDigit).length;
    const ratio = n === 0 ? 0 : clean / Math.max(n, MIN_BULLETS_DENOMINATOR);

    bulletsPart = {
      measured: true,
      ratio,
      detail: {
        n,
        clean,
        withDigit,
        faulty,
        tooFewBullets: n < MIN_BULLETS_DENOMINATOR,
        figureHint: n > 0 && withDigit * 3 < n,
      },
    };

    const resolvedBasics = basics ?? emptyBasics();
    let presentCount = 0;
    for (const key of BASIC_KEYS) {
      if (resolvedBasics[key].present) {
        presentCount += 1;
      }
    }
    basicsPart = {
      measured: true,
      ratio: presentCount / BASICS_COUNT,
      detail: resolvedBasics,
    };
  }

  let score: number | null = null;
  let basis: PartName[] = [];

  if (keywordsPart.measured) {
    if (mode === 'flat') {
      score = Math.round(100 * keywordsPart.ratio);
      basis = ['keywords'];
    } else if (bulletsPart.measured && basicsPart.measured) {
      score = Math.round(
        WEIGHTS.keywords * keywordsPart.ratio +
          WEIGHTS.bullets * bulletsPart.ratio +
          WEIGHTS.basics * basicsPart.ratio,
      );
      basis = ['keywords', 'bullets', 'basics'];
    }
  }

  return {
    available: true,
    score,
    basis,
    parts: {
      keywords: keywordsPart,
      bullets: bulletsPart,
      basics: basicsPart,
    },
  };
}

/**
 * Locale-deterministic token count formatter (e.g. 2100 -> "2,100").
 */
export function formatTokenCount(tokens: number): string {
  return Math.round(tokens).toLocaleString('en-US');
}

/**
 * Verbatim Rev 3 notice when `filterByDescription` drops terms absent from the JD.
 */
export function formatDroppedKeywordsNote(dropped?: number): string | null {
  if (typeof dropped !== 'number' || !Number.isFinite(dropped)) {
    return null;
  }
  const count = Math.floor(dropped);
  if (count <= 0) {
    return null;
  }
  return `${count} suggested keyword(s) were not in the job description and were ignored.`;
}

function formatActionLabel(base: string, tokenEstimate?: number): string {
  if (typeof tokenEstimate === 'number' && Number.isFinite(tokenEstimate) && tokenEstimate > 0) {
    return `${base} (about ${formatTokenCount(tokenEstimate)} tokens)`;
  }
  return base;
}

interface ResolvedDisplay {
  chip: string;
  panel: PanelLines;
}

/**
 * Single ordered resolver for the 9-row Screen text table (first match wins).
 * Rows 4 (loading) and 5 (error) take precedence over Rows 6 (no list) and 7 (<5 terms).
 */
function resolveDisplayRow(state: ScoreDisplayState): ResolvedDisplay {
  const showStructuredBreakdown = state.mode === 'resume';

  // Row 1: LaTeX mode
  if (state.isLatex || !state.result.available) {
    return {
      chip: 'Score n/a',
      panel: {
        row: 1,
        status: 'The score is not available for a resume edited as LaTeX.',
        note: null,
        action: null,
        footnote: null,
        showStructuredBreakdown: false,
      },
    };
  }

  // Row 2: No job linked / selected
  if (!state.hasJob) {
    return {
      chip: 'Score · no job',
      panel: {
        row: 2,
        status:
          state.surface === 'resume-check'
            ? 'Pick or paste a job description above to score keywords.'
            : 'This resume is not linked to a job, so keywords are not scored. Tailor it for a job, or check it on the Resume check page.',
        note: null,
        action: null,
        footnote: null,
        showStructuredBreakdown,
      },
    };
  }

  // Row 3: Job source has no non-blank description
  if (!state.hasJd) {
    return {
      chip: 'Score · no JD',
      panel: {
        row: 3,
        status:
          state.jobSource === 'paste'
            ? 'Paste a job description above to score keywords.'
            : 'Add the job description in the Job Tracker to score keywords.',
        note: null,
        action: null,
        footnote: null,
        showStructuredBreakdown,
      },
    };
  }

  // Row 4: Keyword request in flight (overrides Rows 6 and 7)
  if (state.loading) {
    return {
      chip: 'Getting keywords…',
      panel: {
        row: 4,
        status: 'Getting job keywords…',
        note: null,
        action: {
          kind: state.hasKeywordList ? 'retry' : 'fetch',
          label: 'Getting job keywords…',
          disabled: true,
        },
        footnote: null,
        showStructuredBreakdown,
      },
    };
  }

  // Row 5: Keyword request failed (overrides Rows 6 and 7)
  const trimmedError = state.error?.trim() ?? '';
  if (trimmedError.length > 0) {
    const allowRetry = state.canRetry !== false && trimmedError !== JOB_NOT_FOUND_MESSAGE;
    return {
      chip: 'Score · error',
      panel: {
        row: 5,
        status: trimmedError,
        note: null,
        action: allowRetry
          ? {
              kind: 'retry',
              label: formatActionLabel('Try again', state.tokenEstimate),
              disabled: false,
            }
          : null,
        footnote: null,
        showStructuredBreakdown,
      },
    };
  }

  // Row 6: No keyword list yet
  if (!state.hasKeywordList) {
    return {
      chip: 'Get keywords',
      panel: {
        row: 6,
        status: "No job keywords yet. Get the job's keyword list to compute your score.",
        note: null,
        action: {
          kind: 'fetch',
          label: formatActionLabel('Get job keywords', state.tokenEstimate),
          disabled: false,
        },
        footnote: null,
        showStructuredBreakdown,
      },
    };
  }

  // Row 7: Keyword list exists, < 5 usable terms after filter & merge
  if (!state.result.parts.keywords.measured || state.result.score === null) {
    return {
      chip: 'Score · few keywords',
      panel: {
        row: 7,
        status:
          'This job description gave fewer than 5 usable keywords, so keywords are not scored.',
        note: null,
        action: {
          kind: 'retry',
          label: formatActionLabel('Try again', state.tokenEstimate),
          disabled: false,
        },
        footnote: null,
        showStructuredBreakdown,
      },
    };
  }

  // Row 8: Pasted or uploaded text (`mode: 'flat'`) with >= 5 usable terms
  if (state.mode === 'flat') {
    return {
      chip: `${state.result.score} · keywords only`,
      panel: {
        row: 8,
        status:
          'Only keywords are scored for pasted or uploaded text (no structured bullets or sections).',
        note: null,
        action: null,
        footnote: PERMANENT_FOOTNOTE,
        showStructuredBreakdown: false,
      },
    };
  }

  // Row 9: Structured resume (`mode: 'resume'`) with >= 5 usable terms
  const { mustFound, mustTotal } = state.result.parts.keywords.detail;
  return {
    chip:
      mustTotal > 0
        ? `${state.result.score} · must-have ${mustFound}/${mustTotal}`
        : `${state.result.score}`,
    panel: {
      row: 9,
      status: 'Based on job keywords, bullets, and basics.',
      note: mustTotal === 0 ? NO_MUST_HAVE_NOTE : null,
      action: null,
      footnote: PERMANENT_FOOTNOTE,
      showStructuredBreakdown: true,
    },
  };
}

/**
 * Toolbar chip text implementing the ordered 9-row Screen text table.
 */
export function chipText(state: ScoreDisplayState): string {
  return resolveDisplayRow(state).chip;
}

/**
 * ScorePanel header status, note, action button, permanent footnote (Rows 8-9 only),
 * and structured breakdown visibility flag.
 */
export function panelLines(state: ScoreDisplayState): PanelLines {
  return resolveDisplayRow(state).panel;
}

/**
 * Build a deterministic, order-independent key from keyword terms (`term:priority`
 * sorted in standard UTF-16 order and joined with `|`). Does not mutate input.
 */
export function buildKeywordKey(terms: readonly KeywordTerm[] | null | undefined): string {
  if (!terms || terms.length === 0) return '';
  return terms
    .map((t) => `${t.term}:${t.priority}`)
    .sort()
    .join('|');
}

/**
 * Return true iff a completed advice entry no longer matches the current resume
 * prompt text or keyword key.
 */
export function isAdviceStale(
  entry: AdviceEntry | null | undefined,
  currentPromptText: string,
  currentKeywordKey: string,
): boolean {
  if (!entry || entry.status !== 'done' || !entry.result) {
    return false;
  }
  return entry.promptText !== currentPromptText || entry.keywordKey !== currentKeywordKey;
}
