# 0061. Comparing the fingerprints of applied migrations

Phase and task: F1

Date: 2026-11-20. Status: accepted, reviewed. Fix (N3), decided by the team on 19-Nov-2026 as a
complement of [ADR 0048](0048-a-migration-in-main-is-not-edited.md) and of another change. It touches a
sensitive route (`packages/db/src/migrate*`): it carries a review of its own. Anything marked as a
proposal was not requested.

## What was happening

Drizzle records in `drizzle.__drizzle_migrations` the fingerprint of each migration it applies and its
journal date, but does not compare them: it applies what has a date later than the last one recorded.
Another change prevents merging an edit to a migration already in main, but does not check a database
that already differs from the files. That happens if:

- a migration was edited before the rule of ADR 0048;
- a copy of the database made by another version was restored;
- a version of the app other than the one that migrated the database is run, in particular when going
  back to a previous version after migrating: the database has migrations that version does not have,
  and its code would write over a schema it does not understand.

## Decision

1. **What is compared.** `runMigrations`, inside the migration turn (ADR 0054) and before applying
   anything, reads all the journal's rows and compares them with the migrations folder:
   - Each row with the migration of **its same date** (`created_at` against the date of the folder's
     journal, as text: exact). The fingerprints have to match.
   - The files' fingerprint is the one drizzle computes (`readMigrationFiles`: SHA-256 of the whole
     `.sql`, as is). It is not recomputed here: the one drizzle already provides is used, the same one
     it recorded. The name of each migration comes from the folder's journal (`meta/_journal.json`),
     because `readMigrationFiles` does not return it.
   - The comparison goes **after taking the turn** and leaving the unique index (ADR 0054, point 7).
     While one instance holds the turn nobody records anything in between, and an instance that was
     waiting compares with what the other one recorded, not with what was there before (test). With
     dates already unique, each row has at most one file to compare with.
   - The migration transaction sets its isolation level at `read committed`, whatever the database
     default is: that is what makes the previous point true. See "Changes from the review".
2. **Three classes of difference, and all three make it fail without applying anything:**
   - **Edited.** The row and the file with its date have different fingerprints. An already applied
     migration was changed.
   - **Applied without a file.** A row with no file of this version matching its date (or that has no
     date: the column admits it). The database is ahead of the code, or comes from another branch.
   - **Skipped (proposal).** A file with a date earlier than the last one applied, and no row. Drizzle
     would skip it forever with no warning: the database is left without a migration the files say it
     has. In main it cannot happen (`scripts/check-migrations.mjs` requires strictly increasing dates),
     but it can in a database that migrated from a branch and then received main. An empty list means
     the database is an exact prefix of the files and what is missing is truly pending.
3. **What happens with an applied row the files do not have: it fails, it does not warn and carry on.**
   The reason lies in how an installation is rolled back: the only way back Mixto Lab supports is
   restoring the backup from before upgrading, because migrations only go forward and the previous
   version does not open what the new one wrote ([restore.md](../deployment/restore.md), ADR 0005 and
   0019). Without this comparison, putting the old code on the new database finds nothing pending,
   `migrate` finishes green and the old app starts and **writes over a database it does not
   understand**. With it, `migrate` fails and `app` does not start: in server mode the app waits for
   `migrate` to finish well (`compose.yaml`). Warning and carrying on would let through exactly that.
