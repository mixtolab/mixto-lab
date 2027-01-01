# Sensitive routes

A PR that touches one of these paths does not enter main without its own review
(the internal record), whatever the level of its issue says. These are the pieces
the plan calls critical: contracts, permissions, secrets, SQL written by the user and data
output.

Touching a sensitive path changes **when it is reviewed**, not who builds it. Who builds it is decided
by the level of the task in the plan (the internal record, "How it is built").

## How to look

It is run when each PR arrives, before the local check:

```sh
git fetch -q origin
git diff --name-status origin/main...origin/<BRANCH> \
  | grep -v -E '^A[[:space:]].*(\.test\.tsx?$|/testing/)' \
  | cut -f2- \
  | grep -E -f docs/templates/sensitive-routes.txt
```

If any line comes out, the PR goes through its own review. An **added** test does not count: a
new test about a sensitive piece does not change it. A **changed or deleted** test does count,
because it may be a check that was loosened.

## The list

| What it protects                             | Paths                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The connector contract and its suite         | `packages/connectors/src/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Permissions and data access                  | `packages/core/src/permissions*`, `packages/core/src/data-access*`, `packages/core/src/agent-output*`, `packages/core/src/data-model*`                                                                                                                                                                                                                                                                                                                                                                                              |
| Secrets                                      | `packages/core/src/secrets*`, `packages/platform/src/secrets/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Saved documents and their version            | `packages/core/src/documents*`, `packages/core/schemas/`, `packages/core/factory-themes/`                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| The page and widget contracts                | `packages/core/src/page-document*`, `packages/core/src/widget-option-patterns*` and `packages/widgets/src/`: they decide which page is valid, which pattern an option may declare and how a widget is declared and registered                                                                                                                                                                                                                                                                                                       |
| The agents' tool contract                    | `packages/tools/src/`: it decides what an agent can ask for, with which permissions it runs and what it receives (ADR 0258)                                                                                                                                                                                                                                                                                                                                                                                                         |
| The door for external agents                 | `apps/web/src/server/agent-door/`, `apps/web/src/server/agent-tools/` and `apps/web/src/app/api/mcp/`: who gets in through the door, with which limits and which tools are offered (ADR 0262)                                                                                                                                                                                                                                                                                                                                       |
| SQL written by the user                      | `packages/query/src/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Each connector's adapters                    | `packages/connector-*/src/`: they run the SQL on the source, keep credentials and open connections                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| What connectors share                        | `packages/source-kit/src/`: connectors load it just like their src/, and it reads a credential's key                                                                                                                                                                                                                                                                                                                                                                                                                                |
| The warehouse with an isolated role          | `packages/platform/src/materialization/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Migrations and their lock                    | `packages/db/src/migrate*`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| The engine and data output in the app        | `apps/web/src/server/query-run*.ts`, `apps/web/src/server/data-access.ts`, `apps/web/src/server/access.ts`, `apps/web/src/server/agent-data.ts`                                                                                                                                                                                                                                                                                                                                                                                     |
| Session, members and guards of the app       | `apps/web/src/server/auth/`, `apps/web/src/server/members.ts`, `apps/web/src/server/invitations.ts`, `apps/web/src/server/request-guard.ts`, `apps/web/src/server/sign-in-settings.ts`, `apps/web/src/proxy.ts`                                                                                                                                                                                                                                                                                                                     |
| Secrets and network of connections           | `apps/web/src/server/connections.ts`, `apps/web/src/server/secrets.ts`, `apps/web/src/server/connection-vault.ts`, `apps/web/src/server/connector-network.ts`                                                                                                                                                                                                                                                                                                                                                                       |
| Which connectors the app and its image carry | `.pnpmfile.cjs`, `scripts/connectors-installed.cjs`, `scripts/generate-connectors.mjs`, `scripts/image-*.mjs`                                                                                                                                                                                                                                                                                                                                                                                                                       |
| The test gate and what holds it up           | `scripts/compuerta/`, `scripts/compuerta.test.mjs`, `scripts/compuerta-*.test.mjs`, `.github/workflows/`, `biome.json`, `turbo.json`, every `*/*/playwright.config.*`, `packages/db/src/test-gate*`, `packages/platform/src/testing/`, `packages/connectors/src/testing/services*` (ADR 0119) and `deploy/direct-call*`, which decides whether each check runs. Each `*/*/vitest.config.ts` is **not** here: the gate looks at it on its own (changing anything beyond the table of connection reservations asks for a declaration) |
| How the app resolves its imports             | `apps/web/tsconfig.json`, `tsconfig.base.json`, `apps/web/next.config.ts`: an alias there can load a connector's code from outside its src/                                                                                                                                                                                                                                                                                                                                                                                         |
| The engine, the cache and the queue          | `apps/web/src/server/query-*.ts`, `apps/web/src/server/cache-*.ts` and `apps/web/src/server/prewarm*.ts`; `packages/platform/src/result-cache/` and `packages/platform/src/cache/` (the team, 24-Nov-2026). The saved datasets: `apps/web/src/server/saved-*.ts` (proposal, ADR 0269), and those that read from others: `apps/web/src/server/dataset-chain*.ts` and `apps/web/src/server/chain-view*.ts` (proposal, ADR 0275)                                                                                                       |
| Publishing pages and the shape engine        | `apps/web/src/server/pages*.ts`, `apps/web/src/server/page-references*.ts`, `apps/web/src/server/page-shape-check*.ts`, `apps/web/src/server/page-viewer*.ts`, `apps/web/src/server/page-data*.ts`, `apps/web/src/server/shape-*.ts` and `apps/web/src/app/api/w/[slug]/pages/`: they decide which page is saved and published, what whoever opens it sees, and where the shape engine runs                                                                                                                                         |
| Saved data models                            | `apps/web/src/server/data-model*.ts`, `apps/web/src/server/model-query*.ts`, `apps/web/src/server/page-models*.ts` and `apps/web/src/app/api/w/[slug]/models/`: they decide who publishes a model, who opens tables without restriction, who marks a measure as verified and who asks it (ADR 0239 and 0246)                                                                                                                                                                                                                        |
| Images from another origin                   | `apps/web/src/server/image-fetch*.ts`, `apps/web/src/server/page-images*.ts`, `scripts/test-widgets-in-build.mjs`, `apps/web/e2e/origen-de-imagenes.ts` and `apps/web/e2e/serve.ts`: the door that brings images through the app without reaching its own network, the test network that does reach this machine, where it is loaded and the review that leaves it out of a build (ADR 0212)                                                                                                                                        |

