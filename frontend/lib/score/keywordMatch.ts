import { AMBIGUOUS, PRIORITY_WEIGHT } from './constants';
import { canonical, canonicalWord, tokenize } from './tokens';
import type { KeywordDetail, KeywordTerm, TextUnit, UnitKind } from './types';

const AMBIGUOUS_SET: ReadonlySet<string> = new Set<string>(AMBIGUOUS);

const AMBIGUOUS_FLAT_RAW: ReadonlyMap<string, ReadonlySet<string>> = new Map<
  string,
  ReadonlySet<string>
>([
  ['c', new Set(['C'])],
  ['r', new Set(['R'])],
  ['go', new Set(['Go', 'GO'])],
]);

interface CanonicalToken {
  raw: string;
  lower: string;
  canon: string;
}

interface TokenizedUnit {
  kind: UnitKind;
  tokens: CanonicalToken[];
}

function preTokenizeUnits(units: readonly TextUnit[]): TokenizedUnit[] {
  return units.map((unit) => ({
    kind: unit.kind,
    tokens: tokenize(unit.text).map((w) => ({
      raw: w.raw,
      lower: w.lower,
      canon: canonicalWord(w.lower),
    })),
  }));
}

function isAmbiguousPrimary(term: KeywordTerm): boolean {
  const canon = canonical(term.term);
  return canon.length === 1 && AMBIGUOUS_SET.has(canon[0]);
}

/**
 * Steps 5 & 7: Match a canonical phrase against one pre-tokenised unit.
 */
function matchPhraseInUnit(
  phraseCanon: readonly string[],
  unitTokens: readonly CanonicalToken[],
  unitKind: UnitKind,
  mode: 'resume' | 'flat',
): boolean {
  const len = phraseCanon.length;
  if (len === 0 || unitTokens.length === 0) return false;

  // Step 7 (per text occurrence): single-word ambiguous terms `c`, `r`, `go`.
  // Returns here without ever running Step 5 reverse two-word join.
  if (len === 1 && AMBIGUOUS_SET.has(phraseCanon[0])) {
    const target = phraseCanon[0];
    const allowedFlatRaw = AMBIGUOUS_FLAT_RAW.get(target);
    for (const tok of unitTokens) {
      if (tok.canon !== target) continue;
      if (!AMBIGUOUS_SET.has(tok.lower)) return true; // (a) e.g. `golang`
      if (mode === 'resume' && unitKind === 'skill') return true; // (b)
      if (mode === 'flat' && (allowedFlatRaw?.has(tok.raw) ?? false)) return true; // (c)
    }
    return false;
  }

  // Step 5 (consecutive match)
  for (let i = 0; i <= unitTokens.length - len; i++) {
    let allMatch = true;
    for (let k = 0; k < len; k++) {
      if (unitTokens[i + k].canon !== phraseCanon[k]) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) return true;
  }

  // Step 5 (two-word join: `front-end` / `front end` -> `frontend`, `dev-ops` -> `devops`)
  if (len === 2) {
    const joined = canonicalWord(phraseCanon[0] + phraseCanon[1]);
    if (!AMBIGUOUS_SET.has(joined)) {
      for (const tok of unitTokens) {
        if (tok.canon === joined) return true;
      }
    }
  }

  // Step 5 (reverse two-word join: `frontend` -> `front-end`, non-ambiguous only)
  if (len === 1) {
    const target = phraseCanon[0];
    for (let i = 0; i < unitTokens.length - 1; i++) {
      if (canonicalWord(unitTokens[i].canon + unitTokens[i + 1].canon) === target) {
        return true;
      }
    }
  }

  return false;
}

function matchTermPre(
  term: KeywordTerm,
  preUnits: readonly TokenizedUnit[],
  mode: 'resume' | 'flat',
): { matched: boolean; kinds: Set<UnitKind> } {
  const primary = canonical(term.term);
  const kinds = new Set<UnitKind>();
  if (primary.length === 0) {
    return { matched: false, kinds };
  }

  const phrases: string[][] = [primary];
  if (term.aliases) {
    for (const alias of term.aliases) {
      const aliasCanon = canonical(alias);
      if (aliasCanon.length > 0) {
        phrases.push(aliasCanon);
      }
    }
  }

  // Scan ALL units without short-circuiting so `kinds` reflects every unit kind
  // where the term appears (needed for accurate `skillsOnly`).
  for (const unit of preUnits) {
    for (const phrase of phrases) {
      if (matchPhraseInUnit(phrase, unit.tokens, unit.kind, mode)) {
        kinds.add(unit.kind);
        break;
      }
    }
  }

  return { matched: kinds.size > 0, kinds };
}

/**
 * Steps 5-7: Test whether a keyword term (or any of its aliases) matches across
 * the given units, returning all unit kinds in which it appeared.
 */
