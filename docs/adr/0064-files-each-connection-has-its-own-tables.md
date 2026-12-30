# 0064. Files: each connection with its own tables

Phase and task: F1

Date: 2026-11-19. Status: accepted, reviewed (see "Changes from the review") and with the decision of
20-Nov-2026 on previous instances (see "Upgrading requires stopping the previous instances first"). Fix,
with the team's decision (option 2: a schema and a role per connection inside the store). It changes the
contract of task 16 (ADR 0033) and undoes the extension of ADR 0032 introduced by ADR 0040. It touches
sensitive routes (`packages/platform/src/materialization/`, `apps/web/src/server/connections.ts`,
`data-access.ts` and `query-run.ts`): it carries a review of its own. Anything marked as a proposal was
not requested.

## What was happening

The files tables belonged to the space: a schema `mixto_data_<espacio>` and a read role per space. A
query through any files connection saw the tables of all. So that this would not open up data too much,
`connectionsSharingData` (in `data-access.ts`) measured access to a files connection against the
datasets of all those of the space (the extension of ADR 0032). The guarantee belonged to the app, not
the database. And this was possible: a dataset of B reading a table that A loaded; when A is removed,
B's dataset loses its data, and you cannot have a protected group of files and another open one in the
same space.

## Decision

**Each connection has its place in the store**, as an SQL connection has its database:

| What                    | Name                                                             |
| ----------------------- | ---------------------------------------------------------------- |
| The tables              | `mixto_data_c_<conexión sin guiones>`                            |
| The read role           | `mixto_reader_<24 hex de sha256(etiqueta, base, conexión)>`      |
| The deleted connections | `mixto_data_load.mixto_gone` (nothing creates their place again) |

The role's label is `mixto/materialization-role/connection/v1`; that of the previous format was
`mixto/materialization-role/v1`, with the space instead of the connection. Loads are still
built in `mixto_data_load` and the app still orders itself with `mixto_data_load.mixto_lock`. The role is created as before (ADR 0033: `LOGIN` with its derived
password, without attributes, read-only) and the isolation check treats as foreign every
schema of the store that is not its own.

- **The contract of task 16 changes.** `replaceTable`, `dropTable` and `openSession` receive the
  connection (`StoreOwner`: space and connection), not the space. `dropWorkspace` is removed and
  `dropConnection` is added. An optional `legacy` is added, to leave the previous format behind (below).
- **Access is per connection** (ADR 0032 without extension). `connectionsSharingData` was removed: a
  files connection is measured alone, like an SQL one. The `tabular` family still says which connection
  runs its queries on the store (`sourceOf`, in `query-run.ts`); what was removed is that all those of
  that family share the space's session and access. The database prevents crossing: with the unqualified
  name of a table of A, a query through B gives 42P01 (it does not exist in its schema); with A's schema
  it gives 42501 (no permission). The test also asserts it by checking the privileges of B's role on
  each table of the database.
