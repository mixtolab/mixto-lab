# 0165. Tests run without the turbo cache

Phase and task: Fix

Date: 2026-11-26. Status: accepted, reviewed. Fix (G1 of the review of boundary F2-1). It replaces the
entry that another change put in `packages/core/turbo.json` (ADR 0149).

## Context

Turbo caches task results and replays them while declared inputs are unchanged. A test can read any repo
file. Changing a file outside its inputs then comes out green from cache without running. It happened
with `apps/chart-gallery/src/apart.test.ts` (it reads the code of the packages) and with
`apps/web/src/verificar-mixto.test.ts` (it reads `.claude/skills/verify-mixto/`). Another change had
declared its file by hand, leaving the other two.

## Decision

`"cache": false` in the `test` task of the root `turbo.json`. The review extended it to `typecheck` and
`build` (see "Changes from the review"). The two now-unneeded per-package declarations are removed:
`packages/core/turbo.json` (the other change's) and `packages/connector-plantilla/turbo.json` (proposal:
it also disabled its test cache by hand).

`scripts/turbo-tests.test.mjs` (proposal) verifies with real turbo (`turbo run test --dry=json`): every
package with a `test` script is in the plan resolving `cache: false`. So it goes red if the line is
removed, a package `turbo.json` re-enables it, or the root adds a `paquete#test` without it. It also
requires `pnpm test` to ask turbo only for `test`. It runs via `node --test`, uncached.

## Why not a check of inputs

The alternative was a `pnpm lint` script requiring every out-of-package read to be declared. It does not
eliminate the class, since text inspection misses:

- runtime-built paths: `apart.test.ts` walks `packages/` with `readdirSync` and reads what it finds;
- reads by non-test helpers or child processes: `huellaDeFuentes`
  (`apps/web/e2e/verificar/instancia.ts`) gets its file list from `git ls-files`;
- non-files: `passThroughEnv` variables are not hashed, so a result made without a service could replay
  with it present (ADR 0107).

Uncached tests make all three moot, so no check is added.

## What it costs

Measured 26-Nov-2026 on main at `044fe039` (before merging task 25, another change adding
`packages/ui`), on a 12-core Mac shared with other threads, **one run each**, inside the lock
(`lockf -k ~/.mixto/ci-local.turno /usr/bin/time -p <comando>`, so lock waiting does not count), with a
dedicated, initially empty `TURBO_CACHE_DIR`. Load varied widely between runs (`uptime` 6 to 65): good
for magnitude, not exact seconds. "Total" is `time`'s `real`; "turbo", its `Time:` line; "from cache",
its `Cached:` line (includes `typecheck`).

| Case                       | Command                                                                                         | With cache (main)                     | Tests without cache                |
| -------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------- | ---------------------------------- |
| Cold                       | `pnpm test` with `TURBO_FORCE=true`; without cache, `pnpm turbo run test` with the folder empty | total 261.5 s; turbo 2m4s; 0 of 29    | turbo 2m17s; 0 of 29               |
| Repeated, unchanged        | `pnpm test`                                                                                     | total 154.9 s; turbo 20.0 s; 27 of 29 | total 276.8 s; turbo 2m8s; 9 of 29 |
| Change in `packages/core`  | `pnpm turbo run test`                                                                           | turbo 2m10s; 0 of 29                  | turbo 2m10s; 0 of 29               |
| Change in `packages/agent` | `pnpm turbo run test --continue`                                                                | turbo 1m28s; 25 of 29                 | not measured                       |

The rest of `pnpm test` is script tests (`node --test`), never cached: 137 s and 148 s by their
`duration_ms` in the cold run and the uncached repeat.

In short: repeating `pnpm test` unchanged costs about two more minutes (154.9 s vs 276.8 s). Changing
`core` changes nothing. Changes touching few packages lose less: with `agent`, cache left turbo at
1m28s, versus 2m8s to 2m17s for all tests uncached in other runs (that case unmeasured). Local checks
already run uncached (`TURBO_FORCE=true` in `~/.mixto/ci-local.sh`).

## Checked

Warm cache, also on `044fe039`:

- With main's `turbo.json`, adding the comment `// chart-gallery` to `packages/agent/src/index.ts`
  leaves `chart-gallery:test` as `cache hit` and `pnpm turbo run test --continue` ends in 0. With
  `.claude/skills/verify-mixto/SKILL.md` emptied, `web:test` stays `cache hit`, also exit 0.
