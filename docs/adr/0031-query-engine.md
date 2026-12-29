# 0031. Query engine: the nine steps, limits, normalization and history

Date: 2026-11-18. Status: accepted, reviewed. It was reviewed on the same day by another session with the plan's
reviewer model ("Changes from the review"), and the fix passed its own review on
2026-11-19 ("Changes from the review of the fix"). Task 9 of F1. What is marked as a
proposal was not asked for.

What was asked: the engine that runs a query in nine steps (resolving, validating parameters,
authorizing, cache key, looking in cache, estimating, running with limits, normalizing, saving and
logging), with the installation's limits (rows, bytes read, time and result
size) that can be lowered and never raised, and the execution history. It is finished
when a loose query runs end to end through the API, with limits. Besides, from the
earlier reviews: `isCommonValue` before `literal` and before sending a value (ADR 0023), the
source's complete failure with `toSourceErrorData` in the history and in the log (ADR
0022), `OpenedConfig.secrets` to `guardConnector` and each server through `endpoint` (ADR 0024 and
0025, which `openConnectionSession` already meets).

## Decision

The engine is split in two, like the parser:

- **`@mixto/query`** (without database or network): the read-only filter (`read-only.ts`) and the
  execution with limits and the normalization (`execute.ts`). It receives an already open session and an
  already built query.
- **`apps/web/src/server/query-run.ts`**: the steps that read the database. Resolving, the context of
  whoever asks, authorizing, opening the session with the vault, the history and the log. It is used by the
  route `POST /api/w/[slug]/queries/run`.

### The nine steps

1. **Resolve.** A loose query brings in the request the connection, the text and the
   declarations of its parameters (checked with `datasetParameterSchema` and
   `checkDatasetDefinition` of task 12). A dataset brings its published version or the
   draft of whoever asks (`resolveDataset`, of task 12). The connection has to be of the
   space and its connector of the `sql` family.
2. **Validate parameters.** `prepareQuery` (task 8), with the context the server builds: the
   email of whoever asks, the names of their groups in the space, the time zone and the week
   start of the space, and the time. None of that comes in the request. Then, the read-only
   filter (below).
3. **Authorize.** It goes first of all, before reading anything: `query.edit` over the query (or the
   dataset). Today it is the only way of running; pages (F2) add theirs with
   `page.view`. What does not pass this step leaves no trace.
4. **Key.** The fingerprint of the values (`normalizedParameters`) and of the context variables
   the query uses (`usedContext`): HMAC-SHA256 with a key that comes from `AUTH_SECRET`.
   Signed so that nobody with the database can guess a value of few cases ("norte") from
   the history (proposal). Changing `AUTH_SECRET` changes the new fingerprints: it only affects
   grouping old executions with new ones.
5. **Cache.** It is task 10. Until then everything comes from the source: `origin: "source"`,
   `ageSeconds: null`.
6. **Estimate.** Only if the connector declares `estimate`. What goes over the limit of bytes
   read is not run.
7. **Run with limits.** See below.
8. **Normalize.** The connector already converts to the ten common types. The engine checks each
   column and each value with `isCommonValue`: a value without its single form is a fault of the
   connector (`internal`, reason `invalid_result`, without the value in the message).
9. **Save and log.** One row in `query_run` for each execution that passed
   authorization, whether it comes out well, fails or is canceled, and a line in the log (`query.run` or
   `query.run.failed`). If writing the history fails, whoever asked still receives their result
   and the failure remains in the log (proposal).

### The limits

Four, with their environment variable and their installation value, which is the ceiling:
`QUERY_MAX_ROWS` (100000 rows), `QUERY_TIMEOUT_SECONDS` (60), `QUERY_MAX_RESULT_MB` (50) and
`QUERY_MAX_READ_GB` (10). `narrowLimits(techo, ...)` takes the lower of each: what asks to
raise stays at the ceiling. Lowering them per connection and per dataset already goes in through there; where
that setting is saved is decided by the task that shows it on screen (proposal: 11, which also adds the
maximum of simultaneous queries per connection). Today the request lowers them, with `limits`
(proposal: the editor can ask for fewer rows for a preview).