- **A table that is not of the connection** is answered with the reason `table_not_in_connection` (the
  store's 42P01 and 3F000 errors carry their mark, `isStoreMissingTable`). The screen explains it with
  the keys `datasets.errors.table_not_in_connection` (es and en).
- **The connections of all roles** are still under the shared cap of ADR 0045.
- **Removing a connection** (ADR 0056) deletes its schema and its role in the data's time. When marking
  it, a connection that may live in the store (a connector that is not of the `sql` family, or an
  unknown one) requires the store. `finishDeletion` calls `dropConnection` after removing its files,
  always, even if no tables remain: it can be repeated, and if it is interrupted the queue finishes it.
  `dropConnection` converts first, takes the role out of its connection pool and in a transaction, with
  the locks `store` and `connection/<id>`, deletes the whole schema and the role and writes the mark in
  `mixto_gone`. `prepare` and the table change of `replaceTable` check the mark with the same lock: a
  load or a session that arrives late receives `connection_removed` and creates nothing again. Deleting
  an SQL connection does not need the store.
- **Cache and warm-up.** The fingerprint of what is loaded (`storeStamp`, ADR 0041) belongs to the
  connection, not the space: loading a table into B does not recompute what is cached for A.
- **Catalog.** The session only sees its schema, so `introspect` lists only that of its connection. The
  list of tables the app shows (`listFiles`) already filtered by connection.
- **Uploads.** `linkUpload` and `removeTable` release only the files of their connection.
- **The queue** deletes per connection and runs the conversion task (below).

## The conversion of the previous format

What the previous format left in `mixto_data_<espacio>` moves to its connection's schema according to
the bookkeeping (`materialization.connection_id`), table by table, with `alter table … set schema`: the
table changes place without copying a row, and it either stays whole in the new schema or stays where it
was. The permission is revoked from the previous role and granted to the connection's. Each table goes
in its own transaction, with the space's lock (the one the previous code took to load or remove) and the
connection's; the owner is read inside it, while the table cannot move.

**Who the owner is** (review). A table of the space's schema belongs to a connection only if its account
row **finished a load** (`refreshed_at`). A row carrying its name is not enough: a row that never loaded
(a load that failed or is halfway) does not claim a table that was left there without a row and could
belong to another connection. The previous format wrote the table and then recorded the time, so every
table it left with an owner has that time.

**When it runs and why.**

- **Before any operation on a connection** (`ready`, `dropTable`, `dropConnection`), and again every
  hour, like `prepare`. So no query, load or deletion sees the place half converted, in both modes
  (server and serverless), without a start hook that serverless mode does not have. `dropConnection`
  always converts before deleting, so as not to leave behind a table that nobody would remove later.
- **Before each read of a session** (`execute` and `introspect`; review): if there is something of the
  connection in the space's schema, it is moved first. It costs one catalog query per read, and nothing
  more while the space has no previous schema (two more if it has one already retired). It is what makes
  a load of an instance with the previous code, before retirement, be read on the next query rather than
  up to an hour later.
- **On loading or removing a table** (review): the table change of `replaceTable` and `dropTable` also
  take the copy of that name there is in the space's schema, if the name belongs to the connection
  according to the bookkeeping. That is how the previous format did it, so no copy is left behind. With
  the space already retired, only one left behind when retiring it (below, "Upgrading requires stopping
  the previous instances first").
- **A queue task, every hour** (`materialization.convert_shared`, up to ten minutes): for each space
  whose previous place was not retired, it moves what no operation touched, warns about split datasets
  and retires the previous role and schema (`legacy.retire`) once nothing with an owner is left and no
  table has two undecided copies. What has no owner (a table without a row in the bookkeeping) stays in
  the schema, which is then not deleted. Retirement is recorded, and from then on nothing moves from
  that schema to a connection.
- **It is not a migration.** The conversion needs the store's pieces (the names, the locks, the roles
  and their passwords, which come from the installation's secret) and the permission to create roles,
  which the app may not have: without it the store warns it is not available and the rest works, whereas
  a failing migration leaves the installation unable to start. It also has to be repeatable and
  interruptible. There is no rolling upgrade to this version: upgrading requires stopping first every
  instance with the previous code.

**It can be repeated, cut off and run on two instances.** What already moved is not moved again; an
interrupted round leaves each table whole, in one place or the other. If a read holds a table, the wait
ends in `lock_timeout` (30 s) with `cannot_convert`, and it resumes on the next round or operation.
Between two instances, the locks serialize each table and only one performs the retirement (`removed`).

**A name that already exists at the destination** (review): the load number decides. Each table of a
connection's place carries, as a comment in the database, the number of the bookkeeping load that wrote
it (`materialization.load_id`), and a load only puts its table if the row still names it. Given both
copies:

- if the row is ready with the number the connection's table carries, it describes that one. The space's
  is foreign (an old load that finished late, for example): it is neither moved nor touched, and counts
  as ownerless;
- if it is ready with a different number, this code did not finish that load: an instance with the
  previous code finished it, and its table is the space's. It replaces the connection's in the same
  transaction, and `materialization.legacy_replaced` is logged;
- if the row is not ready, or the connection's table carries no number (a database restored without
  comments), **there is no way to know** which one is valid: neither is touched, the connection keeps
  reading its own copy and the queue warns every hour (`materialization.legacy_unsettled`) and does not
  retire the space. See "Changes from the review", "What was left open of serious 2".

The PR originally always kept both and left the decision to the operator; see "Changes from the review".

### The split datasets

A dataset that joined tables of two connections stops running: the database does not allow one
connection to read another's. **It is not deleted or changed.** Whoever runs it receives
`table_not_in_connection`, and the screen says the table belongs to another connection, that this is why
the dataset stopped working, and that it is still saved and can be fixed.

For the operator, before retiring, the task looks for `tabular` family datasets whose published version
or some draft names a table of another connection of the space, and on retiring writes, one per dataset,
`materialization.dataset_split` in the installation's log, once (the instance that removed the place
writes it; see below for when it does not). It does not go to the audit: the list of F1 actions is
closed (ADR 0043). The search is over the query's text: it recognizes the name between quotes as is, and
without quotes as a whole word, without distinguishing case and also outside ASCII (the database reads
`años` without quotes). It may over-report (a column or an alias with the same name as a table); the
only thing it misses is a name written with escapes (`U&"…"`).

