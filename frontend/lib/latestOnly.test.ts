import { describe, it, expect, vi } from 'vitest';
import { createLatestOnlyRunner } from './latestOnly';

// Contract: never two runs in flight, and any number of triggers during a run
// produce exactly one follow-up.

const deferred = () => {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const tick = () => new Promise<void>((r) => setTimeout(r, 0));

// A job whose every call stays open until the test finishes it.
const controlledJob = () => {
  const calls: ReturnType<typeof deferred>[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const run = vi.fn(() => {
    const d = deferred();
    calls.push(d);
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    return d.promise.finally(() => { inFlight -= 1; });
  });
  return { run, calls, max: () => maxInFlight };
};

describe('createLatestOnlyRunner', () => {
  it('runs once for a single trigger', async () => {
    const run = vi.fn().mockResolvedValue(undefined);
    const runner = createLatestOnlyRunner(run);
    await runner.trigger();
    expect(run).toHaveBeenCalledTimes(1);
    expect(runner.isBusy()).toBe(false);
  });

  it('collapses many triggers during a run into exactly one follow-up', async () => {
    const job = controlledJob();
    const runner = createLatestOnlyRunner(job.run);

    const chain = runner.trigger();
    for (let i = 0; i < 25; i++) void runner.trigger(); // 25 keystrokes mid-compile
    expect(job.run).toHaveBeenCalledTimes(1);

    job.calls[0].resolve();
    await tick();
    expect(job.run).toHaveBeenCalledTimes(2); // one follow-up, not 25

    job.calls[1].resolve();
    await chain;
    expect(job.run).toHaveBeenCalledTimes(2);
    expect(runner.isBusy()).toBe(false);
  });

  it('never has two runs in flight', async () => {
    const job = controlledJob();
    const runner = createLatestOnlyRunner(job.run);

    const chain = runner.trigger();
    void runner.trigger();
    await tick();
    expect(job.run).toHaveBeenCalledTimes(1); // the follow-up waits for the first

    job.calls[0].resolve();
    await tick();
    void runner.trigger(); // arrives during the follow-up
    job.calls[1].resolve();
    await tick();
    job.calls[2].resolve();
    await chain;

    expect(job.run).toHaveBeenCalledTimes(3);
    expect(job.max()).toBe(1);
  });

  it('a trigger during a run returns immediately instead of waiting', async () => {
    const job = controlledJob();
    const runner = createLatestOnlyRunner(job.run);
    const chain = runner.trigger();

    let secondSettled = false;
    void runner.trigger().then(() => { secondSettled = true; });
    await tick();
    expect(secondSettled).toBe(true);
    expect(runner.isBusy()).toBe(true);

    job.calls[0].resolve();
    await tick();
    job.calls[1].resolve();
    await chain;
  });

  it('reports busy once at the start and once at the end of a whole chain', async () => {
    const job = controlledJob();
    const changes: boolean[] = [];
    const runner = createLatestOnlyRunner(job.run, (b) => changes.push(b));

    const chain = runner.trigger();
    void runner.trigger();
    expect(changes).toEqual([true]);
    job.calls[0].resolve();
    await tick();
    expect(changes).toEqual([true]); // still busy across the follow-up
    job.calls[1].resolve();
    await chain;
    expect(changes).toEqual([true, false]);
  });

  it('runs again for a trigger that arrives after the chain has finished', async () => {
    const run = vi.fn().mockResolvedValue(undefined);
    const runner = createLatestOnlyRunner(run);
    await runner.trigger();
    await runner.trigger();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('a failing run releases the runner and propagates the error', async () => {
    const run = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(undefined);
    const changes: boolean[] = [];
    const runner = createLatestOnlyRunner(run, (b) => changes.push(b));

    await expect(runner.trigger()).rejects.toThrow('boom');
    expect(runner.isBusy()).toBe(false);
    expect(changes).toEqual([true, false]);

    await runner.trigger();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('a failing run drops the pending follow-up instead of leaking it into the next chain', async () => {
    const first = deferred();
    const run = vi.fn()
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValue(undefined);
    const runner = createLatestOnlyRunner(run);

    const chain = runner.trigger();
    void runner.trigger(); // requests a follow-up
    first.reject(new Error('boom'));
    await expect(chain).rejects.toThrow('boom');
    expect(run).toHaveBeenCalledTimes(1);

    await runner.trigger(); // a fresh chain: exactly one run
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('the follow-up sees state changed after the first run started', async () => {
    // The runner passes no snapshot: run() reads the latest state itself.
    let doc = 'v1';
    const compiled: string[] = [];
    const gates = [deferred(), deferred()];
    let n = 0;
    const runner = createLatestOnlyRunner(() => {
      compiled.push(doc);
      return gates[n++].promise;
    });

    const chain = runner.trigger();
    doc = 'v2';
    void runner.trigger();
    doc = 'v3';
    void runner.trigger();
    gates[0].resolve();
    await tick();
    gates[1].resolve();
    await chain;

    expect(compiled).toEqual(['v1', 'v3']);
  });
});
