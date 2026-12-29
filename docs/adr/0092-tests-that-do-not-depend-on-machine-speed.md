# 0092. Tests that do not depend on how long the machine takes

Date: 2026-11-21. Status: accepted, reviewed (see "Changes from the review", at the end). Fix (N2). It touches a sensitive
route, but only its tests: `packages/platform/src/materialization/postgres.test.ts` and
`postgres-session.settings.test.ts`, and that is why it carries its own review. It also changes a product
file, `apps/web/src/server/files.ts` (an option, see 4). What is marked as a proposal was not
asked for. It follows [ADR 0042](0042-test-deadlines.md) (no deadline goes up) and
[ADR 0086](0086-connection-cap-for-the-whole-test-run.md) (a test also waits for
its reservation, and that wait falls outside its deadline).

## What was happening

Seven tests went red by deadline in PRs that did not touch them, when the machine had several
runs at once. They were measured before changing anything, each alone (`vitest run <archivo>`) and with
the machine loaded on purpose: 14 processes occupying the CPU and the whole `TURBO_FORCE=true pnpm test`
repeated, at the same time (system load between 40 and 57 with 12 cores). Five runs of each
file, and where that was not enough, the measurement of the hook or the test separately:

| Test                                                       | Alone    | Loaded (before the fix)                                      | Cause                                                                         |
| ---------------------------------------------------------- | -------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| `postgres-session.settings`, "tienen cada una un texto…"   | 0.9 s    | went past its 5 s in 3 of 5 runs                             | some 900 questions to the server, one after another                           |
| `connection-delete`, "dos pasadas a la vez…"               | 0.3 s    | went past its 5 s in 3 of 5 runs                             | three whole rounds in a single test                                           |
| `files-sweep`, "con más de 200 subidas vencidas…"          | 1.2 s    | from 5 to 25 s; went past its 30 s in 1 of 6 runs            | 200 failures per round, in four rounds: thousands of round trips              |
| `files`, "la vista previa recorta los valores muy largos…" | 0.4 s    | did not reproduce in 5 runs (it did in the control)          | 15 MB of text per test to test a cut of 500 characters                        |
| `query-slots`, "el que espera recibe el lugar…" and others | 0.6 s    | did not reproduce in 5 runs (it did in the control)          | they waited 100 or 150 ms of clock and assumed the other was already queued   |
| `schema`, "varias instancias pueden migrar a la vez…"      | 0.2 s    | 4 to 11 s in 12 runs (migrating 2 to 6 s, deleting 1 to 5 s) | work slow on purpose: it creates, migrates and deletes its own database       |
| `postgres.test.ts`, the final hook (`afterAll`)            | 1 to 2 s | 2 to 11 s in 8 runs                                          | deleting the database, two more databases and over a hundred roles one by one |

Those that did not reproduce say so: no failure is invented for them. They are fixed by what is
measured (volume of work, clocks and order assumptions) and checked with the 20 runs.

That of `query-slots` also had two hidden clocks: a time cap for "without waiting" and
another of `WAITING_TTL_MS + 2 s` for the expired turn, which slept 5 s for real.

## Decision

1. **Wait for the fact, not the clock** (ADR 0042, point 3). `query-slots.test.ts` no longer sleeps:
   `untilWaiting` waits for the connection to have the `waiting` rows the test assumes, and the
   test's deadline cuts it if they never arrive. Where it was measured with the clock that something did not wait
   ("with the queue full… without waiting"), the policy's wait becomes one minute: if the
   response waited, the test would end by its deadline first, without measuring milliseconds. In the test
   of the expired row it is looked, with the database's clock, that the turn lives at most
   `WAITING_TTL_MS`, and it is moved forward with SQL instead of sleeping 5 s. In the "never exceed the
   cap" one (now 12 requests, not 24) each keeps its place until the cap is seen full (or there is nobody
   left to fill it), and it is checked that the maximum was exactly 3: with 20 ms of clock, a
   loaded machine did not let two coincide. In the "order of arrival" one, the second uses a
   database of its own with a single connection that the test occupies: while it cannot look at the queue, when
   the place is released only the third looks at it and has to let it pass. With 150 ms of sleeping, that the third
   did not slip in depended on the luck of the clock; now a mutant that lets it slip in goes red every
   time (with the previous test and mine without this database, it gave green or red depending on the clock).
