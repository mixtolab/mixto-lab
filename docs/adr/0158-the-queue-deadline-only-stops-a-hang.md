# 0158. In the queue with a full connection, the deadline only catches a hang

Date: 2026-11-26. Status: accepted, reviewed. Fix (N3).
It touches a sensitive path: it changes tests of `apps/web/src/server/query-jobs.test.ts`. It does not
change the product.

## What was happening

With the machine loaded, tests of the group «la cola con una conexión llena» went past Vitest's 5 s: E3, the
two E1s, «una consulta larga más vieja entra antes…» and «lo de primer plano se honra…». Another change left
them declared `falla-con-carga`.

## First: what accumulates between tests

The suspicion was that `beforeEach` leaves state (people, connections, rows) that slows down each following
test: E3 took 1.4 s alone and from 1.9 to 4.5 s inside the file. It was measured before touching any
deadline. **It is not the cause.**

The measure that decides it (**the group alone against the whole file**, "How to repeat", B): in the whole
file, the group runs after 67 tests that leave their people, connections and rows; alone, it starts from a
database with none of that. With the gate's load, 5 alternated pairs, with the 15 tests of the group that
last 500 ms or more (without the subgroup of the signal, which waits 5 s for locks on purpose):

| Pair                               | 1    | 2    | 3    | 4    | 5    |
| ---------------------------------- | ---- | ---- | ---- | ---- | ---- |
| Sum in the file / sum of the alone | 1.03 | 1.31 | 1.01 | 1.67 | 0.74 |

The median is 1.03, and there are pairs in both directions. Test by test, the median in the file divided by
that of the group alone goes from 0.69 to 1.16 (E3, 1.05). What changes from one pair to another are the
slow stretches, which fall on either of the two.

Also, with an instrumented copy of the file ("How to repeat", A):

- E3 makes the same statements alone as in position 72 of the file: 1418 and 1417.
- Without load, E3 takes **less** inside the file (274 ms) than alone (354, 360 and 369 ms).
- When the file ends there are 627 people, 461 connections and about 3300 live rows in a database of 12 MB.
  With load, the time of each statement by stretches of 10 tests goes up and down between runs and does not
  grow with the position (positions 90 to 99 come out high in all of them because they wait for locks on
  purpose).

**The 1.9 to 4.5 s were seen:** in the 20 runs of the whole file (below), E3 had a median of 1.7 s and got to
3.9 s. What does not hold is comparing them with an E3 alone measured at another time: the load does not give
two equal batches. Also in those 20, dividing each test by what it takes without load, those in positions 69
to 85 go up more (median 4.2, against 2.2 to 3.1 in the rest; `cociente.py`). There the position goes mixed
with the kind of test (they are the ones that chain the most statements), and the pairs above separate them:
without the 67 previous tests they take the same. **Where the slow stretches come from was not measured:**
the processor, Docker's virtual machine or its 4 GB.

What explains the time is the number of statements, one after another, times what each takes at that moment.
Without load, these tests chain:

| Test                                   | Statements |
| -------------------------------------- | ---------- |
| E5b                                    | 2830       |
| head of the line (25 connections full) | 2680       |
| E1s with the eight runners busy        | 2258       |
| E1s in server mode                     | 1587       |
| E3                                     | 1417       |
| an older long query…                   | 1071       |
| foreground work is honored…            | 877        |

The review report spoke of "some 60 queries": they were the round trips seen from the test, not the
statements.

## Second: the clocks underneath

None of the tests of the issue **measures** a time: they count task calls and wait for events. So none of
them needs a clock of its own. But besides Vitest's deadline there were two deadlines that expired depending
on the speed of the machine:

1. **`directWaiter`**, the one who waits in the direct queue, used the maximum wait of the dependencies:
   `maxWaitMs: 2000`. The product counts it with its clock from arrival, and that waiter only wakes when the
   test says so. If on waking 2 s have already passed and it is still not their turn, `acquireSlot` rejects
   them. **It was seen with load:** in one of the 5 runs of the second series, «nunca para siempre» took
   2.8 s and fell with `rate_limited` (`connection_busy`). It was not one of the issue's, but it turned the
   file red with any Vitest deadline.
2. **`until`** cut off at 8 s (20 s in the three waits of the E1s). With Vitest's 5 s the 8 s never came
   first. On raising the test's deadline, they became the limit that measures speed.

## Decision

A single constant in the file, `HANG_LIMIT_MS = 120_000`: the cap of a hang. Three things use it, so that
none expires before the others only because the machine is slow:

- the deadline of the group «la cola con una conexión llena», set on the `describe`;
- the default cutoff of `until` (the three `20_000` are removed);
- the maximum wait of `directWaiter`. The test's signal cuts it earlier if the test expires.

E5b and "head of the line" already carried their own `120_000`: now they receive it from the group. The
global deadline of 5 s is not touched (ADR 0042). The three `15_000` of the signal subgroup stay as they
were.