### The saved documents

**None of them change.** Datasets, their versions and drafts stay as they were. The cache key does not
bump its version (`KEY_VERSION`): the new fingerprint counts only the connection's rows, and a key built
with the previous format only matches a new one if all the space's rows belonged to that connection; in
that case the query could read nothing else, and the cached result is the same.

## What it assumes, and what happens if that fails

- **No instance with the previous code runs after upgrading** (decision of 20-Nov-2026, below). If one
  remains anyway, it reads and loads in the space's schema. A table that already moved is missing from
  its point of view (its query fails, nothing is lost). One of its own loads **before retirement**
  leaves the table in the space's schema, and the next read by a new instance moves it: a new table is
  moved; a reload of one already moved replaces the previous one. **After retirement** nothing moves to
  any connection: the queue reports an error (`legacy_reappeared`) until the operator decides. What the
  new code can neither fix nor detect is what the previous instance **removes**: it removes in the
  space's schema, where the table no longer is, and deletes the row. The table stays in the connection's
  place without a row (the connection keeps reading it even though the screen does not show it) until it
  is loaded again with that name or the connection is removed; and if what it removed was a connection,
  its schema and role remain. Nothing is lost or crossed, but something that was asked to be deleted
  remains. The stop-first rule closes that gap, not the code.
- **Moving a table waits for whoever reads it** (`AccessExclusive`), and while it waits, later reads of
  that table queue up behind it. The wait does not exceed `lock_timeout` (30 s), once per table;
  whatever did not move moves later.
- **The split datasets warning may over-report** (above). If the search fails, it does not retire, and
  the next round searches again. Normally it is logged once, but that is not guaranteed: it is lost if
  the process dies between retirement and the log; it is not logged while a table with two undecided
  copies keeps the space unretired; and it repeats if the operator deletes the retirement mark (the task
  retires it again). In no case is data lost: whoever runs the dataset gets the reason anyway, and each
  failure stays in the query log (`query.run.failed`).
- **`mixto_gone` grows** with a row for each deleted connection that is not SQL (a uuid and a date). It
  is what guarantees that a late session or load does not create the place again.
- **Another instance may keep in its pool a database connection for the deleted role.** The database
  does not cut it when the role is deleted; that connection can no longer read anything (the schema does
  not exist) and the pool closes it on its own after ten idle seconds. Nothing creates the place again.
- **42P01 versus 42501.** With the unqualified name of another table the database answers "does not
  exist", not "no permission": it does not say whether the table exists elsewhere. The test does not
  stop at the error code: it also asserts that the role has no privilege on another connection's tables.

## What it costs

- One database role and one connection pool per files connection, not per space (under the same
  shared cap).
- A query no longer joins tables of two files connections. To join them, load them into the same
  connection.
- The unique index `(workspace_id, table_name)` of `materialization` is still per space: two connections
  of the same space cannot have a table with the same name (`table_taken`), even though they now live in
  different schemas. Moving it to `(connection_id, table_name)` is a migration and remains open.

## Proposals

- Reporting split datasets in the installation's log, not in the audit or on a screen of its own.
- Treating a connection of an unknown connector as the store's when removing it (it requires the store
  and calls `dropConnection`): the prudent choice is not to leave a place behind.
- An operations command to resolve `legacy_reappeared` (showing both copies of each table and deleting
  the retirement mark), instead of today's manual SQL.

## For the tasks that follow

- **F6 (several spaces):** `dropWorkspace` no longer exists. When deleting a space, call
  `dropConnection` for each connection that may live in the store before the cascade deletes the rows.
  If the space still had its previous place, the conversion task retires the role and the (empty) schema
  when the account no longer has rows.
- **22 and 23 (spreadsheets and API):** their connection has its own place. Only that connection reads
  what they load, and its access is measured on its own. A connector that wants to join data from two
  sources has to load them into the same connection. Mind the two rules: when it is removed, every
  connection that is not of the `sql` family (also an `api` one) goes through `dropConnection`, but only
  those of the `tabular` family run queries on the store (`sourceOf`) and are included in the split
  datasets search. A family that loads into the store and is queried has to be added to `sourceOf`.
- **Remove `legacy`** once no installation with the previous format is left: that is why the contract
  makes it optional. A new installation never uses it.
- **The index per connection** (above), with its new migration (ADR 0048).
- **Other changes** were still open when this was written; today both are closed. The case where two
  passes of the deletion removed the table of **another** connection with the same name can no longer be
  constructed (each removes within its own schema); the same-name case inside one connection still
  belongs to another change. The review left in place the piece the other change proposed: the load
  number is recorded next to the table (its comment in the database, `loadOf` and `noteLoad` in
  `postgres.ts`) and `replaceTable` already refuses to put in place the table of a load the row no
  longer names. What the other change still needs is for `dropTable` to require that number. (Closed in
  [ADR 0069](0069-cancellation-with-its-row-and-on-the-server.md), by another route: `dropTable` does
  not require the number, but takes the table and the row together, in one store transaction. That also
  covers what the number could not.)

