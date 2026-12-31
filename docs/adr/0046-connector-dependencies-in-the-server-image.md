# 0046. Connector dependencies in the server mode image

Phase and task: F1

Date: 2026-11-19. Status: accepted, reviewed (F1-1 boundary). Fix (finding 13 of the review of F1 task
20). Anything marked as a proposal was not requested.

## What was happening

`deploy/server/Dockerfile` copied only seven `package.json` files by hand (`apps/web` and six packages
of `packages/`) before running `pnpm install --frozen-lockfile`. When building the server mode image
(`docker build -f deploy/server/Dockerfile .`), `pnpm` saw only 8 of the workspace's 14 projects and
left out `@mixto/query`, the four installed connectors (`connector-api`, `connector-bigquery`,
`connector-files`, `connector-postgres`) and the template.

When running `pnpm --filter @mixto/web build` (`next build` with Turbopack), the build failed with 40
`Module not found` errors:

- `Can't resolve '@mixto/connectors'` (23 times, in the four connectors and in `@mixto/query`).
- `Can't resolve '@mixto/core'` (15 times, in the connectors and in `@mixto/query`).
- `Can't resolve 'pg'` and `Can't resolve 'pg-cursor'` (in `packages/connector-postgres`).

The warehouse connector (`@mixto/connector-bigquery`) has no external library for the source (it speaks
HTTP directly over `context.network.fetch`, ADR 0035), but it failed all the same because it did not
have `@mixto/connectors` or `@mixto/core` linked.

## Decision

1. **Downloading the whole lockfile with `pnpm fetch` before copying the code** (`deploy/server/Dockerfile`):
   - Only `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml` and `.npmrc` are copied, and
     `RUN pnpm fetch` is run. `pnpm fetch` reads only the lockfile and fills pnpm's local store with
     all the monorepo's dependencies (without knowing or listing the workspace's folders).
   - Then the repository is copied (`COPY . .`) and
     `RUN pnpm install --frozen-lockfile --offline` is run, which links the workspace's 14 projects
     (including all connectors) and their own dependencies from the local store in less
     than a second, without downloading packages again.
   - Copying each `package.json` by hand was rejected (it would mean touching the `Dockerfile` every
     time a connector is added, breaking the criterion of task 27 / another change) and also using
     `# syntax=docker/dockerfile:1` with `COPY --parents` (it forces a download of the syntax frontend
     image from Docker Hub, which breaks installations with their own registry or with a download limit,
     ADR 0016).
2. **Quick test of the Dockerfile's structure** (`deploy/dockerfile.test.mjs`, proposal):
   runs inside `pnpm test` and the `agnostic` job without needing Docker. It requires that the
   `Dockerfile` not list `package.json` per folder, not use `# syntax=`, and keep the order
   `pnpm fetch` -> `COPY . .` -> `pnpm install --frozen-lockfile --offline`.
3. **Real test of the server mode image with all connectors**
   (`deploy/server/image-connectors.test.mjs` and script `pnpm test:server-image`, proposal):
   it builds the image from `deploy/server/Dockerfile`, brings up a temporary Postgres and a
   minimal HTTP server on the same Docker network (using the newly built image itself, without
   downloading extra Node images), runs the image's `node ops/migrate.mjs`, starts the standalone
   server and verifies that each connector announced by `GET /api/w/<slug>/connectors` is covered and
   works inside the container:
   - `postgres`: connection test, creation and a real query (`SELECT`) against Postgres (it exercises
     `pg` and `pg-cursor`).
   - `http-json`: connection test, creation and saved retest against the local HTTP service.
   - `bigquery`: there is no real local warehouse, so an HTTP server is brought up that speaks the
     warehouse's REST protocol on the same Docker network; the test generates an RSA key in
     memory, signs the JWT, exchanges the token, tests the connection and runs a real query
     (`SELECT 42 AS n`) inside the image.
   - `files`: connection test, creation, upload of a CSV to the disk store (`/data/files`), load
     into the materialization store and SQL query on the loaded table.
   - If a new connector is installed without adding its case to this test, the first check
     fails naming it.

## What it costs

- `pnpm fetch` is repeated only when `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml` or `.npmrc`
  change. When only source code changes, `pnpm install --frozen-lockfile --offline` links again from the
  local store (~0.5 s), instead of skipping that layer entirely.
- `pnpm test:server-image` needs Docker on the machine and does not run in `pnpm test` by default (the
  CI's `agnostic` job does not use Docker).

## For the tasks that follow

- **F1 task 27 (automatic discovery of connectors):** adding a new connector no longer
  requires touching `deploy/server/Dockerfile`. When a new connector is installed in the app,
  `deploy/server/image-connectors.test.mjs` will warn if its test case against the image is missing.
- **Local check and CI:** it is worth deciding whether `pnpm test:server-image` should become its own
  step in `~/.mixto/ci-local.sh` and in `.github/workflows/ci.yml` when GitHub Actions returns (it is
  noted as an open proposal in the PR).
