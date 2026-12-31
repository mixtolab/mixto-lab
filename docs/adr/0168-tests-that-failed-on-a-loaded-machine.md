# 0168. The tests that failed by themselves on a loaded machine

Phase and task: Fix

Date: 2026-11-26. Status: accepted, reviewed. Fix (N3). Related: another change
([ADR 0158](0158-the-queue-deadline-only-stops-a-hang.md)), another change
([ADR 0153](0153-a-deadline-is-measured-with-the-clock-that-counts-it.md)) and
[ADR 0130](0130-those-waiting-receive-the-result-they-waited-for.md). It touches sensitive paths: tests
and, since the handover of train 638-666-672, a new option of the result cache (`waitClock`, in
`packages/platform/src/result-cache/`). It does not change `pnpm-lock.yaml` or migrations.

## Context

Six tests of main went red in the controls of PRs that did not touch them
(`gh issue view 642 --comments`). The first question was whether they had a common cause.

## No common cause was found

- **The wait for test connections** (ADR 0086) is done with a top-level `await` in a `setupFiles`
  (`packages/db/src/test-gate-setup.ts`): it ends before the file declares its tests, so it does not go
  into the 5 s of any of them.
- **The startup of the services**: the database of each file is created in `beforeAll` (30 s deadline)
  and Redis is already up.
- **The machine going to sleep** (`pmset -g log`) overlaps only the second control: it slept at
  12:01:43, 12:02:35 and 12:03:27, and "Pruebas" had started around 12:00:40
  (`pr-638-a2758a0.20261126-121746.log`). It does not overlap the control or the third one of another
  change (platform from 12:24:35 to about 12:25:51; the next sleep was at 12:31:15).

They are different causes. That is why no new rule is added: the tests a branch adds or changes already
run with the machine loaded, and wait lines are already flagged (ADR 0139).

## Each test, its cause and its fix

1. **`query-cache`, «esperar a otra petición cuenta en el tiempo de la consulta».** It slept 50 ms so
   that one request would win the claim, cut it at 800 ms against a 1000 ms source and required the
   other to finish before 1900 ms. Under load it measured the machine (2008.9 ms in the control).
   **Fix:** the order comes from facts (the first one reached the source; the second lost the claim), and
   the test moves `performance.now`, with which the engine counts the query's time. It asserts two exact
   things: whoever spends their whole limit waiting is cut without going to the source, and whoever takes
   the turn after waiting 4000 ms asks the source for `límite − 4000`.
2. **`security-events`, «cientos de intentos fallidos…».** It made 306 real logins within the 5 s. The
   caps that path touches are 10 per window, so from attempt 11 onward they all go through the same
   branch. **Fix:** 25 attempts, and the name stops saying "cientos" (hundreds): it is now «intentos
   fallidos muy por encima de los topes…». The production caps do not change. Likewise **«una rociada no
   tapa a los demás»** (250 logins; not in the issue, failed with 2): the global cap of 200 is filled by
   calling the service's log, and 10 real logins cross it.
3. **`security-events`, «una sola cuenta martillada…» (13 lines instead of 10). Not an app defect.**
   When Vitest cuts a test at deadline its loop keeps running. Test 2 kept logging in and writing to
   `lines`, a module-level list test 3 was already counting. **Fix:** each test opens its own log
   (`openLog`) with its own lines, clock and service, so a cut test cannot write into another's. **The
   slow-attacker doubt** went into the test: the product clock advances one second between attempts (49
   s, within the one-minute window) and the lines are the same. Caps are **per time window** (ADR 0122):
   slower-than-window attackers leave at most the caps in each. They bound log rate, not total over an
   attack's life.
4. **`result-cache-delivery`, «con una entrega que vive menos…», slow second instance.** It slept 30
   real ms per operation, so this test, with eight consecutive calculations, spent 3113 to 3345 ms of
   its 5000 (6 loaded runs). **Fix:** the instance lags 50 event loop turns per operation instead of 30
   ms. **Lost:** ADR 0130 kept that variant "so that a new pause always fails". With turns it no longer
   does. **Replacement:** a test reads the suite and requires its clock lines to be only declared ones:
   the `sleep` function, the five-calculation deadline line, a 60 ms window letting the forbidden thing
   happen, and a condition-wait turn (last two already in main). It reads that file's text: a wait
   elsewhere or named differently goes unseen; the gate flags those (ADR 0139).
