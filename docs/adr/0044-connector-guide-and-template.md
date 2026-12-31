# 0044. Guide and template for writing a connector

Phase and task: F1 · 20

Date: 2026-11-19. Status: built and reviewed (see "Changes from the review"). Task 20 of F1. Anything
marked as a proposal was not requested.

The request: a "how to write a connector" guide and a template to start from. It is done when someone
who did not write the contract creates a new connector that passes the suite without touching the core.
F1's criterion is stricter: adding a connector does not modify any file outside its folder (ADR 0036 and
0035 said it was not met). The task narrows that gap as much as possible **without changing the
connector contract** (ADR 0022), and puts in writing what it does not.

## Decision

**The guide** is in [`docs/connectors/guide.md`](../connectors/guide.md), in plain Spanish and written
for someone who does not know the contract: the step-by-step recipe, what changes in each family, what
the suite does not check and "what the contract does not say yet". It is linked from `README.md`.

**The template** is a real workspace package, `packages/connector-plantilla`, of the `tabular` family.
It passes the suite on its own (16 checks pass, 6 are skipped with their reason) against an invented
source of its own. It separates the contract from the source with a seam of two interfaces
(`SourceDriver` and `SourceLink`, in `source.ts`): `connector.ts` meets the contract and barely changes;
whoever writes a connector replaces `driver.ts` (today a `TODO`) and the harness's invented source.
Being a real package, not loose files, is what keeps it from rotting: types, lint and the suite always
run on it.

**`pnpm connector:new <id>`** (`scripts/new-connector.mjs`) copies the template to
`packages/connector-<id>`, changing the names. It only uses `node:fs`, and is tested with `node --test`
(`scripts/new-connector.test.mjs`). It does not copy `verificacion/`, which is the template's creation
test.

## What stopped being touched on adding a connector

Before, adding a connector touched seven places outside its folder. Now:

| Place                                                  | Before                                           | Now                                                                                      |
| ------------------------------------------------------ | ------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `apps/web/next.config.ts` (`transpilePackages`)        | one line per connector                           | the list comes from the `@mixto/*` dependencies of the app's `package.json`              |
| `.github/workflows/ci.yml`                             | one step per connector                           | a single step, `pnpm conformance:connectors`, which discovers the harnesses              |
| `scripts/agnostic.config.json` (`platformAllowedDirs`) | one folder per connector that names its platform | each connector declares in its `package.json` the platforms it names (`mixto.platforms`) |
| `e2e/conexiones.spec.ts` and walks                     | they assumed a number of connectors              | none depends on the number (task 18 already left it that way)                            |
| `apps/web/package.json`                                | the connector's dependency                       | **the same**                                                                             |
| `apps/web/src/server/connectors.ts` (`INSTALLED`)      | one line                                         | **the same**                                                                             |
| `pnpm-lock.yaml`                                       | what `pnpm install` writes                       | **the same**                                                                             |

**What still changes, and why:**

- `pnpm-lock.yaml` changes when the connector is created: `pnpm install` writes an importer for each
  workspace package. It is a generated file that nobody edits, and with pnpm there is no way to avoid
  it. It is the only change outside the folder when **creating** the connector and passing the suite.
- `apps/web/package.json` and `apps/web/src/server/connectors.ts` change when the connector is
  **installed** in the app. The app declares which packages it ships (rule 3 of `check-deps` requires
  it: a package only imports what it declares) and which connectors it registers. Each installation
  could ship its own, so writing it is a decision, not a consequence. Avoiding it requires generating
  code at build time or a registry by discovery, and that changes how the app records connectors (ADR
  0027). **It was not done**; it remains a proposal for the team (below).

So F1's criterion is met for creating a connector and half met for installing it: two files by hand,
named, measured and explained in the guide.

## How it is checked

`packages/connector-plantilla/verificacion/crear-conector.test.ts`, which runs in `pnpm test`
(`turbo run test`, not the earlier `node --test`, because it needs `tsx` and the workspace links). It
makes a throwaway copy of the repo (the files git knows, without `node_modules`), runs there
`pnpm connector:new hojas-inventadas` and `pnpm install --offline`, and then the new package's types,
its tests, the conformance suite by command and through CI's discovery, `biome`, `check-deps` and
`check-agnostic`. It compares the hash of each file before and after and requires:

1. The suite passes with 0 failures, by command and discovered the way CI discovers it.
2. Outside the connector's folder only `pnpm-lock.yaml` changed. If another file changes, the test fails
   naming it.
