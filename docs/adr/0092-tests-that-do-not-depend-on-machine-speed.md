# 0092. Tests that do not depend on how fast the machine is

Phase and task: F1

Date: 2026-11-21. Status: accepted, reviewed (see "Changes from the review", at the end). Fix (N2). It touches a sensitive
route, but only its tests: `packages/platform/src/materialization/postgres.test.ts` and
`postgres-session.settings.test.ts`, and that is why it carries its own review. It also changes a product
file, `apps/web/src/server/files.ts` (an option, see 4). Anything marked as a proposal was not requested. It follows [ADR 0042](0042-test-deadlines.md) (no deadline goes up) and
[ADR 0086](0086-connection-cap-for-the-whole-test-run.md) (a test also waits for
its reservation, and that wait falls outside its deadline).

## What was happening

Seven tests failed on deadline in PRs that did not touch them, when the machine was running several jobs
at once. They were measured before changing anything, each alone (`vitest run <archivo>`) and with the
machine loaded on purpose: 14 processes occupying the CPU and the whole `TURBO_FORCE=true pnpm test`
repeated, at the same time (system load between 40 and 57 with 12 cores). Five runs of each file, and
where that was not enough, the measurement of the hook or the test separately:

| Test                                                       | Alone    | Loaded (before the fix)                                      | Cause                                                                         |
| ---------------------------------------------------------- | -------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| `postgres-session.settings`, "tienen cada una un texto…"   | 0.9 s    | exceeded its 5 s in 3 of 5 runs                              | some 900 questions to the server, one after another                           |
| `connection-delete`, "dos pasadas a la vez…"               | 0.3 s    | exceeded its 5 s in 3 of 5 runs                              | three whole rounds in a single test                                           |
| `files-sweep`, "con más de 200 subidas vencidas…"          | 1.2 s    | from 5 to 25 s; exceeded its 30 s in 1 of 6 runs             | 200 failures per round, in four rounds: thousands of round trips              |
| `files`, "la vista previa recorta los valores muy largos…" | 0.4 s    | did not reproduce in 5 runs (it did in the control)          | 15 MB of text per test to test a cut of 500 characters                        |
| `query-slots`, "el que espera recibe el lugar…" and others | 0.6 s    | did not reproduce in 5 runs (it did in the control)          | they waited 100 or 150 ms of clock and assumed the other was already queued   |
| `schema`, "varias instancias pueden migrar a la vez…"      | 0.2 s    | 4 to 11 s in 12 runs (migrating 2 to 6 s, deleting 1 to 5 s) | work slow on purpose: it creates, migrates and deletes its own database       |
| `postgres.test.ts`, the final hook (`afterAll`)            | 1 to 2 s | 2 to 11 s in 8 runs                                          | deleting the database, two more databases and over a hundred roles one by one |

Those that did not reproduce are marked as such: no failure is invented for them. They are fixed based
on what was measured (volume of work, clocks and ordering assumptions) and checked with the 20 runs.

The `query-slots` one also had two hidden clocks: a time cap for "without waiting" and another of
`WAITING_TTL_MS + 2 s` for the expired turn, which really slept 5 s.

## Decision

1. **Wait for the event, not the clock** (ADR 0042, point 3). `query-slots.test.ts` no longer sleeps:
   `untilWaiting` waits until the connection has the `waiting` rows the test assumes, and the test's
   deadline cuts it off if they never arrive. Where the clock was used to check that something did not
   wait ("with the queue full… without waiting"), the policy's wait becomes one minute: if the response
   waited, the test would hit its deadline first, without measuring milliseconds. The expired-row test
   checks, against the database's clock, that the turn lives at most `WAITING_TTL_MS`, and moves it
   forward with SQL instead of sleeping 5 s. In the "never exceed the cap" one (now 12 requests, not 24)
   each keeps its slot until the cap is observed full (or nobody is left to fill it), and the test
   checks that the maximum was exactly 3: with a 20 ms sleep, a loaded machine would not even let two
   overlap. In the "order of arrival" one, the second uses its own database with a single connection
   that the test occupies: while it cannot look at the queue, when the slot is released only the third
   looks at it and has to let the second go first. With a 150 ms sleep, whether the third slipped in was
   down to luck; now a mutant that lets it slip in goes red every time (with the previous test, and with
   mine without this database, it was green or red depending on timing).