The engine counts them even if the connector does not respect them:

- **Rows:** it asks for those of the limit plus one. If the extra one arrives, it cuts there: `truncated: true`,
  `truncatedBy: "rows"`.
- **Result size:** it counts the UTF-8 bytes of each row as it will go in the response. The one
  that does not fit cuts the result: `truncatedBy: "result_size"`. It does not travel to the connector.
- **Bytes read:** it is estimated before (step 6) and what the source reports after each
  batch is looked at. Going over is a source error `limit_exceeded`.
- **Time:** a single one to open the session, estimate, run and read. When it expires
  the call's signal is activated and the connector is no longer waited for, whether it answers or not. It is a source
  error `timeout`. The connector receives the time left in `timeoutMs`. A session that opens
  when the answer was already given closes on its own (`withinTime`).

Truncating is not an error: the result reports it (proposal: `truncatedBy` besides the
`truncated` agreed with the editor's thread). Going over time or bytes is, and the error says
which it was and how much it was: `details: { errorClass, limit: "time" | "bytes_read", max }`.

Closing the result and the session waits at most two seconds (`CLOSE_GRACE_MS`): a connector
that does not answer on closing does not stop the response (proposal).

Canceling goes before closing (the review of task 5 asked for it, ADR 0026): the engine stops
waiting for a call only when its signal was activated, by time or because whoever asked left, and
with that the connector asks the source to cut it. Only then does it close the result and the
session. Closing without canceling would end the call, but the source would go on with the query.

### Read-only, third layer

`assertReadOnly(esqueleto, dialecto)`: a single statement, which starts with `select`, `with` or
`values` (with parentheses before, if it wants) and without any of the words that make a read
write: `insert`, `update`, `delete`, `merge`, `upsert`, `into` and `lock` (proposal: the
list). The other commands that write (`drop`, `grant`) can only come in another statement, and
that is already rejected. A word stuck to `.`, `@`, `:` or `$` is a name, not a command
(`p.update`). A number does not make a name out of what it has stuck to it: `1into` and `1.into` are rejected.

A clause that takes row locks does not pass either: `for update`,
`for no key update`, `for share` and `for key share`, with or without `of <tabla>`, `nowait` or
`skip locked`. The first two fall because of `update`. The other two, because `share` is rejected
after `for` or `for key`, with nothing but spaces, comments or control characters in
between (there are sources that read a control character as a space); alone, `share` passes, because
it is a frequent column name ("participación"). `for` stuck to a number counts the same
(`1for share`, `1.for share`). A space outside ASCII (`\u00a0`) does not separate: it is part of a
name, as for the filter's other words and for Postgres (checked: `for\u00a0share`
runs as the name of a column). They are searched in the whole statement, also inside a
subquery or a `with`, and never inside a text, a quoted name or a comment. The
problem comes out as `write_word` with the word (`update` or `share`): a source that keeps the
locks in the row itself, like Postgres, writes on taking them (proposal: there is no separate
code, which would ask for its text in es and en in the editor).

It looks at the **skeleton** of the query (`PreparedQuery.skeleton`, proposal): the final text with
each value changed to `0` in a source without parameters, or with its marks in the others. That way a
value does not change what the filter sees or come out in its message. It reads it with all the variants of
quotes and comments the text activates, like the parser, and rejects if any finds a
problem: what one source reads as a comment another reads as a query (`/*! ... */`).

It is a net against mistakes, not the guarantee: a function that writes (`nextval`, a custom one)
passes. The guarantee is the credential, and the read-only session where the source has it.

With row locks it is the other way around: the filter is the defense that holds for all sources, and
the session is the second where it exists. The Postgres connector runs each query in a
read-only transaction (`begin read only`), and there Postgres rejects the four clauses: the
"solo lectura" test of `connector-postgres/src/postgres.test.ts` checks it with a
credential that can write, also inside a subquery and a `with`, and the source
answers `permission`. The materialization store, where files are queried (ADR 0040),
also opens each query with `begin read only`, and its test already checks `for update`. The
warehouse has no read-only session (ADR 0035): there is no second defense in the session there.

### Errors and who sees what