3. The app files that name the reference connectors are exactly `apps/web/package.json` and
   `apps/web/src/server/connectors.ts` (they are searched for in the repo; it is not a hand-written list
   of what changed). If a third one appears, the test fails.
4. The guide names each of those files and the lockfile, and explains the recipe's commands.

The live tree and its lockfile are not touched: everything happens in the copy. It takes some 15 seconds.

**Installing, measured separately.** The second measurement (two app files) does not come out of the
automated test, which looks for files that name the connectors and excludes tests. It was checked once
by hand: an invented connector was created, its dependency added to `apps/web/package.json` and its line
to `INSTALLED`, and with that `pnpm lint`, `pnpm typecheck`, the app's 925 tests, `pnpm build`,
`pnpm check:agnostic` and the 41 walkthroughs passed. Then it was reverted. No third file had to change.

## Proposals (not requested)

They are marked as proposals because the plan asked for none of them.

- **`pnpm conformance:connectors` and `mixto.conformance`** (`scripts/conformance-connectors.mjs`): each
  connector states its harness in its `package.json` and CI runs a single command. A connector without
  that line makes the command fail; it is not skipped. **Effect on the local check:**
  `~/.mixto/ci-local.sh` takes the conformance runs with a `grep` of
  `pnpm conformance packages/...#Nombre` in `ci.yml`. With this change the `grep` finds nothing and
  those four runs stop happening in the local check until the script runs `pnpm conformance:connectors`.
  The four suites remain covered by each package's `conformance.test.ts` inside `pnpm test` (the
  Postgres one needs `TEST_DATABASE_URL`, like the other database tests), but the run by command, which
  is what CI runs, will not happen in the local check of **this same PR**: the orchestrator must run
  `pnpm conformance:connectors` by hand. **The script is outside the repo and was not edited.**
- **Platforms declared by the connector** (`mixto.platforms` in its `package.json`), instead of
  `platformAllowedDirs`. It is narrower than before: ADR 0035 allowed **all** the platforms on the list
  inside the connector's whole folder; now only the ones it declares. It removes
  `packages/connector-bigquery` from the list. A malformed declaration fails the rule.
- **`transpilePackages` derived** from the app's `@mixto/*` dependencies.
- **The template is `tabular`**, and the guide leads you by the hand to `sql` and `api`. The most common
  family for a new connector is `sql`, and a second template may be worthwhile; it was not done because
  each one weighs some 500 lines and both would have to be kept up to date.
