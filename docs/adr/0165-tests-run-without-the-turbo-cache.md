# 0165. Tests run without the turbo cache

Date: 2026-11-26. Status: accepted, reviewed. Fix (G1 of the review of boundary F2-1). It replaces the
entry that another change put in `packages/core/turbo.json` (ADR 0149).

## Context

Turbo keeps the result of a task and repeats it as long as its declared inputs do not change. A test can
read any file of the repo. When it reads one that is not among its inputs, a change in that file comes out
green from the cache without the test running. It happened with `apps/chart-gallery/src/apart.test.ts`
(it reads the code of the packages) and with `apps/web/src/verificar-mixto.test.ts` (it reads
`.claude/skills/verify-mixto/`). Another change had declared its file by hand, and the other two stayed.

## Decision

`"cache": false` in the `test` task of the root `turbo.json`. The review extended it to `typecheck` and
`build` (see "Changes from the review"). The two per-package declarations that are no longer needed are
removed: `packages/core/turbo.json` (the one from another change) and
`packages/connector-plantilla/turbo.json` (proposal: it also turned off by hand the cache of its tests).

`scripts/turbo-tests.test.mjs` (proposal) checks it with real turbo (`turbo run test --dry=json`): each
package with a `test` script is in the plan and its task resolves `cache: false`. So it goes red if the
line is removed, if a package's `turbo.json` turns it on again or if the root one adds a `paquete#test`
without it. It also requires that `pnpm test` ask turbo only for the `test` task. It runs with
`node --test`, which does not go through the cache.

## Why not a check of inputs

The other way was a script in `pnpm lint` that required declaring each read from outside the package. It
does not remove the class, because by looking at the text it does not see:

- a path that is built while running: `apart.test.ts` walks `packages/` with `readdirSync` and reads what
  it finds;
- what a helper outside the tests reads, or a child process: `huellaDeFuentes`
  (`apps/web/e2e/verificar/instancia.ts`) asks `git ls-files` for the list of what it reads;
- what is not a file: the variables of `passThroughEnv` do not go into the hash, so a result made without
  a service could be repeated with the service present (ADR 0107).

With the tests without cache the three stop mattering, so the check is not added on top.

## What it costs

Measured on 26-Nov-2026 on main at `044fe039` (before merging task 25, another change, which adds
`packages/ui`), on a 12-core Mac shared with other threads, **one run of each**, inside the turn
(`lockf -k ~/.mixto/ci-local.turno /usr/bin/time -p <comando>`, so the wait for the turn does not count),
with `TURBO_CACHE_DIR` in a folder of its own, empty at the start. The machine's load varied a lot between
runs (`uptime`, from 6 to 65): they serve for the size of the difference, not for the exact second.
"Total" is `time`'s `real`; "turbo", its `Time:` line; "from the cache", its `Cached:` line (it also
counts `typecheck`).

| Case                       | Command                                                                                         | With cache (main)                     | Tests without cache                |
| -------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------- | ---------------------------------- |
| Cold                       | `pnpm test` with `TURBO_FORCE=true`; without cache, `pnpm turbo run test` with the folder empty | total 261.5 s; turbo 2m4s; 0 of 29    | turbo 2m17s; 0 of 29               |
| Repeated without changes   | `pnpm test`                                                                                     | total 154.9 s; turbo 20.0 s; 27 of 29 | total 276.8 s; turbo 2m8s; 9 of 29 |
| Change in `packages/core`  | `pnpm turbo run test`                                                                           | turbo 2m10s; 0 of 29                  | turbo 2m10s; 0 of 29               |
| Change in `packages/agent` | `pnpm turbo run test --continue`                                                                | turbo 1m28s; 25 of 29                 | not measured                       |

The rest of `pnpm test` is the script tests (`node --test`), which never had a cache: 137 s and 148 s
according to their `duration_ms` line in the cold run and in the repeated one without test cache.

In short: repeating `pnpm test` without changes costs some two minutes more (154.9 s against 276.8 s). On
changing `core` nothing changes. A change that touches few packages loses less: with the `agent` one the
cache left the turbo part at 1m28s, and without it running all the tests took between 2m8s and 2m17s in
the other runs (that case was not measured). The local control already runs without cache
(`TURBO_FORCE=true` in `~/.mixto/ci-local.sh`).

## Checked

With a warm cache, also on `044fe039`:

- With main's `turbo.json`, the comment `// chart-gallery` in `packages/agent/src/index.ts` leaves
  `chart-gallery:test` in `cache hit` and `pnpm turbo run test --continue` ends in 0. With
  `.claude/skills/verify-mixto/SKILL.md` empty, `web:test` stays in `cache hit` and it also ends in 0.