5. **`query-jobs`, «con la conexión llena espera su turno…».** It compared `run_after`, set by Postgres
   as `now() + 3 s`, with the process `Date.now()` after reading the row: two clocks (ADR 0153 measured
   up to 102 ms skew, and Postgres here runs in a VM that computer sleep can set back), plus read
   latency. Which happened in the control is unknown. **Fix:** a test trigger records
   `run_after − now()` in the transaction that sets the query aside. It must equal `NO_SLOT_RETRY_MS`
   exactly, every time.
6. **`result-cache-delivery-redis`, «va a un archivo propio de la entrega…»: unexplained and
   untouched.** In the third control its file took 6.6 s, this test cut at 5 s; in the second, 1.8 s
   total. In 6 loaded runs the test took 52 to 142 ms. Left for a separate issue.

And a **seventh**, not in the issue, found while measuring this fix:

7. **`query-cache`, «sin la espera compartida serían veinte».** Twenty queries against the slow source
   in batches of 3 (the per-person connection share, ADR 0114), each with a 400 ms pause. Cut at 5 s in
   one loaded run. **Fix:** it uses the source without the pause, and a barrier proves concurrency: the
   first pass only once the source holds as many as `personShareOnConnection` allows. **It has the least
   margin:** 137 ms unloaded, 900 to 4473 ms in Vitest over 10 loaded runs (setup included, which does
   not count toward the deadline). **Not considered solved:** it passed all 10 with less headroom than
   the others, and where the remaining time goes was not measured. The twenty queries genuinely pass
   through the slot queue; raising the connection cap in the test was not done.

## A cut test leaves nothing running

A test Vitest cuts at deadline **does not run its `finally`**, but does run `onTestFinished` (checked
with a temporary two-test file: after the cut only `onTestFinished` had run). Hence:

