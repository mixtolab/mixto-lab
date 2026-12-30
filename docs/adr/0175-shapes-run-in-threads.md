# 0175. Shapes run in separate threads

Phase and task: Fix

Date: 2026-11-26. Status: accepted, reviewed. Fix, serious one of maintenance that the
review of task 6 found (ADR 0160, "Changes from the review"). What is marked as a proposal was not
asked for by the issue.

## Context

A shape that `validatePage` accepts, with the factory caps (100,000 rows, less than 50 MiB),
left the process between 3.8 and 4.8 s without serving anyone: neither another request nor a timer. Three
shapes in a row reached 9.4 s. Giving back the turn between shapes does not fix it, because inside
a shape nothing is served. A row cap of the shape's own would be a patch: with the factory
caps one already reaches almost 4 s.

## What was decided

**1. The shape runs outside the thread of the process.** `runShapedQuery` sends the result of the dataset
and the shapes to a thread (`worker_threads`) and receives one part per shape. The engine (`shapeResult`)
does not change place or contract: it is pure and runs the same inside the thread
(`apps/web/src/server/shape-worker.ts`). The rows are copied to the thread once per request (all the
shapes of a dataset come out of a single copy).

**2. A fixed group** (`worker-pool.ts`, generic; `shape-runner.ts`, that of shapes):

| What                                  | Value                                                                                      | Who cuts it                                                                                   |
| ------------------------------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| Live threads at most                  | Those of the size (`SHAPE_WORKERS`): 1 in the small one, 2 in the others                   | The surplus requests wait; the thread being terminated counts until it leaves                 |
| Memory of each thread                 | That of the size (`SHAPE_WORKER_MEMORY_MB`): 384 MiB in the small one, 1,024 in the others | V8 terminates the thread (`resourceLimits`), see "Assumptions"                                |
| New requests waiting, one person      | 50 (`SHAPE_QUEUE_PER_PERSON`)                                                              | The new request of that person fails right away (`shape_person_queue_full`)                   |
| New requests waiting, all             | 100 (`SHAPE_QUEUE_MAX`)                                                                    | The new request fails right away with `rate_limited` (`shape_queue_full`)                     |
| Wait of a request for its first turn  | 15 s (`SHAPE_WAIT_MS`)                                                                     | Its signal, or the deadline: it fails with `rate_limited` (`shape_queue_timeout`)             |
| Stretch before giving back the thread | 1 s (`SHAPE_SLICE_MS`)                                                                     | Only if someone waits: the thread returns after the shape it is doing                         |
| What a whole request lasts            | 60 s (`SHAPE_DEADLINE_MS`)                                                                 | The missing shapes come out with `shape_too_heavy` and `skipped: true`                        |
| What a shape takes                    | 30 s (`SHAPE_STEP_MS`)                                                                     | The group terminates the thread; each shape delivered restarts the deadline                   |
| Threads a request can lose            | 3                                                                                          | Past that, the missing shapes come out with an error, without running                         |
| Rows of the requests in progress      | Those of the size (`SHAPE_ROWS_MB`): 96 MiB in the small one, 768 in the others            | The request that does not fit fails right away with `rate_limited` (fourth round, at the end) |

The values are a proposal. The first two and the last are configuration of the installation, with a
factory value per size (third and fourth round, at the end); the others go as exported constants (the second
round says where each of the new ones comes from). A thread that terminates, by deadline, by
memory, by cancellation or by a failure, is not reused: the next job starts a clean one.
A free thread that falls leaves the group.

**3. What the requester sees.**

- A shape that goes over memory or time comes out as **its** result with an error
  (`validation_failed`, `details.reason = "shape_too_heavy"`, `limit` `memory` or `time`, `max`).
  The other shapes of the request come out fine: they run in a new thread. With 3 threads lost in a
  request, the missing ones come out with the same error and `skipped: true`, without running (a request of
  2,200 heavy shapes does not start 2,200 threads).
- The requester stops waiting (their signal): the thread is terminated at once, it does not stay computing, and
  the request fails with `cancelled`.
- Past the total deadline of the request, the missing shapes come out with `shape_too_heavy`
  (`limit: "time"`, `max` the deadline, `skipped: true`) and those already out stay.
- An error of the engine that belongs to the whole request (a zone or a language of the workspace that do not exist)
  arrives with its code and its reason (`invalid_timezone`, `invalid_locale`), as when the shape
  ran in the thread of the process.
- A shape error (`shape_not_applicable`) crosses the thread without its class (it does not survive the copy) and
  the entry builds it again the same: same code, message and details.
- The thread does not start, or falls because of something that is not memory or time: the request fails with `internal`
  (`shape_worker_failed`). A half number is never delivered.

**4. Where the thread file ends up.** `new Worker(new URL("./shape-worker.ts", import.meta.url))`,
written as is: Next (Turbopack) builds the thread with everything it imports, also in the
`standalone` output. It was checked twice, and both with the real group:

- With a minimal app apart from the repo: `next build` with `output: "standalone"`, `node server.js` and
  `next dev` answered from the thread, with `resourceLimits`.
- With the app: a temporary test route (it does not stay in the repo) called `shapeRunner().run(...)`;
  `pnpm --filter @mixto/web build` left `chunks/[worker thread]-…shape-worker…` in
  `.next/standalone/apps/web/.next/server`, and `node .next/standalone/apps/web/server.js` with the
  variables of the walks (server mode) answered `[["A","4.50"],["B","2.25"]]`, computed in the
  thread.

