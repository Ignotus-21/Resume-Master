import { describe, it, expect } from 'vitest';
import { bulletFaults, firstBulletHint, hasDigit } from './bulletChecks';
import { BULLET_FAULT_HINTS, WEAK_FIRST_WORDS, WEAK_OPENERS } from './constants';

describe('bulletFaults — weak openers & first-person words', () => {
  it.each(WEAK_OPENERS)('flags weak opener phrase "%s" case-insensitively', (phrase) => {
    const text = `${phrase.toUpperCase()} building distributed backend services for global customers`;
    expect(bulletFaults(text)).toContain('weak-opener');
  });

  it('flags weak opener phrases with multiple spaces between words', () => {
    expect(
      bulletFaults('Responsible   for migrating payment pipelines across three clusters'),
    ).toContain('weak-opener');
  });

  it.each(WEAK_FIRST_WORDS)('flags weak first word "%s"', (word) => {
    const text = `${word.charAt(0).toUpperCase()}${word.slice(1)} built scalable payment APIs serving thousands of daily users`;
    expect(bulletFaults(text)).toContain('weak-opener');
  });

  it('normalises curly apostrophes for I’m / I’ve and matches punctuation-followed openers', () => {
    expect(
      bulletFaults('I\u2019m building low-latency data pipelines across multiple cloud regions'),
    ).toContain('weak-opener');
    expect(
      bulletFaults('I\u2018ve led three major platform migrations with zero customer downtime'),
    ).toContain('weak-opener');
    expect(
      bulletFaults('I, along with two teammates, built real-time analytics dashboards'),
    ).toContain('weak-opener');
  });

  it.each(['\u2022', '\u2013', '\u25AA', '-', '*', '\u00B7', '  \u2022 - * '])(
    'strips leading bullet mark "%s" before checking opener',
    (prefix) => {
      expect(
        bulletFaults(`${prefix}Worked on distributed caching layers for checkout services`),
      ).toContain('weak-opener');
    },
  );

  it.each([
    'Implemented distributed caching layer reducing p99 checkout latency by 40%',
    "I'd rather automate regression testing across every backend deployment stage",
    "I'll coordinate service migrations across regional infrastructure teams every quarter",
    'MySQL query optimization reduced report generation latency from ten seconds',
    'Web services deployed across three regions with automated canary rollbacks',
    'Ouranos telemetry pipeline processed two million events every single minute',
    'Responsibly led incident response rotations across six production microservices',
    'Responsible forever changes were prevented by automated schema validation checks',
    'Worked out database sharding bottlenecks across ten regional storage clusters',
    'Helped migrate legacy monolith services onto containerized Kubernetes worker nodes',
  ])('does NOT flag whole-word negative boundary "%s"', (text) => {
    expect(bulletFaults(text)).not.toContain('weak-opener');
  });

  it.each([
    'I\u2019d rather automate regression testing across every backend deployment stage',
    'I\u2019ll coordinate service migrations across regional infrastructure teams every quarter',
    'I\u2018d automate nightly database backups across five production clusters reliably',
    'We\u2019ve migrated forty production microservices onto containerized clusters with zero downtime',
  ])('does NOT flag curly-apostrophe negative contraction "%s"', (text) => {
    expect(bulletFaults(text)).toEqual([]);
  });

  it('treats NFC and NFD accented openers identically and does not split combining marks', () => {
    const nfc = '\u00CDndexed five hundred thousand records across ten distributed clusters';
    const nfd = 'I\u0301ndexed five hundred thousand records across ten distributed clusters';
    expect(nfc.normalize('NFD')).toBe(nfd);
    expect(bulletFaults(nfc)).toEqual([]);
    expect(bulletFaults(nfd)).toEqual([]);

    // Stacked and uncomposable combining marks after "I" must not falsely match "I"
    expect(
      bulletFaults(
        'I\u0301\u0308ndexed five hundred thousand records across ten distributed clusters',
      ),
    ).toEqual([]);
    expect(
      bulletFaults('I\u030Bndexed five hundred thousand records across ten distributed clusters'),
    ).toEqual([]);

    // Genuine weak openers containing NFD text still flag properly
    expect(
      bulletFaults('Worked on re\u0301sume\u0301 parsing pipelines across ten regional clusters'),
    ).toEqual(['weak-opener']);
    expect(
      bulletFaults('I built re\u0301sume\u0301 parsing pipelines across ten regional clusters'),
    ).toEqual(['weak-opener']);
  });
});

