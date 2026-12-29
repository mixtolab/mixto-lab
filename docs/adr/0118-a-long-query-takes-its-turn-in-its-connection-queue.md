# 0118. A long query takes its turn in its connection's queue

Date: 2026-11-23. Status: accepted, reviewed (both rounds; the second, under "Second round" at the end,
replaces the turn row with the signal). Fix (N3, from boundary F1-4). It has its own review: it touches
`apps/web/src/server/query-run.ts` (the engine, `docs/templates/sensitive-routes.md`), besides
`query-slots.ts` and `query-jobs.ts`. It changes "one whole query per call" of [ADR
0034](0034-cancellation-queue-and-concurrency.md). Anything marked as a proposal was not requested.

It comes from the serious design finding left open by task 24's review ([ADR
0114](0114-load-test-queue-and-limit-per-person.md), "Serious, phase-level, not fixed"): with a full
connection, the long query queue broke two promise sentences: "a heavy query does not slow down the
others" (4) and "it never stays without running forever" (8). All three facets came from main (ADR 0034
and ADR 0111).

## The three facets and what changes

1. **Direct-queue waiters did not see the long query.** It asked for its place without waiting and wrote
   nothing; waiters look every 25 to 250 ms, it every 3 s or on each task call, so a freed place always
   went to a waiter, even if the query had arrived earlier. Now its turn is recorded in the connection's
   queue (below).
2. **No refresh was taken while a foreground long query lacked a place.** Each call took one whole query
   and foreground always went first.
3. **An attempt without a place used up the call.** With K queries without a place, one on another
   connection waited up to K calls.

The review's two reproductions are now tests: they asserted what happened, and now go red without the
fix and green with it (`query-slots-turns.test.ts`, "la reproducción de la revisión, al revés", and
`query-jobs.test.ts`, "un refresco de una conexión libre se toma aunque haya una consulta larga sin
lugar en otra").

## The turn row

> **Second round:** there is no longer a per-query turn row, nor `renewTurns`, `wakeTurns`,
> `JOB_TURN_TTL_MS` or `electedTurns`. The signal replaces them (`query_job_signal`, migration 0037),
> which holds at most one query per family in the whole installation: see "Second round", "The signal".
> This section remains as the decision of the first round.

- **Where:** a `waiting` row in `query_slot`, the direct queue's table. No new table or column, no
  migration. It carries the person, `background`, the caps it was taken with and `created_at`, the time
  the query was requested.
- **Identity:** its `id` is the query's id (`query_slot.id = query_job.id`), the primary key: it cannot
  repeat. A second attempt by the same query hits the same row, and direct-queue rows never collide
  (different ids). When the query gets a place, that row becomes `running`.
- **When it is written:** when the query is requested, in the transaction creating the `query_job`, on
  all three paths (`submitQueryJob` with a cap per person, without a cap, and the refresh). Anyone
  joining the direct queue an instant later sees it, even if no task call has run (on serverless, up to
  a minute).
- **Renewal:** each task call, on start, renews at once the turns of **all** pending queries
  (`renewTurns`), however many it manages to attempt (at most `JOBS_PER_TICK` per call, while pending
  ones can be more: a person reaches 20, and 19 people 380). A query's attempt also renews its own. The
  call triggered by a query request in server mode does not renew (`renew: false`).
- **Self-expiry:** by its `expires_at` against the database's `now()`, like the rest of `query_slot`.
  `JOB_TURN_TTL_MS` = 2 minutes. It only signals that someone is working the queue: if calls stop, turns
  expire and the direct queue proceeds without them. It affects no cap, only order.
- **When it counts:** a turn counts only while its query is pending: queued, or running with a live
  claim. Slot allocation ignores it for a query with cancellation requested or running with an expired
  claim (its process died), and deletes it for a closed query. `finish`, cancellation and
  `failAbandoned` also delete it, in their transaction.
- **If the process dies with the row written:** the query stays `queued` and another call takes and
  renews it. If it was `running`, its claim expires at 60 s (`HEARTBEAT_LEASE_MS`), after which it holds
  nothing; `failAbandoned` closes it and removes the row. If nobody works the queue, the row expires at
  2 minutes. No place stays reserved forever.
- **The invariant:** a turn row cannot outlive its pending query. `query_job.expires_at` is only set on
  closing and is born null, so `removeExpired` only deletes closed queries, whose turn is already gone.
  Deleting the person reaches `query_slot` through `query_person_lock` (cascade); deleting the
  connection reaches both tables. A test covers both cascades.

## What waiters see, and in what order places are yielded

> **Second round:** waiters no longer see a seat per pending long query: they see at most one, the
> signal's active one, and only if it is on their connection and holding (`signalSeats`). Slot
> allocation (`planSeats`, P4 (a) and the caps) is unchanged. What is said about "how many places a turn
> holds" applies to that single seat.

The allocation step already read all the connection's `waiting` rows. Turn rows go into the same
function (`planSeats`) as additional seats, under task 24's rules: among seats able to take a place (the
connection has one; its person is under their cap and under the connection cap minus 1; background work
under half), those whose person holds fewer places on the connection go first, ties by arrival. A seat
that cannot take one blocks nobody. Turn rows count toward neither `QUERY_QUEUE_MAX` nor
`QUERY_QUEUE_PER_PERSON`: a long query does not consume the direct queue.

**How many places a turn holds (the governing rule):** N long-query seats ahead hold at most N places,
and a waiter takes the N+1th. A place goes to whoever has fewer than `free` (cap minus running) placed
seats ahead. Since the review, a seat only counts if it can still take its place once those ahead take
theirs (`seated`: see "Changes from the review"). Before, only the first got one: with two free places
and one turn ahead, an absent long query left the whole connection empty until its next attempt.

**An ordering decision the plan did not settle (proposal):** on ties, the same person's earlier seats
count as places they already hold. With task 24's rule alone ("fewer running places for their person"),
a person with four pending long queries would take the first four seats and others would wait behind;
now they interleave (A1, B1, A2, A3). It is `claim`'s "turns between people" idea applied to place
allocation. It only changes direct-queue order when a person waits with several queries at once.

## The wake-up