Today no route imports the group, so `next build` does not build the thread until task 8: **that
task repeats the check** (see below). There is no new build step, or variable, or
change in the image. That is why the group receives a function that starts the thread (`spawn`) and not a
path: Next has to see the `new Worker(new URL(…))` written as is.

**5. Platforms without threads.** In serverless mode the function is the same Node process: the threads
are created there. If a platform does not allow them, `new Worker` fails, no shape is computed and the
request fails with `internal`. **There is no going back to the thread of the process:** it would stop serving everyone for the
time the shape lasts, which is just the defect. Nothing is lost or corrupted (shapes do not
write). The serverless guide says so.

**6. The cost per row of the engine** (apart from the threads):

- _The filter by day_ compares the instant against the edges of the day instead of asking the zone
  for the day. No zone is a whole day apart from universal time: an instant more than a day
  before the start of the requested day, in UTC, falls on an earlier day; more than two after, on a
  later one. Only those in between ask for the exact day (with the memory per second there already was).
  That way it holds in any zone, with daylight saving time or with a skipped day, and does not assume that the
  edges of a day in the zone form an interval. The edges are computed once per filter and the
  last instant read is remembered, because several filters look at the same row.
- _The division of `share` and `ratio`_ does not use big integers when the numerator and the denominator,
  at the same scale, fit exactly in a number: a single division of numbers is the quotient
  rounded only once, the same value it gave before (the test compares it with the long computation
  over 20,000 pairs). If they do not fit, the previous path follows.
- A zone that does not exist is still an internal failure: it is checked on building the filter, not on reaching
  a nearby instant.

## Measured

Everything on the second test Mac (M1 Pro), Node 24.22.3, zone `Etc/GMT+3`, 100,000 rows and 8 columns
(8.8 MiB in JSON), except where it says otherwise.

**The worst case of ADR 0160** (50 filters by day, one group per row, 50 distinct counts and 50
shares, sorted by three fields). Median and maximum of 5 runs, in ms, in the thread of the
process (`pnpm exec tsx packages/query/src/measure/shape-measure.ts Etc/GMT+3`):

| Case                        | Before (commit `2b3db2d5`) | Now           |
| --------------------------- | -------------------------- | ------------- |
| Worst case                  | 5,979 / 6,192              | 2,689 / 2,723 |
| Filter by day over instants | 435 / 445                  | 39 / 43       |

"Before" is the same command with `shape.ts` and `shape-values.ts` of that commit. The other cases of the
table of ADR 0160 were measured again with the same command and none goes up (between 19 and 814 ms).

**The worst case in a thread, with a 10 ms timer in the process**
(`pnpm exec tsx packages/query/src/measure/shape-measure.ts Etc/GMT+3 --hilo`, with
`--relleno=430` for the wide result):

| Result                 | Engine in the thread | Copy to the thread | Timer firings | The most it waited extra |
| ---------------------- | -------------------- | ------------------ | ------------- | ------------------------ |
| 100,000 rows, 8.8 MiB  | 2,637 ms             | 25 ms              | 255           | 16 ms                    |
| 100,000 rows, 49.8 MiB | 3,259 ms             | 88 ms              | 306           | 79 ms                    |

The script exits with an error if the timer waits more than 150 ms (`TIMER_LATE_MAX_MS`). That wait
is of the order of what the copy of the rows lasts, which blocks the process.

**The memory cap of the thread** (`... --hilo --memoria=<MiB>`): with 100,000 rows, 512 MiB
is enough with both widths (8.8 MiB: 2,740 ms; 49.8 MiB with `--relleno=430`: 3,307 ms) and **256 MiB
is not**, with either: the thread ends with "Worker terminated due to reaching memory limit" and the process goes on. With
`1000000` rows and 1,024 MiB, the same. That is why the cap of the app is 1,024 MiB, double of what was
enough.

## Assumptions, and what happens if they fail

- **The memory cap is not absolute.** Node terminates the thread when it passes its cap and gives it 16 MiB of
  slack to finish; if a single reservation of V8 passes that slack before the thread stops,
  V8 aborts **the whole process** (`FATAL ERROR: Reached heap limit`, exit 134). It was seen, 3 runs
  in a row of each, with `pnpm --filter @mixto/web exec tsx e2e/medir-forma-hilo.ts <MiB> 60000`:
  with 96 MiB the process died all 3 times; with 128 MiB the thread ended cleanly with its error all 3
  times, and with 192 MiB the shape fit. There is no rule of how much is "little": it depends on which reservation
  gets to pass the slack. With the factory cap (1,024 MiB) the heaviest shape the document admits
  needs between 256 and 512 MiB, so the cap is not reached with the factory caps; it can indeed
  be reached if someone raises `QUERY_MAX_ROWS`. If it happens, the requests in flight of that
  instance fall and it restarts: it is a crash, not a loss of data (shapes do not write). The only thing
  that really isolates is a child process: see "For the tasks that follow".
- **Copying the rows blocks the process for as long as the copy lasts**, once per request: some 90 ms with
  a result of 50 MiB (table). It is what the issue already counted.
- **Two heavy requests at once take both threads**, but no longer until finishing: the one that arrives
  behind waits at most the stretch and the shape being done (second round, at the end).
  A single shape cannot be split: a shape of 30 s (`SHAPE_STEP_MS`) makes whoever arrives behind wait up to 30 s
  if both threads are on such a one. With the factory caps the heaviest shape
  takes some 2.5 s.
- **The memory of the output still has no cap** (minor, open in ADR 0160). Now it lives in the thread
  while it is computed, and in the process on receiving it.

## For the tasks that follow

