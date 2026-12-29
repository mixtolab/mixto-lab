# 0062. Generating migrations with a free number and without overwriting main's

Date: 2026-11-20. Status: accepted, reviewed (boundary F1-1). Fix (N2). What is marked as a
proposal was not asked for.

## What was happening

drizzle-kit 0.31.11 numbers the new migration with the `idx` of the journal's last entry plus
one (`writeResult`, `prepareMigrationMetadata`) and writes the `.sql`, the snapshot of `meta/` and the
journal with `writeFileSync`, without looking whether the file already exists. Main's journal has gaps in
the names (there is no `0022`; entry 21 is `0027`), so the number that comes out may be:

- one that already exists: `0021_<nombre>.sql` next to `0021_query_jobs.sql`, and
  **`meta/0021_snapshot.json` is overwritten** (it happened to another change); or
- a free one but smaller than that of the last snapshot (today `0022`, with `0027_snapshot.json` already made):
  drizzle-kit takes as "the previous one" the last snapshot by name order, so the following
  generation would compare against the wrong snapshot and a wrong diff would come out.

No check stopped the overwritten snapshot: ADR 0048 lets old snapshots change, so
`check-migrations-fixed.mjs` does not look at them.

## Decision

**A repo script that wraps drizzle-kit** (`scripts/generate-migration.mjs`, which
`pnpm --filter @mixto/db db:generate [--name <nombre>] [--custom]` runs), not the option
`migrations.prefix`. Reason: `prefix` only offers fixed prefixes (`index`, `timestamp`, `supabase`,
`unix`, `none`); none is "the one following the largest that exists", and none changes that drizzle-kit
writes without looking. Neither `index` (the `idx`) nor the date resolve the two failures above. Only
own code can guarantee the number and the "do not overwrite".

What the script does:

1. It runs drizzle-kit on a **copy** of the migrations folder (in the temporary
   directory), passing it the copy through `MIXTO_MIGRATIONS_OUT`, which `drizzle.config.ts` reads. The
   schema and the dialect come from that file, they are not repeated in the script.
2. It takes from the copy only what is new: the `.sql`, the snapshot and the journal entry. It checks that the
   old journal entries stayed identical, that the journal with the new one passes
   `journalProblems` (increasing dates, one `.sql` per entry) and that the new snapshot starts from
   the snapshot of the last entry (`prevId`).
3. It gives it the number **following the largest that appears** in the journal's labels, the `.sql`s
   or the snapshots. It is not enough that it be free: it has to be larger than all, because of the previous
   snapshot. The journal's `idx` is still the last plus one, because `journalProblems`
   requires it.
4. It writes in the real folder only creating: the `.sql` and the snapshot with the `wx` flag (it fails if
   they exist), and the journal replaced by a rename, after seeing it is still the one that was
   read. Before creating anything it looks that both destinations do not exist; if something fails, it removes only what
   it created. It never opens an existing file to write it.
5. If the schema brings no changes, or drizzle-kit fails (sometimes it exits with code 0 and a warning:
   that is why its sentence "No schema changes" is required to take the case as empty), it writes nothing.

Assumptions and what happens if they fail:

- If two people generate at once in the same folder, the second fails on the `.sql` (exclusive
  creation) without leaving anything. On a folder that is not main's, nothing is lost.
- If a new version of drizzle-kit changes its "no changes" message or its file
  names, the script fails without writing and the tests (which run real drizzle-kit)
  show it on upgrading it.
- Name order only works with 4 digits; from 9999 on the script refuses.

What does not change: `runMigrations` and its fingerprints (ADR 0061) are not touched; the name of the
new migration is still `NNNN_<nombre>`, the same format as always, so
`check-migrations.mjs` and `check-migrations-fixed.mjs` accept what is already in main and what
comes out new.

## For the tasks that follow

- A new migration is generated with `pnpm --filter @mixto/db db:generate --name <nombre>`, never
  with `drizzle-kit generate` by hand. If two migrations cross, the second is generated again
  on main with the same script: renumbering or restoring snapshots is no longer needed.
- The rule of the internal log ("What can go together") is left so: the note "while another
  change is still open" is removed and it is said that `db:generate` takes the number following main's largest and fails
  without writing if it had to overwrite something. The orchestrator puts it.
- (Proposal) `check-migrations.mjs` still calls raw `drizzle-kit generate` on the real folder
  and then restores with git. Passing it through a copy, like this script, would stop depending on
  `git checkout` and on `git clean`.
