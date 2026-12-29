# 0078. Version of the catalog index and trimming before cleaning

Date: 2026-11-20. Status: accepted, reviewed (see "Changes from the review"). The decision on
the index version is the one the review left, not that of the original PR. The trigger is an
addition of the review nobody asked for: it is marked as a proposal.

Another pending item (two Codex findings on the catalog, ADR 0037).

## What was wrong

1. The in-memory index version was `readAt::text`, and `readAt` comes from `new Date()`: two
   refreshes of the same connection in the same millisecond (or with the clock behind) left
   the first one's index in force.
2. `clip` replaced nulls and half pairs over the whole text and only then cut to the
   cap: a 50 MB text was walked whole to save a few hundred characters.

## Decision

**The version is a random value the database puts on the row on each write.** The
`catalog_snapshot` table has a `revision` column (a `uuid`), and the in-memory index version is
that value, without the time or the transaction number. The app does not write it: the trigger
`catalog_snapshot_new_revision` puts it, before each `INSERT` and each `UPDATE` of the row, with
`gen_random_uuid()`, and overwrites whatever the statement brings. So it changes with any write (the
refresh, the foreign key that empties `read_by`, a document conversion, a statement by
hand) and does not depend on whoever writes remembering. It holds with several instances, because the value
is in the database they all share.

Why at random and not something else:

- The time (`readAt`, which comes from `new Date()`) repeats: two refreshes in the same millisecond, or
  a clock that goes back. It was the issue's failure.
- The transaction number (`xmin`), a counter on the row or a sequence belong to the database, and the
  database gives them back when a backup is restored: the following refresh receives a number
  that had already been given. That is how the original PR came out (`xmin` plus the time), and the review reproduced it
  (see "Changes from the review").
- The fingerprint of the content computed on each read forces walking the whole document on each
  search, which is precisely what memory avoids.
- A random value is the only thing a restore does not repeat.