The deadline goes on the group and not only on the tests of the issue (**proposal**: the plan asked for
those of the issue). The rest of the group are of the same kind: they chain hundreds or thousands of
statements and do not measure time. Fixing only those already seen falling left E1, the third of the runners
or «un refresco sin lugar por la mitad…» (790 to 1300 statements) for the next slow machine.

**Why 120 s.** It is the number the two longest of the group already carried. The longest measured with load
took 13 s ("head of the line", with the probe on).

## Checked

Waiting for the load to jam the machine is no use as a test: the failure does not repeat on demand. It was
provoked by delaying each statement ("How to repeat", C). Each guard was removed separately:

| What is run                                          | Delay | File                                   | Result                                               |
| ---------------------------------------------------- | ----- | -------------------------------------- | ---------------------------------------------------- |
| E3, the two E1s, "older…" and "foreground…"          | 10 ms | the old one                            | all 5 red, `Test timed out in 5000ms`                |
| the same                                             | 10 ms | the new one without the group deadline | all 5 red, the same                                  |
| the same                                             | 10 ms | the new one                            | 5 of 5 green, from 5.9 to 15.9 s                     |
| the 5 that use `directWaiter`                        | 10 ms | the new one with `maxWaitMs: 2000`     | «nunca para siempre» red, `connection_busy`; 4 green |
| the same                                             | 10 ms | the new one                            | 5 of 5 green                                         |
| the three of the eight runners (`E1s` and the other) | 80 ms | the new one with the old cutoffs       | one red, `timed out waiting`                         |
| the same                                             | 80 ms | the new one                            | 3 of 3 green, from 38 to 87 s                        |

With the whole file and the gate's load, one turn per run, without probe or `--testTimeout`: **20 of 20
green**, 102 tests each, from 65 to 86 s per run ("How to repeat", D).

In those 20 there were slow stretches. The times of those runs are those Vitest prints, which add
`beforeEach` and `afterEach`, and the deadline only cuts the body (in the red with 10 ms, tests cut at
5000 ms appear with 5.5 to 6.8 s and more). So they do not say how many would have fallen with the old
deadline. What they say: in **7 of the 20** some test without its own deadline before this fix took more
than 5 s counting its hooks (`sobre5.py`): «E1s con las ocho corredoras ocupadas…» in 4 (up to 7.2 s), «lo
de primer plano…» in 1 (6.0 s) and two that are not the issue's, «un refresco sin lugar por la mitad…» in 2
(up to 6.5 s) and «un refresco con su conexión llena…» in 1 (5.3 s). E3 got to 3.9 s. The longest of the
group was "head of the line", 10.6 s.

## What is assumed, and what happens if it fails

- That no test of the group takes 120 s when healthy. If a machine were that slow, the test goes red for
  time. No data is lost or corrupted: it is a test with its own database.
- If a test of the group hangs, it is now known at 120 s and not at 5.
- `until` is shared by tests outside the group: of its 17 calls, 13 use the default cutoff and 4 carry their
  own. Those tests Vitest still cuts at their deadline; if one fails that way, the loop of its `until` may
  go on querying up to 120 s (before, 8). It only happens in a run that is already red.
- The row of whoever waits in the direct queue expires at 5 s (`WAITING_TTL_MS`) and is only renewed when
  the test wakes them. It does not change what the tests check: what closes the direct queue is the signal,
  and whoever wakes with their row expired takes the place or signs up again. Provoked: the 5 that use
  `directWaiter`, with 80 ms of delay, 5 of 5 green; the body lasts from 21.7 to 75 s, and in "older…" it is
  about 12 s per round, almost all in the task call that goes between two wake-ups ("How to repeat", C).
- The queue's signal expires at `SIGNAL_TTL_MS` (120 s) without being renewed. The tests of the group renew
  it with each task call, so for it to expire a single call would have to take as long as the whole
  deadline.

## For the tasks that follow

- In a test that does not measure time, no product deadline that runs while the test works can be short:
  maximum wait, lifetime or cutoff of a helper. Raising only Vitest's deadline leaves those clocks
  underneath.
- Outside this group there are long tests that keep 5 s. In the 20 runs with load, the slowest of them took
  2.6 s. If one gets to fall, it is treated like these (ADR 0042, point 2).
- A probe that counts `pg` statements has to wrap both forms of `client.query`: `pool.query` calls it with a
  callback.

## How to repeat

All from the repo root, with `export MIXTO_PG_PORT=<puerto> && source ~/.mixto/entorno-base.sh`. The probe
and the scripts stay outside the repo (`~/.mixto/relevos/612/`).

- **A. Probe** (`sonda.ts`, `poner-sonda.sh`): it copies the test file to
  `apps/web/src/server/zz-sonda612.test.ts` and adds at the end a `beforeEach` and an `afterEach` that note
  per test its duration, the statements (wrapping `client.query` of each connection the pool delivers) and
  the rows, people and connections of the database. The copy is not uploaded. Without load:
  `SONDA_LOG=<salida> pnpm --filter @mixto/web exec vitest run src/server/zz-sonda612.test.ts`, and the same
  with `-t "E3: un refresco"` for E3 alone.