2. **Less work per test, without changing what it checks:**
   - Encodings: a single query asks what each encoding can write (a database
     function that catches the `convert_to` error), instead of 41 × 23 questions.
   - Deleting connections: the three rounds become three tests (`it.each`), each with its
     space. They check the same as before and the audit per round.
   - Preview: the values measure 20 times what the preview shows (10,000 characters),
     not 300,000.
   - Upload cleanup: the batch is 5, not 200 (the product takes it from an option,
     `batchSize`, see 4). What is tested is that the queue reaches the following ones without being left behind
     those that always fail, and that does not depend on the batch being 200.
   - Store (`postgres.test.ts`): the two tests that give permissions to an owner with little reach
     share a single separate database, and the roles are deleted in a single statement.
3. **A deadline of its own only for what is slow on purpose and measured.** The simultaneous migrations
   one (`schema.test.ts`) creates, migrates and deletes its database: 4 to 11 s with the machine loaded. It already carried its
   30 s (ADR 0042, point 2); it is not raised or lowered. The comment is corrected with what was measured.
4. **An option in the product (proposal):** `sweepStaleUploads(deps, only, { batchSize })`.
   By default it is still `UPLOAD_SWEEP_BATCH` (200). Only the test uses it.

## How it was checked that each test still looks after its own

See the PR: for each, what was broken on purpose and the red it gave.

## Remaining risk

- The batch-of-5 one no longer tests the value 200 of `UPLOAD_SWEEP_BATCH`: if someone changes it, no
  test notices (before the test used the constant, and would not have noticed either). The review
  closed it with a separate test (see "Changes from the review").
- The 30 s of `schema.test.ts` and of the store's hook are margins, not guarantees (ADR 0042): an
  even more loaded machine goes past them again. What is left is creating and deleting databases, whose cost
  belongs to the test server (each `DROP DATABASE` forces a checkpoint), and it is not fixed in
  the test files.

## For the tasks that follow

- A test that assumes that "another is already in the queue" or "the time has passed" waits for the fact (a
  row, a counter, an event), with the test's deadline as the only limit.
- A test that measures how long something took with the real clock does not go in: the cause is checked (the
  reason of the error, the row) and, if needed, the policy's wait is lengthened so that waiting
  is what makes it fail.
- Before setting a deadline of its own, measure it alone and with the machine loaded; the PR says both figures.
- To load the machine: 14 CPU processes and the whole `pnpm test`, at once, and stop them by their
  number on finishing.
- From the review: on changing a clock for a fact, the product change the clock looked after has to be run
  against the new test and against the previous one. Lengthening the policy's wait sees
  whoever waits their turn, but not whoever sleeps a while and then answers. And the fact has to
  be the one the clock let happen: in "whoever fell while waiting", that the turn was already renewed, not
  only that it exists.
- From the review: two tests that share a separate database also share what the store
  creates in it. If each uses its own credential, the second may pass because of a "permission denied" that
  is not the one it wants to look at.

## Changes from the review

A review of its own (2026-11-21), in another session and from scratch. For each changed test
what it looks after was broken on purpose, with the new test and with `main`'s: a product change that
`main`'s sees and the new one does not is a loosened check. Four came out, all four serious, and
they were fixed with their test. The rest holds.

**1. `query-slots`, "whoever fell while waiting": it waited for the wrong fact**

- The test waited for the turn to exist and killed the instance right there, before it
  renewed it. The previous 150 ms let several renewals pass. With the renewal changed to
  last as long as a place lasts (one minute, `holdMs`), the new test passed 3 of 3 and `main`'s
  failed 3 of 3.
- Besides, whoever arrived afterwards no longer got into the queue: they asked for the place without waiting, with the
  abandoned turn already expired. With the cleanup of what is expired done only on arriving (and not by whoever already
  waits), the new one passed and `main`'s failed.
- Now the instance dies with its turn renewed at least once (the fact is that its
  expiry changed), it is looked with the database's clock that the turn lives at most `WAITING_TTL_MS` on
  entering and after renewing, and whoever arrives afterwards gets behind the abandoned turn and
  receives the place when that turn expires (the clock of that row is moved forward, without sleeping). The policy's wait
  is one minute: the only thing that cuts the test is its deadline.
- With the fix all four go red: renewing for one minute, cleaning only on arriving, the turn that
  on entering lives the whole wait and not cleaning what is expired.

**2. `files-sweep`: nobody looked at the production batch**