- **Automatic registration in the app** (which would close F1's criterion to the letter). Two ways, for
  the team: (a) a module generated at build time from the app's `@mixto/connector-*` dependencies, not
  committed to the repo; the dependency stays in `apps/web/package.json`, so the change outside the
  folder is reduced to that file and the lockfile; (b) a `pnpm` hook (`.pnpmfile.cjs`) that adds those
  dependencies on its own, so `package.json` does not change, but rule 3 of `check-deps` and whoever
  reads `package.json` no longer see what the app uses. Recommendation: (a).

## Gaps in the contract (proposals for the team, without changing the contract)

They are described, with what a connector author does meanwhile, in the guide's section "What the
contract does not say yet". Summary, with the proposal for each:

1. **A resource that does not exist, without a catalog** (ADR 0036): the suite cannot provoke it, and
   `error_classes` and `error_messages` are skipped. Proposal: let the harness provide a read that must
   fail.
2. **`checkConnector` does not validate the options of `read`** (ADR 0036): the session receives them
   unchecked even though the type says otherwise. Proposal: validate the options as it already validates
   the connection data.
3. **The dialect does not declare text escaping** (ADR 0030): the parser deduces it from
   `identifierEscape`. Proposal: let the dialect declare it.
4. **The dialect does not declare how to mark a parameter with its type** (ADR 0031). Proposal: let it
   declare it and the engine always use it.
5. **Statements without a semicolon** (ADR 0031). Proposal: let the dialect declare it and the filter
   add the commands that open a statement.
6. **What `read_only_session` promises** (ADR 0035): that the source opens the session read-only, or
   that a barrier of its own is enough. Proposal: the one ADR 0035 already made (say "it executes
   nothing that is not a read", with both forms, or a separate capability).
7. **`fetch` does not separate `resolve` from `connect`** and **`estimate` does not return the statement
   type** (ADR 0035).
8. **`introspect` with no way to ask for a part** (ADR 0022, 0037).

None was changed. Meeting the task's condition required no change to the contract.

## What it costs

- The creation test depends on `pnpm install --offline` with a full store: on a machine without it, it
  fails with a message that says so. In CI and the local check the store is already there.
- `git` has to be available (the test copies the files git knows).
- Each connector still needs two files edited by hand to be installed in the app.
- The template covers one family; whoever writes a `sql` connector starts from it and from
  `memory-sql-connector`.
- The suite skips 6 checks in the template (the query ones). The path to `sql` was tested by converting
  a copy of the template with five changes (19 pass, 3 are skipped, section 5 of the guide); it was not
  tested with `estimate`, `async_jobs` or `read_only_session`, nor with an `inline` dialect.

## For the tasks that follow

- **The review** must create a connector following only the guide, in a session that does not know it,
  and note where it got stuck. Whatever it got stuck on is fixed in the guide, not in this ADR.
- **21 (measurement and closing):** F1's criterion 1 is met for creating and half met for installing;
  the team's decision on automatic registration determines whether it closes fully.
- **`~/.mixto/ci-local.sh`:** it must run `pnpm conformance:connectors` instead of the `grep`.

## Changes from the review

Cold review (2026-11-19, another session, which had not written the guide). **Nothing serious**: the
done criterion is met, the connector contract was not touched (`packages/connectors` and ADR 0022 remain
identical), no check was loosened and what the PR says it ran did run. Anything marked as a proposal was
not requested.

**The acid test.** A session that only read the guide created `libreta-local` in a separate copy: an
invented connector of the `sql` family over a local SQLite file, with no credential or network (a source
of a different shape from the template, which is `tabular` with a credential and network).

- The suite passes 16 checks and skips 6, each with its reason: via `pnpm conformance`, via
  `pnpm conformance:connectors libreta-local` and via the package's `pnpm test` (the last one after
  editing `conformance.test.ts`: see the first gap below).
- Installed as step 8 of the guide says, outside its folder only `apps/web/package.json`,
  `apps/web/src/server/connectors.ts` and `pnpm-lock.yaml` changed. Not `next.config.ts`, not CI, not
  the agnosticism rule. With that, `pnpm build` passes, the connector appears in the gallery, its form
  comes from the manifest, the connection test goes step by step, the catalog explores it and a
  published dataset with a query against it returns the rows. All the app's walkthroughs pass with that
  fifth connector installed (none assumes a number of connectors).
- The guide's conversion to `sql`, repeated to the letter on the template, passes 19 and skips 3, as it
  says; but it is six changes, not five (see below).

**What the guide did not say or got wrong** (all fixed in the guide):

1. `conformance.test.ts` carried a minimum of checks written for a `tabular` source with a credential
   and network, and the guide said "don't change it". With any other source, `pnpm test` failed until it
   was edited (here, removing four and adding six). Now the minimum comes from the manifest and is not
   touched (proposal, below).
2. The `sql` recipe did not mention the dialect name (`dialect.name`, mandatory and with a pattern; the
   error showed up when running the suite) or that `parameters` is an object with `prefix` for
   `numbered` and `named`; it is six changes, not five (`index.ts` exported the resource fields); and
   the invented source needed to know that comparing against a null parameter returns no rows.
3. It did not say what to do without a network or credential: the `resolve` step requires a network
   destination, the three requirements were not written down (only `outbound_network` is checked by the
   suite) and `local_disk` means "disk for temporary files", not "reading a file on the server". There
   is a new section and a new gap in the contract (12).
4. It did not say what each common type accepts (`boolean` only `true` or `false`, `date` only text),
   that `description` is optional in the manifest, or that changing the template's fields does not
   require raising `settingsVersion`; and it let through the `TODO`s the generator writes in the
   description.
5. It said the three installation changes "are measured by the verification test". They were not: the
   test only searched which files name the connectors, and the ADR admitted that installation had been
   measured by hand (see change 3, below).

**Code changes** (proposals, each with its test, which fails without it):

1. **The minimum of `conformance.test.ts` comes from the manifest** (`src/testing/required-checks.ts`):
   secrets require `wrong_credential` and `secrets`; `outbound_network`, `unreachable`; `sql`, the query
   ones; `cancel`, `abort`; and so on for each capability. It requires more than before (16 of 22 in the
   template, against 13). It only accepts skipping `no_read_permission` and `identifier_names`, and only
   for the reason the suite writes (a source without permissions; one that does not accept quoted names
   and declares it with `hostileNamesUnsupported`): without that second exception, a `sql` source that
   the guide allows to skip it would have failed the test, the same defect as before with a different
   check. The same test, unchanged, passes against the acid test's `sql` connector, with and without
   `hostileNamesUnsupported`. `verificacion/minimo-de-comprobaciones.test.ts` tests that the minimum
   bites: a required check skipped for another reason shows up as missing, and it fails if the minimum
   stops requiring or if the excuse accepts any reason. (A harness that stops providing `unreachable` or
   `wrongCredential` makes the suite itself fail, not this minimum.)
2. **`detectWrite` can no longer make `test` throw.** The contract says that a source problem goes in
   the step that failed; the template caught `authenticate` and `read`, but a source error in
   `detectWrite` escaped from `test`. Now it is left as a skipped `write_check` step with "unknown"
   access, the same as the Postgres connector; a connector failure or a cancelled test is thrown. The
   suite does not see it (it does not provoke that error): `verificacion/prueba-de-conexion.test.ts`
   tests it.
3. **The creation test installs for real.** After creating and testing the connector, it does in the
   copy what step 8 does (the dependency in `apps/web/package.json`, the `import` and the `INSTALLED`
   line), checks that without the dependency `check-deps` fails ("imports ... without declaring it") and
   with it passes, updates the lockfile and requires that outside the folder exactly those two files and
   the lockfile changed. It also requires at least 15 checks to pass (before, the text "0 failed" was
   enough, which a report that passed nothing also satisfies). It still does not measure the `build` or
   the walkthroughs with the connector installed; the guide says so.
4. **The template's types check `verificacion/`**, which `tsc` did not look at (`pnpm typecheck` did not
   cover the done-criterion test). A new connector does not copy it, nor its entry in `tsconfig.json`.

