# Size targets

F0, task 17. Date: 2026-11-17. Status: hypothesis.

Mixto Lab is installed on each customer's servers, and not all customers are the same
size. These three sizes set what scale is measured against in every phase. They are
**hypotheses**: with a whole page, only the rows per query of the small one have been measured. Each
phase measures against them at its close and corrects them with what it measured.

They are not limits. The app does not refuse to go past them; the caps that cut a query (rows,
bytes, time) are configuration of each installation. A target says "with this it has to run
well"; a cap says "this does not get through".

## The three sizes

| Measure            | Small   | Medium    | Large     |
| ------------------ | ------- | --------- | --------- |
| Concurrent users   | 10      | 100       | 500       |
| Pages              | 50      | 500       | 5 000     |
| Rows per query     | 100 000 | 1 000 000 | 5 000 000 |
| Schedules per hour | 60      | 600       | 3 000     |
| Own store (GB)     | 5       | 50        | 500       |

The same numbers live in `packages/core/src/size-targets.ts`, so that the load tests
read them from there. A test fails if this table and that file do not say the same.

## What each measure counts

- **Concurrent users.** People using the app in the same minute: opening pages, filtering,
  exporting or asking the agent. It is not the total number of accounts, which is usually several
  times larger.
- **Pages.** Published pages in the whole installation, adding up its workspaces. It weighs
  on navigation, search, the per-page permission and the usage screen.
- **Rows per query.** Rows that a single query brings to the engine and keeps in the cache. Fewer
  reach the screen: the grid paginates and the charts aggregate.
- **Schedules per hour.** Data refreshes, alerts and deliveries that run in one hour, with
  the heartbeat and the cleanup aside. It weighs on the job queue and on the installation's
  scheduler.
- **Own store (GB).** What the app keeps on its own: materialized results and
  uploaded files. It does not count the customer's sources, which live in their own databases.

## Who each size fits

Made-up examples to get your bearings, not customers.

| Size   | What it looks like                                  | Machines assumed                                                                |
| ------ | --------------------------------------------------- | ------------------------------------------------------------------------------- |
| Small  | An analytics team or a small company; a few sources | One instance with 2 GB of memory and Postgres on the same machine               |
| Medium | Several areas of a company, each with its own space | Two 4 GB instances and a separate Postgres with 4 cores and 16 GB               |
| Large  | A whole company with many branches or subsidiaries  | Four or more 4 GB instances, a shared cache and a Postgres of 8 cores and 32 GB |

The machines are the minimum with which the size should run well, and they are hypotheses too. The
installation guide (task 16) starts from them.

## An instance's memory

What the app can take up on an instance of each size, the threads that compute the shapes of
the pages with their memory cap, and what the rows of the shape requests in flight can take
up ([ADR 0175](adr/0175-shapes-run-in-threads.md)). The threads, their cap and the rows are the
factory values of `SHAPE_WORKERS`, `SHAPE_WORKER_MEMORY_MB` and `SHAPE_ROWS_MB` when the
installation declares its size in `INSTALLATION_SIZE`.

| Memory                           | Small | Medium | Large |
| -------------------------------- | ----- | ------ | ----- |
| App memory (MiB)                 | 1152  | 3072   | 3072  |
| Shape threads                    | 1     | 2      | 2     |
| Memory per thread (MiB)          | 256   | 1024   | 1024  |
| Rows of requests in flight (MiB) | 96    | 768    | 768   |

- **App memory.** It is a hypothesis, like the sizes. In the small one, 1,152 MiB of the 2 GB
  machine, and the other 896 for Postgres and the system, which run on the same machine. The
  Postgres side was not measured: it gets corrected in the closing measurement of F2. It used to
  be half (1,024); the fourth round of ADR 0175 measured that, with the heaviest factory shape, the
  app did not fit in it. In the medium and large ones, the 4 GB instance minus 1 GiB for the system
  (Postgres is separate).
- **Of that memory, 256 MiB belong to the app server without shapes** (`APP_SERVER_MEMORY_MB`):
  measured, 170 MiB freshly started and 196 MiB after serving pages, rounded up.
  The rest is for the shapes.
- **The threads, their cap and the rows in flight** are those that leave room for the heaviest
  shape the document admits, over the largest factory result, on all threads at once and with the
  queue full, within what remains for the shapes. Each request in flight weighs the larger of what
  its rows take up in the process memory (`resultMemoryBytes`, `@mixto/query`, a ceiling) and the
  column table in which they travel to the thread (`packedWeight`); the largest factory result
  weighs 90 MiB that way. It is measured by `pnpm exec tsx
  packages/query/src/measure/shape-measure.ts <zona> --hilo --talla=<talla> --relleno=430 --cola`,
  and `shape-measure.test.ts` fails if it goes over.
