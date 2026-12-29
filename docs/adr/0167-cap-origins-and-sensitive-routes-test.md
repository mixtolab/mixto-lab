# 0167. The origins of a cap are a closed table, and the list of sensitive paths has a test

Date: 2026-11-26. Status: accepted, reviewed. Fix: minor items M1 and M2 of the review of boundary F2-1.
M3 was already solved by ADR 0081. What is marked as a proposal was not asked for by the issue.

## Context

**M1.** `problemsFromZod` (ADR 0151) asked whether the origin of a cap was `string`, `number` or
`bigint`, and everything else fell into "list". Zod 4.6.7 says `int` when an integer goes past the safe
range, so `too_many` came out. If the field also had its own cap, two problems came out on the same
path.

**M2.** `sensitive-routes.txt` was changed by hand and nothing checked it.

## What was decided

**A closed table by origin (`SIZE_ORIGINS`).** `string` is text; `number`, `int` and `bigint` are number;
`array`, `set` and `map` are list. `date` and `file` are in the table without a reason: the list of
reasons has none for a date or a file, and a saved document, which is JSON, does not bring them. Those
two, an origin that is not in the table and a notice without an origin come out as `invalid`, with Zod's
code in `params.detail`. Before, the unknown was reported as a list; now there is no guessing.

The table is typed against Zod's type (`$ZodIssueTooBig["origin"]`, without the `string & {}` with which
it leaves it open). If a new version adds an origin to that type, `pnpm typecheck` goes red. `map` is
added by hand: Zod says it and does not declare it.

**One field, one problem per cap reason.** `z.int().min(1).max(100)` with an integer outside the safe
range gives two Zod notices. One comes out, with the tightest limit: the lower maximum, the higher
minimum and, at an equal number, the exclusive one. Saying that of the safe range would send one to try a
number the field does not accept either. The merge is in `problemsFromZod` and not in `finishProblems`,
because the check of the definition of a widget type (`packages/widgets/src/manifest.ts`) uses the first
without going through the second. Neither the shape of the problem nor the list of reasons changes.

**The test of the list runs the document's command** (`scripts/sensitive-routes.test.mjs`). It takes the
filter from the block in "How to look" and runs it with `sh`, so as not to write the rule twice. It
checks that each row of the table has samples, that each sample exists in the repo and is flagged, that
what is left outside is not flagged, and that an added test does not count.

**Each line of the list is necessary** (proposal). The test removes the lines one at a time and requires
some sample to stop being flagged. That way "removing a row gives red" holds for all of them. (That "a new
path without a sample also gives red" did not hold: see "Changes from the review".) With that rule two
expressions were redundant, as they did not change the result: `^scripts/compuerta\.test\.mjs$` and
`^packages/connectors/src/testing/services`. They were removed. With and without them,
`git ls-files | grep -E -f docs/templates/sensitive-routes.txt` flagged, on `bd597ccd`, the same 485 files
(`| wc -l` is added to count them).

## What is assumed, and what happens if it fails

- **Zod 4.6.7 is the version that was tested.** Each origin in the test comes out of a real schema, and
  the test checks the origin the library sets. If a new version changes it, it goes red. If it says a new
  one without declaring it in its type, `invalid` comes out: precision is lost, nothing false is said.
  The document is rejected all the same in all cases.
- **The test of the list runs with the system's `sh` and `grep -E`.** If they are missing or the command
  fails, the test goes red.

## For the tasks that follow

- Whoever adds a sensitive path adds its sample (`sensitive-routes.md`, "When it changes"). An
  expression that another already covers does not go in: its path goes only as a sample.
- If a sample file is moved or deleted, the test goes red and the sample is changed.
- The test runs the filter, not the `git diff` that feeds it. Today that `git diff` lets through a file
  moved into a sensitive path: git says it in a single line (`R100`, old path, new path), and each
  expression starts with `^`, so it only looks at the old one. This fix did not change it because it
  changes how the orchestrator looks at each PR.
- The test reads the paths written in code quotes in each cell of the table: each one has its sample in
  the row, and every file it names is flagged (change from the review, below). A path written without
  those quotes is not seen.
- `scripts/sensitive-routes.test.mjs` and `sensitive-routes.txt` are not in the list. Adding them would
  make a change to the list carry its own review: it is a decision about what gets reviewed, and it was
  not taken here.
- `too_many_problems` for the cap of options of a widget (`packages/widgets/src/page.ts`) cuts Zod's
  notices before translating them. If the cut falls between the two of the same field, the one of the
  safe range comes out, which is true, together with the notice that there are more.

## Changes from the review

Review (Opus 5.5, 26-Nov-2026).

- **Everything the table names is flagged, and each path has its sample.** The test tied together the
  rows of the table and the lines of the list, but not the paths of each cell.
  `packages/core/src/roles*` was added to the permissions row, without an expression or a sample, and the
  22 tests gave green. It is the same failure as M2: the table says something is sensitive and the
  command does not flag it. It was not true either that "a new path without a sample also gives red": if
  the path goes in as another alternative of an existing expression (`(permissions|data-access|roles)`),
  the line is still necessary and nothing goes red. Now the test takes each path in code quotes from the
  "Rutas" column. It requires that some sample of its row match it, and that every file of
  `git ls-files` it names be flagged by the command. The second catches a path that is wider than its
  expression: with `packages/core/src/data*` the sample of `data-access.ts` matches, but `datasets.ts` is
  not flagged. What a row names in order to leave it out (`*/*/vitest.config.ts`) goes in
  `NAMED_OUTSIDE`: the row has to keep naming it, and no file of it may be flagged. There are fixed cases
  that go red with each of these changes:
  - a new path in a row, with and without its alternative in the list;
  - a new row, and a row without paths;
  - a path wider than its expression;
  - a bare name that only matches in another folder;
  - what is named as outside, if it leaves the table or if it becomes flagged.
- **The table puts in code quotes only paths, complete from the root.** Bare names (`members.ts`,
  `secrets.ts`, `cache-*.ts` and others) are written with their folder. Two mentions of `src/` in the
  text were left without quotes. `playwright.config` and `vitest.config.ts` became
  `*/*/playwright.config.*` and `*/*/vitest.config.ts`. Biome aligned the table again.
- **What it does not see:** a path written in the table without code quotes.
- **It was measured and stood:** the two removed expressions had no effect. Each one matches only paths
  that another already flagged, which is a prefix of it. On all the files of the branch and of main (485
  flagged), main's list and the branch's give the same output (`cmp`). For M1 the following were tested
  against Zod 4.6.7: `superRefine` with its own origin and with `number`, `custom`, discriminated union,
  plain union, `pipe`, intersection, `int32`, `uint32`, `int64`, `z.coerce.date()`, an `lte` on an object
  and a size cap on something without `Set` or `Map`. Each one gave the reason of its origin or
  `invalid`, and the caps on the same side gave a single problem with the tightest one. Without the
  `file` row, `pnpm --filter @mixto/core typecheck` does not compile (TS2741).
- **The cut in `packages/widgets/src/page.ts` that the ADR names above still stands.** It was provoked
  with 51 fields `z.int().max(100)` at 2^53 in the options of a widget. The first 50 say `maximum: 100`,
  the 51st says `maximum: 9007199254740991`, and `too_many_problems` goes at the end. It is left as a
  minor item of the review.
