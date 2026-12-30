# 0189. The shape engine works by columns

Phase and task: Fix

Date: 2026-11-27. Status: accepted, reviewed. Fix (another change left it written, ADR
0175, "Fourth round"). What is marked as a proposal was not asked for by the issue.

## Context

The heaviest shape the document admits, over the largest factory result (100,000
rows, 49.8 MiB of JSON, each text its own), took the process to some 765 MiB: some 15 times its
rows. That forced giving the app 1,152 MiB in the small size. The issue asks to measure each stage,
lower the cause and leave a rule.

## How much each stage weighs, measured

`shape-measure.ts` adds `--etapas`: it runs each stage in its own process (the maximum resident
memory is for the whole life of the process), each with the previous ones, three times, and the difference is
what the stage adds. Afterwards it measures in the same process, with the collector by hand, what stays alive,
runs the variants of the worst case and looks for the smallest thread cap it fits in (in 8-by-8 MiB steps).

```
pnpm exec tsx packages/query/src/measure/shape-measure.ts Etc/GMT+3 --etapas --talla=small --relleno=430
```

M1 Pro, Node 24.22.3, thread cap 384 MiB (the one then), median of 3 runs. "Per byte" is
MiB of the process per MiB of JSON of the rows. That of main was measured with this same script over the
main engine (a copy of main with only the new script).

| Stage                                                           | Main: adds (per byte) | Columns: adds (per byte) |
| --------------------------------------------------------------- | --------------------- | ------------------------ |
| `filas`: building them and weighing them in the process         | 240 (4.8)             | 243 (4.9)                |
| `hilo`: starting the thread, without sending it rows            | 40 (0.8)              | 35 (0.7)                 |
| `copia`: the clone to the thread, which answers without a shape | 119 (2.4)             | 119 (2.4)                |
| `motor`: applying the shape, without returning rows             | 363 (7.3)             | 304 (6.1)                |
| `salida`: returning the output rows                             | 9 (0.2)               | 5 (0.1)                  |
| **The whole process**                                           | **771 (15.5)**        | **706 (14.2)**           |

Why each one weighs:

- **`filas`** (4.8 times): the rows live 70.5 MiB in the heap (`vivo en el montón`), but the
  process heap reaches 216 MiB: V8 does not clean while it has room, and what is left over from building them
  stays reserved. It does not belong to the engine: in the app it is what the query or the cache brings, and it happens before
  asking for the shape.
- **`hilo`** (0.7): the thread with Node, the loader and the engine already loaded; its heap, 33 MiB.
- **`copia`** (2.4): the clone that travels weighs 49.7 MiB (it is in the process and in the thread at once
  while it is copied) and the copy lives 70.2 MiB in the thread, whose heap reaches 197 MiB.
- **`motor`** (7.3 in main): what the engine builds inside. With main's engine, the worst case
  needed a thread of 312 MiB (with 304 it does not fit): 100,000 work rows of 103 values each
  (the 50 measures and the 50 participations, each number in its box), a JSON text per group that
  repeated the values of the row (the long `producto`, some 490 bytes per group) and the copy of
  each row of the result on the path without grouping. The variants confirm it: with a single measure
  and one participation, the process adds up to 603 MiB instead of 766; without participations, 648; without the long
  text in the groups, 763 (in main the long key weighed little against the columns).
- **`salida`** (0.2): the worst case returns 3 columns (8.6 MiB alive, 3.1 of clone). The cases that
  return the whole 100,000 rows (`--variante=sin-forma` and `orden-por-dos-textos`) add up to 513 and
  516 MiB with the column engine: less than the worst case, so the heaviest shape is still
  that one.

## What was decided

**1. The engine works with a table by columns** (`packages/query/src/shape.ts`):

- One work row per group, or per row that passed the filter, without copying the source rows: a
  grouping or result column is read from its source row.