- A third, mock test in `packages/reference-data` building a `docs/` file path at runtime: with main's
  `turbo.json`, changing the file gives `cache hit`, green.
- With the decision, all three breakages and `pnpm test --continue`: exit 1, `chart-gallery`, `web` and
  `reference-data` each failing one test by assertion. The mock test was then deleted; nothing declared
  it.
- The guard: without the root line it lists cached tasks; with `"cache": true` in
  `packages/query/turbo.json`, or a root `@mixto/db#test` entry lacking the line, it names that task; if
  `pnpm test` asks `turbo run test typecheck`, it fails; and if its filter finds no tasks, it fails
  rather than pass on an empty list.

## What is assumed, and what happens if it fails

- **That `"cache": false` stops turbo replaying results.** The breakages above verify it against turbo
  2.11.11, the repo's version.
- **That `pnpm test` reaches tests through turbo.** The guard requires it ask only `test`. Since the
  review it also requires no turbo task be cached, including test-running ones reached via `dependsOn`.
- If any of this fails, the worst case is a cached green on a developer's copy; no data lost, and local
  checks still run uncached.

## For the tasks that follow

- New tests may read any repo file without declaring it. No `turbo.json` task gets `"cache": true`.
- The inputs of `apps/web/turbo.json` (ADR 0081) no longer decide whether tasks run. Kept:
  `scripts/turbo-connectors.test.mjs` requires each task hash to change with connectors.
- If the two minutes start to hurt, what saves time without reviving the class is manual filtering while
  working (`pnpm turbo run test --filter=<paquete>`), running everything at the end.

## Changes from the review

Review (Opus 5.5, 26-Nov-2026). One run per measurement, inside the lock, dedicated `TURBO_CACHE_DIR`,
shared machine (`uptime` 6 to 16).

- **`typecheck` and `build` had the same hole and now also use `"cache": false`.** All `tsconfig.json`
  files extend root `tsconfig.base.json`, declared by no package. The base was changed with
  `"noPropertyAccessFromIndexSignature": true`. First `turbo run typecheck --filter=@mixto/core` was
  run. The second run gave `cache hit`, exit 0; with `--force`, red (TS4111). With the base changed,
  none of the 22 `typecheck` and `build` tasks changed hash (`--dry=json`). Same with `build`. With the
  other change's configuration, `pnpm build` repeated with the changed base gave `cache hit` in app and
  gallery, exit 0. With `--force`, red: the app's `next build` typechecks with that base (TS4111).
  `outputs` was removed from `build`, unused without cache. With the fix, the same breakage goes red on
  the second run.
- **The guard only checked `test`.** It stayed green in two cases: a cached `test:unit` running tests,
  reached via `dependsOn` from an uncached `test`; and a cached `typecheck` running `vitest`. Now every
  task named by any `turbo.json` must resolve `cache: false` in turbo's plan, root (including
  `paquete#tarea` entries) and per-package. The plan must also include every package with that script.
  Against the other change's `turbo.json` it goes red, listing 22 cached tasks. It also goes red with
  each of:
  - the `test:unit` task above;
  - `"cache": true` in a package's `typecheck`;
  - `build` without the line;
  - a `turbo.jsonc`, which turbo reads but the task list would skip.
- **`--cache=local:rw` and `TURBO_CACHE=local:rw` do not re-enable cache** on a `"cache": false` task.
  In turbo 2.11.11 both gave `cache bypass` in two consecutive runs.
- **Adding `typecheck` and `build` costs little:**
  - full `pnpm typecheck` takes 4 to 6 s uncached.
  - `pnpm build` repeated unchanged goes from 0.7 s to 7.0 s; cold, 13.0 s.
  - `pnpm test` repeated unchanged:
    - with the other change's config: 277.0 s (turbo 2m12.8s; 10 of 31 cached, all `typecheck`).
      Reproduces the above.
    - with the review's: 258.0 s (turbo 1m58.3s; 0 of 31).

  Their difference is machine load, not the fix.
- **Half of `pnpm test` is script tests** (`node --test`, 136 to 144 s), never cached.
- **Restoring `test` caching without reviving the class** needs knowing what each test truly reads:
  child processes (`git ls-files`) and non-files (`passThroughEnv`) included. On macOS that needs file
  system tracing with admin rights, or wrapping `fs` and `child_process` per suite. Not done: a task of
  its own, gaining at most turbo's part (about two minutes).
