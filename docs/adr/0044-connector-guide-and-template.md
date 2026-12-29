# 0044. Guide and template for writing a connector

Date: 2026-11-19. Status: built and reviewed (see "Changes from the review"). Task 20 of F1. What is marked as a proposal was not asked for.

What was asked: a "how to write a connector" guide and a template to start from. It is finished
when someone who did not write the contract creates a new connector that passes the suite without touching the
core. F1's criterion is stricter: adding a connector does not modify any file outside
its folder (ADR 0036 and 0035 said it was not met). The task closes that distance as much
as possible **without changing the connector contract** (ADR 0022), and leaves written what it does not.

## Decision

**The guide** is in [`docs/connectors/guide.md`](../connectors/guide.md), in plain Spanish and written
for someone who does not know the contract: the step-by-step recipe, what changes in each family, what the
suite does not check and "what the contract does not say yet". It is linked from the `README.md`.

**The template** is a real package of the workspace, `packages/connector-plantilla`, of the
`tabular` family. It passes the suite alone (16 checks pass, 6 are skipped with their reason) against a made-up
source of its own. It separates the contract from the source with a seam of two interfaces
(`SourceDriver` and `SourceLink`, in `source.ts`): `connector.ts` meets the contract and hardly
changes; whoever writes a connector replaces `driver.ts` (today a `TODO`) and the harness's
made-up source. Its being a real package, and not loose files, is what keeps it from rotting: types, lint and
the suite always run it.

**`pnpm connector:new <id>`** (`scripts/new-connector.mjs`) copies the template to
`packages/connector-<id>` changing the names. It only uses `node:fs`, and is tested with
`node --test` (`scripts/new-connector.test.mjs`). It does not copy `verificacion/`, which is the template's
creation test.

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

- `pnpm-lock.yaml` changes when creating the connector: `pnpm install` writes an importer for each
  package of the workspace. It is a generated file nobody edits, and there is no way to avoid it with
  pnpm. It is the only change outside the folder on **creating** the connector and passing the suite.
- `apps/web/package.json` and `apps/web/src/server/connectors.ts` change on **installing** the
  connector in the app. The app declares which packages it carries (rule 3 of `check-deps` requires it: a
  package only imports the ones it declares) and which connectors it registers. Each installation could carry
  its own, so writing it is a decision, not a consequence. Avoiding it requires generating
  code on building or a registry by discovery, and that changes the way the app notes
  connectors (ADR 0027). **It was not done**; it remains as a proposal for the team (below).

F1's criterion is then met for creating a connector and half met for installing it:
two files by hand, named, measured and explained in the guide.

## How it is checked

`packages/connector-plantilla/verificacion/crear-conector.test.ts`, which runs in `pnpm test`
(`turbo run test`, not the previous `node --test`, because it needs `tsx` and the workspace's links).
It makes a disposable copy of the repo (the files git knows, without `node_modules`), there runs
`pnpm connector:new hojas-inventadas` and `pnpm install --offline`, and then the new package's
types, its tests, the conformance suite by command and by CI's discovery, `biome`,
`check-deps` and `check-agnostic`. It compares the hash of each file before and after and requires:

1. The suite passes with 0 failures, by command and discovered as CI discovers it.
2. Outside the connector's folder only `pnpm-lock.yaml` changed. If another file changes, the test
   fails naming it.
3. The app files that name the reference connectors are exactly
   `apps/web/package.json` and `apps/web/src/server/connectors.ts` (they are searched for in the repo; it is not a
   hand-written list of what changed). If a third one appears, the test fails.
4. The guide names each of those files and the lockfile, and explains the recipe's commands.

The live tree and its lockfile are not touched: everything happens in the copy. It takes some 15 seconds.

**Installing, measured apart.** The second measure (two app files) does not come out of the automatic
test, which searches for files that name the connectors and excludes the tests. It was checked
once by hand: a made-up connector was created, its dependency added to `apps/web/package.json` and its
line to `INSTALLED`, and with that `pnpm lint`, `pnpm typecheck`, the app's 925 tests,
`pnpm build`, `pnpm check:agnostic` and the 41 walks passed. Then it was reverted. No third file
had to change.

## Proposals (they were not asked for)

They are marked as proposals because the plan asked for none.

- **`pnpm conformance:connectors` and `mixto.conformance`** (`scripts/conformance-connectors.mjs`):
  each connector says its harness in its `package.json` and CI runs a single one. A connector without that line
  makes the command fail, it is not skipped. **Effect on the local check:** `~/.mixto/ci-local.sh` takes
  the conformance runs with a `grep` of `pnpm conformance packages/...#Nombre` in `ci.yml`.
  With this change the `grep` finds nothing and those four runs stop being done in the local
  check until the script runs `pnpm conformance:connectors`. The four suites remain covered
  by each package's `conformance.test.ts` inside `pnpm test` (Postgres's needs
  `TEST_DATABASE_URL`, like the rest of the tests with a database), but the run by command, which is
  the one CI runs, will not be done in the local check of **this same PR**: the orchestrator must
  run `pnpm conformance:connectors` by hand. **The script is outside the repo and was not edited.**