- **The heaviest shape used about 15 times what its rows weigh** (some 50 MiB of rows in JSON
  took the process to about 765 MiB). Since ADR 0189 the engine works by columns and the rows
  travel to the thread in a column table: the worst case needs 136 MiB of thread (184 with all
  texts different) instead of 312, and the small one's thread went down from 384 to 256 MiB. With
  the queue full, the small one adds up to 568 to 600 MiB (11.4 to 12 times), and 630 to 638 with
  all texts different. What is left is mostly reading the rows
  ([ADR 0189](adr/0189-the-shape-engine-works-by-columns.md)). The app's 1,152 MiB hold up;
  lowering them to 1,024 is decided after measuring with the machine under load.

The same numbers live in `SIZE_MACHINES` and `APP_SERVER_MEMORY_MB`
(`packages/core/src/size-targets.ts`). A test fails if this table and that file do not say the
same.

## How they are used

1. Each phase, in its closing task (the "measuring against the bar" one), runs the measures that
   fall to it in the matching size and writes down the result in the log below.
2. If what was measured falls far from the target, it gets corrected: either the app is improved
   within the phase, or the target is changed with its reason. Changing a target means changing
   this file and `size-targets.ts` in the same change.
3. A load test uses the numbers in `size-targets.ts`, it never writes them again.

Which phase measures each measure first:

| Measure            | First measurement                              | Why there                                                  |
| ------------------ | ---------------------------------------------- | ---------------------------------------------------------- |
| Concurrent users   | F1, task 24 (engine load), with the large size | It is the first time many people ask for data at once      |
| Rows per query     | F1, tasks 17 and 21                            | The engine, the cache and the load of large files arrive   |
| Own store          | F1, tasks 16 and 21                            | The materialization store arrives                          |
| Pages              | F3, at the close                               | The builder, navigation and the per-page permission arrive |
| Schedules per hour | F4, at the close                               | Refreshes, alerts and scheduled deliveries arrive          |

## Measurement log

Each row is a real measurement, with the date and where it was measured.

The speed of a page is measured on the reference page: twelve widgets and 89,120 lines of sales, with one person. Each time is the
median of the 95th percentiles of three rounds. How it is measured, where the time goes and what was not measured are in
[ADR 0313](adr/0313-the-speed-of-a-page-is-measured-on-a-reference-page.md). The rows that say 0315 are after
[ADR 0315](adr/0315-a-saved-copy-calculates-the-shapes.md), and the medium size has the same page over 980,320 lines.

| Date       | Phase | Size   | Measure                                | Target   | Measured | Notes                                                         |
| ---------- | ----- | ------ | -------------------------------------- | -------- | -------- | ------------------------------------------------------------- |
| 2026-12-30 | F2    | Small  | Opening a page, from a saved copy      | 1,500 ms | 962 ms   | Mac M4 Pro, 24 GB. Meets it                                   |
| 2026-12-30 | F2    | Small  | Opening a page, from the cache         | 1,500 ms | 691 ms   | The same. Meets it                                            |
| 2026-12-30 | F2    | Small  | Changing a filter, from a saved copy   | 300 ms   | 640 ms   | The same. **Misses it**: it reads all the rows again          |
| 2026-12-30 | F2    | Small  | Changing a filter, from the cache      | 300 ms   | 355 ms   | The same. **Misses it** on going back to all; 277 on choosing |
| 2026-12-30 | F2    | Small  | Initial load of the viewer, compressed | 200 kB   | 198.7 kB | GitHub, at c38556a. Meets it by 1.3 kB                        |
| 2026-12-30 | F2    | Small  | Opening a page, from a saved copy      | 1,500 ms | 549 ms   | The same Mac, 0315. Meets it                                  |
| 2026-12-30 | F2    | Small  | Changing a filter, from a saved copy   | 300 ms   | 162 ms   | The same, 0315. Meets it: the copy does the grouping          |
| 2026-12-30 | F2    | Medium | Opening a page, from a saved copy      | 1,500 ms | 1,029 ms | The same, 0315. Meets it                                      |
| 2026-12-30 | F2    | Medium | Changing a filter, from a saved copy   | 300 ms   | 828 ms   | The same, 0315. **Misses it**: it was 2,359                   |
