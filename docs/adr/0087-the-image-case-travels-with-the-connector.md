# 0087. The image case travels with the connector, and the test runs when the change affects it

Date: 2026-11-21. Status: accepted, reviewed (boundary F1-2). Fix (level N2, boundary F1-2).
It touches `deploy/server/image-connectors.test.mjs`, `.github/workflows/ci.yml`, `scripts/new-connector.mjs`
and each connector's folder (outside `src/`, so it is not a sensitive route).

## Context

The server mode image test builds the real image, brings it up and checks that each
installed connector loads and opens a connection. It had **written in the file** the list of the four
connectors and each one's case. Since task 27 (ADR 0081) adding a connector only changes its
folder and the lockfile, but that test would have asked to touch `deploy/` and the criterion "adding a
connector modifies nothing outside its folder" (F1-2) would not have been met. Besides, the test did not
run in any control: neither CI nor the local one.

## Decision

- **The case travels with the connector**: `packages/connector-<id>/imagen/caso.mjs` (required) and
  `imagen/fuente-simulada.mjs` (optional). They go outside `src/` because they are not product code: they are not
  transpiled, neither the sensitive-routes rule of `connector-*/src/` nor the types see them.
- **They are discovered like the registry**: `scripts/image-cases.mjs` uses `scripts/connectors-installed.cjs`,
  the same rule of what a connector is (ADR 0081). There is no list in `deploy/`. An installed connector
  without a case, a case without `connectorId` or `run`, or two with the same `connectorId` make the
  test fail with a message that names the connector, before building the image. Besides it is compared with
  what the running image announces: a connector of the image without a case, or a case of one the
  image does not bring, also fails.
- **A small contract for the case**: it exports `connectorId` (the manifest's `id`) and
  `run(ctx)`. `ctx` gives `api` (the app, in the test's space), `db` and `psql` (a temporary
  Postgres to seed) and `fuenteUrl(id)`. The simulated source is a module without imports whose
  `default` serves requests; the test gathers those of all connectors into **a single** fake
  server, which knows of none, and each serves under `/<id>/`. The modules travel to the
  container in base64 through an environment variable and are loaded with `import("data:…")`: without mounted
  folders, which do not work the same on all machines.
- **The template brings the case** and `pnpm connector:new` copies it with the `id` changed. It brings the floor
  (the image carries the connector and announces it) and a `TODO` to get to opening a connection and reading. The
  template's creation test checks that the new connector brings its case and that it is discovered.
- **When the test runs is decided by a script**: `scripts/image-affected.mjs <base> <punta>` writes
  `si` or `no`. `ci.yml` (job `imagen`) and the local control use it. _Corrected (ADR 0093):_ the
  list this ADR brought (what fixes dependencies, the connector registry and `packages/connector-*`)
  was not complete and let through a change that broke the image's migration. Today the list goes the
  other way round: it always runs unless everything changed is a document, test, walk or code of
  `apps/web/src/` outside `ops/`. See ADR 0093.
- **In doubt, `si`**: a commit that does not exist, missing arguments, an argument git would read
  as an option, an error of the script itself or any output that is not exactly `no`. The
  caller runs the test unless it reads `no`. _(Corrected, ADR 0093: the assumption "the list of files is
  complete" was false; the script no longer needs it.)_

## For the tasks that follow

- **The local control** (`~/.mixto/ci-local.sh`, outside the repo) runs the test only if
  `[ "$(node scripts/image-affected.mjs "$base" "$punta" 2>/dev/null)" = "no" ] || node --test
  deploy/server/image-connectors.test.mjs`, with Docker, `base` the main of that moment and `punta` the
  merged branch.
- **The image is built with `COPY . .`**: the whole repo affects it. _Corrected (ADR 0093):_ it is no longer
  said that `pnpm build` and the walks cover what the list leaves out; it is not true for
  `build:migrate`, `build:ops` or the `standalone` output, which only the image runs. What is left out
  today is only that of ADR 0093 (documents, tests, walks and `apps/web/src/` except `ops/`).
- **A case may stay at the floor**: the template leaves a `TODO` and nothing requires the case to get
  to reading from the source. The guide (step 9) says it has to get there; checking it is left to the review of the
  connector. A floor of more checks than today's can go to the conformance suite.
- A new connector whose source does not run in a container writes `imagen/fuente-simulada.mjs`
  (without imports); if it needs something the contract of `ctx` does not give, it is added to `ctx` in the image
  test and to the guide, not to a loose file.