The list the command uses is in [sensitive-routes.txt](sensitive-routes.txt), one expression per
line. The two are changed together.

What the list leaves out on purpose: the app's API routes (`apps/web/src/app/api/`) and the
services of `apps/web/src/server/` that are not in the table (datasets, files, catalog,
workspaces, cache settings, query jobs and others). Each one calls `can()` or checks the
access to the connection, and one that forgets is a skipped permission; but almost every task touches one,
and putting them here would leave all of them with a review of their own. The list keeps the pieces that decide
permissions and access to the data (`access.ts`, `data-access.ts`, the engine), not each service that
calls them. The rest is looked at by the boundary review, which is charged with checking that each
new or changed route and service asks for its permission.

Codex proposed on 19-Nov-2026 adding `datasets.ts` and `files.ts`. It was dismissed for this: the
two call `can()` just like eight other services, and adding only those two would leave the criterion
half applied.

## When it changes

- When a phase adds a piece of that kind (for example, the credits ledger of F7 or the
  links of F6b), its first task adds the path here.
- If a boundary review finds a serious finding in a path that was not there, that path
  enters the list.
- Whoever adds a sensitive path adds its sample file to `scripts/sensitive-routes.test.mjs`,
  in the table row it belongs to. The test goes red if a table row has no samples, if
  a sample no longer exists or is not flagged, and if a line of `sensitive-routes.txt` is not
  needed by any sample: because none has it, or because another expression already flags the same. It also
  goes red if a path written between backticks in the "Paths" column has no sample in its row,
  even if it already has an expression (for example, as another alternative inside a parenthesis), and if a
  file of the repo that path names is not flagged. That is why that column puts only paths between
  backticks, and each one complete from the root: `folder/` is everything below and `*` is
  any piece of a name. A path the row names in order to leave it out (like
  `*/*/vitest.config.ts`) goes in `NAMED_OUTSIDE`: the test requires the row to keep naming it and
  none of its files to be flagged. What it does not see is a path written without backticks.

