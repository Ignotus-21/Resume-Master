import type { BasicKey, BulletFault } from './types';

export const WEIGHTS = { keywords: 50, bullets: 30, basics: 20 } as const;
export const PRIORITY_WEIGHT = { must: 2, nice: 1 } as const;
export const MIN_KEYWORDS = 5;
export const MIN_BULLETS_DENOMINATOR = 6;
export const BASICS_COUNT = 6;
export const FIGURE_HINT_SHARE = 1 / 3;
export const WORDS_MIN = 8;
export const WORDS_MAX = 30;
export const KEYWORD_INPUT_CHARS = 8000;
export const ADVICE_TEXT_CHARS = 12000;
export const MAX_FLAT_TEXT_CHARS = 20000;

export const WEAK_OPENERS = [
  'responsible for',
  'worked on',
  'helped with',
  'helped to',
  'assisted with',
  'involved in',
  'tasked with',
  'duties included',
] as const;

export const WEAK_FIRST_WORDS = [
  'i',
  "i'm",
  "i've",
  'my',
  'we',
  'our',
] as const;

// Maps alternative spelling -> canonical form (9 canonicals, 10 alternatives).
// Both columns are indexed in tokens.ts so either column skips Step 4 plural stripping.
export const EQUIVALENTS: Readonly<Record<string, string>> = {
  node: 'node.js',
  nodejs: 'node.js',
  js: 'javascript',
  ts: 'typescript',
  k8s: 'kubernetes',
  postgres: 'postgresql',
  csharp: 'c#',
  cpp: 'c++',
  dotnet: '.net',
  golang: 'go',
};

export const AMBIGUOUS = ['c', 'r', 'go'] as const;

export const BULLET_FAULT_HINTS: Readonly<Record<BulletFault, string>> = {
  'weak-opener': 'Starts with a weak phrase. Lead with what you did.',
  'too-long': 'Over 30 words. Split it or cut detail.',
  'too-short': 'Under 8 words. Add what you did and the result.',
};

export const BASIC_MESSAGES: Readonly<Record<BasicKey, { missing: string; hidden?: string }>> = {
  name: { missing: 'Add your name.' },
  email: { missing: 'Add your email.' },
  phone: { missing: 'Add your phone number.' },
  education: { missing: 'Add an education entry.', hidden: 'Education is hidden.' },
  skills: { missing: 'Add at least one skill.', hidden: 'Skills is hidden.' },
  bullet: {
    missing: 'Add at least one experience or project bullet.',
    hidden: 'Experience and Projects are hidden.',
  },
};

export const PERMANENT_FOOTNOTE =
  "Resume Master's own check against this job description. It is not a score from an employer's system. Add only skills and results that are true.";
export const FEWER_THAN_6_BULLETS_NOTE =
  'Fewer than 6 bullets: add bullets to earn full bullet points.';
export const FIGURE_HINT_NOTE =
  'Add a figure to a bullet if you have a real one (a count, a percentage, money, time).';
export const SKILLS_ONLY_NOTE = 'Back this up in a bullet if you can';
export const ADVICE_STALE_NOTE = 'The resume or job keywords changed since this advice.';
export const JOB_NOT_FOUND_MESSAGE = 'This job no longer exists.';
export const RATE_LIMIT_MESSAGE = 'Too many AI requests. Try again in a few minutes.';
export const NO_MUST_HAVE_NOTE = 'No must-have keywords listed for this job.';
