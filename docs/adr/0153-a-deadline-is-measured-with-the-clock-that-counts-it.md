# 0153. The deadline of a long query is checked with the clock that counts it

Date: 2026-11-25. Status: accepted, reviewed. Fix (N3). It touches a sensitive path: it changes
`query-jobs.test.ts`, which the row "The engine, the cache and the queue" of `sensitive-routes.md` covers,
with its changed tests (review).

## Context

The gate of task 27 went red once on «un `start` que contesta tarde…»: according to the row's times, the
query closed 20 ms before its deadline and the test admits 5 ms
(`expected 1795637702353 to be greater than or equal to 1795637702368`).

The test subtracted `finished_at - deadline_at`. Both are from Postgres's wall clock (`now()`), but what
happens between the two is counted by another clock:

1. The queue writes `deadline_at = now() + plazo` and the database returns how much is left.
2. The driver sets its deadline later, with Node's monotonic clock: `performance.now() + remainingMs`. In a
   hung source the only thing that cuts is a `setTimeout`.
3. `finished_at` is the `now()` of the transaction that closes.

Since step 2 starts after 1, in real time the query cannot close before `deadline_at` unless the timer expires
before what was asked. For the database's times to say otherwise, its wall clock has to advance less than
real time during the query. On the development machine, Postgres runs in Docker's virtual machine and Node
outside it.

## What was measured

With Node 24.22.3 (`node -v`), Postgres 16 in Docker Desktop with engine 29.6.1 (`docker version`), on macOS
with 12 cores (`sysctl -n hw.ncpu`). The scripts are at the end, in "How to repeat". They are clock measures:
repeating the command does not give the same figures.

| What (script)                                                                                                    | Result                                                                                        |
| ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Database advance minus Node's, in 1 s windows, without load, 3 min (`relojes.mjs 180`)                           | from −3.25 to +3.97 ms (no saved log; see "Changes from the review")                          |
| The same with the gate's load, during 30 runs of the deadline tests (`relojes.mjs`)                              | from −4.94 to +4.92 ms                                                                        |
| 40 min in a row, with whatever the machine had running (`relojes.mjs 2400`): 20019 samples, round trip ≤ 20.2 ms | **from −102.52 to +25.32 ms**; the database fell more than 5 ms behind in 69 of 20009 windows |
| In those 40 min, the database time minus the machine's                                                           | between −36.4 and +101.9 ms                                                                   |
| Another batch of 30 runs with load (4127 samples)                                                                | from −15.07 to +3.45 ms, and a jump of −14.5 ms between two consecutive samples, at 187.6 s   |
| In that batch, the machine's wall clock minus Node's monotonic one                                               | from −14.7 to +2.6 ms                                                                         |
| `setTimeout` of 200 ms asked after 0 to 50 ms of synchronous work, from reading a file (`temporizador.mjs`)      | at most 0.59 ms before what was asked (review, 4 runs)                                        |

**The cause.** The wall clock is corrected while the query runs, and the monotonic one is not. In one of the
batches, the database went back 14.5 ms at once with respect to Node, and in the same batch the machine's wall
clock separated as much from the monotonic one: it reads as a correction of the machine's time, which
Docker's machine also receives. It is of the order of the failure (20 ms before the deadline). In the 40 min
there were larger deviations: two wall clocks cannot be counted on to say the same.

**How far it is proven.** The jump was seen in the measures, not in the run that failed, and the failure did
not happen again in a batch of 30 runs with load with the test file `main` had. That that run crossed a
correction like that is concluded from three things: Node's timer did not run ahead more than 0.59 ms in the
measures; the product sets its deadline after the database set its own; and moving the database clock on
purpose while the query runs, the old check gives the same error with the product unchanged. Where the
correction on macOS comes from was not found out.

## Decision

1. **The product does not change: it does not cut earlier.** A duration inside a process is counted with a
   monotonic clock, which no time correction moves. `deadline_at` is still the database's, because it is what
   the calls and the instances share: each call reads from it how much is left and counts it with its clock.
