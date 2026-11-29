import { describe, it, expect } from 'vitest';
import {
  filterByDescription,
  matchKeywords,
  matchTerm,
  mergeEquivalentTerms,
} from './keywordMatch';
import type { KeywordTerm, TextUnit, UnitKind } from './types';

const term = (
  value: string,
  priority: 'must' | 'nice' = 'must',
  aliases?: string[],
): KeywordTerm => (aliases ? { term: value, aliases, priority } : { term: value, priority });

const unit = (text: string, kind: UnitKind = 'bullet', section = 'experience'): TextUnit => ({
  section,
  kind,
  text,
});

describe('matchTerm — all 27 Rev 3 Match Table rows', () => {
  const rows: Array<[number, string, string, UnitKind, 'resume' | 'flat', boolean]> = [
    [1, 'REST API', 'built REST APIs', 'bullet', 'resume', true],
    [2, 'Java', 'JavaScript', 'bullet', 'resume', false],
    [3, 'React', 'reactive', 'bullet', 'resume', false],
    [4, 'Node', 'Node.js', 'bullet', 'resume', true],
    [5, 'PostgreSQL', 'Postgres', 'bullet', 'resume', true],
    [6, 'Kubernetes', 'k8s', 'bullet', 'resume', true],
    [7, 'Kubernetes', 'Kubernetes', 'bullet', 'resume', true],
    [8, 'CI/CD', 'CI-CD pipelines', 'bullet', 'resume', true],
    [9, 'front-end', 'frontend', 'bullet', 'resume', true],
    [10, 'frontend', 'front-end', 'bullet', 'resume', true],
    [11, '.NET', 'used .NET.', 'bullet', 'resume', true],
    [12, 'C', 'C, C++', 'skill', 'resume', true],
    [13, 'C', 'C++ and C#', 'skill', 'resume', false],
    [14, 'C', 'C, C++', 'bullet', 'resume', false],
    [15, 'Go', 'Must have Go and SQL', 'text', 'flat', true],
    [16, 'Go', 'go to market', 'text', 'flat', false],
    [17, 'Go', 'golang services', 'bullet', 'resume', true],
    [18, 'Go', 'Golang', 'text', 'flat', true],
    [19, 'Golang', 'go to market', 'text', 'flat', false],
    [20, 'Golang', 'go to market', 'bullet', 'resume', false],
    [21, 'Go', 'Go to market strategy', 'text', 'flat', true],
    [22, 'ML', 'built ML pipelines', 'bullet', 'resume', true],
    [23, 'R', 'R&D', 'text', 'flat', true],
    [24, 'C', 'Objective-C', 'skill', 'resume', true],
    [25, 'Python', 'Python3', 'bullet', 'resume', false],
    [26, '.NET', 'ASP.NET', 'bullet', 'resume', false],
    [27, 'testing', 'tested', 'bullet', 'resume', false],
  ];

  it.each(rows)(
    'Row %i: term "%s" vs "%s" (%s / %s) -> %s',
    (_row, kw, text, kind, mode, expected) => {
      const res = matchTerm(term(kw), [unit(text, kind)], mode);
      expect(res.matched).toBe(expected);
    },
  );
});