- **Task 8 (batch route).** It calls `runShapedQuery` as before, and as soon as the route exists
  it has to check the `standalone` output (the `chunks/[worker thread]-…shape-worker…` and a
  request that computes a shape) and, in the serverless walk, that the thread starts; the `signal` of the request has to
  be that of the HTTP request, so that cutting the connection terminates the thread. A result with
  `shape_too_heavy` is a state of the shape, like `shape_not_applicable`: the screen shows it
  with its language keys (tasks 9 and 12 to 15).
- **The period comparison stays in the thread of the process.** `query-compare.ts` calls
  `shapeResult` and `comparePeriod` directly. It costs the same per row as before minus what the
  engine went down, but a heavy comparison would leave the process without serving all the same. Moving it is the same
  pattern (a job that carries the current result, the other and the plan); it was not done here because
  `compare*` belongs to another change.
- **If the row or byte caps are raised**, move from the thread to a child process
  (`child_process`): it is the only isolation that survives the V8 memory failure above. The
  group (`worker-pool.ts`) talks through messages and does not know what job it does: the transport changes, not
  the engine.
- **The size of the group and the memory cap** come out of the configuration of the installation since
  the third round (below).

## Changes from the review

Own review (26-Nov-2026, second test Mac, M1 Pro, Node 24.22.3). It does not change
code: what it found serious is of design and is proposed below.

**What holds.**

- _The filter by day_ gives the same as asking the zone for the day: 12,810 comparisons (`eq`,
  `gte`, `lte`, `gt`, `lt`) in the 427 zones of `Intl` plus 9 with odd offsets, random days between
  1800 and 2100, 400 instants each, with and without fraction of a second. No difference.
- _The quotient_ of `share` and `ratio` gives the same as the computation with big integers on 300,000 more pairs,
  with numerators stuck to `Number.MAX_SAFE_INTEGER`, divisors powers of two and scales from 0
  to 24. No difference, not in the sign of zero either.
- _The 10 ms timer_ with the worst case: `shape-measure.ts Etc/GMT+3 --hilo` gave 2,472 ms of
  engine, 222 firings and 14 ms extra at most. Through the path of the app (`ShapeRunner`, with the
  response back to the process) the worst case waited 8 ms extra, and a shape of 102 output
  columns over 100,000 rows (43.5 MiB of input), 14 ms.
- _Whoever stops waiting_ terminates the thread: 30 requests cut at 5, 100 and 400 ms leave the group
  without live threads in some 10 ms.
- _The factory memory cap_ was not reached with 43.5 MiB of input and the widest shape. The
  V8 abort reproduces with 96 MiB (`medir-forma-hilo.ts 96 60000`, exit 134): it is not a single
  big reservation, it is V8 giving up the heap on serving an interrupt
  (`Heap::CheckMemoryPressure`) before the thread stops.

**Serious (of maintenance): one person leaves all the others without shapes.** Fixed in the
second round (below). The group
serves whole requests in order of arrival: a request has its thread until finishing all its shapes,
the 30 s deadline is per shape and not per request, and nothing looks at whose each request is. Measured with the
`ShapeRunner` of the app: two requests of one person with 12 heavy shapes each take both
threads for 25 s, and the shape of another person over 2 rows fails at 15.2 s with `rate_limited`
(`shape_queue_timeout`). A request admits up to 2,200 shapes (`SHAPED_RESULTS_MAX`), and the heavy
shape above takes some 5 KB: a page of 1 MiB carries some 200, of 2 to 3 s each, so
two such requests leave the instance without shapes for some 8 minutes. And 18 requests at once
of the same person fill both threads and the queue: the others receive `rate_limited` at once.
Before, the same request left the whole process without serving; now it leaves everyone without shapes.
It is the symptom moved elsewhere, and goes against what the query sharing already ensures
(ADR 0114: never does one person take everything, there is always room for another).

It was not patched (a cap of shapes per request or a longer queue only move the figure). What is
proposed, to decide before task 8:

1. **Turns by shape, not by request.** A request has the thread for a stretch (one shape, or what
   fits in a short time); if another person waits, it gives back the thread and its missing shapes return
   to the queue. Copying the rows again costs up to some 90 ms with 50 MiB, so the stretch cannot
   be a single cheap shape: the number comes out of measuring.
2. **The sharing of ADR 0114 in the group.** The thread that frees up goes to whoever waits with fewer
   threads of their person; a person has a cap of waiting requests, so that they do not fill the queue
   alone. `runShapedQuery` already has the actor to pass it.
3. **A total deadline per request**, like the `timeoutMs` of the source query: past it, the missing
   shapes come out with `shape_too_heavy` (`limit: "time"`, `skipped: true`).
4. **The queue and the page.** A page admits 50 datasets (`PAGE_MAX_DATASETS`) and the queue, 16
   requests: if task 8 asks for the datasets at once, a single page on a quiet instance leaves
   32 without shapes. The size of the queue and how the batch route asks go together.

The test that catches it lives in `worker-pool.test.ts`: with two owners, the second receives a thread before
the long jobs of the first end.

**Minor ones, for issues:**

- `docs/deployment/server.md` says that a machine without the free memory "answers with the error of
  that shape, it does not fall". The cap of the thread is that of the V8 heap and does not look at free memory: without it,
  the system kills the process. Two heavy shapes at once took the process to 1.6 GB (5.4 MiB of
  input), and one running and another terminating, to 1.8 GB (43.5 MiB): the small size is 2 GB with
  Postgres on the same machine.
- "Live threads at most 2" (table above and `worker-pool.ts`) is not met on cancelling: the thread
  being terminated does not count for the cap (`#take` looks at `#slots`, not `#retiring`). With
  cancellations in a burst there were 4 live threads at once.