2. **The test measures with that same clock** (`expectEndedByDeadline`), and measures a stretch that falls
   inside the one the database times measured:
   - **start:** when the `update` that sets `deadline_at` answers. It is after the database set the deadline
     and before the driver sets its own, so a correct product cannot give less;
   - **end:** whichever of two things happens first. One, that the signal of the hung call (`estimate`,
     `start` or `check`) is activated: `withinTime` activates it inside its timer, before stopping the source
     and closing. In today's product it is the one that comes first: `runQuery` sets no other deadline around
     the driver (that of `executeQuery` runs when the driver has already handed over the session). The other,
     that the transaction that closes the query is asked for, before the database sets `finished_at`: so a
     product that closed by another path does not escape either.

   With the database clock still and the whole deadline ahead (the case of these tests), the new measure minus
   the deadline is never more than `finished_at − deadline_at`: **what the old check would have rejected, the
   new one does too**, as to when it stopped waiting and closed. It does not depend on how long the machine
   takes, but on the order of events. The margin stays at 5 ms. The time the closing saves it does not read:
   the still-clock case of point 3 looks after it (review).

3. **Three cases move the database clock:** 20 s back, 20 s forward, and still at the deadline (this one, from
   the review). A `now()` of its own goes in a schema that only some connections have first in their
   `search_path`, and a database trigger runs it in the same statement that sets `deadline_at`: the test does
   not race the deadline to move it. They also check that the database times did move. With the clock still,
   the saved closing time has to be the deadline itself: it is the only comparison of database times that does
   not cross a clock correction, because the clock does not advance.

**Ruled out:**

- That the driver, when its timer expires, ask the database whether it is time and go on waiting if not. It
  would make the wait depend on a wall clock: if the database falls an hour behind, the query waits an extra
  hour.
- Raising the margin: a larger jump would fail again.
- Marking the start before the `update` and the end in the `query.job.failed` record (the first version of
  this branch). It included the preparation and the whole closing: it was looser than the old check.

## Assumptions

- Node's timer does not expire more than 5 ms before what was asked. If it failed, the deadline tests would go
  red; it does not touch data.
- Preparing the query takes less than the 1 s deadline, so some call gets to be left hung. If it takes longer,
  `withinTime` fails without making the call, there is no signal to activate and the test goes red
  (`expected NaN`), never green. Provoked with a pause of 1100 ms on opening the session (command below). It
  does not touch data.
- The start is noted by wrapping the `execute` of the `update`: in this repo's version of drizzle, awaiting
  the query calls it, and `where` and `returning` return the same object. If it changes, there is no mark and
  the test goes red (`expected NaN`). Provoked (command below).
- The query is closed with a transaction of `deps.db` that writes `finishedAt`. If that stops being so, there
  is no closing mark and the test goes red (`expected NaN`). Provoked by removing the mark.
- In Postgres, a `now()` function of a schema placed before `pg_catalog` in `search_path` replaces the factory
  one in queries without a schema. The test itself checks it: if it were not so, the database times would not
  move and it would go red.

## Consequences

The check sees the product cutting earlier when the advance is larger than the margin plus what goes from the
answer of the `update` until the driver sets its deadline (who asked is read there).

With the driver's deadline advanced on purpose in `query-jobs.ts`, of the 10 tests of the group (9 measure the
deadline; the cancel one does not):

| Advance | New check    | Old check                                                                        |
| ------- | ------------ | -------------------------------------------------------------------------------- |
| 100 ms  | red in all 9 | red in 7, all among those 9; one is "delays", red also without touching anything |
| 500 ms  | red in all 9 | red in 8, all among those 9; it leaves "advances" green (review)                 |

With a product that stops waiting 100 ms earlier **by another path**, activates the signal later, on its time,
and takes long to return (`otro-camino.py`, below): looking only at the signal, all 10 stay green; with the
closing mark, red in 8. That is why the end is both.

With 100 ms on the driver's deadline, the old one leaves green the clock-forward case and that of the source
that does not answer on stopping either: their 200 ms of grace stayed inside what was measured.

## For the tasks that follow

