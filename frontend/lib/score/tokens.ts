import { EQUIVALENTS } from './constants';
import type { MatchWord } from './types';

const COMBINING_MARKS_RE = /\p{Mn}/gu;
const DASHES_RE = /[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g;
const CURLY_SINGLE_QUOTES_RE = /[\u2018\u2019\u201A\u201B]/g;
const CURLY_DOUBLE_QUOTES_RE = /[\u201C\u201D\u201E\u201F]/g;

const MATCH_WORD_RE = /(?:[\p{L}\p{N}+#]|\.(?=[\p{L}\p{N}]))+/gu;
const HAS_ALNUM_RE = /[\p{L}\p{N}]/u;
const LETTERS_ONLY_RE = /^[\p{L}]+$/u;

// Prototype-safe Map containing BOTH columns of EQUIVALENTS so either column
// maps to its canonical spelling and skips Step 4 plural stripping.
const EQUIVALENTS_MAP: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const [alt, canon] of Object.entries(EQUIVALENTS)) {
    map.set(alt, canon);
    map.set(canon, canon);
  }
  return map;
})();

/**
 * Step 1: Normalise Unicode compatibility/diacritics, dashes, and curly quotes
 * while preserving original case (needed for Step 7 flat-mode matching).
 */
export function normalise(text: string): string {
  return text
    .normalize('NFKD')
    .replace(COMBINING_MARKS_RE, '')
    .replace(DASHES_RE, '-')
    .replace(CURLY_SINGLE_QUOTES_RE, "'")
    .replace(CURLY_DOUBLE_QUOTES_RE, '"');
}

/**
 * Steps 1-2: Split normalised text into match words carrying `{ raw, lower }`.
 * Drops punctuation-only runs that contain no letter or digit.
 */
export function tokenize(text: string): MatchWord[] {
  const norm = normalise(text);
  const matches = norm.match(MATCH_WORD_RE);
  if (!matches) return [];

  const result: MatchWord[] = [];
  for (const raw of matches) {
    if (HAS_ALNUM_RE.test(raw)) {
      result.push({ raw, lower: raw.toLowerCase() });
    }
  }
  return result;
}

/**
 * Steps 3-4: Map a single match word to its canonical form.
 * Any word present in either column of EQUIVALENTS returns immediately and skips
 * Step 4 plural stripping (so `Kubernetes` and `k8s` both yield `kubernetes`).
 */
export function canonicalWord(word: string): string {
  const lower = word.toLowerCase();
  const mapped = EQUIVALENTS_MAP.get(lower);
  if (mapped !== undefined) {
    return mapped;
  }

  if (
    LETTERS_ONLY_RE.test(lower) &&
    lower.length >= 4 &&
    lower.endsWith('s') &&
    !lower.endsWith('ss') &&
    !lower.endsWith('us') &&
    !(lower.length >= 5 && lower.endsWith('is'))
  ) {
    return lower.slice(0, -1);
  }

  return lower;
}

/**
 * Steps 1-4: Tokenise text and map each match word to its canonical form.
 */
export function canonical(text: string): string[] {
  return tokenize(text).map((w) => canonicalWord(w.lower));
}
