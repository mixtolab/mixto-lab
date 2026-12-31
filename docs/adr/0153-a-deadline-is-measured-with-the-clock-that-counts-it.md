# 0153. The deadline of a long query is checked with the clock that counts it

Phase and task: Fix

Date: 2026-11-25. Status: accepted, reviewed. Fix (N3). Touches a sensitive path: it changes
`query-jobs.test.ts`, covered by the "The engine, the cache and the queue" row of `sensitive-routes.md`,
changed tests included (review).

## Context

Task 27's gate went red once on «un `start` que contesta tarde…»: per the row's timestamps, the query
closed 20 ms before its deadline, and the test allows 5 ms
(`expected 1795637702353 to be greater than or equal to 1795637702368`).

The test subtracted `finished_at - deadline_at`. Both come from Postgres's wall clock (`now()`), but the
interval between them is counted by another clock:

1. The queue writes `deadline_at = now() + plazo` and the database returns the time remaining.
2. The driver sets its deadline later on Node's monotonic clock: `performance.now() + remainingMs`. With
   a hung source only a `setTimeout` cuts.
3. `finished_at` is the closing transaction's `now()`.

Since step 2 follows step 1, in real time the query cannot close before `deadline_at` unless the timer
fires early. For database times to say otherwise, its wall clock must advance slower than real time
during the query. On the development machine Postgres runs in Docker's VM and Node outside.

## What was measured

With Node 24.22.3 (`node -v`), Postgres 16 in Docker Desktop with engine 29.6.1 (`docker version`), on
macOS with 12 cores (`sysctl -n hw.ncpu`). Scripts are at the end, in "How to repeat". Being clock
measurements, reruns give different figures.

| What (script)                                                                                                      | Result                                                                                        |
| ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| Database advance minus Node's, in 1 s windows, without load, 3 min (`relojes.mjs 180`)                             | from −3.25 to +3.97 ms (no saved log; see "Changes from the review")                          |
| The same with the gate's load, during 30 runs of the deadline tests (`relojes.mjs`)                                | from −4.94 to +4.92 ms                                                                        |
| 40 min continuous, with whatever the machine was running (`relojes.mjs 2400`): 20019 samples, round trip ≤ 20.2 ms | **from −102.52 to +25.32 ms**; the database fell more than 5 ms behind in 69 of 20009 windows |
| In those 40 min, the database time minus the machine's                                                             | between −36.4 and +101.9 ms                                                                   |
| Another batch of 30 runs with load (4127 samples)                                                                  | from −15.07 to +3.45 ms, and a jump of −14.5 ms between two consecutive samples, at 187.6 s   |
| In that batch, the machine's wall clock minus Node's monotonic one                                                 | from −14.7 to +2.6 ms                                                                         |
| `setTimeout` of 200 ms asked after 0 to 50 ms of synchronous work, from reading a file (`temporizador.mjs`)        | at most 0.59 ms before what was asked (review, 4 runs)                                        |

**The cause.** The wall clock gets corrected mid-query; the monotonic one does not. In one batch the
database jumped back 14.5 ms at once relative to Node, and the machine's wall clock diverged equally
from the monotonic one: it looks like a host time correction also received by Docker's VM. That matches
the failure's order of magnitude (20 ms early). The 40 min run had larger deviations: two wall clocks
cannot be counted on to agree.

**How far it is proven.** The jump appeared in measurements, not in the failing run, and the failure did
not recur in a batch of 30 loaded runs with `main`'s test file. That the failing run hit such a
correction is inferred from three things: Node's timer never fired more than 0.59 ms early; the product
sets its deadline after the database sets its own; and moving the database clock deliberately mid-query
makes the old check give the same error with the product unchanged. The origin of the macOS correction
was not determined.

## Decision

1. **The product is unchanged: it does not cut early.** In-process durations use a monotonic clock,
   immune to time corrections. `deadline_at` stays the database's, being shared by calls and instances:
   each call reads the time left and counts it on its own clock.