- Validation: 400 `validation_failed` with `reason` (`invalid_template`, `invalid_parameters`,
  `invalid_declarations`, `not_read_only`, `invalid_limits`, `not_a_query_source`,
  `unknown_connector`).
- Source: 424 `source_error` with `errorClass`, and `limit` and `max` if it was a limit of the engine.
- Every error of an authorized execution carries its `runId`.
- The source's original message goes in `details.sourceError` (`toSourceErrorData`) only if
  whoever asks can edit the query (`can`). Today it is always so; with pages it will not be.
- Canceling (whoever asked cut the connection): 409 `conflict` with `reason: "cancelled"`, which nobody
  reads; in the history it remains as `cancelled`.

### The history: `query_run` (migration 0011)

Who (`user_id`), from where (`origin`: `editor`, `page`, `agent`, `prewarm`), what
(`connection_id`, and `dataset_id` with `dataset_version`, empty if a draft ran), the fingerprint
(`params_hash`), state (`succeeded`, `failed`, `cancelled`), `from_cache`, `duration_ms`,
`row_count`, `truncated_by`, `result_bytes`, `bytes_read`, and of the error its code, its class and the
complete error (`error`, jsonb). Never the values or the rows. The connection and the dataset are left
empty if they are deleted (the history is not lost, and keeps the number of the version that ran)
and are only noted when it is known they are of the space. It is deleted with the space. The 90-day retention is task 19.

### The route

`POST /api/w/[slug]/queries/run`, agreed with the editor's thread (task 13). Two bodies:
`{ connectionId, text, parameters, params, limits? }` (loose) or
`{ datasetId, source: "draft" | "published", params, limits? }`. Response
`{ runId, columns: [{ name, type }], rows, truncated, truncatedBy, origin, ageSeconds,
durationMs }`, with rows by position and each value in its common form. `durationMs` counts
the whole request, not only the source. It uses what is common to routes (`handleApi`, `readBody` with its
1 MB cap, and `respond` with a strict output schema: the response carries nothing else).

### The dataset editor

The review of task 13 asked for it, for when the route existed:

- Each reason of the engine has its text in es and en (`ERROR_KEYS` of `lib/dataset-client.ts`).
  A source error is said by its class (`source_syntax`, `source_timeout`...) or by the
  engine's limit that cut (`limit_time`, `limit_bytes_read`).
- Below the notice go the details the engine sends (`RunFailureList`): the line and the
  column of each problem of the text, the parameter that fails and why, what the
  read-only filter found, the cap that was passed and the source's original message (which only
  reaches whoever edits). Never a value: the engine does not send them. A code the screen does not
  know comes out as "there is a problem", with its place.
- Running "the published version" asks for and uses the parameters of that version (they are read once per
  version), not the draft's.

### A parameter without a place that gives it a type (open, for the team)

The review of task 5 left it: in Postgres, a value that is not compared with a column or
with a literal (`{{a}} < {{b}}`, `select {{n}}`) arrives as text, and 10 and 9 are compared as
texts. Without reading the SQL the engine does not know when a parameter is in that place. Today whoever
writes the query puts the conversion (`{{n}}::int`), which the parser and the filter accept
(there is a test).

Proposal, which touches the connector's contract (ADR 0022) and so the team decides it: that the
dialect declare how a mark with its type is written for each common type that is not text
(in Postgres, `$1::bigint`, `$1::numeric`, `$1::date`, `$1::boolean`, `$1::timestamptz`), and
that the engine write it always for those types. Text stays without a type, so as not to break the
comparison with columns like `uuid`. What it costs: a number declared decimal against an
integer column makes the source convert the column, and there it does not use its index.

## Proposals (they were not asked for)

- The fingerprint signed with a server key, and not a plain hash.
- `truncatedBy`, and `limit` and `max` in a limit's error.
- `limits` in the request, only to lower.
- The skeleton and the filter's list of words; rejecting if any reading finds something.
- Authorizing before resolving, and not noting what does not pass authorization.
- Not losing the result if writing the history fails.
- Waiting at most two seconds on closing.
- 409 for cancellation.
- Saving the per-connection limits setting in task 11.
- In the editor, at most eight lines of detail under the notice, and the rest counted.

