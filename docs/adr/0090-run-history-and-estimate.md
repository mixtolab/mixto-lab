# 0090. Run history and estimate before running

Date: 2026-11-21. Status: accepted, reviewed. Task 30 of F1 (N3). It touches sensitive
routes (`apps/web/src/server/query-run.ts`, which now also estimates and enforces the threshold,
`apps/web/src/server/connections.ts`, which saves it, and `packages/query/src/execute.ts`, where it
is checked) and carries its own review. It brings a migration (0031). What is marked as a proposal was not
asked for. The review changed where the threshold is enforced and what is delivered of the estimate
when there is a row filter: see "Changes from the review".

What was asked: a single route to list runs, with filters and by pages, used by the editor's
tab and the agent; deciding who sees the history's `error` field and whether it is trimmed (the doubt
left by the review of task 9, ADR 0031 and 0036); and estimating before running, without ever
running the query and without inventing a number when the source cannot estimate. It is finished
when runs are listed with filters through the same route the agent will use, the editor's tab
reads from there, and estimating warns of the cost before running on a source that charges.

**Team decision (21-Nov-2026) on "a source that charges":** a threshold in the connection, and above
the threshold one confirms. It is in "The connection's warning threshold", further below. It replaces what
this task had proposed (a warning only on request).

## Decision

### 1. The route: `GET /api/w/[slug]/queries/runs`

A single route. The service is `listQueryRuns` (`apps/web/src/server/query-history.ts`) and receives the
person's actor: the tab calls it through the route and the agent (F5) will do so with the actor of
whoever asks it, like everything else (ADR 0006).

- **Filters** (`lib/run-history-api.ts`, `runHistoryQuery`): `datasetId`, `connectionId`,
  `userId`, `status` (`succeeded`, `failed`, `cancelled`), `origin` (`editor`, `page`, `agent`,
  `prewarm`), `from` (included) and `to` (excluded), and `limit`. Dates are instants with their zone
  (`Z` or offset): without a zone one does not know which instant it is, and the product fixes none. The schema
  is strict: a name that does not exist is an error, it is not ignored, because a badly written filter
  would return more than was asked. `from` has to be before `to`.
- **Pages.** 25 at a time by default, up to 100. It is ordered by the database's time (`created_at`) and,
  at equal time, by `id`, from newest to oldest, with the same cursor `{ at, id }` with
  microseconds as the audit (ADR 0077): `next` is the cursor of the next page, or nothing if
  there are no more. `parseAuditCursor` and `encodeAuditCursor` from `@mixto/db` are reused, which know nothing
  of the audit (only of `{ at, id }`). A badly formed, cut, old or invented cursor is
  `validation_failed` with reason `invalid_cursor`; it never reaches SQL without being validated.
- **Without a migration.** The index `query_run_workspace_created_idx (workspace_id, created_at)` serves
  the order and the space; the tie-break by `id` is done by the database over rows of equal time. The
  filter by dataset has its partial index. The filters by person, status and origin are applied
  over that scan, and the 90-day retention (task 19) bounds the table.
- **Who sees what.** Without new permissions (the permission catalog is an approved contract):
  - `audit.view` ("view audit and usage") sees the runs of all people in the space.
  - `query.edit` sees their own.
  - Without either of the two, `forbidden`.
  - Whoever does not see others' and asks for the `userId` filter of another person receives `forbidden` with
    reason `history_other_people`, not an empty list: so "nobody ran" is not mistaken for "you
    cannot see it". Asking for the filter with one's own id is the same as not filtering.
  - Everything is bounded to the asker's space (`workspace_id`), and the actor of another space is
    `forbidden`.
  - The response brings `scope` (`all` or `own`) so the screen knows whether to offer "All
    people".
  - _Proposal:_ that `audit.view` open those of all people. If the team prefers a permission
    of its own ("view the history"), it is a change of the permissions contract (F4, custom roles).
