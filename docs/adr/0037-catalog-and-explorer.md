# 0037. Connection catalog and explorer

Phase and task: F1 · 7

Date: 2026-11-18. Status: the builder's proposal. Task 7 of F1. Anything marked as a proposal was not
requested.

The request: reading the catalog through the connector, a saved snapshot of the catalog and an explorer
with search on the connection screen. It is done when a source with a thousand tables can be explored
smoothly, with the same API routes the agent will use and working read-only on a phone.

## Decision

**Two stages: reading the source and exploring the snapshot.** Only
`POST connections/[id]/catalog/refresh` goes to the source: it opens a session with the vault
(`openConnectionSession`, the connector is wrapped), calls `introspect` with a resource cap and a
60-second deadline, and replaces the connection's snapshot. Everything else reads only the snapshot:
exploring costs no query, does not depend on the source being available and opens no sessions. Asking
for the snapshot of a connection that was never read answers `catalog: null`; it does not read it on its
own (a GET must not have that effect or that delay).

**Routes** (`/api/w/[slug]/connections/[id]/catalog...`, all require `connection.manage` and re-read the
person, like the other connection routes):

| Route                  | What it does                                                                                          |
| ---------------------- | ----------------------------------------------------------------------------------------------------- |
| `GET catalog`          | A page of the list, without columns: `q`, `group`, `offset`, `limit`. `null` if there is no snapshot. |
| `GET catalog/resource` | One resource with all its columns. The path goes in `path`, as a JSON list.                           |
| `POST catalog/refresh` | Reads the source and replaces the snapshot. Answers when and how many, without the list.              |

The list is paginated (50 by default, 200 at most) and carries no columns: each resource only says how
many it has. Columns are requested one resource at a time, when it is opened. That way a source with a
thousand tables does not send tens of thousands of columns on every search.

**The snapshot is a saved document** (`catalog-snapshot`, version 1, in `core`): resources with path,
class, comment, approximate rows, how many columns they really have and the columns (name, common type,
source type, whether it allows nulls); and whether the source had more resources than those saved. It
goes in the `catalog_snapshot` table (migration 0017): one per connection, deleted with it, with its
`read_at` and the person who read it. It is saved in a single jsonb column with `schemaVersion` and
opened with `catalogSnapshotDocument.parse`, so a future version is converted on read, or rejected with
`newer_version` without being overwritten (ADR 0005).

**Search is the server's** (`catalog-search.ts`, pure logic). A search is words separated by spaces; a
resource matches if each of them appears in its name, path, comment or some column name, ignoring case
and accents. The exact name comes first, then those starting with the word, then those containing it,
and last those matching by column or comment; within each group, by path. If it matched by a column, the
list says which (up to three). The "group" is the first level of the path (the schema, in a SQL
database): you can filter by it, and the response includes the groups with their counts for what matches
the search.

**To stay smooth**, the snapshot, once read, is kept built in process memory (one per connection, up to
eight), versioned by the read time with all its digits. Each request checks that version with a small
query that does not touch the document, and only if it changed does it read and validate the content
again. With two instances, each builds its own; a new read in one invalidates the other's on its next
request. With a thousand tables of eight columns, searching costs one pass over a thousand resources
(milliseconds).

**The screen** (`connections/[id]`, "Source catalog" section, only if the connector declares `catalog`):
a read button, search with a 250 ms wait after the last keystroke, a group selector, a list of 50 with
"Show more", each resource with its columns when opened, the date of the read, a warning if the snapshot
is truncated and every state (not read, reading, no results, error by class). It gets everything with
`callApi` from the routes above, and nothing else. On a phone the list is a single column with names
that wrap; nothing overflows.

## Proposals (not requested)

- **Search by column and comment**, not only by name, and filtering by group.
- **Pages of 50 with "Show more"** instead of a virtualized list: with search and grouping, nobody goes
  through a thousand rows by hand, and it avoids virtualization's height measuring.
- **The snapshot in process memory**, validated by the read time.
- **A single document** per connection (the previous snapshot is not kept): check whether history is
  needed once there is a schema change warning (task 14).
- **There is no audit row** for reading the catalog: it is a read, not a configuration change, and the
  closed list of audit actions belongs to task 19. It is recorded in the log (`catalog.refreshed`, with
  how many and how long it took).

## What it costs

- The connector contract does not allow asking for a part (ADR 0022): `introspect` returns everything up
  to a cap. The app's cap is 20,000 resources and 2,000 columns per resource; anything beyond it cannot
  be explored, and the screen says so. A source that large calls for adding a schema filter to the
  connector request (it changes the contract; the team decides).
- The first request after a new read validates the whole document (for a thousand tables, tens of
  milliseconds).
- Reading the catalog has no queue or concurrency limit: two people who ask at once do two reads, and
  the last to be saved wins.
- An editor without `connection.manage` cannot explore the catalog. When the dataset editor needs it for
  autocomplete, a read route with `query.edit` will have to be opened (task 13 or the one that follows);
  the snapshot is already ready for that.
- A source name longer than 300 characters is truncated on save.

## For the tasks that follow

- **Task 13 (editor).** Autocomplete can come from `GET catalog/resource` and from the list; today they
  require `connection.manage`. If the editor uses them with `query.edit`, add a route or open up the
  permission on the read routes (not on `refresh`). One way is `getCatalog` and `getCatalogResource`,
  which are already the service without a route.
