# 0031. Query engine: the nine steps, limits, normalization and history

Phase and task: F1 · 9

Date: 2026-11-18. Status: accepted, reviewed. It was reviewed on the same day by another session with
the plan's reviewer model ("Changes from the review"), and the fix passed its own review on 2026-11-19
("Changes from the review of the fix"). Task 9 of F1. Anything marked as a proposal was not requested.

The request: the engine that runs a query in nine steps (resolve, validate parameters, authorize, cache
key, look in the cache, estimate, run with limits, normalize, save and log), with the installation's
limits (rows, bytes read, time and result size), which can be lowered and never raised, and the
execution history. It is done when an ad hoc query runs end to end through the API, with limits. Also,
from earlier reviews: `isCommonValue` before `literal` and before sending a value (ADR 0023), the
source's full failure with `toSourceErrorData` in the history and the log (ADR 0022),
`OpenedConfig.secrets` to `guardConnector` and every server through `endpoint` (ADR 0024 and 0025, which
`openConnectionSession` already meets).

## Decision

The engine is split in two, like the parser:

- **`@mixto/query`** (no database or network): the read-only filter (`read-only.ts`) and execution with
  limits plus normalization (`execute.ts`). It receives an already open session and an already built
  query.
- **`apps/web/src/server/query-run.ts`**: the steps that read the database. Resolving, the requester's
  context, authorizing, opening the session with the vault, the history and the log. It is used by the
  route `POST /api/w/[slug]/queries/run`.

### The nine steps

1. **Resolve.** An ad hoc query carries in the request the connection, the text and the declarations of
   its parameters (checked with `datasetParameterSchema` and `checkDatasetDefinition` from task 12). A
   dataset provides its published version or the requester's draft (`resolveDataset`, from task 12). The
   connection has to belong to the space and its connector to the `sql` family.
2. **Validate parameters.** `prepareQuery` (task 8), with the context the server builds: the requester's
   email, the names of their groups in the space, the space's time zone and week start, and the time.
   None of that comes in the request. Then, the read-only filter (below).
3. **Authorize.** It goes before everything, before reading anything: `query.edit` on the query (or the
   dataset). Today it is the only way to run; pages (F2) add their own with `page.view`. Whatever does
   not pass this step leaves no trace.
4. **Key.** The fingerprint of the values (`normalizedParameters`) and of the context variables the
   query uses (`usedContext`): HMAC-SHA256 with a key derived from `AUTH_SECRET`. Signed so that nobody
   with the database can guess a value with few possible cases ("norte") from the history (proposal).
   Changing `AUTH_SECRET` changes new fingerprints: it only affects grouping old executions with new
   ones.
5. **Cache.** That is task 10. Until then everything comes from the source: `origin: "source"`,
   `ageSeconds: null`.
6. **Estimate.** Only if the connector declares `estimate`. Anything over the bytes-read limit is not
   run.
7. **Run with limits.** See below.
8. **Normalize.** The connector already converts to the ten common types. The engine checks each column
   and value with `isCommonValue`: a value not in its single form is a connector fault (`internal`,
   reason `invalid_result`, without the value in the message).
9. **Save and log.** One row in `query_run` for every execution that passed authorization, whether it
   succeeds, fails or is canceled, and a line in the log (`query.run` or `query.run.failed`). If writing
   the history fails, the requester still gets their result and the failure is logged (proposal).

### The limits

Four, each with its environment variable and its installation value, which is the ceiling:
`QUERY_MAX_ROWS` (100000 rows), `QUERY_TIMEOUT_SECONDS` (60), `QUERY_MAX_RESULT_MB` (50) and
`QUERY_MAX_READ_GB` (10). `narrowLimits(techo, ...)` takes the lower of each: a request to raise one
stays at the ceiling. Lowering them per connection and per dataset already goes through there; where
that setting is saved is decided by the task that shows it on screen (proposal: 11, which also adds the
maximum of simultaneous queries per connection). Today the request lowers them, with `limits` (proposal:
the editor can ask for fewer rows for a preview).

The engine counts them even if the connector does not respect them:

