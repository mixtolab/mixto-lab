# Check again, when its turn comes, that what waited in a queue is still wanted

Date: 2026-12-31

**What happened.** A background refresh went to the source after its dataset had turned the option off or
published another version.

**Cause.** The queued request carries the query as it was when it was asked for. At its turn the access and
the limits were checked, not whether the reason to run it still held.

**Since then.** The engine compares the dataset's option and published version before running a refresh.
Prewarming already reads the published version at each turn.

**Guarded by.** `apps/web/src/server/query-cache-stale.test.ts`, the cases of a refresh still waiting.