- With a zone or a language of the workspace that do not exist, the error arrives as `shape_worker_failed`
  ("The shape worker failed") and not with its reason (`invalid_timezone`, `invalid_locale`): the thread
  turns into a crash every error that is not `shape_not_applicable`.
- The PR presents the walks `servir-y-refrescar-serverless` and `consultas` as a check of
  the serverless output, but no route uses the group yet: they pass the same without another change. That the
  thread file travels in the package of a functions platform is still unchecked (it is said by
  "For the tasks that follow").

## Second round: the sharing by person

26-Nov-2026, after the review. It fixes the serious one and the four minor ones above. The
proposal of the review was taken with one change in point 1 (the turn is asked for, not fixed by shape).

**1. Turns by stretch, asked by the group.** A request does not have its thread until finishing. When
someone waits, the group raises a flag shared with the thread (`SharedArrayBuffer`); the thread
looks at it between shape and shape and, if the stretch has already run `SHAPE_SLICE_MS` (1 s), gives back the turn: what was
delivered stays delivered and what is missing returns to the queue, at the end (`resumed`). Without anyone
waiting there are no stretches: nothing is copied again. The stretch is not "one shape" because copying
the rows again costs: measured with `shape-measure.ts Etc/GMT+3 --hilo --hilos=2 --relleno=430`, 112 ms to
copy 49.8 MiB to two threads (some 56 ms each); with 8.8 MiB, 24 ms to one. With stretches of 1 s, the
extra copy is at most a tenth of the stretch, and only while someone waits. The result does not
depend on when the turn is given back: each shape comes out whole, in whatever lap it is.

**2. The sharing of ADR 0114, in the group.** Each request carries its owner (`actor.userId`, from
`runShapedQuery`). The thread that frees up goes to the one waiting with fewer threads of their person; if they tie, to
the person who has gone longest without receiving a thread (the one who never received, first), and among the requests of
one same person, to the one that arrived first (the second review corrected it: before the tie was broken by the order
of arrival between persons, and with a single thread that did not share). The group asks for the turn only from the threads of a person with more threads than the one who
waits, or of the same person (by turns among their own requests), first from the owner with more
threads and, among theirs, from the longest stretch. A person has at most `SHAPE_QUEUE_PER_PERSON`
new requests waiting.

**3. A total deadline per request**, `SHAPE_DEADLINE_MS` (60 s, of the order of the deadline of a query),
from when it arrives. It cuts the wait of each lap and the stretch running (the thread is terminated). The missing shapes
come out with `shape_too_heavy`, `limit: "time"`, `max: 60000`, `skipped: true`. The request
that goes on after giving back the turn does not go through `SHAPE_WAIT_MS` or through the caps of the queue (it already
had a place): its signal cuts it, which carries the total deadline. The type demands it (`resumed: true` asks for
`signal`).

**4. The queue, against the batch route.** A page has at most 50 datasets (`PAGE_MAX_DATASETS`).
The cap per person is that same number (it comes out of the constant, it is not written twice): if
task 8 asks for all the datasets of a page at once, the page does not reject itself. The cap
of all is double: one person does not take more than half of the queue. The requests that go on do not
count for the cap, so the queue reaches at most `SHAPE_QUEUE_MAX + SHAPE_WORKERS`. Waiting in
the queue copies nothing: the waiting request has the rows `runQuery` already gave to the requester.

**Minor ones.**

- _Live threads at most 2_: the thread being terminated counts until it leaves, and its exit is what
  shares out the place (`#retiring`, `#dispatch`). The test cancels in a burst and counts the real
  threads (started and not exited) at each start.
- _The reason of the error_: the thread sends every `AppError` of the engine with its code and its details;
  `shape_not_applicable` belongs to the shape and the rest to the request (`fatal`), as before.
- _The memory of the process_: `shape-measure.ts --hilo` reports the maximum resident memory of the
  process with its threads and fails over 1,024 MiB, half of the small machine of 2 GB, because the
  other half is for Postgres and the system (proposal: `docs/size-targets.md` fixes the machine, not
  how much falls to the app). Measured (`--hilo`, `--hilo --hilos=2`, `--hilo --hilos=2 --relleno=430`):
  608, 1,041 and 1,324 MiB. **With two heavy shapes at once, the small size is not enough.** The
  third round (below) fixes it. The server guide no longer says that the machine without memory "does not
  fall".

**Measured** (second test Mac, M1 Pro, Node 24.22.3), the reproduction of the review with the
factory `ShapeRunner` (`pnpm --filter @mixto/web exec tsx e2e/medir-reparto.ts`, 3 runs): the
shape of 2 rows of person B came out fine at 2,251, 2,292 and 2,235 ms (before it failed at
15.2 s with `rate_limited`), and A's requests ended at 24 to 30 s, the same as without B.

**What is assumed, and what happens if it fails.**

- That the thread looks at the flag between shape and shape: a shape is not split. If a shape takes long,
  whoever waits waits for that shape, up to `SHAPE_STEP_MS`. Nothing is lost or corrupted.
- That the owners are persons (`actor.userId`). A person with many sessions is a single owner.
- The cap per person is per instance, not of the whole installation: with several instances, a
  person can have 50 requests waiting on each one. What protects the other persons is the
  sharing inside each instance.

**What was left open.** With the small size, two heavy shapes at once took the process to
more memory than is left for the app (`shape-measure.ts Etc/GMT+3 --hilo --hilos=2`: 1,041 MiB;
with `--relleno=430`, 1,324 MiB). This PR brought it (before one shape ran at a time), so it is
fixed here: third round.