- test 1's fake clock and test 5's trigger are removed in `onTestFinished`;
- tests 1 and 7, which leave requests waiting on things only they release, release them when finishing
  and **wait for them to end** (`drainedAtEnd`). Without this, cutting 1 failed the next test ("expected
  1 to be +0": the heir request was writing to the cache it counts), and cutting 7 made «un solo lugar»
  count 21 queries. With it, 1 cut at 10, 20 and 35 ms and 7 cut at 40 and 90 ms fail alone: the other
  50 in the file pass.

## What was measured

All under gate load (`arrancarCarga`, one process per core, `sysctl -n hw.ncpu` = 12), one `lockf` per
run. Runs at low priority (`ps -o nice=` = 10), the copy's Postgres capped at 2 CPUs
(`docker inspect -f '{{.HostConfig.NanoCpus}}'` = 2000000000). Scripts in "How to repeat it".

**Before** (main's code):

| Tests                       | Runs | Red                                  |
| --------------------------- | ---- | ------------------------------------ |
| 2, 3 and «una rociada»      | 7    | 4 of 7, all three together each time |
| 1                           | 7    | 0 of 7                               |
| 4 (3113 to 3345 ms of 5000) | 6    | 0 of 6                               |
| 5 (283 to 1761 ms)          | 6    | 0 of 6                               |
| 6 (52 to 142 ms)            | 6    | 0 of 6                               |

The first series, planned as 10, was stopped at 7 after one hour, mostly lock waiting.

Provoked without load:

- Test 3, cutting test 2 at 150, 250 and 400 ms: **3 fails 3 of 3**; untouched, it passes. With the fix,
  cutting 2 at 15, 30 and 60 ms, **3 passes 3 of 3**.
- Test 5 with a 3100 ms pause before the assertion: red with the control's message. With the fix, green.

Tests 1 and 4 did not reproduce in these series: their failure is known from the control log and code
only.

**After: 10 of 10 green**, each run covering the whole files of the five fixed tests and of test 6 (170
web and 105 platform tests). Vitest's per-test time, setup included:

| Test           | 10 runs under load | Green |
| -------------- | ------------------ | ----- |
| 1              | 485 to 2142 ms     | 10    |
| 2              | 460 to 2399 ms     | 10    |
| 3              | 856 to 2054 ms     | 10    |
| «una rociada»  | 117 to 666 ms      | 10    |
| 4              | 634 to 1075 ms     | 10    |
| 5              | 300 to 988 ms      | 10    |
| 7              | 900 to 4473 ms     | 10    |
| the guard of 4 | 6 to 19 ms         | 10    |
| 6 (untouched)  | 47 to 200 ms       | 10    |

That series ran before moving cleanups to `onTestFinished` and adding `drainedAtEnd`, which change
end-of-test behavior, so **it was repeated on the final-code commit** (`400ba1ea`): **10 of 10 green**,
the same 170 and 105 tests per run. Vitest reported: 1, 274 to 2292 ms; 2, 323 to 1952; 3, 365 to 1955;
«una rociada», 200 to 1216; 4, 585 to 915; 5, 225 to 1680; 7, 722 to 3913; 6, 40 to 92. Runs 1 to 5 used
one `lockf` each; the background task was killed at 2 hours, the machine sleeping at times and run 6
still waiting for the lock. Runs 6 to 10 ran together outside the session (`seis-a-diez.sh`).

**The gate** (ADR 0119) ran twice on `60e52b02`, before the cleanup changes, at load 40 to 44 (`uptime`;
40.94 when the second began). Both: main's tests pass against the branch, the 4 touched files pass under
load and no leftovers remain. Both gave **red in "P"** for 5 s cuts in tests this fix does not change:
three in the first (`query-cache`, `query-jobs`, `password-reset`) and **five others** in the second
(`query-cache-stale`, `query-jobs-access`, `session-lifecycle`). The class is wider than this fix and
went to **another change**. Local checks run it on the final commit.

**An earlier series does not count.** Test 4's guard went red in all 9 finished runs: added without
running it, it omitted the two waits the suite already had. That series surfaced test 7. Its run 7
exited 143 (SIGTERM) with an empty log, noted in another change, not counted. The table's series is 10
new runs.

## Each one goes red if what it guards is broken

Each mutation applied alone, uncommitted.

| Test      | Mutation                                                           | Result                               |
| --------- | ------------------------------------------------------------------ | ------------------------------------ |
| 1         | `serveFromCache` counts from taking the turn, not from waiting     | `[10000]` instead of `[6000]`        |
| 1         | The cache does not cut a caller who spent their deadline waiting   | red (does not finish)                |
| 2         | No cap per subject                                                 | 30 lines instead of 15               |
| 3         | No cap per subject                                                 | 40 instead of 1                      |
| 3         | Each block counts as a new subject                                 | 40 instead of 1                      |
| 3         | A 10 s window instead of one minute (visible to the slow attacker) | 4 instead of 1                       |
| «rociada» | No global cap                                                      | 205 instead of 200                   |
| 4         | The delivery lives 60 s even when 1 ms is requested                | red in its four variants             |
| 5         | A slotless query is set aside 1 s instead of 3                     | `[1000]` instead of `[3000]`         |
| 7         | A "no cache" policy still uses the cache                           | red (does not finish)                |
| guard     | Two suite waits missing from the list                              | red (the series that does not count) |

Test 5's earlier assertion (`run_after > Date.now()`) would have passed that last mutation if the read
took under 1 s.

## What is assumed

- **That tests fit within Vitest's 5 s like any other.** No deadline was raised; each test's
  self-inflicted cost was removed. On a machine too slow even so, they go red; with test 3 owning its
  state, a cut test no longer changes others' results in `security-events`. They still share the
  database.
- **In test 1 the engine clock is frozen but timers are real.** The real deadlines left armed are 6000
  ms or more, longer than the test's.

## For the tasks that follow

- **"P" keeps cutting database tests at 5 s on a saturated machine**, different ones each time. Look at
  them together, measuring where a cut one spends its time (queries, setup, CPU wait), before fixing
  them one by one.
- Test 7's mutation and "the cache does not cut" go red by deadline, not assertion, which ADR 0130
  avoided in `crowd`. One way for 7: the barrier also opens if a request loses a `qflight/` claim, and
  the query count tells the rest.
- **A team decision, if wanted:** log caps are per window. Attempts slower than the window leave one
  line each. That is ADR 0122's design, not a defect.
- **Proposals of this fix** (not requested): the guard closing the list of clock waits, filling «una
  rociada»'s cap through the log, test 2's new name and `drainedAtEnd`.
- In `query-cache`, «la fuente recibe exactamente una consulta…» requires the twenty to finish within
  2500 ms. It has not failed: 636 to 1317 ms in the table's 10 runs. If it fails under load it is
  redundant: other assertions already prove a single query.
- Tests do not compare database-written times with `Date.now()`: the database computes.
- What a test reads to assert (lines, counters, clock) is its own, not the module's. Other files still
  have module-level lists, where a cut test can taint the next. Not reviewed.
- In the same delivery suite, «con un plazo de espera de cinco cálculos» measured a real deadline (200
  ms calculation, 1000 ms wait). It failed under load in train 638-666-672 and the prescribed fix was
  applied: see "The red of train 638-666-672".
- A short test deadline (`operationMs`, `fileOperationMs`) applies to every operation of the instance.
  If a test wants only one to exceed it, route the others to a cache answering without the event loop
  (in-memory), and assert via `onError` that only the intended one failed (round 3, "The third…"). Other
  short-deadline tests in the suite were not reviewed.

## How to repeat it

Scripts and logs are outside the repo, in `~/.mixto/relevos/642/`: `serie.sh` (before, 1 to 3),
`otras.sh` (before, 4 to 6), `final.sh` (after), `forzado.sh` and `forzar.py` (carry-over), `rojo5.sh`,
`mutar.py` with `mutaciones*.sh`, `post*.sh` (cuts) and `compuerta*.log`. They contain the paths of the
copy they ran in.

Load: a script calling `scripts/compuerta/carga.mjs`'s `arrancarCarga`, running the command and stopping
it. Under it, per run, with `lockf -k ~/.mixto/ci-local.turno`:

```sh
(cd apps/web && pnpm exec vitest run src/server/auth/security-events.test.ts src/server/query-cache.test.ts src/server/query-jobs.test.ts --reporter=verbose --expect.requireAssertions=true --allowOnly=false --retry=0)
(cd packages/platform && pnpm exec vitest run src/result-cache/result-cache-delivery --reporter=verbose --expect.requireAssertions=true --allowOnly=false --retry=0)
```

Before fixing, the series for 1, 2 and 3 ran `query-cache.test.ts` and `security-events.test.ts`; for 4,
5 and 6, the whole delivery suite, and 5 alone with `-t`.

## Changes from the review

Reviewed by: Opus 5.5, high effort (26-Nov-2026), on `cf2f0ebf`.

**One serious finding: test 1 stopped watching the engine's own cut.** In main the turn heir was cut by
`executeQuery`'s timer (`packages/query/src/execute.ts`), set to their remaining time: the slow source
does not cut itself, and the test required the timeout error with `max: 1500`. The new test only checks
what the engine asks of the connector (`heir.asked`), and the heir finishes fine. Two mutations show it,
separately: timer using the whole limit instead of the remainder, and error reporting the remainder
instead of the limit. **With both, the PR's test 1 stays green and main's goes red.** No other test
covered it: `execute.test.ts` tested the connector receiving the remainder and the no-time case, not the
timer with time already spent.

**Fix:** a test in `packages/query/src/execute.test.ts`, «con tiempo ya gastado, el motor corta en lo
que queda aunque el conector no se corte solo…». A connector that never delivers or listens to the
signal, fake timers: at 999 ms of 1000 it is open, at 1000 cut with `max: 5000`. Both mutations go red
by assertion in 5 ms. It lives there, not in test 1, since the engine cut is a real timer: in test 1 it
could only go red by deadline. Test 1 still guards that the wait reaches the engine as `elapsedMs`.

**The rest was checked and holds** (mutations on `cf2f0ebf`, one at a time, whole file):

- Test 1 goes red if the wait stops counting (`fromSource(waiting)`) or the connector receives the whole
  limit. With "the cache does not cut" it is cut by deadline (5055 ms) and **the other 50 pass**:
  `drainedAtEnd` also holds against a cut after moving the clock.
- Tests 2, 3 and «una rociada» go red without a per-subject cap, without a global cap, with a 10 s
  window, with the log on the real clock, with each block as a new subject and with the subject lacking
  the address. If the service stops passing the address, the file's first test catches it.
- **The 13 lines were not the app's.** With main's file, cutting test 2 at 250 ms fails test 3. With the
  PR's, cut at 30 ms, 3 passes. In the control, 2 was cut in the same run.
- Test 5 goes red if set aside 1 s and if nothing is set aside. Test 4 goes red in delivery-using
  variants if the delivery lives 60 s, and the guard goes red on a new suite pause. Test 7 goes red, by
  deadline, if "no cache" uses the cache.

**Measurement.** All seven, whole files, 10 times under gate load with one lock for the series, on
`cf2f0ebf`, at `nice` 15, the copy's Postgres uncapped. One-minute load average 38 to 110, above the
builder's (40 to 44). **8 of 10 green**. **Six of seven passed 10 of 10**. Test 7 was cut once, run 3,
load 89: 6415 ms. Its ten times ran 1748 to 6415 ms; the others stayed under 2863 ms. Also, two tests
this PR does not change, already named in "For the tasks that follow", failed once each: «la fuente
recibe exactamente una consulta» (2538 ms against its cap of 2500) and «con un plazo de espera de cinco
cálculos» in Postgres.

**The red in "P".** «veinte peticiones iguales ocupan un solo lugar» and «si dos llamadas recogen el
mismo trabajo» are in files the PR touches. The first uses the slow source once plus the cache, nothing
the PR changed; the second was not read. Neither failed in the series: up to 2229 and 2494 ms. Earlier
control logs (`~/.mixto/ci-local/`) show no cuts. Left to another change.

**The `reloj` declaration of `query-cache.test.ts` does not hold.** With a constant seed
(`let queryClock = 1_000_000_000;`) the file's 51 tests pass, so the clock line was avoidable. Left as a
minor finding: it does not change what the test proves.

**A cut test 7 does not falsify the PR's measurement.** The done condition names the issue body's three
(1, 2 and 3). Those, plus 4 and 5, passed 10 of 10 here too, under more load than the builder's. The PR
already called 7 unsolved. Nor is it a patch where a robust fix fit: its own pause is gone, leaving
twenty real queries through the slot queue with their database. It belongs to another change's class,
cause unknown. The idea in "For the tasks that follow" (opening the barrier on a lost claim) changes how
its mutation goes red, not how long it takes.

## The red of train 638-666-672

Date: 2026-11-27. The train's gate (`~/.mixto/ci-local/tren-638-666-672-7080307.log`, "Motivos del
rojo") cut two tests under load, in files this PR changes. Both measured the machine; neither is an app
defect.

**«con un plazo de espera de cinco cálculos, ninguna falla por tiempo»** (delivery suite, Postgres).
Twenty requests wait on a real 200 ms calculation under a real 1000 ms deadline. Each deadline starts on
arrival, and the calculation does not finish until the others are waiting on it (`crowd`): the time for
the burst to get waiting counts within that deadline. Under load that exceeds 800 ms and nearly all are
cut (19 of 20 in the train and in run 7 of the "before" series). **Fix:** the result cache accepts the
clock for `waitMs` (`waitClock`, default `performance.now`, ADR 0153's monotonic clock). In that test
each calculation advances it 200 ms. Burst wait no longer spends deadline, and without delivery it still
always fails: five consecutive calculations exhaust it. **A new test** in `result-cache.test.ts` pins
the option: 1 ms short of the deadline, the waiter waits three more turns; at the deadline, gives up in
the following turns. It counts lost claims, not milliseconds. Real-deadline tests with the default clock
remain («quien espera tiene su plazo…», «quien espera y se va…»).

**«muchas consultas enteras en espera no dejan sin turno a las de una fuente que lanza trabajos»**
(`query-jobs.test.ts`). No stalled wait: temporary timings under load (one-minute average 8 to 15, three
runs) showed the 25 requests taking 475, 555 and 621 ms (12 to 114 ms each) and the claiming call 67 to
86 ms. Requests are nearly all the time, growing evenly with load: the whole test measured 533 to 5332
ms in "before". **Fix:** one query is requested via the app and copied 24 times in one insert. Each copy
is sealed individually: what runs is sealed with workspace and query (`sealContext`, now exported to
avoid repeating the rule), and a copy with another's seal fails as `unreadable_request`. Still 25, more
than one call's jobs (`JOBS_PER_TICK`, 10), as the test requires.

**Seen while building the copies:** `run_after` loses microseconds through a `Date`, so a copy from the
read row queues ahead of the original. Harmless here (copies can run), but a test copying queue rows and
expecting order must set times itself.

**The two of "P" that the review left, in another change.** Their causes differ from these:

- «la fuente recibe exactamente una consulta…» requires twenty full queries within 2500 real ms. Not an
  injectable app deadline: it is what twenty take with their database. It did not fail in "before"
  (whole test 1270 to 3469 ms with setup). What it guards (the nineteen not waiting longer than needed)
  is real time; replacing it with a count needs choosing which count, not done.
- Test 7, «sin la espera compartida serían veinte», goes through the slot queue, polling every 25 to 250
  ms (`acquireSlot`), in batches of three. In "before" it measured 1266 to 3939 ms, no failures.
  `runQuery` does not allow injecting that wait. Where its time goes was not measured.

### What was measured in the handover

With `~/.mixto/relevos/642/tren.sh <etiqueta> 1 10 [copia]`: the PR's five changed test files, whole,
one vitest per package with packages in parallel, as K2 runs them; gate load (`arrancarCarga`), one
`lockf` per run. Logs in `~/.mixto/relevos/642/tren-*.log`, summary in `tren-*.txt`.

| Series                               | Runs | Load average (1 min) | Red                                                     |
| ------------------------------------ | ---- | -------------------- | ------------------------------------------------------- |
| "before" (`f27eadf0`, separate copy) | 10   | 5.9 to 72.8          | 1: «cinco cálculos» in Postgres, 19 of 20 rejected      |
| "after" (`95f9138b`)                 | 10   | 2.9 to 57.0          | 1: «una entrega que tarda más que su plazo…», see below |

In "before", «muchas consultas enteras» did not fail: 533 to 5332 ms; in "after", 149 to 1242 ms. «cinco
cálculos» in Postgres: 497 to 1202 ms "before", 311 to 1455 ms "after".

**Each goes red if what it guards breaks** (`~/.mixto/relevos/642/mut.sh`, logs in `mut.txt` and
`mut2.txt`; mutations one at a time, undone after):

- No delivery (`readDelivery` returns nothing): «cinco cálculos» goes red in all three variants by
  assertion, 14 rejected, in 214 to 366 ms.
- With main's `result-cache.ts` (without `waitClock`): the new test goes red by assertion
  (`expected 'esperando' to be 'tiempo'`) in 86 ms. «cinco cálculos» passes on that code: a guard of
  existing delivery behavior, declared.
- Job-source claiming without its family filter (`familyFilter` returns nothing for `async`): «muchas
  consultas enteras» goes red by assertion (`claimed: 10`) in 131 ms.

In "after", runs 7 to 10 were redone: at 02:00:25 Docker killed the copy's Postgres for lack of memory
(`docker inspect -f '{{.State.OOMKilled}}' mixto-pg-arreglo-642` = `true`, exit 137), as in another
change on 26-Nov, and those runs exited `ECONNREFUSED` running nothing. Their logs are in
`~/.mixto/relevos/642/sin-base/`.

**A third test of the suite failed in "after"** (run 4, cut at 5 s): «una entrega que tarda más que su
plazo en escribirse y llega después se borra al llegar», in Postgres. It did not fail in "before". Fixed
in round 3 (below).

### The third: the delivery that takes longer than its deadline (round 3)

Date: 2026-11-27. The test builds an instance with `operationMs: 50` and holds the delivery write until
after `serve`: that write always exceeds the deadline, on purpose. But the deadline applies to **all**
instance operations, and the others went to the real adapter.

**What was measured** (a temporary diagnostic with the same setup, recording `onError` and per-operation
durations; copy at `~/.mixto/relevos/642/zz-diag-642.test.ts.txt`, and
`~/.mixto/relevos/642/diag.sh <vueltas>` runs it under gate load alongside the `apps/web` and
`packages/query` suites, like K2):

- Unloaded, 30 of 30 turns take the expected path: only delivery fails, it arrives and is deleted within
  100 ms.
- Under load, across three series (200, 300 and 400 turns, load 16 to 30; the 200 one with an earlier
  script, without the other suites), claim never exceeded 50 ms (0 of 900), but **claim release did**:
  in the 400 series 51 to 65 ms in 8 turns, 5 counted as failed (`release_failed`). Another instance
  operation exceeds the deadline under load, as assumed; it does not hang the test.
- **What hangs it:** with claim delayed 60 ms (`DIAG_SLOW_CLAIM=60`), 5 of 5 turns give `claim_failed`.
  The request computes uncoordinated, **without delivery**, and the test waits forever for `landed`
  until vitest's 5 s cut, with no assertion. That is run 4's signature (`Test timed out in 5000ms`, 5073
  ms vs 243 to 321 ms in other runs).
- A second possible hang: if late deletion fails the app silences it (`.catch(() => undefined)`) and the
  test polled capped at `Date.now() + 5000`, equal to vitest's cut: also a hang.
- **Which operation exceeded the deadline in run 4 was not recorded.** Claim is the only measured
  hanging path, but it was never seen over 50 ms unforced.

**`waitClock` is not involved:** the request wins the claim first try, and `waitClock` is read once, at
start, never for time remaining (spy: 20 of 20 turns, one read). The test body was unchanged too.
Failing in "after" but not "before" (1 of 10 vs 0 of 10) does not show the change made it more fragile.

**Fix (test only):** only delivery (write, delete, check) goes to the real adapter. Claim, reads and
release go to an in-memory test cache that answers without the event loop: `withDeadline` clears its
timer before it can expire, however loaded the machine. The 50 ms deadline remains a pause that always
expires for the held delivery, not a race. The Postgres variant still tests its own: the late write
arrives and is deleted in Postgres. And the test fails by assertion, not by hanging:

- After `serve` it asserts the only recorded failure was `result_cache.delivery_failed`: if the scenario
  did not happen, red with the list of failures.
- Instead of 10 ms polling, the wrapper records each delivery deletion. One event loop turn after the
  write arrives, deletion is already requested (its triggers are all microtasks); the test asserts it,
  awaits the operation and checks the entry is gone.
- `await sleep(10);` leaves the suite's closed list of clock waits (`result-cache-delivery.test.ts`).

The app is unchanged. The alternative was injecting the deadline function into `createResultCache` like
`waitClock`: another seam in a sensitive path for a test-construction problem.

**Each mutation, with `~/.mixto/relevos/642/mut-tercera.sh`** (log in `mut-tercera.log`):

- Without late deletion in `deliver`: red by assertion in all three variants
  (`expected [] to deeply equal [ Array(1) ]`). With the earlier test the same mutation hung.
- With every Postgres adapter operation 60 ms slower (over the deadline): the new test passes (255 ms),
  the earlier one (`869806f5`) is cut at 5 s (`Test timed out in 5000ms`). This test discriminates the
  fix: with such a low natural rate, 10 of 10 would mostly pass without it.

**The series, with the fix** (`~/.mixto/relevos/642/tren.sh ronda3 1 10`, on `784f2b36`, the PR's five
test files under gate load, like K2; logs in `~/.mixto/relevos/642/ronda3-*.log`, summary in
`ronda3.txt`): **10 of 10 green**, at load 2.6 to 46.4. In Postgres, «una entrega que tarda más que su
plazo…» measured 93 to 220 ms, «cinco cálculos» 403 to 1044 ms and «muchas consultas enteras» 184 to
1565 ms.
