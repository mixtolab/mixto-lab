# 0114. Load test, queue and limit per person

Date: 2026-11-22. Status: accepted, reviewed. Task 24 of F1 (N3). It carries a review
of its own: it touches `apps/web/src/server/query-run.ts` (the engine) and `packages/platform/src/materialization/`
(the store with an isolated role), two paths of `docs/templates/sensitive-routes.md`. What is marked as a
proposal was not asked for.

The task asked: with the people at once of the large size (500, `docs/size-targets.md`),
queries go into a queue with a limit per person and per connection; a heavy query does not slow down the
others; what does not fit waits or is rejected with a clear message and never brings down the app; and the test runs
on its own on each version. The issue added, from the review, a read cap of its own for the
store (`MATERIALIZATION_POOL_MAX`) and a maximum per space.

## What was checked before building (the three clues, run)

1. **The share-out transaction did not set `read committed`: true.** With the database in `repeatable
   read` by default, 24 requests at once to a connection with cap 2 took 5 places. ADR 0034
   admitted it as an assumption. Now the transaction asks for it (`SLOT_ISOLATION`), and the test puts the database in
   `repeatable read` and requires exactly 2.
2. **Two instances with different caps apply different caps: true.** With cap 2 and cap 5,
   5 were left running (the loosest wins if it arrives first). It is fixed in part (below, "Different caps
   between instances").
3. **The place expires by clock even though the job keeps going at the source: half true.** With `holdMs` 100,
   a second request takes a place at 300 ms. But a live process does not get there: the engine cuts the
   query at its deadline and releases the place only after closing the session. What does break the cap is
   a process frozen beyond the deadline, or a source that ignores canceling and closing. It is not "fixed"
   with a patch: it is what is assumed (below, "What is assumed").

## The promise

Each sentence has a test that goes red if it is broken (below, "How it was tested").

- **P1.** Never more than M queries running of a connection, adding all instances.
- **P2.** Never more than N foreground queries running of a person, adding all their
  connections and instances.
- **P3.** A person does not occupy more than Q places of a connection's queue: they do not leave the others
  without a queue.
- **P4.** A heavy query does not slow down the others, also in the same connection: (a) in a
  connection's queue, the next to receive a place is the one who holds fewer places of their person in that connection,
  and if tied, the one that arrived first; (b) in a connection with cap 3 or more, a person occupies at most the
  cap minus 1: there is always a place left for another. Other connections are never affected, and the queue of
  long queries is taken by turns between people, not by arrival.
- **P5.** What does not fit waits until its deadline or is rejected with `rate_limited` and `details.reason`
  (`connection_busy`, `person_busy`, `person_jobs_limit`) and a clear message (es and en). A database
  lock that was not released in time is retried within the deadline and never reaches the person as another
  error.
- **P6.** The app does not go down: under the 500 people, each instance's Postgres connections do not exceed
  its pool and no process dies or leaves an exception unattended.
- **P7.** A dead process (`kill -9`) does not leave places forever.
- **P8.** Background jobs (refreshes of what is expired and prewarming) never occupy more than
  half the places of a connection, rounded down (with cap 1, see below). Neither of
  the two sides stays without running forever.
- **P9.** Store: no space takes more than X of an instance's read connections; what does not
  fit waits and expires as `unavailable`.

P2 and P3 count only **foreground** work. Background work falls under P8 and under the cap of the
queue of task 31 (`QUERY_QUEUE_MAX` refreshes per connection): refreshes and prewarming do not
count for `QUERY_JOBS_PER_PERSON`, so whoever looks at many expired datasets is not left unable to
ask for their own long query. "Background" is a single predicate, `isBackgroundRun`, the same one that already
decided that a large read runs without confirming (`unattended`).

## Decision

### Where the limit per person is counted

In the database, under a lock, never with a count read before writing.

- `query_slot` gains `user_id` (mandatory), `background`, and the caps with which the place was taken
  (`max_concurrent`, `max_per_person`). `query_person_lock` is born, one row per person, with `user_id`
  as key and cascade delete.
- **The person's lock is not the `user` row**: that one is written by the profile, sign-in via OIDC
  and sessions, and tying the share-out to those transactions is the problem another change found with the
  connection row. It is a table of its own, created the first time the person asks for a place
  (`insert … on conflict do nothing` and it is read again: if two create it at once, the second waits for the
  first's commit and does nothing).
- Each step of the share-out is **a transaction in `read committed`**: local `lock_timeout` → `for no key
  update` of the person's row → `for no key update` of the connection's row → cleans up what has expired
  of the connection → counts → writes. **The order person → connection is the same on all paths**
  (the share-out, the cap of long queries): it is what avoids the deadlock between two people and two
  connections. Whoever counts something of the person and writes according to the count goes through `inPersonLock`.
- The count of what the person has running crosses connections and filters `expires_at >= now()`: an
  expired place of a process that died in another connection does not count, even though the step only cleans that
  of its own.
- Without advisory locks (`pg_advisory_*`): what ADR 0034 and ADR 0067 say still holds.

### Who receives the place that is freed

The step chooses the next one with a function of the rows, so all steps choose the same one. Among
those who **can** take it (the connection has a place; their person is not at their cap nor already occupies the cap minus
1 of the connection; if it is background, the connection has not already given it its half), the one who holds fewer places
of their person in this connection; if tied, the one that arrived first. Whoever cannot take it does not slow down
those waiting behind: the previous fast entry ("there is a place and the queue is empty") stops holding, because
a waiting turn whose person is at their cap would slow down everyone.

**What the reservation costs** (cap 3 or more → a person occupies at most the cap minus 1): with cap 4,
whoever works alone has 3 at once and not 4. With cap 1 or 2 there is no reservation and a person can occupy the
whole connection: a connection configured that way accepts it. Whoever needs a person to use all
the places raises the connection's cap.

### The long query queue

Long queries ask for their place without waiting (`wait: false`) and return to the queue if there is none. So that
they do not stay without running forever against those waiting in the direct queue:

- **Their turn is that of when they were asked for** (`arrivedAt`), not that of each time they look again: a
  long query that has been asking longer than any of those waiting goes ahead of them.
- **The order in which they are taken** (`claim`) is by turns between people: first the oldest job of
  each person, then the second of each; within a turn, first whoever has gone longest without
  one being taken (by their last claim, `claimed_at`: see "Changes from the review"). The turn is counted among what is about to be taken, so
  without the second, a short job of whoever has many would be first again as soon as it finishes. What a
  person asked for still goes before refreshes (ADR 0111).
- **A cap of foreground long queries per person** (`QUERY_JOBS_PER_PERSON`), counted in the
  same transaction as the `insert`, under the person's lock: at the edge it is not exceeded. Past the
  cap, `person_jobs_limit` when asking for it.
- **Taking the place and noting it in the query are a single transaction** (point 1): `acquireSlot`
  receives `onTaken(tx, slotId)`, which runs inside the transaction that takes the place. If the process dies
  between the two things, no place is left without an owner.
- A query whose `slot_id` points to a row that no longer exists (for example, after the migration) does not
  go on without a place: it asks for one again and, if there is none, waits.

### Background: the rule and the case of cap 1

Background occupies at most `max(1, ⌊cap/2⌋)` places of the connection. **With cap 1 the half is zero
and background would never run**: it is left the only place, but behind whoever arrived earlier. Cost:
whoever arrives at a connection with cap 1 while a refresh is running waits for it to finish (at most the deadline
of that refresh). Neither background nor foreground stays without running forever: both get in by
order of arrival, and background never occupies more than its share. That a refresh does not get ahead of
anyone is looked after by the share-out of the queue by turns (above).

### Different caps between instances (clue 2)

Each row keeps **the cap of the instance that took it, not the one it applied**. Whoever asks for a place
applies the smallest among theirs and those of the live rows of the connection (and, per person, of their rows). If
it kept the minimum already applied, a low value would be inherited while there was a live row and raising the
configuration would never take effect. The instance that sees a different cap notes it
(`query.slots.policy_mismatch`, at most once a minute per connection and process).

**What is assumed:** all instances have the same concurrency configuration. **What happens if not:**
the strictest cap of the places in use rules; but if the strictest instance has no place
taken at that moment, the loosest does not learn that it exists, and the source can see up to the loosest
cap. Nothing is lost or corrupted; "never more than N" stops holding. The installation guide says it.

### What is assumed about places (clue 3)

The place expires on its own (`expires_at`) so that a dead process does not leave it taken forever. It is assumed
that the process that holds it either releases it or dies (in which case its connection to the source too), and that the
source obeys canceling and closing the session. **If it does not happen** (a process frozen beyond the deadline
of the query; a source that ignores canceling and closing), the source can see more reads than the cap
while it lasts. Nothing is lost or corrupted in the app. What is tested: the engine cuts the query
at its deadline, and a `kill -9` leaves the places until they expire, at which point another gets in.

### The store: its own cap and cap per space

`MATERIALIZATION_POOL_MAX` (if missing, `DATABASE_POOL_MAX`: nothing changes) and
`MATERIALIZATION_POOL_MAX_PER_SPACE` (if missing, half rounded up, minimum 1; greater than the total is not
an error, the total rules). In `reader-pool.ts`, a space that has reached its cap **waits even if there are free
places**, and the cap holds on all four paths: reusing an idle connection, opening a new one,
evicting that of another space and the handover when one is released (`takeNextWaiter` skips whoever is at their cap;
with nobody eligible the connection stays idle). Among the eligible, first that of the space with fewer
connections taken, then that of the role with fewer. Each role is always asked for with the same space; without a
space, the role is its own space. Without a cap per space (the store built without the option) nothing
changes: whoever builds the app's store sets the configuration's.

### Configuration

`QUERY_MAX_PER_PERSON` (6), `QUERY_QUEUE_PER_PERSON` (8), `QUERY_JOBS_PER_PERSON` (20),
`MATERIALIZATION_POOL_MAX`, `MATERIALIZATION_POOL_MAX_PER_SPACE`. They are read and validated in a single place
(`packages/core/src/concurrency-limits.ts`); a strange value (0, negative, not a number) stops startup
with the variable in view. A per-person cap greater than the total is not an error: the smaller rules.
They are declared in `packages/core/src/config.ts`, with the others, and `concurrencyLimitsOf` (in
`concurrency-limits.ts`) derives the two values that depend on another variable: the store's cap,
without a value, is `DATABASE_POOL_MAX`, and that of a space, half rounded up. They are not secret, and the
key inventory names them with the others (`docs/security/key-inventory.md`).

### Migration 0034

It empties `query_slot` (they are loans with expiry), sets to null the `slot_id` of the open long
queries, adds the columns and the table (also `query_job.claimed_at`, from the review), and the
new indexes. **Upgrading requires first stopping
all the old instances**, as in another change; there is no coexistence. The migration takes `query_slot`
entirely on starting (`lock table … access exclusive`) and releases it on committing: an old instance that
inserted a place between emptying it and adding the mandatory column would make the whole migration fail;
now that insert waits, and once committed fails because of the new column. **What happens with an old
instance still alive after upgrading:** its code cannot be changed from here, and it knows nothing about the
person, so it cannot take places: a direct query of its comes out as `internal` (500), not as
a clear error, and a long query it takes is left interrupted. Nothing is lost or corrupted; what
avoids the problem is stopping them all first, as the guide says, and the guide brings how to check that
none remains. The open long queries are recovered afterwards by the claim (ADR 0075). The test starts from a database written as
main writes it, with current places and queries pointing to them, and applies it twice.

## The load test

- **How many people:** `SIZE_TARGETS.large.concurrentUsers` (500), read from `size-targets.ts` (a
  guard test fails if the file writes it by hand).
- **With what:** three real Node processes (instances, `e2e/carga/instance.ts`, with `tsx` which is already
  at the root), each with its pool of 6 connections, the real engine (`runQuery`, `submitQueryJob`,
  `runQueryJobs`) and the real database. A fake source holds at a gate the queries whose
  text ends in `limit 7`, `8` or `9` until the test opens it, **after seeing the fact it
  waits for**. The watchers are triggers on `query_slot` that note the peak per connection, per
  person and per person in each connection, counting only current places.
- **The shape:** 500 people, 40 on a heavy connection (4 run, 16 wait, 20 are rejected), 438
  spread over 24 common connections, one person with 12 heavy queries on 4 connections (their cap:
  6 at once) and another who asks in one of them, and 20 people with long queries (one asks for 100, the other
  19 one each, afterwards). Apart: 500 people on a single connection, and a `kill -9` to an instance
  with its places taken.
- **What is asserted, without comparing times:** peaks ≤ M per connection, ≤ N per person and ≤ M−1 of a person
  in a connection, and that each cap was reached (the watcher was not blind); every request ended well or
  with `rate_limited` and its reason, and nothing else; the 438 people of the common connections finished with
  the heavy one held; the 19 long queries got in among the first 20 claims even though they asked
  behind the 20 of the person with 100; the database connections did not exceed the pools; no
  instance had an unattended exception and all exited with code 0; after the `kill -9`, the places
  remain until they expire and then another instance gets in.
- **How long it takes:** about 4 s the first, 3 s the single-connection one and 1 s the `kill -9` one, on a Mac
  with 12 cores with the machine without other load. The test's deadlines are guards against a hang
  (5 minutes), not measurements.
- **The locks waited too long (point 2):** with 500 people on a single connection, the share-out
  waited for a lock longer than its 250 ms stretch **0 times** in the runs made: each step holds the
  lock for milliseconds. The count (`slotCounters.contended`) stays in the test and in its output.
- **It runs on its own on each version:** it is a `pnpm test` file in `apps/web`: the `test` job
  of `ci.yml` and the local control run it without adding steps, and without depending on how long the machine takes. A repo
  test (`query-load.guard.test.ts`) fails if the file is missing, skipped or isolated, if it does not count with
  the large size of `size-targets.ts`, if its instances stop being processes or if `ci.yml` stops
  running all the tests. If Postgres is missing, the test fails.
- The instances exit on their own if the test dies (the input channel closes) and the test kills them by
  process group in `afterAll`, also when it fails.

## Another change: review of the transactions on the connection row (point 3)

Those that change it or take it in `apps/web` are short: `connections.ts` (editing the connection and its
secrets, marking it for deletion, and the final delete with `for update`, which first removes what is in the store _outside_
the transaction) and `cache-settings.ts` (changing its cache policy). In `packages/platform` none
touches the connection row: the store takes its own table of locks (`locks`, ADR 0069). No
long transaction was found. A slow edit still holds back the share-out for a stretch (250 ms) and the latter
retries: it is not an error.

## What changes in main's tests

Main's tests that call `acquireSlot` now pass the person (`userId`, mandatory): see the PR
by file and reason. None was loosened.

## For the tasks that follow

- **The query's deadline and the source's cap** are still what is assumed above. A source
  that ignores canceling and closing needs its own safeguard in the connector (task 21 measures against the yardstick).
- **Cap per space of long queries** (ADR 0034 said "per person and per space"): it was not
  done. The cap per person and per connection already bounds what a space can ask for; a cap per space is
  a separate issue if needed.
- **`.env.example`** needs the five new variables (the orchestrator puts them in: sessions cannot
  write that file).

## Changes from the review

Reviewed by Fable 5.2, high effort, on the tip `d87fc70` of another change. Two serious ones fixed, each
with a test that fails without its fix, and one of design that was not fixed and goes back to the orchestrator.

### Serious, of the phase: a long query without a place slowed down those of the other connections

`claim` ordered each turn by "who has gone longest without one being taken", measured with `started_at`. That
time is set on the first claim and does not change. A query that was taken, found no place in its
connection and returned to the queue kept the first position of its turn forever. Each task
call takes a single whole query (`WHOLE_RUNS_PER_TICK`), and between one call and the next more
time passes than the wait of the one that found no place (3 s against a minute): each call took the same one, and
the long queries of the other people, in free connections, were not taken until that
query got a place or expired (`QUERY_JOB_TIMEOUT_SECONDS` since it was asked for, 900 s from the
factory), and endlessly if others kept arriving at the full connection. It broke promise 4 ("the other connections keep running"). In main it did not happen:
it ordered by `run_after`, and the one that returned to the queue went to the back.

Fix: `query_job.claimed_at`, the last time a call took the query, whether it found a place
or not. The turn is ordered by the person's last claim: whoever had their attempt goes to the end. Only
those of the same family are looked at (whole queries, or sources that launch jobs): a job launched at
the source is taken on each call while it runs, and that does not take away the turn of their
person's whole queries. The column and its index (`query_job_user_claimed_idx`, instead of
`query_job_user_started_idx`) go in migration 0034, corrected in place because it was not in main.

### Serious, of maintenance: one claim left the one running at the same time without work

To choose by turns, `claim` read up to `max(4·limit, limit+20)` candidates, locked them
all and kept `limit`. Another call at the same time (another instance, or the one that starts when a
query is asked for in server mode) skipped them all and took nothing, even though there was work: that query
waited for the following call. In main the lock went only on what was taken. Fix: the
lock is put in batches, in turn order, of as many rows as are missing.

### Serious, of the phase, not fixed: the long query queue with a full connection (it is of design)

**Note of 27-Dec-2026:** it is now fixed, in
[ADR 0118](0118-a-long-query-takes-its-turn-in-its-connection-queue.md). What follows describes how it
was then.

Two sentences of the promise do not hold in the long query queue when a connection is full:
"a heavy query does not slow down the others" (promise 4) and "it never stays without running forever"
(promise 8). The three faces come from main (ADR 0034 and ADR 0111); this PR reduced them, it did not close them.
They do not lose data or open an access. They were not patched: fixing them changes earlier decisions.

1. **Whoever waits in the direct queue does not see the long query** (`query-slots.ts:443` and `:498`). The
   long query asks for its place without waiting and leaves nothing written in the connection's queue. Its arrival
   time (`arrivedAt`) only holds at the instant it looks. Whoever waits in the direct queue looks
   every 25 to 250 ms; the long query, every 3 s at least and in practice on each task
   call. When a place is released, whoever is waiting takes it, even if the long query arrived
   earlier: it only gets in if it looks right in that gap. Refreshes and prewarming of the queue go by the
   same path. The test that looked after it (`query-slots-person.test.ts:470`) passes because it puts whoever
   waits to sleep by hand. Reproduction, run: six people who arrive later get in one after another,
   and the long query, ten minutes older, looks twelve times (always with the place already taken) and does not
   get in. What it proves is that the order depends on who looks first, not that it never gets in: if the direct
   queue is empty when it looks, it gets in.
2. **A refresh is not taken while there is a long query without a place** (`query-jobs.ts:1063`). The
   queries a person asked for always go before refreshes (ADR 0111), and each call takes
   a single whole query. With a foreground long query without a place, which can be taken on
   each call, the refreshes of all connections wait until that query gets a place or
   expires (`QUERY_JOB_TIMEOUT_SECONDS` since it was asked for, 900 s from the factory, `query-jobs.ts:1348`); endlessly
   only if others keep arriving. Reproduction, run: in eight calls in a row the refresh of
   another, free, connection was not taken a single time (the reproduction brings forward the queue wait, not the
   query's deadline, so it does not get to that expiry).
3. **An attempt without a place spends the call.** With K long queries without a place, that of another connection
   waits up to K calls (one per minute). With the fix above it is no longer forever: whoever had
   their attempt goes to the end. It comes from reading the code; the test of the first serious one shows it with K = 1.

The two reproductions assert what happens today (that is why they pass) and are not merged; they go in full in the review
PR.

Proposal, for the orchestrator to decide:

- **For 2 and 3:** that an attempt without a place does not count as the call's whole query. The call
  goes on with the next candidate, in the order of the turns, until one runs or its cap of jobs
  runs out (`JOBS_PER_TICK`), and refreshes have their own attempt when no foreground one
  could run. It changes "one whole query per call" of ADR 0034.
- **For 1**, one of two:
  - that the long query's turn be written in the queue (a row with its arrival time, which it
    renews while still pending): those waiting see it and yield the place. Cost: the place stays
    empty until the long query looks again, up to a minute if only the task call wakes
    it;
  - or that the long query wait for its place inside the call that took it, as one more of the direct
    queue and with its arrival time. Cost: that call is busy while it waits, and it contradicts
    "there is no waiting inside the call" of ADR 0034.

### Changes a test that was already in main

`packages/db/src/migration-0033.test.ts` compares the whole row of `query_job` after applying all
the migrations. 0034 adds `claimed_at` to it: the column is taken out of that comparison and it is checked
separately that it stays empty in a row that was already there. Nothing else was loosened.

### Migration 0034 changed in place

It was not in main. A database that already applied the previous version of 0034 (that of a working copy or
that of the walks) has to be created again: the hash does not match.

### What was checked

- Main's tests on the PR's code: 32 fail, those the PR declares (20 of
  `query-slots.test.ts`, 8 of `query-jobs.test.ts`, 2 of `query-cache.test.ts`, 2 of `schema.test.ts`),
  and each one is only missing the person or the number of migrations. No deadline or check changed.
  The whole list is in the review PR.
- The load test, 20 times in a row with the machine loaded (system load from 22 to 32 on 12
  cores, plus 8 load processes of my own), on the tip of the PR: 20 of 20. And again on the
  fixes (load from 2 to 51 at the start of each run, almost all between 13 and 25, plus the same 8
  processes): 20 of 20, between 13 and 21 s each.
- The 500 people are there at once: 591 requests in progress at once from 481 people in the first test
  (the 19 of long queries ask afterwards, on purpose) and 500 of 500 in the second. The test
  notes it but does not assert it (minor 3).
- The clock: every expiry is written and compared with the database's `now()`.
- An old instance against the migrated database: main's share-out fails with the constraint of
  `query_slot.user_id`. It is not an app error, so it comes out as `internal` (500). Nothing is left
  corrupted (minor 1).
- Defenses broken on purpose against the tests of each piece: 29 of the PR, 28 with red; one survived
  (minor 5). And the 3 of the fixes, all with red.
- Defenses broken on purpose against the load test, already with the fixes: six, all six with red
  (the person's row without a lock, without a per-person cap, the long queue without turns, the connection that
  lets one more through, without a cap of long queries per person, and a place that does not expire).
- The suites of the touched packages, with the fixes: `@mixto/web`, 111 files and 1,684 tests
  green, 1 skipped (it is not of this task), inside the turn; `@mixto/db`, 229 of 229 with the machine
  without load (with load `test-gate.test.ts` failed, minor 13); `@mixto/core`, 642 of 642; and the two of the store's pool, 26 of 26.
  `pnpm lint`, `typecheck` of `db` and `web`, `check:agnostic` and the migration drift, green.
- Strange values in the five caps: 0, negatives, letters, decimals, `Infinity` and what exceeds the
  maximum are rejected. `1e2` and `0x10` get in as 100 and 16, same as in the other variables.

### Minor ones, for a maintenance issue

It says of each whether it was run or comes from reading the code.

1. **Fixed (before going into main).** `docs/installation.md` and "Migration 0034" of this ADR
   said that an old instance "would fail with a clear error". An `internal` (500) comes out in
   direct queries (run) and the long ones it takes would be left interrupted (by reading). It is the
   old code and cannot be changed: both texts now say what really happens and that what
   avoids it is stopping them all first.
2. **Fixed (before going into main).** `0034_query_person_limits.sql` emptied `query_slot` and
   then added a mandatory column: an old instance that inserted between the two
   statements made the whole migration fail. Now the migration takes the table on starting
   (`lock table … access exclusive`), and a test provokes the insert in between (red without the lock).
3. `e2e/carga/instance.ts:96` notes `inFlightPeak` and `query-load.test.ts` does not assert it; its title says
   500 at once when they are 481 and 19. Run.
4. The load test has no background (promise 8) or store reads (promise 9). By
   reading.
5. `reader-pool.ts:186`: letting the cap per space be 0 does not give red. `postgres.ts` and
   `concurrency-limits.ts` cover it. Run.
6. `query-slots.ts:461`: the share-out also orders background by the foreground places of
   its person. A refresh of whoever has a query running in the connection goes behind whoever
   waits without any, even if it arrived earlier. Run.
7. `query-slots.ts:406`: with per-person caps differing between instances, a waiting turn can
   look free from one and blocked from the other, and that connection's queue stops until that
   turn expires. By reading.
8. `query-slots.ts:410`: the reservation of the cap minus 1 does not count the same person's background.
   With cap 3, two queries of theirs and a refresh of theirs occupy the whole connection. Run.
9. `query-slots.ts:138`: `slotExists` does not look at whether the place already expired. Run.
10. `query-jobs.ts:1348`: a long query without a place is given up as expired by comparing the app's clock
    with a database time. It comes from main. By reading.
11. The cost of ordering by turns is still not measured, and now the subquery joins the connection
    (`query-jobs.ts:1034`).
12. The five points of "What remains open" of the PR are minor: the cap of long queries per space
    that ADR 0034 asked for (the approved promise does not include it; today the per-person cap and the
    connection's bound it); the two measurements of ADR 0034; the cost of ordering by turns (11); moving the
    five variables to `config.ts` with their lines of `.env.example` when another change goes in; and the source
    that ignores canceling and closing, which is what the ADR assumes and says, and goes with task 21.
13. `packages/db/src/test-gate.test.ts` failed twice out of six with the machine loaded, in two
    different tests, and passed with the machine without load. It is not of this task: it belongs to other changes.
14. `e2e/carga/world.ts`: the watchers (`zz_peak_*`) are not cleaned between one test and the next.
    When the first load test fails on a cap, the other two fail after a few milliseconds
    with the same message, even though they have done nothing. Run.
15. Breakages that go red only when the test's deadline expires, and not by an assertion:
    `query-load.test.ts`, if a place never expired (5 minutes); in `query-slots-person.test.ts` and
    `query-jobs.test.ts`, the next by arrival, without a queue cap per person and the background of
    the queue as foreground (5 s); and in `reader-pool-space.test.ts`, the two of the cap per space
    (30 to 35 s). Run.