**For the tasks that follow (of the second round).**

- Task 8 passes to `runShapedQuery` the `actor` of the HTTP request (the signature already does it) and its signal; if
  it asks for the datasets of a page at once, they fit (50 per person). A `rate_limited` with
  `shape_person_queue_full` or `shape_queue_full` is shown as "many people are asking, try
  again", with its language keys.
- `shape_too_heavy` with `skipped: true` and `max` equal to the total deadline means "the page asked
  for more than fits in a minute": the screen tells it apart from the shape that alone passes its cap.

## Third round: the threads come out of the size

27-Nov-2026. The orchestrator asked to fix in this PR what the second round left open: with
two threads, the small size passed its memory.

**What was decided.**

- **The size of the group and the memory cap per thread are configuration of the installation.**
  `INSTALLATION_SIZE` (`small`, `medium` or `large`; without it, `small`, the one that assumes least of the
  machine) gives the factory values, and `SHAPE_WORKERS` and `SHAPE_WORKER_MEMORY_MB` (minimum 128 MiB,
  because of the V8 abort of "Assumptions") fix others. `shapePoolOf(config)` (`shape-runner.ts`)
  resolves them and `shapeRunner()` reads them from the configuration: the code fixes none.
- **The factory values live with the size targets**: `SIZE_MACHINES` and
  `APP_SERVER_MEMORY_MB` in `packages/core/src/size-targets.ts`, and the table "La memoria de una
  instancia" in `docs/size-targets.md`. A test compares the table with the code.

| Size   | Memory of the app | Of the server without shapes | For the shapes | Threads | Cap of each thread |
| ------ | ----------------- | ---------------------------- | -------------- | ------- | ------------------ |
| Small  | 1,024 MiB         | 256 MiB                      | 768 MiB        | 1       | 384 MiB            |
| Medium | 3,072 MiB         | 256 MiB                      | 2,816 MiB      | 2       | 1,024 MiB          |
| Large  | 3,072 MiB         | 256 MiB                      | 2,816 MiB      | 2       | 1,024 MiB          |

**Where each number comes from.**

- _The memory of the app_ is a proposal. `docs/size-targets.md` fixes the machine, not how much falls
  to the app. In the small one, "an instance of 2 GB of memory and Postgres on the same machine":
  half for the app and the other half for Postgres and the system. Postgres has no cap of its own in the repo
  that allows refining that half, and that is why it is a proposal. In the medium and the large one, the
  instance of 4 GB with Postgres apart: 4,096 MiB minus 1,024 for the system.
- _The server without shapes_: the built app (`.claude/skills/verify-mixto/verify construir` and
  `arrancar`, which brings up `.next/standalone` on an empty database) had 170 MiB of resident memory
  freshly started and 196 MiB after serving `/`, `/login` and `/api/health` five times each
  (`ps -o rss= -p <pid>`). Rounded up: 256 MiB. It is what `shape-measure.ts` does not measure,
  which only loads the engine.
- _For the shapes_: what is left. `shape-measure.ts --hilo --talla=<talla>` fails if the shapes
  add to the process more than that: the maximum resident memory minus what it had before building the
  rows (some 45 MiB: Node, the loader and the engine already imported, which the server already counts in its
  256). What is added is what the app adds because of the shapes: the rows, their copy in each thread, the
  thread itself, the engine and the response back (now the thread returns it, as in the app).
- _The threads and their cap_: measured with the heaviest shape the document admits (`--relleno=430`:
  100,000 rows in 49.8 MiB, the factory byte cap), in MiB the shapes add:

| Command (`pnpm exec tsx packages/query/src/measure/shape-measure.ts Etc/GMT+3 --hilo …`) | The shapes add   | Budget |
| ---------------------------------------------------------------------------------------- | ---------------- | ------ |
| `--talla=small` (8.8 MiB of rows)                                                        | 540              | 768    |
| `--talla=small --relleno=430`, 3 runs                                                    | 694, 690 and 687 | 768    |
| The same, with 8 compute processes loading the machine, 3 runs                           | 699, 695 and 733 | 768    |
| `--talla=small --relleno=430 --memoria=512`                                              | 706              | 768    |
| `--talla=small --relleno=430 --memoria=256` (the shape does not fit: the thread ends)    | 572              | 768    |
| `--talla=small --relleno=430 --hilos=2`                                                  | 1,235            | 768    |
| `--talla=medium --relleno=430`                                                           | 1,267            | 2,816  |

With one thread the whole shape fits, also with the cap of 384 MiB. 384 and not 512 was chosen because the
cap is what bounds memory when a shape does not fit (with 256, the shape ends its thread with
`shape_too_heavy` and the process stays at 572): with 384 it is bounded earlier, and the heaviest factory
shape still fits. With two threads, the small one does not fit. **The margin is short**: 35 MiB in the worst
run with the machine loaded (memory depends on when V8 cleans, and that changes with the
load). If a machine passes it, the test gives red: it is the signal to lower the cap or to correct the
target, not to loosen the test.

- **The test**: `packages/query/src/measure/shape-measure.test.ts` runs the script in a separate
  process for each distinct machine of the sizes (small and medium; the large one is equal to the
  medium) and fails if the shapes pass the budget or if a thread does not end well. With 2 threads in
  the small one it gives red (1,220 MiB against 768). It passed 2 of 2 inside the `@mixto/query` suite with 8
  processes loading the machine. It does not look at the timer: with the machine loaded it can pass its cap
  without the memory changing. `size-targets.test.ts` also demands that no size give its threads,
  added up, more cap than what it leaves for the shapes.
