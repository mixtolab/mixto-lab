# 0158. In the queue with a full connection, the deadline only catches a hang

Phase and task: Fix

Date: 2026-11-26. Status: accepted, reviewed. Fix (N3). Touches a sensitive path: changes tests of
`apps/web/src/server/query-jobs.test.ts`. The product is unchanged.

## What was happening

Under load, tests in the «la cola con una conexión llena» group exceeded Vitest's 5 s: E3, both E1s,
«una consulta larga más vieja entra antes…» and «lo de primer plano se honra…». Another change declared
them `falla-con-carga`.

## First: what accumulates between tests

Suspicion: `beforeEach` leaves state (people, connections, rows) slowing each later test: E3 took 1.4 s
alone and 1.9 to 4.5 s in the file. Measured before touching any deadline. **Not the cause.**

The deciding measurement (**group alone vs whole file**, "How to repeat", B): in the whole file the
group runs after 67 tests leaving people, connections and rows; alone it starts from a database without
them. Under gate load, 5 alternated pairs, with the group's 15 tests of 500 ms or more (excluding the
signal subgroup, which deliberately waits 5 s on locks):

| Pair                               | 1    | 2    | 3    | 4    | 5    |
| ---------------------------------- | ---- | ---- | ---- | ---- | ---- |
| Sum in the file / sum of the alone | 1.03 | 1.31 | 1.01 | 1.67 | 0.74 |

Median 1.03, with pairs both ways. Per test, the in-file median over the group-alone one ranges 0.69 to
1.16 (E3, 1.05). Pairs differ by slow stretches, hitting either.

Also, with an instrumented file copy ("How to repeat", A):

- E3 runs the same statements alone and at position 72: 1418 and 1417.
- Without load, E3 takes **less** inside the file (274 ms) than alone (354, 360 and 369 ms).
- At file end there are 627 people, 461 connections and about 3300 live rows in a 12 MB database. Under
  load, per-statement time over 10-test stretches rises and falls between runs without growing with
  position (positions 90 to 99 always high from deliberate lock waits).

**The 1.9 to 4.5 s were observed:** across 20 whole-file runs (below), E3's median was 1.7 s, peaking at
3.9 s. What fails is comparing them with an E3 alone measured at another time: load does not give equal
batches. Also in those 20, dividing each test by its unloaded time, positions 69 to 85 rise more (median
4.2 vs 2.2 to 3.1 elsewhere; `cociente.py`). Position there is confounded with test type (they chain the
most statements); the pairs above separate them: without the 67 prior tests they take the same. **Where
the slow stretches come from was not measured:** CPU, Docker's VM or its 4 GB.

Time is explained by the number of sequential statements times each one's current duration. Unloaded,
these tests chain:

| Test                                   | Statements |
| -------------------------------------- | ---------- |
| E5b                                    | 2830       |
| head of the line (25 connections full) | 2680       |
| E1s with the eight runners busy        | 2258       |
| E1s in server mode                     | 1587       |
| E3                                     | 1417       |
| an older long query…                   | 1071       |
| foreground work is honored…            | 877        |

The review report's "some 60 queries" were round trips seen from the test, not statements.

## Second: the clocks underneath

No test in the issue **measures** time: they count task calls and wait for events, so none needs its own
clock. But besides Vitest's deadline, two others expired depending on machine speed:

1. **`directWaiter`**, the direct-queue waiter, used the dependencies' max wait: `maxWaitMs: 2000`. The
   product counts it from arrival on its clock, and the waiter only wakes when the test says. If on
   waking 2 s have passed and it is still not its turn, `acquireSlot` rejects it. **Seen under load:**
   in one of the second series' 5 runs, «nunca para siempre» took 2.8 s and failed with `rate_limited`
   (`connection_busy`). Not one of the issue's, but it reddened the file with any Vitest deadline.
2. **`until`** cut off at 8 s (20 s in the E1s' three waits). With Vitest at 5 s the 8 s never fired
   first. Raising the test deadline made them the speed limit.

## Decision

One file constant, `HANG_LIMIT_MS = 120_000`: the hang cap. Three things use it, so none expires first
merely because the machine is slow:

- the «la cola con una conexión llena» group deadline, set on the `describe`;
- `until`'s default cutoff (the three `20_000` removed);
- `directWaiter`'s max wait. The test signal cuts it earlier if the test expires.

E5b and "head of the line" already had their own `120_000`, now inherited from the group. The global 5 s
deadline is untouched (ADR 0042). The signal subgroup's three `15_000` stay.

The deadline applies to the group, not just the issue's tests (**proposal**: the plan asked for the
latter). The rest are the same kind: they chain hundreds or thousands of statements and measure no time.
Fixing only those seen failing left E1, the third runners one or «un refresco sin lugar por la mitad…»
(790 to 1300 statements) for the next slow machine.