- **Platforms declared by the connector** (`mixto.platforms` in its `package.json`), instead of
  `platformAllowedDirs`. It is narrower than before: ADR 0035 freed **all** the platforms
  of the list inside the connector's whole folder; now only those it declares. It removes
  `packages/connector-bigquery` from the list. A badly written declaration fails in the rule.
- **`transpilePackages` derived** from the app's `@mixto/*` dependencies.
- **The template is `tabular`**, and the guide leads by the hand to `sql` and `api`. The most common family
  of a new connector is `sql`, and a second template may be worthwhile; it was not done because each
  one weighs some 500 lines and both would have to be kept up to date.
- **Automatic registration in the app** (what would close F1's criterion to the letter). Two
  ways, for the team: (a) a module generated on building from the app's `@mixto/connector-*`
  dependencies, without committing it to the repo; the dependency stays in `apps/web/package.json`, so the change
  outside the folder is reduced to that file and the lockfile; (b) a `pnpm` hook (`.pnpmfile.cjs`)
  that adds those dependencies by itself, so `package.json` does not change, but rule 3 of
  `check-deps` and whoever reads the `package.json` no longer see what the app uses. Recommendation: (a).

## Gaps in the contract (proposals for the team, without changing the contract)

They are described, with what whoever writes a connector does meanwhile, in the guide's section "What the
contract does not say yet". Summary, with the proposal of each:

1. **A resource that does not exist, without catalog** (ADR 0036): the suite cannot provoke it, and
   `error_classes` and `error_messages` are skipped. Proposal: that the harness can deliver a
   read that must fail.
2. **`checkConnector` does not validate `read`'s options** (ADR 0036): the session receives them without
   checking even though the type says otherwise. Proposal: that it validate the options as it already validates the
   connection's data.
3. **The dialect does not declare text escaping** (ADR 0030): the analyzer deduces it from
   `identifierEscape`. Proposal: that the dialect declare it.
4. **The dialect does not declare how to mark a parameter with its type** (ADR 0031). Proposal: that it
   declare it and the engine always use it.
5. **Statements without semicolon** (ADR 0031). Proposal: that the dialect declare it and the filter
   add the commands that open a statement.
6. **What `read_only_session` promises** (ADR 0035): that the source opens the session read-only, or
   that a barrier of its own is enough. Proposal: the one ADR 0035 already made (say "it executes nothing that is
   not a read", with the two forms, or a separate capability).
7. **`fetch` does not separate `resolve` from `connect`** and **`estimate` does not return the statement type**
   (ADR 0035).
8. **`introspect` without a way to ask for a part** (ADR 0022, 0037).

None was changed. To meet the task's condition there was no need to change the contract.

## What it costs

- The creation test depends on `pnpm install --offline` with the store full: on a machine
  without it, it fails with a message that says so. In CI and in the local check the store is already there.
- `git` has to be available (the test copies the files git knows).
- Each connector still needs two files by hand to be installed in the app.
- The template is of one family; whoever writes a `sql` one starts from it and from `memory-sql-connector`.
- The suite skips 6 checks in the template (the query ones). The path to `sql` was tested
  by converting a copy of the template with five changes (19 pass, 3 are skipped, section 5 of the
  guide); it was not tested with `estimate`, `async_jobs` or `read_only_session`, or with an `inline` dialect.

## For the tasks that follow

- **The review** must create a connector following only the guide, in a session that does not know it, and
  note where it got stuck. What gets stuck is fixed in the guide, not in this ADR.
- **21 (measurement and close):** F1's criterion 1 is met for creating and half met for
  installing; the team's decision on automatic registration defines whether it closes fully.
- **`~/.mixto/ci-local.sh`:** it must run `pnpm conformance:connectors` instead of the `grep`.

## Changes from the review

Cold review (2026-11-19, another session, without having written the guide). **Nothing serious**: the finishing
condition is met, the connector contract was not touched (`packages/connectors` and ADR 0022
stay identical), no check was loosened and what the PR says it ran, ran. What is
marked as a proposal was not asked for.

**The acid test.** A session that only read the guide created, in a separate copy, `libreta-local`:
a made-up connector of the `sql` family over a local SQLite file, without credential or network
(it is a source of another shape than the template, which is `tabular` with credential and network).

- The suite passes 16 checks and skips 6, each with its reason: by `pnpm conformance`, by
  `pnpm conformance:connectors libreta-local` and by the package's `pnpm test` (this one, after
  editing `conformance.test.ts`: see the first gap below).
- Installed as step 8 of the guide says, outside its folder only
  `apps/web/package.json`, `apps/web/src/server/connectors.ts` and `pnpm-lock.yaml` changed. Neither
  `next.config.ts`, nor CI, nor the agnosticism rule. With that, `pnpm build` passes, the connector
  appears in the gallery, its form comes out of the manifest, the connection test goes by steps,
  the catalog explores it and a published dataset with a query of it returns the rows. The
  app's walks all pass with that fifth connector installed (none assumes a number of
  connectors).