- Each measure and each calculated one is kept in its column (`StoredColumn`): the numbers in an array
  of numbers only, which V8 keeps without a box, and one bit per row for the null. It turns into a list of
  values the first time it receives something else (the text of an exact sum, a `min` of texts).
  **Everything lives in the V8 heap**: that way the thread cap counts it. A `Float64Array` would be
  outside the cap (`resourceLimits` does not count `ArrayBuffer`s), and the cap would stop bounding the
  engine.
- The groups are looked up by numbers: each key (`valueKey`) is changed for its number inside its
  column, and the group, for those numbers. The rows of each group go in a single `Int32Array`, each
  group in its stretch (12 bytes per row, outside the heap, bounded by the rows).
- Each stored column is released after its last reader (the last calculated one that reads it),
  except those read afterwards: those of the order, those that travel and those of the running totals. The row of the
  rest keeps its cells apart, so releasing a column does not take its own away. Reading a released
  column is an engine error, not a null.
- **Everything is computed, in the same order as before**: group by group and measure by measure, and the
  calculated ones in their order, also those nobody reads. That way a result with a value out of type
  fails with the same error. Only where what is computed is kept and when it is released changes.

**2. The thread of the small one goes down from 384 to 256 MiB** (`SIZE_MACHINES`, `docs/size-targets.md`). The
cap is what bounds the thread memory: V8 lets its heap grow until near the cap before
cleaning (with 384, the thread heap reaches 388 MiB even if the shape needs 200). The worst case
now needs a thread of 200 MiB (with 192 it does not fit); a request cannot weigh more than the 96 MiB of
`SHAPE_ROWS_MB` (the worst case weighs 90), and 256 leaves it a 28% margin. With main's engine, 256
is not enough: the thread falls at its cap (`antes chica sola 256` below). The medium and the large one stay at
1,024: it is not what the issue asks and it was not measured other than with their queue full.

**3. The rule** (`shape-measure.test.ts`, «la memoria por byte de filas no vuelve a subir»):

- The worst case fits in a thread of 4.5 times the MiB of JSON of its rows (224 MiB). It does not depend on
  the machine load: it is what the engine needs alive, and V8 cleans everything before giving up.
  It needs 4.0 (200 MiB); main's engine, 6.3 (312).
- With the factory values of the small one and without a queue, the process adds up to at most 14.5 times. It measures
  13.4 to 13.5; the margin, 7%, is for the loaded machine (the third round of ADR 0175 measured
  up to 6% more under load).

**The target, and its why.** What the issue calls "the 15 times" has two parts. The engine's (what
it builds inside) can be lowered here, and it went down: from 312 to 200 MiB of thread, 36% less, and the
engine takes 1.5 s instead of 2.2. The other part is the rows: those of the process (4.9 times) and their copy
in the thread (2.4 times), which this PR does not change. That is why the target is set in what the engine needs
(4.5 times) and in what the process adds up to with the new cap (14.5), and not in the whole 15 times.

## Measured after the fix (first round; the second, further below)

With the queue full (`… --hilo --talla=<talla> --relleno=430 --cola`, `--memoria=256` before changing
`SIZE_MACHINES`; it is the same value):

| Case                                  | The shapes add up to    | Budget |
| ------------------------------------- | ----------------------- | ------ |
| Small, cap 256, queue full, 3 runs    | 691, 671 and 673        | 896    |
| Small, cap 256, without queue, 3 runs | 665, 667 and 673        | 896    |
| Small, cap 224, queue full            | 674                     | 896    |
| Medium, queue full                    | 1,745                   | 2,816  |
| Main, small, cap 384, queue full      | 766                     | 896    |
| Main, small, cap 256, without queue   | the thread falls at cap | 896    |

Before, in ADR 0175: small with the queue full, 775 to 780; medium, 1,995 and 2,019.