**Why 120 s.** The group's two longest already used it. The longest measured under load took 13 s ("head
of the line", probe on).

## Checked

Waiting for load to jam the machine is no test: the failure does not reproduce on demand. It was
provoked by delaying each statement ("How to repeat", C). Each guard was removed separately:

| What is run                                          | Delay | File                                   | Result                                               |
| ---------------------------------------------------- | ----- | -------------------------------------- | ---------------------------------------------------- |
| E3, the two E1s, "older…" and "foreground…"          | 10 ms | the old one                            | all 5 red, `Test timed out in 5000ms`                |
| the same                                             | 10 ms | the new one without the group deadline | all 5 red, the same                                  |
| the same                                             | 10 ms | the new one                            | 5 of 5 green, from 5.9 to 15.9 s                     |
| the 5 using `directWaiter`                           | 10 ms | the new one with `maxWaitMs: 2000`     | «nunca para siempre» red, `connection_busy`; 4 green |
| the same                                             | 10 ms | the new one                            | 5 of 5 green                                         |
| the three of the eight runners (`E1s` and the other) | 80 ms | the new one with the old cutoffs       | one red, `timed out waiting`                         |
| the same                                             | 80 ms | the new one                            | 3 of 3 green, from 38 to 87 s                        |

With the whole file under gate load, one turn per run, without probe or `--testTimeout`: **20 of 20
green**, 102 tests each, 65 to 86 s per run ("How to repeat", D).

Those 20 had slow stretches. Their times are Vitest's, including `beforeEach` and `afterEach`, while the
deadline only cuts the body (in the 10 ms reds, tests cut at 5000 ms show 5.5 to 6.8 s or more). So they
do not say how many would have failed under the old deadline. They do say: in **7 of 20** some test
without its own deadline before this fix took over 5 s with hooks (`sobre5.py`): «E1s con las ocho
corredoras ocupadas…» in 4 (up to 7.2 s), «lo de primer plano…» in 1 (6.0 s) and two not in the issue,
«un refresco sin lugar por la mitad…» in 2 (up to 6.5 s) and «un refresco con su conexión llena…» in 1
(5.3 s). E3 reached 3.9 s. The group's longest was "head of the line", 10.6 s.

## What is assumed, and what happens if it fails

- That no group test takes 120 s when healthy. On a machine that slow, it goes red on time. No data lost
  or corrupted: the test has its own database.
- A hung group test is now detected at 120 s, not 5.
- `until` is shared with tests outside the group: of its 17 calls, 13 use the default cutoff and 4 their
  own. Vitest still cuts those tests at their deadline; one failing that way may leave its `until` loop
  querying up to 120 s (previously 8). Only in an already red run.
- A direct-queue waiter's row expires at 5 s (`WAITING_TTL_MS`) and is renewed only when the test wakes
  it. This does not change what tests check: the signal closes the direct queue, and a waiter waking
  with an expired row takes the slot or re-registers. Provoked: the 5 using `directWaiter`, with 80 ms
  delay, 5 of 5 green; bodies take 21.7 to 75 s, and in "older…" about 12 s per round, nearly all in the
  task call between two wake-ups ("How to repeat", C).
- The queue signal expires at `SIGNAL_TTL_MS` (120 s) without renewal. Group tests renew it on each task
  call, so expiry needs a single call as long as the whole deadline.

## For the tasks that follow

- In a non-timing test, no product deadline running during it may be short: max wait, lifetime or helper
  cutoff. Raising only Vitest's deadline leaves those underlying clocks.
- Other long tests keep 5 s. In the 20 loaded runs the slowest took 2.6 s. If one fails, treat it like
  these (ADR 0042, point 2).
- A probe counting `pg` statements must wrap both forms of `client.query`: `pool.query` calls it with a
  callback.

## How to repeat

All from the repo root, with `export MIXTO_PG_PORT=<puerto> && source ~/.mixto/entorno-base.sh`. Probe
and scripts stay outside the repo (`~/.mixto/relevos/612/`).

