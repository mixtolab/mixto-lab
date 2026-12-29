/** How old the data behind an answer is, so a page can say when it was updated (ADR 0296). */
import type { QueryRunResponse } from "./query-run";

/**
 * The moment a run's rows were read from the source: the saved copy's if they came from one, else
 * now less the age of the cached result, and now for a live read.
 */
export function runAsOf(run: Pick<QueryRunResponse, "ageSeconds" | "saved">, now: Date): Date {
  if (run.saved !== null) return run.saved.readAt;
  return run.ageSeconds === null ? now : new Date(now.getTime() - run.ageSeconds * 1000);
}

/** The older of two moments; an answer is only as fresh as the oldest thing it read. */
export const older = (a: Date | null, b: Date): Date => (a === null || b < a ? b : a);