**The hypothesis of 1,152 MiB for the app in the small size holds**: with the queue full, the app adds up to
671 to 691 MiB against 896, 205 MiB of margin. **It could go down to 1,024** (768 for the shapes), but the
margin would be left at 77 MiB without load, as short as that of the third round of ADR 0175. It is not lowered
until measuring with the machine loaded and the Postgres side, in the closing measurement of F2.

**Not every factory result admits shapes in the small one.** 100,000 rows of 50 numbers take up 37.2
MiB of JSON and weigh 151.4 MiB according to `resultMemoryBytes` (each number counts its box):

```
pnpm exec tsx -e 'import { resultMemoryBytes } from "./packages/query/src/result-memory.ts"; const rows = Array.from({ length: 100000 }, (_, i) => Array.from({ length: 50 }, (_, j) => ((i * 50 + j) % 1000000) / 100)); const json = rows.reduce((s, r) => s + JSON.stringify(r).length + 1, 1); console.log((json / 2 ** 20).toFixed(1), (resultMemoryBytes({ rows }) / 2 ** 20).toFixed(1))'
```

They go over the 96 MiB of `SHAPE_ROWS_MB`: their shapes come out with `shape_too_heavy` (`limit: "rows"`). In
the small one some 63,000 rows of that width fit. `docs/installation.md` says so.

## How it was checked that no shape changes what it delivers

- The engine suite (`shape.test.ts`, `shape-page.test.ts`, `shape-cost.test.ts`,
  `compare.test.ts`) and the test that ties the check on publishing (`page-shape-check.test.ts`, ADR
  0177) pass without touching them.
- A random comparison of the new engine with that of main (a script outside the repo, in the body of the
  PR): 240,000 cases (seeds 5 to 16, 20,000 each) with rows, shapes and slots at random,
  null and out-of-type values; 61,696 give a result and the rest an error. The two engines give the
  same in all, also the same error.

## What is assumed, and what happens if it fails

- That V8 keep without a box an array built with `push` that only has numbers. If not, the column
  takes up more (a box of 16 bytes per number), inside the heap: the cap counts it and the shape that does not
  fit comes out with `shape_too_heavy`. The rule of 4.5 times would give red.
- That each column be released only after its last reader. If one were read afterwards, the engine
  fails with an internal error (the request comes out with `shape_worker_failed`), never with a half number.
  The random comparison with partial slots found none.
- That the cap of 256 be enough for any request that fits in the 96 MiB of rows. One that does not
  fit comes out with `shape_too_heavy` (`limit: "memory"`), as before with 384.

## Second round: the rows travel to the thread in a table by columns

After the first round, what weighed most was the rows: those of the process and their clone in the
thread. This round changes how they travel, not how they are read.

### The rows are measured as the app reads them

`shape-measure.ts` now builds the rows as `result-cache.ts` reads them (`--generador=json`, by
default). The cache file is built compressed before measuring, and is read with `gunzipSync`,
`toString` and `JSON.parse`. That way each text is its own and the heap ends up as in the app. `--generador=guion`
is that of the first round.

### What was decided

**1. The rows travel in a table by columns** (`packages/query/src/packed-rows.ts`):

- It is a single `ArrayBuffer`. Each column keeps, per row, a mark of the value (null, false,
  true, number, text or other) and the number in a `Float64Array`, which keeps `-0` and `NaN`.
- Each distinct text is kept once (a dictionary), in latin1 if it fits in one byte per letter and if
  not in UTF-16 as it is, with its loose surrogates.
- A column whose distinct texts go over `max(256, filas / 4)` drops the dictionary and keeps each
  text in the order of the rows. With almost all texts distinct, the `Map` of the dictionary would weigh
  as much as the texts.
- What is not text, number, boolean or null (an object or a list of a `json` column) goes
  apart, in `others`, and travels with the structured clone.
- The engine reads the table cell by cell (`shapePacked`) by the same path as the rows
  (`shapeResult`): they share `shapeOf`.

