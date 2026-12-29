# 0168. The tests that failed by themselves on a loaded machine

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
   fallidos muy por encima de los topes…». The production caps do not change.
   The same in **«una rociada no tapa a los demás»** (250 logins; it was not in the issue and it fell
   along with 2): the global cap of 200 is filled by calling the log the service uses, and 10 real
   logins cross it.
3. **`security-events`, «una sola cuenta martillada…» (13 lines instead of 10). It is not a defect of
   the app.** When Vitest cuts a test by deadline it does not stop its loop. Test 2 kept logging in and
   writing to `lines`, a list of the module that 3 was already counting. **Fix:** each test opens its own
   log (`openLog`): lines, clock and service are its own, and a cut test has no way to write into
   another's. **The doubt about the slow attacker** went into the test: between one attempt and the next
   the product's clock advances one second (49 s, within the one-minute window) and the lines are the
   same. The caps are **per time window** (ADR 0122): whoever goes slower than the window leaves at most
   their caps in each one. What they bound is the rate of the log, not the total over the life of an
   attack.
4. **`result-cache-delivery`, «con una entrega que vive menos…», slow second instance.** The second
   instance slept 30 real ms on each operation, and this test, with eight calculations in a row, spent
   between 3113 and 3345 ms of its 5000 that way (6 runs under load). **Fix:** the instance falls 50
   event loop turns behind per operation, not 30 ms.
   **What is lost:** ADR 0130 left that variant "so that a new pause always fails". With turns it no
   longer happens. **What replaces it:** a test reads the suite and requires that its lines with a clock
   be only the declared ones: the `sleep` function, the deadline line of five calculations, a 60 ms
   window so that what must not happen can happen, and the turn of a wait on a condition (the last two
   were already in main). It looks at the text of that file: a wait written in another file, or with
   another name, is not seen by it; the gate flags that one (ADR 0139).
