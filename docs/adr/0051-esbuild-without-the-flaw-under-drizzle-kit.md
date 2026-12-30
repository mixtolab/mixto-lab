# 0051. `esbuild` without the flaw under `drizzle-kit`

Phase and task: F1

Date: 2026-11-19. Status: accepted, reviewed (F1-1 boundary). Fix. It follows the dependency policy of
ADR 0049. Anything marked as a proposal was not requested by the plan.

## What was happening

`pnpm check:supply` warned of a moderate flaw, `GHSA-67mh-4wv8-2f99`, in `esbuild@0.18.20`
(`esbuild`'s development server lets any site make requests to it and read the
response). It came in only in development, through `drizzle-kit@0.31.11` → `@esbuild-kit/esm-loader` →
`@esbuild-kit/core-utils` → `esbuild@0.18.20`. Deadline of the advisory: 19-Dec-2026.

## What was tried

1. **Upgrading `drizzle-kit`.** `0.31.11` is the last stable version (`latest`) and still depends on
   `@esbuild-kit/esm-loader`. The only newer ones are the `1.0.0-beta.*` and `1.0.0-rc.*`: they are
   prereleases, they are tied to `drizzle-orm` 1.0 (another major version of the query engine) and
   change the format of the migrations folder, which clashes with ADR 0048 (main's migrations are not
   touched). A prerelease is not worth using just to clear a moderate development advisory. This path
   cannot be taken today.
2. **`pnpm`'s `override`** (chosen). The root `package.json` declares
   `"pnpm": { "overrides": { "@esbuild-kit/core-utils>esbuild": "0.25.12" } }`. It moves only that
   package's `esbuild` to `0.25.12`, the same version `@mixto/db` already pins and that is already in
   the lockfile, without the flaw (fixed since `0.25.0`). The `override` is bounded to that dependency:
   it does not touch anyone else's `esbuild`. `@esbuild-kit/core-utils` only uses `esbuild`'s transform
   API, which did not change between those versions.
3. The dated exception was not needed.

## What was checked with the override

- `pnpm check:supply`: 0 advisories in the audit; `esbuild@0.18.20` is no longer in the lockfile.
- `pnpm --filter @mixto/db db:generate`: "No schema changes"; it generates no migration.
- `node scripts/check-migrations.mjs` and `~/.mixto/migraciones-fijas.sh origin/main`: green;
  no `.sql` or journal entry changed.
- `db:migrate` twice in a row on an empty database: without error both times.

## What it costs

- While `drizzle-kit` depends on `@esbuild-kit/*`, the `override` is still needed. If a new version of
  `@esbuild-kit/core-utils` or of `drizzle-kit` changed what it asks of `esbuild`, `pnpm install` would
  reveal it when resolving the lockfile.

## For the tasks that follow

- When a stable version of `drizzle-kit` comes out that no longer brings `@esbuild-kit/*`, upgrade it and
  remove the `override` (check `pnpm.overrides` in the root `package.json`).
- If a major upgrade of `drizzle-kit` rewrites the snapshots of `packages/db/drizzle/meta`, that is
  allowed (ADR 0048), but no `.sql` or journal entry of main may change.

## Note: where the `override` ended up

Date: 2026-11-20. The `override` is no longer in the `pnpm` field of the root `package.json`: pnpm
10.28.0 (the version of `packageManager`) warns that that field "is no longer read" and ignores
`pnpm.overrides`. It moved to `overrides:` in `pnpm-workspace.yaml`, which is where pnpm reads it (see
[the settings documentation](https://pnpm.io/settings)). Same value
(`"@esbuild-kit/core-utils>esbuild": 0.25.12`). `pnpm install --frozen-lockfile` no longer warns and the
lockfile did not change. A regeneration from scratch, on a copy without lockfile, still resolves
`esbuild@0.25.12` under `@esbuild-kit/core-utils`. Where it says "check `pnpm.overrides` in the
root `package.json`", read `overrides` in `pnpm-workspace.yaml`. No new ADR is needed.