**2. The thread receives in each turn a copy of the table, transferred, and detaches it on finishing**
(`copyForTurn`, `releasePacked`, `worker-serve.ts`). A detached buffer (`transfer(0)`) is freed
at once, without waiting for the thread's collector. The request is built only when its turn at the thread comes
(`TurnRequest`, `worker-pool.ts`); if it does not get sent, the group detaches its buffers.

A `SharedArrayBuffer` (a single table for all turns) was not used: an idle thread does not clean, and
the memory of a shared buffer only comes back when all who have it release it. It was tested in
the second round with a loose script that did not stay in the repo, so its figures do not go here.
`worker-pool.test.ts` tests that the copy is detached, also when the turn fails or does not get
sent.

**3. The table is built in batches that yield the turn** (`packRowsInTurns`). Building it in one go took
145 to 152 ms and went over the 150 ms cap of the timer. Each batch runs at most `PACK_SLICE_MS`
(8 ms) plus a block of 512 rows. All the builds of the process share one turn (`SharedTurns`):
in each loop iteration the batch of only one runs. If each build yielded with its own
`setImmediate`, Node would run in the same iteration the batches of all those waiting. A probe with 20
builds of 30,000 rows at once and a timer of 10 ms (`zz-turnos.mts`, in the body of the PR)
shows it: without the shared turn, the timer waited 151 ms extra; with it, 6. With the machine
busy with a local control, 153 to 297 ms against 23 to 60 (three runs of each). That probe did not
stay saved; that of the body of the PR was redone in the third round with `yieldTurn` (`pnpm exec tsx
zz-turnos.mts <compartido|propio>`, outside the turn, with a load of 12 to 15): 142 to 154 ms extra
with its own `setImmediate`, 8 to 19 with the shared turn.

**4. What a request weighs** (`packedWeight`) is the most between what its rows weigh
(`resultMemoryBytes`, the usual calculation) and its table plus `others`. It never counts less than before,
so the size caps still hold. The request is opened with the weight of its rows at once
(`rate_limited` still comes out without waiting). If the table weighs more, it grows (`grow`, `worker-pool.ts`):
it throws `shape_rows_full` if it does not fit now, and if it would not fit even alone, its shapes come out with
`shape_too_heavy` (`limit: "rows"`).

**5. The request does not keep the rows.** `ShapeRunner.run` builds the table and no function that waits
names the request. `runShapedQuery` returns the shapes without `await`, so it does not keep the rows while
they wait. The test «no quedan guardadas mientras el pedido espera su hilo» (`shape-runner.test.ts`)
checks it with a weak reference and the collector, and gives red if `run` names the request in the
closure that follows the build.

### Measured

M1 Pro, Node 24.22.3, small size (one thread of 256 MiB), commit `2b2a9f29`. Stages, with three runs
per stage, median:

```
pnpm exec tsx packages/query/src/measure/shape-measure.ts Etc/GMT+3 --hilo --talla=small --relleno=430 --etapas --viaje=<tabla|filas> [--variante=textos-distintos]
```

| Stage (adds to the process, per byte) | Rows, as before | Table          | Table, distinct texts |
| ------------------------------------- | --------------- | -------------- | --------------------- |
| `filas`                               | 206 (4.1)       | 224 (4.5)      | 267 (5.4)             |
| `hilo`                                | 244 (4.9)       | 262 (5.3)      | 303 (6.1)             |
| `copia`                               | 365 (7.3)       | 271 (5.4)      | 325 (6.5)             |
| `motor`                               | 641 (12.9)      | 574 (11.5)     | 622 (12.5)            |
| `salida`: the whole process           | **654 (13.1)**  | **582 (11.7)** | **619 (12.4)**        |
| Thread heap at `copia`                | 196             | 32             | 33                    |
| Smallest thread cap that is enough    | 208             | 136            | 184                   |

Why each one changes:

