# 0159. Saved pages: versions, publishing and references

Phase and task: F2 · 5

Date: 2026-11-26. Status: in main, not reviewed. F2 task 5.

## Context

The page document (ADR 0151) and widget contract (ADR 0157) left this task saving pages, checking at
publish what the document cannot see, and deciding what happens with uninstalled types. The F2 data
model requires `page` and `page_version`, "draft and published as in datasets".

## What was decided

**1. Two tables (migration 0038).** `page` (workspace, name, slug unique per workspace, folder,
published version) and `page_version` (number, schema version, document, declared datasets, author,
note). Versions are immutable: a trigger rejects `UPDATE`, direct `DELETE` and `TRUNCATE`, as for
`dataset_version`.

- **The draft is the latest version while unpublished** (proposal). Each save adds a version. Datasets
  also have per-user drafts; the F2 model lacks that table and its route list has no "save draft", so
  none was added.
- **The document is saved as received**, in its schema version with each widget at its type's version,
  and converted on read. Saving the converted form would tie storage to the types installed that day,
  and a faulty conversion would be frozen into an uncorrectable version. Reads deliver today's schema
  version; per-type option conversion is done by the viewer (`validatePageWidgets`, task 9).

**2. What is not saved and what is not published.**

| Failure                                                                                   | Save | Publish or go back |
| ----------------------------------------------------------------------------------------- | ---- | ------------------ |
| `validatePage` fails (structure or rules of the document, also an undeclared variable)    | No   | No                 |
| Widget type not installed, or another rule of the widget contract (`validatePageWidgets`) | Yes  | No                 |
| Broken reference to outside the document (`checkPageReferences`)                          | Yes  | No                 |

- "Every saved page validates" (the "Solid document" criterion). The rationale says broken references
  are saved as drafts: that applies to what `validatePage` cannot see, per ADR 0151 ("On saving"). An
  undeclared variable is a document rule: answered with its path and not saved.
- **Uninstalled types are saved**, the widget untouched: installing later lets that same version be
  published.
- Save and validate respond with what is missing to publish
  (`check: { publishable, problems, warnings }`).
- **Publish and rollback are one operation**, rechecking against current state within their transaction.
  Rolling back to a version whose dataset no longer exists is rejected.

**3. Checked references** (`apps/web/src/server/page-references.ts`, reasons in
`PAGE_REFERENCE_REASONS`): each declared dataset exists in the workspace with a published version;
against it, columns (inputs always; slots, sort, calculated fields, point, candidates and options when
the shape neither groups nor measures), parameters (nonexistent ones and missing mandatory ones without
defaults), `rangeParam` and each slot's column type; groups; `open_page`'s page, and variables passed to
it if it already has a published version; and the named comparison rule, which exists nowhere today.

- A published version without measured columns gives `dataset_not_measured`; a column duplicated at the
  source, `ambiguous_column`. Neither passes silently.
- Measure output types: count is `integer`; average, `decimal` (`float` if the column is); sum, min and
  max, the column's; ratio and share, `decimal`; running total, its field's.
- **Unpublished target pages' variables are not checked.** Requiring it would block publishing mutually
  linked pages, and their variables may change before publication.

**4. Two changes at once.** Save and publish lock the page row `for update`: numbers come out in order
and each publication records the version it actually replaced. Save requires `baseNumber`, the latest
version the saver saw; a newer one gives 409 `stale_page` (proposal). Publish also locks the declared
datasets `for share`, in id order: deleting or publishing one takes `for update` and queues. Tests
provoke it with a transaction holding the row and waiting for blocked sessions in `pg_stat_activity`.

Lock waits are bounded by the app pool's per-statement deadline (`getDb()`,
`DATABASE_QUERY_TIMEOUT_SECONDS`, 30 s by default; ADR 0088 and 0134): on expiry the operation fails,
the transaction rolls back and nothing changes.

**5. Who sees what.** `page.view` lists published pages and reads the published document; for
non-editors an unpublished page does not exist (404) and they do not receive the latest version number.
Drafts, versions, validate, save and publish require `page.edit`.

**Group visibility: deliberately absent.** The F2 model names it, but `can()` (approved contract,
ADR 0006) cannot enforce it and that ADR defers it to F3. No column or field: a page saying "only these
groups" yet shown to the whole workspace would be an access hole. Routes reject the field
(`unrecognized_keys`). No single-value column either: it protects nothing and F3 needs its migration
anyway, with a groups table. Decision agreed with the orchestrator (2026-11-26).