- **What comes out.** A closed list of fields (`runHistoryItemDto`): who (their id, and their name
  only for whoever sees everyone's or for their own rows), origin, status, whether it came from the cache,
  connection, dataset and version (empty if deleted), duration, rows, cut, bytes of the result
  and bytes read, and the error. The fingerprint of the values (`params_hash`) does not come out, nor the text of the
  query (which is never saved), nor the saved `error` as is. It is what meets the "Secrets"
  criterion: a test runs a connector that repeats its secrets in its errors and searches for each
  piece in what four different people list.
- **The figures of what the source read, with a row restriction.** What a run
  read (`bytesRead`) is from before the row filter. To whoever today does not receive all the rows of the
  dataset of that run (their access decision is `filtered` or `none`) it would tell how much there is of
  what they do not see, and by choosing the values they run with they probe it. It is decided on reading, like the
  `error` field:
  - `bytesRead` is not delivered to them, whether the run is theirs or another person's.
  - Of another person's run `rowCount`, `resultBytes` or
    `truncatedBy` are not delivered either: they are the rows that other person received, which may be precisely those they
    do not see. Of their own, yes: it is what they themselves received.
  - Without a dataset (a loose query, or it was deleted) the connection decides: they are delivered to whoever today
    sees it whole. Without a connection it cannot be known, and they are delivered to nobody.
  - The row says so with `sizesWithheld`, and the screen says it does not show the rows instead of
    showing a zero.
  - The duration (`durationMs`) still comes out: it is a coarse hint, noted as minor.

### 2. The `error` field: who sees it and whether it is trimmed

The history saves, from a source failure, `{ errorClass, message, sourceMessage }`
(`toSourceErrorData`): `message` is the connector's fixed message, which by contract brings no names
or values; `sourceMessage` is the source's original, which may repeat a value of a row or
that of a parameter another person wrote (ADR 0031). The decision is made **on reading**, not only
on saving: a row written before a policy existed brings the whole message.

- **Anyone who lists sees it:** the app's code, the source's error class, the
  reason and the limit (`reason`, `limit`: short text of lowercase letters, numbers and underscore,
  the rest does not come out) and the connector's fixed message, without credentials (`scrub`).
- **Only whoever ran that run sees it:** the source's original message, and only if today
  they can edit queries and see the whole connection (`connectionAccess`: without a policy, or with one and
  full access). It is the same rule with which it was shown to them on running (`canSeeSource` in
  `runQuery`), taken now. If the connection was deleted, or it cannot be known, it is not shown.
  Whoever sees the audit sees the class and code of another person's run, not its message:
  otherwise they would never see the value of someone else's parameter (the history saves only its fingerprint
  on purpose).
- **It is trimmed** to 300 characters (without splitting a character), with a mark
  (`sourceMessageTruncated`). The source can send up to 4000 (`MAX_SOURCE_MESSAGE_LENGTH`) and the
  list brings up to 100 rows per page.
- **Nothing else of the saved `error` comes out:** neither the columns named by a policy that does not match
  (`access_policy_not_applicable`: they are configuration names, but not of the lister), nor
  anything extra it brings.

### 3. Estimate before running: `POST /api/w/[slug]/queries/estimate`

`estimateQuery` (`query-run.ts`) receives the same body as `queries/run` and does the same steps
1 to 4 (`query.edit` permission, data access, parameters, read-only filter). From there it goes out to the
source **only through `session.estimate`**: never through `execute` or `start`. For the engine and for the
source it is a dry run (`dryRun` in the warehouse; `explain` without running in Postgres).

- **Three different answers**, so as not to invent a number:
  - `unsupported`: the connector does not declare `estimate` (or its session does not bring it). The
    session is not opened.
  - `unknown`: it can estimate, but this time it reported neither bytes nor rows. It brings the cap and the threshold.
  - `estimated`: what it reported. A datum it did not report is empty. It brings the read cap that
    would hold on running (installation, connection and request: the request's lowers it, never
    raises it) and `overLimit`, which says that the estimated bytes exceed that cap. If they do, running would not
    go to the source: the engine rejects it first (ADR 0031, step 6). It also brings the connection's
    threshold (`confirmReadBytes`) and `overConfirm` (see below). `overLimit` and `overConfirm` are two
    different calculations: one cuts, the other asks to confirm.