- **`filas`** goes up 18 MiB with the table: while it is built the rows and the table live together (10.7 MiB, or
  51.4 with distinct texts, outside the heap). The rows live 68 MiB in the heap.
- **`copia`** goes down from 121 MiB (2.4 per byte) to 9 (0.2), or 22 with distinct texts. The thread no longer
  builds 70 MiB of rows in its heap: it receives the table outside it.
- **`motor`** weighs the same (some 300 MiB): the thread lets its heap grow until near the cap before
  cleaning. But it needs less cap, because the rows are not in its heap.

Each case, three loose runs (`… --hilo --talla=small --relleno=430 --viaje=<tabla|filas>
--variante=<completo|textos-distintos> [--cola]`):

| Case (the shapes add up to)   | Rows, as before | Table       | Budget |
| ----------------------------- | --------------- | ----------- | ------ |
| Without queue                 | 654 to 656      | 572 to 575  | 896    |
| Without queue, distinct texts | 656 to 676      | 611 to 636  | 896    |
| Queue full                    | 645 to 677      | 568 to 600  | 896    |
| Queue full, distinct texts    | 674 to 689      | 630 to 638  | 896    |
| Timer, extra                  | 22 to 41 ms     | 15 to 25 ms | 150 ms |

With distinct texts, the request weighs the same (90.0 MiB against 89.9): its table of 51.4 MiB weighs less
than its rows, and the request counts what they weigh.

### The target, and its why

The rule (`shape-measure.test.ts`, «la memoria por byte de filas no vuelve a subir») runs the two
variants with the small size:

| Target                                       | Repeated texts       | Distinct texts       | Rows, as before |
| -------------------------------------------- | -------------------- | -------------------- | --------------- |
| The thread fits in a cap of N times its rows | 3 (needs 2.7)        | 4 (needs 3.7)        | needs 4.2       |
| Thread heap and table, just copied           | 2 (measures 0.9)     | 2 (measures 1.7)     | 3.9             |
| The whole process, without queue             | 12.5 (measures 11.5) | 13.5 (measures 12.8) | 12.7 to 13.6    |

- **The thread and the copy** are what this round lowered, and they do not depend on the machine load: V8 cleans
  everything before giving up, and the copy is what the thread has alive. Both give red with
  `--viaje=filas`.
- **The process** goes down from 13.1 to 11.7 times with repeated texts, and from 13.2 to 12.4 with distinct ones. The
  target leaves an 8% margin for the loaded machine (the third round of ADR 0175 measured up to 6%
  more). With repeated texts it gives red with `--viaje=filas`, but by little: in the run of the rule,
  the rows of before measured 12.7 against 12.5. With distinct texts, it does not give red: the margin eats
  the difference. That target only takes care that it not go up from today's.
- The target is not what the whole issue asked ("some 15 times" to "quite less"). What is measured ends
  at 11.7 times; the rule that takes care of it (`VARIANT_RULES` in `shape-measure.test.ts`) gives red from
  12.5 (13.5 with distinct texts), with margin for the noise of the measurement.
  What is missing is reading the rows, which this round does not touch (below).

The table lives outside the thread heap, so `resourceLimits` does not count it. It is bounded by the weight of the
request: the table is at most what the request weighs, and the requests in progress add up to at most
`SHAPE_ROWS_MB`.

### How much the process would go down if the rows were read directly into columns

`--viaje=directo` builds the table before starting to measure, releases the rows and adds by hand the bytes of
the table. It is as if the cache file were read directly into the table, without rows:

| `--viaje=directo`, three runs | The shapes add up to | Per byte |
| ----------------------------- | -------------------- | -------- |
| Repeated texts                | 318 to 325           | 6.5      |
| Distinct texts                | 422 to 428           | 8.5      |

