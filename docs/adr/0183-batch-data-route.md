# 0183. The batch data route

Phase and task: F2 · 8

Date: 2026-11-27. Status: accepted, reviewed. F2 task 8. It touches the engine
(`query-run.ts`) and the shape entry: it carries its own review. What is marked as a proposal was not
asked for by the plan.

## Context

The viewer (ADR 0166) asks for the data of all the widgets of a page in a single request
(`POST /api/w/[slug]/pages/[pageId]/data`) and draws each one as soon as its part arrives. The door
(`openPageData`, `servePageData`) was already there; what was missing was who serves it. The plan asks that ten
widgets asking for the same be one query and one request in the thread group (ADR 0175), also
with two instances of the app, that a widget that fails not bring down the others and that a person with a
heavy page not leave another without data.

On testing it with a person who only views pages, what was missing in the engine appeared: `runQuery`
authorized only with `query.edit` (ADR 0031, step 3, which already left noted "pages (F2) add
theirs with `page.view`"). Without that, whoever only looks received `forbidden` in each widget.

## What was decided

**1. One join by dataset and parameters, one call to the engine per join** (`server/page-data.ts`).
Widgets are joined by the dataset they name and the already resolved values of its parameters
(`canonical`, a text with the keys sorted). Each join is a call to `runShapedQuery`: one
query to the source (or one cache read) and a single request in the `ShapeRunner` with all its
shapes, with the requester as owner. Two widgets with the same shape ask for it once (the key of the
shape is also `canonical`).

**2. Between instances the result cache unites them, not a memory of its own.** Two equal
requests reach `runQuery` with the same key (ADR 0041): one wins the claim and goes to the source; the
other waits for what it leaves. Here there is no map of "what is in progress", which would hold only inside
one process. That is why the union between instances asks for the dataset cache to be on: without it each
request goes to the source, which is what whoever turns it off asks for. Within one request, the join unites
all the same, with cache or without it.

**3. Whoever only views the page runs its datasets through it** (`authorize` in `query-run.ts`).
`QueryRunRequest.page` names the published page from which it is viewed. With it, whoever does not have
`query.edit` is satisfied with `page.view` on that page if, at once:

- the target is the **published version** of a dataset (a draft also asks to be its editor in
  `resolveDataset`, so it is doubly closed);
- the **published version** of the page, in that workspace, declares the dataset
  (`page_version.dataset_ids`, the same column as "where a dataset is used"). What a
  draft of the page declares does not count.

The engine checks it in the same call: it does not take it from the caller. The person's row and column
access holds all the same (ADR 0032), and the source's message still goes only to whoever has
`query.edit` (`canSeeSource`, unchanged). The route always passes the page; whoever has `query.edit`
is still authorized as before.

_Note of 2026-12-29:_ by [ADR 0312](0312-a-comparison-is-calculated-like-the-figure.md), the published version also opens the calendar of the comparison
rules it names, and naming one asks for the same as declaring a dataset.

**Declaring a dataset on a page asks to be able to read it** (second round, `pages.ts`). With the
above, declaring a dataset is giving its data to whoever views the page: someone with `page.edit` and without
`query.edit` could build a page that declared any dataset of the workspace, publish it and read it
through it. That is why creating, saving and publishing (also going back to an old version) ask for `query.edit`
on each dataset the version declares, the same as the engine asks to run it. On saving, the
checked document is looked at; on publishing, the saved column `page_version.dataset_ids`, which is the
one the engine reads (a single function builds it, `declaredDatasetIds`). It is checked in the service,
inside its transaction and with the requester freshly read from the database: the interface decides nothing. The
permission declaration of the routes (`app/api/permisos.ts`) says it for publishing, `page.edit` and
`query.edit` together, because the version of its recipe declares a dataset. Today
no factory role has `page.edit` without `query.edit`; custom roles arrive in F4, and the
test builds one.

**If later that permission is taken from whoever published, the page keeps delivering what it published.**
The publication belongs to the page, not to whoever made it: whoever administers closes access by
unpublishing or changing the page, or with row and column access, which always holds for whoever
views. The other option, looking again when running at the permission of whoever published, would make a page
stop working for everyone when that person leaves the workspace, which is the common case, and besides
asks to know who published the version in force: `page` does not keep it (it is only in the audit, which is not
for deciding) and keeping it asks for a migration. With the factory roles, losing `query.edit` is
also losing `page.edit`, so that person can no longer publish anything again.

**4. The response by parts** (`route.ts`). NDJSON (`encodePart`), one line per widget as soon as its
join ends, in the order they end. While nothing comes out, an empty line every **15 s**: the
viewer cuts at 120 s without any byte (ADR 0166) and a query can wait its turn more than
that. Who cuts: the request signal (whoever leaves the page) and the `cancel` of the body cut
the queries and the threads; the interval is cleared on ending by any path.

**5. How many joins at once.** At most `QUERY_MAX_PER_PERSON` (6 by default): the same cap of
queries per person, so a page with many datasets does not reject itself by filling the queue
of its connection. Those waiting are at most the joins of the page (one per widget at most,
`PAGE_MAX_WIDGETS`), so that list has a cap.

_Note of 2026-12-29:_ by [ADR 0309](0309-the-datasets-of-a-page-wait-their-turn.md), the joins already
known not to fit together in memory are not asked for at once, and the one that does not fit waits its turn.

**6. A widget that fails does not bring down the others.** The error of a join (the source, the permission) belongs
to its widgets; that of a shape, to its widget. A widget draws all its shapes or none: if
an additional one fails, it comes out with an error whole (a missing totals row would deceive). `forbidden` comes out
as a part inside a 200 and stays in the security log.

**7. The format of each column** (ADR 0166, "Format (task 8)"). `runQuery` tells whoever
asks for it with `onColumnSettings` (not in its response; see "Changes from the review") the `format` and the
`decimals` of each column of the result that has them in the published version that ran, only of
the columns that come in the result (a hidden one is not named). `runShapedQuery` returns them
as `columnSettings`. The route passes them to each `WidgetColumn` when the column keeps the meaning
(`columnFormats`): the column itself (without grouping, in `groupBy` or in `keep`), its sum, average,
minimum or maximum, and the running total of one of those. A count, a share or a ratio no.

**8. The variables.** While task 10 was not there, the route rejected non-empty `variables`
(`variables_not_supported`) and shaped with the default values. Since the third round, with
task 10 in main, the route uses the view values and rejects the variable the page does not
declare or the value that does not fit, saying which: see ADR 0185. A relative date is resolved once,
with today's day in the zone of the workspace, and the same one travels to the shape and to the parameter.

**9. The period comparison is not delivered.** `WidgetData` (`packages/widgets/src/view.ts`) has
`main` and `extra` and no place for what is compared, and no installed type admits it: a shape with
`compare` comes out without a comparison. For it to arrive, that place has to be added to the widget contract
(sensitive path, `packages/widgets/src/`), `page-data.ts` has to call `runComparedQuery` (and be added
to `COMPARED_CALLERS` with its row and column test) and a widget has to draw it: it falls to the
first task that draws a comparison, 12 (indicators) or 14 (series and comparison).

**10. The refresh of what expired is authorized like the reading: through the page** (second round).
Whoever only views received what had expired through the page, but its refresh was asked without it: `enqueue`
authorized with `query.edit`, failed, and `unavailable` came out without a job; what had expired was never
refreshed. Now the engine, when it authorized through the page, passes the page to the refresh
(`RefreshInput.page`), `enqueue` uses it on checking (`checkRunRequest`) and saves it in the
sealed request, which goes up to **shape 5** (`QUERY_JOB_REQUEST_VERSION`; one of shape 4 is read without
a page, the most closed). On running, the queue gives it back to the engine, which checks again with
the page of that moment: if its published version no longer declares the dataset, the job ends
`forbidden` without going to the source or saving. An old instance does not take a job of shape 5
(it takes only the shapes it knows how to read, ADR 0034), so during a deployment with mixed instances
nothing is lost or misread: it waits for a new one. The long query route does not accept `page`:
only the refresh puts it.

**11. On a connection with a warning threshold (ADR 0090), publishing the page is the confirmation**
(second round). Whoever views a page has no way to confirm, and before their widgets came out with
an error. Now what runs through a published page that declares the dataset (`viaPage` in
`authorize`, also for whoever has `query.edit`) does not ask: it runs like the preheating and the
refresh (`unattended`), and is marked in the history (`readUnconfirmed`) and in the audit
(`query_run.read_unconfirmed`, with `origin: "page"` and the `pageId`), in the name of whoever looked. What
does not change: outside the page whoever executes still confirms, a page that does not declare the dataset
does not act as confirmation, and the cap of bytes read (`maxBytesRead`) still cuts: the threshold is a
warning, the cap is the limit.

The orchestrator also recommended that, if the cost changes a lot after publishing, the page
say so instead of failing. That does not come in here, and on purpose: to know that it "changed a lot"
it is necessary to save on publishing what was estimated (with which variable values, per dataset), and that
asks for a migration, which this task cannot add; and to say it there needs to be a place in the
viewer protocol and on screen. Meanwhile, each reading over the threshold stays in the
audit with its page, and the byte cap is still the brake. See "For the tasks that
follow".

## Assumptions, and what happens if they fail

- **The page is republished between the request opening and a join running.** The door checked the
  version on opening; the engine looks at the published one on running. If the new one no longer declares the dataset, that
  join comes out `forbidden` (it never delivers too much) and the next request receives the version `409`.
- **The thread group is shared by person** (ADR 0175, second and fourth round). The route
  adds no path that skips it: everything that shapes goes through `runShapedQuery`
  (`connection-boundary.test.ts` demands it). If two tabs of the same person ask at once, they are
  their own requests and take turns among themselves like any request of that person.

## How it is tested

`apps/web/src/server/page-data.test.ts` (19 tests since the second round; `pnpm --filter
@mixto/web exec vitest run src/server/page-data.test.ts`):

- ten widgets over one dataset: one query in the source and one request in the thread group (with
  four different shapes); with two instances at once, one query;
- a dataset and a shape that fail do not bring down the rest; the fast join comes out before the slow one;
- **two people through the thread group:** Ana opens a page of 24 heavy widgets over 100,000
  rows (two datasets, two requests, with the factory values of the small size: one thread); with the
  thread busy with her, Beto's small page comes out whole before Ana's;
- whoever only views: runs through the published page that declares the dataset; without a page, with one that does not
  declare it, with one that does not exist, with a malformed id, with the dataset draft, with what
  only a page draft declares or from another workspace, `forbidden`;
- row access holds through the route: Beto sees only the north;
- the format arrives in the column of the sum and not in that of the count;
- whoever loses the permission after opening the request receives `forbidden` in each widget, without
  a query to the source, and it is noted once per join (`registerDenied` is mandatory in the
  provider: no caller can leave a 403 without noting);
- **second round:** whoever edits pages and not queries (a custom role the test builds) does not
  create, save or publish a version that declares a dataset, not even going back to an old one, and
  nothing runs through that page; if `query.edit` is taken from whoever published, the page keeps
  delivering; on a connection with a threshold, whoever only views receives their data and the reading is marked
  with the page, and a page that does not declare the dataset does not act as confirmation; column
  access holds through the route (a sensitive one arrives empty and marked, a hidden one does not arrive and what
  names it comes out with an error, without any value of its own).

`apps/web/src/server/query-cache-stale.test.ts`, with the three adapters (Postgres, memory and
Redis): whoever only views receives what expired through the page, their refresh stays in the queue in their name and
the next reader receives it current; if before running the page is published without the dataset, the
job ends `forbidden`, without going to the source or saving. `query-jobs.test.ts`: shape 5 with
its page, 4 read without it, and 4 does not admit the field.

What gives red without each guard: with the request owner fixed for all (`"todos"` instead of
`actor.userId` in `query-shape.ts`), the test of two people and that of the request in the source fail;
without the `page.view` branch of the engine four fail (that of two people, which uses a reader, and three
of "whoever only views"); looking at any version of the page instead of the published one, that of the
draft fails. Second round: without `assertReadsDatasets` in `pages.ts`, that of whoever edits pages and
not queries fails; without `|| viaPage` in the threshold that of the connection with a threshold fails; without the page in
the refresh request the two of `query-cache-stale` fail in the three adapters (6), and without the
page in the request the queue runs, the first in all three (3).

The walks `visor-por-partes.spec.ts` and `visor-por-partes-telefono.spec.ts` (`apps/web/e2e/`, what is common in `visor-por-partes.ts`): a reader opens a
page with two datasets, one held in the source by a lock the test takes; the fast one is
drawn while the slow one keeps loading, in a single request, and the slow one appears on releasing the
lock. The barrier is the lock, not a wait.

## For the tasks that follow

- **Task 10 (variables):** done in the third round of this task (ADR 0185).
- **The comparison:** see point 9.
- **F4 (custom roles and per-object permissions):** point 3 asks for `query.edit` on each dataset on
  declaring it; when the permission is per object, that same call already asks about that dataset. What
  is left to decide there is what happens with already published pages when a dataset is closed to
  a group afterwards: today they keep delivering to whoever views them (with their row and column access).
- **Proposal (threshold, point 11):** save on publishing what each dataset of the page estimated
  with the default values, and have a part say "this reading costs much more than on publishing"
  when today's estimate passes it by a factor; it asks for a migration and a field in the
  viewer protocol.
- **Proposal:** the joins already ready come out in the order they end; if one day one wanted to
  prioritize what is on screen, the viewer already asks only for what is near (ADR 0166) and it would be enough to
  order `waiting` by the position of the first widget of each join.

## Changes from the review (27-Nov-2026)

Reviewed by: Opus, high effort. Review PR over `claude/f2-t8`.

- **Serious, fixed: `columnSettings` in the response of `runQuery` broke two paths that already
  worked.** `/queries/run` answers what `runQuery` returns with `runResultSchema`, which is
  strict: with a published dataset that has format or decimals in a column, the route threw
  `unrecognized_keys` on each execution (a 500 in the editor). The long query queue saved
  the field in the result and afterwards could not read it (`storedResultSchema`, also strict):
  `unreadable_result`. The PR assumed the schema discarded it. Now the setting does not go in
  `QueryRunResponse`: `runQuery` delivers it through `QueryRunRequest.onColumnSettings` (like
  `onAccess`), only on running the published version, and `runShapedQuery` returns it apart. The
  response of `runQuery` and the saved result stay as in main; nothing saved changes
  shape (this field did not reach main, so there are no files to convert).
- **The rule that catches it:** in `page-data.test.ts`, `SameKeys<QueryRunResponse, z.input<typeof
  runResultSchema>>` has to be `true`, or `pnpm typecheck` gives red: a new field in the
  engine response asks to be added to the route schema in the same change. The tests «con un
  dataset que tiene formato, la respuesta pasa por el esquema de `/queries/run`» (`page-data.test.ts`)
  and «el resultado de un dataset con formato en sus columnas se puede leer» (`query-jobs.test.ts`)
  give red with the code from before the review.
- **What the review left, fixed in the second round:** the escalation of whoever has
  `page.edit` and not `query.edit` (point 3); the refresh of what expired for whoever only views (point 10);
  the connection with a warning threshold (point 11); and the column test asked for by
  `connection-boundary.test.ts` for `page-data.ts`, which is now there.
