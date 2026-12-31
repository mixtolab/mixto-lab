/**
 * The refresh of what expired had nothing to do (ADR 0111): another already calculates that key
 * (`busy`), there is already something current (`fresh`), the cache did not respond
 * (`unavailable`), today's policy saves nothing (`no_cache`) or the installation limits changed
 * since it was asked and what would come out would no longer be that of that key
 * (`limits_changed`), the dataset turned the option off (`option_off`) or published another
 * version (`version_changed`). It is not a failure or a run: it leaves no row in the history, and the long
 * query that asked for it ends without a result.
 */
export type RefreshSkipReason =
  | "busy"
  | "fresh"
  | "unavailable"
  | "no_cache"
  | "limits_changed"
  | "option_off"
  | "version_changed";

export class QueryRefreshSkipped extends Error {
  constructor(readonly reason: RefreshSkipReason) {
    super(`Nothing to refresh: ${reason}`);
    this.name = "QueryRefreshSkipped";
  }
}