The migration `0030_catalog_snapshot_revision` adds the column with `gen_random_uuid()` by
default, so that each snapshot that already existed receives its own value, and creates the function and the
trigger. The trigger is written by hand in the migration, like those of 0027: drizzle-kit does not
generate them and the schema in code does not see them (`schema.ts` says so in the table's comment).

Whoever reads compares for equality the version in memory with the database's; the versions do not need
to have an order. An index that was in memory with a previous version (the time, or
`xmin` plus the time) never equals a `uuid`: it is loaded once on upgrading. An instance with the
previous code keeps working against the migrated database, because it does not name the column.

Assumptions and what happens if they fail:

- That `gen_random_uuid()` does not repeat a value (122 random bits). If it repeated it for the same
  connection, precisely between what an instance has in memory and what is in the database, that
  instance would serve the old index until the following refresh. Nothing saved is lost.
- That the trigger is there. If someone removes or disables it, updates stop
  changing the value and the same as above happens. `migration-0030.test.ts` fails if the migration stops
  creating it. A logical replica applies changes without firing ordinary triggers and copies
  the origin's value, which is what should be; this is reasoned, not run.
- Adding the column rewrites the table and takes it whole while it lasts. It has one row per
  connection; with thousands of connections of a large catalog, the migration takes whatever it takes to copy them.

**Trim first.** `clip` cuts to the cap and then cleans only what was cut. If the cut falls between
the two halves of a pair, the remaining half is discarded. For any text it saves the
same as before (cleaning replaces one unit with one, so the length does not change and the
cut falls in the same place); the test compares it with the previous version over a sample.

## For the tasks that follow

- A new version of something saved in memory does not come from `new Date()` or from a number
  the database can give again (`xmin`, a counter, a sequence): it comes from a random value
  saved on the row, which changes on each write.
- If every write has to change that value, the database puts it with a trigger, not each
  place of the app that writes (review's proposal).
- Cleaning or validating a source text goes after cutting it to the cap, never before.

## Changes from the review (2026-11-20)

A review of its own (Fable 5.2, high effort), against Postgres 16.16, in two rounds. The first
found a serious design one it could not fix, because it asked for a migration and another change
had the migrations turn. The second, with that other change already in main, fixed it. Above, "Decision"
already says the final design.

**What was reproduced of the original PR.** With main's `catalog.ts` its two tests fail (fixed
clock: it sees 2 resources where there are 3; 50 MB: a cleanup sees 50,000,000 characters). `clip` gives the
same as the previous one on all strings of up to 5 units over 6 classes (null, letter, high and low half
pairs) and on 300,000 random texts, with all the caps; building the snapshot with a
50 MB name takes the same as with a 100 KB one (0.03 ms), and nothing walks the text before
`clip`.

### 1. Serious, fixed: `xmin` repeats on restoring the database, and there the version was the clock again

**What was happening.** The original PR made the version with the row's `xmin` plus `readAt`, and said that
"two refreshes cannot have the same `xmin`". They can: the transaction number is a counter
of the database, and the database gives it back when a backup is restored or it returns to a point in
time. For the same reason it repeats when a replica that did not receive the
latest is promoted, and when the 32-bit counter wraps around; those two cases are reasoned, not run.
The following refresh received the same number as one the restore undid, and the only thing that
separated the two versions was `readAt`, the app's clock, which is what the issue asked to stop
assuming. With the same time, the version repeated with a different catalog and the instance that
had the undone index in memory kept serving it.

It was very unlikely (a process alive during the restore, same number, same millisecond, without
reads in between) and lost nothing saved. It was serious because of `CLAUDE.md`'s rule: it only
worked if two data that can repeat did not repeat at once, and the robust way fitted.

**How it was reproduced.** With the app (`refreshCatalog` and `getCatalog`) against a throwaway Postgres
and the fixed clock: refresh 1; cold backup; refresh 2, which the app reads and leaves in memory; the
backup is restored with the app alive; refresh 3, with another catalog. Before the fix:

```
refresco 1: 739:2026-01-01 00:00:00+00 (2 recursos en la base)
refresco 2: 740:2026-01-01 00:00:00+00 (3 recursos en la base)
  la app muestra: 3 recursos
restaurada: 739:2026-01-01 00:00:00+00 (2 recursos en la base)
refresco 3: 740:2026-01-01 00:00:00+00 (5 recursos en la base)
  la app muestra: 3 recursos; el resumen dice 5
```

With the fix, the same script (the third column is the start of `revision`):

```
refresco 1: 739:2026-01-01 00:00:00+00 7f54e6a6 (2 recursos en la base)
refresco 2: 740:2026-01-01 00:00:00+00 533792bc (3 recursos en la base)
  la app muestra: 3 recursos
restaurada: 739:2026-01-01 00:00:00+00 7f54e6a6 (2 recursos en la base)
refresco 3: 740:2026-01-01 00:00:00+00 0636d7f1 (5 recursos en la base)
  la app muestra: 5 recursos; el resumen dice 5
```

The script brings up and restores a Postgres of its own, so it does not go in the suite: it is in another change.

**The fix.** The `revision` column and its trigger (migration 0030), and the version comes from there
(`catalog.ts`, `SUMMARY`). What was asked was a column with a random value on each write; that
a database trigger puts it, and not the refresh, is an addition of the review (proposal): with
the value put by the app, a future write that forgot to change it would leave an old
index again, and that is a condition of the code, not a guarantee of the database.

**The tests, which fail without the fix.**

- `catalog.test.ts`, "el mismo número de transacción y la misma hora, con otro catálogo, dejan
  ver el segundo". It is the equivalent of the restore that does fit in the suite, not a
  restore: two writes of the row inside the same transaction, with the same time,
  leave the same `xmin` and the same `read_at` (the test checks it) with another content, and the app
  reads between the two. With the version of `xmin` and the time it sees 2 resources where there are 3.
- `migration-0030.test.ts`: the migration on an empty database and on one with six snapshots written
  with the same `xmin` and the same time, twice: each snapshot receives its value, different from the
  others, nothing else changes and the second pass touches nothing. Then, eight writes of a row
  (inserting, replacing with another content, with the same, a statement that changes nothing, a
  value fixed by hand on updating and on inserting, and two inside the same transaction) leave
  eight different values; and emptying `read_by` on deleting the person also changes it. Without the
  trigger in the migration the last two fail.

**What was tested besides.** 60 rounds of three refreshes at once with the fixed clock, two memories and
interleaved readers, without any old snapshot (run with the `xmin` version; the equality it
compares did not change). If two reads cross, the older index may be left in memory, but it is not
served: the following read sees it is not the database's and loads it again.

### Minor ones

- **Left for an issue.** The 50 MB test passes vacuously if `clip` stops using `replace` and
  `replaceAll`: without calls, `Math.max()` gives `-Infinity`. Tested with a `clip` that walks the
  50 MB with a `for`: the test passes. What is missing is requiring that there be calls, or measuring another way.
- **Disappeared with the fix.** The version no longer names the table by hand
  (`"catalog_snapshot"."xmin"`) or turns `readAt` into text, which depended on the session's
  time zone: it is the `revision` column, read by the schema.