2. **Less work per test, without changing what it checks:**
   - Encodings: a single query asks what each encoding can write (a database function that catches the
     `convert_to` error), instead of 41 × 23 questions.
   - Deleting connections: the three rounds become three tests (`it.each`), each with its
     space. They check the same as before and the audit per round.
   - Preview: the values measure 20 times what the preview shows (10,000 characters),
     not 300,000.
   - Upload cleanup: the batch is 5, not 200 (the product takes it from an option, `batchSize`, see 4).
     What is tested is that the cleanup reaches later uploads instead of getting stuck behind those that
     always fail, and that does not depend on the batch being 200.
   - Store (`postgres.test.ts`): the two tests that grant permissions to a low-privilege owner share a
     single separate database, and the roles are deleted in a single statement.
3. **A custom deadline only for what is deliberately slow and has been measured.** The
   concurrent-migrations test (`schema.test.ts`) creates, migrates and deletes its database: 4 to 11 s
   with the machine loaded. It already had its 30 s (ADR 0042, point 2); it is neither raised nor
   lowered. The comment is corrected with what was measured.
4. **An option in the product (proposal):** `sweepStaleUploads(deps, only, { batchSize })`.
   By default it is still `UPLOAD_SWEEP_BATCH` (200). Only the test uses it.

## How it was checked that each test still guards what it did

See the PR: for each, what was broken on purpose and the failure it produced.

## Remaining risk

- The batch-of-5 test no longer exercises the value 200 of `UPLOAD_SWEEP_BATCH`: if someone changes it,
  no test notices (before, the test used the constant and would not have noticed either). The review
  closed it with a separate test (see "Changes from the review").
- The 30 s of `schema.test.ts` and of the store's hook are margins, not guarantees (ADR 0042): an even
  more loaded machine will exceed them again. What remains is creating and deleting databases, whose
  cost comes from the test server (each `DROP DATABASE` forces a checkpoint), and it is not fixed in the
  test files.

## For the tasks that follow

- A test that assumes "another is already in the queue" or "the time has passed" waits for that event (a
  row, a counter, an event), with the test's deadline as the only limit.
- Tests that measure how long something took on the real clock do not go in: check the cause instead
  (the error reason, the row) and, if needed, lengthen the policy's wait so that waiting is what makes
  the test fail.
- Before setting a custom deadline, measure the test alone and on a loaded machine; the PR states both
  figures.
- To load the machine: 14 CPU processes and the whole `pnpm test` at once, and stop them by PID when
  done.
- From the review: when replacing a clock with an event, run the product change the clock was guarding
  against both the new test and the previous one. Lengthening the policy's wait catches something that
  waits its turn, but not something that sleeps a while and then answers. And the event has to be the
  one the clock was allowing to happen: in "whoever fell while waiting", that the turn had already been
  renewed, not merely that it exists.
- From the review: two tests that share a separate database also share what the store creates in it. If
  each uses its own credential, the second may pass because of a "permission denied" other than the one
  it means to check.

## Changes from the review

A review of its own (2026-11-21), in another session and from scratch. For each changed test, what it
guards was broken on purpose and run against both the new test and `main`'s: a product change that
`main`'s catches and the new one does not is a loosened check. Four turned up, all serious, and they
were fixed with their tests. The rest holds.

**1. `query-slots`, "whoever fell while waiting": it waited for the wrong event**

- The test waited for the turn to exist and killed the instance right there, before it had renewed it.
  The previous 150 ms let several renewals happen. With the renewal changed to last as long as a slot
  does (one minute, `holdMs`), the new test passed 3 of 3 and `main`'s failed 3 of 3.
- Also, a later arrival no longer joined the queue: they asked for the slot without waiting, with the
  abandoned turn already expired. With expired-entry cleanup done only on arrival (and not by those
  already waiting), the new test passed and `main`'s failed.