- The test started always fixing `batchSize: 5`, and no other runs the cleanup with so many
  uploads as to reach the cap. With the path without the option changed to have no cap
  (`options?.batchSize ?? 1_000_000`), the four tests that use the cleanup passed; `main`'s
  failed (`{ removed: 5, failed: 200 }`). That path is the production one: the hourly queue
  (`tick.ts`) and each new upload (`files.ts`, on announcing it) call without the option. Neither
  of the two lets `batchSize` through from a request.
- New test: with 201 expired uploads and without the option, the round takes 200. So as not to bring back
  the hundreds of round trips, the database answers the round's query and, when each
  upload is claimed, says it is no longer there to take (the path of "another pass has it"): the
  claims are counted, without a round trip per upload. It takes 16 ms alone. The first version made
  each claim fail and noted the failure in the database (200 round trips): with load it got to 3.0 s of its
  5 s, and was changed for this one. The test also fixes the value 200 (ADR 0043).

**3. `postgres.test.ts`: "without permission to create roles" passed for another reason**

- The two tests of the separate database each used their own owner. The tables the store orders itself
  with belong to whoever created them: the second owner received "permission denied" (42501) on those of the
  first, before getting to create the role, and the store gives the same warning for any 42501
  (`cannot_create_roles`). The test passed without looking at the role's creation, and only in that order:
  alone, it did look at it. With the product changed to give another warning when creating the role fails,
  `main`'s failed, the new one passed in the file's order and failed alone.
- Now the two tests use the same owner in the same database, and each gives or removes the
  permission to create roles: they do not depend on the order (tested in both orders and each alone). The
  test also checks the reason: the store's tables belong to that credential and the connection's
  role does not exist. A single separate database is kept.

**4. `query-slots`, "with the queue full… without waiting": the clock left and nothing was left in its place**

- `main`'s test asked for the rejection to take less than a second. The fix removed that
  measure and lengthened the policy's wait to one minute, so that waiting for the turn would make it
  fail by deadline. That sees whoever gets into the queue, but not whoever sleeps a while and then
  rejects: with a 1.5 s pause before the rejection (`query-slots.ts`, before
  `throw busy("queue_full")`), the new test passed and `main`'s failed.
- Now "without waiting" is a fact: whoever waits in the queue listens to their signal while sleeping (that
  is why canceling wakes them at once), so the test passes a signal to whoever is going to be
  rejected and checks that they never listened to it. It goes red with a 1.5 s pause and also with one of
  1 ms, which the previous measure let pass.
- **It is only closed in part, and it is said.** The test assumes that every wait of the queue goes
  through `pause` and that `pause` listens to the signal. If that stops being true (someone sleeps before the
  rejection with a plain `setTimeout`), the test passes even if the response sleeps, up to the test's
  deadline: with that 1.5 s pause `main`'s fails and this one passes. What happens then is
  a slow response no test sees; no data is lost or corrupted. Seeing it
  completely asks for measuring time, or for the queue to receive its wait from outside (a product change, which
  is not of this review). Nor is there a test that canceling wakes at once whoever
  sleeps: with a pause that does not listen to the signal the eleven tests pass, because after sleeping
  the signal is looked at and it exits all the same with `cancelled`, up to 250 ms later.

**What was checked and holds**

- They go red with the new test: the broken order of arrival (4 of 4), the full queue that waits, the
  exceeded cap, losing the row, canceling without `cancelled`, the final removal without a row lock (3 of
  3), the batch that ignores `batchSize`, the order `nulls last` and the preview without a cut. The two of the PR that are left were not
  repeated: migrating without serializing (`schema.test.ts` only changed a
  comment) and the store not closed in the final hook.
- The text map of the 41 encodings is the same with one query as with the previous 900,
  against the same server.
- No deadline went up. The 15 s one of "whoever fell while waiting" was removed.
- With the machine loaded on purpose and inside the turn of the control (14 CPU processes,
  the whole `pnpm test` repeated and the three runs at once; system load between 36 and 164 with
  12 cores), on the state with the first three fixes of the review (commit `8aeee1e`):
  the seven, 20 of 20 (60 green runs). The maximum of each against its deadline: simultaneous migrations 9.9 s of 30; each round
  of "two passes at once" 3.5 s of 5; "never exceed the cap" 2.1 s of 5; the batch-of-5 one,
  2.3 s of 30; the preview 1.4 s of 5; the others of `query-slots`, less than 0.6 s; the
  encodings one, 0.06 s.

- What changed after those 20 rounds (the production batch test, cheaper, and the
  "without waiting" one) was repeated separately: `query-slots.test.ts` and `files-sweep.test.ts`, 20 more
  times with load and inside the turn. The result is in the review PR.

