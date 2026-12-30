# 0087. The image case travels with the connector, and the test runs when a change affects it

Phase and task: F1

Date: 2026-11-21. Status: accepted, reviewed (boundary F1-2). Fix (level N2, boundary F1-2).
It touches `deploy/server/image-connectors.test.mjs`, `.github/workflows/ci.yml`, `scripts/new-connector.mjs`
and each connector's folder (outside `src/`, so it is not a sensitive route).

## Context

The server mode image test builds the real image, brings it up and checks that each installed connector
loads and opens a connection. The list of the four connectors and each one's case were **hard-coded in
the file**. Since task 27 (ADR 0081) adding a connector only changes its folder and the lockfile, but
that test would have required touching `deploy/`, and the criterion "adding a connector modifies nothing
outside its folder" (F1-2) would not have been met. Also, the test did not run in any control: neither
CI nor the local one.

## Decision

- **The case travels with the connector**: `packages/connector-<id>/imagen/caso.mjs` (required) and
  `imagen/fuente-simulada.mjs` (optional). They go outside `src/` because they are not product code:
  they are not transpiled, and neither the sensitive-routes rule for `connector-*/src/` nor the type
  check sees them.
- **They are discovered like the registry**: `scripts/image-cases.mjs` uses
  `scripts/connectors-installed.cjs`, the same rule of what a connector is (ADR 0081). There is no list
  in `deploy/`. An installed connector without a case, a case without `connectorId` or `run`, or two
  with the same `connectorId`, make the test fail with a message naming the connector, before building
  the image. It is also compared with what the running image announces: a connector in the image without
  a case, or a case for one the image does not include, also fails.
- **A small contract for the case**: it exports `connectorId` (the manifest's `id`) and `run(ctx)`.
  `ctx` gives `api` (the app, in the test's space), `db` and `psql` (a temporary Postgres to seed) and
  `fuenteUrl(id)`. The simulated source is a module without imports whose `default` serves requests; the
  test gathers those of all connectors into **a single** fake server that knows about none of them, and
  each serves under `/<id>/`. The modules travel to the container base64-encoded in an environment
  variable and are loaded with `import("data:…")`: no mounted folders, which do not work the same on
  every machine.
- **The template brings the case** and `pnpm connector:new` copies it with the `id` changed. It covers
  the minimum (the image carries the connector and announces it) plus a `TODO` to go on to opening a
  connection and reading. The template's creation test checks that the new connector comes with its case
  and that it is discovered.
- **When the test runs is decided by a script**: `scripts/image-affected.mjs <base> <punta>` writes `si`
  or `no`. `ci.yml` (job `imagen`) and the local control use it. _Corrected (ADR 0093):_ the list in
  this ADR (whatever pins dependencies, the connector registry and `packages/connector-*`) was
  incomplete and let through a change that broke the image's migration. Today the list works the other
  way round: it always runs unless everything changed is a document, test, walkthrough or code in
  `apps/web/src/` outside `ops/`. See ADR 0093.
- **When in doubt, `si`**: a commit that does not exist, missing arguments, an argument git would read
  as an option, an error in the script itself or any output that is not exactly `no`. The caller runs
  the test unless it reads `no`. _(Corrected, ADR 0093: the assumption "the list of files is complete"
  was false; the script no longer needs it.)_

## For the tasks that follow

- **The local control** (`~/.mixto/ci-local.sh`, outside the repo) runs the test only if
  `[ "$(node scripts/image-affected.mjs "$base" "$punta" 2>/dev/null)" = "no" ] || node --test deploy/server/image-connectors.test.mjs`,
  with Docker, `base` being main at that moment and `punta` the merged branch.
- **The image is built with `COPY . .`**: the whole repo affects it. _Corrected (ADR 0093):_ we no
  longer claim that `pnpm build` and the walkthroughs cover what the list leaves out; it is not true for
  `build:migrate`, `build:ops` or the `standalone` output, which only the image exercises. What is left
  out today is only what ADR 0093 lists (documents, tests, walkthroughs and `apps/web/src/` except
  `ops/`).
- **A case may stop at the minimum**: the template leaves a `TODO` and nothing requires the case to go
  as far as reading from the source. The guide (step 9) says it has to; checking that is left to the
  connector's review. A higher minimum than today's can go into the conformance suite.
- A new connector whose source does not run in a container writes `imagen/fuente-simulada.mjs` (without
  imports); if it needs something the `ctx` contract does not provide, it is added to `ctx` in the image
  test and to the guide, not in a stray file.