- Now the instance dies with its turn renewed at least once (the event is its expiry changing), the
  database clock is used to check that the turn lives at most `WAITING_TTL_MS` both on entering and
  after renewing, and a later arrival queues behind the abandoned turn and receives the slot when that
  turn expires (that row's clock is moved forward, without sleeping). The policy's wait is one minute:
  the only thing that cuts the test is its deadline.
- With the fix all four mutants go red: renewing for one minute, cleaning only on arrival, a turn that
  lives for the whole wait from entry, and not cleaning expired entries.

**2. `files-sweep`: nobody looked at the production batch**

- The test now always set `batchSize: 5`, and no other test runs the cleanup with enough uploads to
  reach the cap. With the no-option path changed to have no cap (`options?.batchSize ?? 1_000_000`), the
  four tests that use the cleanup passed; `main`'s failed (`{ removed: 5, failed: 200 }`). That is the
  production path: the hourly queue (`tick.ts`) and each new upload (`files.ts`, when announcing it)
  call without the option. Neither lets a request pass `batchSize` through.
- New test: with 201 expired uploads and no option, a round takes 200. To avoid bringing back hundreds
  of round trips, the database answers the round's query and, when each upload is claimed, says it is no
  longer there to take (the "another pass has it" path): the claims are counted without a round trip per
  upload. It takes 16 ms alone. The first version made each claim fail and recorded the failure in the
  database (200 round trips): under load it reached 3.0 s of its 5 s, and was replaced with this one.
  The test also fixes the value 200 (ADR 0043).

**3. `postgres.test.ts`: "without permission to create roles" passed for the wrong reason**

- The two tests of the separate database each used their own owner. The store's bookkeeping tables
  belong to whoever created them: the second owner got "permission denied" (42501) on the first one's
  tables, before ever trying to create the role, and the store gives the same warning for any 42501
  (`cannot_create_roles`). The test passed without exercising role creation, and only in that order: run
  alone, it did exercise it. With the product changed to give a different warning when role creation
  fails, `main`'s test failed, while the new one passed in file order and failed alone.
- Now the two tests use the same owner in the same database, and each grants or revokes the permission
  to create roles: they do not depend on order (tested in both orders and each alone). The test also
  checks the reason: the store's tables belong to that credential and the connection's role does not
  exist. A single separate database is kept.

**4. `query-slots`, "with the queue full… without waiting": the clock left and nothing was left in its place**

- `main`'s test required the rejection to take less than a second. The fix removed that measurement and
  lengthened the policy's wait to one minute, so that waiting for a turn would make it fail on deadline.
  That catches joining the queue, but not sleeping a while and then rejecting: with a 1.5 s pause before
  the rejection (`query-slots.ts`, before `throw busy("queue_full")`), the new test passed and `main`'s
  failed.
- Now "without waiting" is an observable event: a waiter in the queue listens to its signal while
  sleeping (which is why canceling wakes it at once), so the test passes a signal to the request that is
  going to be rejected and checks that it never listened to it. It goes red with a 1.5 s pause and also
  with one of 1 ms, which the previous measure let pass.
- **It is only partly closed, and that is stated.** The test assumes that every wait of the queue goes
  through `pause` and that `pause` listens to the signal. If that stops being true (someone sleeps with
  a plain `setTimeout` before rejecting), the test passes even if the response sleeps, up to the test's
  deadline: with that 1.5 s pause `main`'s fails and this one passes. The result would be a slow
  response that no test sees; no data is lost or corrupted. Catching it completely would require
  measuring time, or having the queue receive its wait from outside (a product change, which is outside
  this review). Nor is there a test that canceling wakes a sleeper at once: with a pause that does not
  listen to the signal the eleven tests pass, because after sleeping the signal is checked and it exits
  with `cancelled` all the same, up to 250 ms later.

**What was checked and holds**

- These go red with the new test: the broken order of arrival (4 of 4), the full queue that waits, the
  exceeded cap, losing the row, canceling without `cancelled`, the final removal without a row lock (3
  of 3), the batch that ignores `batchSize`, the order `nulls last` and the preview without a cut. The
  PR's two remaining ones were not repeated: migrating without serializing (`schema.test.ts` only
  changed a comment) and the store not closed in the final hook.
- The text map of the 41 encodings is the same with one query as with the previous 900,
  against the same server.
- No deadline went up. The 15 s one in "whoever fell while waiting" was removed.
- With the machine loaded on purpose and inside the turn of the control (14 CPU processes, the whole
  `pnpm test` repeated and the three runs at once; system load between 36 and 164 with 12 cores), on the
  state with the first three fixes of the review (commit `8aeee1e`): the seven, 20 of 20 (60 green
  runs). The maximum of each against its deadline: simultaneous migrations 9.9 s of 30; each round of
  "two passes at once" 3.5 s of 5; "never exceed the cap" 2.1 s of 5; the batch-of-5 one, 2.3 s of 30;
  the preview 1.4 s of 5; the others of `query-slots`, less than 0.6 s; the encodings one, 0.06 s.

- What changed after those 20 rounds (the production batch test, cheaper, and the
  "without waiting" one) was repeated separately: `query-slots.test.ts` and `files-sweep.test.ts`, 20 more
  times with load and inside the turn. The result is in the review PR.

