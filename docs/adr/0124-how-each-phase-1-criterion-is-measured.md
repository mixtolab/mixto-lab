# 0124. How each F1 acceptance criterion is measured

Date: 2026-11-23. Status: in main, not reviewed. F1 task 21, in preparation mode (N2). It does not
close another change: it leaves the tools and the provisional figures; the measurement that counts is made at the end,
with the code finished. It touches no sensitive paths. What is marked as a proposal was not asked for.

## What was decided

Task 21 measures the eleven acceptance criteria of the internal log on the finished code and goes at the
end. Work is still missing that changes precisely what is measured, so what does not depend on it was
brought forward: how each criterion is measured, with the tools ready, so that at
the end all that is left is running them and noting down. The detail per criterion is in
the internal log; here go the decisions.

### 1. What depends on the clock goes in the scripts, not in the suite

No test of the suite waits for or measures a deadline. What is judged in milliseconds (the response from
cache, the engine's cost, the grid's frames) goes in measurement scripts that are run by hand
(`pnpm --filter @mixto/web medir:f1`). Only checks that do not depend on the clock go into the suite:
the rows the grid puts in the tree, that each audit action be named in a test, that no
connector bring an interface, and the plan of the runs per cache adapter.

### 2. Every figure, inside the turn and with three runs

A measurement runs inside the turn of the local control (`lockf -k ~/.mixto/ci-local.turno ...`): outside
it, another thread may be loading the machine. Each measurement is repeated in 3 runs of 100 repetitions
(`MEDIR_CORRIDAS`, `MEDIR_REPETICIONES` for debugging) and the figure noted down is **the median of the
95th percentiles of the runs**. Each output carries the date, the git revision, the machine and the machine's
load at start and at end; if the load went past half the cores, the output says that the
figures do not count. Everything runs in its own database and on a port that the system gives out, never on those of the
walks (`e2e/env.ts`).

### 3. What each "Speed" figure is

- **Response from cache (p95 < 100 ms "on the server").** It is the HTTP response time of the route that
  runs a published dataset with a by-duration policy, measured from the same machine, with one person,
  after checking that the response comes from the cache (`origin: "cache"`) and brings all its rows. It includes
  the session, the permissions and reading the cache; it does not include the network. It is judged at 1,000 rows (**proposal**: the plan
  does not say how many); 100 and 100,000 rows and 10 and 100 people at once go as data.
- **The engine's own cost (< 50 ms, discounting the source).** A measurement in process (`e2e/medir-motor.ts`)
  with everything real except the source: the app's database, the places, the history, the permissions and the
  "no cache" policy. The only invented thing is the source (in memory, invented data) and the time
  spent inside it is measured: open, execute, read each batch and close. Engine cost = whole `runQuery`
  minus that. It is judged at 1,000 rows, through the published dataset; the standalone query and the sizes of 10 and
  10,000 rows go as data. Over HTTP it is measured separately, as data, not as a criterion.
- **"Without getting stuck" with 100,000 rows** (the rule is the team's, 23-Nov-2026, loading included):
  1. at most **200 rows in the tree** of the page with 100,000 loaded, at any position and with
     very tall windows: it is deterministic and goes as a **test** (`results-grid-100k.test.tsx`);
  2. on scrolling, the **frame p95 ≤ 33 ms** (two frames at 60 Hz; 50 ms would be 20 frames per second);
  3. **no browser task longer than 100 ms** (respond to the person in less than 100 ms), while
     scrolling **and while the 100,000 rows arrive and are drawn**: a grid that freezes on receiving
     the result is also stuck. Of the arrival the time to the first rows is also noted.
     Points 2 and 3 are measured in Chromium (`e2e/medir-vara-f1.ts`). A control checks that the long
     task observer sees a task of 150 ms put there on purpose; if it does not see it, the measurement stops instead of
     noting zeros. The browser reports tasks of 50 ms or more, which is enough to judge those of 100 ms.

### 4. The comparison with F0 is of method, not of figures

F0 was measured on a cloud machine of 4 cores and 16 GB; this measurement, on the local control's Mac.
The absolute values **are not compared**. What is kept is the method (the app built and served
from its `standalone` output, one instance, client on the same machine, 100 repetitions, median and p95
by nearest rank) and the screens of the F0 shell are repeated in the same run, to have "today's F0"
on this machine.

### 5. Portability: the matrix now, the full run at the end

One run of the walks brings up the installations in server mode and, with S3, the serverless ones. The
combination of the criterion (mode × cache adapter) is one of those runs with a different adapter:
`scripts/e2e-by-combination.mjs`. Today the installations fix `CACHE_DRIVER=postgres` in
`apps/web/e2e/env.ts` (another change's file, which is not touched here): the script **does not run** the other adapters
while `env.ts` does not read `FLOWS_CACHE_DRIVER`, because they would give a green that says nothing. The change that
has to be made there is in the script itself (`ENV_TS_CHANGE`) and in the PR's "What remains open".

## What is assumed, and what happens if it fails

- **That the in-memory source stands for a real source discounted.** If a real source took
  a different time, the engine's cost does not change: what is measured inside it is discounted. If the connector
  left work outside its calls (for example, in a timer of its own), that time would be charged
  to the engine: the figure comes out higher, never lower. No datum is lost or corrupted: the measurement
  runs in its own database, which it deletes on finishing.
- **That the machine is quiet.** If it is not, the output marks it and the figures do not count. It is repeated.
- **That the browser's long task observer sees what happens.** Its control checks it; if
  Playwright stopped giving the number reliably, the document says so, it is not swapped for an easier
  one.

## For the tasks that follow

- On closing F1 (task 21 complete): run `pnpm --filter @mixto/web build` and, inside the turn,
  `pnpm --filter @mixto/web medir:f1`, and note the figures in the internal log with the
  revision of main. The list of what is measured again and why is in that document.
- Whoever changes what is measured (the queue, the query engine, the results grid, what each request
  does before answering) can run `medir:f1` again to see the effect; if a figure ends up over its
  threshold, the threshold is not raised: the cause is fixed.
- When another change goes in, add to `env.ts` what `ENV_TS_CHANGE` says and run
  `node scripts/e2e-by-combination.mjs` (with `--comando="$HOME/.mixto/e2e-con-turno.sh"`).
- A new audit action is added to `AUDIT_ACTIONS` with its test: `audit-coverage.test.ts` goes red
  if it is left without it.
- A new connector brings no `.tsx`, `.css` or interface libraries: `no-ui-per-connector.test.mjs`
  goes red.