- **Rows:** it asks for the limit plus one. If the extra one arrives, it cuts there: `truncated: true`,
  `truncatedBy: "rows"`.
- **Result size:** it counts the UTF-8 bytes of each row as it will go in the response. The first one
  that does not fit truncates the result: `truncatedBy: "result_size"`. It does not travel to the
  connector.
- **Bytes read:** estimated beforehand (step 6), and what the source reports after each batch is
  checked. Going over is a source error `limit_exceeded`.
- **Time:** a single budget to open the session, estimate, run and read. When it expires, the call's
  signal fires and the connector is no longer waited for, whether it answers or not. It is a source
  error `timeout`. The connector receives the time left in `timeoutMs`. A session that opens after the
  response has been given is closed automatically (`withinTime`).

Truncating is not an error: the result reports it (proposal: `truncatedBy` in addition to the
`truncated` agreed with the editor's thread). Going over time or bytes is, and the error says which it
was and how much it was: `details: { errorClass, limit: "time" | "bytes_read", max }`.

Closing the result and the session waits at most two seconds (`CLOSE_GRACE_MS`): a connector that does
not answer the close does not hold up the response (proposal).

Canceling comes before closing (the review of task 5 asked for this, ADR 0026): the engine stops waiting
for a call only when its signal fired, because of time or because the requester left, and the connector
then asks the source to stop it. Only then does it close the result and the session. Closing without
canceling would end the call, but the source would carry on with the query.

### Read-only, third layer

`assertReadOnly(esqueleto, dialecto)`: a single statement, starting with `select`, `with` or `values`
(optionally preceded by parentheses) and containing none of the words that turn a read into a write:
`insert`, `update`, `delete`, `merge`, `upsert`, `into` and `lock` (proposal: the list). The other
writing commands (`drop`, `grant`) can only appear in another statement, and that is already rejected. A
word attached to `.`, `@`, `:` or `$` is a name, not a command (`p.update`). A number does not turn what
is attached to it into a name: `1into` and `1.into` are rejected.

A row-locking clause does not pass either: `for update`, `for no key update`, `for share` and
`for key share`, with or without `of <tabla>`, `nowait` or `skip locked`. The first two fail because of
`update`. For the other two, `share` is rejected after `for` or `for key`, with nothing but spaces,
comments or control characters in between (some sources read a control character as a space); on its
own, `share` passes, because it is a common column name ("participación"). `for` attached to a number
counts the same (`1for share`, `1.for share`). A non-ASCII space (`\u00a0`) does not separate: it is
part of a name, for the filter's other words and for Postgres (checked: `for\u00a0share` runs as a
column name). They are searched for in the whole statement, including inside a subquery or a `with`, and
never inside a string, a quoted name or a comment. The problem comes out as `write_word` with the word
(`update` or `share`): a source that keeps locks in the row itself, like Postgres, writes when taking
them (proposal: there is no separate code, which would need its own text in es and en in the editor).

It looks at the query's **skeleton** (`PreparedQuery.skeleton`, proposal): the final text with each
value replaced by `0` in a source without parameters, or with its placeholders otherwise. That way a
value does not change what the filter sees or appear in its message. It reads it with every variant of
quotes and comments the text triggers, like the parser, and rejects it if any of them finds a problem:
what one source reads as a comment another reads as query (`/*! ... */`).

It is a safety net against mistakes, not the guarantee: a function that writes (`nextval`, a custom one)
passes. The guarantee is the credential, and the read-only session where the source has one.

For row locks it is the other way around: the filter is the defense that holds for every source, and the
session is the second one where it exists. The Postgres connector runs each query in a read-only
transaction (`begin read only`), and there Postgres rejects all four clauses: the "solo lectura" test in
`connector-postgres/src/postgres.test.ts` checks it with a credential that can write, also inside a
subquery and a `with`, and the source answers `permission`. The materialization store, where files are
queried (ADR 0040), also opens each query with `begin read only`, and its test already checks
`for update`. The warehouse has no read-only session (ADR 0035): there is no second defense in the
session there.

### Errors and who sees what