- To check a duration, subtract two readings of the clock that counts it. Do not subtract database times to
  know how long a process waited, or mix `Date.now()` with saved times.
- `expectEndedByDeadline` assumes the first call with a place, with the whole deadline ahead. A test of a query
  that goes on in another call waits less than the whole deadline and has to compare with what was left.
- Between calls, what is left of the deadline comes from the database's wall clock: if that clock is corrected,
  the deadline of a query that goes on in another call is lengthened or shortened by the same. It is what
  having a clock common to the instances costs.

## How to repeat

All from the repo root, with the test environment set (`TEST_DATABASE_URL`) and after
`pnpm install --frozen-lockfile` and `node scripts/generate-connectors.mjs apps/web`. The scripts are kept
outside the repo.

The deadline tests, one run (`PLAZO`, in what follows):

```sh
(cd apps/web && pnpm exec vitest run src/server/query-jobs.test.ts -t "el plazo del conductor" \
  --expect.requireAssertions=true --allowOnly=false --retry=0)
```

The 30 runs with the gate's load: `node con-carga.mjs bash treinta.sh`, where `treinta.sh` is `PLAZO` in a
`for i in $(seq 30)`. For the comparison batch it was run with `main`'s test file. `con-carga.mjs`:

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

Clocks (`node relojes.mjs <segundos>`; during a batch, until the file in `PARAR` exists):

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

The timer (`node temporizador.mjs`):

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

The driver's deadline advanced 100 ms (for 500, change the figure). `PLAZO` is run and it is undone with
`git checkout apps/web/src/server/query-jobs.ts`:

```sh
sed -i '' 's|performance.now() + time.remainingMs;|performance.now() + time.remainingMs - 100;|' \
  apps/web/src/server/query-jobs.ts
```

The old check put back, alone or together with the previous one (`T` is
`apps/web/src/server/query-jobs.test.ts`). Without touching the product only "delays" goes red
(`expected -19996 to be greater than or equal to -5`; the last digits change):

```sh
sed -i '' \
  -e 's|const waitedMs = .*;|const waitedMs = (row.finishedAt?.getTime() ?? 0) - (row.deadlineAt?.getTime() ?? Number.POSITIVE_INFINITY);|' \
  -e 's|expect(waitedMs).toBeGreaterThanOrEqual(max - 5);|expect(waitedMs).toBeGreaterThanOrEqual(-5);|' $T
```

The product that closes earlier by another path: `python3 otro-camino.py`, `PLAZO`, and undo with
`git checkout apps/web/src/server/query-jobs.ts`. To look only at the signal, also:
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

The three assumptions provoked, each one separately (red in all 9):

```sh
sed -i '' 's|            if ("finishedAt" in values) closingAt ??= openedAt;|            if ("finishedAt" in values) closingAt = undefined;|' $T
sed -i '' 's|      const session = await inner.open(config, context);|      await new Promise((done) => setTimeout(done, 1100));\
&|' $T
sed -i '' 's|                grantedAt = performance.now();|                grantedAt = undefined;|' $T
```

## Changes from the review

Reviewed by: Opus 5.5, high effort (2026-11-25, on `85327b4`). No way was found for the product to close before
the deadline, the new check to stay green and the old one to catch it. There is one for it to save a false
closing time: that is the serious item of the review, with its fix. Figures of this ADR that did not reproduce
also change.

**The serious one: the new check stopped reading the saved closing time.** The old one compared `finished_at`
with `deadline_at`; the new one measures the wait with Node's clock and only looked at `finished_at` in the
two cases of the shifted clock, for the sign and the 10 s. With the product closing on time but saving
`finished_at` 100 ms earlier (``finishedAt: sql`now() - interval '100 milliseconds'` `` in `closedFields`),
the new one gave green in all 10 and the old one red in 7. No other test caught it: `query-jobs`,
`query-jobs-access`, `query-signal` and `query-cache-stale` (321 tests) green with that mutation. Subtracting
the two wall-clock times again is not the fix: it is the failure. The fix is a third case, with the database
clock still at the deadline (`fijo = new.deadline_at` in the same trigger). There the saved time has to be the
deadline itself (`toBe(0)`), and no clock is corrected in the middle because it does not advance. With the
mutation it goes red (`expected -100 to be +0`). Without it it gives green, and with the 100 ms cut it goes
red, together with the other 9.