**What was not demonstrated**

- `files.test.ts` and `query-slots.test.ts` from before the fix passed 5 of 5 with load of 31 to 50:
  their failure did not reproduce in the review either. They are fixed based on what the code shows.
- The `postgres.test.ts` hook that exceeded 30 s in the control run is still unidentified. Measured from
  inside, four runs on each side with load from 50 to 106: before the fix, `beforeAll` from 2.4 to 5.5 s
  and `afterAll` from 2.8 to 9.2 s; after, `beforeAll` from 2.3 to 4.2 s and `afterAll` from 1.2 to 5.7
  s. None came near 30 s, and with four samples the `afterAll` improvement cannot be told apart from
  noise.

The review's minor findings go in the report and the orchestrator turns them into issues.

## Changes from the review

Minor findings from the previous review ([ADR
0104](0104-the-slot-queue-receives-its-wait-from-outside.md)).

- **The wait loops of `query-slots.test.ts` end with their test.** `untilWaiting`, `untilBlocked` and
  the loops of "order of arrival" and "never exceed the cap" exit on the Vitest context's signal or on
  their own, which the test triggers in its `finally`. Waiters the test leaves queued receive that
  signal, and slots still held are released. With the cap deliberately exceeded in the slot-taking path
  (`maxConcurrent + 1`), "never exceed" fails by its check (4 of 3, 3 of 3 runs). Tests waiting for an
  event that the mutation prevents (for example, a second request waiting in the queue) still end on
  their deadline, as point 3 of this ADR says; what changes is that they leave nothing running
  afterwards.
- **The test policy's wait goes from 2 s to one minute.** With each `query_slot` statement 120 ms slower
  (a trigger with `pg_sleep`), all the tests in the file pass; before, "lost their row" failed with
  `queue_timeout`. Tests that check the queue's wait (`queue_timeout` and the lock ones) set their own.
- **"Never exceed the cap" is no longer the tightest test.** Its handovers are driven by the
  slot-released notification, not the 250 ms poll, and it makes eight requests instead of twelve.
  **Decision:** with twelve and the notices, with 60 ms more per statement it took 4.5 s of 5 s, and
  with 120 ms it went past the deadline; with eight it passes with 120 ms more (up to 2.7 s). Eight are
  enough to reveal the fourth slot that a cap one too high would grant: the mutant fails 3 of 3 ("4 of
  3"). At load 26 its maximum was 0.58 s (2.2 s before).
- **`connection-delete.test.ts`, "two passes at once".** Setting up the connection (creating it and
  loading two tables and three uploads into it) was more than half the work of each round, and it is not
  what is being tested: it moves to `beforeEach`. **It is a decision, and it is stated as such:** that
  setup moves from the test's deadline (5 s) to the hook's (30 s, ADR 0042). No deadline went up, but
  the setup no longer has the short one. The race, which does the same as before, now has the 5 s to
  itself: with 14 CPU processes and two other runs at once (load of 21), its maximum was 1.1 s (30
  runs); body and hook together, 3.1 s.
- **`postgres.test.ts` (`@mixto/platform`): the roles are deleted one at a time**, each on its own and
  in a single round trip (a temporary function that catches each error). One that cannot be deleted does
  not block the others, and at the end it reports which failed and why.
- **Canceling wakes at once whoever sleeps: there is now a test** (`pause` with a fake clock), and the
  queue receives its wait from outside (`SlotOptions.sleep`, ADR 0104): "without waiting" checks that a
  rejected request never calls `sleep`, and it goes red with a 1 ms pause. **Still not caught** is a
  plain `setTimeout` before the rejection: that needs a lint rule or time measurement (it remains open).
- **From its own review** ([ADR 0104](0104-the-slot-queue-receives-its-wait-from-outside.md), "Changes
  from the review"). These tests had been left looser than `main`'s at four points, and they were fixed:
  "never exceed the cap" caught a cap one too high 7 times out of 10 (not "3 of 3"), and now waits for
  the remaining requests to have looked at the queue with the cap full, with five requests rather than
  eight; "without waiting" also requires that a rejected request not listen to its signal (a pause made
  with a plain `pause` does not go through `sleep`); in "lost their row", the request receiving a slot
  no longer counts as having returned to the queue; and the queue's polling interval, which only the
  "never exceed" deadline covered, now has its own clock-free test.