4. **The error says what, with which fingerprints and what to do.** `MigrationJournalError` (an
   `AppError`, code `conflict`), with the list of differences in `problems` and in `details`. The
   message gives, for each difference, the name of the migration, its date and the two fingerprints (the
   file's and the one the database recorded), and then what to do according to the class. If there are
   more than ten, it counts the rest. It ends by saying that nothing was applied and that there is no
   way of skipping the check.
5. **The error shows no secrets.** It is built only with file names, dates and fingerprints. It carries
   no SQL, no paths, no database address and nothing about the connection. A database fingerprint that
   does not have the shape of one (64 hexadecimal characters: a database touched by hand) is cut to 80
   characters and put in quotes. The log already hides passwords in texts (`scrub`). There is a test
   that the message does not contain the database's address or password.
6. **How to resolve a difference.** There is no variable, option or setting that accepts a difference:
   the check is not skipped. You resolve it by making the database and the files agree, and that happens
   in the repo or through whoever operates the database:
   - **Edited:** restore the file to what it was (`git checkout`) and put the change in a new migration
     at the end of the journal (ADR 0048). If another version migrated the database, run that version.
   - **Applied without a file:** run the version that migrated the database, or restore the backup from
     before upgrading (`docs/deployment/restore.md`).
   - **Skipped:** create the database again, or restore a backup taken before the last migration it
     recorded. Whoever operates the database may correct the journal with SQL (it is their database),
     but the app offers no way or option to do that.

## What is assumed

- **The `.sql` files arrive without byte changes on each machine.** The fingerprint is of the file as
  is: a different line ending (CRLF for LF) gives a different fingerprint. Git no longer changes them:
  `.gitattributes` fixes the line ending of `packages/db/drizzle/*.sql` to LF (and that of the whole
  repository), and that rule overrides the machine's conversion (`core.autocrlf`). The server mode image
  copies the folder as is. It remains assumed that nobody copies the code by a means that rewrites line
  endings, and that no converted clone made before this rule is left (today there is no installation,
  the internal log). If it fails, it fails on the safe side: it applies nothing and names the
  migrations; cloning again fixes it. See "Changes from the review".
- **Every migration in main has a single version in main's history.** This was verified on 19-Nov-2026
  by walking the history, not assumed (see "How it was verified"). A database created from any head of
  main passes the comparison.
- **A database created from a working branch may not pass.** A migration corrected on a
  branch before entering main (ADR 0048, point 2) leaves its old version in that branch's
  databases. Those databases are not an installation's: they are created again.
- **`migrate` is the point where the app stops starting.** That is the case in server mode (the app
  waits for `migrate`, and `install.sh` fails). In serverless, `runMigrations` runs "before publishing
  each version" (`docs/deployment/serverless.md`): publishing an old version without going through that
  step skips the check. It was a gap: [ADR
0065](0065-the-serverless-app-compares-the-database-on-start.md) closes it (the serverless app
  compares on starting), in the versions that bring it.

## How it was verified that main locks no database out

The issue asked to check that no migration has two versions in main's history. It was
walked, not assumed:

- The 78 PRs merged to main have their merge commit in main's first-parent chain
  (`git log origin/main --first-parent`, 79 commits: the 78 and the first). Those are the only
  states main had. There are more commits in the complete history (449), of the working branches:
  there, eight migrations have more than one version (0006, 0011 and others), because they were corrected
  on the branch before entering, as ADR 0048 allows. They were never in main.
- Over those 79 states, for each `.sql` of `packages/db/drizzle/`
  (`git log origin/main --first-parent --format=%H -- <archivo>` and each commit's blob): a single
  version each. The same for each journal entry (tag, date, `breakpoints`, `version`): 22 entries, 22
  different combinations, none with two versions or two equal dates. No `.sql` was deleted or renamed in
  main's chain.
- 0011, which the review of task 9 corrected in place, entered main only once (already with the correction; the other change's review went to the task's branch).
- A database created from main, by `runMigrations` and by drizzle's `migrate`, passes the
  comparison: "deja el mismo diario que drizzle" and "una base que migró drizzle pasa" test it.

## What it costs

- A database restored or created from a version that is not a head of main does not pass. That is
  intended; the error says what to do.
- `migrate` reads the whole journal on each run (a few dozen rows), and the fingerprints were already
  being computed when reading the files.
- A difference in the database can no longer be resolved the easy way, by "running it again". Whoever
  operates has to decide between the version that migrated and the backup.

## How it is tested

- `packages/db/src/migrate-journal.test.ts` (without a database): the comparison over what was read,
  each class of difference, the exact date, rows without a date, each migration's name and the shape of
  the message.
- `packages/db/src/migrate.test.ts`, "las huellas de lo ya aplicado", on a test database and
  a folder built with `migrationsFolderWith`, with a pending migration in each failure
  case:
  - files without changes: it passes, applies what is pending, and running it again does nothing;
  - with the first and with the last applied migration edited in the folder: it fails, names the
    migration, gives both fingerprints, neither applies the pending one nor changes the journal, and the
    message does not contain the database's address or password;
  - three forms of row without a file (the database further ahead than the files, a row without a date and
    one older than everything): it fails without applying anything;
  - a file older than the last applied and without a row: it fails (proposal);
  - an instance waiting for the turn compares with what the other recorded while it waited;
  - two instances at once on an already migrated database with one pending: apply it only once;
  - a database migrated by drizzle's `migrate` passes.
- From the review, in the same block, with the database in `repeatable read` and in `serializable` by
  default: the previous version waiting for the turn while the new one migrates fails with a row without
  a file, and two instances at once apply what is pending only once without any failing. Without
  fixing the isolation, the four fail.
- From the review, in `migrate-journal.test.ts`: git answers `eol: lf` for each `.sql` of the folder
  (`git check-attr`), and none contains a carriage return. Without `.gitattributes`, the first fails.
- From the review, outside the package (`node --test`, without `turbo`'s cache):
  `deploy/install.test.mjs`, which backup `install.sh` names and which version it leaves recorded when
  the version does not start; and `deploy/line-endings.test.mjs`, that git checks out every file in the
  repository with LF.
- With the comparison removed, seven of the ten tests of that block fail (the three that pass
  are those of "without changes", drizzle's and that of two instances, which must not change). Those of the turn
  (ADR 0054) and those of `migration-0005` and `migration-0027`, which migrate in two batches with folders
  that are a prefix of the real folder, keep passing.

## For the tasks that follow

- Every new migration goes at the end of the journal, with a date later than the last (ADR 0048):
  anything else makes `migrate` fail on databases that already applied it, and now the failure is that
  of this ADR.
- If a task builds a migrations folder for a test and migrates the same database twice
  with different folders, the second has to bring the first as an exact prefix (same SQL and
  same date on each migration). `migrationsFolderWith` gives the same date to its first extra
  migration, so two folders made separately collide on it.
- A change to the schema of `drizzle.__drizzle_migrations` (if a new drizzle version changes
  it) has to review `compareJournal`: it assumes `hash` and `created_at`.
- A new migration is written with LF line ending, as drizzle generates them. Git stores and checks them
  out that way (`.gitattributes`); the test "los bytes de las migraciones" warns if not.
- Every text file of the repository is checked out with LF (`.gitattributes`). A file that needs another
  line ending, for example a test datum with CRLF, is marked `-text` there: otherwise git stores it with
  LF.
- Still open: also checking when the app starts, read-only, for serverless mode.

## Changes from the review (2026-11-20)

Reviewed by Fable 5.2, high effort. Two serious findings, each fixed with its test; the rest held up
when reproduced.

### Serious 1: with a different isolation level in the database, the comparison looked at an old journal

The PR claimed that the instance waiting for the turn compares with what the other one recorded. It is
true only if the transaction runs in `read committed`. The transaction started with a bare `begin`, so
it took the database's default level (`default_transaction_isolation`, which an operator may set per
database or per role). With `repeatable read` or `serializable`, a transaction sees the database as it
was at its first statement, and that statement (the settings of `DEAD_CLIENT_SETTINGS`) runs before
waiting for the turn. So when it gets the turn, it reads the old journal.

Measured against Postgres, with the database at each of those two levels:

- **The previous version waits for the turn while the new one migrates.** It has nothing pending, does
  not see the row the new one recorded and finishes green. This is exactly the case of point 3:
  `migrate` passes and the old app starts on a database it does not understand. The comparison says
  nothing.
- **The waiting one has different SQL with the same date** (the turn test of this ADR). No
  `MigrationJournalError` is raised: it applies its own and fails when recording it. In
  `repeatable read`, with 23505, through ADR 0054's index; in `serializable`, with 40001. The database
  rolls back what it did.
- **Two equal instances with a pending migration.** The second applies it again and fails
  (`CREATE TABLE` of what already exists). This already happened before this PR: it was checked with
  `ef1e250`'s `migrate.ts`. Nothing is left applied twice, because of the index, but the condition "two
  at once still migrate one at a time" was not met.

Fix: the transaction starts with `begin transaction isolation level read committed` (`BEGIN`, in
`migrate.ts`). Each statement sees what was committed until that moment, so what is read with the turn
taken is what is there. It is the level migrations already ran with on every database that does not
change it. The statements were not reordered to take the turn first: that would only work as long as
nobody added a read before it.

### Serious 2: a clone with line ending conversion locked a good database

The PR left it as an assumption and as pending. It was reproduced: a clone of this branch with
`core.autocrlf=true` checks out the 22 `.sql` files with CRLF (`git ls-files --eol`: `i/lf w/crlf`), and
with that folder `runMigrations` on a good database fails reporting all 22 as edited. The error's advice
(restoring the file) is no help: in git the files are the same. The real case is serverless, where
`migrate` is run "from the publishing process or from your machine" (`docs/deployment/serverless.md`):
once from a machine with conversion and another from one without it. Before this PR it did not matter,
because nothing compared them.

It had to be closed now and not later: today no database has recorded fingerprints of CRLF files, and
fixing line endings later would lock those that did.

Fix: `.gitattributes` at the root, with `packages/db/drizzle/*.sql text eol=lf`. Checked with a clone
with `core.autocrlf=true` after the change: the `.sql` files are checked out with LF and with the same
fingerprints.

### What was checked and holds

- **Main's history, checked again.** Over the first-parent chain of `origin/main` (80 states at review
  time; 79 at `ef1e250`, with 78 PRs, as the PR says), the journal of each state is an exact prefix of
  the next by date and fingerprint, the dates go strictly in order and no `.sql` contains CRLF. That
  goes further than the PR did (a single version per file): it also rules out a migration that might
  have entered in the middle. 22 migrations, none with two versions.
- **The fingerprint.** `readMigrationFiles` of drizzle 0.45.4 computes the SHA-256 of the whole file's
  text, and its `migrate` records that fingerprint with the journal date. A database migrated by drizzle
  or by the previous version passes.
- **The "skipped" class is right.** The `migrate` of drizzle 0.45.4 applies only what has a date later
  than the last noted (`pg-core/dialect.js`): an older file without a row would never be applied. A main
  database cannot have it: `scripts/check-migrations.mjs` requires dates in strict order and CI runs it,
  and the history confirms it. Two branches merged in a different order do not produce it: the second
  has to regenerate its migration to pass that check.
- **The built file and the image.** `dist/migrate.mjs` does not bundle the SQL: it reads the folder
  `../drizzle`, which the image copies as is. Run against a test database, and inside the image in the
  rollback test.
- **The error.** With a row without a file, with the unreadable journal (a renamed column) and with a
  repeated date, the log line does not bring the address or the password. An address-like text put by
  hand in `hash` comes out with the password masked.
- **The rollback, run for real in both modes.**
  - Server, with Docker, in a separate compose project: installing, upgrading to a version with a new
    migration, rolling the code back and running `./install.sh`: `migrate` refuses and the app does not
    start. `./restore.sh --replace` with the backup from before upgrading finishes, the new table is
    gone and everything comes up. The new version's backup is rejected with the previous code.
  - Serverless, on the test Postgres: backup with the guide's `pg_dump`, migrating to the
    new version, the previous one's `db:migrate` fails; restoring the backup and the previous one's `db:migrate`
    passes.
- **What the PR reports.** With the comparison removed, seven of the ten tests of the block fail. The
  tests of `migrate.test.ts` that came from another change and its review did not change: the PR only
  adds.

### Three minor ones fixed afterwards (2026-11-20)

The orchestrator asked for three of the minor ones to be fixed before merging, because this very change
made the first one worse: with the comparison, the server mode rollback always goes through a failing
`install.sh`.

- **`install.sh` on rollback.** When the code was rolled back to the previous version, the migration
  refused to run on the database the new one had left, and the script named as "the backup from before
  this upgrade" the one it had just taken, which is of the new database; it also left `MIXTO_VERSION` at
  the new version, and backups taken after restoring recorded a version that was not running. Now:
  - It recognizes the rollback with data, not with the log's text: this version's image was built (that
    is why building and starting are separate steps) and the backup it has just taken records a last
    migration later than every one in this code's journal.
  - It says the failure is expected and names the backup to use: among those from before upgrading, the
    newest made by this version (`mixtoVersion`) **and** that contains no migration later than this
    code's (`lastMigrationAt`). The version alone is not enough: it repeats if you go back and forth
    twice, and running `install.sh` twice without restoring leaves a backup of the new database labeled
    with this version. If none qualifies, it says so and names none.
  - It reads the manifests (`manifest.json`) through the backup service, which writes them, and not from
    the host machine. On Linux that service runs as administrator and leaves the folders closed
    (`umask 077`): whoever runs `install.sh` may not have permission to open them, and the script would
    silently fall back to naming the last one in order. If it cannot read them, it says so, names none,
    and the recorded version goes back to what it was.
  - It records this code's version, which is the one that runs when `restore.sh` finishes and creates
    the backup service again. If the image failed to build, the version goes back to what it was, as
    before. A failed forward upgrade behaves as before.
  - `docs/deployment/restore.md` says that warning is expected and what to do.
- **Line endings across the whole repository.** `.gitattributes` carries `* text=auto eol=lf`, besides
  the migrations line. It is the same cause as serious 2: a converted clone left the `deploy/server`
  scripts with CRLF, so they ran neither on the machine nor in the containers. It is a rule for
  everything rather than a list, so a new script is covered without adding it. It changes nothing in the
  index (no file was stored with CRLF) and binaries are not touched.
- **The rollback in serverless.** The error of a row without a file also points to
  `docs/deployment/serverless.md`, which now has [Going back to the previous
version](../deployment/serverless.md#going-back-to-the-previous-version) with what was run: backup
  before migrating, restoring on an empty database, the previous version's `db:migrate` green and only
  then publishing. Restoring on top of the new database does not work: `pg_restore` refuses, and forcing
  it with `--clean` leaves the new version's tables with a journal that says they were not applied, and
  `db:migrate` does not notice.

Run for real with Docker on the fix's commit, in a separate compose project: installing, upgrading to a
version with a new migration, rolling the code back and running `./install.sh` twice, without restoring
in between. Both times the warning says it is expected and names the first backup, not the newly taken
ones. With that command, `restore.sh --replace` finishes; `.env` and the backup service are left on the
previous version, and a backup taken afterwards records it. With a clone made with `core.autocrlf=true`,
no file is checked out with CRLF. The serverless rollback was run with the guide's commands, as written,
against the test Postgres; restoring with a managed Postgres's backup was not tested.

**What is assumed now.** Between the `install.sh` that fails on rollback and the `restore.sh`, `.env`
records this code's version while the database is still the new one's. A backup taken in that window
(the daily one, or another `install.sh` run) records a version that does not match its database. If it
happens, nothing is lost: `restore.sh` rejects it with the previous code because it looks at migrations
and not the version, and `install.sh` does not name it. Recording that window correctly would require
`restore.sh` to write the version when it finishes, knowing which version the image is; it was not done
here.

### Minor ones, unchanged (left for an issue)

- `details.problems` carries the fingerprint the database recorded without truncating it; the message
  does truncate it. A hand-edited database may produce a very long log line.
- No test pins down how drizzle computes the fingerprint (SHA-256 of the file): if a new version
  computed it differently, the tests would pass and every database would stop matching. A test comparing
  it with a separately computed fingerprint is missing.
- With a repeated date in the journal, the operator sees the raw error of creating the index (23505),
  without saying what to do. It comes from ADR 0054.
- With all migrations as edited, the error's advice does not mention line endings.
- `.gitattributes` is at the root and is not among the inputs `turbo` watches for the `test` task of
  `@mixto/db`: if someone deletes it, the test that guards it may be served from cache without running.
  That of `deploy/line-endings.test.mjs` runs without that cache.
- On a failing forward upgrade, `install.sh` still names the last backup in order, recorded with the
  previous version, even if the new migration did run. This surfaced while fixing the rollback; it was
  not touched.
- For the same closed-folders reason, on Linux `restore.sh` needs permission to read the backup given to
  it (it checks its fingerprints from the machine). This predates the change and was not checked on a
  Linux machine: it comes from reading `compose.yaml` and `backup.sh`.

### What remains

- In serverless, publishing a previous version without running `migrate` is not checked (already noted).
- A process stopped while holding the turn makes the others wait with no deadline: that is another
  change, awaiting a decision.