- **Without price or currency.** The source reports bytes and rows; the product does not know how much it charges and does not
  fix a currency. The editor shows the bytes (in B, KB, MB, GB or TB depending on the size) and says that
  Mixto Lab does not know what the source charges.
- **With a policy in the way** `rows` is not returned: it is the count before the row filter.
- **With a row filter in the way the bytes are not returned either** (`withheld: true`,
  `bytesRead` empty). In a source that computes them from the plan (Postgres: rows times width) the
  bytes are that same count and change with the values: a person who does not see the rows of a
  client found out how many there were. `overLimit` and `overConfirm` are computed with what the
  source reported, and the cap against which `overLimit` is said is the installation's and the connection's,
  without what the request lowers: with the number hidden, lowering the cap little by little recovered it. The
  same holds on running (`runLimits` in `query-run.ts`): with a row filter, the request does not
  lower the cap of bytes read. It does lower the other limits.
- **An estimate is not a run:** it leaves no row in `query_run` (nor the attempt of free
  SQL rejected by data access: no row leaves the source, and a
  warning line stays in the log, `query.estimate.failed`, with the code and reason) and does not touch the
  cache. It leaves a `query.estimate` line in the log, without text or values.
- **It takes a slot in the connection** and is cut with the same deadline as a run, with the asker's
  signal. Otherwise, an editor could skip the cap of simultaneous queries of task 11
  by asking for estimates. The slot is always released (`finally`); the session too.
- **Errors** come out through `answerError`, as on running: the source's message only to whoever
  edits (and, with a policy, sees the whole connection); without a run number (`runId` empty): there is no
  run to point to. That is why `answerError` now accepts `runId: null`.

### 4. The screen

- **The "Runs" tab** goes from the session's list (in memory, lost on leaving) to the
  server's history, filtered by the dataset being edited: status, and "All people /
  Only mine" for whoever sees everyone's. 20 at a time, with "See more". It is asked for again when a
  run finishes. Failed runs show their reason through the same error keys
  as the editor's warning, and the source's message only if the route sent it.
- **Estimate on request.** The "Estimate cost" button next to "Run" stays (my decision, not
  asked for): it serves on any connector that estimates, whether or not the connection has a threshold, to look before
  deciding. It saves the draft (the source estimates the saved text), asks for the same values as
  running and shows what the source said, or that it cannot estimate, or that it did not report. If the
  result of the published version is already in the cache, the source is not read: the warning
  says so, because the estimate does not look at the cache. It goes away by itself if the text, the values,
  what runs or the connection change.
- **Confirming on running:** see the next section.
- All texts go through the language keys (`datasets.runs`, `datasets.estimate`, es and en).
  The colors come from the theme (`border-danger`, `text-danger`, `text-muted-foreground`).

## The connection's warning threshold (team decision, 21-Nov-2026)

"A source that charges per query" cannot be recognized by the connector: the manifest does not say
who charges, and `estimate` ("cost without running", ADR 0022) is also declared by free
sources (Postgres estimates with `explain`). Whether an account charges depends on its rate, not on the
connector. That is why the team decided that whoever administers the connection fixes it, and the connector contract
does not change.

- **Where it is saved:** `connection.query_confirm_read_mb` (migration `0031_connection_confirm_read`,
  new; a column that accepts null and its constraint `>= 1`). It is a number, not a document with a
  schema version: there is no conversion to write. Megabytes, like the other limits of the
  connection (`query_max_result_mb`); from 1 to 10,000,000 (10 TB). Empty: the connection does not ask
  to confirm. **It is not a limit**: with confirmation the query runs, and it does not go through
  `narrowLimits`. The read limit (`query_max_read_gb`) is still something else.
- **Who fixes it:** whoever can edit the connection (`connection.manage`), through the same
  `PATCH .../connections/[id]` and the same limits form of the connection screen
  (`queryLimits.confirmReadMb`), with its audit row before and after. An editor without
  `connection.manage` receives `forbidden`.