describe('matchTerm — Step 5 joins, Step 6 aliases, Step 7 per-occurrence', () => {
  it('supports two-word join & reverse join across hyphens, spaces, en-dashes, and plurals', () => {
    expect(matchTerm(term('front-end'), [unit('built frontends')], 'resume').matched).toBe(true);
    expect(matchTerm(term('front end'), [unit('frontend architecture')], 'resume').matched).toBe(true);
    expect(matchTerm(term('front\u2013end'), [unit('frontend UI')], 'resume').matched).toBe(true);
    expect(matchTerm(term('frontend'), [unit('front-end engineering')], 'resume').matched).toBe(true);
    expect(matchTerm(term('DevOps'), [unit('led dev-ops automation')], 'resume').matched).toBe(true);
    expect(matchTerm(term('dev-ops'), [unit('owned DevOps pipelines')], 'resume').matched).toBe(true);
  });

  it('blocks two-word join / reverse join for ambiguous short terms', () => {
    expect(matchTerm(term('Go'), [unit('g o', 'skill')], 'resume').matched).toBe(false);
    expect(matchTerm(term('Go'), [unit('G O', 'text')], 'flat').matched).toBe(false);
    expect(matchTerm(term('g o'), [unit('Go', 'bullet')], 'resume').matched).toBe(false);
    expect(matchTerm(term('g o'), [unit('go to market', 'text')], 'flat').matched).toBe(false);
  });

  it('does not match multi-word consecutive phrases across separate unit boundaries', () => {
    const units = [unit('designed REST', 'bullet'), unit('API gateway', 'bullet')];
    expect(matchTerm(term('REST API'), units, 'resume').matched).toBe(false);
  });

  it('evaluates Step 7 per occurrence in mixed text and supports multi-word aliases', () => {
    expect(
      matchTerm(term('Go'), [unit('go to market with golang services', 'bullet')], 'resume').matched,
    ).toBe(true);
    expect(
      matchTerm(term('Go'), [unit('go to market with Go', 'text')], 'flat').matched,
    ).toBe(true);
    expect(matchTerm(term('Go'), [unit('built GO services', 'text')], 'flat').matched).toBe(true);
    expect(matchTerm(term('Go'), [unit('built gO services', 'text')], 'flat').matched).toBe(false);
    expect(matchTerm(term('C'), [unit('c', 'skill')], 'resume').matched).toBe(true);
    expect(matchTerm(term('C'), [unit('c', 'text')], 'flat').matched).toBe(false);
    expect(matchTerm(term('C'), [unit('c', 'bullet')], 'resume').matched).toBe(false);
    expect(matchTerm(term('R'), [unit('R', 'text')], 'flat').matched).toBe(true);
    expect(matchTerm(term('R'), [unit('r', 'text')], 'flat').matched).toBe(false);

    // Multi-word alias on ambiguous term matches normally in bullets
    expect(
      matchTerm(term('Go', 'must', ['Go language', '---']), [unit('wrote Go language tools')], 'resume')
        .matched,
    ).toBe(true);

    // Non-ambiguous short terms match in bullets
    for (const kw of ['AI', 'ML', 'UI', 'QA', 'JS', 'C++', 'C#']) {
      expect(matchTerm(term(kw), [unit(`built ${kw} systems`, 'bullet')], 'resume').matched).toBe(
        true,
      );
    }

    // Blank / punctuation-only primary term never matches even with valid aliases
    expect(
      matchTerm(term('---', 'must', ['React']), [unit('React', 'bullet')], 'resume').matched,
    ).toBe(false);
  });

  it('scans all units so kinds captures skill + bullet and skill + text accurately', () => {
    const resBullet = matchTerm(
      term('React'),
      [unit('React', 'skill', 'skills'), unit('Built React dashboard', 'bullet', 'experience')],
      'resume',
    );
    expect(resBullet.matched).toBe(true);
    expect(resBullet.kinds).toEqual(new Set(['skill', 'bullet']));

    const resText = matchTerm(
      term('React'),
      [unit('React', 'skill', 'skills'), unit('React Platform', 'text', 'projects')],
      'resume',
    );
    expect(resText.matched).toBe(true);
    expect(resText.kinds).toEqual(new Set(['skill', 'text']));
  });
});