## How it is tested

- `packages/platform/src/materialization/postgres.test.ts`: a connection's role reads nothing
  outside its schema; a query through B that names a table of A fails by the database, with and without A's
  schema; the shared cap with several connections of the same space; removing a connection
  deletes its schema and its role, and a session that arrives late receives `connection_removed`.
- `packages/platform/src/materialization/legacy.test.ts`: the conversion with data (count and
  fingerprint of the rows), an operation that converts its own first, interrupted and resumed, two
  instances at once and retirement with ownerless tables. From the review: a reload of the previous code
  replaces that of the connection; a foreign table that arrives late in the space's schema does not
  replace the one the connection loaded or the one already moved; with two copies and an unfinished row
  neither is touched, it warns and does not retire; what a previous instance loads is read on the next
  query; if it cannot replace because someone reads the table, it fails without losing anything and
  resumes; the conversion before reading respects the deadline and cancellation; removing or loading a
  table again takes the space's copy; and a table without a row does not move to a connection that takes
  its name with a load that never finishes. From the decision of 20-Nov-2026: a previous instance that
  reappears after retiring (the one of the earlier `it.fails`) makes `convert` and `retire` fail without
  touching any copy, neither on reading nor on loading from the new version, and with the mark deleted
  the queue goes back to the previous rules; each trace (the role, or a table without the note) is
  detected on its own; and in a database that never used the store the queue creates nothing.
  `service.test.ts`: a load that is no longer the row's does not put its table in place.
- The store's conformance suite: the catalog and queries of a connection only see their own.
- `apps/web/src/server/connection-delete.test.ts`: the reproduction can no longer be built; removing a
  connection deletes its place, also when interrupted and finished by the queue; the `it.fails` became
  `it`.
- `apps/web/src/server/files-access.test.ts`, `query-cache-files.test.ts` and `files.test.ts`:
  access, cache, warm-up and uploads per connection; another connection does not remove a table of this one, and
  each connection lists only its tables in `listFiles` (the screen's table list: the
  files connector does not declare `catalog`) and in its session's `introspect`.
- `apps/web/src/server/store-conversion.test.ts`: the task with data, the warning that is logged once,
  the split dataset that fails with its reason and is not deleted; and the task itself (`appJobsOf`)
  that ends with an error, on each round and without touching the copies, when a previous instance
  reappears.
- `deploy/install.test.mjs`: `install.sh` asks the database who is still connected after
  stopping the app and before the backup; if someone remains, or if it cannot ask, it changes nothing.

## Changes from the review (2026-11-19)