export function matchTerm(
  term: KeywordTerm,
  units: readonly TextUnit[],
  mode: 'resume' | 'flat',
): { matched: boolean; kinds: Set<UnitKind> } {
  return matchTermPre(term, preTokenizeUnits(units), mode);
}

/**
 * Pipeline Steps 1-2:
 * 1. Drop entries whose primary `term` produces zero match words (not counted in `dropped`).
 * 2. Keep only entries that match `jdUnits` in `'flat'` mode; count removed terms in `dropped`.
 */
export function filterByDescription(
  terms: readonly KeywordTerm[],
  jdUnits: readonly TextUnit[],
): { terms: KeywordTerm[]; dropped: number } {
  const preJdUnits = preTokenizeUnits(jdUnits);
  const kept: KeywordTerm[] = [];
  let dropped = 0;

  for (const entry of terms) {
    if (tokenize(entry.term).length === 0) {
      continue;
    }
    if (matchTermPre(entry, preJdUnits, 'flat').matched) {
      kept.push(entry);
    } else {
      dropped += 1;
    }
  }

  return { terms: kept, dropped };
}

/**
 * Step 8 (Pipeline Step 3): Merge terms whose primary `term` canonical match-word
 * sequences are identical. Keeps the first display `term`, upgrades priority
 * (`'must'` beats `'nice'`), and unions trimmed, non-blank, case-insensitively
 * deduplicated `aliases` without mutating inputs.
 */
export function mergeEquivalentTerms(terms: readonly KeywordTerm[]): KeywordTerm[] {
  interface MergedBucket {
    term: string;
    priority: 'must' | 'nice';
    aliases: string[];
    aliasLower: Set<string>;
  }

  const buckets = new Map<string, MergedBucket>();

  const addAliases = (bucket: MergedBucket, rawAliases?: readonly string[]) => {
    if (!rawAliases) return;
    for (const raw of rawAliases) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const lower = trimmed.toLowerCase();
      if (!bucket.aliasLower.has(lower)) {
        bucket.aliasLower.add(lower);
        bucket.aliases.push(trimmed);
      }
    }
  };

  for (const entry of terms) {
    const canon = canonical(entry.term);
    if (canon.length === 0) continue;

    const key = canon.join(' ');
    const existing = buckets.get(key);
    if (!existing) {
      const bucket: MergedBucket = {
        term: entry.term,
        priority: entry.priority,
        aliases: [],
        aliasLower: new Set<string>(),
      };
      addAliases(bucket, entry.aliases);
      buckets.set(key, bucket);
    } else {
      if (entry.priority === 'must') {
        existing.priority = 'must';
      }
      addAliases(existing, entry.aliases);
    }
  }

  const merged: KeywordTerm[] = [];
  for (const bucket of buckets.values()) {
    if (bucket.aliases.length > 0) {
      merged.push({
        term: bucket.term,
        aliases: bucket.aliases,
        priority: bucket.priority,
      });
    } else {
      merged.push({
        term: bucket.term,
        priority: bucket.priority,
      });
    }
  }
  return merged;
}

/**
 * Steps 5-9: Merge equivalent terms, match each once against `units`, compute
 * priority-weighted coverage ratio, and collect `skillsOnly` (suppressing
 * canonical `c`, `r`, `go` whose bare spellings cannot match in bullets).
 */
export function matchKeywords(
  terms: readonly KeywordTerm[],
  units: readonly TextUnit[],
  mode: 'resume' | 'flat',
  dropped = 0,
): { usable: number; ratio: number; detail: KeywordDetail } {
  const merged = mergeEquivalentTerms(terms);
  const preUnits = preTokenizeUnits(units);

  const found: KeywordTerm[] = [];
  const missing: KeywordTerm[] = [];
  const skillsOnly: KeywordTerm[] = [];

  let weightFound = 0;
  let weightTotal = 0;
  let mustFound = 0;
  let mustTotal = 0;

  for (const entry of merged) {
    const weight = PRIORITY_WEIGHT[entry.priority];
    weightTotal += weight;
    if (entry.priority === 'must') {
      mustTotal += 1;
    }

    const { matched, kinds } = matchTermPre(entry, preUnits, mode);
    if (matched) {
      found.push(entry);
      weightFound += weight;
      if (entry.priority === 'must') {
        mustFound += 1;
      }
      if (
        mode === 'resume' &&
        kinds.size === 1 &&
        kinds.has('skill') &&
        !isAmbiguousPrimary(entry)
      ) {
        skillsOnly.push(entry);
      }
    } else {
      missing.push(entry);
    }
  }

  return {
    usable: merged.length,
    ratio: weightTotal > 0 ? weightFound / weightTotal : 0,
    detail: {
      found,
      missing,
      skillsOnly,
      dropped,
      mustFound,
      mustTotal,
    },
  };
}