describe('bulletFaults — word count boundaries & punctuation', () => {
  const words = (count: number) =>
    Array.from({ length: count }, (_, i) => `word${i + 1}`).join(' ');

  it('allows 8 and 30 words, flags <= 7 as too-short and >= 31 as too-long', () => {
    expect(bulletFaults(words(7))).toEqual(['too-short']);
    expect(bulletFaults(words(8))).toEqual([]);
    expect(bulletFaults(words(30))).toEqual([]);
    expect(bulletFaults(words(31))).toEqual(['too-long']);
    expect(bulletFaults('')).toEqual(['too-short']);
    expect(bulletFaults('   ')).toEqual(['too-short']);
  });

  it('excludes punctuation-only tokens and counts digit tokens in word count', () => {
    // 7 real words + 3 punctuation-only tokens -> still too-short
    expect(bulletFaults('\u2022 Built \u2014 fast / REST APIs for global teams')).toEqual([
      'too-short',
    ]);
    // 8 real words including digit tokens (40%, 12) -> clean
    expect(bulletFaults('\u2022 Cut API latency by 40% across 12 services')).toEqual([]);
  });
});

describe('priority order & firstBulletHint', () => {
  it('orders faults weak-opener -> too-long -> too-short and returns the highest-priority hint', () => {
    const shortWeak = bulletFaults('Worked on APIs');
    expect(shortWeak).toEqual(['weak-opener', 'too-short']);
    expect(firstBulletHint(shortWeak)).toBe(BULLET_FAULT_HINTS['weak-opener']);

    const longWeak = bulletFaults(
      `Responsible for ${Array.from({ length: 30 }, (_, i) => `detail${i}`).join(' ')}`,
    );
    expect(longWeak).toEqual(['weak-opener', 'too-long']);
    expect(firstBulletHint(longWeak)).toBe(BULLET_FAULT_HINTS['weak-opener']);

    // Out-of-order array still respects priority order
    expect(firstBulletHint(['too-short', 'weak-opener'])).toBe(BULLET_FAULT_HINTS['weak-opener']);
    expect(firstBulletHint(['too-short', 'too-long'])).toBe(BULLET_FAULT_HINTS['too-long']);
    expect(firstBulletHint(['too-short'])).toBe(BULLET_FAULT_HINTS['too-short']);
    expect(firstBulletHint([])).toBeNull();
  });

  it('matches verbatim Rev 3 copy strings for all three BULLET_FAULT_HINTS', () => {
    expect(BULLET_FAULT_HINTS).toEqual({
      'weak-opener': 'Starts with a weak phrase. Lead with what you did.',
      'too-long': 'Over 30 words. Split it or cut detail.',
      'too-short': 'Under 8 words. Add what you did and the result.',
    });
    expect(firstBulletHint(['weak-opener'])).toBe(
      'Starts with a weak phrase. Lead with what you did.',
    );
    expect(firstBulletHint(['too-long'])).toBe('Over 30 words. Split it or cut detail.');
    expect(firstBulletHint(['too-short'])).toBe(
      'Under 8 words. Add what you did and the result.',
    );
  });
});

describe('hasDigit', () => {
  it('returns true when any digit is present and false otherwise', () => {
    expect(hasDigit('Reduced latency by 40%')).toBe(true);
    expect(hasDigit('Improved throughput 3x')).toBe(true);
    expect(hasDigit('Shipped v2 platform in 2024')).toBe(true);
    expect(hasDigit('Zero downtime (0 incidents)')).toBe(true);
    expect(hasDigit('Built distributed payment APIs for customers')).toBe(false);
    expect(hasDigit('')).toBe(false);
  });
});
