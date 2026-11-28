// Runs an async job at most once at a time and collapses every request that
// arrives while it is running into ONE follow-up run.
//
// Used for the PDF preview compile. The backend runs a single Tectonic
// process, so a second compile request from the same tab would only wait in
// the backend's queue behind the first, and behind every other superseded
// one. With this runner a tab never has more than one compile request
// outstanding, and the follow-up always compiles the latest document because
// `run` reads the current state when it is called.
//
// Framework-free so the behaviour is unit-testable (see latestOnly.test.ts).

export interface LatestOnlyRunner {
  /** Start a run, or — if one is in flight — ask for one follow-up run when
   * it finishes. Resolves when the chain started by this call has finished;
   * a call that only requested a follow-up resolves immediately. */
  trigger(): Promise<void>;
  isBusy(): boolean;
}

export function createLatestOnlyRunner(
  run: () => Promise<void>,
  onBusyChange?: (busy: boolean) => void
): LatestOnlyRunner {
  let busy = false;
  let again = false;
  return {
    async trigger() {
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      onBusyChange?.(true);
      try {
        do {
          again = false;
          await run();
        } while (again);
      } finally {
        // Also reached when run() throws: drop any pending follow-up so the
        // next trigger() starts cleanly instead of inheriting a stale flag.
        again = false;
        busy = false;
        onBusyChange?.(false);
      }
    },
    isBusy: () => busy,
  };
}