- **A. Probe** (`sonda.ts`, `poner-sonda.sh`): copies the test file to
  `apps/web/src/server/zz-sonda612.test.ts`, appending a `beforeEach` and `afterEach` that record per
  test its duration, statements (wrapping each pool connection's `client.query`) and database rows,
  people and connections. The copy is not committed. Unloaded:
  `SONDA_LOG=<salida> pnpm --filter @mixto/web exec vitest run src/server/zz-sonda612.test.ts`, and the
  same with `-t "E3: un refresco"` for E3 alone.
- **B. With load.** All runs use `con-carga.mjs` (`scripts/compuerta/carga.mjs`'s load, 12 processes),
  each with its `lockf`. Group alone vs whole file: `pares.sh 5` (the alone run adds
  `-t "la cola con una conexión llena"`; without probe or `--testTimeout`), summary with
  `pares.py ~/.mixto/relevos/612 5`. With probe A, E3 alone and whole file: `alternar.sh 5`, with
  `--testTimeout=180000` only to measure; summary with `resumen.py` and `pos2.py`. `cociente.py` divides
  D's 20 runs by an unloaded run.
- **C. Delay** (`demora.sh <ms> <patrón -t> <archivo>`; guard-less copies via `mutar.py`): the same
  probe with `SONDA_DEMORA_MS`, delaying each statement by that many milliseconds.
- **D. Twenty runs** (`veinte.sh 20`):
  `lockf -k ~/.mixto/ci-local.turno node con-carga.mjs bash -c '(cd apps/web && pnpm exec vitest run src/server/query-jobs.test.ts --reporter=verbose --expect.requireAssertions=true --allowOnly=false --retry=0)'`,
  twenty times. `sobre5.py` summarizes their per-test times.

## Changes from the review

Reviewed by: Opus 5.5 with high effort. The decision holds: the issue's tests do not measure time, and a
hang-only deadline is the fix, not a raised deadline renamed. But the group deadline reaches all 35
tests, including the two nested lock subgroups (a `describe`'s `timeout` is inherited by inner
`describe`s; checked with a minimal file), and not all were "of the same kind".

**Two tests implicitly measured time, via Vitest's 5 s.** They hold a lock throughout, and the product
promises to wait for it only briefly:

- «un refresco que no consigue a tiempo el candado…»: `REFRESH_LOCK_WAIT_MS`, 250 ms («nunca espera más
  que esto»), six waits;
- «una activa sin `last_granted` no va primero…»: `LOCK_WAIT_MS`, 250 ms, in writing the signal
  (`tryLockConnection`).

Under the group deadline, a multi-second wait passed. Provoked, uncommitted:

| Product mutation                                                      | main     | the PR        | with the review                                               |
| --------------------------------------------------------------------- | -------- | ------------- | ------------------------------------------------------------- |
| `REFRESH_LOCK_WAIT_MS = 3000`                                         | red, 5 s | green         | red: the bound stays above 2.5 s                              |
| `LOCK_WAIT_MS = 3000`                                                 | red, 5 s | green         | red: the bound stays above 2.5 s                              |
| the refresh sets `lock_timeout` to `3000ms` instead of its constant   | —        | green         | red: «persona: … expected 2987 to be less than 2000»          |
| the signal waits for the connection 3000 ms instead of `LOCK_WAIT_MS` | —        | green (6.2 s) | red: «… el candado de X … expected 2987 to be less than 2000» |

**The fix.** Both tests time the wait on their own clock, in the database: `longestLockWait`, from
another session, reads `clock_timestamp() - query_start` of the lock-waiting statement while the call
runs. It counts only lock wait, not other statements, so it does not grow on a slow machine. The bound
is eight times the stretch (2 s), and an assertion requires it stay under half of `SIGNAL_LOCK_WAIT_MS`:
raising the stretch makes the test say so. Under gate load, 10 runs of the two: 70 waits measured, 232
to 260 ms. Polling uses `until` and adds no new wait to the file.

It assumes a loaded machine's database does not delay a 250 ms `lock_timeout` cut by over 1.7 s. If it
did, the test goes red; nothing lost or corrupted.

**Checked and unchanged.**

- A real hang (a never-met `until` in «nunca para siempre», and a direct-queue waiter never woken in
  "older…"): red at 120 s with the PR, 5 s with main. Same `Test timed out` message, not saying which
  wait hung. No later test cascades, and the test signal cut off the waiter.
- A bad behavior (a direct-queue waiter missing the held query and taking its slot): 7 tests red by
  assertion in 4 s, with main and PR alike.
- `maxWaitMs` belongs to the product (`QUERY_QUEUE_WAIT_SECONDS`) and only decides when the waiter gives
  up: at 120 s each `acquireSlot` round behaves as at 2 s. The waiter's row expiring at 5 s does not
  change what is checked: on waking it enters its own plan even with an expired row (going last,
  `query-slots.ts`, `me`'s `createdAt`).
- Closing the other change does not need the slow stretches' origin: tests no longer depend on speed,
  and the pairs show it is not leftover state.

**For the tasks that follow.** Before raising a group's deadline, mutate the short product waits it
exercises (lock stretches) and confirm the red remains. Gate rule K2 (`scripts/compuerta/reloj.mjs`)
skips `{ timeout: … }` as a cap: that is how this happened.