**6. "Where it is used".** A page uses a dataset if its published or latest version declares it. Old
versions don't count: rollback rechecks them. The provider receives the requester: a published use's
name and id need `page.view`, a latest-only use's need `page.edit`. Otherwise the use comes without name
or id, and deletion still asks confirmation.

**Problem paths.** References are checked on the document as received. Only if that passes and some
widget is converted is the converted page checked too; then paths are the converted one's. No mock type
changes references on conversion, so that second pass has no test of its own.

**7. Caps.** Page and version lists return up to 500. Saved versions are uncapped, like dataset ones.
Document-carrying route bodies admit `PAGE_MAX_BYTES` plus 16 KiB (the common cap, 1,000,000 bytes, is
below a valid page).

## Proposals: what the plan did not ask for

The draft as latest version, `baseNumber`, the slug requested at creation and the reasons
`dataset_not_measured`, `ambiguous_column`, `missing_parameter` and `unknown_target_variable`.

## For the tasks that follow

- **F3, visibility by groups.** Via ADR 0006: the page resource gains, mandatory, who gets in; the actor
  gains groups; `can`'s signature is unchanged. With its migration (page groups table), reaching
  everything serving page data: `listPages`, `getPage`, the data route and `pageDatasetUsages`.
- **Page routes in the rationale not done here:** editing the record (name, address, folder), duplicate,
  delete, export and import. Not in the task's done condition, and no other planned task names them. An
  export travels: it carries its schema version and conversion. Deletion must decide what happens to
  `open_page`s naming it.
- **Task 7 (comparison rules).** `loadFacts` returns empty `comparisonRules`: whoever stores rules reads
  them there.
- **Task 8 (data route).** Reads the published version. Publishing neither checks that a variable's type
  fits the parameter it feeds nor grants data access: each query runs with the viewer's access (ADR
  0032), and group `visibleWhen` is enforced server side. A dataset may change after publication: the
  data route returns that widget's error.
- **Task 9 (viewer).** `getPageDeps` (`server/page-api.ts`) builds an empty registry: until built from
  the installation, no page with widgets publishes. No slug lookup today; the list includes it.
- **Task 21 (editor).** Each save is an immutable version up to 1 MiB, never deleted. An editor cannot
  autosave every few seconds: if needed, add an overwritable draft, like datasets', in a new table.
- **Task 22 and F3.** Translate `PAGE_REFERENCE_REASONS` with es and en keys, with a comparing test.
- **F4, custom roles.** A dataset's schema-change notice joins its uses' names: under a role lacking
  `page.view` they arrive empty, so the text must say "a page".

## Note of 2026-11-26 (task 9)

`getPageDeps` now builds the registry from the installation; there is a viewer and slug lookup (ADR
0166).

## Note of 2026-11-26: comparison rules (task 7)

Since ADR 0162 rules are stored per workspace. In point 3 the named rule now exists, and calendar rules
have their dataset checked (`broken_comparison_calendar`); rules named by variable defaults too. Publish
also locks rules `for share` (point 4). In point 6 a page also uses its named rules' calendars.

## Note of 2026-11-26: column types

Since ADR 0177 publish also runs the shape engine over the published version's columns, with four more
reasons. In point 3, "Measure output types" no longer holds: the check computes no types, it uses the
engine's (ratio and share are `float`, not `decimal`). `PageFacts` also carries the workspace language
and zone.

Two things in points 2 and 4 also change. The check waits for a shapes pool thread and runs **outside
the transaction**: publish checks first and, with locks held, rereads what the page names, publishing
only if unchanged; if it keeps changing, 409 `page_references_changed`. A check that does not finish
leaves `review_incomplete`: saved, not published. If the pool is full or the thread does not start,
create and save still save with `review_incomplete` (point 2: saving is not refused for lack of
resources); validate and publish respond `rate_limited` or `internal` and change nothing. Comparison
against another period is also checked on publish (ADR 0177, "What is left unchecked").

## Note of 27-Nov-2026 (ADR 0183)

Since a page viewer runs its datasets through the page, declaring a dataset gives its data to viewers.
Create, save and publish (rollback included) require, besides `page.edit`, `query.edit` on each dataset
the version declares (`page_version.dataset_ids`, the column the engine reads). See ADR 0183, point 3.