- **The engine enforces it, not the screen.** `runQuery` is the only path that goes to a
  source, and there the threshold is looked at, with the estimate that step 6 already makes on each run
  (`passReadConfirmation` in `packages/query/src/execute.ts`; in a source that launches jobs, the
  driver of `query-jobs.ts` calls it before launching its own). It holds the same for the screen, the
  agent and any call to `queries/run` or `queries/jobs`:
  - What is estimated does not reach the threshold (`bytesRead < umbral`): it runs.
  - It reaches it (`>=`, "from"), or the source estimates but did not report bytes (it cannot be known): **it does not
    run**. It answers 409 `conflict` with reason `read_confirmation_required` and, in the details,
    `estimatedBytesRead`, `confirmReadBytes` and `withheld`. It is neither a run nor a failure: it leaves
    no row in `query_run`, and a `query.run.confirmation_required` line stays in the log,
    without text or values.
  - To run it, the asker calls again with what they accepted: `confirmRead: { bytesRead }`,
    the number the rejection showed them (or `null` if there was no number). **What is accepted covers up to
    that number and no more.** If between the warning and the confirmation what is estimated grew (another person
    published another version, the source changed), the engine rejects again with the new number.
    Accepting without a number covers only the no-number case.
  - The source cannot estimate (it does not declare `estimate`): it runs directly, as before.
  - The estimate fails or takes long: it is the run that fails, with its error. Nothing runs
    silently, because there is no separate step that can fail unnoticed.
  - What comes from the cache does not read from the source and does not ask to confirm.
  - Without a threshold nothing changes: neither the walks nor Postgres.
- **With a row filter in the way** the rejection does not say the number (`withheld: true`,
  `estimatedBytesRead` empty), for the same reason as the estimate. That person accepts without a number
  (`bytesRead: null`), and no accepted number is compared: if it were compared, it would be a way of
  asking "is it more than so much?".
- **The queue.** The saved request of a long query carries what was accepted: it goes to shape 3
  (`QUERY_JOB_REQUEST_VERSION`), with its conversion and its test. Shapes 1 and 2 are read without
  confirmation, the most closed. The threshold is looked at on running, the same as by the direct path: without
  what was accepted, the long query ends `failed` with `read_confirmation_required` and does not
  run or launch a job in the source.
- **Who does not confirm: prewarming** (_proposal_, accepted by the orchestrator on
  21-Nov-2026; the team was told). `origin: "prewarm"` has no person in front of it: whoever
  administers configured it and it runs alone. If confirmation were required, a dataset prewarmed over a
  connection with a threshold would stop being prewarmed without anyone seeing it. It runs, and stays in view:
  the history row carries `read_unconfirmed` (a new column of `query_run`, in the same
  migration 0031) and there is an audit row `query_run.read_unconfirmed`, in the name of whoever
  turned on the prewarming, with the threshold and what was estimated. `editor`, `agent` and `page` do confirm;
  how whoever looks at a page is asked is decided by F2.
- **What the screen does.** It runs. If the engine answers `read_confirmation_required`, it shows
  what it said (what was estimated, the threshold) with "Run" and "Cancel". "Cancel" runs nothing.
  "Run" resends the request with what was accepted. The screen does not estimate on its own or keep
  whether the connection has a threshold: there is nothing of its own that can go stale. If the text, the
  values, what runs or the connection change, the pending confirmation is removed.

## Assumptions and what happens if they fail

- **What is compared with the threshold is what the source estimates.** A source may underestimate
  and not ask for confirmation for a read that later turns out large. Nothing is lost or
  corrupted, and the read cap still cuts; the warning is missing. It is the same assumption as
  "The estimate is worth what the source is worth", further below.
- **Confirming belongs to the caller.** The engine checks that the request brings what was accepted and that
  it is enough; it cannot know whether there was a person behind it. A client that sends a huge
  number from the start in `confirmRead` skips the warning, the same as a person who confirms without reading. That is why
  the screen only resends the number it showed, and the agent does not send `confirmRead` on its
  own. What really cuts is still the read cap.
