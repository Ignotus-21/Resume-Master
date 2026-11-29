import { describe, it, expect } from 'vitest';
import { canonical, canonicalWord, normalise, tokenize } from './tokens';

describe('normalise', () => {
  it('applies NFKD, strips combining marks, and preserves original case', () => {
    expect(normalise('Café Résumé ﬁnance C＋＋')).toBe('Cafe Resume finance C++');
    expect(normalise('Go, C++, Node.js')).toBe('Go, C++, Node.js');
  });

  it('normalises all 10 Unicode dash codepoints to ASCII hyphen', () => {
    const dashes = [
      '\u2010',
      '\u2011',
      '\u2012',
      '\u2013',
      '\u2014',
      '\u2015',
      '\u2212',
      '\uFE58',
      '\uFE63',
      '\uFF0D',
    ];
    for (const d of dashes) {
      expect(normalise(`front${d}end`)).toBe('front-end');
    }
  });

  it('converts curly single and double quotes to straight ASCII quotes', () => {
    expect(normalise('\u2018a\u2019 \u201Ab\u201B')).toBe("'a' 'b'");
    expect(normalise('\u201Cc\u201D \u201Ed\u201F')).toBe('"c" "d"');
  });
});

describe('tokenize', () => {
  it('extracts match words with raw and lower fields and strips trailing dots', () => {
    expect(tokenize('C, C++ and Node.js.')).toEqual([
      { raw: 'C', lower: 'c' },
      { raw: 'C++', lower: 'c++' },
      { raw: 'and', lower: 'and' },
      { raw: 'Node.js', lower: 'node.js' },
    ]);
  });

  it('handles leading/internal dots and separator characters accurately', () => {
    expect(tokenize('.NET').map((w) => w.lower)).toEqual(['.net']);
    expect(tokenize('used .NET.').map((w) => w.lower)).toEqual(['used', '.net']);
    expect(tokenize('ASP.NET').map((w) => w.lower)).toEqual(['asp.net']);
    expect(tokenize('CI/CD').map((w) => w.lower)).toEqual(['ci', 'cd']);
    expect(tokenize('CI\u2014CD').map((w) => w.lower)).toEqual(['ci', 'cd']);
    expect(tokenize('R&D').map((w) => w.lower)).toEqual(['r', 'd']);
    expect(tokenize('Objective-C').map((w) => w.lower)).toEqual(['objective', 'c']);
    expect(tokenize('Python3').map((w) => w.lower)).toEqual(['python3']);
    expect(tokenize('React+Redux').map((w) => w.lower)).toEqual(['react+redux']);
  });

  it('drops punctuation-only runs and returns [] for empty or whitespace text', () => {
    expect(tokenize('+++ ### ... --- ++#')).toEqual([]);
    expect(tokenize('')).toEqual([]);
    expect(tokenize('   \n\t  ')).toEqual([]);
  });
});

describe('canonicalWord & canonical', () => {
  it.each([
    ['Kubernetes', 'kubernetes'],
    ['k8s', 'kubernetes'],
    ['K8S', 'kubernetes'],
    ['Node', 'node.js'],
    ['Node.js', 'node.js'],
    ['nodejs', 'node.js'],
    ['PostgreSQL', 'postgresql'],
    ['postgres', 'postgresql'],
    ['Go', 'go'],
    ['Golang', 'go'],
    ['C++', 'c++'],
    ['cpp', 'c++'],
    ['C#', 'c#'],
    ['csharp', 'c#'],
    ['.NET', '.net'],
    ['dotnet', '.net'],
    ['JavaScript', 'javascript'],
    ['JS', 'javascript'],
    ['TypeScript', 'typescript'],
    ['TS', 'typescript'],
  ])('maps both columns of EQUIVALENTS and skips plural stripping: %s -> %s', (input, expected) => {
    expect(canonicalWord(input)).toBe(expected);
  });

  it('makes Kubernetes equal k8s (either column skips Step 4)', () => {
    expect(canonical('Kubernetes')).toEqual(canonical('k8s'));
    expect(canonical('PostgreSQL')).toEqual(canonical('Postgres'));
    expect(canonical('Node')).toEqual(canonical('Node.js'));
  });

  it('strips regular plurals in Step 4 while protecting all exception shapes', () => {
    expect(canonicalWord('apis')).toBe('api');
    expect(canonicalWord('databases')).toBe('database');
    expect(canonicalWord('frontends')).toBe('frontend');
    expect(canonicalWord('microservices')).toBe('microservice');

    // Exceptions preserved unchanged
    expect(canonicalWord('redis')).toBe('redis');
    expect(canonicalWord('analysis')).toBe('analysis');
    expect(canonicalWord('basis')).toBe('basis');
    expect(canonicalWord('class')).toBe('class');
    expect(canonicalWord('aws')).toBe('aws');
    expect(canonicalWord('css')).toBe('css');
    expect(canonicalWord('bus')).toBe('bus');
    expect(canonicalWord('status')).toBe('status');
    expect(canonicalWord('prometheus')).toBe('prometheus');
    expect(canonicalWord('3ds')).toBe('3ds');
    expect(canonicalWord('c++s')).toBe('c++s');
    expect(canonicalWord('node.js')).toBe('node.js');
  });

  it('is prototype-safe for Object.prototype property names', () => {
    expect(canonicalWord('constructor')).toBe('constructor');
    expect(canonicalWord('toString')).toBe('tostring');
    expect(canonicalWord('valueOf')).toBe('valueof');
    expect(canonicalWord('hasOwnProperty')).toBe('hasownproperty');
    expect(canonicalWord('__proto__')).toBe('__proto__');
    expect(canonical('constructor toString __proto__')).toEqual([
      'constructor',
      'tostring',
      'proto',
    ]);
  });
});