Fable 5.2 reviewed, high effort. Two serious findings. The first was fixed. The second, fixed in part:
one case remained that cannot be decided from what the database knows and that needed a decision ("What
was left open of serious 2"); the team took it on 20-Nov-2026 (last section). Each fix has its test,
which fails without it. The rest was reproduced against a real Postgres without finding a failure, or is
in the report's list of minor ones.

### Serious 1: a connection read a table it never loaded

The conversion decided who owns a table in the space's schema just because a bookkeeping row carried its
name, without checking whether that row had ever loaded anything. And `materialize` records the row
(`loading`) before calling the store, which converts before loading.

- **The case.** In the space's schema a table without a row remains, for example `reservada`, which
  another connection loaded (ADR 0056 already describes how that happens: "the worst that happens is a
  table without a row in the store"). A person with access to connection A uploads a file with that name
  and the load fails (it exceeds the row cap, a type that does not match, they cancel it). Anyone sees
  the name in the database's catalog.
- **What happened.** A's row was left `failed` and the foreign table ended up in A's schema, with
  permission for its role: `select * from reservada` through A returned its 7 rows. This was the very
  crossing this ADR closes, by another route. If the load succeeded and the conversion had already run
  in that process, the result was instead an endless conflict: `legacy_conflict` every hour and the
  space never retired.
- **The fix.** The owner is the row that finished a load (above, "Who the owner is"), in the
  three conversion queries and inside the transaction that moves. And the table change of a
  load that does finish takes the space's copy with that name, as the previous
  format did, so nothing is left to resolve.

### Serious 2 (fixed in part): with an instance of the previous code, the bookkeeping and the store stayed out of step indefinitely

The PR left it as an assumption: "nothing is lost, whoever operates resolves it". It was reproduced with
the store and the service of `b00342e` running on the same database as this branch's:

- **Reload.** The previous instance reloads `ventas` (20 rows) after the conversion: the row says
  "ready, 20 rows" and the new instances keep reading the 10 from before, indefinitely. The result cache
  saved those 10 under the new load's fingerprint. When the table was removed from a new instance, the
  20-row copy was left in the space's schema without a row: data that someone had asked to delete, where
  nobody sees or removes it, and that serious 1 allowed another connection to adopt.
- **New table.** One the previous instance loads after the conversion was not seen from
  a new instance until an hour later (what `ready` remembers), with its row "ready".
- **Why it is serious and not an acceptable assumption.** The operator has nothing to decide with (no
  tool, only manual SQL on the database), and meanwhile data that the bookkeeping contradicts is served.
  It is the same bar as in the review of ADR 0054: the fact that there are no installations today is not
  enough, because a failed assumption must never lose or corrupt data.
- **The fix.** Three pieces, all three in the store:
  1. loading or removing a table also takes the space's copy with that name (under the space's lock,
     taken only if that copy exists);
  2. the load number travels with the table. `replaceTable` receives `loadId` (optional; `materialize`
     passes it), records it as a comment on the table and only puts the table in place if the row still
     names that load; if another took the name while it ran, it fails with `conflict` and the table is
     left as it was. With both copies, the conversion knows which one the row describes ("A name that
     already exists at the destination", above) without assuming which arrived last. `LegacyConversion`
     no longer carries `conflicts`; it carries `replaced`;
  3. the session looks before each read whether there is something of its connection in the space's
     schema. It happens at read time rather than when opening the session because `query-run.ts` reads
     the cache fingerprint between the two: if the fingerprint is already the new load's, that load is
     already in the database at the time of the check, and what is read and cached belongs to it. If the
     load comes in afterwards, the fingerprint changes and what was computed is not cached (`keep`).
- **Why the number rather than the order.** The first version of this fix always replaced ("the space's
  arrived later, so it is the newest"). That relies on there being one load at a time per table, a
  timing assumption that another change (case B) and ADR 0056 already show does not hold: an old load of
  a previous instance, from a connection already removed, finishes late and leaves its table in the
  space's schema under a name that now belongs to someone else. Reproduced: A read the 7 foreign rows
  and lost its table. With the number, that table belongs to nobody and is left untouched (there is a
  test in both directions).
- **What it now assumes and what happens if that fails.** That in the space's schema, while a table is
  not converted, it is the one its row describes: that is what the previous format assumed, since it
  recorded nothing next to the table. If it fails (the same old load of the other change, but
  overwriting a table that had not moved yet), the conversion takes what is under that name, which is
  the same as what the previous format already gave that connection and all those of the space to read:
  it opens nothing that was not already open and loses nothing that had not already been lost.
- **The number lives in the table's comment.** A database restored without comments leaves the tables
  without a number: there the conversion replaces nothing (it has nothing to prove which one is valid)
  and warns. The next load of each table records it again.

- **What it costs.** Replacing waits for anyone reading the previous table (`AccessExclusive`). While a
  long read holds it, the other reads of that connection wait at most their own deadline or that of the
  locks (30 s) and fail with `cannot_convert`, rather than read the previous load as if it were current;
  both copies are left whole and the next read resumes it. It only happens with an instance of the
  previous code reloading at the same time. The conversion before reading does not wait beyond the
  read's deadline, or after the read is canceled.

### What was left open of serious 2: two copies and the unfinished row

The team chose option 1 on 20-Nov-2026: see "Upgrading requires stopping the previous instances first",
below.

**The case** (it was the `it.fails` of `legacy.test.ts`, "dos copias sin poder saber cuál vale"). The
previous instance reloads `ventas` (20 rows) and, before any new instance reads that connection, the
name is taken again by another load that fails or is still in progress (of the previous instance or of a
new one). Taking the name overwrites the row's load number: the row no longer says that the last one to
finish was the 20-row one. What remains is the connection's table (10 rows, the previous one) and the
space's (20), and the connection reads the 10-row one.

**Why no other rule fixed it.** With the row and the recorded number there is no way to distinguish that
space table (the last good load) from a foreign one that arrived late (the other change's, which must
not be taken): the two look identical. Passing the previous number from `materialize` would only close
the variant where the second load runs the new code, not the one with two loads in a row from the
previous instance. Deciding blindly either way loses or crosses data, so neither copy is touched.

**What happens before retirement.** Nothing is lost or crossed: both copies are left whole. The
connection reads the previous load until that table is loaded again successfully or removed (both
things, from the app, leave a single copy). While that lasts, the queue warns every hour
(`materialization.legacy_unsettled`) and does not retire the space. It can only happen while an instance
with the previous code is running, which the decision of 20-Nov-2026 excludes. After retirement this
case no longer applies: the queue reports an error.

**The options there were** (the review chose none of them):

1. **Shutting out the previous code**: requiring all previous instances to be stopped before upgrading
   to this version, documented in `docs/installation.md` and `docs/deployment/`, and having the queue
   task report an error if the space's role reappears after being retired. It costs a window without
   service in that upgrade (there is no installation today). It is the only one that also closes what a
   previous instance _removes_ (minor 3 of the report).
2. **Failing that connection's reads while the doubt lasts.** It never serves old data, but leaves the
   whole connection without reading until someone reloads that table, even when the space's copy was a
   foreign one.
3. **Leaving it as it is**: the previous load is served, with the warning.

### What was probed and did not fail

- **Crossing through the database, entering with B's role** (through `openSession` and with
  `set session authorization`): unqualified and qualified names, `set_config('search_path')` with
  `query_to_xml`, `set role`, `pg_stats` of A's schema (empty even though the load does `analyze`), a
  new table of A, a load by A stopped halfway in `mixto_data_load`, `mixto_gone`, `mixto_lock` and the
  bookkeeping. Not one row comes out. What B does see of A is what ADR 0033 already accepts: names of
  tables and columns, approximate rows and size, through the catalog (it goes on the list of minor ones,
  because it is now between connections of the same space).
- **The cache without bumping `KEY_VERSION`.** The fingerprint is built as in `b00342e` (the same
  fields, in the same order) and the key carries the connection separately: a previous key matches a
  current one only if all the space's rows belonged to that connection.
- **The connection cap** with 12 files connections in one space and three concurrent queries for each,
  with cap 3: never more than 3 read connections open.
- **The tests that changed** still measure the same; the `it.fails` that became `it` stops the pass at
  the same point and checks the other connection's table.

## Upgrading requires stopping the previous instances first (20-Nov-2026)

**The decision.** The team chose way out 1 of "What was left open of serious 2": upgrading to this
version requires first stopping **all** instances with the previous code, on all machines and on the
platform. There is no rolling upgrade to this version. It costs a window without service in that
upgrade. The rule is good practice for every upgrade (an old instance does not understand what the new
one migrated either), but in this one it is mandatory: it closes what the conversion cannot decide on
its own.

**Where it is documented.** `docs/installation.md` (section [Upgrading](../installation.md#upgrading)),
`docs/deployment/server.md` and `docs/deployment/serverless.md` say, in the upgrade step, that all of
them are stopped first, why, and how to check that none remains:

- **Server mode:** `install.sh` already stopped the app and the scheduler before the backup. Now, with
  the database up, it also asks `pg_stat_activity` who is still connected to the database (besides its
  own query and the backups, `pg_dump` and `psql`). If any remain, it stops, says who (`pid`, user,
  application, since when) and changes nothing; if it could not ask, it stops as well. It does not cut
  those sessions: a live instance would reconnect. It only shows what is there at that moment: an
  instance with no open connection does not appear. That is why the second review added, ahead of it, a
  check that does not depend on timing: which containers reach the database ("Changes from the second
  review", below).
- **Serverless:** the app connects through an intermediary in transaction mode, and the database sees
  the intermediary, not each function: asking the database cannot tell apart a function of the previous
  version. You check on the platform (no previous version published or receiving traffic, not even a
  preview with the same database, and the scheduler stopped).
- **By hand:** the same query to `pg_stat_activity`, with the instances stopped.

**What the code does.**

- **Retirement is recorded** in `mixto_data_load.mixto_retired` (one row per space, next to the lock
  rows; the store creates it, it is not a migration), and each table left ownerless in the space's
  schema carries the marker `mixto/materialization-retired/v1` in its comment. From then on nothing
  moves from that schema to a connection: not through the per-operation conversion, not before reading,
  not through the queue. Loading or removing a table only takes a copy that has the marker (as before,
  an ownerless table whose name the connection takes).
- **If the previous code reappears** in an already retired space (its role exists again, or its schema
  holds a table owned by the app's credential without the marker), `legacy.convert` and `legacy.retire`
  fail with `conflict`, reason `legacy_reappeared`, and say what they saw (`role`, `tables`). They touch
  neither copy nor the role. `legacy.workspaces` lists the space again. The queue task logs
  `materialization.legacy_reappeared` with the space and what it saw, carries on with the other spaces
  and ends with an error (the run is marked failed, with `jobs.run_failed`), every round, until it is
  resolved. Reading and loading from the new version do not touch the space's copy either: the
  connection reads its own.
- **Why a marker in the comment rather than each object's number (`oid`).** A restored backup (`pg_dump`
  and `pg_restore`, as `backup.sh` and `restore.sh` do) creates the tables with new numbers and keeps
  the comments: with the numbers, a restored database would give a false warning for each table left on
  retiring. The previous code does not comment tables (`b00342e` has no `comment on table`), so its own
  tables never carry the marker. If that fails (a database restored **without** comments, for example
  with `pg_restore --no-comments`): the remaining tables lose the marker and the queue reports a false
  `legacy_reappeared` (`role: false`, `tables` with those tables). Nothing is touched; it is resolved by
  deleting the mark, and since those tables have no owner, the queue retires again and puts the marker
  back on them.
- **A space with an undecided table is no longer retired** (change from the other change, which retired
  anyway and kept looking at the space). With the mark, retiring would leave those two copies where
  nothing would look at them again. The cost: the space's role stays and the split datasets warning
  waits until that table is loaded again or removed from the app. It only happens if a previous instance
  ran before retirement (which the rule excludes) or with a database restored without comments.
- **A database that never used the store** is not touched: the queue reads the mark only if its table exists,
  and creates nothing.

**What the operator does if the queue reports an error.** `docs/installation.md` covers it, under "If
the queue reports a leftover old instance":

1. stop that instance and check that none remains;
2. look at both copies: the connection's in `mixto_data_c_<conexión>`, the previous instance's in
   `mixto_data_<espacio>` (the tables without the marker);
3. decide and delete the mark:
   `delete from mixto_data_load.mixto_retired where workspace_id = '<espacio>'`.

With the mark deleted, the next round applies the rules from before retirement ("A name that already
exists at the destination"): if the bookkeeping row describes the space's copy (the previous instance
finished that load and nobody loaded afterwards), the queue **moves it and replaces the connection's**;
if it describes the connection's, the space's is left ownerless; if there is no way to tell, both remain
and it warns `legacy_unsettled` until that table is loaded or removed from the app. To keep the
connection's, just load the table again from the app before deleting the mark. Then the queue retires
again, and the split datasets warning comes out again. Today it takes manual SQL: an operations command
remains a proposal.

**From when it is detected, and what is not.**

- Detection starts at retirement. Before that, the conversion resolves whatever a previous instance
  loads into the space using the review's rules, without error.
- It does not see the first appearance in a space never retired, or a previous instance that **removes**
  a table (deletes the row and the space's copy, if any, without leaving anything new). That is why what
  a previous instance removes (point 3 of the other change, and minor 3 of the review) is covered by the
  stop-first rule, not by detection.
- A previous instance that remembers its place with the role already retired never manages to write: its
  table change grants read permission to that role, which does not exist, and the whole transaction
  fails. One that prepares again recreates the role and writes: that one is detected. Verified with the
  code of `b00342e` (below).

**What it assumes and what happens if that fails.** It assumes that whoever upgrades stops all previous
instances first. If they do not: what that instance writes after retirement stays in the space's schema
without moving to any connection, and the queue gives an error until whoever operates decides; what it
removes leaves a table without a row in its connection's place. It also assumes that a restored database
keeps the comments (above). In no case is data lost or corrupted: no copy is touched without knowing
which one is valid.

The check of `install.sh` was tested with its test docker (`deploy/install.test.mjs`) and, the function
as is, against a Postgres 16 in Docker: with nobody connected it returns zero; it lists an idle session
and one with a query in progress, and does not count the backup's; once the client is killed, the idle
one disappears and the query's session stays until it finishes (that is why the script says "wait" in
that case). The builder did not run a whole upgrade with Docker; the second review did (below).

**How it was tested.** In the repository, with the helper that repeats the previous code's statements
(`packages/platform/src/testing/legacy-layout.ts`), the tests of "How it is tested"; the new ones fail
with the previous store. Separately, outside the repository, the real store and service of `b00342e`
running on the same database as this branch's store: a previous instance that remembers its place cannot
write once the role is retired; another that prepares again reloads `ventas` (20 rows) and the queue
fails with `legacy_reappeared` (`role: true`, `tables: 1`) without touching the copies (20 in the space,
10 in the connection, also after reading); and a removal from that instance deletes the row and leaves
the connection's table, without a trace. With the previous store, the same run raises no error: it
replaces the connection's copy with the space's and retires again.

## Changes from the second review (2026-11-20)

Reviewed by Fable 5.2, high effort, covering only the change of 20-Nov-2026 (stopping previous instances
first). One serious finding, in `install.sh`, fixed with its tests. The rest held up when reproduced.

### The serious one: `install.sh` let a live previous instance through one time in three

The check was a snapshot of `pg_stat_activity`. An instance without traffic releases its connections
after ten seconds (the app's pool), and the image's health check opens one every fifteen: in between,
the database does not see it. And `docker compose stop app scheduler` does not stop an instance brought
up by hand.

- **Measured**, on a whole upgrade with Docker from `b00342e` to `66e615c` (project and image of its
  own), with a live previous instance brought up with `docker compose run -d app`: with the app stopped,
  the question gave zero sessions in 13 of 40 samples.
- **End to end**, with an instance brought up with `docker run --network`: the script refused twice and
  on the third attempt, eight seconds later, it backed up, built and started the new version with that
  instance still running. The script's message invites exactly that ("wait and run again").
- **Why it is serious.** It is the only check of the rule the team chose, and it only worked if the
  instance had an open connection at that instant: a patch where a robust fix was possible.
- **The fix.** The database opens no port outward (`compose.yaml`): whoever is on one of its Docker
  networks can reach it. Before looking at sessions, `install.sh` lists the containers running on those
  networks (`other_containers`). The database, the proxy and the installation's backup may be there; it
  names any other and stops, whether or not that one has an open connection. If it cannot ask, it stops
  as well. It stops nothing: whoever upgrades decides that. The question about sessions stays, for what
  is not a container of those networks and for the in-progress query that an already stopped instance
  leaves behind.
- **With the fix**, the same run: with both live instances it refused the three times it was
  run, naming them; with all stopped, it finished and the app answered through the proxy. The script's
  tests also pass with `dash`, which is the `/bin/sh` of a Linux machine.
- **What it assumes and what happens if it fails.** That an instance brought up by hand is on one of the
  database's Docker networks, which is how it reaches it by its name (`db`). It is not the only path:
  what runs on the machine itself outside those networks (a host process, or a container
  with `--network host`) reaches on Linux the database's internal address, and also whoever comes in
  through a port someone opened for them in `compose.yaml`. Checked: a container with
  `--network host` answers `pg_isready` against that address. Those instances are not listed: for
  them the question about sessions remains, with the same limit as before (it only sees who has
  an open connection), and afterwards the queue's error. Nothing is lost. A foreign container on that network (a monitor) makes the script refuse
  until it is stopped: it is on purpose, because there is no way of knowing it is not the app.

### What was reproduced and holds

- **The rest of `install.sh`**, in the same run with Docker: with an idle session open it refuses,
  changes nothing (neither the recorded version nor a new backup) and `docker compose up -d` brings the
  previous version up again with the same image; with a dead client that left a query in progress it
  refuses until the query finishes (80 seconds in the test) and then passes. `mixto` is superuser in the
  database, so it sees each session's application.
- **`legacy_reappeared`**, with the real store and service of `b00342e` on the same database: a previous
  instance that only reads creates the role again and is detected (`role: true`, `tables: 0`); with the
  space reappeared, reloading a table, removing another and deleting a connection from the new version
  leave the three copies of the space intact (20 rows each), and `convert` and `retire` keep failing;
  with the mark deleted, the queue retires and those copies are left ownerless, with the note. Through
  the queue task, with two spaces and the reappeared one first, the other is converted and retired in
  the same round.
- **Not retiring with an undecided table.** With the row in each state (`failed`, `loading` for two
  hours, ready with the unnumbered table) and through each way out (reloading, removing the table,
  deleting the connection): the way out works, the connection reads its own copy throughout, nothing is
  lost, and afterwards the queue retires and records it. With the row `loading` for less than an hour
  none of the three works yet (`conflict`, `loading`): that is the usual rule for a load in progress,
  and once the hour has passed the above holds. No connection is left stuck.
- **The `it.fails` that became `it`**: with the store of `04de88e` it fails on its main assertion (the
  queue raises no error). It tests what is now promised, which differs from what the `it.fails`
  promised: not that the connection reads the last load, but that the queue reports it and touches
  neither.

### What remains, none of it serious

- **The first appearance in a space that never had files gives no error** (the PR notes it). Reproduced:
  the previous instance loads, the queue converts and retires without warning, and only the following
  reload gives `legacy_reappeared`. Nothing is lost (the connection reads what its row says), but nobody
  learns there is a live previous instance. Proposal: have the queue mark as retired every space that
  has no previous place, so any appearance raises an error.
- **While a table is left undecided there is no mark**, so there a previous instance never raises an
  error: only the hourly warning (`legacy_unsettled`).
- **In serverless and by hand there is no equivalent check**: the database only sees the intermediary.
  The rule still applies, and the documents state it.
