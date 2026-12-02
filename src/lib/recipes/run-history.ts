/**
 * The failure banner rule: the newest finished run decides. A failure stays
 * visible until a later run succeeds; a run still in flight does not hide it.
 */
export function latestUnresolvedFailure<T extends { status: string }>(runsNewestFirst: T[]): T | null {
  for (const run of runsNewestFirst) {
    if (run.status === "running") continue;
    return run.status === "error" ? run : null;
  }
  return null;
}

export type ResultsAvailability = "has" | "none" | "unknown";

/** "none" is only claimable once the dataset load finished successfully and found nothing. */
export function resultsAvailability(s: {
  hasDetailResult: boolean;
  datasetInState: boolean;
  loading: boolean;
  errored: boolean;
}): ResultsAvailability {
  if (s.hasDetailResult || s.datasetInState) return "has";
  if (s.loading || s.errored) return "unknown";
  return "none";
}

export function failureBannerSentence(results: ResultsAvailability): string {
  if (results === "has") return "The data below is from the last successful run.";
  if (results === "none") return "This recipe has no successful run yet, so there are no results to show.";
  return "Stored results for this recipe are still being checked.";
}