- **The sharing with one thread.** The turn by stretches of the second round holds the same with one thread:
  `shape-runner.test.ts` runs the reproduction of the review with the factory values of each
  machine. Measured with `pnpm --filter @mixto/web exec tsx e2e/medir-reparto.ts small`, 3 runs: the
  shape of 2 rows of B came out fine at 4,147, 4,145 and 4,274 ms (with one thread it waits two stretches: the
  other request of A arrived first), and A's requests ended at 46–49 s, double than with two
  threads because a single one does them. With `medium`: B at 2,270 ms and A at 24 s.

**What is assumed, and what happens if it fails.**

- That the server without shapes does not pass its 256 MiB. With more screens and more sessions it will grow: the
  close of the phase measures it again ("the measurement against the bar"). If it passes, the shapes are left
  with less than measured. A shape that does not fit ends its thread with `shape_too_heavy`; what cannot
  be ruled out is that the system kills the process, which is a crash and not a loss of data.
- That whoever chooses another size or raises `SHAPE_WORKERS` measures first with the same command and their
  `--talla` or `--hilos`. The server guide says so.
- `INSTALLATION_SIZE` holds per instance. In the medium and the large one, each instance uses its 2 threads.

**For the tasks that follow.** When the close of the phase measures on the machines of each size, the table
of `docs/size-targets.md` is corrected with what is measured (and with it `SIZE_MACHINES`). If another part of
the app depends on the memory of the machine, it takes its factory value from the same size.

## Changes from the review (second)

Second review (26-Nov-2026, second test Mac, M1 Pro, Node 24.22.3), on the
second and third round. Review PR against `claude/arreglo-628`.

**What holds.**

- _The timer and the memory of the small one_, measured again:
  `shape-measure.ts Etc/GMT+3 --hilo --talla=small` added 545 MiB (11 ms extra at most), and with
  `--relleno=430`, 700 MiB against 768 (16 ms).
- _Going over the cap_ gives the error of the shape, without bringing down the process: with `--memoria=128` (the minimum
  the configuration admits) the thread ends with its memory error and the script goes on; with the cap
  of the small one and more rows than the factory ones (`medir-forma-hilo.ts 384 250000` and `384 400000`), the
  shape comes out with `shape_too_heavy`, `limit: "memory"`, and the process exits with 0.
- _The configuration_: a value that is not in the list or that passes its caps stops the start with
  `config_invalid`; empty counts as not given, also in `compose.yaml`. The guides, the examples and
  the inventory say the same as `SIZE_MACHINES`.
- _The total deadline and the stretch_ do not change the result: each shape comes out whole or with its error.

**Serious (of maintenance): with a single thread, one person still leaves the others without shapes.**
Fixed here. The tie break between persons with the same threads busy was the order of arrival
of each request. With one thread (the small size, the factory one), each time it frees up nobody has
threads busy, so the requests one person already had in the queue, which arrived earlier, pass
before that of another, one per stretch. Measured with the `ShapeRunner` of the small one: person A asks 10
times for 12 heavy shapes over 100,000 rows and right away person B asks for a calculation over 2 rows;
B failed at 15.0 s with `rate_limited` (`shape_queue_timeout`). The factory test of the PR did not
see it because A had a single request in the queue.

Now `#next` (`worker-pool.ts`) breaks the tie by the person who has gone longest without receiving a thread (the one who
never received, first), and only among the requests of one same person by order of arrival. The
group keeps when each person received a thread (`#served`) and forgets whoever is no longer there and received it
before all who are (`#forget`): that way it does not grow with each person who ever asked, and
whoever comes back is ordered the same as with their old number. It does not forget everyone who is not there because a
request that gives back the turn leaves its person for a moment without a thread or a place in the queue: coming back as
"never received" would put them ahead of a person with requests in the queue, stretch after stretch. With the
fix, the same measure gave B fine at 2,178, 2,192 and 2,223 ms. The test,
`worker-pool.test.ts`, «con un solo hilo, los pedidos que una persona ya tenía en la cola no pasan
antes que otra»: without the fix, 3 stretches of A before B (red); with it, at most 1.

**Minor ones, for issues:**

- The waiting requests have their rows in the memory of the process, and the queue counts them by
  number, not by bytes. With 8 requests of 100,000 rows (some 50 MiB each) waiting in the small one,
  the process reached 1,299 MiB, over the 1,024 of the app. The server guide and the size targets
  say that what the app uses because of shapes fits in half of the machine: it holds with one request at a
  time. The robust thing is a byte cap on the rows that wait, together with the batch route of
  task 8.
- The requests of one same person take turns on the thread among themselves even if nobody else waits. With 10
  requests of 12 heavy shapes of one person in the small one, none came out whole: 8 reached the deadline
  of 60 s with `skipped` shapes and 2 failed at 15 s with `rate_limited`. Without taking turns among their
  own (only when another person waits), the first two would come out whole, and each extra turn
  copies the rows again.

**For the tasks that follow.**

- Today the owner is always a person with an account (`actor.userId`). When a page is seen without an
  account (F6b), the owner of that request has to be something the viewer cannot multiply (the
  link or the page, not each visit): if not, a single visit passes itself off as many persons and
  fills the 100 places of the queue.
- In functions mode each instance has its own group: the sharing and the caps hold inside
  each one, and where the platform gives an instance per request there is nobody to share among. The
  memory of the function has to be enough for the app and one thread of the size.

## Fourth round: the queue weighs its rows, and a person does not take turns with themselves

