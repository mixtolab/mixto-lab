# 0159. Saved pages: versions, publishing and references

Date: 2026-11-26. Status: in main, not reviewed. F2 task 5.

## Context

The page document (ADR 0151) and the widget contract (ADR 0157) left to this task saving the page, checking
on publishing what the document cannot see and deciding what happens with a type that is not installed. The
F2 data model asks for `page` and `page_version`, "draft and published as in datasets".

## What was decided

**1. Two tables (migration 0038).** `page` (workspace, name, short address unique in the workspace, folder,
published version) and `page_version` (number, schema version, document, datasets it declares, author,
note). A version does not change: a trigger rejects `UPDATE`, direct `DELETE` and `TRUNCATE`, as in
`dataset_version`.

- **The draft is the latest version while it is not the published one** (proposal). Each save adds a
  version. Datasets also have one draft per person; the F2 model does not bring that table and its list of
  routes has no "save draft", so it was not added.
- **The document is saved as it arrived**, in its schema version and with each widget in the version of its
  type. It is converted on reading. Saving the converted one would tie what is saved to the types installed
  that day, and a conversion with a fault would stay written in a version that cannot be corrected.
  Reading delivers the document in today's schema version; the conversion of each type's options is done by
  the viewer (`validatePageWidgets`, task 9).

**2. What is not saved and what is not published.**

| Failure                                                                                   | Save | Publish or go back |
| ----------------------------------------------------------------------------------------- | ---- | ------------------ |
| `validatePage` fails (structure or rules of the document, also an undeclared variable)    | No   | No                 |
| Widget type not installed, or another rule of the widget contract (`validatePageWidgets`) | Yes  | No                 |
| Broken reference to outside the document (`checkPageReferences`)                          | Yes  | No                 |

- "Every saved page validates" (the "Solid document" criterion). The rationale says that a broken reference
  is saved as a draft: it holds for what `validatePage` cannot see, as ADR 0151 says ("On saving"). A
  variable the page names and does not declare is a rule of the document: it answers with its path and is
  not saved.
- **A type that is not installed is saved** and the widget is not touched: installing it later lets the same
  version be published.
- Saving and validating answer with the list of what is missing to publish
  (`check: { publishable, problems, warnings }`).
- **Publishing and going back are the same operation**, and check again against what exists today, inside
  their transaction. Going back to a version whose dataset no longer exists is rejected.

**3. References that are checked** (`apps/web/src/server/page-references.ts`, reasons in
`PAGE_REFERENCE_REASONS`): each declared dataset exists in the workspace and has a published version; against
that version, the columns (the input ones always; those of slots, sort, calculated fields, point, candidates
and options when the shape does not group or measure), the parameters (one that does not exist and a missing
mandatory one without a default value), `rangeParam` and the column type of each slot; the groups; the page
of `open_page`, and the variables passed to it if that page already has a published version; and the named
comparison rule, which today exists nowhere.

- A published version without measured columns gives `dataset_not_measured`; a column repeated in the
  source, `ambiguous_column`. Neither passes silently.
- The type that comes out of a measure: counting is `integer`; the average, `decimal` (`float` if the column
  is); sum, minimum and maximum, that of the column; ratio and share, `decimal`; running total, that of its
  field.
- **The variables of an unpublished target page are not checked.** Requiring it would prevent publishing two
  pages that link to each other, and their variables may change before they are published.

**4. Two changes at once.** Saving and publishing take the page row with `for update`: the numbers come out
in order and each publication records as previous the one it really replaced. Saving asks for `baseNumber`,
the number of the latest version whoever saves saw; if there is a newer one it answers 409 `stale_page`
(proposal). Publishing also takes the datasets the page declares with `for share`, in id order: deleting or
publishing one of them takes its row with `for update` and waits in line. The tests provoke it with a
transaction that holds the row and wait to see the stopped sessions in `pg_stat_activity`.

The wait for a lock is cut by the deadline of each statement of the app's pool (`getDb()`,
`DATABASE_QUERY_TIMEOUT_SECONDS`, 30 s by default; ADR 0088 and 0134): if it expires, the operation fails,
the transaction is undone and nothing changes.

**5. Who sees what.** `page.view` lists the published pages and reads the published document; for whoever
does not edit pages an unpublished one does not exist (404) and they do not receive the number of the latest
version. Drafts, versions, validating, saving and publishing ask for `page.edit`.

**Visibility by groups: not there, on purpose.** The F2 model names it, but `can()` (approved contract, ADR
0006) does not know how to enforce it and that ADR leaves it for F3. There is no column or field: a page that
said "only these groups" and was shown to the whole workspace would open an access. The routes reject the
field (`unrecognized_keys`). It was chosen not to create a single-value column: it protects nothing and F3
needs its migration all the same, with its table of groups. Decision consulted with the orchestrator
(2026-11-26).

