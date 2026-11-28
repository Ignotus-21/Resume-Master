// Which job to preselect from a `?jobId=` link. Returns '' until the jobs list
// has loaded, and for an id that is not one of the user's jobs (a stale or
// hand-edited link), so the page never holds a selection it cannot show.
export function resolvePreselectedJobId(
  requestedId: string | null | undefined,
  jobs: ReadonlyArray<{ _id: string }>,
): string {
  if (!requestedId) return '';
  return jobs.some((j) => j._id === requestedId) ? requestedId : '';
}