describe('4-step keyword pipeline: filterByDescription, mergeEquivalentTerms, matchKeywords', () => {
  it('Step 1 & 2: drops blank/punct-only primary terms without incrementing dropped, then filters in flat mode', () => {
    const jdUnits = [
      unit('We need Python, ReactJS, and a go to market strategy.', 'text', 'text'),
    ];
    const input: KeywordTerm[] = [
      term('   ', 'must', ['Python']),
      term('---', 'nice'),
      term('Python', 'must'),
      term('React', 'must', ['ReactJS']),
      term('Go', 'must'), // fails flat mode on lowercase "go"
      term('Rust', 'nice'), // absent from JD
    ];

    const filtered = filterByDescription(input, jdUnits);
    expect(filtered.terms.map((t) => t.term)).toEqual(['Python', 'React']);
    expect(filtered.dropped).toBe(2); // only Go and Rust counted; blank & "---" excluded
  });

  it('Step 3: mergeEquivalentTerms keeps first term, upgrades priority, unions aliases without mutating input', () => {
    const input: KeywordTerm[] = [
      { term: 'Node', aliases: ['NodeJS', '  '], priority: 'nice' },
      { term: 'Node.js', aliases: ['nodejs', 'Node Runtime'], priority: 'must' },
      { term: 'Kubernetes', aliases: ['Kube'], priority: 'must' },
      { term: 'k8s', aliases: ['kube', 'K8s Cluster'], priority: 'nice' },
      { term: 'REST API', priority: 'nice' },
      { term: 'REST APIs', priority: 'must' },
      { term: 'Go', aliases: ['Go lang'], priority: 'nice' },
      { term: 'Golang', aliases: ['go lang', 'Go language'], priority: 'must' },
      { term: '---', priority: 'must' }, // defensively skipped
    ];
    const snapshot = JSON.parse(JSON.stringify(input));

    const merged = mergeEquivalentTerms(input);
    expect(input).toEqual(snapshot); // no mutation
    expect(merged).toEqual([
      { term: 'Node', aliases: ['NodeJS', 'Node Runtime'], priority: 'must' },
      { term: 'Kubernetes', aliases: ['Kube', 'K8s Cluster'], priority: 'must' },
      { term: 'REST API', priority: 'must' },
      { term: 'Go', aliases: ['Go lang', 'Go language'], priority: 'must' },
    ]);
  });

  it('Step 3: Go/Golang merge order does not change matching behavior', () => {
    const bulletGo = [unit('go to market strategy', 'bullet')];
    const bulletGolang = [unit('built golang microservices', 'bullet')];
    const a = mergeEquivalentTerms([term('Go', 'must'), term('Golang', 'nice')]);
    const b = mergeEquivalentTerms([term('Golang', 'nice'), term('Go', 'must')]);

    expect(matchTerm(a[0], bulletGo, 'resume').matched).toBe(false);
    expect(matchTerm(b[0], bulletGo, 'resume').matched).toBe(false);
    expect(matchTerm(a[0], bulletGolang, 'resume').matched).toBe(true);
    expect(matchTerm(b[0], bulletGolang, 'resume').matched).toBe(true);
  });

  it('Step 4: counts usable terms after merge (5 surviving collapsing to 4 usable)', () => {
    const surviving = [
      term('Kubernetes', 'must'),
      term('k8s', 'nice'),
      term('Python', 'must'),
      term('SQL', 'must'),
      term('Docker', 'nice'),
    ];
    const res = matchKeywords(surviving, [unit('Kubernetes Python SQL Docker', 'bullet')], 'resume');
    expect(res.usable).toBe(4);
  });

  it('Step 9 & skillsOnly: counts repeated matches once, tracks skill-only terms, and suppresses canonical c/r/go', () => {
    const terms: KeywordTerm[] = [
      term('React', 'must'),
      term('PostgreSQL', 'must'),
      term('Docker', 'nice'),
      term('C', 'must'),
      term('R', 'nice'),
      term('Go', 'must'),
      term('Golang', 'nice'), // merges into Go
      term('C++', 'must'),
      term('C#', 'nice'),
    ];
    const units: TextUnit[] = [
      unit('React PostgreSQL Docker C R Go C++ C#', 'skill', 'skills'),
      unit('Docker', 'skill', 'projects'),
      unit('Built React React React dashboard with React', 'bullet', 'experience'),
    ];

    const res = matchKeywords(terms, units, 'resume', 1);
    expect(res.usable).toBe(8);
    expect(res.detail.dropped).toBe(1);
    expect(res.detail.found.map((t) => t.term)).toEqual([
      'React',
      'PostgreSQL',
      'Docker',
      'C',
      'R',
      'Go',
      'C++',
      'C#',
    ]);
    expect(res.detail.missing).toEqual([]);
    expect(res.detail.mustFound).toBe(5);
    expect(res.detail.mustTotal).toBe(5);
    expect(res.ratio).toBe(1);

    // React is backed up in a bullet; C, R, Go/Golang are suppressed; PostgreSQL, Docker, C++, C# remain
    expect(res.detail.skillsOnly.map((t) => t.term)).toEqual([
      'PostgreSQL',
      'Docker',
      'C++',
      'C#',
    ]);

    // Also verify standalone Golang (canonical 'go') is suppressed from skillsOnly
    const golangOnly = matchKeywords([term('Golang', 'must')], [unit('Go', 'skill', 'skills')], 'resume');
    expect(golangOnly.detail.found.map((t) => t.term)).toEqual(['Golang']);
    expect(golangOnly.detail.skillsOnly).toEqual([]);
  });
});