- **A yes or no against the threshold remains.** With a row filter, the person does not receive the number,
  but does know whether their query reached the threshold or the cap, which whoever administers fixed and they
  cannot move. It is one fixed question per query, not a way of recovering the number: the cap of
  bytes is no longer lowered by the request when there is a row filter.
- **Whoever has `query.edit` can see their own runs of any dataset of the space.**
  Today a dataset has no visibility of its own: the access policy decides what data each
  person sees, not whether they see that the dataset exists. If F2 or F3 give datasets or
  pages a visibility of their own, `listQueryRuns` has to filter by it (see "For the tasks that follow"). If it is not
  done, the list would show runs of what the person no longer sees (code, duration, rows:
  never the data).
- **The database's time is only compared with itself.** The same assumptions and the same effect as
  ADR 0077: a long transaction can commit a row "older" than another already listed, and
  it appears on opening the list again; nothing is lost or repeated within a walk.
- **The filter by person, status or origin is applied over the scan by time.** With millions of
  runs of other people in a space, asking for "only mine" reads more rows than it
  returns. Retention bounds the table to 90 days; if the assumption fails, the list is slow, not
  wrong. An index `(workspace_id, user_id, created_at)` would be a new migration: it remains
  open.
- **The estimate is worth what the source is worth.** A source may underestimate. That is why on
  running the other three places where the byte cap is enforced (ADR 0035) remain: the
  connector's own dry run, the cap that travels to the source and what the source reports per batch.
  If the estimate falls short, running still does not exceed the cap.
- **The connector's fixed message brings no values.** It is what the contract asks (ADR 0022) and the
  conformance suite and the leaked-secret test watch it. If a connector broke it,
  it would come out in this list to whoever sees it; besides it goes through `scrub`, which hides credentials.
