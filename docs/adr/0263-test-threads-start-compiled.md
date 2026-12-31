# 0263. The test threads start already compiled

Phase and task: -

Date: 2026-12-27. Status: accepted. Touches only tests: not the product, nor
`pnpm-lock.yaml`, nor migrations.

## Context

In the check, `query-shape` :: «varias formas salen de un resultado…» was cut at
5 s with its neighbors at 150 ms or less. It is the first of the file that asks for a shape, and the shapes
run in a thread (ADR 0175).

In the tests that thread loaded TypeScript with `tsx`, so on starting it resolved and compiled all
that it imports before serving. Measured in the cloud (4 cores):

| How the shape thread starts           | Without load  |
| ------------------------------------- | ------------- |
| Empty thread                          | 40 to 60 ms   |
| With `tsx`, loading `shape-worker.ts` | 670 to 880 ms |
| Already compiled into one file        | 90 to 130 ms  |

With 32 CPU burners, the first shape of the file took 3.9 to 4.2 s and the following ones 2 to
28 ms. With 40, the test was cut with the same error as in the check, `Test timed out in 5000ms`. The
cost is paid again each time a thread ends and another starts: in one of those runs
«la misma consulta en tres conexiones…» failed that way too.

It is not an endless wait nor a failure of the product: with more time it always finished, and the app does not
use `tsx` (Next delivers the thread compiled).

## Decision

`server/testing/compiled-worker.ts` compiles the thread with `esbuild` on loading each test
file, outside the deadline of any test, and returns an `--import` that hands Node what was
compiled when the thread asks for its source. All the app tests that start a thread use it.

- The product does not change: it still asks for `new URL("./shape-worker.ts", import.meta.url)`.
- What is compiled travels in the arguments of the thread and is not written to disk.
- A guard (`compiled-worker.test.ts`) fails if a test file that starts threads names
  the `tsx` loader between quotes. It looks at the text: a name assembled from parts escapes it.

No deadline was raised.

## What is assumed

- **That `esbuild` compiles the thread as the app does.** The walks still test the thread that
  Next builds.
- **That what remains fits in 5 s.** With 40 burners, the first test of `query-shape` went from
  4.5 to 6.5 s (two cuts in five runs) to 2.9 to 3.6 s (none). The rest is the work of the
  test: with a considerably more loaded machine it would be cut anyway, like any other.

## What is still without a cause

`query-run` :: «con tope 1, la segunda consulta espera a la primera…» (check) does not use
threads. It was not reproduced: 1.4 to 2.2 s in 48 runs with burners and databases being created and deleted,
and 1.5 s with the whole app suite loaded. Reading the slot distribution, no wait
without a way out was found. Now, if it fails, it notes which queries finished, which slots were left taken and what each
database session was doing, read through a separate connection.