> **Second round:** the figure below is from the first round and the review showed it did not hold. Now:
> one query per family holds, and the next opportunity attempts it first. On serverless, at most one
> task call (60 s with the platform's scheduler, 20 s with that of `deploy/`); without calls, the signal
> expires 2 minutes after its last renewal and nothing holds after that. In server mode, the time for a
> runner to start; with all 8 busy, until the first finishes (the wake-up stays pending, not lost).
> `run_after` is no longer advanced when a place frees: the active one is attempted first even before
> its `run_after`. If the call that took it is cut before asking for its place, the place stays held
> until its claim expires (60 s). If writing the signal for a foreground request fails, a granted
> refresh can hold one more call (the exception in "The request and the signal"). See "Second round",
> "The two answers" and "What is assumed".

A direct-queue waiter takes a place as soon as it is yielded, but a turn row does not look: the place
stays empty until its query looks again. To avoid depending on the 3 s or the minute:

- **When a place frees** (`Slot.release`, `finish`, `failAbandoned`, after commit), `run_after` is
  advanced for that connection's queries with a recorded turn. It goes through the database, so it also
  wakes other instances.
- **In server mode**, `kickQueryJobs` is also called (the existing mechanism starting a runner when a
  query is requested, bounded by `MAX_LOCAL_RUNS`). The runner makes a single claim.
- **How long a place can stay empty, in numbers** (the review showed the serverless figure does not
  hold: see "Changes from the review", serious design finding not fixed)**:** in server mode, the time
  for the runner to start (`release`'s statement and one claim: milliseconds, tens on a loaded machine);
  with all 8 local runners (`MAX_LOCAL_RUNS`) busy, until one finishes. On serverless nobody runs after
  responding: until the next task call, **60 s** with the platform's period and **20 s** with
  `deploy/`'s. Those 60 s are twice `QUERY_QUEUE_WAIT_SECONDS` (30 s): a direct-queue waiter can exhaust
  their wait while a place is held for a long query nobody attempted. By the rule above it is at most N
  places, only while the long query is older and eligible. Since `run_after` was already advanced, that
  call takes it without waiting the 3 s.

## Which one is attempted first

There are two orders today: allocation's (fewer places per person, then arrival) and the claim's (turns
between people and last claim). If the claim does not take the query allocation chose, the attempt gets
no place and the place stays held for a query nobody attempted (with K > 9 queries without a place, or
the wake-up's single claim). The rule: **queries with a place waiting for them are attempted first, in
allocation order.**

`electedTurns` asks allocation itself (the same `planSeats` that assigns places, so the two cannot
disagree): for each connection with recorded turns, the long queries among the first `free` seats.
`claim` takes them first, preserving their relative order (turns between people, last claim): the
single-claim runner runs the chosen one, and with K > 9 it is not stuck behind placeless ones. **Limits
of the hint:** read without locks (each query's step makes the real decision); at most 25 connections
per call, those with the oldest turns; unaware of instances that changed something at this instant. If
the real choice is another, the attempt returns `waiting` and the call moves to the next candidate.

## The task call: "one whole query per call" changes (ADR 0034)

Before: each call took one whole query (`WHOLE_RUNS_PER_TICK`), and if it found no place, that was the
call's run. Now:

- A call **runs** at most `maxWhole` whole queries (one by default), but an **attempt without a place**
  on its connection does not count as a run: the call moves to the next candidate in turn order until
  one runs, none remain, or attempts reach `JOBS_PER_TICK`. Attempts also count jobs sources. No attempt
  waits for a place inside the call: it only requests it and leaves its row ("there is no waiting inside
  the call" holds).
- As many as remain to run are taken at once (`maxWhole` concurrency unchanged), and ones finding no
  place are replaced by the next.
- **Refreshes get their own attempt:** while none runs, one attempt is reserved for them (if
  `JOBS_PER_TICK` allows). If a foreground query ran, refreshes wait for the next call (ADR 0111). A
  chosen one, foreground or refresh, goes before everything.
- Jobs sources are taken separately and at once, as today; with a single attempt in total (the wake-up
  runner), whole queries go first.
- With more than 9 placeless queries, each call attempts the least recently attempted (last claim): all
  are attempted within `ceil(K / 9)` calls.

## Lock order (the governing condition)

Three writes to `query_slot` did not previously go through allocation: the row written on request,
renewal and close. The rule: every path takes **person → connection → query → place**, and whoever does
not need one skips it without reordering the rest.

| Path                                              | What it takes, in order                                                                                                                |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Share-out step (`acquireSlot`)                    | person (`for no key update`) → connection (`for no key update`) → [with `turn`: the query, before deleting anything] → place rows      |
| Ask for a long query                              | person (the lock of the per-person cap) → new query and new turn row                                                                   |
| Ask for a refresh                                 | person (`lockPerson`) → connection (`for no key update`) → new query and new turn row                                                  |
| Renew what is there                               | only `update` of the expiry with `for update … skip locked`: it checks no keys, takes neither person nor connection, never waits a row |
| Write what was missing                            | person → connection → the query with `for share … skip locked` (it looks again that it is still pending) → the new row                 |
| Close a query (`finish`, cancel, `failAbandoned`) | the query → its place row                                                                                                              |

- **The foreign key does not conflict.** A turn row `insert` checks keys to the person
  (`query_person_lock`) and connection, taking `for key share`. Person and connection locks are
  `for no key update`, which does not conflict with `key share`. A test shows this with the real lock
  modes, and another shows someone else's `for update` (the conflicting mode) does stall the insert: the
  test is sensitive.
- **The refresh takes person before connection** (previously only the connection). For a new person
  whose row another step creates concurrently, the reverse order deadlocked (the refresh holding the
  connection waits for the person row; the other step holding the person waits for the connection). A
  database test with two transactions provokes it; with the reverse order it goes red.
- **Query → place:** `finish` takes the query and then deletes the place row (the same row as the turn).
  The step, when taking the place with `turn`, first records `slot_id` on the query (`onTaken`) and only
  then touches the place row. Reversed, a concurrent close and step would wait on each other. A test
  runs them concurrently 30 times without 40P01. The place row is written with
  `insert … on conflict do update`: if a close deleted it since it was read, it is rewritten, the place
  really is taken, and whoever runs the query releases it on finishing (`finish`, as always).
- **The step with a turn locks its query before deleting place rows** (review): expiry cleanup deletes
  place rows, turns included, and without that lock the step deleted them before requesting its query.
  See "Changes from the review".
- **No lock timeout surfaces as another error.** Renewal and backfill count their lock waits and defer
  to the next call; the allocation step retries within the deadline.
- **`lock_timeout` decides nothing:** no rule above depends on one timeout expiring before another.

## What is assumed, and what happens if it fails

- **Whoever works the queue looks at least once a minute** (the scheduler's minimum period). If the task
  call takes longer than the 2-minute TTL, the turn expires between looks and direct-queue waiters can
  get ahead meanwhile. On return, `renewTurns` rewrites it with its original arrival time, restoring the
  order. Only order is affected, never a cap.
- **`electedTurns` is only a hint.** If wrong, the query is still attempted in its turn; at worst a
  place stays empty until the next call (figure above).
- **A turn holds a place even if another instance governs the connection with a different cap.** The
  strictest cap among places in use rules (ADR 0114).
- None of this loses or corrupts data: the turn row only orders; each step rechecks caps under its
  locks.

## What changes in main's tests

- `query-jobs.test.ts`: the `ownerlessSlots` helper (places no query has recorded) now also treats a
  query's turn row, which carries its id, as belonging to the query. No check was loosened: there were
  no recorded turns before.
- `query-load.test.ts`, the bound on the last light query's position (P4): **it changes, a decision the
  plan did not settle**. On main, the last of the 19 light ones started exactly 20th in 40 of 40 runs,
  because start order was claim order, ignoring places. With this fix a freed place goes first to
  whoever holds fewer on the connection (the direct queue's rule), so the person with 20 queries always
  holds 1 of the 4 places and the 19 share the other 3: the last lands at 19 + ⌈19 / 3⌉ = 26. Measured
  over 40 runs: 24 (10 times), 25 (23), 26 (7). The old bound (20 + 6 workers = 26) sat at the tail of
  that distribution and gave 27 once in 20 runs. The new one derives from the rule
  (`19 + ⌈19 / (maxConcurrent − 1)⌉ + workers` = 32), not from measurements. Arrival order would give
  39, and the test goes red (tested: without turns in both allocation and claim, 39 > 32). The bound is
  looser than before for a reason: before it measured claim order, now place order. If pure turn order
  is preferred (the person with 20 only once per round), `planSeats` must change, not the bound: a
  proposal, not requested.
- Main's tests on my code (`query-jobs.test.ts`, `query-load.test.ts` and `query-slots-person.test.ts`,
  main's version of each and of `e2e/carga/instance.ts`): 93 of 95 pass; **2** fail, both under "closing
  the query and releasing its place go together" ("si soltar el lugar falla…" and "si acortar el lugar
  falla…"). Both use `ownerlessSlots`, with a single cause: main's helper treats every `query_slot` row
  with no query in `slot_id` as ownerless, and since this fix a query's turn row (its `id` is the
  query's) belongs to it. It is a helper change, not a loosened check: each test still requires that
  nothing be left ownerless.

## For the tasks that follow

- **The place held on serverless** (up to 60 s) can exceed `QUERY_QUEUE_WAIT_SECONDS`. If an
  installation feels it, the fix is a shorter-period scheduler or a platform wake-up; the ADR states
  this and does not close it.
- **`electedTurns` looks at at most 25 connections per call.** With many full connections at once it
  would need raising or rotating.
- **ADR 0034's measurements** (how many long queries fit in the scheduler before starving the heartbeat,
  and the cost of checking places with a queue much fuller than 16) are still not done.
- **The cost of turn ordering** (`claim`'s per-candidate "last claim" subquery) is still unmeasured with
  tens of thousands of rows.

## Changes from the review

Reviewed by Fable 5.2, high effort, on 23-Nov-2026, on the tip `8f00b1e`. Review PR: another change.
**Verdict: does not pass without serious findings.** Five serious: three fixed here, each with a test
that goes red without its fix, and two returned to the orchestrator (one design, one with its proposal).
Another pending item has no comments: the two rounds' conditions are those in the review's assignment.

### Serious, phase-level, design, not fixed: turns hold places the call will not use

**Note of 27-Dec-2026:** answered in the «Second round», below. What follows describes the state at the
time.

`planSeats` holds a place for every long-query seat able to take one, up to all free ones
(`query-slots.ts`, `seated`). But the task call runs one whole query installation-wide and stops
(`query-jobs.ts:1380`, `if (ran > 0) break`); and a refresh only runs if no foreground one did. On
serverless nothing runs between calls. Result: a connection's direct queue stays closed with the
connection empty, and callers get `connection_busy` after exhausting their wait
(`QUERY_QUEUE_WAIT_SECONDS`, 30 s). This does not happen in main (run: with main's code, the direct
queue gets in on every call in cases one and three of the table): there is no turn row.

The reproductions count task calls, not time, and run on this review's fixed code (the script goes in
the review PR; it is not merged):

| Case                                                                                                                                                                                                        | What happens                                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Empty connection with cap 4, eight people with one long query each (serverless)                                                                                                                             | Nobody gets in through the direct queue until call 5, with 0 running. That is 5 minutes with the one-minute scheduler                                         |
| The same in server mode                                                                                                                                                                                     | The eight run without any task call: it does not happen                                                                                                       |
| Connection X with cap 1 with a pending refresh; to another connection a long foreground query arrives per call                                                                                              | In 10 calls the refresh does not run and nobody gets into X through the direct queue. No bound while they keep arriving                                       |
| 25 connections with an old turn that cannot take a place (its person is at their cap) and a new query with a place per call; connection 26, with cap 1 and empty, with a long query older than the new ones | In 12 calls that of 26 does not run and nobody gets into 26 through the direct queue. No bound: `electedTurns` looks at 25 connections and 26 is never chosen |

- **What it breaks.** ADR 0114's P4 ("other connections are never affected"): one connection's long
  queries close another's direct queue. P5: things that fit are rejected. P8 ("neither side goes without
  running forever"): under sustained arrivals that connection's direct queue never runs. No data loss,
  no access opened.
- **"The wake-up" figure does not reproduce.** It said "until the next task call, 60 s" and "at most N
  places". It is N places for as many calls as there are queries ahead in the installation-wide queue,
  unbounded in the last two cases. `docs/installation.md` is corrected.
- **A refresh not running while a foreground query runs each call already happened in main** (ADR 0111).
  What is new is that the refresh, without running, holds the place.
- **Why it was not fixed here.** It stems from three jointly approved conditions: all pending rows are
  renewed, N rows hold N places, and the call continues only "until one runs". Any fix changes one,
  which is the orchestrator's decision.
- **The governing constraint:** turns cannot hold more places than the next call is going to run.
- **Options (proposal):**
  - **A. The call runs everything with a waiting place** (up to `JOBS_PER_TICK`), foreground or refresh.
    It changes "until one runs" (ADR 0034, `WHOLE_RUNS_PER_TICK`) and "refreshes wait if a foreground
    one ran" (ADR 0111). It makes this ADR's figure true: an empty place lasts at most one call. Cost:
    several whole queries within a serverless call, the measurement ADR 0034 left pending. Recommended
    if that measurement allows.
  - **B. Only queries the next call will run hold places** (`maxWhole` of them): the call, on finishing,
    marks the next ones. It changes "N rows hold N places" and requires a mark on the row (new column, a
    migration) or only marked ones keeping a live row (changing "all are renewed"). Empty places: at
    most `maxWhole` installation-wide. A marked one without a place must not block other connections.
  - **C. Leave it and state the true figure.** Not recommended: two cases are unbounded.
  - In any case: `electedTurns` without the fixed 25-connection cap (or rotating), and a finishing local
    runner waking again (minor 1).
- The `planSeats` fix below does not close this finding: it bounds it in one case (background work on a
  connection with cap 2 or more).

### Serious, phase-level, fixed: a seat unable to take its place held it

`planSeats` checked each seat's caps against what was running, not against the seats ahead. Four
refreshes from four people held all four places of an empty cap-4 connection, where background work runs
at most two at once: nobody got in through the direct queue (breaks P8: background kept more than half).
Likewise a person's seats over their cap or over the cap minus 1.

- Fix: `planSeats` returns `seated`, the seats with a place waiting for them. It walks the order and
  each placed seat counts toward the caps of those behind (background half, per-person cap, cap minus
  1). One that could not take a place holds nothing and does not block those behind. The step and
  `electedTurns` use it.
- **A change this fix brings, stated plainly:** a person's seats also count against their own direct
  query. With the PR's code, a person with fewer pending long queries than free places got in via the
  direct queue; now, if their pending ones fill what they may occupy (cap minus 1, or their per-person
  cap), they wait for theirs even with the connection empty, and on timeout the reason is `person_busy`
  (before, `connection_busy` with four or more). The remaining place is for someone else. On serverless
  this falls under the design finding above: whoever picks an option has to consider it. It has its
  test.
- Tests (`query-slots-turns.test.ts`, "un asiento que no puede tomar su lugar no retiene ninguno"): five
  on the function alone and two with the database. Without the fix the two database ones go red on
  behavior ("no slot was given"); the five function ones because `seated` does not exist.

### Serious, maintenance-level, fixed: the step touched place rows before its query

The table above says person → connection → query → place on every path. The step with a turn did not
comply: it deleted the connection's expired place rows (its own turn too) and then requested its query
in `onTaken`. With the turn expired and another call closing that query (`failAbandoned`: query →
place), the two waited on each other. `40P01` did not surface only because `lock_timeout` (250 ms) cut
the step before `deadlock_timeout` (1 s): exactly what "`lock_timeout` decides nothing" denies.
Provoked: the close waited 250 ms on the step.

- Fix: the step with a turn locks its query (`for no key update`) as soon as it holds the connection,
  before deleting anything. After that it never waits on a query while holding a place row. Behavior for
  an already closed query is unchanged.
- Test: "con su turno vencido, el paso toma la consulta antes de borrar ninguna fila de lugar: quien la
  cierra no lo espera". Without the fix, red.

### Serious, maintenance-level, fixed: two tests did not detect the rule they claim to guard

"Someone at their cap does not block others" was deliberately broken (a capped seat still counting
ahead) and two tests stayed green: `query-slots-person.test.ts`, "quien espera y su persona está en su
tope no frena a los que esperan detrás", and `query-slots-turns.test.ts`, "la fila de una persona en su
tope no retiene ningún lugar". Both left spare places (four and two free), and since this PR a place
goes to anyone among the first free ones, not only the first. The PR claimed the breakage went red "via
that test and another": only one `electedTurns` test saw it. Now both use a single-place connection and
go red when the rule is broken.

### Serious, maintenance-level, not fixed: the P4 bound of 32 depends on timing

**Note of 27-Dec-2026:** closed later: see «The P4 watcher», below.

`query-load.test.ts`, the position of the last light query ≤ 19 + ⌈19/3⌉ + 6 = 32.

- **The rule does not guarantee it.** The calculation assumes a query from the person with 20 lasts as
  long as a light one. In the test they are all the same query, so differences come from timing. In a
  simulation with a separate copy of the rule (not `planSeats`), the position is 26 with equal
  durations, 38 if the 20-person's queries last a third and 39 if a tenth. Measured here with the PR's
  code: 25, 26 and 25.
- **It distinguishes the right rule from some wrong ones, not all.** By arrival: red 2 of 2 (39). Not
  counting seats ahead: red 2 of 2 (37, 39). Random: red 1 of 2 (34, 26). By person ignoring the
  connection: green 2 of 2 (24, 25), since there the 20-person has everything on one connection.
- **Proposal, a time-independent check:** a database watcher, like the cap ones. Each time a place
  becomes `running`, under the watcher's lock, it records whether the recipient already held k places on
  that connection while at least as many placeable seats of people holding fewer than k were waiting as
  there were free places. The test asserts this never happens. It holds for any duration. Do it together
  with the design finding, which will change the rule it measures.
- **Pure turns in `planSeats`?** In the same simulation the last light query is 20th at any duration
  (the check would stop depending on timing), and the 19 light ones finish earlier (5 vs 7 units with
  equal durations; 15 vs 21 if the 20-person's last a third). The 20-person finishes slightly later (12
  vs 11). But the team-approved P4 (a) says "the one holding fewer places for their person on that
  connection": pure turns is a different promise. Opinion: better for others and for the test, but a
  team decision, not a fix's.

### What the PR left open, classified

- **A place held on serverless can exceed `QUERY_QUEUE_WAIT_SECONDS`.** That is the design finding
  above, not "up to 60 s". By the letter it does not break "waits or `rate_limited` with its reason"; in
  substance it does: things that fit are rejected.
- **`electedTurns` looks at 25 connections.** With 25 full connections and a 26th with a place, the
  26th's runs in call 3 (10 attempts per call) or call 26 (the single-attempt runner): bounded. With
  chosen ones arriving nonstop it never runs (table above): part of the design finding.
- **The cost of `claim` and ADR 0034's figures.** Still unmeasured, not measured here either.
  Maintenance-level. If option A is chosen, ADR 0034's measurement becomes a precondition.

### Main's tests on the PR's code

With main's `query-jobs.test.ts`, `query-load.test.ts`, `query-slots-person.test.ts` and
`e2e/carga/instance.ts`: 93 of 95, as the PR says. The two it names fail at the `ownerlessSlots` line,
because of the turn row. What they checked is still checked: with `failAbandoned` broken not to delete
its query's turn, four tests go red, those two among them. Of the 4 non-asserting tests in
`query-slots-person.test.ts`, three go red when their rule is broken; the fourth did not (finding above,
fixed).

### The done condition, checked

- **Both reproductions go red without the fix.** If waiters do not see turns, "la reproducción de la
  revisión, al revés", "al pedirla, la consulta deja su turno escrito" and "nunca para siempre" go red.
  If the call does not attempt chosen ones first, "un refresco de una conexión libre se toma aunque haya
  una consulta larga sin lugar en otra" goes red, plus two more; adding the placeless attempt using up
  the call, five go red. None puts the waiter to sleep by hand or compares timeouts: they wake waiters
  with a test signal and wait for facts (from reading).
- **"No long query or refresh goes without running forever with a full connection"** is met for the full
  connection. What is not met is the design finding: another connection's direct queue, or the same
  one's while empty.
- **The load test 20 of 20:** below, under "What was run".

### Minor ones, for a maintenance issue

1. `query-jobs.ts:1406`, `kickQueryJobs`: with all 8 local runners busy the wake-up is dropped, and a
   finishing runner wakes before decrementing itself (`finish` runs inside it). The place stays held
   until the next task call, not "until one finishes". From reading.
2. `query-jobs.ts:1524`: `work`'s `onTaken` never returns `false`. A query closed by another call
   between claim and place request still takes the place, as in main; main's test "un trabajo que la
   fuente lanzó para una consulta ya cerrada se detiene en la fuente" depends on it. The sentence "if
   the query is no longer pending, the place is not taken" is not what production does. Run.
3. `query-slots.ts:195` and `query-run-deps.ts:79`: every finished direct query now does a `query_job`
   `update` (`wakeTurns`) and, in server mode, a full `runQueryJobs` call, even with no pending long
   query. Cost unmeasured. From reading.
4. `query-slots.ts:170`, `wakeTurns`: it updates several `query_job` rows in one unordered statement;
   two concurrent ones on a connection could deadlock, and the error is swallowed. From reading.
5. `query-jobs.ts:533`: `enqueue` without `maxJobsPerPerson` takes `lockPerson` without `lock_timeout`.
   Production always passes the cap; only tests reach this. From reading.
6. `query-jobs.test.ts:1785`, `ownerlessSlots`: it treats any row whose id matches a query, even a
   closed one, as owned. Pending ones would have sufficed. Run (the breakage shows via other
   assertions).
7. `query-slots-turns.test.ts`, "con el cierre a medias, tomar el lugar espera a la consulta": if the
   probe misses the step waiting within its 250 ms, it spins until the test timeout. The review's new
   test relaunches the attempt. From reading.
8. `query-slots.ts:629`, `electedTurns`: three reads per connection, up to 75 per call, also on every
   server-mode wake-up. Cost unmeasured. From reading.
9. `query-jobs.test.ts`, "un intento sin lugar no gasta la llamada: la consulta de otra conexión corre
   en la misma": it passes even if the placeless attempt does use up the call, because the other
   connection's query is chosen and goes first. Another test guards that rule ("con más consultas sin
   lugar que intentos por llamada, el refresco tiene su intento propio"). Run.

### What was run

All on my database (Postgres 5594), on this branch's final code unless stated.

- **The whole load test, 20 times in a row with the machine loaded:** 20 of 20, 9 to 11 s each, within a
  single turn claim, with 8 load processes of my own on top of what was running (system load from 12 to
  35 on 12 cores). The 8 processes were stopped by PID and none remained.
- **The whole `@mixto/web` suite, inside the turn:** 114 files, 1805 tests green.
- **Main's tests on the PR's code** (`8f00b1e`): 93 of 95, the two of another change that the PR declares.
- **The design-finding reproductions** (table above), on the final code; the cap-4 and cap-1 connection
  ones also on main's code, where the direct queue always gets in.
- **Defenses deliberately broken:**
  - the 4 in `query-slots-person.test.ts`: counting an expired place, counting background toward the
    person cap and counting it in the queue go red; "someone at their cap counts ahead" did not
    (finding, fixed);
  - the allocation rule against the load test, two runs each: by arrival, red 2 of 2; not counting seats
    ahead, red 2 of 2; random, red 1 of 2; by person ignoring the connection, green 2 of 2;
  - the two halves of the task-call fix: without the chosen-ones hint, 3 red; with the placeless attempt
    using up the call, 1 red; both, 5 red;
  - waiters not seeing turns: 3 red, reproduction 1 among them;
  - `failAbandoned` without deleting the turn of the query it closes: red 4;
  - my three fixes, each reverted: red.
- **`pnpm lint`** (one info-level note in `apps/web/e2e/medir-vara.ts`, from main), **`pnpm typecheck`**
  and **`pnpm check:agnostic`:** green.
- **I did not run** `pnpm build` or the walkthroughs: the local control does. I did not measure
  `claim`'s cost or ADR 0034's figures.
- **Codex** did not review this head or the other change's (state `failed`, usage limit) and left no
  threads.
- **A process slip:** I launched the first load batch with the load processes running while it waited
  for the turn, and edited code with deliberate breakages while it ran. I stopped it by PID and do not
  count it: the 20 above are from a clean batch on an untouched tree.

## Second round

Status: accepted, reviewed (see "Changes from the review of the second round", at the end). Built by
Opus 5.5, extra high effort, on 23-Nov-2026, on another change. It answers the review's design finding
("turns hold places the call will not use") with option B, in form D3; the orchestrator approved both.
Anything marked as a proposal was not requested.

### The rule

**Long queries never hold more places than will run before the next opportunity.** The next opportunity
is the next task call or, in server mode, a process runner. Both run one whole query, so at most one
query per family (`whole`, `async`) holds a place installation-wide: the signal's active one.

### The signal

- **Where:** `query_job_signal`, migration 0037, one row per family: `members` (the list), `granted`
  (the granted refreshes), `last_granted`, `version`, `written_at` and `renewed_at`. It replaces the
  first round's per-query turn rows.
- **The list:** walking the claim order (`claim`'s: turns between people, foreground before refreshes),
  one query per connection is kept, the first whose person is under their cap, up to the first one with
  a place on its connection. Those ahead had no place at write time. Since this round's review, a
  placeless background query only represents its connection's background, and the list may also carry
  that connection's foreground one ("Changes from the review of the second round"). At most
  `SIGNAL_CANDIDATES` = 1000 pending ones are examined per write.
- **The active one:** the first in the list still pending whose connection is not full (since this
  round's review: that has a place on its connection, which for background work also requires the
  background half to be free). Pending means queued, or claimed by a call still requesting its place
  (`running`, without a place or launched job, with a live claim): it keeps holding until it has one.
  One no longer pending (running with its place, closed, cancel requested) truncates the list; a full
  one lets the next through (head of line: if an earlier one's connection frees, it becomes active). The
  last one only counts if `last_granted` (its writer held its connection). Without validity there is no
  active one.
- **Who holds:** only the active one, on its connection, and only if it holds (D3, below). Direct-queue
  waiters see it as one more `planSeats` seat (`signalSeats`), with its arrival and caps.
- **Who writes it**, always with `writeSignal` and the row lock:
  - whoever runs (`refreshSignal`): the task call on start, and the call or runner as soon as it has
    decided its attempts, with those that found no place (`attempted`). Only they renew validity;
  - whoever requests a long query, after committing it, in its own transaction without the person lock
    (`requestSignal`; "The request and the signal", below). It changes the list (an arriving foreground
    query goes before a refresh, ADR 0111), not the clock.
- **Closing or canceling does not write the signal.** A decision the plan did not settle (the proposal
  said it did): a non-pending entry truncates the list when read, so it stops holding right then with no
  extra lock on close, and the next write removes it.
- **The share-out step** reads the signal without a lock, in one statement with what it needs about each
  listed query and connection, and records the versions read in `mixto.signal_seen` (transaction-local).

### D3: when the active one holds

- **Foreground holds and is honored.** If the previous active one is foreground, still pending and
  placeable, the new list only considers those ahead of it and itself: later arrivals go behind. If one
  ahead frees, it becomes active. If the honored one no longer can (running, closed, connection full),
  the list is recomputed.
- **A refresh holds only if granted:** its connection was seen full while it was in the list. A writer
  grants it on seeing it placeless, on a runner's placeless attempt, or if the previous list had granted
  it and it is still there. A placeable foreground query arriving ahead removes it from the list, losing
  the grant (if that request's write fails, only at the next write: "The request and the signal",
  below). A refresh behind another query of its connection is granted by the call that started that one:
  the call writes the signal with the connection full.
- **Why.** With the pre-D3 approved form (the active one always held), E3 failed, measured: the call
  wrote the signal and the refresh became active with X free; the next foreground query only displaced
  it on arrival. Arriving right before each call, X stayed closed almost all the time for a refresh no
  call ran. Same for an already-served person, put at the head, against new people.
- **Discarded:** D1 (any kind of active one runs first and requests do not write) changed the team's
  ADR 0111. D2 (refreshes never hold) breaks "no refresh goes without running forever with a full
  connection": with the direct queue always occupied, the refresh never gets the place (the test "un
  refresco con su conexión llena y la cola directa siempre con gente…" goes red under D2).

### How each mode satisfies the rule

- **Serverless:** at most one whole query and one jobs-source query hold. The next call attempts the
  active one first (`claim` takes it ahead of claim order, even before its `run_after`). "One whole
  query per call" (ADR 0034) and ADR 0111 are unchanged.
- **The active one goes first once per election.** The runner records, with the active one it wrote, its
  `claimed_at` as seen (microseconds, from the database). `claim` prefers it only if unchanged. Claiming
  always changes it: each claim writes `greatest(now(), claimed_at + 1 µs)`, strictly greater, with the
  row locked, and only `claim` writes it. So equality is exact: it does not depend on claims starting at
  different microseconds or the clock not going backwards. A claimed active one that found no place does
  not go first again, in later batches of the same call or on another instance, until another write
  re-elects it. The condition lives in the database, not call memory, so it holds across instances.
- **Only an active one that holds for readers is preferred** (`countedActive`): if the last in the list
  has no `last_granted`, readers see no active one and nobody reserves a place for it, so the call
  follows the turns. Preferring it would put it ahead without the reason for the P4 exception.
- **Server mode:** a call that left an active one, if something ran, wakes another runner
  (`kickQueryJobs`). With all 8 runners busy (`MAX_LOCAL_RUNS`), a pending wake-up remains for the first
  to finish, after decrementing itself: not lost (closes the review's minor 1). A freed place also wakes
  a runner (`afterSlotRelease`). Test: "con las ocho corredoras ocupadas, la primera que termina atiende
  el despertar pendiente aunque las otras siete sigan ocupadas". The E1s test with all eight busy missed
  it: they finished together, each waking another.

### The two answers

1. **Validity.** Only runners renew (`SIGNAL_TTL_MS` = 2 minutes from last renewal). While calls run, an
   active one holds at most one call: the next attempts it first. Without calls, the signal expires at 2
   minutes and nothing holds afterwards: the direct queue behaves as in main. A request changes the
   list, not the clock: with nobody to run the long query before the next opportunity, holding a place
   for it helps no one. In server mode the active one waits for the first free runner; if none and the
   wake-up goes unattended, for the scheduler call: at most one 20 s call with `deploy/`'s.
2. **Cap 1.** In a single-place connection, the active one holds that place: because of it, a
   direct-queue waiter waits at most one call (then the long query runs and occupies it like any other).
   If the call period T exceeds `QUERY_QUEUE_WAIT_SECONDS` (30 s; the platform scheduler is 60 s), the
   waiter gets `connection_busy` with the connection empty before the call arrives. With a smaller T,
   the hold adds to their wait. **Still open.**

### Two active ones crossing

Waiters read the signal and the other listed connections without a lock. Two steps reading stale state
concurrently can see two active ones (an earlier one freed and a later step has not seen it). Reading
other connections can only remove holding from one's own, never add a wait beyond one's own queue.
Nobody extra gets in: quotas and caps are counted under the connection lock. It corrects itself on the
waiter's next look (test: "dos activas a la vez (el cruce, ADR 0118)": stays on look 1, gets in on look
2).

### The exception to P4 of ADR 0114

- **Which sentence changes:** P4's last, "the long query queue is taken by turns between people, not by
  arrival". It now reads: _the long query queue is taken by turns between people, not by arrival, except
  the signal's active one, which goes first; a foreground one is honored, and later arrivals wait at
  most one call behind it._ P4 (a), P4 (b) and the other Ps do not change.
- **Why:** the active one is the only holder of a place. If the next claim does not attempt it first,
  the place is held for nothing (head of line). If not honored, an already-served person put at the head
  falls behind every newcomer arriving before the call, with their place held (the D3 issue).
- **Bound:** one call. Test: "lo de primer plano se honra: la activa corre en la llamada siguiente
  aunque lleguen personas nuevas, que esperan a lo más una llamada": the active one runs in call 2, the
  direct queue of its connection stays closed at most one call, and each person who arrived finished
  before the call following theirs.
- **0114 is not edited:** this ADR, which names it, changes it.
- **The load test watcher** judges with this P4 and exempts nothing more (below).

### E3 and when the refresh runs

"A pending refresh in X (cap 1) and foreground queries arriving at Y": in the 10 calls the
direct queue of X gets in and the refresh neither runs nor holds (foreground goes first, ADR 0111).
When the arrivals stop, the refresh runs in the next call: one call. It is asserted right
after each call, as the review measured it. Red with the first round and with the form approved
before D3; green with D3.

### The order of the locks

Person → connection → query → place → **signal**. Whoever holds the signal only reads and writes it, without
waiting for any other lock: the connection of the active one it tries to take earlier, with a deadline, and if it does not
get it the last of the list does not count (`last_granted` false). The request of a long query no longer
takes the signal with the person taken: it writes it afterwards, in another transaction (below). Tests: the order
of the locks (four), taking and closing at once (two), none ends in `40P01`, and 160 simultaneous writes
from two instances.

**Each path, with what it takes and how long it waits.** Who can receive a deadlock (`40P01`)
depends on the wait. Postgres gives it to whoever checks the deadlock, and whoever has been waiting
`deadlock_timeout` (1 s, from the factory) checks. A path that waits 250 ms leaves first through 55P03, which is already
converted, except in an installation with a shorter `deadlock_timeout`.

| Path                                                  | What it takes, in order                                                                                                                       | Wait                                    |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| Share-out step (`step`)                               | person → connection → query (if long) → its place row. The expired ones of the connection, with `skip locked`. Signal and state read unlocked | 250 ms                                  |
| Request of a long query (`enqueue`)                   | person; then, in another transaction, the signal                                                                                              | 250 ms (budget of 5 s); the signal, 5 s |
| Request of a refresh (`enqueue`)                      | person → connection → its new query → signal                                                                                                  | 250 ms                                  |
| Whoever runs (`refreshSignal`)                        | the active one's connection, if it can → signal                                                                                               | 250 ms; the signal, 5 s                 |
| The claim (`claim`)                                   | queries, with `skip locked`                                                                                                                   | never waits                             |
| Close and cancel (`finish`, `cancelQueryJob`)         | query → its place                                                                                                                             | no deadline                             |
| The lost ones (`failAbandoned`)                       | queries, with `skip locked` → their places                                                                                                    | no deadline                             |
| Release a place, return to the queue, renew the claim | a single row                                                                                                                                  | no deadline                             |

None takes two locks in the reverse order of another. Those that wait without a deadline cannot close a
cycle, and that is why their `40P01` is not converted:

- releasing a place, returning to the queue and renewing the claim have a single row;
- `finish` and `cancelQueryJob` wait for the query without having anything taken, and then its place. Whoever
  holds that place waits for no query: the step takes the query before touching place rows, and
  `failAbandoned` takes its queries with `skip locked`;
- `failAbandoned` takes its queries without waiting (`skip locked`) and then waits for their places, which
  nobody who waits for a query holds either.

**Three exceptions, fixed in this round.** They came out of looking for the clue of the `unknown` (finding
"Three exceptions to the order of the locks", below). None explains it.

- **The step's cleanup against `failAbandoned`.** The step deleted the expired place rows of its
  connection, several, with the connection taken and in the order of the walkthrough. `failAbandoned` writes the
  places of several lost queries, in its order and without the connection. Now the cleanup skips those that
  another holds (`skip locked`), and the step waits for no place row. An expired one counts for nothing
  (`readState` and `readSignal` look only at the current ones), so only when it is deleted changes.
- **`failAbandoned` against itself.** Its `for update` took several queries without a fixed order, and two
  calls at once (two instances) could take them in different orders. Both waited without a deadline,
  so, even with the factory server, one received the raw `40P01` in the task call. Now it
  skips those that another holds (`skip locked`): a lost one that another holds is closed in the next
  call.
- **The first write of a family's signal.** `writeSignal` created the row before taking the
  connection of the active one. A new row holds back whoever wants to insert it until it is committed, so
  whoever runs waited for the connection while holding the signal, while the request of a refresh waited
  for the signal with that connection taken. Now the row is created after the connection.

Fixed tests, each red with its breakage:

- "la limpieza del paso salta una fila de lugar vencida que otro tiene tomada…" (`limpieza-espera`);
- "dar por perdidas las consultas salta la que otro tiene tomada…" (`perdidas-esperan`);
- "la primera escritura de la señal crea su fila con la conexión de la activa ya tomada"
  (`senal-antes-de-la-conexion`). A trigger of the test stops the insert of the row without a deadline,
  and meanwhile it looks with `nowait` whether the connection is already taken.

**`40P01` does not come out raw.** It is converted with its own predicate (`isDeadlock`), without widening
`isLockTimeout`, on the three paths that wait with locks taken and with a deadline: with a
`deadlock_timeout` shorter than that deadline, they would receive that of a crossing. As with 55P03, the
transaction was rolled back entirely and nothing was written:

- **the step:** `contended`, counted apart (`slotCounters.deadlocked`), and it is tried again;
- **`inPersonLock`:** it is tried again within the budget. Past it, `person_busy`, with the
  cause `deadlock`;
- **the request of a refresh:** `busy`.

It is not converted in `requestSignal`, `refreshSignal` or `tryLockConnection`: with the order above they
cannot close a cycle. `requestSignal` and `tryLockConnection` hold nothing when they wait.
`refreshSignal` waits for the signal with the active one's connection taken, but whoever holds the signal no longer
waits for anything else.

The fixed tests provoke a real 40P01:

- the product's sessions check at 20 ms (`-c deadlock_timeout=20ms`);
- the other transaction, with an hour, is already blocked when the product starts to wait, so
  whoever checks and receives the error is the product;
- there are four: "en el paso del reparto…", "con el candado de la persona…", "con el candado de la
  persona y el presupuesto agotado: sale `person_busy` con la causa `deadlock`" and "un pedido de
  refresco que se cruza con otra transacción (40P01) responde `busy`…";
- breakages: `paso-sin-40P01`, `persona-sin-40P01` (red in the two of the person) and
  `refresco-sin-40P01`, all red with "deadlock detected".

**The isolation level of the queue's transactions.** `claim`, `finish`, `cancelQueryJob` and `failAbandoned`
set `read committed` (`SLOT_ISOLATION`), as the share-out, the requests and the signal already did. Before,
they took the database's default level. What this round promises (the order of the locks,
`skip locked` and rereading the signal) assumes `read committed`, and an installation with
`serializable` by default, which is legal, changed the rules of those paths. Setting the level fixes the
cause; converting `40001` would only cover the symptom.

Fixed tests, in sessions with `-c default_transaction_isolation=serializable`:

- a trigger of the test notes the level of each claim and each closing, and all four have to be
  `read committed` (breakages `toma-sin-nivel`, `cierre-sin-nivel`, `cancelacion-sin-nivel` and
  `perdidas-sin-nivel`);
- canceling a query that another transaction is changing cancels it all the same: in `serializable` it gave
  40001.

### The request and the signal

- **What the request of a long query does:** it counts its cap and saves the query in the transaction
  with its person's lock, as in main, and commits it. Then it writes its family's signal in
  its own transaction (`requestSignal`), without the person's lock and with the wait of whoever runs
  (`SIGNAL_LOCK_WAIT_MS` = 5 s). If it does not get it, it notes it (`query.job.signal_not_written`) and answers
  with the saved query.
- **Why** (finding of this round, below): the signal row is one per family in the whole
  installation, and all the calls that run and all the requests take it. The request waited for it inside
  its person's transaction, with that transaction's deadline (250 ms) and the budget of the person's
  lock (5 s). With the row taken by another, a request with free quota came out `person_busy`, and the
  other requests of the same person waited behind the signal.
- **Why nothing is lost if the signal is not written:** each write builds the whole list from the
  queue (`computeSignal` takes it from `pendingCandidates`; from the previous one it only takes what was granted and the honored
  active one), it does not append the new query to what was there. The next write includes it without anyone
  asking for it again: the call that the same request wakes (`kickQueryJobs`) or, on serverless, the
  next task call. The signal never names a query that is not saved.
- **An exception to the round's rule (approved by the coordinator):** while the signal is not
  written, it holds what it held. The case that matters: a refresh R granted in X, and a foreground
  query F with a place in another connection arrives. With the request's write, R leaves the list
  at once. If that write fails, R keeps holding its place in X until the next write
  (at the latest, the one the next call makes on starting), and that call attempts F first, not
  R. Whoever waits in the direct queue of X still waits at most one call, the usual bound, but that
  wait is for a refresh that that call does not run. In other words: **the rule loosens for that place for
  at most one call, and only when the write of the request's signal fails.** It goes past no cap and
  loses nothing, it has its bound, and it is noted. Fixed test (`query-signal.test.ts`): "si el pedido de
  una de primer plano no llega a escribir la señal, el refresco concedido sigue reteniendo hasta la
  escritura siguiente, y la de quien corre se lo quita".
- **The note carries the class of the error.** The request swallows any error of that write (the
  query is already committed, and answering an error would make it believed it was not), but an expired deadline is noted
  as a warning with `errorClass: "lock_timeout"`, and any other as an error with `errorClass:
  "unexpected"`. A programming error is not hidden behind a lock waited too long.
- **Fixed tests** (`query-jobs.test.ts`, without load or luck):
  - "con la fila de la señal tomada por otra transacción, una persona con cupo libre recibe su consulta
    guardada, no `person_busy`";
  - "si la señal no se escribe, la consulta queda guardada y la escritura siguiente la incluye, sin que
    nadie la vuelva a pedir": the wait of the request is cut with `pg_cancel_backend` as soon as the
    query is seen committed, and it is noted as an `unexpected` error;
  - "si la espera de la señal vence, la consulta queda guardada y se anota como aviso con la clase
    `lock_timeout`": the row stays taken for the whole request, and it takes the 5 s of the wait.

  With the previous request (breakage `senal-con-la-persona`), all three go red: the first two with
  `rate_limited` `person_busy`, and the third with the request's error.
- **The refresh does not change:** its request writes the signal inside its transaction, with its connection taken
  (the grant needs it), and with 250 ms of wait per lock. If it does not get it, it is not queued
  (`busy`) and what is expired keeps being delivered.

### What is assumed, and what happens if it fails

- **Whoever runs the queue calls at least once every 2 minutes.** If not, the signal expires and the direct
  queue does not wait for the long query: the order is lost for a while, never a cap or a value. The
  long query stays queued and runs when a call comes back.
- **The validity is measured with the database's clock** (`now()`), like the rest of `query_slot`.
- **The active one in progress holds while its claim lasts.** If the call that took it dies before asking for
  its place, the place stays held until the claim expires (`HEARTBEAT_LEASE_MS` = 60 s). From then on
  it no longer counts as pending, it cuts the list and nothing holds. The query is taken as interrupted like
  any expired claim without a launched job (`failAbandoned`). The worst is the direct queue of that
  connection closed for 60 s, never a cap or a value.
- **A refresh that does not get a lock in time is not queued** (`busy`): what is expired keeps being
  delivered and the next reader asks for it again. With much contention for the signal, a refresh can
  take longer to be asked for; it is never left halfway nor goes past a cap.
- **Only `claim` writes `claimed_at`**, always greater than the previous one of the same query. If other
  code wrote it, the chosen one could go first once again; a cap is never exceeded.
- **A write by whoever runs that fails** is noted (`query.job.signal_not_written`) and the call
  goes on; the previous signal expires on its own. The worst is a place held until its expiry.
- **A write by whoever asks that fails** is noted the same, and the request answers with its saved
  query. The signal includes it in the next write. The worst is a place held for a refresh
  that the next call does not run ("The request and the signal").
- **What is read without a lock can be old:** the crossing, above. Nobody gets in extra.
- **The standalone statements of the queue take the database's default level.** They are the return to the queue
  without a place, the query's time on getting a place, the renewal of the claim, the mark for canceling
  a running query and releasing a place. The queue's transactions set `read committed`, and these
  do not. In `repeatable read` or `serializable`, one of these statements on a row that another changed
  after its snapshot gives 40001, and the statement does nothing. Depending on which it is:
  - the request fails (the cancel mark);
  - the long query is taken as interrupted when its claim expires (the return to the queue, its time or its
    renewal);
  - a place stays taken until it expires (releasing it).

  No data is lost or corrupted. Setting the level in the whole app, on the connection, as
  ADR 0061 did with migrations, is left for another change.
- **`deadlock_timeout` greater than the wait for a lock of the share-out (250 ms)**, like the factory one
  (1 s). If an installation sets it shorter, a crossing can be received by the step, the person or the request
  of a refresh. It is converted (above): it is retried, or `busy` is answered. It never comes out raw.
- None of this loses or corrupts data: the signal only orders, and each step checks the caps again
  with its locks.

### What changes in main's tests (this round)

- **`query-jobs.test.ts`:** `ownerlessSlots` is again main's (there are no turn rows anymore). The
  `beforeEach` also empties `query_job_signal` and, before emptying, waits for the process's own
  calls (`localRunsIdle`): with runners resident from the previous test, the `truncate` collided with
  them (`40P01`, seen once). The block of the first round is replaced with this one's.
  That block runs with a cache (`cachedDeps`) and asks for its refreshes with `submitRefreshJob`, the cache's
  path: without a cache, a dataset's refresh comes out with `no_cache` before reaching the source.
- **`query-load.test.ts`:** P4 of the long queue stops being a position limit (neither main's 26 nor the
  32 of the first round): the watcher judges it. `WORKERS` goes, which only that limit used. The test
  of the mix changes name and adds the judgment.
- **`e2e/carga/world.ts`:** the watcher's history.
- **`e2e/carga/instance.ts`:** the type "refresh", from the first round, which asks with `enqueue`. A
  refresh without a lock in time is noted as `busy`, not as an error.

### The P4 watcher

It closes the serious maintenance one of the review ("the P4 limit of 32 depends on time"), with the
proposal it brought.

- **What it notes** (`e2e/carga/world.ts`): each version of each long query, of each place and of the
  signal, with the transaction that wrote it, what that transaction saw of the others
  (`pg_current_snapshot`), its start time and that of the clock. Of each place, besides, the version of the
  signal that that transaction read (`mixto.signal_seen`). The triggers only add rows: they do not read
  other tables or take locks, so they do not change the order of what they watch.
- **What it judges** (`e2e/carga/vigilante.ts`), after the run, from the text of P4 and not with
  `planSeats` or `takeOrder`:
  - each foreground claim: none went ahead of a person who was waiting with a takeable
    query and had gone longer without one being taken; the signal's active one is the exception and is counted
    apart;
  - each place given: nobody received it who had ahead, for sure, as many of their connection's queue
    with fewer places of their person (or the same and arrived earlier) as there were free places.
- **What the load walks through.** The big load and the mix do not go through two paths that the watcher
  judges. In them no claim of the active one goes ahead of anyone ("of the active one 0" on each
  run), and nobody waiting in a direct queue has more places there than another: each person asks for
  a single query in each connection with a queue. The case "a connection full of long queries and a
  person with several places in a full connection…" builds them with gates and phases (`go`, `go2`,
  `go3`). What concerns the direct queue is counted: with the queue of a connection by arrival
  (`lugar-por-llegada`) set, in 24 runs under load, the big one and the mix had no
  give with someone waiting who had for sure fewer places than whoever received it. The gap was in
  the load, not in the bounds of the judgment.
  - **the active one:** the six runners (three instances of two) are busy, two in X (cap 2) and
    four in another connection. P, who had no claim, asks in X, which is full. Q, who already had one,
    asks in Y, which has a place: the active one is Q's. A single runner is released, and it takes Q's
    ahead of P's, which goes first by turns;
  - **fewer places:** in L (cap 4), A has two places, and B and D one each. A asks for a third and
    waits; then C arrives, with none. B's is released and the place goes to C.

  The test asks that both paths have been walked: a claim of the active one ahead of someone
  (`turns.active`) and a place given for fewer places (`seats.byFewer`, which counts the gives to
  whoever had for sure fewer places there than someone who had been waiting longer), both greater than zero.
  Without that, a green would say nothing about them. It adds between 1 and 1.5 s to the file (from about 9 to about 10 s,
  without load at the same time).
- **Which breakages the load sees**, with the case inside (3 runs of each, with two `tsc` in a loop at the
  same time):
  - the claim by arrival and not by turns: red 3 of 3, by turn skips in the big one and in the mix;
  - the queue of a connection by arrival: red 3 of 3, by a skip in L's queue;
  - the claim that does not attempt the active one first (`sin-activa-primero`): red 3 of 3, but by the
    assertion of the path ("of the active one 0"), not by a skip. With the breakage, the call first takes
    P's, which has no place and returns to the queue with a later `run_after`. Then it takes Q's
    without anyone takeable ahead, so there is no skip to judge. The watcher sees the claims, not what
    each call chose; to see it that choice would have to be noted. Its fixed tests look after it, among
    them "después de soltarse un lugar, una sola toma corre a la activa y no a otra que no tiene
    lugar";
  - the chosen one that is taken first again (`elegida-sin-toma`) and the active one without `last_granted` that
    is preferred all the same (`sin-contar-activa`): 0 of 3 each. The load does not produce their race. The
    first needs a call with several batches, or two instances with the same election, and the load
    makes one claim per call. The second needs whoever runs to write the signal without getting the
    lock on the active one's connection, and in the load nobody holds it at that moment. Their
    fixed tests look after them;
  - the other breakages of the round do not touch what the watcher judges, and their fixed tests look after them.
- **How it is not wrong:** it only flags what it can prove. It takes as a snapshot of what the judged
  transaction (G) saw the last row noted before it started, which is earlier than everything it
  read. What changed at the same time is left out of the judgment: another claim, the test's bringing forward of `run_after`,
  a place that was released, a new row in the queue. "At the same time" is what G does not see and was written by a
  transaction that received its number before the judged one: it may or may not have been seen, or it held the
  row lock when the judged one went past it with `skip locked`.
- **Where each order comes from, and which way it fails:**
  - "At the same time" comes from the order of transaction numbers, not from a clock. Postgres assigns them one
    at a time, when the transaction writes or takes a lock for the first time. The queue's claim takes one
    row at a time (`wholeLimit` = 1), so it receives its number on taking its own, after going past those that
    went before. Another transaction with a greater number took its first lock later, so it did not hold that of another
    person's row when the claim went past it, and that person is judged. Comparing
    the number with the `xmax` of the snapshot does not work: `xmax` is the last finished plus one, and a transaction that was already
    running can have a greater number (it was the false red of this round, below).
  - What it does not tell apart: a transaction that first wrote something else and then another
    person's row receives its number with the first. If that was before the judged claim and it took the row
    after the judged one went past it, the watcher does not judge that person, even though the judged one
    had skipped them without reason. That side stops seeing a skip that did happen. That is why the test brings
    `run_after` forward one query at a time, each in its statement (`advanceRetries`). With a single statement
    for all, the number came from the first row. In the load nobody else is left who writes another
    person's query after writing something else in the same transaction: the claim writes
    only its own, the return to the queue without a place is a single statement, and the request of a new query
    writes a row that the judged one could not skip (if it was committed later, it did not see it). If the judged
    claim took several rows, it would receive its number on the first, and the watcher could judge
    someone whose row was taken when it went past: a false red, with its history.
  - G comes from the database server's clock: the last row with a clock (`clock_timestamp()`) smaller than the
    `now()` of the judged one, both from the same Postgres. It is the test's, not the product's, and it does not fail
    silently. With the clock right, everything G sees finished before the judged one started, so it has a
    smaller number than the judged one's (which receives it after starting), and so does G. If G has a greater
    number, or sees finished a transaction with a greater or equal number (the `xmax` of its snapshot is the last
    finished plus one), the clock went back (`clockWentBack`). That claim or give is not judged, it is
    noted, and the test fails with "the server clock went back during the run" and what was noted:
    neither a green nor a skip. With the clock right it never fires. Fixed tests: "con un reloj que
    retrocede, la toma no se juzga…" and "…la entrega no se juzga…", red if not checked. It is no good
    to order the rows by a sequence and check that the clock does not go down: within the same row,
    `nextval` and `clock_timestamp()` are not taken at the same instant, and two simultaneous transactions
    can leave them crossed with the clock right (a false alarm).
  - What that check does not see: a step back that leaves G after what the judged one read, but
    before it received its number, without anything with a greater number having finished. G then sees what
    finished in that time, which is really "at the same time", as if the judged one had seen it. It is the
    same time that the "at the same time" criterion does not tell apart (above).
- The arrival in the queue is compared in milliseconds, the precision with which the share-out reads it (a
  JavaScript date): two arrivals of the same millisecond are at the same time for the share-out, which always
  breaks the tie the same way (by the place's number), and the watcher does not judge them against each other. Measured: with the
  comparison in microseconds, the watcher once flagged a skip between two arrivals separated by
  117 µs of the same millisecond. The watcher's own tests (`query-load-vigilante.test.ts`)
  show that it flags the skip it should and not what the text allows.
- **Assumptions:** the database server's clock does not go back during the run (only to choose G, and
  if it does, the test says so);
  whoever writes another person's query receives their number on taking their lock (above); and what
  leaves no version changed nothing that matters. The watcher does not see a transaction that is rolled back or a
  lock on a row that ends up not being written (`skip locked` skips that row and here there is no way of knowing
  why). If they fail, the watcher can be wrong; data is never lost. In the runs of this
  round none was seen.
- **What whoever takes counts only what G sees:** a claim of theirs that G does not see may not have been seen either by the
  judged claim, so it is not counted. With that, the last claim of whoever takes can only be older
  than the real one, and the watcher never over-flags on that side. Guard test: "no cuenta una toma
  de quien toma que G no ve…".
- **A skip brings its history:** the assertion's message carries what the watcher saw
  (`explainTurnSkip`): the claim, its snapshot G, the versions of whoever took and of those waiting (with their
  transaction, whether G and the claim saw them, and their times) and the signal around it. A red that does not repeat
  can be explained with what it left.
- **It asserts:** that the clock did not go back (before everything else), zero skips in the three load
  tests that call it, zero places given by a transaction that did not read the signal (without reading it, the share-out could
  not count the active one's seat), that it judged claims and gives with someone waiting (it was not
  blind) and, in the case of the full connection, that it walked both paths.

### Findings of this round

They came out of building and measuring the second round. Each has a fixed test that goes red without its
fix, without a clock, without waits and without depending on how many runs come out well.

- **The chosen one was taken first again.** `claim` preferred the chosen one by its number. In a call
  with several batches, the chosen one that found no place returned to the queue and the next batch took it
  first again, even though its `run_after` had not arrived, ahead of the others in their turn. The same
  did another instance with the same election. No frequency can be attributed to it: the turn
  skip that the load gave with the defect (1 in 34 runs) left no history, and the watcher then had
  a false red that gives the same skip (below, "The watcher said «at the same time» with the number of
  the transaction against the snapshot's `xmax`"). The fixed test proves it: "una activa que no
  encuentra lugar no vuelve a ir primero en la misma llamada…". A trigger of the test fills the
  active one's connection in the same transaction in which the call writes the signal. Without the fix, the
  active one takes the three foreground attempts (`claimed: 3`), and with it the other runs in the same
  call. Fix: the `claimed_at` condition (above), with its strictly increasing claim. Fixed
  test of the increasing claim: "cada toma deja la hora de la toma mayor que la anterior…". With
  `claimed_at` one hour ahead of the clock, plain `now()` left it smaller.
- **The active one in progress stopped holding.** Between the claim (`running`) and the step with which it asks for its place,
  the active one did not count as pending: it cut the list, and whoever arrived through the direct queue of its
  connection took the place held for it. The active one, when asking for it, no longer had it, and the rule was not
  met in that call. The watcher did not see it (the time is short); the fixed test showed it: "una
  activa que la llamada ya tomó y todavía pide su lugar lo sigue reteniendo…", which leaves that time
  open without deadlines. Fix: the one in progress without a place, without a launched job
  and with a current claim counts as pending, both for whoever reads (`readSignal`) and for whoever writes
  (`pendingCandidates`).
- **The active one without `last_granted` was preferred all the same.** Whoever reads does not see it active, so it does not hold. The
  call preferred it and put it ahead of the turns. It was not seen in the load; reading the
  code showed it. Fixed test: "una activa sin `last_granted` no va primero…": another transaction holds the
  lock on the active one's connection throughout the call. Without the fix, the call takes the
  active one; with it, it takes the one that goes first by turns.
- **The deadline of the lock of a refresh request came out as a raw error.** The refresh request
  waits for each lock (the person's, its connection's and the signal's) at most
  `REFRESH_LOCK_WAIT_MS` = 250 ms and does not retry: if one is not released, the refresh is not queued. The cache
  already saw it as `unavailable` and kept delivering what was expired, but `enqueue` threw the database
  error as it was. No frequency can be attributed to it: the load test, which asks for refreshes
  with `enqueue`, gave an `unknown` in the refreshes once in 64 runs made with the defect, but it did not
  leave a message, and later another `unknown` came out by a path that does not go through `enqueue` ("What remains
  open"). This round adds to the request the signal lock, which those that run also write. Now
  `enqueue` answers `busy`, and the cache keeps answering `unavailable`. Fixed test: "un
  refresco que no consigue a tiempo el candado de la persona, de su conexión o de la señal responde
  `busy`…": another transaction holds each lock throughout the request. Without the fix, the drizzle
  error arrives raw.
- **The request of a long query came out `person_busy` because of the signal.** Under load (two `tsc` in a loop at
  the same time) and with breakages of `query-slots.ts` set, P5 of the big load went red 2 times in 23
  runs (`regla-rota` and `lugar-por-llegada`, both of more than a minute). Of the 100 requests of whoever
  asks in bulk (cap 20), 13 came out `rate_limited` `person_busy` instead of `person_jobs_limit` (the
  difference of one of the two; the other run did not keep it). The mechanism, shown without load: the
  request waited for the signal row (one per family in the whole installation) inside the transaction
  with its person's lock, and any expired lock there comes out `person_busy`. The Postgres
  error says so (`while locking tuple (0,1) in relation "query_job_signal"`). With what was noted it is not
  known which lock expired in those two runs, whether the person's or the signal's. Fix: "The
  request and the signal" (above). Fixed tests: the three of that section, red with the previous request.
  After the fix, with the same two breakages under load (3 + 3 runs, noting each expired
  lock and where): no `person_busy` and none expired on the signal. That does not confirm the fix: with
  the previous request set (`senal-con-la-persona`), also 0 of 3 and none expired on the signal. The
  load hardly produces that wait, and what supports the fix are the fixed tests. The only
  expired ones were on `query_person_lock` (from 0 to 2 per run, requests of the same person at once),
  and none got to `person_busy`.
- **The watcher compared arrival in microseconds** and the share-out reads it in milliseconds (above).
  It flagged a false skip once, in one of the 4 load runs made before the fix. Fixed
  test: "no compara dos llegadas del mismo milisegundo…" (`query-load-vigilante.test.ts`).
- **The watcher said "at the same time" with the transaction number against the snapshot's `xmax`.**
  It judged a person if theirs had been written by a transaction with a number greater than or equal to the
  `xmax` of the claim's snapshot, as if that meant "started later". It gave a false turn
  skip: the load gave it 1 time in 34 runs, 1 in 71 and 1 in 17 (this one, with heavy load at the same time).
  Only the last has a history, which the assertion's message already brought (`explainTurnSkip`); the other
  two are attribution:

  ````text
  ```text
  salto: toma 561 de …639d (persona …5ea5-7014), xid 2987643, foto 2987635:2987635:, reloj 4.913
    G: 240, xid 2987628, foto 2987628:2987633:, reloj -2.109
    esperaba …5ea5-700b:
      …6398 327 queued  xid 2986812 GT inicio -3117.774 reloj -3117.274 toma -3259.959
      …6398 560 running xid 2987639 -- inicio -7.140    reloj 3.404     toma -7.140
  ````

  ```

  The query of whoever waited was taken at the same time by another transaction (2987639), which started 7 ms before
  the judged one, received its number before it (2987643) and wrote its claim at 3.4 ms. It held the
  lock on that row, and `skip locked` skipped it, as it should. The claim itself shows that the criterion did not
  hold: its number is greater than the `xmax` of its snapshot. It was not a lock without a version: the other claim did
  leave it. Fix: the criterion above, by the order of numbers. A first fix said it by the
  clock ("the other one started before the judged one wrote"). The coordinator stopped it before anything was taken
  as good, and rightly: it depended on a clock, and left out of the judgment a transaction that started
  earlier but took the lock after the judged one went past the row (a real skip, which would not be
  seen). Fixed tests, each with its breakage:
  - "no juzga a quien otra toma a la vez le tomó la suya, aunque el número de esa transacción pase el
    xmax de la foto de la toma": the history above, built by hand. Red with the `xmax`
    criterion.
  - "juzga a quien otra toma le tomó la suya después de que la toma juzgada pasara por ella, aunque
    haya empezado antes": red with the clock criterion, and red if everything G does not see counts as at
    the same time.
  ```
- **The watcher recognized a claim by `claimed_at` equal to the `now()` of its transaction.** With the
  increasing claim that stops holding in the microsecond case. Now a claim is the running version that
  changed `claimed_at`. Test: "cuenta como toma la que no dejó el now() de su transacción, y no la
  renovación de una toma".

- **Three exceptions to the order of the locks.** The coordinator looked for them as the clue of the
  `unknown` below, and none explains it: the single-connection test has no long queries or
  refreshes, and `failAbandoned` does not run in a request. The three:
  - the step's cleanup against `failAbandoned`, on the place rows;
  - `failAbandoned` against itself, on the queries;
  - the first write of the signal, which created the row before taking the connection.

  With the factory server (`deadlock_timeout` of 1 s), the first and the third did not give 40P01: in
  both, one side waits 250 ms and leaves first through 55P03, which is retried. The second could: both
  sides waited without a deadline, so, if two calls took the queries in different orders, after a
  second one received the raw 40P01, in the task call. With a shorter `deadlock_timeout`, all
  three. Fix, tests and breakages: in "The order of the locks". In the
  same review it was seen that four queue transactions took the database's level, and
  `read committed` was set (right there).

### What remains open

- **An `unknown` of the load, without history.** Under load, the test "500 people on a single
  connection… a lock waited too long never arrives as another error" once gave, among the 480
  rejections, an error that is not the app's. It was 1 in 24 runs of the whole file, and 1 in the 147
  saved runs of the whole file in the whole round, of different versions. Alone, 0 of 20, but
  without the big one before and on a new database. It left no message: the test only grouped by code and the
  database is deleted on finishing. It cannot be attributed.
  - **The discarded clues:**
    - a 40P01, because in that test there are no crossings and the step, which waits 250 ms, leaves first through 55P03
      ("The order of the locks");
    - a 40001, because the step sets `read committed`, where Postgres does not give it on a primary.
  - **A candidate not attributed:** the test database accepts 100 connections (`max_connections`), and
    the load uses 3 × 6 plus those of the test. With the whole suite at once room can run out: the error
    is 53300 ("too many clients") and it comes out raw.
  - **What it brings if it comes back:** the load instance notes the whole chain of the error, with the code
    of each `cause` first (`[53300] …`, `[40P01] …`), its `where` and its stack. The big one and the
    single-connection one show it before counting the rejections.
- **What the load does not see:** the claim that does not attempt the active one first is caught only by the path's
  assertion, not by the watcher, which does not note what each call chose. The chosen one taken
  first again and the active one without `last_granted` do not show up in the load, which does not produce their race. All three
  have their fixed test ("The P4 watcher", "Which breakages the load sees").
- **Cap 1 with a period of calls greater than `QUERY_QUEUE_WAIT_SECONDS`** (answer 2).
- Of the review's minor ones, this round closes 1 (the wake-up is lost), 4 and 8 (`wakeTurns` and `electedTurns` no longer
  exist), 6 (`ownerlessSlots` is main's), 7 (`query-slots-turns.test.ts` no longer
  exists) and 9: "un intento sin lugar no gasta la llamada" still passes even if
  the attempt spends it, but now a test that does go red looks after it, "una activa que no encuentra lugar
  no vuelve a ir primero en la misma llamada…" (the active one without a place is the attempt, and the other runs in
  the same call). Still open:
  - 2: the `onTaken` of `work` never returns `false`;
  - 3, in part: in server mode, each direct query that finishes starts a whole call of
    `runQueryJobs` (`afterSlotRelease`), even if there is no pending long query. Cost not
    measured;
  - 5: `enqueue` without `maxJobsPerPerson` takes `lockPerson` without a deadline (only the tests get there).
- **The cost of `claim` and the measurements of ADR 0034** are still not done.

### For the tasks that follow

- If an installation uses a scheduler of more than 30 s, answer 2 touches it: the fix is a
  faster scheduler or a wake-up of the platform's own.
- Any change to the claim order (`takeOrder`) changes the signal, because it is the same order: the
  watcher judges it against the text of P4.

### Changes from the review of the second round

Reviewed by Fable 5.2, high effort, on 24-Nov-2026, on another change (tip 5165cce), in another change. **Verdict: it does not pass without serious ones.** One serious one of the phase, fixed here with its test. The
design of the round (the signal, D3, the request that writes afterwards) holds.

#### The two reproductions, repeated

- **With main's code** (de47071; the four product files of the queue and its test), the two
  originals of another change give what the issue says: the long query, ten minutes older, looks twelve
  times and does not get in while six people who arrived later get in one after another; and in eight calls
  in a row the refresh of the free connection is not taken a single time.
- **With the PR's code**, its converted versions pass: the long query takes the place in all six
  rounds, and the refresh runs in the first call. None puts anyone to sleep or compares deadlines.

#### Serious, of the phase, fixed: "without a place" was not the same when writing the signal as when reading it

- **What happened.** Whoever writes the signal notes as without a place (`walk`, with `planSeats`) a
  background query whose background half is taken, even if its connection has free places.
  Whoever reads it (`signalActive`, with `looksFull` and the state of their own connection) only looked at whether the
  connection was full. That query passed as the active one for everyone: it could not take its place, it held
  nothing, and the one that could take its own in another connection stopped holding. It lasted as long as the
  half stayed taken, and with back-to-back refreshes in that connection, endlessly.
- **What it reproduces with.** X, with cap 2, with one background place taken and one free, and a
  pending refresh. Y, with cap 1, full, with people in the direct queue and a refresh that comes later in
  the claim order. The call attempts both without a place. When Y's place is freed, whoever waits
  in the direct queue takes it, and the next call does not run Y's refresh. It is face 1 of
  another
  change once again, for a refresh: it breaks "no refresh stays without running forever with a
  full connection" and the head of line (one without a place does not slow down those of other connections).
- **The fix, at the cause.** A single rule, `noRoom` (full, or the background half taken
  for a background one), used by the share-out (`planSeats`) and by whoever reads the signal (`looksFull` for
  the other connections and `signalSeats` for one's own). Whoever reads the signal also receives how many
  background places the connection of each query of the list has taken.
- **The same, within a connection.** A background one without a place represented its whole
  connection in the list, and covered a foreground one of the same connection that came later in the
  claim order. Today it does not happen in the product: refreshes go behind everything foreground, and
  prewarming does not go through the long queue. But the claim order puts a prewarm of the queue
  next to foreground, and the code already counts it as background. Now a background one
  only represents the background of its connection, and the list can carry both.
- **Fixed tests,** red without the fix:
  - `query-jobs.test.ts`, "un refresco sin lugar por la mitad del segundo plano de su conexión, que
    tiene lugares libres, no le quita la retención al refresco de otra conexión llena": three rounds, and
    when X's half is released its refresh runs in the next call;
  - `query-signal.test.ts`, "una de segundo plano con la mitad del segundo plano tomada no es la
    activa, aunque su conexión tenga lugares libres: deja pasar a la siguiente";
  - `query-signal.test.ts`, "una de segundo plano sin lugar no tapa a la de primer plano de su
    conexión: las dos van en la lista, y el lugar que se libera es de la que puede tomarlo".
- **Breakages:** with whoever reads not looking at the half, all three red; with the background one
  representing its whole connection, the third red.

#### What the fix brought: the signal statement and the Postgres compiler

- The statement with which each share-out step reads the signal (`readSignal`) brought the places of the
  connection of each query with one subquery per number. The fix needs one more number.
  With a third subquery, the load test went from 3.7 to 47 s in its big case, and from 2.6 to
  10 s in the single-connection one, which has no long queries.
- **The cause, measured:** on a database without statistics (newly created, like that of the tests or a
  new installation), Postgres assumes 540 rows in `query_job_signal` and 10 queries per list. With
  that it estimates the cost of the statement at about 90,500 with two subqueries and at 135,500 with three. The
  threshold of its compiler (`jit_above_cost`) is 100,000, from the factory: with three, each read of the
  signal paid about 6 ms of compilation for a statement that runs in 0.1 ms. The PR's was at
  90 % of the threshold.
- **The fix:** the three numbers come out of a single lateral read of `query_slot` per query. The
  estimated cost on the same database drops to about 2,300, and the load returns to its times (3.7 s the big
  case).
- **Fixed test, without time:** `query-signal.test.ts`, "sin estadísticas de la señal, su costo estimado
  queda bajo el umbral de fábrica del compilador de Postgres": it asks for the plan (`explain`) and requires the
  cost to be under 100,000. With one subquery per number it goes red (133,586).
- **What the cost depends on, measured on Postgres 16 and 17 (the same on both):** 2,475 with the factory
  plan, which keeps in memory the read of each connection; 45,095 without that memory; 60,390 in the
  worst plan (without the memory or hash and merge joins). All under the
  threshold.
- **What is assumed:** that the installation's threshold is not lower than the factory one and that Postgres does not
  estimate the statement very differently in another version. If the cost goes up, the test goes red. On an
  installation, the worst is that each step takes a few more milliseconds until Postgres gathers
  statistics of the signal (a few minutes with the factory server), never a cap or a datum.

#### The yardstick of the round, point by point

1. **The order of the locks.** It is met on all paths. Searched in `apps/web/src` and in
   `packages/*/src`: outside `query-jobs.ts`, `query-slots.ts` and `query-signal.ts` there is no code that
   takes rows of `query_job`, `query_slot`, `query_person_lock` or `query_job_signal`. Deleting a
   connection cascades to its queries and its places; by reading, without running it, first to the
   queries (the key of `query_job` is created earlier in migration 0021, and Postgres fires in that
   order), which is the same order.
2. **The 40P01.** The argument of `finish`, `cancelQueryJob`, `failAbandoned`, `requestSignal`,
   `refreshSignal` and `tryLockConnection` holds: none waits for a lock while holding another that
   someone asks for in the reverse order. One was looked for with all sessions checking at 20 ms
   (`deadlock_timeout`), on six queue files with the load among them (its instances inherit
   the test's environment): all 192 tests pass and no 40P01 came out raw.
3. **The level.** `claim`, `finish`, `cancelQueryJob` and `failAbandoned` set `read committed`. With
   `serializable` by default in all sessions of the same six files, 187 of 192 pass, and
   none of the 5 that fail is of those paths:
   - one is a transaction of the test itself, with a trigger of its own that counts places;
   - three are `createConnection` in the load's setup, which is outside the queue (another change's).
     Those three load cases did not get to run with `serializable`;
   - one requires another default level in its session.
4. **The queue moves forward with the connection full.** Yes, with the serious one above fixed. What remains is
   what the PR already declares open (cap 1 with a scheduler of more than 30 s).
5. **The loose statements.** If they fail no data is lost or corrupted. The ADR's
   list does not name two, and one of them can leave a job running at the source without a place (minor 2).

#### Minor ones, for a maintenance issue

1. **A lock waited too long counts as "connection full" for a refresh** (by reading, without
   running it). With another transaction
   holding the connection's or the person's row more than 250 ms when the call attempts a refresh
   that has a place, the step returns `contended`, `acquireSlot` returns `null` without saying the reason
   (`query-slots.ts`, in `acquireSlot`, "Sin lugar que dar ahora") and `work` takes it as a full connection
   (`query-jobs.ts`, `why.block` is born `"connection"`). The refresh is granted without its connection
   having been seen full, and if it is the active one it holds its place until the next call. D3 says it
   holds only if it was seen full.
2. **The list of loose statements does not name two, and one leaves an orphan job at the source**
   (by reading, without running it).
   "What is assumed" names five. Missing are saving the receipt of a source with jobs
   (`asyncDriver`, `set({ ticket })`) and the return of one that is still working (`work`, the branch of
   `isSuspended`). With `serializable` or `repeatable read` by default, if saving the receipt
   crosses the renewal of the claim (`watchJob`) it gives 40001: the query closes as failed and releases
   its place, but the newly launched job stays at the source until its deadline, without a place taken and without
   anyone stopping it (`stopOrphan` does not: the driver had already received it and the query has no
   saved receipt). It happens the same with any database error in that statement. It comes from
   main; it belongs to another change.
3. **The header of `query-signal.ts` says something else than the code.** It says that whoever asks for a long
   query writes the signal "in the same transaction as the request and as the last thing before committing".
   Since "The request and the signal" that holds only for the refresh: the request of a long query writes it
   afterwards, in another transaction (`requestSignal`).
4. **A figure of the PR is not the tip's.** "How it is checked" says 122 of 122 in
   `query-jobs.test.ts` and `query-signal.test.ts`. At the tip 5165cce they are 131 (98 and 33): the figure is from
   before adding the tests of the order of the locks.

#### Observations

- In server mode, a single-attempt call that found no place does not wake another
  runner even if on rewriting the signal an active one was left (`ranTotal > 0`). That active one
  waits for the next place that is freed, the next request or the scheduler's call.
- Whoever runs waits for the signal row up to 5 s with the active one's connection row taken. In
  that time no step of that connection shares out places. Whoever holds the signal releases it in milliseconds;
  it would only be noticed with a transaction stopped halfway through writing it.
- With more than 1,000 pending ones in a family (`SIGNAL_CANDIDATES`), those that come after do not go into the
  list and hold no place. They are still taken in their turn, as in main.
- In the block's tests, the two lines that follow "the place is released" (`directEnters`
  false and zero places taken) do not wait for whoever is in the direct queue to finish looking. If the
  holding failed they could pass all the same; what gives the red is the next call, which does see it.
- Codex did not review any commit of the PR: there are no threads to look at.

#### What was run

On 3b23ad4 (the fix), with main at de47071 inside. All inside the turn.

- **The two original reproductions of another change, with main's code:** both pass, asserting what
  the issue says. With the PR's code, their converted versions pass.
- **The ten test files of the queue** (`query-jobs`, `query-signal`, `query-slots`,
  `query-slots-person`, `query-slots-isolation`, `query-load`, `query-load-vigilante`,
  `query-load.guard`, `query-jobs-access` and `query-jobs-cache`), with
  `--expect.requireAssertions=true --allowOnly=false --retry=0`: 295 of 295.
- **The three breakages of the fix:** red in their tests (above).
- **The gate, against main de47071:** green, with the two declared changes of the PR (the count of
  migrations), and their reason holds: 0037 adds one to the journal. It ran the tree's 6,081 tests
  without failures, and of main's 139 tests against the PR's code the 2 declared ones fail.
- **The load test with the machine loaded:** 10 of 10 green, with 8 load processes of my own
  (system load from 11 to 19 on 12 cores), between 19 and 29 s each. The cap of this review
  is 10 runs, not the issue's 20. No load process was left alive.
- **With `deadlock_timeout` of 20 ms and with `serializable` by default in all sessions:** in the
  yardstick, points 2 and 3.
- **The three tests of the fix of `query-signal.test.ts`, against Postgres 17:** green.
- **The walkthroughs `consultas-largas` and `servir-y-refrescar`:** 11 of 11.
- **`pnpm lint`, `pnpm typecheck`, `pnpm build` and `pnpm check:agnostic`:** green.
- **Codex:** it did not review any commit of another change; unclosed findings, 0.
- **What was not run:** the load 20 times (the review's cap is 10) and the three load cases
  with `serializable`, which do not get past their setup.

## Note (2026-11-26, fix)

The review says of the queue tests with a full connection that none compares one deadline with
another. It was not so: whoever waited in the direct queue used the maximum wait of 2 s, which the product
counts with its clock, and with the machine loaded «never forever» fell with `connection_busy`. Since
[ADR 0158](0158-the-queue-deadline-only-stops-a-hang.md), that wait,
`until` and the group's deadline carry the same cap, which only catches a hang.

The review found two more that did measure a time with Vitest's 5 s: the refresh that
does not get its lock (`REFRESH_LOCK_WAIT_MS`) and the write of the signal with the connection taken
(`LOCK_WAIT_MS`). Since that review they measure the lock wait with their own clock, in the database (ADR
0158, «Changes from the review»).
