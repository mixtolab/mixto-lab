# 0124. How each F1 acceptance criterion is measured

Phase and task: F1

Date: 2026-11-23. Status: in main, not reviewed. F1 task 21, in preparation mode (N2). It does not close
another change: it provides the tools and provisional figures; the measurement that counts happens at
the end, on finished code. It touches no sensitive paths. Anything marked as a proposal was not
requested.

## What was decided

Task 21 measures the internal log's eleven acceptance criteria on the finished code, and comes last.
Pending work will still change exactly what is measured, so the independent part was done early: how
each criterion is measured, with tools ready, leaving only running them and recording results.
Per-criterion detail is in the internal log; here are the decisions.

### 1. Clock-dependent checks go in scripts, not the suite

No suite test waits on or measures a deadline. Millisecond judgments (cached response, engine cost, grid
frames) go in hand-run measurement scripts (`pnpm --filter @mixto/web medir:f1`). Only clock-independent
checks enter the suite: the rows the grid puts in the tree, that every audit action is named in a test,
that no connector ships UI, and the per-cache-adapter run plan.

### 2. Every figure: within the turn, three runs

Measurements run within the local control's turn (`lockf -k ~/.mixto/ci-local.turno ...`): outside it
another thread may be loading the machine. Each is 3 runs of 100 repetitions (`MEDIR_CORRIDAS`,
`MEDIR_REPETICIONES` for debugging) and the recorded figure is **the median of the runs' 95th
percentiles**. Each output records date, git revision, machine and load at start and end; if load
exceeded half the cores, the output says the figures do not count. Everything runs on its own database
and a system-assigned port, never the walkthroughs' (`e2e/env.ts`).

### 3. What each "Speed" figure is

- **Cached response (p95 < 100 ms "on the server").** The HTTP response time of the route running a
  published dataset with a duration policy, measured on the same machine, one person, after checking the
  response comes from cache (`origin: "cache"`) with all rows. It includes session, permissions and
  cache read, not network. Judged at 1,000 rows (**proposal**: the plan does not say); 100 and 100,000
  rows and 10 and 100 concurrent people are reported as data.
- **Engine overhead (< 50 ms, excluding the source).** An in-process measurement (`e2e/medir-motor.ts`)
  with everything real but the source: app database, slots, history, permissions and the "no cache"
  policy. Only the source is fake (in-memory, made-up data), and time inside it is measured: open,
  execute, read each batch, close. Engine cost = full `runQuery` minus that. Judged at 1,000 rows via
  the published dataset; the ad hoc query and 10 and 10,000 rows are data. Over HTTP it is measured
  separately, as data, not criterion.
- **"Without getting stuck" with 100,000 rows** (the team's rule, 23-Nov-2026, loading included):
  1. at most **200 rows in the page tree** with 100,000 loaded, at any position and with very tall
     windows: deterministic, so a **test** (`results-grid-100k.test.tsx`);
  2. while scrolling, **frame p95 ≤ 33 ms** (two frames at 60 Hz; 50 ms would be 20 fps);
  3. **no browser task over 100 ms** (respond to the user within 100 ms), while scrolling **and while
     the 100,000 rows arrive and render**: a grid freezing on receipt is stuck too. Time to first rows
     is also recorded. Points 2 and 3 are measured in Chromium (`e2e/medir-vara-f1.ts`). A control
     checks the long-task observer sees a deliberate 150 ms task; if not, the measurement stops rather
     than recording zeros. The browser reports tasks of 50 ms or more, enough to judge 100 ms.

### 4. Comparison with F0 is of method, not figures

F0 was measured on a 4-core, 16 GB cloud machine; this one on the local control's Mac. Absolute values
**are not compared**. What is kept is the method (app built and served from `standalone` output, one
instance, client on the same machine, 100 repetitions, nearest-rank median and p95), and the F0 shell
screens are rerun in the same run to get "today's F0" on this machine.

### 5. Portability: matrix now, full run at the end

One walkthrough run brings up server-mode installations and, with S3, serverless ones. The criterion's
combination (mode × cache adapter) is one such run per adapter: `scripts/e2e-by-combination.mjs`. Today
the installations fix `CACHE_DRIVER=postgres` in `apps/web/e2e/env.ts` (another change's file, untouched
here): the script **does not run** other adapters while `env.ts` does not read `FLOWS_CACHE_DRIVER`,
since they would give a meaningless green. The needed change is in the script itself (`ENV_TS_CHANGE`)
and the PR's "What remains open".

## What is assumed, and what happens if it fails

- **That the in-memory source stands in for a subtracted real source.** A real source taking different
  time does not change engine cost: time inside it is subtracted. If the connector did work outside its
  calls (say, on its own timer), it would be charged to the engine: the figure comes out higher, never
  lower. No data is lost or corrupted: the measurement uses its own database, deleted afterwards.
- **That the machine is quiet.** If not, the output says so, the figures do not count, and it is rerun.
- **That the browser's long-task observer sees what happens.** Its control checks this; if Playwright
  stopped reporting it reliably, the document says so rather than substituting an easier figure.

## For the tasks that follow

- At F1 close (task 21 complete): run `pnpm --filter @mixto/web build` and, within the turn,
  `pnpm --filter @mixto/web medir:f1`, and record figures in the internal log with main's revision. That
  document lists what to re-measure and why.
- Anyone changing what is measured (queue, query engine, results grid, per-request pre-response work)
  can rerun `medir:f1` to see the effect; a figure over threshold means fixing the cause, not raising
  the threshold.
- When another change lands, add to `env.ts` what `ENV_TS_CHANGE` says and run
  `node scripts/e2e-by-combination.mjs` (with `--comando="$HOME/.mixto/e2e-con-turno.sh"`).
- A new audit action goes into `AUDIT_ACTIONS` with its test: `audit-coverage.test.ts` goes red without
  it.
- A new connector ships no `.tsx`, `.css` or UI libraries: `no-ui-per-connector.test.mjs` goes red.
