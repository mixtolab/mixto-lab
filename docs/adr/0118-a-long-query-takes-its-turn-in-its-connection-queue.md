# 0118. A long query takes its turn in its connection's queue

Date: 2026-11-23. Status: accepted, reviewed (both rounds; the second, in "Second round", at
the end: it replaces the turn row with the signal). Fix (N3, from boundary F1-4). It carries
a review of its own: it touches `apps/web/src/server/query-run.ts` (the engine, `docs/templates/sensitive-routes.md`),
besides `query-slots.ts` and `query-jobs.ts`. It changes "one whole query per call" of
[ADR 0034](0034-cancellation-queue-and-concurrency.md). What is marked as a proposal was not asked for.

It comes from the serious design one left by the review of task 24 ([ADR 0114](0114-load-test-queue-and-limit-per-person.md),
"Serious, of the phase, not fixed"): with a full connection, the long query queue broke two
sentences of the promise: "a heavy query does not slow down the others" (4) and "it never stays without running
forever" (8). The three faces came from main (ADR 0034 and ADR 0111).

## The three faces and what changes

1. **Whoever waits in the direct queue did not see the long query.** The long query asked for its place
   without waiting and left nothing written; whoever waits looks every 25 to 250 ms and it every 3 s or on each
   task call, so the place that was freed was always taken by whoever was waiting, even if
   it had arrived earlier. Now its turn is written in the connection's queue (below).
2. **A refresh was not taken while there was a long foreground query without a place.** Each
   call took a single whole query and the foreground one always went first.
3. **An attempt without a place spent the call.** With K queries without a place, that of another connection waited
   up to K calls.