- A third mock test in `packages/reference-data`, which builds while running the path of a file of
  `docs/`: with main's `turbo.json`, on changing the file it gives `cache hit` and green.
- With the decision, the three breakages at once and `pnpm test --continue`: it exits with 1 and
  `chart-gallery`, `web` and `reference-data` fail, one test each, by its assertion. The mock test was
  deleted afterward; nobody declared it.
- The guard: without the root line it lists the tasks with cache; with `"cache": true` in
  `packages/query/turbo.json`, or with a `@mixto/db#test` entry without the line in the root one, it names
  that task; with `pnpm test` asking for `turbo run test typecheck` it fails; and if its filter stops
  finding the tasks, it fails instead of passing with an empty list.

## What is assumed, and what happens if it fails

- **That `"cache": false` stops turbo from repeating a result.** The breakages above check it against turbo
  2.11.11, the repo's version.
- **That `pnpm test` reaches the tests through turbo.** The guard requires that it ask only for the `test`
  task. Since the review it also requires that no turbo task use the cache, including one that runs tests
  and arrives through a `dependsOn`.
- If any of this fails, the worst is a green from the cache in the developer's copy; no data is lost, and
  the local control keeps running without cache.

## For the tasks that follow

- A new test can read any file of the repo without declaring anything. `"cache": true` is not added to any
  task in any `turbo.json`.
- The inputs of `apps/web/turbo.json` (ADR 0081) no longer decide whether a task runs. They are left:
  `scripts/turbo-connectors.test.mjs` requires that the hash of each task change with the connectors.
- If the two minutes come to weigh, what cuts time without going back to the class is filtering by hand
  while working (`pnpm turbo run test --filter=<paquete>`) and running everything at the end.

## Changes from the review

Review (Opus 5.5, 26-Nov-2026). The measurements are of one run each, inside the turn, with a
`TURBO_CACHE_DIR` of its own, and with the machine shared (`uptime`, from 6 to 16).

- **`typecheck` and `build` had the same hole, and now they also go with `"cache": false`.** All the
  `tsconfig.json` files extend the root `tsconfig.base.json`, and no package declares it. The base was
  changed with `"noPropertyAccessFromIndexSignature": true`. First
  `turbo run typecheck --filter=@mixto/core` was run. The second run gave `cache hit` and exit 0; with
  `--force` it gave red (TS4111). With the base changed, none of the 22 `typecheck` and `build` tasks
  changed hash (`--dry=json`). The same happened with `build`. With the configuration of another change,
  `pnpm build` repeated with the base changed gave `cache hit` in the app and in the gallery, and exit 0.
  With `--force` it gave red: the app's `next build` checks the types with that base (TS4111). `outputs`
  was removed from `build`, as it is not used without cache. With the fix, the same breakage gives red on
  the second run.
- **The guard looked only at the `test` task.** It stayed green in two cases. One: a `test:unit` task with
  cache that runs the tests and is reached by `dependsOn` from a `test` without cache. Another: a
  `typecheck` with cache that runs `vitest`. Now it requires every task that any `turbo.json` names to
  resolve `cache: false` in turbo's plan. The root one counts, also with `paquete#tarea` entries, and that
  of each package. It also requires the plan to bring each package that has that script. Against the
  `turbo.json` of another change it goes red and lists 22 tasks with cache. It also goes red with each of
  these changes:
  - the `test:unit` task above;
  - `"cache": true` in a package's `typecheck`;
  - `build` without the line;
  - a `turbo.jsonc`, which turbo also reads and which the list of tasks would not look at.
- **`--cache=local:rw` and `TURBO_CACHE=local:rw` do not turn the cache back on** for a task with
  `"cache": false`. In turbo 2.11.11 they gave `cache bypass` both times, in two consecutive runs.
- **The cost of adding `typecheck` and `build` is small:**
  - full `pnpm typecheck` takes 4 to 6 s without cache.
  - `pnpm build` repeated without changes goes from 0.7 s to 7.0 s. Cold it takes 13.0 s.
  - `pnpm test` repeated without changes:
    - with the configuration of another change: 277.0 s (turbo 2m12.8s; 10 of 31 from the cache, all of
      `typecheck`). The above is reproduced.
    - with that of the review: 258.0 s (turbo 1m58.3s; 0 of 31).

  The difference between the two is the machine's load, not the fix.
- **Half of `pnpm test` is the script tests** (`node --test`, 136 to 144 s), which never had a cache.
- **Getting back the cache of `test` without going back to the class** requires knowing what each test
  really reads: also the child processes (`git ls-files`) and what is not a file (`passThroughEnv`). On
  macOS that requires tracing the file system with administrator permissions, or wrapping `fs` and
  `child_process` in each suite. It is not done: it is a task of its own, and what it gains is at most the
  turbo part (some two minutes).