27-Nov-2026. It fixes the two minor ones of the second review, which contradicted what the PR promises.

**1. What waits has a byte cap.** The rows of a shape request live in the memory
of the process from when it arrives until it ends, whether it waits or runs: they are those `runQuery` gave to the
requester. They are copied to the thread only when its turn comes (`#execute`, `worker-pool.ts`), not on waiting; what
cannot be avoided is that they are in the process, because they already arrived. That is why the group weighs them at
once:

- `resultMemoryBytes` (`packages/query/src/result-memory.ts`) gives a ceiling of what the
  rows take in the V8 heap: each row with its array, each text with its header and one letter per byte
  if it is ASCII (two if not), each number in its box. Measured with the rows of the worst case
  (`shape-measure.ts Etc/GMT+3 --hilo --talla=small --relleno=430 --cola`): 75.7 MiB according to the calculation,
  73.8 to 75.2 in the heap counting what was left over on building them; the calculation takes 44 to 49 ms in the thread
  of the process, of the order of copying the rows to the thread. (The review changed the calculation: it was not a ceiling
  with rows built with `push` or with `json` values; now the worst case weighs 89.9 MiB. See
  "Changes from the review (third)".)
- `WorkerPool.open(dueño, bytes)` opens the request and its weight counts for `bytesMax` until `release`,
  in all its laps. If it does not fit, it fails at once with `rate_limited` (`shape_rows_full`): waiting
  does not free that memory, rejecting it does. A person does not open another request if they already have half
  (`shape_person_rows_full`); their first one enters even if it weighs more than half, because if not a
  big result would never enter. One that weighs more than the cap alone comes out with its shapes in
  `shape_too_heavy`, `limit: "rows"`, `skipped: true`, without running.
- The cap comes out of the size, like the threads: `shapeRowsMb` in `SIZE_MACHINES`, or `SHAPE_ROWS_MB`.
  In the small one, 96 MiB: it fits the factory worst case (76) and some 20 MiB of small requests waiting
  (with the calculation of the review, 90 and some 6).
  In the medium and the large one, 768.

**What the measure found: `shape-measure.ts` underestimated.** With `--relleno`, the padding text
was a single one, shared by the 100,000 rows. Now each row has its text, as a source or the cache delivers
them. With that, the heaviest shape alone, in the small one, adds 747, 748 and 767 MiB (before,
691): it passed the 768 the small one left for the shapes with 1,024 of app, with or without a queue. Lowering the
cap of the thread is not enough: with `--memoria=320`, 747 and 772 with the queue full; with 288, the shape does not fit.

**The root cause: the heaviest shape uses some 15 times what its rows weigh** (some 50 MiB of
rows in JSON, some 750 MiB of process). Raising the budget does not fix it; the orchestrator opens an
issue to bring it down.

**Meanwhile, the small one shares out its 2 GB as a hypothesis: 1,152 MiB for the app and 896 for
Postgres and the system** (decision of the orchestrator, 27-Nov-2026). The Postgres side was not measured: it is
corrected in the F2 closing measurement. `docs/size-targets.md` says the same. Measured with the queue
full (`… --talla=<talla> --relleno=430 --cola`, M1 Pro, Node 24.22.3):

| Size   | Rows in progress       | The shapes add   | Budget |
| ------ | ---------------------- | ---------------- | ------ |
| Small  | 96 MiB                 | 775, 778 and 780 | 896    |
| Small  | 128 MiB (`--cola=128`) | 804 and 802      | 896    |
| Medium | 768 MiB                | 1,995 and 2,019  | 2,816  |

96 and not 128 was chosen in the small one to leave margin for the loaded machine (in the third round the
loaded machine measured 699 to 733 against 687 to 694 without load). `shape-measure.test.ts` now runs with `--cola` and fails if
the budget is passed or if the queue was not left full; `size-targets.test.ts` demands that the threads and
the rows in progress, added up, not pass what the size leaves for the shapes.

**2. Among the requests of one same person there are no turns.** The group asks for the turn only from a thread
of a person with more threads than the one who waits (`#askTurns`). Before it also asked it from that of the
same person: with 10 requests of one person, none came out whole and each turn copied the
rows again. Now whoever has the thread goes on until finishing, unless another person waits; and a request
that gave back the turn keeps its place of arrival among those of its person (before it went back to the end,
behind those that arrived after it). The test, in `worker-pool.test.ts`: with a single
person and 10 requests, the first ends before the last starts, and each one comes out whole
before the next. With the turn among those of the same person, it gives red.

**What is assumed, and what happens if it fails.**

- That `resultMemoryBytes` stays above what the rows take. It holds for texts of their own of
  each row; a text that is a piece of another bigger one (V8 keeps it as a reference to the big one)
  can retain more. Neither the source nor the cache build them so today (the review found that the
  CSV reader of `source-kit` does: see "Changes from the review (third)"). If it happens, the process has more
  memory than counted: with the queue full it can pass the budget, and in the small one the system
  can kill the process, which is a crash and not a loss of data.
- That what is loaded before the group is bounded on another side: the rows reach the process before
  being weighed. They are bounded by the places per person and per connection of the queries (ADR 0114); a
  rejected request releases them right away.
- A person with a request the size of the queue takes it until it ends (at most the total
  deadline, 60 s); in the small one, with the factory worst case running, only small requests enter.

**For the tasks that follow.**

- Task 8 shows `shape_rows_full` and `shape_person_rows_full` like the other reasons of
  `rate_limited` ("many people are asking, try in a moment"), and `shape_too_heavy` with
  `limit: "rows"` as a result too big to compute shapes.
