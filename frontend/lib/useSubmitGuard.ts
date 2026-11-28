'use client';
import { useCallback, useState } from 'react';

// Blocks a second run of the same action while the first is still in flight.
//
// A `loading` state alone is not enough: two clicks in the same tick both read
// the stale state and both submit (this is how "Save Job" created two jobs).
// The in-flight set here is updated synchronously, so the second call returns
// before it starts any work.
//
// The core is framework-free so its behaviour is unit-testable (see
// useSubmitGuard.test.ts); the hook below only mirrors the busy keys into
// React state for rendering.

export interface SubmitGuard {
  /** Runs `fn` unless a run with the same key is in flight. A skipped run
   * resolves to undefined without calling `fn`. Errors from `fn` propagate. */
  run<T>(fn: () => Promise<T>, key?: string): Promise<T | undefined>;
  isBusy(key?: string): boolean;
}

export function createSubmitGuard(onChange?: (busyKeys: ReadonlySet<string>) => void): SubmitGuard {
  const inFlight = new Set<string>();
  const emit = () => onChange?.(new Set(inFlight));
  return {
    async run(fn, key = '') {
      if (inFlight.has(key)) return undefined;
      inFlight.add(key);
      emit();
      try {
        return await fn();
      } finally {
        inFlight.delete(key);
        emit();
      }
    },
    isBusy: (key = '') => inFlight.has(key),
  };
}

/**
 * React wrapper. Use one key per independent action, e.g. `delete:${id}`, so
 * guarding one row does not block the others.
 */
export function useSubmitGuard() {
  const [busyKeys, setBusyKeys] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [guard] = useState(() => createSubmitGuard(setBusyKeys));
  const run = useCallback(
    <T>(fn: () => Promise<T>, key = '') => guard.run(fn, key),
    [guard]
  );
  const isBusy = useCallback((key = '') => busyKeys.has(key), [busyKeys]);
  return { run, isBusy };
}