- **Trimming to 300 characters cuts the source's message.** Whoever needs it whole reads it by
  running again (the run's response brings up to 4000).

## What it costs

- The editor no longer shows the session's runs while they are written: it waits for them to
  finish and the list is asked for again. A run that failed before authorization (a
  value left unfilled, which the screen rejects by itself) was never on the server, and does not appear.
- Each person with `audit.view` sees the runs of the whole space, including those that
  tried free SQL over a connection with a policy and were rejected (ADR 0032): without text and
  without values.

## For the tasks that follow

- **Agent (F5a):** it calls `GET queries/runs` and `POST queries/estimate` with the actor of whoever
  asks; there is no separate path. The responses have a strict schema and stable codes
  (`history_other_people`, `invalid_cursor`, `invalid_fields`). Step 3 of the analyst ("estimate the
  cost") uses `estimate`: `unsupported` and `unknown` are said as they are, a cost is not invented.
- **F2 (pages):** a run with `origin: "page"` is run by whoever looks at the page (`page.view`,
  without `query.edit`) and today that person cannot list anything. Whoever gives a history screen to
  whoever looks at pages decides here what they see. And if a dataset or a page have a visibility of their own,
  `listQueryRuns` filters by it.
- **Agent (F5a):** it does not have to estimate first to meet the threshold: `runQuery` stops it with
  `read_confirmation_required`. It is up to it to show whoever asked what the rejection says and,
  if they accept, call again with `confirmRead`. It never sends `confirmRead` on its own.
- **F2 (pages):** `origin: "page"` also confirms. Whoever builds the pages decides how
  whoever looks at one is asked (or whether a page above the threshold is solved with cache or
  prewarming).
- **Price:** converting bytes into money needs a price per unit and an installation
  currency; it is configuration, not code.
- **Screen:** the route already filters by connection, origin and dates; the editor offers status and person.
  A history screen for the space (F4, "Operation center") uses them as they are.

## How it is tested

- `apps/web/src/server/query-history.test.ts` (30, with the real database; those of the review:
  the connection being removed, and the figures with a row restriction, own and of another
  person, without a dataset, without a connection, on removing the policy and end to end): who sees what (each
  permission, the rejection of asking for another person, another space, deleted connection or dataset);
  each filter; the walk of pages against the order the database says, with rows of the same time
  and different microseconds and several page sizes; the route's schema (what it rejects);
  the `error` field in each cell (who ran it, another person, with a policy, without a connection,
  trimming, closed list of fields, a value repeated by the source) and the leaked-secret
  test over the list.
- `apps/web/src/server/query-estimate.test.ts` (20): with the in-memory source that reports bytes
  and rows, that does not run (`activity.queries` stays at 0), without history or a slot taken afterwards;
  the cap; a connector that does not estimate (its session is not opened); one that did not report; the same permissions
  and the same access as running; the deadline, and that whoever stops waiting cuts at the source. And the
  threshold in the estimate: without a threshold it never says one has to confirm; with a threshold, below no, at
  the threshold and above yes; without bytes one cannot say it reaches it; removing it, that one connection's
  is not another's, and with a row filter, without delivering the number.
- `apps/web/src/server/query-estimate-postgres.test.ts` (7, against a real Postgres): that the
  estimate changes with the parameter's value, that whoever has a row filter does not receive the
  number or recover it by lowering the cap, neither on estimating nor on running, and what the planner
  evaluates on estimating (an immutable function that writes leaves nothing; one that is slow is cut
  at the deadline and stops running in the source).
- `apps/web/src/server/query-read-confirm.test.ts` (14): the threshold in the engine. A direct call
  above the threshold is rejected without running, without history and without a slot taken; the threshold
  set after opening the editor also rejects; what is accepted does not cover a larger estimate or
  a version published between the warning and the confirmation; without bytes; with a row filter;
  prewarming (through `runQuery` and through its task, `runPrewarm`: history and audit); the cache; and
  the body of the routes.
- `apps/web/src/server/query-jobs.test.ts`: the same through the queue, by the two paths (a source
  that launches jobs and one that runs whole), and shapes 2 and 3 of the saved request.
- `packages/query/src/execute.test.ts`: `passReadConfirmation` and step 6 of `executeQuery`.
- `apps/web/src/server/connections.test.ts`: the threshold is fixed, removed, stays in the audit,
  is not valid at 0 and only whoever administers connections changes it.
- `apps/web/e2e/umbral-de-lectura.spec.ts`: against a real Postgres with a table whose plan
  computes several megabytes: with a threshold, what is large stops and shows its cost; "Cancel" runs
  nothing; calling `queries/run` and `queries/jobs` directly does not either (the history stays
  empty); "Run" runs; what is small runs directly; without a threshold, what is large runs directly; and
  with the editor already open, setting the threshold stops the following run without reloading.
- `apps/web/src/components/datasets/datasets-ui.test.tsx` and
  `components/connections/query-limits-form.test.tsx`: the warnings of the estimate and of the
  confirmation (what the engine said, without a number, with a row filter) in es and en, that the client
  reads the rejection and resends what was accepted, the history and the threshold field.
- `apps/web/e2e/datasets.spec.ts`: against a real Postgres, estimating (with its `explain`) and the
  tab reading the history, with its status filter.

## Changes from the review (2026-11-21)

Another session reviewed the task from scratch, before it went into main, looking for failures. It found four
serious ones and fixed them, each with a test that fails without the fix. The fourth it had
classified as minor; the orchestrator raised it to serious, rightly: it is the same leak as the
second, through another door.

1. **The threshold confirmation lived only on the screen (serious).** `runQuery` did not look at the
   threshold: any call to `queries/run` or `queries/jobs` ran over it without confirming, and
   the agent would have had to remember to estimate first. It also failed without leaving the
   screen: the editor read on opening whether the connection had a threshold, so one set afterwards did not
   hold until reloading; and between the warning and "Run" another person could publish another version,
   which ran without being estimated again. It was a patch where the robust way fitted, and left the team's
   decision at the mercy of whoever called. Now the engine enforces it, as "The connection's
   warning threshold" says: with that same run's estimate, with what is accepted traveling in
   the request and covering only up to that number, and without leaving a row in the history when
   it rejects. The screen no longer estimates before running or keeps anything about the threshold
   (`confirmsRead` was removed): it reacts to the rejection.
   - The saved request of a long query went to shape 3, with its conversion.
   - `packages/query/src/execute.ts` is a sensitive route: the change there is `passReadConfirmation` and
     an option of `executeQuery` (`readConfirmation`); without the option, the engine does as before.
   - Migration 0031 was generated again in its place (it was not yet in main): it adds
     `query_run.read_unconfirmed`.
   - _Proposal, accepted by the orchestrator:_ prewarming does not confirm and is noted in the
     history and in the audit (new action `query_run.read_unconfirmed`).
2. **With a row filter, the estimate said how many rows there are of what the person does not see
   (serious).** The task hid `rows` "because it is the count before the filter", but delivered the
   bytes, which in Postgres are rows times width. Against a real Postgres, a person who only
   sees the north received 486,000 bytes for a southern client and 27,000 for another, and no row
   of either on running. Now, with a row filter, the estimate and the threshold rejection
   go without a number (`withheld`), and `overLimit` is not compared with a cap the person can
   move.
3. **Lowering `maxBytesRead` on running recovered that same number (serious).** With a row
   filter, `queries/run` with a requested cap of 100,000 bytes rejected the large southern client
   and let the small one pass: a yes-or-no question about what was estimated before the filter, and with some
   twenty, the whole number. The path is older than this task (step 6 of ADR 0031), but the
   new threshold made it cheaper: in a connection with a threshold, the branch that before ran and left its
   row in the history now answered `read_confirmation_required`, without running and without a trace.
   That is why it was closed here: with a row filter, what the request lowers of the cap of bytes read
   does not hold, not on running, not through the queue, not on estimating (`runLimits`). What is asked is validated the same,
   and for whoever sees all rows their cap still holds.

4. **The history delivered what the source read to whoever does not receive all rows (serious).**
   The history route is new in this task, and brought each run's `bytesRead`: the same
   number from before the filter that the estimate no longer delivers, now measured instead of estimated.
   Besides, to whoever sees everyone's runs it told how many rows another
   person received of a dataset of which they see only a part. Now those figures do not come out, as
   "The figures of what the source read" says, in section 1.
   - On fixing it a gap of fixes 2 and 3 appeared: they looked only at the `filtered` decision, and
     for whoever gets **no** row (`none`, a value is missing in an attribute) the engine
     still estimates and runs the query in the source. That person went on receiving the
     number through the estimate, through the threshold rejection and by lowering the cap. The four doors
     now use the same question, `rowsHeldBack` (`packages/query/src/execute.ts`): they do not receive
     all rows, because of a filter or because they receive none.

What was checked and held up:

- **The history.** Breaking by hand five rules (bounding to the space, "only mine", the source's
  message only to whoever ran it, seeing the whole connection, removing credentials), its tests fail.
  No filter or page was found that delivers anything of another space or another person. A
  connection being removed (`deleting_at`) does not open the source's message to whoever did not see it
  whole: it was left as a test.
- **Estimating does not run.** `explain` goes as a prepared statement (a single one), inside the
  read-only transaction and with a deadline. The planner does evaluate a function declared
  immutable with constant arguments: one that writes fails and leaves nothing, and one that is slow
  is cut at the deadline and stops running in the source (about 60 ms later). It is older than this
  task: step 6 already estimated on each run. In the warehouse it is a dry run (`dryRun`).
- **Migration 0031** runs on a table with rows, the schema does not drift from it, and the
  threshold rejects 0, negatives and what does not fit; through the route, besides, decimals, texts and more than
  10,000,000.
- **Texts and colors:** the es and en keys are the same, and the new components do not
  write texts or colors.

It remains open (not fixed here):

- Minor ones: the list is in the review PR and in the issue the orchestrator opens.

## Note of 27-Nov-2026 (ADR 0183)

What a published page that declares the dataset asks for does not ask about the warning threshold: publishing
the page counts as the confirmation of whoever published it, and whoever looks at it has no way to confirm.
It runs like prewarming and the refresh (`unattended`): it is marked in the history
(`readUnconfirmed`) and in the audit (`query_run.read_unconfirmed`, with `pageId`). The cap of
bytes read still cuts. Outside the page, whoever runs still confirms as here.