## What it costs

- The filter rejects more than it should: `--delete` without a space is a comment in some sources and not in others;
  with a space it passes. A column called `lock` or `into` has to be quoted or qualified. A
  column called `share` right after `for` (`substring(x from 1 for share)`), too
  (`t.share` or `"share"`).
- A very long text with many signs that change the reading is rejected as `too_complex`.
- The whole result stays in memory until answering; the size cap bounds it.

## For the tasks that follow

- **10 (cache):** the key starts from the fingerprint (`paramsHash` uses the same stable form) plus the
  dataset and its version. `origin` and `ageSeconds` are already in the response; `from_cache` in the
  history.
- **11 (queue and concurrency):** `executeQuery` already receives the signal of whoever asks. The per-connection
  limits setting goes into `narrowLimits`.
- **13 (editor):** done here (above). It remains open: taking the editor's cursor to the line
  and column of the problem.
- **19 (retention):** delete from `query_run` what is older than 90 days by `created_at` (it has
  an index with the space).
- **F2 (pages):** add authorization with `page.view` and do not send `sourceError` to whoever
  only looks.

## How it is tested

- `packages/query`: `read-only.test.ts` (42 since another change, with each row lock
  clause) and `execute.test.ts` (35), with the fake SQL source
  and with sessions made by hand that deliver too much, do not answer, report bytes,
  return values without their form or note that the cut arrives before the close.
- `apps/web/src/server/query-run.test.ts` (20), with the real database: the query end to
  end, the fingerprint, the server's context, a source without parameters, each limit, what
  is rejected, a published dataset and a draft, canceling, a session that takes long to open, and the
  leaked secret test with `createLeakyConnector` (the engine is in the list of
  `connection-boundary.test.ts`).
- `apps/web/e2e/consultas.spec.ts`: through the API of the built app, against Postgres with the
  real connector and an account that only reads: rows truncated by the request and by the
  installation's ceiling, time, size, a rejected write, a source error with its
  message, and the history.
- `apps/web/e2e/datasets.spec.ts` now really runs from the editor, against the same
  kind of source (`e2e/fuente.ts`): the draft with the default value, an unclosed block
  with its line and column, a column that does not exist with the source's message, and the published
  version with its own parameter.
- `lib/dataset-client.test.ts` and `components/datasets/datasets-ui.test.tsx`: reading the details
  of each rejection and showing them in both languages.

## Changes from the review (2026-11-18)

Another session reviewed the engine from scratch, against the condition of done and ADRs 0022, 0026,
0029 and 0030. The tests and the repository's seven checks passed. The walk of the
condition of done (`e2e/consultas.spec.ts`) was run again and passes: the loose query
runs end to end through the API, with the four limits. Besides, 25 requests built to break it were sent
through the API (without a session, identifiers that are not, bodies with extra
keys, results with values without a common form, a row larger than the cap); all
answered what they should. What follows was found by attacking; each fix was left with its test.

- **A dataset that had already been run could not be deleted.** `query_run` required that a row
  with a version number have its dataset. On deleting the dataset the database leaves that column empty,
  the rule failed and the whole delete was rolled back with an internal error. It happened to any
  published dataset someone had run once. Now the rule only asks that the number
  be from 1: the row is left without a dataset and keeps the version that ran. Migration 0011 was
  fixed in place, because it is not in `main` yet.
- **The read-only filter let through a word that writes stuck to a number.**
  `select 1into copia` and `select 1.into copia` passed: the filter read `1into` as a name and
  took the dot of `1.` for that of `tabla.columna`. There are sources that read there the number and
  then the word, and create the table. Postgres accepts it up to version 14; the connector's
  read-only session would have stopped it all the same, but the filter is the layer that does not depend
  on the source. Now a word that starts with a digit or with `$` and ends in a word
  that writes is rejected, and the dot after a number does not make a name out of what follows.
- **A result the connector delivered late was left unclosed.** If the time expired
  while the connector was opening the result, the engine stopped waiting for it and nobody called its
  `close`, which the contract always asks for (ADR 0022). Now it is closed when it arrives, without waiting for it,
  the same as the session that opens late.