- **B. With load.** All the runs use `con-carga.mjs` (the load of `scripts/compuerta/carga.mjs`, 12
  processes), each with its `lockf`. The group alone against the whole file: `pares.sh 5` (the alone one
  carries `-t "la cola con una conexión llena"`; without probe or `--testTimeout`), summary with
  `pares.py ~/.mixto/relevos/612 5`. With the probe of A, E3 alone and the whole file: `alternar.sh 5`, with
  `--testTimeout=180000` only to measure; summary with `resumen.py` and `pos2.py`. `cociente.py` divides the
  20 runs of D by a run without load.
- **C. Delay** (`demora.sh <ms> <patrón -t> <archivo>`; the copies without a guard, with `mutar.py`): the
  same probe with `SONDA_DEMORA_MS`, which makes it wait those milliseconds before sending each statement.
- **D. Twenty runs** (`veinte.sh 20`): `lockf -k ~/.mixto/ci-local.turno node con-carga.mjs bash -c
  '(cd apps/web && pnpm exec vitest run src/server/query-jobs.test.ts --reporter=verbose
  --expect.requireAssertions=true --allowOnly=false --retry=0)'`, twenty times. The per-test times of those
  runs are summarized with `sobre5.py`.

## Changes from the review

Reviewed by: Opus 5.5 with high effort. The decision holds: the tests of the issue do not measure time, and
that their deadline only catches a hang is the fix, not a raised deadline under another name. But the group
deadline reaches all 35 tests, also the two nested lock subgroups (a `timeout` set on a `describe` is
inherited by its inner `describe`s; checked with a minimal file), and not all were "of the same kind".

**Two tests measured a time without saying so, with Vitest's 5 s.** They keep a lock taken from end to end,
and the product promises not to wait for it more than a short stretch:

- «un refresco que no consigue a tiempo el candado…»: `REFRESH_LOCK_WAIT_MS`, 250 ms («nunca espera más que
  esto»), six waits;
- «una activa sin `last_granted` no va primero…»: `LOCK_WAIT_MS`, 250 ms, in writing the signal
  (`tryLockConnection`).

With the group deadline, a wait of seconds passed. Provoked, without commit:

| Product mutation                                                      | main     | the PR        | with the review                                               |
| --------------------------------------------------------------------- | -------- | ------------- | ------------------------------------------------------------- |
| `REFRESH_LOCK_WAIT_MS = 3000`                                         | red, 5 s | green         | red: the bound stays above 2.5 s                              |
| `LOCK_WAIT_MS = 3000`                                                 | red, 5 s | green         | red: the bound stays above 2.5 s                              |
| the refresh sets `lock_timeout` to `3000ms` instead of its constant   | —        | green         | red: «persona: … expected 2987 to be less than 2000»          |
| the signal waits for the connection 3000 ms instead of `LOCK_WAIT_MS` | —        | green (6.2 s) | red: «… el candado de X … expected 2987 to be less than 2000» |

**The fix.** The two tests measure the wait with their own clock, in the database: `longestLockWait` looks
from another session at `clock_timestamp() - query_start` of the statement waiting for a lock, while the call
runs. It counts only the wait for the lock and not the other statements, so it does not grow because the
machine is slow. The bound is eight times the stretch (2 s), and an assertion requires that it stay under
half of `SIGNAL_LOCK_WAIT_MS`: if someone raises the stretch, the test says so. With the gate's load, 10 runs
of the two: 70 waits measured, from 232 to 260 ms. The polling uses `until` and adds no new wait to the file.

It is assumed that, with the machine loaded, the database does not delay by more than 1.7 s the cut of a
250 ms `lock_timeout`. If it delayed it, the test goes red; nothing is lost or corrupted.

**What was checked and stays the same.**

- A real hang (an `until` that is never met in «nunca para siempre», and the one who waits in the direct
  queue without waking in "older…"): with the PR, red at 120 s; with main, at 5 s. The message is the same
  in both, `Test timed out`, and it does not say which wait hung. No following test falls in cascade, and
  the test's signal cut off whoever was waiting.
- A bad behavior (the one who waits in the direct queue does not see the held query and takes its place):
  7 tests red by assertion, in 4 s, with main and with the PR.
- `maxWaitMs` belongs to the product (`QUERY_QUEUE_WAIT_SECONDS`) and only decides when the waiter gives up:
  with 120 s, each round of `acquireSlot` does the same as with 2 s. The row of the waiter expiring at 5 s
  does not change what is checked: on waking, the waiter goes into their own plan even if their row has
  expired (they go behind everyone, `query-slots.ts`, `createdAt` of `me`).
- Where the slow stretches come from is not needed to close another change: the tests no longer depend on
  speed, and the pairs show that it is not state one test leaves to the next.

**For the tasks that follow.** Before raising the deadline of a group, mutate the short waits of the product
that the group exercises (the lock stretches) and see that the red is still there. Rule K2 of the gate
(`scripts/compuerta/reloj.mjs`) leaves out the `{ timeout: … }` for being a cap: that is how this happened.
