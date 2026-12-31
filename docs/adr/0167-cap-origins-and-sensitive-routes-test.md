# 0167. The origins of a cap are a closed table, and the list of sensitive paths has a test

Phase and task: Fix

Date: 2026-11-26. Status: accepted, reviewed. Fix: minor items M1 and M2 of the review of boundary F2-1.
M3 was already solved by ADR 0081. What is marked as a proposal was not asked for by the issue.

## Context

**M1.** `problemsFromZod` (ADR 0151) checked whether a cap's origin was `string`, `number` or `bigint`,
and everything else counted as "list". Zod 4.6.7 reports `int` when an integer exceeds the safe range,
giving `too_many`. A field with its own cap got two problems on one path.

**M2.** `sensitive-routes.txt` was edited by hand, unchecked.

## What was decided

**A closed table by origin (`SIZE_ORIGINS`).** `string` is text; `number`, `int` and `bigint` number;
`array`, `set` and `map` list. `date` and `file` are listed without reason: no reason exists for them,
and saved JSON documents do not carry them. Those two, origins not in the table and issues without
origin give `invalid`, with Zod's code in `params.detail`. Previously unknowns were reported as list;
now no guessing.

The table is typed against Zod's type (`$ZodIssueTooBig["origin"]`, minus the open `string & {}`). A new
origin in a new version turns `pnpm typecheck` red. `map` is added by hand: Zod emits but does not
declare it.

**One field, one problem per cap reason.** `z.int().min(1).max(100)` with an integer outside the safe
range gives two Zod issues. One is reported, the tightest: lower maximum, higher minimum and, on ties,
the exclusive one. Reporting the safe-range one would invite a number the field rejects too. Merging is
in `problemsFromZod`, not `finishProblems`, since widget type definition checking
(`packages/widgets/src/manifest.ts`) uses the former without the latter. Problem shape and reason list
are unchanged.

**The list test runs the document's command** (`scripts/sensitive-routes.test.mjs`). It takes the filter
from the "How to look" block and runs it with `sh`, not to write the rule twice. It checks each table
row has samples, each sample exists and is flagged, excluded ones are not, and an added test does not
count.

**Each line of the list is necessary** (proposal). The test removes lines one by one and requires some
sample to stop being flagged, so "removing a row goes red" holds for all. ("A new path without a sample
also goes red" did not: see "Changes from the review".) Under that rule two expressions were redundant,
changing nothing: `^scripts/compuerta\.test\.mjs$` and `^packages/connectors/src/testing/services`. Both
removed. With and without them, `git ls-files | grep -E -f docs/templates/sensitive-routes.txt` flagged
the same 485 files on `bd597ccd` (append `| wc -l` to count).

## What is assumed, and what happens if it fails

- **Zod 4.6.7 was tested.** Each test origin comes from a real schema, and the test checks what the
  library sets. A new version changing it goes red. A new undeclared origin gives `invalid`: less
  precise, nothing false. The document is rejected either way.
- **The list test uses the system's `sh` and `grep -E`.** If missing or the command fails, it goes red.

## For the tasks that follow

- Whoever adds a sensitive path adds its sample (`sensitive-routes.md`, "When it changes"). An
  expression already covered by another stays out: its path goes in only as a sample.
- If a sample file moves or is deleted, the test goes red and the sample is updated.
- The test runs the filter, not the `git diff` feeding it. Today that `git diff` misses a file moved
  into a sensitive path: git reports one line (`R100`, old, new), and each `^`-anchored expression sees
  only the old. Not changed here, since it alters how the orchestrator checks each PR.
- The test reads code-quoted paths in each table cell: each has a sample in its row, and every file it
  names is flagged (review change, below). Unquoted paths are not seen.
- `scripts/sensitive-routes.test.mjs` and `sensitive-routes.txt` are not listed. Listing them would give
  list changes their own review: a decision about review scope, not taken here.
- `too_many_problems` for the widget options cap (`packages/widgets/src/page.ts`) truncates Zod issues
  before translating. If the cut falls between a field's two issues, the safe-range one comes out, which
  is true, with the notice that there are more.

## Changes from the review

Review (Opus 5.5, 26-Nov-2026).

- **Everything the table names is flagged, and each path has a sample.** The test tied table rows to
  list lines, but not the paths within cells. `packages/core/src/roles*` added to the permissions row,
  without expression or sample, left all 22 tests green. Same failure as M2: the table says sensitive,
  the command does not flag it. Nor was "a new path without a sample also goes red" true: added as an
  alternative in an existing expression (`(permissions|data-access|roles)`), the line stays necessary
  and nothing goes red. Now the test takes each code-quoted path from the "Rutas" column, requiring some
  row sample to match and every `git ls-files` file it names to be flagged. The latter catches a path
  wider than its expression: with `packages/core/src/data*` the `data-access.ts` sample matches but
  `datasets.ts` is not flagged. Paths named to be excluded (`*/*/vitest.config.ts`) go in
  `NAMED_OUTSIDE`: the row must keep naming them, and none may be flagged. Fixed cases go red on each
  of:
  - a new row path, with and without its list alternative;
  - a new row, and a row without paths;
  - a path wider than its expression;
  - a bare name matching only in another folder;
  - an excluded path that leaves the table or becomes flagged.
- **The table code-quotes only full root paths.** Bare names (`members.ts`, `secrets.ts`, `cache-*.ts`
  and others) now include their folder. Two `src/` mentions in prose lost their quotes.
  `playwright.config` and `vitest.config.ts` became `*/*/playwright.config.*` and
  `*/*/vitest.config.ts`. Biome realigned the table.
- **What it misses:** a table path without code quotes.
- **Measured and confirmed:** the two removed expressions had no effect; each matches only paths another
  (its prefix) already flags. Over all branch and main files (485 flagged), main's and the branch's
  lists give identical output (`cmp`). For M1, tested against Zod 4.6.7: `superRefine` with own origin
  and with `number`, `custom`, discriminated union, plain union, `pipe`, intersection, `int32`,
  `uint32`, `int64`, `z.coerce.date()`, an `lte` on an object and a size cap on something lacking `Set`
  or `Map`. Each gave its origin's reason or `invalid`, and same-side caps one problem, the tightest.
  Without the `file` row, `pnpm --filter @mixto/core typecheck` fails (TS2741).
- **The truncation in `packages/widgets/src/page.ts` named above remains.** Provoked with 51
  `z.int().max(100)` fields at 2^53 in widget options: the first 50 say `maximum: 100`, the 51st
  `maximum: 9007199254740991`, then `too_many_problems`. Left as a minor finding.
