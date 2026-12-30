# 0048. A migration already in main is not edited

Phase and task: Maintenance

Date: 2026-11-19. Status: accepted, reviewed (F1-1 boundary). The team decided it on 19-Nov-2026, from the
check of Codex's findings (threads 4 and 5, another change; see
the internal log).

## What was happening

Drizzle applies migrations according to the date recorded in the journal
(`packages/db/drizzle/meta/_journal.json`). It reads the last row of `__drizzle_migrations` and applies
each migration with a later date: it is the function `migrate` of `drizzle-orm/pg-core/dialect.js`,
which `packages/db/src/migrate.ts` uses. It saves the hash of each file, but does not compare it. If
someone edits an already applied migration:

- a database that already applied it does not see the change, and there is no error;
- a new database applies the edited version;
- the two are left with different schemas, and nothing warns of it.

It already happened once: the review of task 9 corrected migration 0011 in place (the internal log,
"Cares when merging"). Another change also rewrote 0006, but on a branch that was not yet
in main, so it never reached a database. There was no written rule.

With review by boundary, anything at levels N1 to N3 goes into main before anyone reviews it (the
internal log, "How it is built"). If the boundary review finds a badly made migration, that migration is
already in main.

## Decision

1. **A migration already in main is not edited, deleted or renamed.** If it is wrong,
   the fix goes in a new migration, with its number and its entry at the end of the journal.
2. **Before entering main, a migration can be corrected on its branch.** For example, in its own review,
   which merges into the branch and not into main. It can also be renumbered if it clashes with another
   (the internal log, "How one works", step 5).
3. **The journal only grows at the end.** Entries already in main do not change or move.
   The schema snapshots of old migrations (`meta/NNNN_snapshot.json`) are not touched by hand;
   a new version of drizzle-kit may rewrite them, and that does not change what is applied.
4. **The rule is written where everyone reads it:** `CLAUDE.md`, the builder's task and the two
   review templates.
5. **The check lives in the repo**: `scripts/check-migrations-fixed.mjs <commit base>`, with its
   test in `scripts/check-migrations-fixed.test.mjs`. The migrations job of
   `.github/workflows/ci.yml` and the local check run it before merging. By hand, from any
   folder of the repo: `node scripts/check-migrations-fixed.mjs origin/main`. It fails if:
   - a `.sql` of `packages/db/drizzle/` was changed, deleted or renamed;
   - a journal entry that was already in the base changed or moved.

   It says which file or which entry broke the rule. If the base commit does not exist in the copy, it
   fails and says so: it never passes silently. It compares against the working tree, not only against
   `HEAD`. `scripts/check-migrations.mjs` already checked that the journal's dates increase.
6. **The base commit in CI.** In a PR it is `github.event.pull_request.base.sha`, the head of main
   against which the merge is computed. In a push to main it is `github.event.before`. The first push
   of a new ref has no previous commit (`before` is zeros): it is compared against the empty
   tree, where everything counts as added. A `before` that no longer exists (forced push) makes
   the step fail with its message. The job's `actions/checkout` uses `fetch-depth: 0`, because
   the single-commit copy does not bring the base.

How the step is tested, on a git repo built in a temporary directory, with one commit per case
(`scripts/check-migrations-fixed.test.mjs`, which adds the base commit that does not exist, a missing
base and the unsaved changes):

| Case                                             | Result             |
| ------------------------------------------------ | ------------------ |
| Without changes                                  | Passes             |
| Editing a `.sql`                                 | Fails              |
| Deleting a `.sql`                                | Fails              |
| Renaming a `.sql`                                | Fails              |
| Changing the date of a journal entry             | Fails              |
| Putting an entry in the middle of the journal    | Fails              |
| Removing the last journal entry                  | Fails              |
| Deleting the journal                             | Fails              |
| New migration, its snapshot and entry at the end | Passes             |
| Touching the snapshot of an old migration        | Passes, on purpose |

## What it costs

- Fixing a badly made migration leaves two files instead of one.
- The CI migrations job downloads all the history (`fetch-depth: 0`).
- If a main migration fails on being applied on some database, this rule does not resolve it: it goes to
  the team.

## For the tasks that follow

- The local check (`~/.mixto/ci-local.sh`) calls `scripts/check-migrations-fixed.mjs` instead
  of `~/.mixto/migraciones-fijas.sh`.
- Every task that changes the schema adds a new migration with
  `pnpm --filter @mixto/db db:generate` and does not touch the previous ones.
- Another change (the migrations lock), and any change to how migrations are applied
  (`packages/db/src/migrate*`, a sensitive route), read this ADR before starting.