- The guide's conversion to `sql`, repeated to the letter on the template, passes 19 and
  skips 3, as it says; but they are six changes and not five (see below).

**What the guide did not say or said wrong** (all fixed in the guide):

1. `conformance.test.ts` carried a minimum of checks written for a `tabular` source with
   credential and network, and the guide said "don't change it". For any other source, `pnpm test`
   failed until it was edited (here, removing four and adding six). Now the minimum comes from the manifest
   and is not touched (proposal, below).
2. The `sql` recipe did not mention the dialect's name (`dialect.name`, mandatory and with a
   pattern; the error came out on running the suite) or that `parameters` is an object with `prefix` for
   `numbered` and `named`; they are six changes, not five (`index.ts` exported the resource's fields);
   and the made-up source had to know that comparing with a null parameter returns no rows.
3. It did not say what to do without network or credential: the `resolve` step asks for a network destination, the three
   requirements were not written (only `outbound_network` is checked by the suite) and `local_disk`
   means "disk for temporary files", not "reading a file from the server". There is a new
   section and a new gap of the contract (12).
4. It did not say what each common type accepts (`boolean` only `true` or `false`, `date` only text), that
   `description` is optional in the manifest, or that changing the template's fields does not require
   raising `settingsVersion`; and it let through the `TODO`s the generator writes in the description.
5. It said the three install changes "are measured by the verification test". They were not:
   the test only searched which files name the connectors, and the ADR admitted that the
   installation had been measured by hand (see change 3, below).

**Changes to the code** (proposals, each with its test, which fails without it):

1. **The minimum of `conformance.test.ts` comes from the manifest** (`src/testing/required-checks.ts`):
   secrets ask for `wrong_credential` and `secrets`; `outbound_network`, `unreachable`; `sql`, the query
   ones; `cancel`, `abort`; and so on for each capability. It asks for more than before (16 of 22 in the
   template, against 13). It only accepts that `no_read_permission` and `identifier_names` be skipped, and
   only with the reason the suite writes (the source without permissions; the one that does not admit names with
   quotes and declares it with `hostileNamesUnsupported`): without that second exception, a `sql`
   source that the guide allows to skip it would have failed the test, the same defect as before with another
   check. The same test, without changes, passes on the acid test's `sql` connector,
   with and without `hostileNamesUnsupported`. `verificacion/minimo-de-comprobaciones.test.ts` tests that
   the minimum bites: a required check that is skipped with another reason appears as missing, and
   it fails if the minimum stops requiring or if the excuse accepts any reason. (A harness that stops
   giving `unreachable` or `wrongCredential` makes the suite itself fail, not this minimum.)
2. **`detectWrite` can no longer make `test` throw.** The contract says that a problem of the
   source goes in the step that failed; the template caught `authenticate` and `read`, but an error of
   the source in `detectWrite` came out of `test`. Now it remains as step `write_check` omitted and access
   "unknown", the same as the Postgres connector; a failure of the connector or a canceled test
   are thrown. The suite does not see it (it does not provoke that error):
   `verificacion/prueba-de-conexion.test.ts` tests it.
3. **The creation test installs for real.** After creating and testing the connector, it does in the
   copy what step 8 does (the dependency in `apps/web/package.json`, the `import` and the line of
   `INSTALLED`), checks that without the dependency `check-deps` fails ("imports ... without declaring it")
   and with it passes, updates the lockfile and requires that outside the folder exactly those
   two files and the lockfile have changed. It also requires that at least 15 checks pass
   (before the text "0 failed" was enough, which a report that passed nothing also meets). It still
   does not measure the `build` or the walks with the connector installed; the guide says so.
4. **The template's types check `verificacion/`**, which `tsc` did not look at (`pnpm typecheck` did not
   cover the finishing test). A new connector does not copy it, nor its entry in
   `tsconfig.json`.