**Checked by deliberately breaking things** (leaving nothing in the repo): a failing harness makes
`pnpm conformance:connectors` fail (as does a connector without `mixto.conformance`); a generator that
touches `next.config.ts`, `README.md` or `config.ts` makes the creation test fail and name the file; so
do a third file naming a connector, a guide that does not name the registry, a dependency rule that
stops requiring the declaration and a harness that stops providing `unreachable` or `wrongCredential`. A
platform name outside the folder that declares it still fails in `check:agnostic` (in the app, in a
connector that does not declare it, in the engine, in another connector), and declaring one platform
does not free the others; a package that is not a connector cannot declare. The derived
`transpilePackages` list is identical to the previous one (nine packages).

**Noted, not changed** (for the team and task 21):

- **`deploy/server/Dockerfile` does not copy the `package.json` of any connector or of `query` before
  `pnpm install --frozen-lockfile`.** The install passes, but that layer leaves the connectors' own
  dependencies uninstalled (`pg`, the warehouse client): checked by simulating the layer. This predates
  this PR and building the image was not tried. If it is fixed by copying each package by hand, adding a
  connector would touch the `Dockerfile`, a fourth file the creation test would not see: a fix that does
  not list connectors is preferable. Otherwise criterion 1 would end up further away.
- **The agnosticism rule now trusts what each connector declares** (`mixto.platforms`). Narrower than
  before for the warehouse, but a new connector can declare any platform on the list without any central
  file changing; whoever reviews its `package.json` sees it. A name that is not on the platform list is
  accepted without warning.
- **`~/.mixto/ci-local.sh` already runs `pnpm conformance:connectors`** if the tree includes it: what is
  said above ("the script is outside the repo and was not edited") is out of date.
- `next.config.ts` reads the app's `package.json` from `process.cwd()`: it works because the app is
  built with `pnpm --filter @mixto/web build` (that is how the `Dockerfile` does it).
- F1's criterion 1 is still met for creating and half met for installing; now installation is measured
  (three files), not just stated. Closing it depends on the team (above, "Proposals").

## Change of task 26 (ADR 0066, 2026-11-20)

Of the gaps in "Gaps in the contract", the second round closed 1 to 6 and number 12, which the review
added (the local source). Still open are 7 (`fetch` does not separate `resolve` from `connect`, and
`estimate` does not return the statement type) and 8 (`introspect` with no way to ask for a part). The
guide was brought up to date, and the recipe for turning the template into `sql`, which had been
measured by hand, is now a test (`verificacion/conversion-a-sql.test.ts`: 22 pass and 4 are skipped).
The template accepts a local driver. Details in [ADR
0066](0066-second-round-of-the-connector-contract.md).
