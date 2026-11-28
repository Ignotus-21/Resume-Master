import { describe, it, expect } from 'vitest';
import { resolvePreselectedJobId } from './jobPreselect';

const jobs = [{ _id: 'a1' }, { _id: 'b2' }];

describe('resolvePreselectedJobId', () => {
  it('returns the id when it is in the list', () => {
    expect(resolvePreselectedJobId('b2', jobs)).toBe('b2');
  });
  it('ignores an id that is not in the list', () => {
    expect(resolvePreselectedJobId('zz', jobs)).toBe('');
  });
  it('returns nothing before the jobs have loaded', () => {
    expect(resolvePreselectedJobId('a1', [])).toBe('');
  });
  it('returns nothing when no id was requested', () => {
    expect(resolvePreselectedJobId(null, jobs)).toBe('');
    expect(resolvePreselectedJobId(undefined, jobs)).toBe('');
    expect(resolvePreselectedJobId('', jobs)).toBe('');
  });
  it('does not match on a prefix', () => {
    expect(resolvePreselectedJobId('a', jobs)).toBe('');
  });
});
