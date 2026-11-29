import {
  BULLET_FAULT_HINTS,
  WEAK_FIRST_WORDS,
  WEAK_OPENERS,
  WORDS_MAX,
  WORDS_MIN,
} from './constants';
import type { BulletFault } from './types';

const LEADING_BULLET_MARKS_RE = /^[\s\u2022\u2013\u25AA\-*\u00B7]+/;
const CURLY_APOSTROPHE_RE = /[\u2018\u2019]/g;
const HAS_ALNUM_RE = /[\p{L}\p{N}]/u;

const WEAK_OPENER_RE = new RegExp(
  `^(?:${WEAK_OPENERS.map((p) => p.replace(/ /g, '\\s+')).join('|')}|${WEAK_FIRST_WORDS.join('|')})(?![\\p{L}\\p{N}\\p{M}'])`,
  'iu',
);

const FAULT_PRIORITY: readonly BulletFault[] = ['weak-opener', 'too-long', 'too-short'];

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  let count = 0;
  for (const piece of trimmed.split(/\s+/)) {
    if (HAS_ALNUM_RE.test(piece)) {
      count += 1;
    }
  }
  return count;
}

/**
 * Evaluate a single counted bullet for faults, returned in priority order:
 * `'weak-opener'` -> `'too-long'` -> `'too-short'`.
 */
export function bulletFaults(text: string): BulletFault[] {
  const faults: BulletFault[] = [];

  const cleaned = text
    .replace(LEADING_BULLET_MARKS_RE, '')
    .replace(CURLY_APOSTROPHE_RE, "'")
    .normalize('NFC');

  if (WEAK_OPENER_RE.test(cleaned)) {
    faults.push('weak-opener');
  }

  const words = countWords(text);
  if (words > WORDS_MAX) {
    faults.push('too-long');
  } else if (words < WORDS_MIN) {
    faults.push('too-short');
  }

  return faults;
}

/**
 * Return the highest-priority inline hint for a bullet's fault list, or `null`.
 */
export function firstBulletHint(faults: readonly BulletFault[]): string | null {
  for (const fault of FAULT_PRIORITY) {
    if (faults.includes(fault)) {
      return BULLET_FAULT_HINTS[fault];
    }
  }
  return null;
}

/**
 * Non-scored figure hint check: true iff the bullet contains any ASCII digit.
 */
export function hasDigit(text: string): boolean {
  return /\d/.test(text);
}