- Bringing down what the heaviest shape uses (the 15 times above) would leave more room for the queue in the
  small one; when it comes down, it is measured again and `shapeRowsMb` and the memory of the app are corrected.
- Weighing the rows costs some 45 ms with the biggest factory result. If the query
  delivered its size (it already computes it for its byte cap), the calculation could come out of there; it was
  left in `@mixto/query` so as not to touch `query-run.ts`, which is a sensitive path.

## Changes from the review (third)

Third review (27-Nov-2026, second test Mac, M1 Pro, Node 24.22.3), only on the
fourth round. Review PR against `claude/arreglo-628`.

**What holds.**

- _The weight is always discounted._ `ShapeRunner.run` opens the request and closes it in the `finally` that
  wraps all its laps: on finishing, on cancelling, on the thread falling, on passing the total deadline and
  when the queue rejects it. `close()` empties the tally and a later `release` does nothing.
- _Without turns inside a person_, and the turn comes back when another arrives to wait: `#take` calls
  `#askTurns` on queueing, and this one only asks for the thread from an owner with more threads than the one who waits. The
  fix of the second review (the free thread goes to whoever has gone longest without receiving one) still stands.
- _The measure_: `shape-measure.ts Etc/GMT+3 --hilo --talla=small --relleno=430 --cola`, with the
  count of the fourth round, added 756 MiB against 896 (the PR says 775 to 780; within the budget
  all the same). The split of 1,152/896 is written as a hypothesis, and it says that Postgres was not measured.

**Serious (of maintenance): `resultMemoryBytes` was not a ceiling.** Fixed here. Compared with the
heap (`--expose-gc`, 20,000 rows per case), the calculation gave half of what a row built
with `push` takes (V8 reserves for it up to half plus 16 extra places, and the calculation assumed the exact list),
60% with a `json` of nested arrays and 76% with one of empty objects (it counted 16 bytes per
letter of the JSON text, and an array of one element takes 56 bytes for its 2 letters). With a `json` of
20,000 levels, `JSON.stringify` exhausted the stack and the request failed with a raw `RangeError`. With
such rows the full queue has in the process more memory than its cap, and the budget of the size
stops holding.

Now each array counts its header and the room it may have reserved on growing, and a `json` value is
walked (without recursion or copy): each array like a row, each object with its header, a hidden
class of its own and, per key, its text and its entry. The new test, `result-memory.test.ts`, compares the
calculation with the heap with rows of each shape: with the calculation of the fourth round, 6 of 10 red; with
the new one, green. The factory worst case now weighs 89.9 MiB (before 75.7) and still fits in the 96
of the small one, with some 6 MiB of room for other requests while it runs. With the queue full, the shapes
added 767, 771 and 772 MiB against 896. `shape-measure.test.ts` and the tests of `shape-runner.test.ts`
and `worker-pool.test.ts` stay green.

**What the calculation does not see, and is left for an issue.** The CSV reader of `source-kit` builds each cell
with `current += text.slice(i, j)`: with `current` empty, V8 keeps the cell as a reference to the whole decoded
chunk. With 200 rows kept from a CSV of 200 chunks, the heap retained 16.4 MiB and the
count gave 0.07. A result filtered from a big file weighs in the process much more than what is
counted. The fix goes in `source-kit` (each cell, a text of its own), not in the calculation: from outside one does not
see what a text retains.

**Minor ones, for issues:** one person fills the whole cap with two requests (half is looked at before
adding the new one); the documentation says that with the factory caps every result fits, and one of
100,000 rows with 50 columns of numbers does not fit in the small one. The detail, in the F2 log.

**Note of 27-Nov-2026.** What this ADR says about the CSV reader of `source-kit` ("Changes from the
review (third)", "What is assumed, and what happens if it fails") was fixed: the cells of the CSV
and workbook readers no longer retain their chunk, and what is retained stays below what
`resultMemoryBytes` counts. See ADR 0181.

## Note of 2026-11-27 (ADR 0177, fix)

The group runs a second job: the check of the data of a page before publishing it
(`ShapeRunner.review`), without rows, with the same sharing, deadlines and caps. The routes to validate,
save and publish pages are the first routes of the app that start a thread of the group, and they
pass it their `request.signal`: whoever cuts the request releases their place (`pages.test.ts`, «cortar la
petición corta la revisión»).

## Note of 2026-12-29 (ADR 0309)

A request that does not fit in `SHAPE_ROWS_MB` still releases its rows at once, but it no longer fails: it
waits for room and brings them again ([ADR 0309](0309-the-datasets-of-a-page-wait-their-turn.md)). The wait
behind work of the same person does not count for the 15 s of the first turn, and the total deadline runs
from that first turn and not from the arrival.

## Note of 2026-11-27 (ADR 0189, fix)

The shape engine now works by columns: the worst case needs a thread of 200 MiB instead of
312, and the thread of the small one came down from 384 to 256 MiB. With the queue full, the small one adds 671 to 691 MiB
(before 775 to 780) and the medium one 1,745 (before 1,995 and 2,019). The 1,152 MiB of the app hold.
What was measured by stage and the new rule are in ADR 0189.

In a second round of the same ADR, the rows stop travelling to the thread with structured clone: the
request passes them to a table by columns, keeps only the table, and at each stretch sends the thread a
transferred copy that the thread releases on finishing. What "Measured" says about copying 50 MiB of rows at
each stretch (some 90 ms) no longer holds: the copy is that of the table. A request now weighs the larger of
its rows and its table (`packedWeight`). With the queue full, the small one adds 568 to 600 MiB, and 630 to 638
with all texts distinct.