- Validation: 400 `validation_failed` with `reason` (`invalid_template`, `invalid_parameters`,
  `invalid_declarations`, `not_read_only`, `invalid_limits`, `not_a_query_source`, `unknown_connector`).
- Source: 424 `source_error` with `errorClass`, and `limit` and `max` if it was an engine limit.
- Every error from an authorized execution carries its `runId`.
- The source's original message goes in `details.sourceError` (`toSourceErrorData`) only if the
  requester can edit the query (`can`). Today that is always the case; with pages it will not be.
- Canceling (the requester cut the connection): 409 `conflict` with `reason: "cancelled"`, which nobody
  reads; in the history it is recorded as `cancelled`.

### The history: `query_run` (migration 0011)

Who (`user_id`), from where (`origin`: `editor`, `page`, `agent`, `prewarm`), what (`connection_id`, and
`dataset_id` with `dataset_version`, empty if a draft ran), the fingerprint (`params_hash`), status
(`succeeded`, `failed`, `cancelled`), `from_cache`, `duration_ms`, `row_count`, `truncated_by`,
`result_bytes`, `bytes_read`, and for an error its code, class and full error (`error`, jsonb). Never
the values or the rows. The connection and the dataset are left empty if they are deleted (the history
is not lost, and keeps the version number that ran) and are only recorded once known to belong to the
space. It is deleted with the space. The 90-day retention is task 19.

### The route

`POST /api/w/[slug]/queries/run`, agreed with the editor's thread (task 13). Two bodies:
`{ connectionId, text, parameters, params, limits? }` (ad hoc) or
`{ datasetId, source: "draft" | "published", params, limits? }`. Response
`{ runId, columns: [{ name, type }], rows, truncated, truncatedBy, origin, ageSeconds, durationMs }`,
with rows by position and each value in its common form. `durationMs` counts the whole request, not just
the source. It uses the shared route code (`handleApi`, `readBody` with its 1 MB cap, and `respond` with
a strict output schema: the response carries nothing else).

### The dataset editor

The review of task 13 asked for this, for once the route existed:

- Each of the engine's reasons has its text in es and en (`ERROR_KEYS` in `lib/dataset-client.ts`). A
  source error is described by its class (`source_syntax`, `source_timeout`...) or by the engine limit
  that cut it off (`limit_time`, `limit_bytes_read`).
- Below the notice go the details the engine sends (`RunFailureList`): the line and column of each
  problem in the text, the parameter that fails and why, what the read-only filter found, the cap that
  was exceeded and the source's original message (which only reaches editors). Never a value: the engine
  does not send them. A code the screen does not know comes out as "there is a problem", with its
  location.
- Running "the published version" requests and uses that version's parameters (they are read once per
  version), not the draft's.

### A parameter with no context that gives it a type (open, for the team)

The review of task 5 left this: in Postgres, a value that is not compared with a column or a literal
(`{{a}} < {{b}}`, `select {{n}}`) arrives as text, and 10 and 9 are compared as strings. Without parsing
the SQL, the engine does not know when a parameter is in such a position. Today the query's author
writes the conversion (`{{n}}::int`), which the parser and the filter accept (there is a test).

Proposal, which touches the connector contract (ADR 0022) and so is the team's decision: have the
dialect declare how a typed placeholder is written for each common type that is not text (in Postgres,
`$1::bigint`, `$1::numeric`, `$1::date`, `$1::boolean`, `$1::timestamptz`), and have the engine always
write it for those types. Text stays untyped, so as not to break comparisons with columns such as
`uuid`. The cost: a number declared decimal compared with an integer column makes the source convert the
column, and it then does not use its index.

## Proposals (they were not asked for)

- The fingerprint signed with a server key, not a plain hash.
- `truncatedBy`, and `limit` and `max` in a limit error.
- `limits` in the request, only for lowering.
- The skeleton and the filter's word list; rejecting if any reading finds something.
- Authorizing before resolving, and not recording what fails authorization.
- Not losing the result if writing the history fails.
- Waiting at most two seconds on close.
- 409 for cancellation.
- Saving the per-connection limit settings in task 11.
- In the editor, at most eight lines of detail under the notice, and the rest counted.

