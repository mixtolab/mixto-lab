# 0093. The image test runs unless everything that changed is known to be exempt

Date: 2026-11-21. Status: accepted, reviewed (boundary F1-2; see "Changes from the review", at the end). Fix (level N2, serious 1 of the
review of boundary F1-2). It corrects ADR 0087. It touches `scripts/image-affected.mjs` and its test.

## Context

ADR 0087 decided whether the image test ran with a list of files that affect it, and
assumed that the list was complete and that what was outside was covered by `pnpm build` and the walks. It was not
true. The Dockerfile runs three things nobody else runs: `build:migrate` (bundles
`packages/db/src/cli/migrate.ts` and everything it imports), `build:ops` and Next's `standalone`
output inside an image on its own. Moving the constant of the migrations folder to
`packages/db/src/migrations/folder.ts` works in the repo, leaves `ops/migrate.mjs` without
its migrations (`Can't find meta/_journal.json file`), and the script said `no`.

## Decision

**Way 1 of the issue: the list the other way round.** The test always runs, unless _everything_ that changed
is in the list of exempt ones, which lives only in `scripts/image-affected.mjs`:

- documents: `docs/` and any `*.md`;
- tests and walks: `*.test.*`, `*.spec.*`, `apps/web/e2e/`;
- app code: `apps/web/src/` except `apps/web/src/ops/` (`build-ops.mjs` bundles it); another
  change asks to leave it out;
