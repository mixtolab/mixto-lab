# 0037. Connection catalog and explorer

Date: 2026-11-18. Status: the builder's proposal. Task 7 of F1. What is marked as a proposal
was not asked for.

What was asked: reading the catalog through the connector, a saved snapshot of the catalog and an explorer with
search on the connection's screen. It is finished when a source with a thousand tables is
explored smoothly, with the same API routes the agent will use and working on a phone
in reading.

## Decision

**Two times: reading the source and exploring the snapshot.** Only `POST connections/[id]/catalog/refresh`
goes to the source: it opens a session with the vault (`openConnectionSession`, the connector goes
wrapped), calls `introspect` with a resource cap and a 60-second deadline, and replaces
the connection's snapshot. Everything else reads only the snapshot: exploring does not cost a query, does not
depend on the source being available and opens no sessions. Asking for the snapshot of a connection that
was never read answers `catalog: null`; it does not read it on its own (a GET must not have that
effect or that delay).

**Routes** (`/api/w/[slug]/connections/[id]/catalog...`, all ask for `connection.manage` and
read the person again, like the other connection ones):

| Route                  | What it does                                                                                   |
| ---------------------- | ---------------------------------------------------------------------------------------------- |
| `GET catalog`          | A page of the list, without columns: `q`, `group`, `offset`, `limit`. `null` without snapshot. |
| `GET catalog/resource` | A resource with all its columns. The path goes in `path`, as a JSON list.                      |
| `POST catalog/refresh` | Reads the source and replaces the snapshot. Answers when and how many, without the list.       |

The list goes by pages (50 by default, 200 at most) and brings no columns: each resource
brings only how many it has. Columns are asked for one resource at a time on opening it. That way a source with
a thousand tables does not send tens of thousands of columns on each search.

**The snapshot is a saved document** (`catalog-snapshot`, version 1, in `core`): resources with
path, class, comment, approximate rows, how many columns it really has and the columns
(name, common type, source type, whether it admits nulls); and whether the source had more resources than
those saved. It goes in the `catalog_snapshot` table (migration 0017): one per connection, which goes
with it, with its `read_at` and the person who read it. It is saved in a single jsonb column with
`schemaVersion` and opened with `catalogSnapshotDocument.parse`, so a future version is
converted on reading, or rejected with `newer_version` without saving over it (ADR 0005).

**Search is the server's** (`catalog-search.ts`, pure logic). A search is words
separated by spaces; a resource matches if each one appears in its name, its path, its
comment or the name of some column, without distinguishing capitals or accents. The exact name comes out
first, then the one that starts with the word, then the one that contains it, and at the end those that
match by column or comment; within each group, by path. If it matched by a column, the
list says which (up to three). The "group" is the first level of the path (the schema, in a SQL
database): one can filter by it, and the response brings the groups with their count for what matches
the search.

**To be smooth**, the read snapshot is left built in the process's memory (one per
connection, up to eight), with the read time with all its digits as version. Each request
checks that version with a small query, which does not touch the document, and only if it changed does it
read and validate the content again. With two instances, each builds its own; a new read in one
invalidates the other's on its following request. With a thousand tables of eight columns, searching costs
one pass over a thousand resources (milliseconds).

**The screen** (`connections/[id]`, section "Source catalog", only if the connector
declares `catalog`): read button, search with a 250 ms wait after the last keystroke, group
selector, list of 50 with "Show more", each resource with its columns on opening it, the date of
the read, a warning if the snapshot is cut and all the states (not read, reading, without
results, error by class). It asks for everything with `callApi` to the routes above, and nothing else. On a
phone the list is a single column with names that wrap; there are no overflows.

## Proposals (they were not asked for)

- **Search by column and comment**, not only by name, and the filter by group.
- **Pages of 50 with "Show more"** instead of a virtualized list: with search and the
  group, nobody goes through a thousand rows by hand, and it avoids virtualization's height measuring.
- **The snapshot in the process's memory** validated by the read time.
- **A single document** per connection (the previous snapshot is not kept): see whether the
  history is needed when there is a schema change warning (task 14).
- **There is no audit row** on reading the catalog: it is a read, not a configuration
  change, and the closed list of audit actions is task 19's. It remains in the
  log (`catalog.refreshed`, with how many and how long it took).

## What it costs

- The connector's contract does not allow asking for a part (ADR 0022): `introspect` returns everything up to
  a cap. The app's cap is 20,000 resources and 2,000 columns per resource; whatever goes over
  cannot be explored, and the screen warns. A source that large asks for adding to the connector's
  request a filter by schema (it changes the contract; the team decides it).
- The first request after a new read
  validates the whole document (for a thousand tables, tens of milliseconds).
- Reading the catalog has no queue or concurrency limit: two persons who ask at once
  do two reads, and the last to be saved wins.
- An editor without `connection.manage` cannot explore the catalog. When the dataset editor
  needs it for autocomplete, a read route with `query.edit` will have to be opened (task
  13 or the one that follows); the snapshot is already ready for that.
- A source name of more than 300 characters is cut on saving.

## For the tasks that follow

- **Task 13 (editor).** Autocomplete can come from `GET catalog/resource` and from the list;
  it asks for `connection.manage` today. If the editor uses it with `query.edit`, a route is added or the
  permission of the read ones is opened (not those of `refresh`). One way is `getCatalog` and
  `getCatalogResource`, which are already the service without route.