**New against old.** Each row is a run of `PLAZO` with the mutation in place, and each mutation was checked
applied before running. In all, what the old one gives red the new one also gives red, except "delays", which
the old one gives red without touching anything, and except the last row, which is the serious one. The rows
are from before the new case (10 tests):

| Product mutation                                                | New                                                            | Old                              |
| --------------------------------------------------------------- | -------------------------------------------------------------- | -------------------------------- |
| none                                                            | all 10 green                                                   | only "delays" red                |
| driver's deadline 100 ms earlier                                | red in 9                                                       | red in 7                         |
| driver's deadline 500 ms earlier                                | red in 9                                                       | red in 8 ("advances" green)      |
| `otro-camino.py`                                                | red in 8                                                       | red in 7 (also "advances" green) |
| a race of 100 ms less around `runQuery`, without a signal       | red in 9                                                       | red in 9                         |
| setting the deadline and reading what is left in two statements | red in "advances"                                              | red in "delays" and "advances"   |
| saving `finished_at` 100 ms earlier, closing on time            | all 10 green (with the new case: red in «detiene en el plazo») | red in 7                         |

The `runQuery` one is a different path from that of `otro-camino.py`: it closes the query earlier without
activating any signal. With only the signal (`senal`), it also gives red in 9, because the race leaves the
call hung until its time. The two-statement one does not advance the cut: with the clock behind it reads that
more time is left, and `withinTime` does not wait more than the whole deadline, so "delays" stays green with
reason. The three provoked assumptions give red in 9, as the ADR says.

The scripts: `mia.py` (the last two mutations) and `fila.sh` (applies, checks, runs and undoes) are kept
outside the repo; they are `sed` and single-occurrence replacements like those of "How to repeat".

**The 30 with load**, repeated by the review on `85327b4` with `con-carga.mjs`, within the turn: 30 of 30
green, the load whole until the end, 0 processes alive on leaving. With the new case, again on `db73af1`: 30
of 30, with 11 tests in each.

**Corrected figures** (they were false or had not been run):

- The timer: `temporizador.mjs`, 4 times, gave in 3 an expiry before what was asked, of up to 0.59 ms. It said
  "it never expired earlier". It reads as Node's rounding to the millisecond, although that was not measured.
  It stays inside the 5 ms margin, which already says it. The conclusion of "How far it is proven" stands:
  20 ms do not come from there.
- The 500 ms row with the old one said "it was not run": it gives red in 8.
- The header said "in main, not reviewed" and "It does not touch sensitive paths". It was not in main, and the
  changed test of `query-jobs.test.ts` is in the row "The engine, the cache and the queue" of
  `sensitive-routes.md`, which covers its changed tests. The body of the PR and the log entry also said it;
  they were corrected after the review.

**The row without load.** It has no saved log, and the review could not repeat it without load because the
machine is shared. That is why it is left with its warning and not corrected, as the timer one was: that one
asserted "never", and the repetition disproved it under the same conditions. `relojes.mjs 180`, with the
machine shared: 1 s windows from −0.59 to +57.75 ms, with a jump of +57.8 ms at 48.8 s, and the machine's wall
clock separated from the monotonic one by the same (+60.8). It does not give the builder's figures (−3.25 to
+3.97), as the table warns, but it shows the cause again: the machine's wall clock is corrected, the database
follows it, and the monotonic one does not.

**Left open, for an issue.** `query-jobs.ts:1680` decides to give up with the app's `Date.now()` against the
database's `created_at` (class K15). Provoked with a temporary test, which did not stay: with the connection
busy and the app's clock 61 s ahead (`jobTimeoutMs` of 60 s), a freshly asked query fails as
`connection_busy` on its first attempt. With a smaller offset, it gives up earlier or later by the same. The
robust thing is to decide it in the database, with `now() - created_at`.