Noted, without change:

- **Sources that separate statements without a semicolon.** The filter assumes a second
  statement needs `;`. In sources where a space is enough, `select 1 drop table t` passes.
  No connector of today is like that. Proposal of the review: the connector of such a source
  declares it in its dialect, and the filter adds for it the commands that open a statement
  (`drop`, `create`, `alter`, `exec`...). It touches the connector's contract (ADR 0022) and goes in the
  guide of task 20.
- **`for share` passes the filter**, unlike `for update`. It takes read locks.
  `share` is not added to the list because it is a frequent column name ("participación"); the
  read-only session and the credential stop it (checked against Postgres: it answers
  `permission`). It no longer passes: the fix (2026-11-19) rejects `share` after `for` or
  `for key`, without adding it alone to the list. See "Read-only, third layer".
- **The source's original message can repeat a value** ("no es un número: norte"). It goes
  complete to the history and to the log because ADR 0022 asks for it, and to the response only for
  whoever edits. It is the only way by which a value can be left saved; whoever gives permission
  to see the history (task 19) has to know it.
- **The source's functions that change something pass**, as the decision says. It was checked
  with `set_config`: it runs, and leaves nothing because each query opens and closes its session.

## Fix (2026-11-19)

What changed in this ADR: row locks in "Read-only, third layer" (the filter, and the
Postgres session as second defense, checked with its test), its cost in "What it costs"
and the "Noted, without change" bullet that said `for share` passed.

Proposals (they were not asked for):

- Rejecting `share` only after `for` or `for key`, and not alone.
- That the problem come out as `write_word` and not with a code of its own.

For the tasks that follow:

- **A new connector** whose source takes locks with another way of writing (a table
  hint next to the name, for example) adds those words to the filter with its test, and says in its
  ADR whether its session is read-only and whether that session rejects the locks.
- **The materialization store:** its test of what is rejected today only checks
  `for update`. Adding the other three clauses is left for when another change goes in, which changes that
  same test.

## Changes from the review of the fix (2026-11-19)

Another session reviewed, from scratch (Fable 5.2, high effort). It found no serious findings, so
the code did not change: this section notes what was checked and what remains as minor.

What was checked, with runs of its own:

- **The filter against a real Postgres (16.16).** Twelve reads with a lock were taken and
  deformed at random (comments, nested comments, texts with `$$`, `E'...'`, backslashes,
  quoted names, stuck numbers, spaces outside ASCII, control characters,
  parameter marks): 480,000 queries, 120,000 of them with backslashes as
  escape (`standard_conforming_strings = off`). The database read a lock in 19,570 (it answers
  "cannot be done in a read-only transaction") and the filter rejected all of them.
- **What separates two words for Postgres.** Each character of the Unicode basic plane was put
  as separator in six places of the clause (`for▯share`, `for▯update`, `for key▯share`,
  before `for`, after a number and before `nowait`). Postgres 16.16 only separates with
  tab, line feed, form feed, carriage return and space; the filter counts them
  all. A space outside ASCII is for Postgres part of a name, as the decision says.
- **The loose cases:** after `limit` and `offset`, between parentheses, in a union, with
  a table function, with `values`, with `table`, with nested comments and with texts of `$$`
  or `E'...'` before the clause. In all those where Postgres reads a lock, the filter
  rejects.
- **The second defense.** The Postgres connector's session is read-only through two layers: the
  connection is opened with `default_transaction_read_only=on` and each query goes in `begin read only`.
  The "solo lectura" test still passes if only one of the two is removed (tried by removing each
  one) and fails if both are removed: what rejects the locks is the session, not the lack of
  permissions of the credential. In the warehouse, the dry run that goes before each query only lets
  a `SELECT` pass; nothing could be tested there against a server.