## What it costs

- The filter rejects more than it should: `--delete` without a space is a comment in some sources and
  not in others; with a space it passes. A column named `lock` or `into` has to be quoted or qualified.
  So does a column named `share` right after `for` (`substring(x from 1 for share)`), as `t.share` or
  `"share"`.
- A very long text with many marks that change the reading is rejected as `too_complex`.
- The whole result stays in memory until the response; the size cap bounds it.

## For the tasks that follow

- **10 (cache):** the key starts from the fingerprint (`paramsHash` uses the same stable form) plus the
  dataset and its version. `origin` and `ageSeconds` are already in the response; `from_cache` in the
  history.
- **11 (queue and concurrency):** `executeQuery` already receives the requester's signal. The
  per-connection limit setting goes into `narrowLimits`.
- **13 (editor):** done here (above). Still open: moving the editor's cursor to the problem's line and
  column.
- **19 (retention):** delete from `query_run` anything older than 90 days by `created_at` (it has an
  index with the space).
- **F2 (pages):** add authorization with `page.view` and do not send `sourceError` to people who only
  view.

## How it is tested

- `packages/query`: `read-only.test.ts` (42 since a later change, with each row-lock clause) and
  `execute.test.ts` (35), with the fake SQL source and with hand-made sessions that deliver too much, do
  not answer, report bytes, return values not in their form or record that the cancellation arrives
  before the close.
- `apps/web/src/server/query-run.test.ts` (20), with the real database: the query end to end, the
  fingerprint, the server context, a source without parameters, each limit, what is rejected, a
  published dataset and a draft, canceling, a session that is slow to open, and the leaked-secret test
  with `createLeakyConnector` (the engine is on the list in `connection-boundary.test.ts`).
- `apps/web/e2e/consultas.spec.ts`: through the API of the built app, against Postgres with the real
  connector and a read-only account: rows truncated by the request and by the installation ceiling,
  time, size, a rejected write, a source error with its message, and the history.
- `apps/web/e2e/datasets.spec.ts` now really runs from the editor, against the same kind of source
  (`e2e/fuente.ts`): the draft with the default value, an unclosed block with its line and column, a
  nonexistent column with the source's message, and the published version with its own parameter.
- `lib/dataset-client.test.ts` and `components/datasets/datasets-ui.test.tsx`: reading the details of
  each rejection and showing them in both languages.

## Changes from the review (2026-11-18)

Another session reviewed the engine from scratch, against the done condition and ADRs 0022, 0026, 0029
and 0030. The tests and the repository's seven checks passed. The done-condition walkthrough
(`e2e/consultas.spec.ts`) was run again and passes: the ad hoc query runs end to end through the API,
with all four limits. Also, 25 requests built to break it were sent through the API (no session,
malformed identifiers, bodies with extra keys, results with values in no common form, a row larger than
the cap); all answered as they should. What follows was found by attacking; each fix got a test.

- **A dataset that had already been run could not be deleted.** `query_run` required that a row with a
  version number have its dataset. When the dataset is deleted the database empties that column, the
  rule failed and the whole delete was rolled back with an internal error. This happened to any
  published dataset someone had run once. Now the rule only requires the number to be at least 1: the
  row is left without a dataset and keeps the version that ran. Migration 0011 was fixed in place,
  because it was not in `main` yet.
- **The read-only filter let through a writing word attached to a number.** `select 1into copia` and
  `select 1.into copia` passed: the filter read `1into` as a name and took the dot of `1.` for the one
  in `tabla.columna`. Some sources read the number there and then the word, and create the table.
  Postgres accepts it up to version 14; the connector's read-only session would have stopped it anyway,
  but the filter is the layer that does not depend on the source. Now a word starting with a digit or
  `$` and ending in a writing word is rejected, and a dot after a number does not turn what follows into
  a name.
- **A result the connector delivered late was never closed.** If time ran out while the connector was
  opening the result, the engine stopped waiting for it and nobody called its `close`, which the
  contract always requires (ADR 0022). Now it is closed when it arrives, without waiting for it, like a
  session that opens late.