**Checked by breaking on purpose** (without leaving anything in the repo): a failing harness makes
`pnpm conformance:connectors` fail (and a connector without `mixto.conformance`, too); a generator that
touches `next.config.ts`, `README.md` or `config.ts` makes the creation test fail and names the
file; a third file that names a connector, a guide that does not name the registry, a dependency
rule that stops requiring the declaration and a harness that stops giving `unreachable` or
`wrongCredential`, too. A platform name outside the folder that declares it still
fails in `check:agnostic` (in the app, in a connector that does not declare it, in the engine, in another
connector), and declaring one platform does not free the others; a package that is not a connector cannot
declare. The derived `transpilePackages` list is identical to the previous one (nine packages).

**Noted, without change** (for the team and task 21):

- **`deploy/server/Dockerfile` copies the `package.json` of no connector or of `query`
  before `pnpm install --frozen-lockfile`.** The installation passes, but that layer leaves uninstalled
  the connectors' own dependencies (`pg`, the warehouse client): checked by simulating
  the layer. It predates this PR and building the image was not tried. If it is fixed by copying each
  package by hand, adding a connector would touch the `Dockerfile`, a fourth file the creation
  test would not see: a fix that does not list connectors is preferable. It would leave criterion 1 further away.
- **The agnosticism rule now trusts what each connector declares** (`mixto.platforms`). Narrower
  than before for the warehouse, but a new connector can declare any platform
  of the list without any central file changing; whoever reviews its `package.json` sees it. A name
  that is not in the list of platforms is accepted without warning.
- **`~/.mixto/ci-local.sh` already runs `pnpm conformance:connectors`** if the tree brings it: what is
  above ("the script is outside the repo and was not edited") became outdated.
- `next.config.ts` reads the app's `package.json` from `process.cwd()`: it works because the app is
  built with `pnpm --filter @mixto/web build` (that is how the `Dockerfile` does it).
- F1's criterion 1 is still met for creating and half met for installing; now the installation is
  measured (three files), not only stated. Closing it depends on the team (above, "Proposals").

## Change of task 26 (ADR 0066, 2026-11-20)

Of the gaps of "Gaps in the contract", the second round closed 1 to 6 and the 12 that the
review added (the local source). Still open are 7 (`fetch` does not separate `resolve` from `connect`, and
`estimate` does not return the statement type) and 8 (`introspect` without a way to ask for a part).
The guide was brought up to date, and the recipe to turn the template into `sql`, which had been measured by hand, is
now a test (`verificacion/conversion-a-sql.test.ts`: 22 pass and 4 are skipped). The template
admits a local driver. The detail, in
[ADR 0066](0066-second-round-of-the-connector-contract.md).