- **Task 14 (schema change warning).** The snapshot saves the common types and the source
  type of each column; comparing it with a query's result is what it needs. Today the
  previous snapshot is not kept: if seeing what changed between two reads is needed, the
  previous one or a summary has to be saved.
- **Task 19 (invalidation, retention, audit).** Add `connection.catalog_refreshed` to the
  list of audit actions if it is decided that reading the catalog is audited, and schedule the
  periodic read through the queue (today only by hand).
- **New connectors (15, 17, 18).** Each one that declares `catalog` is explored on its own, without
  a screen of its own. Files and API ones, which have no "schema", give one-level paths: they fall
  outside the groups and are listed all the same.
- **The agent.** The three routes are its own, with the same permissions.
- **Another change to the snapshot.** A version 2 of the document requires its conversion from 1 with its
  example (ADR 0005) and raising `CATALOG_*` if the caps change.

## How it is tested

- `catalog-search.test.ts` (17): accents and capitals, the order by closeness, all the words,
  columns and comments, regular expression characters, groups, pages without repeating or losing,
  caps and the speed of searching among a thousand resources.
- `catalog.test.ts` (23, with the real database and the in-memory source): reading and saving, that
  exploring opens no sessions (without installed connectors it is explored all the same), replacing the snapshot without
  leaving an old one in memory, the cap, canceling, the source's error that leaves the previous snapshot
  intact, `no_catalog`, deleting the connection, another space, permissions, the conversion of what
  the connector delivers (long names, empty paths, useless rows) and the **test of
  the thousand tables**: it is read once and, without the source, searched by name, by column and by several
  words and a group is walked by pages. And the leaked secret test for the read.
- `core`: the document (versions, extra keys, paths and types), its frozen schemas and the
  two examples, which run with the rule of ADR 0005.
- `catalog-client.test.ts` (8) and the list of `connection-boundary.test.ts`.
- `e2e/catalogo.spec.ts` (3 walks with the Postgres connector and a thousand tables in ten
  schemas): read, search by name, by several words and by column, open a table, group
  and pages to the end, that every request of the screen is a catalog route and that the
  read of the source is a single one; the same list through the API; without a session, 401; updating brings
  the new; and on a phone (375 px) without overflows.

## Changes from the review

Review of 2026-11-18, in another session. The task was built twice separately and the
review compared the two without knowing who did each. This one went in. The other saved the snapshot
the same, but sent the whole catalog on each visit (some 2.5 MB uncompressed for a thousand tables
of 30 columns) and rejected the whole snapshot at any resource that did not match its caps
(a path of more than 8 levels, a row count with decimals, an empty or very long name),
with a message that sent people to check the connection's data.

Measured in this one, with a thousand tables of 30 columns: the list weighs some 7 KB per page and the screen
shows the first 50 in less than a second, also on a phone with a processor four
times slower and a slow mobile network (1.6 Mb/s and 150 ms). Searching takes the typing wait
plus a round trip. The first request after reading, with the snapshot still outside
memory, takes some 50 ms on the server.

What was fixed, each with its test:

- **A source that does not answer left the session open.** When the deadline expired, the read
  answered `timeout`, but the session was only closed when the connector returned something; with one
  that does not look at the signal, never. Now it is closed as soon as the deadline expires or it is canceled, only once.
- **The deadline was reported as a query's** ("The query did not finish"). Now it says it is
  the catalog read; the class is still `timeout`.
- **A connector without catalog opened a session in the source** before answering `no_catalog`.
  Now the manifest is looked at first and the source is not touched.
- **A name with the null character, or cut at the cap right in the middle of an emoji, brought down the
  whole read** with an internal error: the database does not accept those texts in a JSON. Now
  they are replaced with the replacement character and the cut does not split a character in two.
- **Two resources with the same path** (the source repeats it, or two long names end up equal
  on cutting them) were both saved: they could not be told apart on opening them and the list repeated the
  key. Now the first is saved and the snapshot is marked as cut.
- **The type of a column without a source type was shown with its code in English**
  (`integer`). Now it comes from the language keys (the same as the editor's grid) and the
  response only accepts the ten common types.
- **Smoothness was left watched by the walk**: each list the screen receives weighs less
  than 16 KB, and on the slow phone the screen shows the list in less than 6 seconds and a
  search in less than 4 (today, less than one in both cases).

A precision to what was said above: a snapshot of a version newer than the app cannot be
explored (the route answers the `newer_version` error), but reading the catalog again does
replace it. It is accepted because the snapshot is a copy of the source that is rebuilt whole on reading, not
anyone's data.

Left open:

- The process's memory keeps up to eight built snapshots without looking at their size. With the cap of
  20,000 resources and 2,000 columns per resource, an enormous snapshot takes a lot. If such sources
  appear, a cap by weight is advisable.
- If the person leaves the screen while the catalog is being read, the read goes on to the
  end: the button does not cancel the request.
- What the source says in its names and comments is saved as is, the same as a query's
  rows: if someone writes a key in a table's comment, it comes out in the catalog.
  It is not a secret of the connection, but it is worth saying in the connector guide (task 20).