2. **The test measures on that same clock** (`expectEndedByDeadline`), over an interval inside the one
   database times measured:
   - **start:** when the `update` setting `deadline_at` returns: after the database set the deadline and
     before the driver sets its own, so a correct product cannot measure less;
   - **end:** whichever comes first. One: the hung call's (`estimate`, `start` or `check`) signal fires:
     `withinTime` fires it inside its timer, before stopping the source and closing. In today's product
     it comes first: `runQuery` sets no other deadline around the driver (`executeQuery`'s runs after
     the driver has handed over the session). Two: the closing transaction is requested, before the
     database sets `finished_at`, so a product closing by another path does not escape either.

   With the database clock still and the full deadline ahead (these tests' case), the new measure minus
   the deadline never exceeds `finished_at − deadline_at`: **whatever the old check rejected, the new
   one rejects too**, regarding when it stopped waiting and closed. It depends on event order, not
   machine speed. Margin stays 5 ms. It does not read the saved closing time: point 3's frozen-clock
   case covers that (review).

3. **Three cases move the database clock:** 20 s back, 20 s forward, and frozen at the deadline (the
   last from the review). A custom `now()` goes in a schema only some connections have first in
   `search_path`, and a database trigger runs it in the same statement that sets `deadline_at`, so the
   test does not race the deadline to move it. They also check the database times actually moved. With
   the clock frozen, the saved closing time must equal the deadline: the only database-time comparison
   that crosses no clock correction, since the clock does not advance.

**Rejected:**

- Having the driver, on timer expiry, ask the database whether it is time and keep waiting if not: the
  wait would depend on a wall clock; a database an hour behind means an extra hour.
- Raising the margin: a bigger jump would fail again.
- Marking start before the `update` and end at the `query.job.failed` record (this branch's first
  version): it included preparation and the whole close, looser than the old check.

## Assumptions

- Node's timer never fires more than 5 ms early. If it did, deadline tests would go red; no data
  affected.
- Query preparation takes under the 1 s deadline, so some call ends up hung. If longer, `withinTime`
  fails without calling, no signal fires and the test goes red (`expected NaN`), never green. Provoked
  with a 1100 ms pause on session open (command below). No data affected.
- The start is recorded by wrapping the `update`'s `execute`: in this drizzle version awaiting the query
  calls it, and `where` and `returning` return the same object. If that changes there is no mark and the
  test goes red (`expected NaN`). Provoked (command below).
- The query closes via a `deps.db` transaction writing `finishedAt`. Otherwise there is no close mark
  and the test goes red (`expected NaN`). Provoked by removing the mark.
- In Postgres, a `now()` in a schema before `pg_catalog` in `search_path` shadows the built-in for
  unqualified calls. The test checks this itself: otherwise database times would not move and it would
  go red.

## Consequences

The check detects early cuts when the advance exceeds the margin plus the time from the `update`'s reply
to the driver setting its deadline (which reads who asked).

With the driver's deadline deliberately advanced in `query-jobs.ts`, out of the group's 10 tests (9
measure the deadline; the cancel one does not):

| Advance | New check    | Old check                                                                        |
| ------- | ------------ | -------------------------------------------------------------------------------- |
| 100 ms  | red in all 9 | red in 7, all among those 9; one is "delays", red also without touching anything |
| 500 ms  | red in all 9 | red in 8, all among those 9; it leaves "advances" green (review)                 |

With a product that stops waiting 100 ms early **via another path**, fires the signal later on time and
returns slowly (`otro-camino.py`, below): checking only the signal, all 10 stay green; with the close
mark, 8 go red. Hence both ends.

With 100 ms off the driver's deadline, the old check leaves the clock-forward case green, and the
source-that-ignores-stop case too: their 200 ms grace fell inside the measurement.

## For the tasks that follow

- To check a duration, subtract two readings of the clock that counts it. Do not subtract database times
  to learn how long a process waited, nor mix `Date.now()` with stored times.
- `expectEndedByDeadline` assumes the first call with a slot, with the full deadline ahead. A test of a
  query continuing in another call waits less than the full deadline and must compare against the
  remainder.
- Between calls the remaining time comes from the database wall clock: if it is corrected, a continuing
  query's deadline lengthens or shortens equally. The price of a clock shared by instances.

## How to repeat

All from the repo root, with the test environment set (`TEST_DATABASE_URL`) and after
`pnpm install --frozen-lockfile` and `node scripts/generate-connectors.mjs apps/web`. Scripts are kept
outside the repo.

Deadline tests, one run (`PLAZO` below):

```sh
(cd apps/web && pnpm exec vitest run src/server/query-jobs.test.ts -t "el plazo del conductor" \
  --expect.requireAssertions=true --allowOnly=false --retry=0)
```

The 30 runs under the gate's load: `node con-carga.mjs bash treinta.sh`, where `treinta.sh` is `PLAZO`
in `for i in $(seq 30)`. The comparison batch used `main`'s test file. `con-carga.mjs`:

```js
// Corre un comando con la carga de la compuerta y la detiene al terminar.
import { spawn } from "node:child_process";
const { arrancarCarga } = await import(process.cwd() + "/scripts/compuerta/carga.mjs");
const [cmd, ...args] = process.argv.slice(2);
const carga = await arrancarCarga({ env: process.env });
console.log(`carga: ${carga.cuantos} procesos ${carga.pids.join(",")}`);
let code = 1;
try {
  code = await new Promise((res) =>
    spawn(cmd, args, { stdio: "inherit" }).on("exit", (c) => res(c ?? 1)),
  );
} finally {
  console.log(`carga entera hasta el final: ${carga.entera()}`);
  carga.detener();
  await new Promise((r) => setTimeout(r, 500));
  const vivos = carga.pids.filter((p) => {
    try {
      process.kill(p, 0);
      return true;
    } catch {
      return false;
    }
  });
  console.log(`procesos de carga vivos al salir: ${vivos.length}`);
}
process.exit(code);
```

Clocks (`node relojes.mjs <segundos>`; during a batch, until the `PARAR` file exists):

```js
// Mide el reloj de Postgres (clock_timestamp) contra el reloj monótono y el de pared de Node.
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(process.cwd() + "/packages/db/package.json");
const { Client } = require("pg");
const seconds = Number(process.argv[2] ?? 180);
const c = new Client({ connectionString: process.env.TEST_DATABASE_URL });
await c.connect();
async function sample() {
  let best;
  for (let i = 0; i < 5; i++) {
    const a = performance.now();
    const w = Date.now();
    const r = await c.query("select (extract(epoch from clock_timestamp())*1000)::float8 as t");
    const b = performance.now();
    const rtt = b - a;
    if (!best || rtt < best.rtt)
      best = { rtt, mono: (a + b) / 2, wall: w + rtt / 2, db: r.rows[0].t };
  }
  return best;
}
const all = [];
const end = performance.now() + seconds * 1000;
const stop = () => process.env.PARAR && existsSync(process.env.PARAR);
while (performance.now() < end && !stop()) {
  all.push(await sample());
  await new Promise((r) => setTimeout(r, 100));
}
await c.end();
const rel = all.map((s) => s.db - s.mono);
const wallRel = all.map((s) => s.db - s.wall);
const hostRel = all.map((s) => s.wall - s.mono);
const range = (v) =>
  `min=${Math.min(...v).toFixed(1)} max=${Math.max(...v).toFixed(1)} rango=${(Math.max(...v) - Math.min(...v)).toFixed(1)}`;
console.log(`muestras=${all.length} rtt_max=${Math.max(...all.map((s) => s.rtt)).toFixed(1)}ms`);
console.log("db - monotono de Node (relativo):", range(rel.map((v) => v - rel[0])));
console.log("db - pared del equipo (absoluto):", range(wallRel));
console.log(
  "pared del equipo - monotono de Node (relativo):",
  range(hostRel.map((v) => v - hostRel[0])),
);
// Ventanas de ~1 s: cuánto avanzó la base menos cuánto avanzó el monótono de Node.
const diffs = [];
for (let i = 0, j = 0; i < all.length; i++) {
  while (j < all.length && all[j].mono - all[i].mono < 1000) j++;
  if (j >= all.length) break;
  diffs.push(all[j].db - all[i].db - (all[j].mono - all[i].mono));
}
const sorted = [...diffs].sort((a, b) => a - b);
const q = (p) => sorted[Math.floor(p * (sorted.length - 1))].toFixed(2);
console.log(
  `ventanas de 1 s (avance base - avance Node), ms: min=${q(0)} p01=${q(0.01)} p50=${q(0.5)} p99=${q(0.99)} max=${q(1)}`,
);
console.log(
  `ventanas con la base atrasada más de 5 ms: ${diffs.filter((d) => d < -5).length} de ${diffs.length}`,
);
// Saltos entre muestras seguidas.
const steps = [];
for (let i = 1; i < all.length; i++) {
  const d = rel[i] - rel[i - 1];
  if (Math.abs(d) > 4)
    steps.push(`t=${((all[i].mono - all[0].mono) / 1000).toFixed(1)}s salto=${d.toFixed(1)}ms`);
}
console.log(`saltos > 4 ms entre muestras seguidas: ${steps.length}`);
console.log(steps.slice(0, 40).join("\n"));
```

Timer (`node temporizador.mjs`):

```js
import { readFile } from "node:fs";
for (const busy of [0, 5, 20, 50]) {
  const early = [];
  for (let i = 0; i < 5; i++) {
    await new Promise((done) => readFile(new URL(import.meta.url), done));
    for (const end = performance.now() + busy; performance.now() < end; );
    const asked = performance.now();
    await new Promise((done) => setTimeout(done, 200));
    early.push(performance.now() - asked - 200);
  }
  console.log(busy, Math.min(...early));
}
```

Driver deadline advanced 100 ms (change the figure for 500). Run `PLAZO`, then undo with
`git checkout apps/web/src/server/query-jobs.ts`:

```sh
sed -i '' 's|performance.now() + time.remainingMs;|performance.now() + time.remainingMs - 100;|' \
  apps/web/src/server/query-jobs.ts
```

Old check restored, alone or with the previous one (`T` is `apps/web/src/server/query-jobs.test.ts`).
With the product untouched only "delays" goes red (`expected -19996 to be greater than or equal to -5`;
the last digits change):

```sh
sed -i '' \
  -e 's|const waitedMs = .*;|const waitedMs = (row.finishedAt?.getTime() ?? 0) - (row.deadlineAt?.getTime() ?? Number.POSITIVE_INFINITY);|' \
  -e 's|expect(waitedMs).toBeGreaterThanOrEqual(max - 5);|expect(waitedMs).toBeGreaterThanOrEqual(-5);|' $T
```

The product closing early via another path: `python3 otro-camino.py`, `PLAZO`, undo with
`git checkout apps/web/src/server/query-jobs.ts`. To check only the signal, also:
`sed -i '' 's|const endedAt = .*;|const endedAt = faults.cutAt ?? Number.NaN;|' $T`. `otro-camino.py`:

```py
p='apps/web/src/server/query-jobs.ts'
s=open(p).read()
def sub(old,new):
    global s
    assert s.count(old)==1,old
    s=s.replace(old,new)
# 1: deja de esperar 100 ms antes por otro camino; la señal de la llamada se activa después, a su hora.
sub('''    ): Promise<T> =>
      withinTime(
        time.totalMs,
        signal,
        (callSignal) => work({ signal: callSignal }),
        late,
        time.totalMs - left(),
      );
''','''    ): Promise<T> =>
      Promise.race([
        withinTime(
          time.totalMs,
          signal,
          (callSignal) => work({ signal: callSignal }),
          late,
          time.totalMs - left(),
        ),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(limitError("timeout", "time", time.totalMs)), left() - 100),
        ),
      ]);
''')
# 2: después de cerrar tarda 150 ms en volver, así la señal alcanza a activarse.
sub('''  wakeConnection(deps);
  if (closed.length === 0) {''','''  await new Promise((done) => setTimeout(done, 150));
  wakeConnection(deps);
  if (closed.length === 0) {''')
open(p,'w').write(s)
```

The three assumptions provoked, each separately (all 9 red):

```sh
sed -i '' 's|            if ("finishedAt" in values) closingAt ??= openedAt;|            if ("finishedAt" in values) closingAt = undefined;|' $T
sed -i '' 's|      const session = await inner.open(config, context);|      await new Promise((done) => setTimeout(done, 1100));\
&|' $T
sed -i '' 's|                grantedAt = performance.now();|                grantedAt = undefined;|' $T
```

## Changes from the review

Reviewed by: Opus 5.5, high effort (2026-11-25, on `85327b4`). No way was found for the product to close
early with the new check green and the old one catching it. There is one to save a false closing time:
the review's serious finding, with its fix. Non-reproducing figures in this ADR also change.

**The serious one: the new check stopped reading the saved closing time.** The old one compared
`finished_at` with `deadline_at`; the new one measures the wait on Node's clock and only read
`finished_at` in the two shifted-clock cases, for sign and the 10 s. With the product closing on time
but saving `finished_at` 100 ms early (``finishedAt: sql`now() - interval '100 milliseconds'` `` in
`closedFields`), the new one gave 10 green and the old 7 red. No other test caught it: `query-jobs`,
`query-jobs-access`, `query-signal` and `query-cache-stale` (321 tests) green with that mutation.
Re-subtracting the two wall-clock times is no fix: that is the failure. The fix is a third case,
database clock frozen at the deadline (`fijo = new.deadline_at` in the same trigger). There the saved
time must be the deadline (`toBe(0)`), and no correction can intrude since it does not advance. With the
mutation it goes red (`expected -100 to be +0`). Without it, green; with the 100 ms cut it goes red
along with the other 9.

**New vs old.** Each row is a `PLAZO` run with the mutation applied, verified applied before running.
Everywhere the old check goes red the new one does too, except "delays", red in the old even untouched,
and the last row, the serious one. Rows predate the new case (10 tests):

| Product mutation                                                | New                                                            | Old                              |
| --------------------------------------------------------------- | -------------------------------------------------------------- | -------------------------------- |
| none                                                            | all 10 green                                                   | only "delays" red                |
| driver's deadline 100 ms earlier                                | red in 9                                                       | red in 7                         |
| driver's deadline 500 ms earlier                                | red in 9                                                       | red in 8 ("advances" green)      |
| `otro-camino.py`                                                | red in 8                                                       | red in 7 (also "advances" green) |
| a race of 100 ms less around `runQuery`, without a signal       | red in 9                                                       | red in 9                         |
| setting the deadline and reading what is left in two statements | red in "advances"                                              | red in "delays" and "advances"   |
| saving `finished_at` 100 ms earlier, closing on time            | all 10 green (with the new case: red in «detiene en el plazo») | red in 7                         |

The `runQuery` one differs from `otro-camino.py`: it closes early without firing any signal. With signal
only (`senal`) it also gives 9 red, since the race leaves the call hung until its time. The
two-statement one does not advance the cut: with the clock behind it reads more time left, and
`withinTime` never waits beyond the full deadline, so "delays" rightly stays green. The three provoked
assumptions give 9 red, as stated.

The scripts: `mia.py` (last two mutations) and `fila.sh` (apply, check, run, undo) are kept outside the
repo; `sed` and single-occurrence replacements like "How to repeat".

**The 30 loaded runs**, repeated by the review on `85327b4` with `con-carga.mjs`, within the turn: 30/30
green, load intact to the end, 0 processes left. With the new case, again on `db73af1`: 30/30, 11 tests
each.

**Corrected figures** (false or never run):

- The timer: `temporizador.mjs`, 4 runs, gave early expiry in 3, up to 0.59 ms. The text said "it never
  expired earlier". Likely Node's millisecond rounding, not measured. Within the 5 ms margin, as already
  stated. "How far it is proven" stands: 20 ms do not come from there.
- The old check's 500 ms row said "it was not run": it gives 8 red.
- The header said "in main, not reviewed" and "It does not touch sensitive paths". It was not in main,
  and the changed `query-jobs.test.ts` test falls under the "The engine, the cache and the queue" row of
  `sensitive-routes.md`, which covers its changed tests. The PR body and log entry said the same;
  corrected after review.

**The unloaded row.** It has no saved log, and the review could not repeat it unloaded since the machine
is shared. So it keeps its warning uncorrected, unlike the timer row, which asserted "never" and was
disproved under the same conditions. `relojes.mjs 180` on the shared machine: 1 s windows from −0.59 to
+57.75 ms, with a +57.8 ms jump at 48.8 s, and the machine wall clock diverged from the monotonic by the
same (+60.8). It does not reproduce the builder's figures (−3.25 to +3.97), as the table warns, but
shows the cause again: the machine wall clock gets corrected, the database follows, the monotonic does
not.

**Left open, for an issue.** `query-jobs.ts:1680` decides to give up comparing the app's `Date.now()`
with the database's `created_at` (class K15). Provoked with a temporary test, not kept: with the
connection busy and the app clock 61 s ahead (`jobTimeoutMs` 60 s), a fresh query fails
`connection_busy` on first attempt. Smaller offsets shift give-up equally. The robust fix decides in the
database, with `now() - created_at`.
