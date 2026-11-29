// Real Mongoose Job model (NOT jest.mock('../models/Job')) so schema defaults
// and subdocument options ({ _id: false }, default: undefined) are exercised for real.
const Job = require('../models/Job');
const {
  KEYWORD_INPUT_CHARS,
  MIN_STORED_KEYWORDS,
  MAX_TERMS,
  MAX_ALIASES,
  MAX_TERM_CHARS,
  sanitiseTerms,
  saveKeywords,
} = require('../services/jobKeywords');

afterEach(() => {
  jest.restoreAllMocks();
});

describe('Job.keywordMeta schema defaults (real Mongoose model)', () => {
  it('leaves keywordMeta as undefined on a newly instantiated Job (not { terms: [] })', () => {
    const job = new Job({ owner: 'u1', company: 'Acme', role: 'Backend Engineer' });
    expect(job.keywordMeta).toBeUndefined();
    expect(job.toObject().keywordMeta).toBeUndefined();
  });

  it('preserves explicit { terms: [] } without injecting _id on keywordMeta', () => {
    const job = new Job({
      owner: 'u1',
      company: 'Acme',
      role: 'Backend Engineer',
      keywordMeta: { terms: [] },
    });
    expect(job.keywordMeta.terms).toEqual([]);
    expect(job.toObject().keywordMeta).toEqual({ terms: [] });
  });

  it('stores terms cleanly without subdocument _id fields and validates priority enum', () => {
    const job = new Job({
      owner: 'u1',
      company: 'Acme',
      role: 'Backend Engineer',
      keywordMeta: {
        terms: [{ term: 'Go', aliases: ['Golang'], priority: 'must' }],
      },
    });
    expect(job.validateSync()).toBeUndefined();
    expect(job.toObject().keywordMeta).toEqual({
      terms: [{ term: 'Go', aliases: ['Golang'], priority: 'must' }],
    });

    const invalid = new Job({
      owner: 'u1',
      company: 'Acme',
      role: 'Backend Engineer',
      keywordMeta: {
        terms: [{ term: 'Go', aliases: [], priority: 'required' }],
      },
    });
    expect(invalid.validateSync()).toBeTruthy();
  });
});

describe('sanitiseTerms', () => {
  it('exports expected boundary constants', () => {
    expect(KEYWORD_INPUT_CHARS).toBe(8000);
    expect(MIN_STORED_KEYWORDS).toBe(5);
    expect(MAX_TERMS).toBe(25);
    expect(MAX_ALIASES).toBe(4);
    expect(MAX_TERM_CHARS).toBe(40);
  });

  it('returns [] for non-array inputs', () => {
    expect(sanitiseTerms(null)).toEqual([]);
    expect(sanitiseTerms(undefined)).toEqual([]);
    expect(sanitiseTerms('Node.js')).toEqual([]);
    expect(sanitiseTerms({})).toEqual([]);
  });

  it('trims, drops empty / >40-char terms without truncating, drops bad priorities, and dedupes case-insensitively', () => {
    const exact40 = 'a'.repeat(40);
    const over40 = 'b'.repeat(41);

    const out = sanitiseTerms([
      null,
      'string-entry',
      { term: 123, aliases: [], priority: 'must' },
      { term: '   ', aliases: [], priority: 'must' },
      { term: over40, aliases: [], priority: 'must' },
      { term: 'Docker', aliases: [], priority: 'required' },
      { term: `  ${exact40}  `, aliases: [], priority: 'nice' },
      { term: '  Node.js ', aliases: ['Node', 'node', 'NODE.JS', '  ', 'x'.repeat(41), 'NodeJS', 'ExpressNode', 'N1', 'N2', 'N3'], priority: 'must' },
      { term: 'node.js', aliases: ['Duplicate'], priority: 'nice' },
    ]);

    expect(out).toEqual([
      { term: exact40, aliases: [], priority: 'nice' },
      { term: 'Node.js', aliases: ['Node', 'NodeJS', 'ExpressNode', 'N1'], priority: 'must' },
    ]);
  });

  it('keeps up to 25 surviving terms after dropping invalid earlier entries', () => {
    const input = [
      { term: 'z'.repeat(41), aliases: [], priority: 'must' },
      { term: '', aliases: [], priority: 'must' },
      ...Array.from({ length: 30 }, (_, i) => ({
        term: `Skill-${i + 1}`,
        aliases: [],
        priority: i % 2 === 0 ? 'must' : 'nice',
      })),
    ];

    const out = sanitiseTerms(input);
    expect(out).toHaveLength(25);
    expect(out[0].term).toBe('Skill-1');
    expect(out[24].term).toBe('Skill-25');
  });

  it('handles non-array aliases and skips non-string alias items', () => {
    const out = sanitiseTerms([
      { term: 'Python', aliases: 'py', priority: 'must' },
      { term: 'Docker', aliases: null, priority: 'must' },
      { term: 'Redis', priority: 'nice' },
      { term: 'Kubernetes', aliases: [123, null, {}, true, 'K8s', undefined, 'kube'], priority: 'must' },
    ]);

    expect(out).toEqual([
      { term: 'Python', aliases: [], priority: 'must' },
      { term: 'Docker', aliases: [], priority: 'must' },
      { term: 'Redis', aliases: [], priority: 'nice' },
      { term: 'Kubernetes', aliases: ['K8s', 'kube'], priority: 'must' },
    ]);
  });
});

describe('saveKeywords', () => {
  const JOB_ID = '65f000000000000000000011';
  const TERMS = [{ term: 'PostgreSQL', aliases: ['Postgres'], priority: 'must' }];

  it('writes conditionally on { _id, owner, jdText: jdTextAtCall } and returns the refreshed job', async () => {
    const storedDoc = { _id: JOB_ID, owner: 'u1', jdText: 'Need Postgres', keywordMeta: { terms: TERMS } };
    const updateSpy = jest.spyOn(Job, 'updateOne').mockResolvedValue({ modifiedCount: 1 });
    const findSpy = jest.spyOn(Job, 'findOne').mockResolvedValue(storedDoc);

    const saved = await saveKeywords(JOB_ID, 'u1', 'Need Postgres', TERMS);

    expect(updateSpy).toHaveBeenCalledWith(
      { _id: JOB_ID, owner: 'u1', jdText: 'Need Postgres' },
      { $set: { keywordMeta: { terms: TERMS } } }
    );
    expect(findSpy).toHaveBeenCalledWith({ _id: JOB_ID, owner: 'u1' });
    expect(saved).toBe(storedDoc);
  });

  it('returns null if the job was deleted mid-call', async () => {
    jest.spyOn(Job, 'updateOne').mockResolvedValue({ modifiedCount: 0 });
    jest.spyOn(Job, 'findOne').mockResolvedValue(null);

    const saved = await saveKeywords(JOB_ID, 'u1', 'Need Postgres', TERMS);
    expect(saved).toBeNull();
  });
});