It would go down some 250 MiB with repeated texts and some 200 with distinct ones. It is a floor: it does not count what
reading the file spends (in the app, the decompressed file and its text, some 100 MiB that today are there too).
It asks for changing `result-cache.ts` (`packages/platform`) and, for what arrives from the source, the contract
of the connector (`rows: Row[]`). It is a decision of the team: it was not done here.

### The small size, with the queue full

It adds up to 568 to 600 MiB, or 630 to 638 with distinct texts, against 896. **The hypothesis of 1,152 MiB for
the app holds**, with 258 MiB of margin in the worst case. **It could go down to 1,024** (768 for the
shapes): the margin would be left at 130 MiB, 17%. It is not lowered here: the closing measurement of F2 measures
with the machine loaded and the Postgres side, and it is the one that decides.

The medium one, with the queue full, adds up to 1,397 MiB against 2,816 (in the first round, 1,745):
`… --hilo --talla=medium --relleno=430 --cola`, one run.

### What is assumed, and what happens if it fails

- **What lasts only a while is not counted in the weight of the request**, as the clone of the
  rows was not counted before. While the table is built the rows and the table live together; while a turn runs, the
  table and its copy in the thread. Each is at most what the request already reserves. So that of the
  requests in progress is at most double what is reserved. The measure with the queue full shows that it fits:
  638 MiB against 896. If it did not fit, the process would go over the memory of its size and the system would
  terminate it. The requests in progress are lost, which whoever asks retries; no saved data is
  lost or corrupted.
- **The rows do not change while the table is built** (those of a result are not touched after
  reading them). If they changed, the filling notices and the request fails with «The rows changed while they were
  being packed», instead of writing out of its place (`packed-rows.test.ts`).
- **A block of 512 rows builds in much less than 150 ms.** With 100,000 rows, the whole build takes
  65 to 152 ms spread in batches (each run says it). If a block took longer, the timer would
  show it in `shape-measure.ts`, and the process would take longer to attend; nothing is lost.
- `tsconfig.base.json` and `apps/web/tsconfig.json` add `ES2024.ArrayBuffer` to `lib`, for
  `ArrayBuffer.prototype.transfer`. Node 24 has it: `releasePacked` and its tests use it, which
  run with the repo's Node.

## Third round: the check of a page, as fast as before

The gate of the second round gave red for a test the PR does not touch:
`page-review-pool.test.ts`, «mientras revisa, el proceso sigue atendiendo». It was not the load: it was the
engine.

### What was measured

The check of the page of that test (60 widgets of 11 shapes, 50 candidates per variable, 400
columns, without rows) calls `shapeResult` some 33,000 times. In each call, `shapeOf` built one
work column per source column, each with its own closure. With tsx, which is how the
tests and the thread of the tests run, each closure also goes through `__name`, the helper that keeps
function names (the CPU profile showed it).

Inside the turn, with a copy of main (19d7f792), the branch before the fix (a1965954) and the branch
after (0b5c0e12), alternated. The script (`todo.sh`), the check without threads (`zz-bench-683.ts`) and the
probe of the test are in the body of the PR:

| Check of that page                               | main                 | Before               | After                |
| ------------------------------------------------ | -------------------- | -------------------- | -------------------- |
| Without threads, with tsx (5 runs of 3)          | 1.34 to 1.76 s       | 4.06 to 4.65 s       | 1.47 to 1.98 s       |
| Without threads, compiled without names (3 of 3) | 1.31 to 1.54 s       | 1.54 to 1.75 s       | 1.39 to 1.56 s       |
| The test, without load (8 runs)                  | 8 of 8, 1.7 to 1.8 s | 8 of 8, 4.4 to 4.6 s | 8 of 8, 1.8 to 2.0 s |
| The test, one burner per core (6)                | 6 of 6, 2.4 to 2.8 s | 0 of 6               | 6 of 6, 2.7 to 2.9 s |
| The test, two burners per core (6)               | 1 of 6               | 0 of 6               | 1 of 6               |