- **The hour that does not exist (ADR 0041).** The expiry was compared with a calculation done separately,
  which reads each zone's offset by another way: the 418 time zones the machine knows,
  each clock change from 2023 to 2034, the days around and the edge hours. They are
  315,242 cases, 13,932 of them inside a jump (of 30, 60 and 120 minutes) and 18,123 of an
  hour that repeats: none different. Another run, of eleven zones between 2005 and 2036, covered
  besides the whole day a zone skipped. Cases looked at one by one: a jump at midnight (the
  clock goes from 24:00 to 01:00, and 00:30 and 00:00 expire at 01:00), the southern
  hemisphere (02:30 expires at 03:00 in September and in October), a jump from 02:45 to 03:45 and one
  of two hours. The package's tests pass the same with the machine set to five different time
  zones.
- **Two clock changes in two days**, what the calculation assumes does not happen. It could not be provoked
  with real zones: between 1900 and 2038 none of the 418 has two changes less than 62
  hours apart. With a fake clock (six ways of putting two changes between twenty minutes and a day
  apart), every hour that does not exist gave the first instant at which the clock skips it, without hanging.
  With three changes in two hours, an hour that does exist can expire in an earlier jump: it is the
  failure the PR declares, and it loses nothing.
- **What the PR asserts.** The eleven new tests (five of the filter, six of the hour jump)
  fail with main's code and pass with the fix. `pnpm typecheck` passes without the copied type.

Minor ones, without fixing here (they go to an issue):

- **Extra rejections that were not noted.** In a dialect with `pivot` or `unpivot`, a column
  called `share` (`pivot(sum(v) for share in (...))`) is rejected even if that source has no
  locks: it has to be quoted. And `for share` inside a text or a comment is rejected when
  not all readings see it as text or comment: `$$ for share $$`, a comment with `#`,
  a nested comment (`/* /* */ for share */`) or a text that follows another ending in a
  backslash. It is the same cost `delete` already had (checked: it is rejected in those same
  four forms), but "What it costs" does not say it. It brushes the letter of the condition of done
  ("it accepts those words in texts and comments"); it stays as minor because this fix
  did not bring it: it is how the filter has read since task 9, with all the variants at once.
- **The second defense's test does not distinguish its two layers** (see above).
- **The materialization store.** "Fix" says that adding the other three
  clauses to its test waits for another change. Another change is already in main: it can be done.
- **Other versions of Postgres.** The comparison ran only against 16, which rejects
  `1for share` on its own. The filter rejects it all the same, for sources that read the number and
  then the word, and has its test; it was not checked against a server that reads it so.
- **The problem's text.** It comes out "it has a word that writes: share", which does not say that the
  problem is the lock.
- **A space outside ASCII** is still part of a name for the whole filter (it was already in
  "What remains open" of the PR). It has to be looked at with each new SQL connector.
- **The control characters from U+0080 to U+009F** do not separate, although the decision says
  "control characters": the filter reads them as part of a word, and for Postgres they do not
  separate either (checked).
- **The hour that repeats, with two clock changes in two days** (only with the fake clock):
  the calculation gives only one of the two times. It is from before this fix.

## Change of task 26 (ADR 0066, 2026-11-20)

Two things this ADR left for the team were closed in
[ADR 0066](0066-second-round-of-the-connector-contract.md):

- **"A parameter without a place that gives it a type".** The dialect declares what each type is called in its
  source (`parameterTypes`) and the engine writes the mark with it: `CAST($1 AS bigint)`. In Postgres
  and in the store it is no longer necessary to write `{{n}}::int`. What it costs is in 0066.
- **"Sources that separate statements without a semicolon".** The dialect declares it
  (`statementSeparator`) and, for those sources, the filter also rejects the words that open
  a statement.

And one that changed: the warehouse now declares `read_only_session`, because the capability admits that the
source classify each statement. There is a second defense in the session there.

## Note of 26-Nov-2026 (ADR 0176)

A loose query's declarations are now checked with `queryParameterSchema` and
`checkQueryParameters`: the parameter as the engine reads it, without the range's column that
version 3 of `dataset-definition` adds. What is checked is the same as before.

## Note of 27-Nov-2026 (ADR 0183)

Step 3 adds the authorization of pages: with `QueryRunRequest.page`, for whoever does not have
`query.edit`, `page.view` over the page is enough, if its published version declares the dataset and
what runs is the published version of that dataset. The source's message still goes only to
whoever has `query.edit`. That closes what was noted for F2 in "For the tasks that follow".