5. **`query-jobs`, «con la conexión llena espera su turno…».** It compared `run_after`, which Postgres
   sets with `now() + 3 s`, with the process's `Date.now()`, after reading the row. These are two clocks
   (ADR 0153 measured up to 102 ms of difference, and here Postgres runs in a virtual machine that the
   computer's sleep can set behind), and it also counted however long the read took. It is not known
   which of the two happened in the control. **Fix:** a trigger of the test records `run_after − now()`
   in the same transaction that sets the query aside. It has to be exactly `NO_SLOT_RETRY_MS`, every
   time.
6. **`result-cache-delivery-redis`, «va a un archivo propio de la entrega…»: unexplained and
   untouched.** In the third control its file took 6.6 s with that test cut at 5 s; in the second one,
   1.8 s in all. In 6 runs under load the test took from 52 to 142 ms. It is left for a separate issue.

And a **seventh**, which was not in the issue and appeared while measuring this fix:

7. **`query-cache`, «sin la espera compartida serían veinte».** Twenty queries against the slow source:
   in batches of 3, which is what the connection allows one person (ADR 0114), with a 400 ms pause each.
   It was cut at 5 s in a run under load. **Fix:** it uses the source without the pause, and a barrier
   proves that they run at the same time: the first ones do not get through until there are in the source
   as many as `personShareOnConnection` allows. **It is the one left with the least margin:** without
   load it takes 137 ms, and in the 10 runs under load Vitest reported it between 900 and 4473 ms (with
   the setup included, which does not count toward the deadline). **It is not considered solved:** it
   passed all 10, with less headroom than the others, and what the remaining time goes into was not
   measured. The twenty queries really go through the slot queue; raising the connection's cap in the
   test was not done.

## A cut test leaves nothing running

A test that Vitest cuts by deadline **does not get its `finally` run**, and `onTestFinished` does run
(checked with a temporary file with two tests: after the cut, only `onTestFinished` had run). That is
why:

- the fake clock of 1 and the trigger of 5 are removed in `onTestFinished`;
- 1 and 7, which leave requests waiting for something only they release, release them on finishing and
  **wait for them to end** (`drainedAtEnd`). Without this, with 1 cut the next test failed ("expected 1
  to be +0": the heir request was storing in the cache that test counts), and with 7 cut, «un solo
  lugar» counted 21 queries. With this, 1 cut at 10, 20 and 35 ms and 7 cut at 40 and 90 ms fail alone:
  the other 50 in the file pass.

## What was measured

Everything with the gate's load (`arrancarCarga`, one process per core, `sysctl -n hw.ncpu` = 12), one
`lockf` per run. The runs went at low priority (`ps -o nice=` = 10) and the copy's Postgres with a cap
of 2 CPUs (`docker inspect -f '{{.HostConfig.NanoCpus}}'` = 2000000000). The scripts are in "How to
repeat it".

**Before** (main's code):

| Tests                       | Runs | Red                                   |
| --------------------------- | ---- | ------------------------------------- |
| 2, 3 and «una rociada»      | 7    | 4 of 7, the three together every time |
| 1                           | 7    | 0 of 7                                |
| 4 (3113 to 3345 ms of 5000) | 6    | 0 of 6                                |
| 5 (283 to 1761 ms)          | 6    | 0 of 6                                |
| 6 (52 to 142 ms)            | 6    | 0 of 6                                |

The first series was going to be of 10 and was cut at 7 on reaching one hour, almost all of it waiting
for a turn.

Provoked without load:

- Test 3, cutting 2 at 150, 250 and 400 ms: **3 falls 3 out of 3**; touching nothing, it passes. With
  the fix, cutting 2 at 15, 30 and 60 ms, **3 passes 3 out of 3**.
- Test 5, with a 3100 ms pause before the assertion: red with the same message as in the control. With
  the fix, the same pause gives green.

Tests 1 and 4 were not reproduced in these series: what is known about their failure is the control's
log and what the code says.

**After: 10 of 10 green**, the whole files of the five fixed ones and of 6 in each run (170 web tests and
105 platform tests). What Vitest reported for each one, setup included:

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

That series ran before moving the cleanups to `onTestFinished` and adding `drainedAtEnd`, which change
what happens when a test ends, so **it was repeated on the commit with the final code** (`400ba1ea`):
**10 of 10 green**, the same 170 and 105 tests per run. There Vitest reported 1 from 274 to 2292 ms, 2
from 323 to 1952, 3 from 365 to 1955, «una rociada» from 200 to 1216, 4 from 585 to 915, 5 from 225 to
1680, 7 from 722 to 3913 and 6 from 40 to 92. Runs 1 to 5 went out with one `lockf` each; the background
task was cut at 2 hours, with the machine asleep at times and run 6 waiting for a turn without having
started. Runs 6 to 10 ran together outside the session (`seis-a-diez.sh`).

**The gate** (ADR 0119) ran twice on `60e52b02`, before the cleanup changes, with the machine's load at
40 to 44 (`uptime`; when the second began, 40.94). In both, main's tests pass against the branch, the 4
touched files pass under load and no leftovers remain. Both gave **red in "P"** for tests cut at 5 s
that this fix does not change: three in the first (from `query-cache`, `query-jobs` and
`password-reset`) and **another five** in the second (from `query-cache-stale`, `query-jobs-access` and
`session-lifecycle`). The class is wider than this fix and went to **another change**. The local control
runs it on the final commit.

**An earlier series does not count.** In it the guard of 4 went red in the 9 runs that finished: it was
added without running it and did not list the two waits the suite already had. That series is the one
that showed 7. Its run 7 exited with 143 (SIGTERM) with an empty log; it was noted in another change and
is not counted. The series in the table is 10 new runs.

## Each one goes red if what it guards is broken

Each mutation was applied alone, without a commit.

| Test      | Mutation                                                                     | Result                               |
| --------- | ---------------------------------------------------------------------------- | ------------------------------------ |
| 1         | `serveFromCache` counts from when the turn is taken, not from when one waits | `[10000]` instead of `[6000]`        |
| 1         | The cache does not cut whoever spent their deadline waiting                  | red (does not finish)                |
| 2         | No cap per subject                                                           | 30 lines instead of 15               |
| 3         | No cap per subject                                                           | 40 instead of 1                      |
| 3         | Each block counts as another subject                                         | 40 instead of 1                      |
| 3         | A 10 s window instead of one minute (the slow attacker sees it)              | 4 instead of 1                       |
| «rociada» | No global cap                                                                | 205 instead of 200                   |
| 4         | The delivery lives 60 s even if 1 ms is asked for                            | red in its four variants             |
| 5         | A query without a slot is set aside 1 s instead of 3                         | `[1000]` instead of `[3000]`         |
| 7         | A "no cache" policy goes through the cache anyway                            | red (does not finish)                |
| guard     | Two waits of the suite missing from the list                                 | red (the series that does not count) |

The earlier assertion of 5 (`run_after > Date.now()`) would have passed with the last one if
the read arrived in under 1 s.

## What is assumed

- **That the test keeps fitting within Vitest's 5 s, like any other.** No deadline was raised. What was
  removed is what each one was adding on its own. If a machine were so slow that they did not fit
  anyway, they would go red; with 3 having its own state, a cut test no longer changes the result of the
  others in `security-events`. They still share the database.
- **In 1, the engine's clock stands still, but the timers are real.** The real deadlines that stay armed
  are of 6000 ms or more, longer than the test's.

## For the tasks that follow

- **"P" keeps cutting tests with a database at 5 s with the machine saturated**, different ones each
  time. It is not about one test: it is worth looking at them together, measuring where one of the cut
  ones spends its time (queries, setup, waiting for CPU), before going on fixing them one by one.
- The mutations of 7 and that of "the cache does not cut" go red by deadline, not by what they assert,
  which is what ADR 0130 avoided in `crowd`. A way for 7: have the barrier also open if a request loses
  a `qflight/` claim, and let the query count tell the rest.
- **The team's decision, if it wants it:** the log's caps are per window. Whoever tries more slowly than
  the window leaves one line per attempt. It is the design of ADR 0122, not a defect.
- **Proposals of this fix** (the plan did not ask for them): the guard that closes the list of waits
  with a clock, filling the cap of «una rociada» by calling the log, the new name of 2 and
  `drainedAtEnd`.
- In `query-cache`, «la fuente recibe exactamente una consulta…» requires the twenty to finish in under
  2500 ms. It has not failed: in the 10 runs of the table it measured from 636 to 1317 ms. If it fails
  under load, it is superfluous: the other assertions already say that there was a single query.
- A test does not compare a time the database wrote with `Date.now()`: the database does the
  calculation.
- What a test reads to assert (lines, counters, clock) is its own, not the module's. There remain other
  files with module-level lists; in them a cut test can taint the next one. They were not reviewed.
- In the same delivery suite, «con un plazo de espera de cinco cálculos» measured a real deadline (200
  ms of calculation, 1000 ms of waiting). It failed under load in train 638-666-672 and what this said
  was done: see "The red of train 638-666-672".
- A short test deadline (`operationMs`, `fileOperationMs`) applies to all the operations of the
  instance. If the test wants only one to pass it, the others go to a cache that answers without the
  event loop (the memory one), and the test asserts with `onError` that only the intended one failed
  (round 3, "The third…"). There are others in the suite with short deadlines that were not reviewed.

## How to repeat it

The scripts and their logs are outside the repo, in `~/.mixto/relevos/642/`: `serie.sh` (before, 1 to
3), `otras.sh` (before, 4 to 6), `final.sh` (after), `forzado.sh` and `forzar.py` (the carry-over),
`rojo5.sh`, `mutar.py` with `mutaciones*.sh`, `post*.sh` (the cuts) and `compuerta*.log`. They contain
paths of the copy in which they were run.

The load: a script that calls `arrancarCarga` of `scripts/compuerta/carga.mjs`, runs the command and
stops it. Under it, per run and with `lockf -k ~/.mixto/ci-local.turno`:

```sh
(cd apps/web && pnpm exec vitest run src/server/auth/security-events.test.ts src/server/query-cache.test.ts src/server/query-jobs.test.ts --reporter=verbose --expect.requireAssertions=true --allowOnly=false --retry=0)
(cd packages/platform && pnpm exec vitest run src/result-cache/result-cache-delivery --reporter=verbose --expect.requireAssertions=true --allowOnly=false --retry=0)
```

Before fixing, the series of 1, 2 and 3 ran the two files `query-cache.test.ts` and
`security-events.test.ts`; that of 4, 5 and 6, the whole delivery suite and 5 alone with `-t`.

## Changes from the review

Reviewed by: Opus 5.5, high effort (26-Nov-2026), on `cf2f0ebf`.

**One serious: 1 stopped watching the engine's own cut.** In main, whoever inherited the turn was cut by
the timer of `executeQuery` (`packages/query/src/execute.ts`), set with what they had left: the slow
source does not cut itself, and the test required the timeout error with `max: 1500`. The new test only
looks at what the engine asks of the connector (`heir.asked`), and the heir finishes fine. Two mutations
show it, each on its own: having the timer use the whole limit instead of what is left, and having the
error say what was left instead of the limit. **With both, the PR's 1 stays green and main's 1 goes
red.** No other test looked at it: `execute.test.ts` tested that the connector receives what is left and
the case with no time, but not the timer with time already spent.

**Fix:** a test in `packages/query/src/execute.test.ts`, «con tiempo ya gastado, el motor corta en lo
que queda aunque el conector no se corte solo…». It uses a connector that never delivers or listens to
the signal, and fake timers: at 999 ms of 1000 it is still open, and on reaching 1000 it is cut with
`max: 5000`. Both mutations go red by assertion, in 5 ms. It goes there, and not in 1, because the
engine's cut is a real timer: in 1 it would only go red by deadline. Test 1 still guards that the wait
reaches the engine as `elapsedMs`.

**The rest was checked and holds** (mutations on `cf2f0ebf`, each on its own, with the whole file):

- 1 goes red if the wait stops counting (`fromSource(waiting)`) or if the connector receives the whole
  limit. With "the cache does not cut" it is cut by deadline (5055 ms) and **the other 50 in the file
  pass**: `drainedAtEnd` also holds against a cut after moving the clock.
- 2, 3 and «una rociada» go red without a cap per subject, without a global cap, with a 10 s window,
  with the log on the real clock, with each block as another subject and with the subject without the
  address. If the service stops passing the address, the first test of the file stops it.
- **The 13 lines were not the app's.** With main's file, cutting 2 at 250 ms makes 3 fall. With the
  PR's, cut at 30 ms, 3 passes. In the control 2 was cut in the same run.
- 5 goes red if it is set aside 1 s and also if nothing is set aside. 4 goes red in the variants that
  use the delivery if it lives 60 s, and the guard goes red with a new pause in the suite. 7 goes red,
  by deadline, if "no cache" goes through the cache.

**The measure.** The seven, with their whole files, 10 times with the gate's load and a single turn for
the series, on `cf2f0ebf`. The priority was `nice` 15 and the copy's Postgres had no CPU cap. The load
average of the last minute was between 38 and 110, more than in the builder's series (40 to 44). **8 of
10 came out green**. Of the seven, **six passed 10 of 10**. Test 7 was cut once, in run 3, at load 89:
6415 ms. Its ten times ran from 1748 to 6415 ms; the others did not exceed 2863 ms. Also, two tests that
this PR does not change and that "For the tasks that follow" already named fell once each: «la fuente
recibe exactamente una consulta» (2538 ms against its cap of 2500) and «con un plazo de espera de cinco
cálculos» in Postgres.

**The red in "P".** «veinte peticiones iguales ocupan un solo lugar» and «si dos llamadas recogen el
mismo trabajo» are in files the PR touches. The first uses the slow source once and the cache, nothing
of what the PR changed; the second was not read. In the series they did not fall: they measured up to
2229 and 2494 ms. In the logs of earlier controls (`~/.mixto/ci-local/`) they do not appear cut. They
are left in another change.

**The `reloj` declaration of `query-cache.test.ts` does not hold.** With a constant seed
(`let queryClock = 1_000_000_000;`), the 51 tests of the file pass, so the line with a clock could have
been avoided. It stays as a minor item for the review: it does not change what the test proves.

**A cut 7 does not make the PR's measure false.** The done condition names the three in the body of the
issue (1, 2 and 3). Those, plus 4 and 5, passed 10 of 10 also in this series, with more load than the
builder's. The PR already gave 7 as not solved. Nor is it a patch where the robust solution would have
fit: its own pause is gone, and what remains are twenty real queries going through the slot queue, with
their database. It belongs to the class of another change, whose cause is not known. The way that "For
the tasks that follow" names (opening the barrier on losing a claim) changes how its mutation goes red,
not how long it takes.

## The red of train 638-666-672

Date: 2026-11-27. The train's gate (`~/.mixto/ci-local/tren-638-666-672-7080307.log`, "Motivos del
rojo") cut under load two tests of files this PR changes. Both measured the machine; neither is a defect
of the app.

**«con un plazo de espera de cinco cálculos, ninguna falla por tiempo»** (delivery suite, on Postgres).
Twenty requests wait for a real 200 ms calculation with a real 1000 ms deadline. Each one's deadline
starts on arrival, and the calculation does not finish until the others are already waiting for it
(`crowd`): the time the burst takes to be waiting counts within that deadline. With the machine loaded
that goes over 800 ms and almost all are cut (19 of 20 in the train and in run 7 of the "before"
series). **Fix:** the result cache receives the clock it counts `waitMs` with (`waitClock`, by default
`performance.now`, the monotonic clock of ADR 0153). In that test the calculation moves it: 200 ms each.
The burst's wait no longer spends deadline, and without the delivery it still always fails: five
calculations in a row exhaust the deadline. **A new test** in `result-cache.test.ts` pins the option:
with the clock 1 ms short of the deadline, whoever waits keeps waiting three more turns; with the clock
at the deadline, they give up in the following turns. It counts lost claims, not milliseconds. The tests
that measure the real deadline with the default clock are still there («quien espera tiene su plazo…»,
«quien espera y se va…»).

**«muchas consultas enteras en espera no dejan sin turno a las de una fuente que lanza trabajos»**
(`query-jobs.test.ts`). There is no stopped wait: with temporary timings in the test, under load (load
average of the last minute from 8 to 15, three runs), the 25 requests took 475, 555 and 621 ms (each
from 12 to 114 ms) and the call that takes them, 67 to 86 ms. The requests are almost everything, and
they grow evenly with the load: in the "before" series the whole test measured from 533 to 5332 ms.
**Fix:** one query is asked for through the app and copied 24 times in a single insert. Each copy is
sealed for itself: what is run is sealed with the workspace and the query (`sealContext`, which is now
exported so as not to repeat the rule), and a copy with another's seal fails as `unreadable_request`.
They are still 25, more than the jobs of one call (`JOBS_PER_TICK`, 10), and the test requires it.

**Seen while building the copies:** `run_after` loses the microseconds on passing through a `Date`, so a
copy made with the row that was read ends up before the original in the queue. Here it does not matter
(the copies can be run), but a test that copies queue rows and expects an order has to set the times
itself.

**The two of "P" that the review left, in another change.** They do not have the same cause as these:

- «la fuente recibe exactamente una consulta…» requires twenty whole queries to finish in under 2500
  real ms. It is not a deadline of the app that can be injected: it is what the twenty take with their
  database. In the "before" series it did not fall (the whole test measured from 1270 to 3469 ms, with
  the setup). What it guards (that the nineteen do not wait more than needed) is real time; changing it
  for a count requires deciding which count says it, and that was not done.
- Test 7, «sin la espera compartida serían veinte», goes through the slot queue, which looks again every
  25 to 250 ms (`acquireSlot`), in batches of three. In the "before" series it measured from 1266 to
  3939 ms and did not fall. `runQuery` does not let that wait be injected. Where its time goes was not
  measured.

### What was measured in the handover

With `~/.mixto/relevos/642/tren.sh <etiqueta> 1 10 [copia]`: the five test files the PR changes, whole,
one vitest per package and the packages at the same time, as K2 runs them; the gate's load
(`arrancarCarga`) and one `lockf` per run. The logs are in `~/.mixto/relevos/642/tren-*.log` and the
summary in `tren-*.txt`.

| Series                               | Runs | Load average (1 min) | Red                                                     |
| ------------------------------------ | ---- | -------------------- | ------------------------------------------------------- |
| "before" (`f27eadf0`, separate copy) | 10   | 5.9 to 72.8          | 1: «cinco cálculos» in Postgres, 19 of 20 rejected      |
| "after" (`95f9138b`)                 | 10   | 2.9 to 57.0          | 1: «una entrega que tarda más que su plazo…», see below |

In "before", «muchas consultas enteras» did not fall: it measured from 533 to 5332 ms; in "after", from
149 to 1242 ms.
«cinco cálculos» in Postgres measured from 497 to 1202 ms in "before" and from 311 to 1455 ms in
"after".

**Each one goes red if what it guards is broken** (`~/.mixto/relevos/642/mut.sh`, logs in `mut.txt` and
`mut2.txt`; each mutation alone, undone on finishing):

- Without delivery (`readDelivery` returns nothing): «cinco cálculos» goes red in all three variants, by
  assertion, 14 rejected, in 214 to 366 ms.
- With main's `result-cache.ts` (without `waitClock`): the new test goes red by assertion
  (`expected 'esperando' to be 'tiempo'`) in 86 ms. «cinco cálculos» passes with that code: it is a
  guard of what the delivery already did, and it is declared.
- The taking of the sources with jobs without its family filter (`familyFilter` returns nothing for
  `async`): «muchas consultas enteras» goes red by assertion (`claimed: 10`) in 131 ms.

In "after", runs 7 to 10 were repeated: at 02:00:25 Docker terminated the copy's Postgres for lack of
memory (`docker inspect -f '{{.State.OOMKilled}}' mixto-pg-arreglo-642` = `true`, exit 137), as on 26-Nov
in another change, and those runs exited with `ECONNREFUSED` without running anything. Their logs are in
`~/.mixto/relevos/642/sin-base/`.

**A third one of the same suite fell in "after"** (run 4, cut at 5 s): «una entrega que tarda más que su
plazo en escribirse y llega después se borra al llegar», in Postgres. In "before" it did not fall. It was
fixed in round 3 (below).

### The third: the delivery that takes longer than its deadline (round 3)

Date: 2026-11-27. The test builds an instance with `operationMs: 50` and holds back the delivery write
until after `serve`: that write always passes the deadline, on purpose. But the deadline applies to
**all** the operations of the instance, and the others went to the real adapter.

**What was measured** (a temporary diagnostic with the same setup, `onError` recorded and the duration of
each operation; its copy is `~/.mixto/relevos/642/zz-diag-642.test.ts.txt`, and
`~/.mixto/relevos/642/diag.sh <vueltas>` runs it with the gate's load and, at the same time, the suites
of `apps/web` and `packages/query`, like K2):

- Without load, 30 of 30 turns follow the expected path: only the delivery fails, it arrives and is
  deleted in under 100 ms.
- Under load, adding up the three series (200, 300 and 400 turns, load average from 16 to 30; the one of
  200, with an earlier version of the script, without the other suites at the same time), the claim never
  went over 50 ms (0 of 900), but **releasing the claim did**: in the series of 400 it took from 51 to
  65 ms in 8 turns, and in 5 of them it counted as failed (`release_failed`). Another operation of the
  instance passes the deadline under load, as was assumed; that one does not hang the test.
- **What hangs it:** with the claim delayed 60 ms (`DIAG_SLOW_CLAIM=60`), 5 of 5 turns give
  `claim_failed`. The request computes without coordinating, **without a delivery**, and the test waits
  forever for `landed`, until vitest's cut at 5 s, without an assertion. It is the signature of run 4
  (`Test timed out in 5000ms`, 5073 ms, against 243 to 321 ms for that test in the other runs).
- There was a second possible hang: if the late deletion fails, the app silences it
  (`.catch(() => undefined)`) and the test polled with a cap of `Date.now() + 5000`, equal to vitest's
  cut: it also came out as a hang.
- **Which operation passed the deadline in run 4 was not recorded.** The claim is the only measured path
  that hangs the test, but it was not seen to go over 50 ms without forcing it.

**`waitClock` did not touch it:** in this case the request wins the claim on the first try, and
`waitClock` is read only once, at the start; never to count what is left (with a spy, 20 of 20 turns
give one read). The body of the test had not changed either. That it fell in "after" and not in "before"
(1 of 10 against 0 of 10) does not show that the change made it more fragile.

**Fix (only in the test):** only the delivery (writing it, deleting it and looking at it) goes to the real
adapter. The claim, the reads and the release go to an in-memory cache of the test, which answers without
going through the event loop: `withDeadline` clears its timer before it can expire, however loaded the
machine is. The 50 ms deadline remains as a pause that always expires for the held delivery, not as a
race. The Postgres variant still tests its own thing: the late write arrives and is deleted in Postgres.
And the test fails by assertion, not by hanging:

- After `serve` it asserts that the only recorded failure was `result_cache.delivery_failed`: if the
  scenario did not happen, it goes red with the list of what failed.
- Instead of polling every 10 ms, the wrapper records each deletion of the delivery. One event loop turn
  after the write arrives, the deletion has already been requested (everything that launches it is
  microtasks); the test asserts it, waits for that operation and checks that the entry is not there.
- `await sleep(10);` leaves the closed list of waits with a clock of the suite
  (`result-cache-delivery.test.ts`).

The app was not changed. The other way was for `createResultCache` to receive the deadline function, as it
receives `waitClock`: another seam in a sensitive path, for a problem that lay in how the test built its
instance.

**Each mutation, with `~/.mixto/relevos/642/mut-tercera.sh`** (log in `mut-tercera.log`):

- Without the late deletion in `deliver`: red by assertion in its three variants (`expected [] to deeply
  equal [ Array(1) ]`). With the earlier test, the same mutation came out as a hang.
- With each operation of the Postgres adapter 60 ms slower (more than the deadline): the new test passes
  (255 ms) and the earlier one (`869806f5`) is cut at 5 s (`Test timed out in 5000ms`). It is the test
  that separates the fix: with such a low natural rate, 10 of 10 without the fix would come out most of
  the time.

**The series, with the fix** (`~/.mixto/relevos/642/tren.sh ronda3 1 10`, on `784f2b36`, the five test
files of the PR with the gate's load, like K2; logs in `~/.mixto/relevos/642/ronda3-*.log`, summary in
`ronda3.txt`): **10 of 10 green**, with a load average from 2.6 to 46.4. In Postgres, «una entrega que
tarda más que su plazo…» measured from 93 to 220 ms, «cinco cálculos» from 403 to 1044 ms and «muchas
consultas enteras» from 184 to 1565 ms.