The test fails by vitest's 5 s deadline, not by its assertion: it counts hundreds of thousands of loop
iterations, and asks for more than 100. Compiled as in production, the branch before was 12 to 17% slower
than main; with tsx, almost three times.

### What was decided

Without grouping, the source columns have no work column: `cellOf` reads them from their source
row (`kept`) when they are asked for. In `cells` remain, from position `fromRows`, those of grouping
(`SourceColumn`, a class with `get` on the prototype), the measures and the calculated ones. A call without
rows no longer builds anything per column, like the engine of before. The engine suite, `page-shape-check` and
`packed-rows` pass without touching them.

With two burners per core, the test fails in main too: it takes it 4.6 to 5.0 s against a deadline
of 5. That is not from this PR: it belongs to the tests that fail with the machine loaded.

## Changes from the review (2026-11-28)

The own review (Opus 5.5, high effort) found nothing serious and did not change code. What it ran:

- A random comparison wider than the builder's: main's engine against the new one, over
  the rows and over the table (`shapePacked(packRows(…))`), with `keep`, `compare`, `json` cells,
  missing cells, short and long rows, repeated column names, texts outside latin1 and
  loose surrogates, calculated ones that read calculated ones and tables of 300 to 1,200 rows (they drop the
  dictionary). Seven seeds of 20,000 cases: 0 differing, in the results and in the errors.
- The suite of `@mixto/query` (714) and `shape-runner`, `worker-pool`, `page-review-pool` and
  `query-shape` (71), green inside the turn.
- The new rule of `shape-measure.test.ts` with `--viaje=filas`: 5 of the 6 give red, as the
  PR says. That of the process with repeated texts gives red by little (12.7 against 12.5).
- This section, the header and the log line are the only things that changed.

"The target stays at 11.7" said what was measured as if it were the rule, which is 12.5 times: the
orchestrator corrected it before the control, in "The target, and its why". And no test compares `shapePacked`
with `shapeResult` over the same rows: what takes care of it is that both share `shapeOf` and that
`packed-rows.test.ts` compare cell by cell.

## For the tasks that follow

- **What weighs most now is reading the rows**: `filas` is 4.5 of the 11.7 times. Reading them directly into the
  table would lower the process to some 6.5 times (8.5 with distinct texts), according to `--viaje=directo`.
  It asks for changing `result-cache.ts` and the connector contract: the team decides it.
- Sending the thread only the columns the shapes name (in the worst case, 4 of 8) would shrink the
  copy. With the table, the copy is already small (0.2 to 0.4 times), so it would help little.
- The worst case fits in a thread of 184 MiB (distinct texts). That of the small one could go down from 256 to
  some 224: with cap 200, the process adds up to 542 MiB instead of 582 (`--etapas`, the last line). It is
  measured with the machine loaded before lowering it.
- With less memory per request, the small one could raise `SHAPE_ROWS_MB` (the 151 MiB of 50
  numbers would fit) or lower the app memory to 1,024. Both things are measured with the machine loaded.
- The medium and the large one could lower their cap of 1,024 with the same bisection (`--etapas
  --talla=medium`).
- Weighing the rows (`resultMemoryBytes`) is still synchronous, as in main: some 24 ms per request
  of 100,000 rows, before opening it. A page with many large requests at once adds them up. Reading
  the rows directly into the table would remove it too.

## Correction of the measure of the copy (27-Dec-2026)

The target of the copy also counted what the thread takes up on loading its code. V8 doubles in one jump the young
part of the heap (from 16 to 32 MiB), and 0.1 MiB more of code, of any package the thread
imports, was enough for the jump to sometimes fall before measuring: the heap read 33 or 52 MiB and the target gave red
without the copy having changed. It appeared with the formulas (ADR 0228). Now the `copia` stage counts
only what the heap grows since the code is loaded. Even with the jump inside it measures up to 0.6
and 1.4 times, and with the rows of before, 3.7: the target of 2 still separates the two.