- `.github/`, except `.github/workflows/ci.yml` (it defines the image's job);
- `deploy/` is never exempted, neither its tests nor its documents.

Everything else —any `packages/*/src`, `build-ops.mjs`, `next.config.ts`, `ci.yml`, a file of
a kind nobody foresaw— runs the test. The script still says `si` when in doubt; `ci.yml` and the
local control still call it the same (`node scripts/image-affected.mjs <base> <punta>`).

**Why this one and not way 2** (covering in `pnpm test` what only the image sees and keeping the
list short): way 2 is still a list of what affects; each piece the image builds tomorrow
(another `build:*`, another file it copies) again depends on someone adding it. The cause
is that dependency. With the list the other way round, the mistake of omitting a file is paid with one test
too many; with the direct list, with a broken image in main.

## What it assumes, and what happens if it fails

- **It assumes that what is exempt does not enter what the image builds.** No Dockerfile step
  reads the documents and tests; `apps/web/src/` outside `ops/` enters only through `next build`, and a
  change there that depends on a new package also changes a `package.json` (which runs the
  test). If it fails —for example, a change in `apps/web/src/` that makes `standalone` omit a
  file—, the image is not tested in that PR and the test fails on the next PR that touches anything
  else and on the push to `main`. No data is lost or corrupted: the migration or the startup
  fail with a visible error.
- **It costs more CI**: most PRs that touch `packages/` now build the image (~30 min
  cap in the `imagen` job). It is the price of robustness; if it weighs, it is reduced with new
  exemptions written here, with their test, not by going back to the direct list.

## For the tasks that follow

- Adding an exemption is a decision: it is written in `EXENTOS` with its reason, its test in
  `scripts/image-affected.test.mjs`, and it is said why that file does not enter what the image builds.
- A new `build:*` or `COPY` in the Dockerfile does not require touching the script: it already runs.
- The local control (`~/.mixto/ci-local.sh`) does not change: it is called the same.
- Proposed pending (not done): a test in `pnpm test` that builds `migrate.mjs` and migrates an empty
  database, to see before the image the damage of another change. It is additional, it does not replace the script.

## Changes from the review

A review of its own on 2026-11-21 (Fable 5.2, high effort), on the tip (`e501a39`).
It found one serious one, which it fixed with its test, and five minor ones. It is also the check of
serious 1 of boundary F1-2, which is left solved (the internal log, "Solved
serious ones").

**The serious one, fixed: without changes, the script said `no`.** If `git` showed no file
between the base and the tip, `decidir([])` answered `no` and the test was skipped. That happens when
nothing really changed, but also when the caller passes the same commit twice or the base and
the tip reversed: with a real change in `packages/db/src/`, `image-affected.mjs <punta> <base>`
said `no`. The script promises that in doubt it runs, and there it only kept it if called well. It came
from another change, and this review had let it pass at the boundary. Now, without changed files, it says
`si` and gives the reason. Five tests fix it, with real commits and through the command line; without
the fix all five fail. Two tests that already existed asked for `no` in that case ("sin archivos" and
"la base y la punta iguales"): they changed to `si`, which asks for more. The cost is running the image
test in a PR that changes nothing.

**What was checked.**

- The reproduction (moving the constant of the migrations folder to
  `packages/db/src/migrations/folder.ts`), on this branch: the script says `si`; the `ci.yml` step
  that decides, run with its same text, leaves `corre=si` as a PR and as a push; and the local
  control step, with its same lines, runs the image test, which ends in red (`node
  ops/migrate.mjs`: `Can't find meta/_journal.json file`). On the tip without that change, the image
  test gives 6 of 6.
- In doubt it says `si`: without arguments, with a single one, with a base or a tip that do not exist, with
  an argument that starts with `-`, in a clone without history and, since this review, without changes.
- Names do not fool it. A file of a package renamed to `docs/` or to
  `*.test.ts`, one moved from `apps/web/src/server/` to `apps/web/src/ops/`, a deleted one, one whose
  only change is the mode, and one whose path has spaces, quotes or accents give `si`. With a newline
  in the path it decides by the whole path: `packages/x⏎docs/a.ts` gives `si`. What ends in `.md` gives
  `no` wherever it is (minor 3).
- The list lives only in the script. `ci.yml` did not change and the local control calls it the same as before.
- No test was loosened: those that changed sides went from `no` to `si`.

**What this ADR said too much or too little.** It is corrected here; the text above was not touched.

- "`apps/web/src/` outside `ops/` enters only through `next build`" is not exact. It also enters through
  `build:ops`: `apps/web/src/ops/reset-link.ts` imports `../server/auth/password-reset`, so
  `ops/reset-link.mjs` carries code from `apps/web/src/server/`. It opens no gap, because that built
  file is tested outside the image. I provoked it: with a path relative to the file placed in
  `apps/web/src/server/auth/password-reset.ts`, which exists in the repo and not next to the built
  file, the script says `no` and `pnpm test` goes red in `apps/web/src/ops/reset-link.test.ts`, "el
  archivo armado para la imagen: corre solo con Node, lejos del código y sus dependencias".
- "A change there that depends on a new package also changes a `package.json`" is true, but
  it is not the only way. A change only in `apps/web/src/` can break only the image with a
  package the app **already declares**, if it loads it in a way the bundling does not follow.
  Reproduced: in `apps/web/src/app/api/health/route.ts`, loading `zod` by its name with an
  `import()` the bundler does not touch. The script says `no`. The 72 walks pass without any
  error in the app's log, although they ask for that route: they run the `standalone` output inside the
  repo, and Node finds the package by going up folders to `apps/web/node_modules`. And the image
  test ends in red (`Cannot find package 'zod' imported from
  /app/apps/web/.next/server/chunks/…`, the app never becomes healthy). It is the example this ADR
  already gave as an assumption ("that `standalone` omits a file"), and it is a knowingly accepted
  risk: both another change and another change ask in their done condition that a PR that only
  changes app code not run the test. That is why it is a minor one and not the gap of serious 1.
  **Proposal** to close it without running the image in every app PR: have the walks serve
  the `standalone` output from a copy outside the repo, as the Dockerfile leaves it. With that the
  walks would see the same as the image and the exemption would stop being an assumption.
- "The test fails on the next PR that touches anything else and on the push to `main`": the
  push to `main` of the same PR does not run it, because the script looks at the same files. The
  next change that is not exempt runs it, and the red falls on that PR, which is not to blame.

**The cost, measured.** Since it rules, only one documentation change entered main: `no` with the
previous rule and `no` with this one. That is why I measured the two rules over the 117 PRs merged into main: the
previous one would have run the image test in 46 and this one in 80. In the last 40: 16 before and 32
now. Of the 16 that go on to run it, 11 bring package code (several, besides, a migration
or `next.config.ts`), which is what was wanted. The other 5 run it without a clear need: one for a
test support file (`packages/db/src/test-database-cleanup.ts`), one for
`apps/web/playwright.config.ts`, one for a control script (`scripts/`), one only
for texts (`apps/web/messages/`) and one for texts and `playwright.config.ts`. It is not a
finding: it is the safe side. If it weighs, they are the first candidates for new exemptions, each with its
reason and its test.

**Minor ones the review leaves** (they go to an issue; they were not fixed here):

1. The accepted risk of `apps/web/src/`, with its reproduction and the proposal above.
2. The guide (`docs/connectors/guide.md:411`, step 9, "Cuándo corre") still describes the previous
   list.
3. `*.md` and `*.spec.*` are exempted by name, in any folder, also inside
   `packages/*/src/`. Today no code reads an `.md`. The day a package reads one at run time (a
   text that travels with the product), a change there does not run the test. Proposal: exempt `*.md` only
   outside `packages/*/src/`.
4. `.github/` is exempt except `ci.yml`, by its name. If the image's job moves to another
   file of `.github/workflows/`, or to an action of its own, a change there stays exempt. Proposal:
   do not exempt `.github/workflows/`.
5. The script's comment and this ADR say that `build-ops.mjs` bundles `apps/web/src/ops/`.
   It also bundles what `ops/` imports from `apps/web/src/server/` (first point above).

What the script cannot see: if the caller reverses the base and the tip and main moreover advanced,
`git` shows what main changed, not the PR, and the answer comes from there. `ci.yml` and the local control
pass them in the right order.

What the PR left open (a test in `pnpm test` that builds `migrate.mjs` and migrates an empty
database) is still a proposal: it is not needed to close another change.