On 26-Nov-2026 the row "The page and widget contracts" came in, for minor M2 of boundary
F2-1: another change changed `page-document.ts` and the command did not flag it. `packages/widgets/src/`
comes in whole, `testing/` too: `grep -E` has no way of excluding a folder from an expression without
writing an unreadable one. And it is not needed: the command already discards what is added under `/testing/`, and a
file changed or deleted there (for example, a frozen copy of a schema) may be a
check that was loosened. The two `core` expressions have no ending, like the `documents` one, so
that a change only to the contract's test (`page-document.test.ts`) also flags.

The same day the test of the list came in, `scripts/sensitive-routes.test.mjs` (ADR 0167). It runs
the "How to look" command as written above, and two expressions came out that changed
nothing: the one for `scripts/compuerta.test.mjs`, which `^scripts/compuerta` already flags, and the one for
`packages/connectors/src/testing/services`, which `^packages/connectors/src/` already flags. They were removed.
The two paths are still in the table and flagged, and their sample goes red if the expression that covers them
is narrowed.

On 27-Nov-2026 the row "Publishing pages and the shape engine" came in, for minor K14 of the
review (serious another change): the PR changed the check on publishing, the four page routes and
the shape engine's thread pool, and the command flagged nothing. The briefs already treated those
paths as sensitive; the list did not. `page-viewer.ts` comes in because it decides what whoever opens a
published page sees. The page's data path (`page-data.ts`, task 8) came in the same day, when task 8 reached main:
it decides with which permissions the data of each widget of an open page is read.

On 24-Nov-2026 the row "The engine, the cache and the queue" came in, by decision of the team: every fix
that touches the engine, the cache or the queue gets its own review, even if it touches no other path of the list.
The two serious ones of boundary F1-3 came out of fixes like that which went in without it: another change (the cache) and another change (the history). With the new row, the command flags both: another change
with 4 files, and another change with 3 (it already touched `query-run-cache.ts`, from the previous list, and went in without
its own review: a mistake in handing them out). It flags neither the front page nor another change nor another change. The
row also covers the changed tests of those files, which may be a loosened
check.

On 21-Nov-2026 the row "Which connectors the app and its image carry" came in, by the rule above: the
review of boundary F1-2 found a serious one in `scripts/image-affected.mjs`, and a
way of getting code into the app from outside `packages/connector-*/src/`. Those files
decide which connector code the app carries and when the image is tested.

On 27-Dec-2026 `deploy/direct-call.mjs` joined the gate's row (review): the checks ask it
whether they were called, so a change that makes it answer that they were not
leaves them all green without reviewing anything.

## How it was tested

On 19-Nov-2026, against already merged PRs and against the open issues:

- It flags the N4 tasks of F1 that were looked at: 1, 3, 9 and 16.
- It flags two PRs whose issue was not N4 and touched a critical piece: another change (task 19, N2, touched the
  engine) and another change (N2 fix, touched the warehouse).
- It flags another change (task 20), which created the connector template: it is the adapter each
  new connector copies, and Codex found there an unvalidated option.
- It lets through another change (editor tabs on phones) and another change (shortcuts of the datasets
  walk).
- It flags the files the open N4 issues name: another change (the connector's `session.ts`) and another change
  (`migrate.ts`).

The adapters came in complete the same day, because of a Codex finding in another change: the list
only had the Postgres connector's session, and the BigQuery one, its credentials or those of a
new connector went through without a review of their own.

On 21-Nov-2026 the row "What connectors share" came in, with the review of task 23 of
F1 (ADR 0095): `packages/source-kit` was born so that no connector depends on another, and its code
runs inside connectors, with their credentials.
