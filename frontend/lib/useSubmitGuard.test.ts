import { describe, it, expect, vi } from 'vitest';
import { createSubmitGuard } from './useSubmitGuard';

// The guard's contract: a second run with the same key, started before the
// first settles, does no work. This is the double-click case.

const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

describe('createSubmitGuard', () => {
  it('runs the action once when called twice in the same tick', async () => {
    const guard = createSubmitGuard();
    const gate = deferred<string>();
    const action = vi.fn(() => gate.promise);

    const first = guard.run(action);
    const second = guard.run(action); // the double click

    expect(action).toHaveBeenCalledTimes(1);
    expect(await second).toBeUndefined();
    gate.resolve('saved');
    expect(await first).toBe('saved');
  });

  it('allows the action again after the first run settles', async () => {
    const guard = createSubmitGuard();
    const action = vi.fn().mockResolvedValue('ok');
    await guard.run(action);
    await guard.run(action);
    expect(action).toHaveBeenCalledTimes(2);
  });

  it('releases the key when the action throws, and propagates the error', async () => {
    const guard = createSubmitGuard();
    const failing = vi.fn().mockRejectedValue(new Error('boom'));
    await expect(guard.run(failing)).rejects.toThrow('boom');
    expect(guard.isBusy()).toBe(false);

    const next = vi.fn().mockResolvedValue('ok');
    expect(await guard.run(next)).toBe('ok');
  });

  it('guards each key independently', async () => {
    const guard = createSubmitGuard();
    const gateA = deferred<void>();
    const a = vi.fn(() => gateA.promise);
    const b = vi.fn().mockResolvedValue(undefined);

    const runA = guard.run(a, 'delete:a');
    await guard.run(b, 'delete:b'); // a different row is not blocked
    expect(b).toHaveBeenCalledTimes(1);

    await guard.run(a, 'delete:a'); // the same row is
    expect(a).toHaveBeenCalledTimes(1);
    expect(guard.isBusy('delete:a')).toBe(true);
    expect(guard.isBusy('delete:b')).toBe(false);

    gateA.resolve();
    await runA;
    expect(guard.isBusy('delete:a')).toBe(false);
  });

  it('reports busy keys on start and on settle', async () => {
    const seen: string[][] = [];
    const guard = createSubmitGuard((keys) => seen.push([...keys]));
    const gate = deferred<void>();

    const run = guard.run(() => gate.promise, 'form');
    expect(seen).toEqual([['form']]);
    gate.resolve();
    await run;
    expect(seen).toEqual([['form'], []]);
  });

  it('does not report a change for a skipped run', async () => {
    const onChange = vi.fn();
    const guard = createSubmitGuard(onChange);
    const gate = deferred<void>();
    const run = guard.run(() => gate.promise);
    await guard.run(() => Promise.resolve());
    expect(onChange).toHaveBeenCalledTimes(1);
    gate.resolve();
    await run;
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});