**6. "Where it is used".** A page uses a dataset if its published version or its latest version declare it.
Old versions do not count: going back to one checks it again. The provider receives who asks: the name and id
of a published use ask for `page.view`, and those of one that is only in the latest version, `page.edit`.
Without that the use goes without name or id, and deleting still asks for confirmation.

**Problem paths.** References are checked on the document as it arrived. Only if it is fine and some widget
is converted is the converted page checked too; in that rare case the path is that of the converted one. No
pretend type changes references when converted, so that second round has no test of its own.

**7. Caps.** The lists of pages and versions deliver up to 500. Saved versions have no cap, like those of a
dataset. The body of the routes that bring a document admits `PAGE_MAX_BYTES` plus 16 KiB (the common cap is
1,000,000 bytes, less than a valid page).

## Proposals: what the plan did not ask for

The draft as latest version, `baseNumber`, the short address asked for on creating and the reasons
`dataset_not_measured`, `ambiguous_column`, `missing_parameter` and `unknown_target_variable`.

## For the tasks that follow

- **F3, visibility by groups.** By the way of ADR 0006: the page resource adds, as mandatory, who gets in;
  the actor adds their groups; the signature of `can` does not change. It goes with its migration (the table
  of groups of the page) and reaches everything that delivers something of a page: `listPages`, `getPage`,
  the data route and `pageDatasetUsages`.
- **Page routes the rationale lists and this task did not do:** changing the record (name, address, folder),
  duplicating, deleting, exporting and importing. The task did not ask for them in its done condition and no
  other task of the plan names them. Export is a document that travels: it carries its schema version and its
  conversion. On deleting it has to be decided what happens with the `open_page` that name it.
- **Task 7 (comparison rules).** `loadFacts` delivers `comparisonRules` empty: whoever saves the rules reads
  them there.
- **Task 8 (data route).** It reads the published version. Publishing does not check that the type of a
  variable fits that of the parameter it feeds, or give access to data: each query runs with the access of
  whoever views (ADR 0032), and `visibleWhen` by group is enforced on the server. A dataset may change after
  the page is published: the data route answers that widget's error.
- **Task 9 (viewer).** `getPageDeps` (`server/page-api.ts`) builds an empty registry: while it is not built
  from the installation, no page with widgets is published. Today there is no search by short address; the
  list brings it.
- **Task 21 (editor).** Each save is an immutable version of up to 1 MiB and they are not deleted. An editor
  cannot save by itself every few seconds: if it needs to, there goes a draft that is overwritten, like that
  of datasets, in a new table.
- **Task 22 and F3.** They translate `PAGE_REFERENCE_REASONS` with es and en keys, with a test that compares
  them.
- **F4, custom roles.** The schema change notice of a dataset joins the names of its uses: with a role
  without `page.view` they would arrive empty and the text will have to say "a page" instead.

## Note of 2026-11-26 (task 9)

`getPageDeps` now builds the registry from the installation and there is a viewer and a search by short
address (ADR 0166).

## Note of 2026-11-26: comparison rules (task 7)

Since ADR 0162 the rules are saved per workspace. In point 3, the named rule now exists, and if it is a
calendar one its dataset is checked (`broken_comparison_calendar`); the one named by the default value of a
variable is checked too. Publishing also takes the rules with `for share` (point 4). In point 6, a page also
uses the calendar of the rules it names.

## Note of 2026-11-26: column types

Since ADR 0177 publishing also runs the shape engine over the columns of the published version, with four
more reasons. In point 3, the paragraph "The type that comes out of a measure" no longer holds: the check
does not compute types, it uses those the engine delivers (a ratio and a share are `float`, not `decimal`).
`PageFacts` also brings the language and the zone of the workspace.

Two things of points 2 and 4 also change. The check waits for a thread of the shapes pool and runs **outside
the transaction**: publishing checks first and, with the locks taken, reads again what the page names and
only publishes if nothing changed; if it does not stop changing, it answers 409 `page_references_changed`. A
check that does not finish leaves `review_incomplete`: it is saved and not published. If the pool has no
place or the thread does not start, creating and saving save all the same with `review_incomplete` (point 2:
saving is not refused for lack of resources); validating and publishing answer `rate_limited` or `internal`
and change nothing. The comparison against another period is also checked on publishing (ADR 0177, "What is
left unchecked").

## Note of 27-Nov-2026 (ADR 0183)

Since whoever only views a page runs its datasets through it, declaring a dataset is giving its data to
whoever views it. Creating, saving and publishing (also going back to a version) ask, besides `page.edit`,
`query.edit` on each dataset the version declares (`page_version.dataset_ids`, the column the engine reads).
See ADR 0183, point 3.