The two reproductions of the review are now tests: they asserted what happened, and now they go
red without the fix and green with it (`query-slots-turns.test.ts`, "la reproducción de la revisión, al
revés", and `query-jobs.test.ts`, "un refresco de una conexión libre se toma aunque haya una consulta
larga sin lugar en otra").

## The turn row

> **Second round:** there is no longer a turn row per query, nor `renewTurns`, `wakeTurns`,
> `JOB_TURN_TTL_MS` or `electedTurns`. The signal replaces them (`query_job_signal`, migration 0037), which
> holds at most one query per family in the whole installation: see "Second round", "The signal".
> This section remains as the decision of the first round.

- **Where:** a `waiting` row of `query_slot`, the table of the direct queue. There is no new table or column,
  and there is no migration. It carries the person, `background`, the caps with which it was taken and `created_at`,
  which is the time the query was asked for.
- **What identifies it:** its `id` is the query's number (`query_slot.id = query_job.id`), the primary
  key: it cannot repeat. A second attempt of the same query falls on the same row, and that of
  the direct queue never collides (its number is another). When the query gets a place, that same row
  becomes `running`.
- **When it is written:** on asking for the query, in the same transaction that creates the `query_job`, on the
  three paths (`submitQueryJob` with a cap per person, without a cap, and the refresh). Whoever reaches the
  direct queue an instant later already sees it, even if no task call has run (on serverless,
  up to a minute).
- **How it is renewed:** each task call, on starting, renews at once the turns of **all** the
  pending queries (`renewTurns`), without depending on how many it manages to attempt (at most `JOBS_PER_TICK`
  per call, and the pending ones can be more: a person reaches 20, and with 19 people, 380). A
  query's attempt also renews its own. The call that starts when a query is asked for in server
  mode does not renew (`renew: false`).
- **How it expires on its own:** by its `expires_at` against the database's `now()`, like the rest of `query_slot`.
  `JOB_TURN_TTL_MS` = 2 minutes. It is only the signal that someone is working the queue: if the calls
  stop, the turns expire and the direct queue goes on without them. It decides no cap, only the order.
- **When it counts:** a turn only counts while its query is still pending: queued, or running with its claim
  current. The share-out ignores that of a query with its cancellation requested or running with an expired claim
  (its process died), and deletes that of an already closed query. `finish`, cancellation and `failAbandoned`
  also delete it, in their transaction.
- **If the process dies with the row written:** the query is still `queued` and another call takes it and
  renews it. If it was `running`, its claim expires at 60 s (`HEARTBEAT_LEASE_MS`) and from then on it holds
  nothing; `failAbandoned` closes it and takes the row with it. If nobody works the queue, the row expires at 2
  minutes. In no case is a place left reserved forever.
- **The invariant:** a turn row cannot outlive its pending query. `query_job.expires_at`
  is only set on closing and is born null, so `removeExpired` only deletes closed queries, whose turn has already
  gone. Deleting the person reaches `query_slot` through `query_person_lock` (cascade); deleting the connection
  reaches both tables. A test holds both cascades.

## How whoever waits sees it, and in what order the place is yielded

> **Second round:** whoever waits no longer sees a seat for each pending long query: they see at most
> one, that of the signal's active one, and only if it is of their connection and holds (`signalSeats`). The share-out
> (`planSeats`, P4 (a) and the caps) does not change. What is said of "how many places a turn holds" holds for that
> single seat.

The share-out step already read all the `waiting` rows of the connection. The turn rows go into the same
function (`planSeats`) as one more seat, with the same rules of task 24: of the seats that
can take a place (the connection has a place; its person is under their cap and under the connection's cap minus 1;
if it is background, under half), those of whoever holds fewer places of their
person in the connection go first, and if tied, the one that arrived first. A seat that cannot take it slows down
nobody. Turn rows do not count for `QUERY_QUEUE_MAX` or for `QUERY_QUEUE_PER_PERSON`: a
long query does not eat up the direct queue.

**How many places a turn holds (the rule that rules):** N seats of long queries ahead hold
at most N places, and whoever waits takes the N+1. The place is taken by whoever has fewer than `free` (cap minus
what is running) seats with a place ahead. Since the review, a seat only counts if it can still
take its place when those ahead take theirs (`seated`: see "Changes from the review"). Before, only the first one took it: with two free places and one turn
ahead, an absent long query left the whole connection empty until its next attempt.

**An order decision the plan did not fix (proposal):** within a tie, the seats of the
same person that go ahead count as places they already occupy. With the task 24 rule alone ("fewer
running places of their person"), a person with four pending long queries would have the four
first seats and the other people would wait behind; now they are interleaved (A1, B1, A2, A3). It is the
same idea of "turns between people" that `claim` already uses, applied to the share-out of places. It changes the order
of the direct queue only when a person waits with several queries at once.

## The wake-up

> **Second round:** the figure below was the first round's and the review showed it did not hold.
> What happens now: a single query per family holds, and the next opportunity attempts it
> first. On serverless, at most one task call (60 s with the platform's scheduler,
> 20 s with that of `deploy/`); without calls, the signal expires 2 minutes after its last renewal and
> from then on nothing holds. In server mode, what it takes for a runner to start; with all 8 busy,
> until the first one finishes (the wake-up stays pending and is not lost). `run_after` is no longer brought
> forward when a place is freed: the active one is attempted first even if its `run_after` has not arrived.
> If the call that took it is cut before asking for its place, the place stays held until
> its claim expires (60 s). If writing the signal for the request of a foreground query fails, a
> granted refresh can hold one more call (the exception of "The request and the signal"). See
> "Second round", "The two answers" and "What is assumed".

Whoever waits in the direct queue takes the place as soon as it is yielded, but a turn row does not look: the place
stays empty until its query looks again. So as not to depend on the 3 s or on the minute:

- **When a place is freed** (`Slot.release`, `finish`, `failAbandoned`, after committing), `run_after` of
  the queries of that connection that have their turn written is brought forward. It goes through the database: it also
  wakes another instance.
- **In server mode**, besides, `kickQueryJobs` is called (the mechanism that already starts a runner
  of its own when a query is asked for, bounded by `MAX_LOCAL_RUNS`). The runner makes a single claim.
- **How long a place can stay empty, in numbers** (the review showed that the serverless figure does not
  hold: see "Changes from the review", serious design one not fixed)**:** in server mode, what it takes for the
  runner to start (the statement of `release` and one claim: milliseconds, with the machine loaded tens); if the 8
  local runners (`MAX_LOCAL_RUNS`) are busy, until one finishes. On serverless there is nobody to
  run after answering: until the next task call, **60 s** with the platform's period
  and **20 s** with that of `deploy/`. Those 60 s are twice `QUERY_QUEUE_WAIT_SECONDS` (30 s):
  a person waiting in the direct queue can use up their wait while a place stays held for
  a long query that nobody attempted. By the rule above it is at most N places, and only while the
  long query is older and eligible. Since `run_after` was already brought forward, that call takes it without
  waiting the 3 s.

## Which one is attempted first

Today there are two orders: that of the share-out (fewer places per person, then arrival) and that of the claim
(turns between people and last claim). If the claim is not the query the share-out chose, the attempt
comes out without a place and the place stays held for a query nobody attempted (with K > 9 queries without
a place, or with the single claim of the wake-up). The rule: **the queries that have a place waiting for them are
attempted first, in the order of the share-out.**

`electedTurns` asks the share-out itself (the same `planSeats` that decides the place: there are no two
orders that can disagree): for each connection with written turns, the long queries that are
among the first `free` seats. `claim` takes them first, without changing their order among themselves (turns
between people and last claim): the single-claim runner runs the chosen one, and with K > 9 the chosen one
is not left behind those that have no place. **Limits of the hint:** it is read without locks (the real
decision is taken by each query's step); it looks at at most 25 connections per call, those of the oldest turn;
and it does not know about other instances that have already changed something at this instant. If the really chosen one is another, the
attempt comes out `waiting` and the call goes on with the next candidate.

## The task call: "one whole query per call" changes (ADR 0034)

Before: each call took one whole query (`WHOLE_RUNS_PER_TICK`), and if it did not find a place, that was
the call's run. Now:

- A call **runs** at most `maxWhole` whole queries (one, from the factory), but an **attempt without
  a place** in its connection does not count as that run: the call goes on with the next candidate, in the
  order of the turns, until one runs, there are no more, or the attempts reach `JOBS_PER_TICK`. The
  attempts also count the sources with jobs. No attempt waits for a place inside the call:
  it only asks for it and leaves its row ("there is no waiting inside the call" is kept).
- As many as are left to run are taken at once (the concurrency of `maxWhole` does not change), and those that
  find no place are replaced with the following ones.
- **Refreshes have their own attempt:** while none runs, one attempt stays reserved for
  them (if `JOBS_PER_TICK` allows it). If a foreground one ran, refreshes wait for the next
  call (ADR 0111). A chosen one, foreground or refresh, goes before everything.
- Sources with jobs are taken separately and at once, as today; with a single attempt in total (the wake-up
  runner), the whole ones go first.
- With more than 9 queries without a place, each call attempts those that have gone longest without being attempted (last
  claim): all get their attempt in `ceil(K / 9)` calls.

## The order of the locks (the condition that rules)

There are three writes on `query_slot` that did not go through the share-out before: the row on asking, the renewal and
the closing. The rule: every path takes **person → connection → query → place**, and whoever does not need one
skips it without changing the order of the others.

| Path                                              | What it takes, in order                                                                                                                |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Share-out step (`acquireSlot`)                    | person (`for no key update`) → connection (`for no key update`) → [with `turn`: the query, before deleting anything] → place rows      |
| Ask for a long query                              | person (the lock of the per-person cap) → new query and new turn row                                                                   |
| Ask for a refresh                                 | person (`lockPerson`) → connection (`for no key update`) → new query and new turn row                                                  |
| Renew what is there                               | only `update` of the expiry with `for update … skip locked`: it checks no keys, takes neither person nor connection, never waits a row |
| Write what was missing                            | person → connection → the query with `for share … skip locked` (it looks again that it is still pending) → the new row                 |
| Close a query (`finish`, cancel, `failAbandoned`) | the query → its place row                                                                                                              |

- **The foreign key does not collide.** The `insert` of a turn row checks the keys towards the person
  (`query_person_lock`) and towards the connection, which take `for key share`. The person's lock and the
  connection's are `for no key update`, which does not collide with `key share`. A test shows it with the real lock
  modes, and another shows that someone else's `for update` (the mode that does collide) slows down the insert:
  the test is sensitive.
- **The refresh takes person before connection** (before it took only the connection). With a new person,
  whose person row another step creates at once, the reverse order was a deadlock (the refresh with the
  connection waiting for the person's row; the other step with the person waiting for the connection). A test
  with the database and two transactions provokes it; with the reverse order it goes red.
- **Query → place:** `finish` takes the query and then deletes the place row (which is the same row
  as the turn). The step, on taking the place with `turn`, first notes `slot_id` in the query (`onTaken`) and
  then touches the place row. If it were the other way round, a simultaneous closing and step would wait for
  each other. A test runs them at once, 30 times, without 40P01. The place row is written with `insert … on
  conflict do update`: if the closing deleted it between reading it and now, it is written again and the place
  is really taken, and whoever runs the query releases it on finishing (`finish`, as always).
- **The step with a turn takes its query before deleting place rows** (review): the cleanup of what has
  expired deletes place rows, turns too, and without that lock the step deleted them before asking for its
  query. See "Changes from the review".
- **No lock waited too long reaches anyone as another error.** The renewal and the writing of
  what was missing count their waited locks and move on to the next call; the share-out step
  is retried within the deadline.
- **`lock_timeout` decides nothing:** no rule above depends on one deadline expiring before
  another.

## What is assumed, and what happens if it fails

- **Whoever works the queue looks at least once a minute** (the scheduler's minimum period). If the
  task call is slower than the TTL of 2 minutes, the turn expires between two looks and during that time
  whoever waits in the direct queue can get ahead of it. On returning, `renewTurns` rewrites it with its
  usual arrival time, so the order is recovered. It only affects the order, never a cap.
- **The hint of `electedTurns` is a hint.** If it fails, the query is attempted all the same in its turn; the worst
  is an empty place until the next call (the figure above).
- **A turn holds a place even if its query is in a connection that another instance governs with another
  cap.** The strictest cap of the places in use rules (ADR 0114).
- None of this loses or corrupts data: the turn row only orders; each step checks the
  caps again with its locks.

## What changes in main's tests

- `query-jobs.test.ts`: the support `ownerlessSlots` (places no query has noted) also takes a query's
  turn row, which carries its number, as belonging to the query. No check was loosened: before there
  were no written turns.
- `query-load.test.ts`, the limit on the position of the last light query (P4): **it changes, and it is a
  decision not fixed by the plan**. With main's code the last of the 19 light ones started in
  position 20, exactly, in 40 of 40 runs, because the start order was the claim order, without looking at
  places. With this fix, the place that is freed goes first to whoever holds fewer of their places in the
  connection (the same rule as the direct queue), so the person with the 20 queries always holds 1
  of the 4 places and the 19 share out the other 3: the last one ends up at 19 + ⌈19 / 3⌉ = 26. Measured in 40
  runs: 24 (10 times), 25 (23) and 26 (7). The old limit (20 + the 6 workers = 26) was
  right at the tail of that distribution and gave 27 in one run of 20. The new one follows from the rule
  (`19 + ⌈19 / (maxConcurrent − 1)⌉ + workers` = 32) and not from what was measured. By order of arrival the
  position would be 39, and the test goes red (tested: without the turn in either the share-out or the claim, 39 > 32).
  It is a looser limit than before, and for a reason: before, the claim order was measured and now that of
  places. If pure turn order is preferred (the person with the 20 only once per round),
  `planSeats` has to change and not the limit: proposal, not asked for.
- Main's tests on my code (`query-jobs.test.ts`, `query-load.test.ts` and
  `query-slots-person.test.ts`, with main's version of each and of `e2e/carga/instance.ts`): 93 of 95
  pass; **2** fail, both of "closing the query and releasing its place go together" ("si soltar el
  lugar falla…" and "si acortar el lugar falla…"). Both use `ownerlessSlots`, and the cause is a single one:
  main's support takes as ownerless every `query_slot` row that no query has in `slot_id`,
  and since this fix a query's turn row (its `id` is the query's) is its own. It is a
  support that changes, not a check that is loosened: each test still requires that nothing be left without
  an owner.

## For the tasks that follow

- **The place held on serverless** (up to 60 s) can exceed `QUERY_QUEUE_WAIT_SECONDS`. If an
  installation feels it, the fix is a scheduler with a shorter period or a wake-up of the
  platform's own; today the ADR says so and does not close it.
- **`electedTurns` looks at at most 25 connections per call.** With many full connections at once it would have
  to be raised or rotated.
- **The measurements of ADR 0034** (how many long queries fit in the scheduler before starving
  the heartbeat, and the cost of looking at places with the queue much fuller than 16) are still not
  done.
- **The cost of ordering by turns** (`claim`, the "last claim" subquery per candidate) is still not
  measured with tens of thousands of rows.

## Changes from the review

Reviewed by Fable 5.2, high effort, on 23-Nov-2026, on the tip `8f00b1e`. Review PR:
another change. **Verdict: it does not pass without serious ones.** Five serious ones: three fixed here, each with a
test that goes red without its fix, and two that go back to the orchestrator (one of design, another with its
proposal). Another pending item has no comments: the conditions of the two rounds are those brought by the
review's assignment.

### Serious, of the phase, of design, not fixed: turns hold places the call is not going to use

**Note of 27-Dec-2026:** it was answered in the «Second round», further down. What follows describes how it was then.

`planSeats` holds one place for each long query seat that can take it, up to all the free ones
(`query-slots.ts`, `seated`). But the task call runs a single whole query, in the whole
installation, and stops there (`query-jobs.ts:1380`, `if (ran > 0) break`); and a refresh only runs if
no foreground one ran. On serverless nobody runs between one call and another. Result: the direct
queue of a connection stays closed with the connection empty, and whoever asks receives `connection_busy` on
using up their wait (`QUERY_QUEUE_WAIT_SECONDS`, 30 s). In main it does not happen (run: with main's code,
in the first case and in the third of the table the direct queue gets in on every call): there is no turn
row.

The reproductions count task calls, not time, and are run on the already fixed code
of this review (the script goes in the review PR; it is not merged):

| Case                                                                                                                                                                                                        | What happens                                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Empty connection with cap 4, eight people with one long query each (serverless)                                                                                                                             | Nobody gets in through the direct queue until call 5, with 0 running. That is 5 minutes with the one-minute scheduler                                         |
| The same in server mode                                                                                                                                                                                     | The eight run without any task call: it does not happen                                                                                                       |
| Connection X with cap 1 with a pending refresh; to another connection a long foreground query arrives per call                                                                                              | In 10 calls the refresh does not run and nobody gets into X through the direct queue. No bound while they keep arriving                                       |
| 25 connections with an old turn that cannot take a place (its person is at their cap) and a new query with a place per call; connection 26, with cap 1 and empty, with a long query older than the new ones | In 12 calls that of 26 does not run and nobody gets into 26 through the direct queue. No bound: `electedTurns` looks at 25 connections and 26 is never chosen |

- **What it breaks.** P4 of ADR 0114 ("other connections are never affected"): long queries of one
  connection close the direct queue of another. P5: what does fit is rejected. P8 ("neither of the two sides
  stays without running forever"): with sustained arrivals, the direct queue of that connection does not run.
  It loses no data and opens no access.
- **The figure of "The wake-up" does not reproduce.** It said "until the next task call, 60 s" and "at
  most N places". It is N places for as many calls as queries it has ahead in the queue of the whole
  installation, and without a bound in the last two cases. `docs/installation.md` is corrected.
- **A refresh not running while a foreground one runs per call already happened in main** (ADR
  0111). What is new is that that refresh, without running, holds the place.
- **Why it was not fixed here.** It comes from three conditions approved together: all pending ones have
  their row renewed, N rows hold N places, and the call goes on only "until one runs". Any
  way out changes one, and the orchestrator decides that.
- **The restriction that rules:** the places the turns hold cannot be more than the queries
  the next call is going to run.
- **Options (proposal):**
  - **A. The call runs all those that have a place waiting for them** (up to `JOBS_PER_TICK`), whether
    foreground or refreshes. It changes "until one runs" (ADR 0034, `WHOLE_RUNS_PER_TICK`) and "refreshes
    wait if a foreground one ran" (ADR 0111). It leaves this ADR's figure true: an
    empty place lasts at most one call. Cost: several whole queries inside a serverless
    call, which is the measurement ADR 0034 left pending. Recommended if that measurement
    allows it.
  - **B. Only the queries the next call is going to run hold a place** (as many as `maxWhole`):
    the call, on finishing, leaves the next ones marked. It changes "N rows hold N places" and asks
    for a mark on the row (new column, with a migration) or for only the marked ones to have a current row
    (changes "it is renewed for all"). Empty places: at most `maxWhole` in the whole installation. Care
    must be taken that a marked one without a place does not slow down those of other connections.
  - **C. Leave it and write the true figure.** Not recommended: two cases have no bound.
  - In any: `electedTurns` without the fixed cap of 25 connections (or rotating them), and the local
    runner that finishes waking again (minor 1).
- The fix of `planSeats` below does not close this serious one: it bounds it in one case (the background in a
  connection with cap 2 or more).

### Serious, of the phase, fixed: a seat that could not take its place held it

`planSeats` looked at each seat's caps against what was running, and not against the seats ahead.
Four refreshes of four people held the four places of an empty connection with cap 4, where
the background runs at most two at once: nobody got in through the direct queue (breaks P8: the background
kept more than half). The same with the seats of a person over their cap or over the
cap minus 1.

- Fix: `planSeats` returns `seated`, the seats with a place waiting for them. It goes through the order and
  each seat that receives a place counts for the caps of those that come behind (the background half,
  the person's cap, the cap minus 1). One that could not take it holds nothing and does not slow down
  those behind. The step and `electedTurns` use it.
- **A change this fix brings, said without beating about the bush:** a person's seats also count
  for their own direct query. With the PR's code, a person with fewer pending long queries
  than free places got in through the direct queue; now, if their pending queries fill
  what they can occupy (the cap minus 1, or their per-person cap), they wait for theirs even if the
  connection is empty, and if their deadline runs out the reason is `person_busy` (before, `connection_busy`
  when they had four or more). The place that remains is for another person. On serverless this falls inside
  the serious design one above: whoever chooses the option has to look at it. It has its test.
- Tests (`query-slots-turns.test.ts`, "un asiento que no puede tomar su lugar no retiene ninguno"):
  five with the function alone and two with the database. Without the fix the two with the database go red, for what
  the code does ("no slot was given"); the five of the function alone go red because `seated` does not exist.

### Serious, of maintenance, fixed: the step touched place rows before its query

The table above says person → connection → query → place on all paths. The step with a turn
did not comply: it deleted the expired place rows of the connection (its own turn too) and then
asked for its query in `onTaken`. With the turn expired and another call closing that query
(`failAbandoned`: query → place), the two waited for each other. `40P01` did not come out only because
`lock_timeout` (250 ms) cut the step before `deadlock_timeout` (1 s): exactly what the sentence
"`lock_timeout` decides nothing" denies. Provoked: the closing waited for the step 250 ms.

- Fix: the step with a turn takes the lock on its query (`for no key update`) as soon as it has that of the
  connection, before deleting anything. From there on it waits for no query while it holds a place
  row. What happens with an already closed query does not change.
- Test: "con su turno vencido, el paso toma la consulta antes de borrar ninguna fila de lugar: quien
  la cierra no lo espera". Without the fix, red.

### Serious, of maintenance, fixed: two tests did not see the rule they say they look after

"Whoever is at their cap does not slow down the others" was broken on purpose (a seat at its cap that still
counts ahead) and two tests stayed green: `query-slots-person.test.ts`, "quien espera y su
persona está en su tope no frena a los que esperan detrás", and `query-slots-turns.test.ts`, "la fila de
una persona en su tope no retiene ningún lugar". Both left places to spare (four and two free),
and since this PR the place is taken by whoever is among the first free ones, not only the first. The PR claimed that
that breakage went red "through that test and another": only one of `electedTurns` saw it. Now both use
a connection with a single place, and go red with the rule broken.

### Serious, of maintenance, not fixed: the P4 limit of 32 depends on time

**Note of 27-Dec-2026:** closed afterwards: see «The P4 watcher», further down.

`query-load.test.ts`, the position of the last light query ≤ 19 + ⌈19/3⌉ + 6 = 32.

- **It is not a bound the rule assures.** The calculation assumes that a query of the person with the 20
  lasts the same as a light one. In the test they are all the same query, so the difference is
  set by the clock. With a copy of the rule in a simulation (it is not `planSeats`: it is the same rule
  written separately), the position is 26 with equal durations, 38 if those of the person with the 20 last a
  third and 39 if they last a tenth. Measured here with the PR's code: 25, 26 and 25.
- **It tells the good rule from some bad ones, not from all.** By arrival: red 2 of 2 (39). Without counting
  the seats ahead: red 2 of 2 (37 and 39). At random: red 1 of 2 (34 and 26). By person without looking at
  the connection: green 2 of 2 (24 and 25), because in that world the person with the 20 has everything in one
  connection.
- **Proposal, the check that does not depend on time:** a watcher in the database, like those of the
  caps. Each time a place becomes `running`, under the watcher's lock, it notes whether whoever
  receives it already had k places in that connection while there were waiting, with a possible place, as many seats of
  people with fewer than k as there were free places. The test asserts that this never happened. It holds with
  any duration. It should be done together with the serious design one, which is going to change the rule it measures.
- **Pure turns in `planSeats`?** With the same simulation: the position of the last light one is 20 with
  any duration (the check would stop depending on time), and the 19 light ones finish earlier
  (5 against 7 units with equal durations; 15 against 21 if those of the person with the 20 last a
  third). The person with the 20 finishes a bit later (12 against 11). But P4 (a), approved by the team,
  says "the one who holds fewer places of their person in that connection": pure turns is another promise. Opinion:
  it is better for the other people and for the test, and it is a decision of the team, not of a fix.

### What the PR left open, classified

- **The place held on serverless exceeds `QUERY_QUEUE_WAIT_SECONDS`.** It is the serious design one
  above, not "up to 60 s". By the letter it does not break "waits or `rate_limited` with its reason"; in substance it does:
  what fits is rejected.
- **`electedTurns` looks at 25 connections.** With 25 full connections and the 26th with a place, that of the 26th runs
  in call 3 (10 attempts per call) or in the 26th (the one-attempt runner): bounded. With
  chosen ones arriving nonstop, it never runs (table above): part of the serious design one.
- **The cost of `claim` and the figures of ADR 0034.** Still not measured; they were not measured here. Of
  maintenance. If option A is chosen, the measurement of ADR 0034 becomes a condition.

### Main's tests on the PR's code

With main's version of `query-jobs.test.ts`, `query-load.test.ts`, `query-slots-person.test.ts` and
`e2e/carga/instance.ts`: 93 of 95, as the PR says. The two of another change it names fail, on the line of
`ownerlessSlots`, because of the turn row. What they checked is still checked: with `failAbandoned`
broken so that it does not delete the turn of the query it closes, four tests go red, those two among
them. The 4 of `query-slots-person.test.ts` that did not assert: three go red with their rule broken; the
fourth did not (serious one above, fixed).

### The finished condition, checked

- **The two reproductions go red without the fix.** If whoever waits does not see the turns, "la
  reproducción de la revisión, al revés", "al pedirla, la consulta deja su turno escrito" and
  "nunca para siempre" go red. If the call does not attempt the chosen ones first, "un refresco de una
  conexión libre se toma aunque haya una consulta larga sin lugar en otra" goes red, with two others; with that and
  with the attempt without a place spending the call, five go red. None puts whoever waits to sleep by hand
  nor compares one deadline with another: they wake whoever waits with a warning from the test and wait for facts
  (this comes from reading).
- **"No long query or refresh stays without running forever with a full connection"**
  is met for the full connection. What is not met is the matter of the serious design one: the direct queue of
  another connection, or of the same one empty.
- **The load test 20 of 20:** below, in "What was run".

### Minor ones, for a maintenance issue

1. `query-jobs.ts:1406`, `kickQueryJobs`: with the 8 local runners busy the wake-up is
   discarded, and the runner that finishes wakes before discounting itself (`finish` runs inside it).
   The place stays held until the next task call, not "until one finishes". This comes from
   reading.
2. `query-jobs.ts:1524`: the `onTaken` of `work` never returns `false`. A query that another call
   closed between taking it and asking for a place takes the place all the same, as in main; main's test "un trabajo
   que la fuente lanzó para una consulta ya cerrada se detiene en la fuente" depends on that. The sentence
   "if the query is no longer pending, the place is not taken" is not what production does. Run.
3. `query-slots.ts:195` and `query-run-deps.ts:79`: each direct query that finishes now does an
   `update` of `query_job` (`wakeTurns`) and, in server mode, a whole call of `runQueryJobs`,
   even if there is no pending long query. Cost not measured. This comes from reading.
4. `query-slots.ts:170`, `wakeTurns`: it changes several rows of `query_job` in a statement without order; two
   at once on the same connection could wait for each other, and the error is swallowed. This comes from reading.
5. `query-jobs.ts:533`: `enqueue` without `maxJobsPerPerson` takes `lockPerson` without `lock_timeout`.
   Production always passes the cap; only the tests get there. This comes from reading.
6. `query-jobs.test.ts:1785`, `ownerlessSlots`: it takes as owned every row whose number is that of a
   query, even a closed one. The pending ones were enough. Run (the breakage is seen through other
   assertions).
7. `query-slots-turns.test.ts`, "con el cierre a medias, tomar el lugar espera a la consulta": if the
   probe does not see the step waiting before its 250 ms, it spins until the test's deadline. The new test
   of the review relaunches the attempt. This comes from reading.
8. `query-slots.ts:629`, `electedTurns`: three reads per connection, up to 75 per call, also on
   each wake-up of server mode. Cost not measured. This comes from reading.
9. `query-jobs.test.ts`, "un intento sin lugar no gasta la llamada: la consulta de otra conexión corre
   en la misma": it passes even if the attempt without a place does spend the call, because the query of the other
   connection is chosen and goes first. Another test looks after that rule ("con más consultas sin lugar que
   intentos por llamada, el refresco tiene su intento propio"). Run.

### What was run

All on my database (Postgres 5594), on the final code of this branch except where it says otherwise.

- **The whole load test, 20 times in a row with the machine loaded:** 20 of 20, 9 to 11 s each, in a single claim of the turn, with 8 load processes of my own besides what was running (system load from 12 to 35 on 12 cores). The 8 processes were stopped by their number and none was left.
- **The whole `@mixto/web` suite, inside the turn:** 114 files, 1805 tests green.
- **Main's tests on the PR's code** (`8f00b1e`): 93 of 95, the two of another change that the PR declares.
- **The reproductions of the serious design one** (table above), on the final code; those of the connection with cap 4 and that with cap 1, also on main's code, where the direct queue always gets in.
- **Defenses broken on purpose:**
  - the 4 of `query-slots-person.test.ts`: counting the expired place, counting the background for the person's cap and counting it in the queue go red; "whoever is at their cap counts ahead" did not (serious one fixed);
  - the share-out rule against the load test, two runs each: by arrival, red 2 of 2; without counting the seats ahead, red 2 of 2; at random, red 1 of 2; by person without looking at the connection, green 2 of 2;
  - the two halves of the task call fix: without the hint of the chosen ones, red 3; with the attempt without a place spending the call, red 1; both at once, red 5;
  - whoever waits does not see the turns: red 3, reproduction 1 among them;
  - `failAbandoned` without deleting the turn of the query it closes: red 4;
  - my three fixes, each without its change: red.
- **`pnpm lint`** (a note of info level in `apps/web/e2e/medir-vara.ts`, which comes from main), **`pnpm typecheck`** and **`pnpm check:agnostic`:** green.
- **I did not run** `pnpm build` or the walks: the local control runs them. I did not measure the cost of `claim` or the figures of ADR 0034.
- **Codex** did not review the tip or that of another change (state `failed`, the usage limit) and left no thread, open or closed.
- **A process stumble:** I launched the first batch of loads with the load processes running while it waited for the turn, and while it ran I touched the code with breakages on purpose. I stopped it by its number and do not count it: the 20 above are from a clean batch, with the tree untouched.

## Second round

Status: accepted, reviewed (see "Changes from the review of the second round", at the end). Built by
Opus 5.5, extra high effort, on 23-Nov-2026, on another change. It answers the serious design one of the review ("turns hold places the call is not going to
use") with option B, in the D3 form; the orchestrator approved both. What is marked as a proposal was not
asked for.

### The rule

**The places that long queries hold are never more than those that are going to run before the
next opportunity.** The next opportunity is the next task call or, in server mode,
a runner of the process. Both run a single whole query, so at most one
query per family (`whole`, `async`) holds a place in the whole installation: the signal's active one.

### The signal

- **Where:** `query_job_signal`, migration 0037, one row per family: `members` (the list), `granted`
  (the granted refreshes), `last_granted`, `version`, `written_at` and `renewed_at`. It replaces the turn
  rows per query of the first round.
- **The list:** the claim order is walked (that of `claim`: turns between people, foreground
  before refreshes) and one query per connection is left, the first whose person is not at their
  cap, up to the first one that has a place in its connection. Those ahead had no place when it was written.
  Since the review of this round, a background one without a place only represents the background of
  its connection, and the list can also carry the foreground one of that connection ("Changes from the
  review of the second round").
  At most `SIGNAL_CANDIDATES` = 1000 pending ones are looked at per write.
- **The active one:** the first of the list that is still pending and whose connection is not full (since the
  review of this round: that has a place by its connection, which for a background one also asks
  that the background half not be taken). Pending is
  queued, or taken by a call that is still asking for its place (`running`, without a place or a launched
  job and with a current claim): that one keeps holding until it has it. One that is no longer pending
  (it runs with its place, it closed, its cancellation was requested) cuts the list; a full one lets the
  next through (head of line: if the connection of one ahead frees up, it becomes the active one). The
  last one only counts if `last_granted` (whoever wrote it had its connection taken). Without validity there is no
  active one.
- **Who holds:** only the active one, in its connection, and only if it holds (D3, below). Whoever waits in the
  direct queue sees it as one more seat of `planSeats` (`signalSeats`), with its arrival and its caps.
- **Who writes it**, always with `writeSignal` and the row lock:
  - whoever runs (`refreshSignal`): the task call on starting, and the call or the runner as soon as
    it decided its attempts, with those that found no place in their connection (`attempted`). Only
    they renew the validity;
  - whoever asks for a long query, after committing it, in their own transaction and without the lock
    of their person (`requestSignal`; "The request and the signal", below). It changes the list (a foreground
    one that arrives goes before a refresh, ADR 0111), not the clock.
- **Closing or canceling does not write the signal.** A decision the plan did not fix (the proposal said it did):
  the one that is no longer pending cuts the list on reading it, so it stops holding at that moment without
  one more lock in the closing, and the next write takes it out.
- **The share-out step** reads the signal without a lock, in a single statement with what it needs of each
  query of the list and of its connection, and notes in `mixto.signal_seen` (local to its transaction) the
  versions it read.

### D3: when the active one holds

- **Foreground holds and is honored.** If the previous active one is foreground, is still pending and
  has a place, the new list only looks at those that went ahead of it and at it: whoever arrived later goes
  behind. If one ahead frees up, it becomes the active one. If the honored one no longer can (it runs, it
  closed, its connection filled up), the list is calculated again.
- **A refresh holds only if it is granted:** its connection was seen full while it was still in the
  list. Whoever writes grants it if they see it without a place, an attempt without a place by whoever runs, or the previous
  list if it was already granted and is still in it. A foreground query with a place that arrives
  ahead takes it out of the list, and with that it loses what was granted (if the write of that request fails,
  only on the next write: "The request and the signal", below). A refresh that goes behind another query
  of its connection is granted by the call that started that one: the call writes the signal with the
  connection full.
- **Why.** With the form approved before D3 (the active one always held), E3 was not met, measured:
  the call wrote the signal and the refresh became the active one with X free; the next foreground
  query only displaced it on arriving. If they arrived right before each call, X stayed
  closed almost all the time for a refresh that no call ran. The same happened to an already
  served person, put at the head, against new people.
- **Discarded:** D1 (the active one of any kind runs first and requests do not write) changed
  ADR 0111, which is the team's. D2 (refreshes never hold) breaks "no refresh stays without running
  forever with a full connection": with the direct queue always having people, the refresh never takes
  the place (the test "un refresco con su conexión llena y la cola directa siempre con gente…" goes
  red with D2).

### How the rule is met in each mode

- **Serverless:** at most one whole query and one of a source with jobs hold. The next call
  attempts the active one first (`claim` takes it before the claim order, even if its `run_after` has not
  arrived). "One whole query per call" (ADR 0034) and ADR 0111 do not change.
- **The active one goes first once per election.** Whoever runs notes, together with the active one they wrote,
  its `claimed_at` as they saw it (in microseconds, from the database). `claim` prefers it only if it is still
  the same. Taking it always changes it: each claim leaves `greatest(now(), claimed_at + 1 µs)`, strictly
  greater than the previous one, with the row under lock, and `claim` is the only one that writes it. So the
  equality is exact: it does not depend on two claims starting at different microseconds or on the clock
  not going back. An active one that was taken and found no place does not go first again in the
  following batches of the same call or on another instance, until another write chooses it again. The
  condition lives in the database and not in the call's memory, so it holds across instances.
- **Only the active one that holds for whoever reads is preferred** (`countedActive`): if the last of the list
  has no `last_granted`, whoever reads sees no active one and nobody keeps a place for it, so the call follows the
  turns. Preferring it put it ahead without the reason for the exception to P4.
- **Server mode:** the call that left an active one, if something ran, wakes another runner
  (`kickQueryJobs`). With the 8 runners busy (`MAX_LOCAL_RUNS`) a pending wake-up remains that
  the first one to finish attends, after discounting itself: it is not lost (closes minor 1 of the
  review). When a place is freed the runner is also woken (`afterSlotRelease`). Test:
  "con las ocho corredoras ocupadas, la primera que termina atiende el despertar pendiente aunque las
  otras siete sigan ocupadas". That of E1s with all eight busy did not see it: when all finished at once,
  each woke another on its own.

### The two answers

1. **The validity.** Only those that run renew (`SIGNAL_TTL_MS` = 2 minutes since the last
   renewal). While the calls run, an active one holds at most one call: the next one
   attempts it first. Without calls, the signal expires at 2 minutes and from then on nothing holds: the direct
   queue stays as in main. A request changes the list but not the clock: without anyone running the
   long query before the next opportunity, holding a place for it serves nobody. In server
   mode, the active one waits for the first free runner; if there is none and the wake-up is left
   unattended, for the scheduler's call: at most one call of 20 s with that of `deploy/`.
2. **Cap 1.** In a connection with a single place, the active one holds that place: because of it, whoever waits
   in the direct queue waits at most one call (then the long query runs and occupies the place
   like any other). If the period T of the calls exceeds `QUERY_QUEUE_WAIT_SECONDS` (30 s; the
   platform's scheduler is 60 s), whoever waits receives `connection_busy` with the connection
   empty before the call arrives. With a smaller T, the held time is added to what they already waited.
   **It stays open.**

### The crossing of two active ones

Whoever waits reads the signal and what it needs of the other connections of the list without a lock. If two steps
read an old state at once they can see two active ones (the one ahead freed up and the step of the one behind
has not seen it yet). What is read of other connections can only take holding away from one's own, never
add a wait that does not come from its own queue. Nobody gets in extra: quotas and caps are counted under the
connection's lock. It is corrected on the next look of whoever waits (test: "dos activas a la vez
(el cruce, ADR 0118)": it stays in look 1 and gets in on look 2).

### The exception to P4 of ADR 0114

- **Which sentence changes:** the last of P4, "the long query queue is taken by turns between people,
  not by arrival". From here on it says: _the long query queue is taken by turns between people, not
  by arrival, except the signal's active one, which goes first; a foreground one is honored, and whoever arrives
  later waits at most one call behind it._ P4 (a), P4 (b) and the other Ps do not change.
- **Why:** the active one is the only one that holds a place. If the next claim does not attempt it first,
  that place stays held for nothing (the head of line). If it is not honored, an already served person
  put at the head stays behind each new person who arrives before the call, with their place
  held (the matter of D3).
- **The bound:** one call. Test: "lo de primer plano se honra: la activa corre en la llamada
  siguiente aunque lleguen personas nuevas, que esperan a lo más una llamada": the active one runs in
  call 2, the direct queue of its connection stays closed at most one call, and each person who arrived
  finished before the call following theirs.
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
  connection, several, with the connection taken and in the order of the walk. `failAbandoned` writes the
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
  queue does not wait for the long query: the order is lost for a while, never a cap or a datum. The
  long query stays queued and runs when a call comes back.
- **The validity is measured with the database's clock** (`now()`), like the rest of `query_slot`.
- **The active one in progress holds while its claim lasts.** If the call that took it dies before asking for
  its place, the place stays held until the claim expires (`HEARTBEAT_LEASE_MS` = 60 s). From then on
  it no longer counts as pending, it cuts the list and nothing holds. The query is taken as interrupted like
  any expired claim without a launched job (`failAbandoned`). The worst is the direct queue of that
  connection closed for 60 s, never a cap or a datum.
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
- **The loose statements of the queue take the database's default level.** They are the return to the queue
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
- **The walks `consultas-largas` and `servir-y-refrescar`:** 11 of 11.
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
