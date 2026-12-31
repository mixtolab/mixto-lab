# Measure an age with the clock that stamped its start

Date: 2026-12-31

**What happened.** An instance whose clock was ahead gave up queued queries that had just arrived, and
one that was behind kept them past their limit. The history could record hours for a query of seconds.

**Cause.** The start was noted by the database and subtracted from the clock of the instance
(`Date.now()`).

**Since then.** The queue asks the database how long it has been. The sharing of places already took
its times from the database, and in the queue what still reads the local clock only spaces out work of
its own process.

**Guarded by.** `apps/web/src/server/query-jobs.test.ts`, "an instance whose clock does not agree with
that of the database", that fails with the old subtraction.