Noted, without change:

- **Sources that separate statements without a semicolon.** The filter assumes a second statement needs
  `;`. In sources where a space is enough, `select 1 drop table t` passes. No connector today is like
  that. Proposal of the review: the connector for such a source declares it in its dialect, and the
  filter adds, for it, the commands that open a statement (`drop`, `create`, `alter`, `exec`...). It
  touches the connector contract (ADR 0022) and goes in the guide of task 20.
- **`for share` passes the filter**, unlike `for update`. It takes read locks. `share` is not added to
  the list because it is a common column name ("participación"); the read-only session and the
  credential stop it (checked against Postgres: it answers `permission`). It no longer passes: the fix
  (2026-11-19) rejects `share` after `for` or `for key`, without adding it on its own to the list. See
  "Read-only, third layer".
- **The source's original message can repeat a value** ("no es un número: norte"). It goes in full to
  the history and the log because ADR 0022 asks for it, and to the response only for editors. It is the
  only way a value can end up saved; whoever grants permission to see the history (task 19) has to know
  this.
- **Source functions that change something pass**, as the decision says. It was checked with
  `set_config`: it runs, and leaves nothing behind because each query opens and closes its own session.

## Fix (2026-11-19)

What changed in this ADR: row locks in "Read-only, third layer" (the filter, and the Postgres session as
second defense, checked by its test), its cost in "What it costs" and the "Noted, without change" bullet
that said `for share` passed.

Proposals (not requested):

- Rejecting `share` only after `for` or `for key`, not on its own.
- Having the problem come out as `write_word` rather than with a code of its own.

For the tasks that follow:

- **A new connector** whose source takes locks with another syntax (a table hint next to the name, for
  example) adds those words to the filter with its test, and says in its ADR whether its session is
  read-only and whether that session rejects the locks.
- **The materialization store:** its test of what is rejected today only checks `for update`. Adding the
  other three clauses is left for when another change touches that same test.

## Changes from the review of the fix (2026-11-19)

Another session reviewed it from scratch (Fable 5.2, high effort). It found nothing serious, so the code
did not change: this section records what was checked and what remains as minor.

What was checked, with its own runs:

- **The filter against a real Postgres (16.16).** Twelve locking reads were deformed at random
  (comments, nested comments, `$$` strings, `E'...'`, backslashes, quoted names, attached numbers,
  non-ASCII spaces, control characters, parameter placeholders): 480,000 queries, 120,000 of them with
  backslash as an escape (`standard_conforming_strings = off`). The database read a lock in 19,570 (it
  answers "cannot be done in a read-only transaction") and the filter rejected all of them.
- **What separates two words for Postgres.** Each character of the Unicode Basic Multilingual Plane was
  put as a separator in six places of the clause (`for▯share`, `for▯update`, `for key▯share`, before
  `for`, after a number and before `nowait`). Postgres 16.16 only separates on tab, line feed, form
  feed, carriage return and space; the filter counts them all. A non-ASCII space is, for Postgres, part
  of a name, as the decision says.
- **Edge cases:** after `limit` and `offset`, between parentheses, in a union, with a table function,
  with `values`, with `table`, with nested comments and with `$$` or `E'...'` strings before the clause.
  In all those where Postgres reads a lock, the filter rejects.
- **The second defense.** The Postgres connector's session is read-only through two layers: the
  connection is opened with `default_transaction_read_only=on` and each query goes in `begin read only`.
  The "solo lectura" test still passes if only one of the two is removed (tried removing each one) and
  fails if both are: what rejects the locks is the session, not a lack of permissions on the credential.
  In the warehouse, the dry run before each query only lets a `SELECT` through; nothing could be tested
  there against a server.
