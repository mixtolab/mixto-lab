# Keep who asks and from where in every place that runs a query

Date: 2026-12-30

**What happened.** Moving a preview into a helper hid from the data access checks that the caller was an agent.

**Cause.** The checks know who asks only by the actor and the origin of the call, and a helper in the
middle puts its own.

**Since then.** Each surface calls `runQuery` with its actor and its origin, optional reviews included. That
test is run when a query entry point changes.

**Guarded by.** `apps/web/src/server/connection-boundary.test.ts`.