- **Task 14 (schema change warning).** The snapshot saves each column's common type and source type;
  comparing it with a query's result is what that task needs. Today the previous snapshot is not kept:
  if you need to see what changed between two reads, the previous one or a summary has to be saved.
- **Task 19 (invalidation, retention, audit).** Add `connection.catalog_refreshed` to the list of audit
  actions if it is decided that reading the catalog is audited, and schedule the periodic read through
  the queue (today only by hand).
- **New connectors (15, 17, 18).** Each one that declares `catalog` can be explored on its own, without
  a screen of its own. File and API ones, which have no "schema", give single-level paths: they fall
  outside the groups and are listed all the same.
- **The agent.** The three routes are its own too, with the same permissions.
- **Another change to the snapshot.** A version 2 of the document requires its conversion from 1 with
  its example (ADR 0005), and raising `CATALOG_*` if the caps change.

## How it is tested

- `catalog-search.test.ts` (17): accents and case, ordering by closeness, all the words, columns and
  comments, regular expression characters, groups, pages without repeating or losing items, caps and the
  speed of searching a thousand resources.
- `catalog.test.ts` (23, with the real database and the in-memory source): reading and saving, that
  exploring opens no sessions (it can be explored even without installed connectors), replacing the
  snapshot without leaving an old one in memory, the cap, canceling, a source error that leaves the
  previous snapshot intact, `no_catalog`, deleting the connection, another space, permissions,
  conversion of what the connector delivers (long names, empty paths, useless rows) and the
  **thousand-tables test**: it is read once and, without the source, searched by name, by column and by
  several words, and a group is paged through. And the leaked secret test for the read.
- `core`: the document (versions, extra keys, paths and types), its frozen schemas and the two examples,
  which run under ADR 0005's rule.
- `catalog-client.test.ts` (8) and the list in `connection-boundary.test.ts`.
- `e2e/catalogo.spec.ts` (3 walkthroughs with the Postgres connector and a thousand tables across ten
  schemas): read, search by name, by several words and by column, open a table, group and page to the
  end, check that every request from the screen is a catalog route and that there is a single read of
  the source; the same list through the API; without a session, 401; refreshing brings in what is new;
  and on a phone (375 px) without overflow.

## Changes from the review

Review of 2026-11-18, in another session. The task was built twice separately, and the review compared
the two without knowing who made each. This one went in. The other saved the snapshot the same way, but
sent the whole catalog on every visit (some 2.5 MB uncompressed for a thousand tables of 30 columns) and
rejected the whole snapshot over any resource that did not fit its caps (a path of more than 8 levels, a
row count with decimals, an empty or very long name), with a message that sent people to check the
connection's data.

Measured in this one, with a thousand tables of 30 columns: the list weighs some 7 KB per page and the
screen shows the first 50 in under a second, also on a phone with a processor four times slower and a
slow mobile network (1.6 Mb/s and 150 ms). Searching takes the typing wait plus a round trip. The first
request after reading, with the snapshot still not in memory, takes some 50 ms on the server.

What was fixed, each with its test:

- **A source that does not answer left the session open.** When the deadline expired, the read answered
  `timeout`, but the session was only closed when the connector returned something; with one that
  ignores the signal, never. Now it is closed as soon as the deadline expires or it is canceled, only
  once.
- **The deadline was reported as a query's** ("The query did not finish"). Now it says it is the catalog
  read; the class is still `timeout`.
- **A connector without a catalog opened a session on the source** before answering `no_catalog`. Now
  the manifest is checked first and the source is not touched.
- **A name with the null character, or one cut at the cap right in the middle of an emoji, brought down
  the whole read** with an internal error: the database does not accept those texts in JSON. Now they
  are replaced with the replacement character, and truncation does not split a character in two.
- **Two resources with the same path** (the source repeats it, or two long names end up equal when
  truncated) were both saved: they could not be told apart when opened and the list repeated the key.
  Now the first is saved and the snapshot is marked as truncated.
- **The type of a column without a source type was shown as its English code** (`integer`). Now it comes
  from the language keys (the same ones as the editor grid), and the response only accepts the ten
  common types.
- **Smoothness is now guarded by the walkthrough**: each list the screen receives weighs less than 16
  KB, and on the slow phone the screen shows the list in under 6 seconds and a search in under 4 (today,
  under one in both cases).

A clarification to what was said above: a snapshot from a version newer than the app cannot be explored
(the route answers with the `newer_version` error), but reading the catalog again does replace it. This
is accepted because the snapshot is a copy of the source that is rebuilt whole on reading, not anyone's
data.

Left open:

- Process memory keeps up to eight built snapshots regardless of their size. With the cap of 20,000
  resources and 2,000 columns per resource, a huge snapshot takes up a lot. If such sources appear, a
  cap by size is advisable.
- If the person leaves the screen while the catalog is being read, the read carries on to the end: the
  button does not cancel the request.
- Whatever the source says in its names and comments is saved as is, the same as a query's rows: if
  someone writes a key in a table comment, it shows up in the catalog. It is not a connection secret,
  but it is worth saying in the connector guide (task 20).