- **The nonexistent hour (ADR 0041).** Expiry was compared with a separate calculation that reads each
  zone's offset another way: the 418 time zones the machine knows, every clock change from 2023 to 2034,
  the surrounding days and the edge hours. That is 315,242 cases, 13,932 of them inside a jump (of 30,
  60 and 120 minutes) and 18,123 in a repeated hour: none differed. Another run, over eleven zones
  between 2005 and 2036, also covered the whole day one zone skipped. Cases looked at one by one: a jump
  at midnight (the clock goes from 24:00 to 01:00, and 00:30 and 00:00 expire at 01:00), the southern
  hemisphere (02:30 expires at 03:00 in September and in October), a jump from 02:45 to 03:45 and a
  two-hour one. The package's tests pass alike with the machine set to five different time zones.
- **Two clock changes within two days**, which the calculation assumes never happens. It could not be
  provoked with real zones: between 1900 and 2038 none of the 418 has two changes less than 62 hours
  apart. With a fake clock (six ways of placing two changes between twenty minutes and a day apart),
  every nonexistent hour gave the first instant at which the clock skips it, without hanging. With three
  changes in two hours, an hour that does exist can expire at an earlier jump: it is the flaw the PR
  declares, and nothing is lost.
- **What the PR claims.** The eleven new tests (five for the filter, six for the hour jump) fail with
  main's code and pass with the fix. `pnpm typecheck` passes without the copied type.

Minor ones, not fixed here (they go to an issue):

- **Extra rejections that had not been noted.** In a dialect with `pivot` or `unpivot`, a column named
  `share` (`pivot(sum(v) for share in (...))`) is rejected even if that source has no locks: it has to
  be quoted. And `for share` inside a string or a comment is rejected when not all readings see it as
  string or comment: `$$ for share $$`, a comment with `#`, a nested comment (`/* /* */ for share */`)
  or a string that follows another ending in a backslash. It is the same cost `delete` already had
  (checked: it is rejected in those same four forms), but "What it costs" does not say so. It touches
  the letter of the done condition ("it accepts those words in strings and comments"); it stays minor
  because this fix did not introduce it: it is how the filter has read since task 9, with all variants
  at once.
- **The second defense's test does not distinguish its two layers** (see above).
- **The materialization store.** "Fix" says that adding the other three clauses to its test waits for
  another change. That other change is already in main: it can be done.
- **Other Postgres versions.** The comparison ran only against 16, which rejects `1for share` by itself.
  The filter rejects it anyway, for sources that read the number and then the word, and has its test; it
  was not checked against a server that reads it that way.
- **The problem's text.** It says "it has a word that writes: share", which does not tell that the
  problem is the lock.
- **A non-ASCII space** is still part of a name for the whole filter (it was already in "What remains
  open" of the PR). It has to be looked at with each new SQL connector.
- **Control characters from U+0080 to U+009F** do not separate, although the decision says "control
  characters": the filter reads them as part of a word, and for Postgres they do not separate either
  (checked).
- **The repeated hour, with two clock changes within two days** (only with the fake clock): the
  calculation gives only one of the two times. This predates the fix.

## Change of task 26 (ADR 0066, 2026-11-20)

Two things this ADR left for the team were closed in [ADR
0066](0066-second-round-of-the-connector-contract.md):

- **"A parameter with no context that gives it a type".** The dialect declares what each type is called
  in its source (`parameterTypes`) and the engine writes the placeholder with it: `CAST($1 AS bigint)`.
  In Postgres and in the store it is no longer necessary to write `{{n}}::int`. Its cost is in 0066.
- **"Sources that separate statements without a semicolon".** The dialect declares it
  (`statementSeparator`) and, for those sources, the filter also rejects the words that open a
  statement.

And one thing that changed: the warehouse now declares `read_only_session`, because the capability
allows the source to classify each statement. There is now a second defense in the session there.

## Note of 26-Nov-2026 (ADR 0176)

An ad hoc query's declarations are now checked with `queryParameterSchema` and `checkQueryParameters`:
the parameter as the engine reads it, without the range column that version 3 of `dataset-definition`
adds. What is checked is the same as before.

## Note of 27-Nov-2026 (ADR 0183)

Step 3 adds page authorization: with `QueryRunRequest.page`, for someone without `query.edit`,
`page.view` on the page is enough, if its published version declares the dataset and what runs is that
dataset's published version. The source's message still goes only to people with `query.edit`. This
closes what was noted for F2 in "For the tasks that follow".