**What was not demonstrated**

- `files.test.ts` and `query-slots.test.ts` from before the fix passed 5 of 5 with load of 31 to
  50: their red did not reproduce in the review either. They are fixed by what is seen in the code.
- The `postgres.test.ts` hook that went past 30 s in the control is still unidentified.
  Measured from inside, four runs on each side with load from 50 to 106: before the fix,
  `beforeAll` from 2.4 to 5.5 s and `afterAll` from 2.8 to 9.2 s; after, `beforeAll` from 2.3 to 4.2 s and
  `afterAll` from 1.2 to 5.7 s. None got near 30 s, and with four samples the improvement of
  `afterAll` does not separate from the noise.

The minor ones of the review go in the report and the orchestrator turns them into issues.

## Changes from the review

Minor ones of the previous review ([ADR 0104](0104-the-slot-queue-receives-its-wait-from-outside.md)).

- **The wait loops of `query-slots.test.ts` end with their test.** `untilWaiting`,
  `untilBlocked` and the loops of "order of arrival" and "never exceed the cap" exit with the signal
  of Vitest's context or with one of their own that the test activates in its `finally`. The queues the
  test leaves waiting receive that signal, and the places left taken are released. With the
  cap exceeded on purpose in the path of taking the place (`maxConcurrent + 1`), "never exceed"
  fails by its check (4 of 3, 3 of 3 runs). Tests that wait for a fact that with the
  breakage never arrives (for example, a second that waits in the queue) still end by their deadline,
  as point 3 of this ADR says; what changes is that they leave nothing running afterwards.
- **The test policy's wait goes from 2 s to one minute.** With each `query_slot` statement
  120 ms slower (a trigger with `pg_sleep`), all the tests of the file
  pass; before "lost their row" failed with `queue_timeout`. Those that look after the queue's wait
  (`queue_timeout` and the lock ones) set their own.
- **"Never exceed the cap" is no longer the tightest.** Its handovers leave on the notice that a place was
  released, not on the 250 ms poll, and it asks for eight requests instead of twelve. **Decision:** with twelve and the
  notices, with 60 ms more per statement it took 4.5 s of 5 s, and with 120 ms it went past the deadline; with eight
  it passes with 120 ms more (up to 2.7 s). Eight are enough to see the fourth place one cap too many would give:
  the mutant fails 3 of 3 ("4 of 3"). With load of 26 its maximum was 0.58 s (before 2.2 s).
- **`connection-delete.test.ts`, "two passes at once".** Setting up the connection (creating it and loading into it
  two tables and three uploads) was more than half the work of each round, and it is not what is
  looked after: it moves to `beforeEach`. **It is a decision, and it is said as such:** that setup moves from being
  inside the test's deadline (5 s) to the hook's (30 s, ADR 0042). No deadline went up, but what is
  set up no longer has the short deadline. The race, which does the same as before, is left alone against the
  5 s: with 14 CPU processes and two other runs at once (load of 21), its maximum was 1.1 s
  (30 runs); body and hook together, 3.1 s.
- **`postgres.test.ts` (`@mixto/platform`): the roles are deleted one at a time**, each on its own
  and in a single round trip (a temporary function that catches the error of each). One that cannot
  be deleted does not leave the others, and at the end it says which failed and why.
- **Canceling wakes at once whoever sleeps: there is now a test** (`pause` with a fake clock),
  and the queue receives its wait from outside (`SlotOptions.sleep`, ADR 0104): "without waiting" looks that
  whoever is rejected never calls `sleep`, and it goes red with a 1 ms pause. **Still not seen** is a
  plain `setTimeout` before the rejection: it asks for a lint rule or measuring time (it remains open).
- **From its own review** ([ADR 0104](0104-the-slot-queue-receives-its-wait-from-outside.md),
  "Changes from the review"). These tests had been left looser than `main`'s at four
  points, and they were fixed: "never exceed the cap" saw one cap too many 7 times out of 10 (not "3 of 3"), and now
  waits for the fact that those missing looked at the queue with the cap full, with five requests and not
  eight; "without waiting" also asks that whoever is rejected not listen to their signal (a pause made with
  plain `pause` does not go through `sleep`); in "lost their row", the request receiving a place no longer
  counts as having returned to the queue; and how often the queue polls, which only the deadline of
  "never exceed" looked after, now has its test without a clock.
