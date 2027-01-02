# When you lock many tables beside a running app, wait for one only while holding none

Date: 2027-01-01

**What happened.** A walk failed in CI before it began, with `deadlock detected` while emptying the
database, over a change that had nothing to do with it. Other times the emptying got through and it was
the app that lost: `query.job.kick_failed`, with the same error, in the middle of a run.

**Cause.** `lock table a, b, c in access exclusive mode` takes the locks one at a time, in the order
written, so asking for them all in one statement does not make them arrive together. The app takes
the same tables in other orders, also inside a single statement: a select that joins `query_job` and
`connection` locks the first and then the second. Reproduced with two sessions. No order of the list
fixes it, because the app has statements that go both ways.

**Since then.** The emptying waits only for the first table of each try, with nothing held, and takes
the others with `nowait`. If one is busy, it lets go of all of them and waits for that one first on
the next try. Who holds nothing while waiting cannot close a circle, whatever order the others follow.
Looked for elsewhere: this was the only place that empties or locks many tables beside a running app.
The cleanup of the copies drops a connection's schema through the app's own deletion, which was left
as it is.

**Guarded by.** `apps/web/src/e2e-vaciado.test.ts`, "an app transaction that reads one table and then
another, in either order, is not cut", that fails with the old emptying.
