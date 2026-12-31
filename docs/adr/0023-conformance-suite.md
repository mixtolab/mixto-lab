# 0023. Connector conformance suite

Phase and task: F1 · 2

Date: 2026-11-18. Status: built and reviewed in a new session on the same day; what
the review changed is in "Changes from the review". Task 2 of F1. What is marked as a proposal
was not asked for.

The request: a suite that any connector, our own or a third party's, has to pass, run with a single
command. It is done when the fake connector passes it and a deliberately broken version fails at the
expected point. Also, because of ADR 0022: the list of malicious inputs also attacks names quoted with
`quoteIdentifier`, and the suite checks that an error's fixed message does not repeat what was sent to
the source.

## Decision

**The suite brings its own data; the connector brings the way to load it.** Whoever tests a connector
supplies a harness (`ConformanceHarness`): the connector and a `start` function that brings up its test
source and loads the suite's data into it, by that source's own means (for a database, `create table`
and `insert`; for the fake one, in-memory tables). The suite then does everything through the connector,
as the engine would. That way all connectors are measured against the same thing, and the suite does not
know which source it is.

**The suite's data** (`fixture.ts`), made up:

| Table            | What for                                                                                                                                              |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `types`          | One column per common type, with nulls, decimals of 29 figures, integers over 2^53, zoned dates, wall-clock time without zone and text outside ASCII. |
| `long`           | 250 numbered rows, for batches and the row limit.                                                                                                     |
| `hostile`        | 34 values built to break a query: quotes, backslashes, comments, parameter marks, look-alike quotes of other alphabets, line breaks.                  |
| `hostile_column` | A column whose name brings the three closing quotes, backslashes and a backslash followed by a quote.                                                 |
| `hostile_table`  | A table with such a name.                                                                                                                             |

**The queries the suite builds** are always `SELECT * FROM <tabla> [WHERE <columna> = <valor>]`, quoted
with `qualifiedName` and `quoteIdentifier`, with the dialect's parameter placeholder or, if the dialect
has no parameters, with the connector's `literal`. To these are added a badly written query and, if the
connector declares a read-only session, a `DELETE`. The `tabular` and `api` families receive the read
that their harness says corresponds to each table.

**22 checks, in order.** Each one runs on its own, with a maximum time, and closes what it opened; one
failure does not stop the others.

| Check                | What it requires                                                                                                                       |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `manifest`           | The connector passes `checkConnector` and the test data fit its fields.                                                                |
| `settings_versions`  | A saved example for each previous `settingsVersion`, which is read through the conversions.                                            |
| `connection_test`    | The connection test passes with steps in order, and does not say `not_detected` to a credential that writes.                           |
| `wrong_credential`   | A bad credential fails at `authenticate`, as `authentication`, in `test` and in `open`.                                                |
| `unreachable`        | A server with nobody there fails at `resolve` or `connect`, as `unavailable`, `timeout` or `configuration`.                            |
| `no_read_permission` | An account that cannot read fails at `read`, as `permission`.                                                                          |
| `session_methods`    | The session brings exactly the declared methods (`missingSessionMethods` and none extra) and closes twice.                             |
| `catalog`            | The catalog lists the tables with their columns and types, and warns when it is cut.                                                   |
| `types`              | Each value arrives with its type and in its single form (`isCommonValue`), equal to what was loaded.                                   |
| `batches`            | No batch empty or larger than asked, `null` at the end and again after, closing twice.                                                 |
| `row_limit`          | It never delivers fewer rows than the limit, and closing early leaves the session free.                                                |
| `parameters`         | A parameter of each of the eight types arrives with its exact value; nothing equals null.                                              |
| `malicious_values`   | Each malicious value brings its row and no other, and nothing changes; `literal` does not write as is a value without its type's form. |
| `identifier_names`   | Odd names are read and filtered well: the declared `identifierEscape` is the source's.                                                 |
| `error_classes`      | A badly written query, and a table or column that does not exist, are `syntax` (`configuration` in reading).                           |
| `error_messages`     | The fixed message and the public error do not repeat the mark sent to the source, neither on estimating nor in a job.                  |
| `abort`              | A canceled call, or one that already starts canceled, ends in time and the session remains usable; with `cancel`, the source stops.    |
| `estimate`           | With `estimate`, it says bytes or rows, and a badly written query is `syntax`.                                                         |
| `async_jobs`         | With `async_jobs`, a job launched in one session is checked, collected and stopped from another.                                       |
| `read_only_session`  | With `read_only_session`, a `DELETE` with an account that can write fails as `permission`.                                             |
| `secrets`            | No test secret appears in a diagnosis, error, log line or anything returned.                                                           |
| `requirements`       | If the connector asked for the network, it declares `outbound_network`.                                                                |

**The command.** `pnpm conformance <archivo>[#exportación] [--only id,id]`, from the root or from the
package. The file exports the harness or a function that builds it. It prints one line per check
(`PASS`, `FAIL` or `SKIP`, with the reason) and exits with 0 if everything passes, 1 if something fails
and 2 if the command is malformed. It ends as soon as it has written the report, even if the connector
left something running. From a test, use `runConformance(arnés)`, which returns the report. Continuous
integration runs the command on the three fake connectors.

**A third fake connector, `memory-inline`.** Its source has no parameters and reads the backslash as an
escape inside a value and inside a name. It is the test bench for `literal` and for
`identifierEscape: "backslash"`, which `memory-sql` does not exercise.

## Proposals (they were not asked for)

- **The harness and its pieces.** The exact form of what someone testing a connector supplies: accounts
  of each kind (good, bad credential, server with nobody there, no permission, can write), the path of
  each table, a slow query to cancel, and `activeWork` to find out whether the source keeps working
  after a cancellation.
- **What a source cannot store is declared.** `unsupportedTypes` removes those columns from the data;
  `hostileNamesUnsupported` explains why the odd names were not created, and the check is skipped with
  that reason shown. Without an explanation, it fails.
- **Canceling is tested even if the connector does not declare `cancel`.** The contract asks every
  connector for a canceled call to end soon; `cancel` adds that the source stops working, and that is
  only checked if the harness provides `activeWork`. A connector that declares `cancel` with no slow
  query in its harness does not pass.
- **Secrets are searched for before any cleaning**, in what the connector returns and writes, and also
  in URL-encoded form (`encodeURIComponent`). The app's log hides fields with secret-like names, but the
  contract says the connector does not write secrets. A test secret shorter than 8 characters is
  rejected: it cannot be searched for without false alarms. The report replaces secrets with `[secret]`,
  because it is printed in continuous integration.
- **The fake connectors declare `outbound_network`.** They reach their source through the context's
  network door, even if the network is fake; without declaring it, `requirements` fails.
- **Default times**: 60 seconds per check and 5 for a canceled call to end. The harness can change them.
- **Report texts in English**, like the product's error messages: whoever writes a connector reads them.
- **A decimal is compared by its value** (`1.50` is `1.5`), because in the source it keeps its column's
  decimals. Everything else is compared as is.

## What it costs

- The suite's queries are as simple as possible. A connector that understands only those passes, even if
  it fails on longer queries: that is what the connector's own tests cover.
- The suite cannot see whether a connector really delivers in parts (`streaming`): only that it follows
  the batch protocol.
- Passing the suite does not prove that the result is truncated and reported when the limit is reached:
  the engine does that (task 9), by counting. The suite asks the connector for its part: never
  delivering fewer rows than the limit and ending in time when canceled.
- "The form is generated without errors", which the plan asked for, is today only checked in the sense
  that the fields and the test data are valid: the form arrives with task 6, which must add that check.

## For the tasks that follow

- **Tasks 5, 15, 17 and 18.** Each reference connector brings its harness, like
  `testing/memory-harness.ts`, and a test that runs `runConformance` and requires that nothing fail. 5
  brings up its database in a container and creates the tables with odd names; 15 declares what its
  source does not support.
- **Task 6.** It adds to `manifest` that the form is drawn from the fields.
- **Task 9.** The engine counts the limits; the suite only guarantees that the connector does not cut
  off early.
- **Task 20.** The guide to writing a connector starts from the fake connectors' harness.

## How it is tested

- The three fake connectors pass: `memory-sql` all 22 checks; `memory-rows` 16, skipping those that only
  apply to `sql`; `memory-inline` 19.
- 31 deliberately broken versions, at least one for each check that can be broken. Each one fails its
  check and only that one. Among them: a `literal` that only doubles the quote on a source that reads
  backslashes (`malicious_values`), an `identifierEscape` that is not the source's (`identifier_names`),
  a fixed message that repeats the query (`error_messages`), a connector that writes the password to the
  log (`secrets`) and one that does not stop when canceled (`abort`).
- A connector that does not pass the check fails at `manifest` and runs nothing else; a source that does
  not start is reported; a check that hangs fails on time without stopping the others.
- The command: what it loads, what it prints and what it exits with in each case, and that it ends with
  a connector that leaves a timer running.

## Changes from the review (2026-11-18)

Another session reviewed the suite from scratch. The three fake connectors passed and the 22 broken
versions failed where they should. What follows was found by building broken connectors that the suite
let through, or by using the command. Three points (the encoded secret in the report, the secret inside
a row and the resource options) were also flagged by the repository's automatic reviewer. Everything got
a test. What is marked as a proposal comes from the review and was not requested.

- **The fixed message was checked on three failures, all from `execute`.** A connector passed that
  repeated the query in capitals, another that named the missing column, and another that repeated the
  query only when estimating or launching a job. Now the mark is searched for ignoring case, a missing
  column is also provoked, and `error_messages` goes through `estimate` and through `start` and `check`
  when the connector declares them.
- **Canceling.** A connector that kept delivering rows after a cancellation only failed when the slow
  query ended by itself. Now it has `abortWithinMs` from the signal, whichever call it is in. And a
  second case is tested (proposal): a call that starts with the signal already canceled, which is how it
  arrives when its time ran out just before. A connector that only listened for the event and did not
  check whether the signal was already aborted hung there. The title said "also by time" without testing
  it separately: an expired time reaches the connector as just another cancellation, and that is what is
  tested.
- **The command hung** if the connector left something running (an unclosed connection, a timer), which
  is exactly what a faulty connector does. Now it exits as soon as it has written the report.
- **A test source that failed on shutdown lost the whole report.** Now the report is delivered anyway,
  and shutdown has the same maximum time as a check.
- **The report could print part of a secret**: long texts were cut before secrets were removed, and one
  cut in half was not recognized. Nor was a secret in URL-encoded form removed. Both cases are covered.
- **`literal` was only attacked with text values** (proposal). The other seven types also reach
  `literal` and almost all are written without quotes. Now, given a value that does not have its type's
  form (an integer that is not digits, built to close a quote), `literal` has to reject it or enclose
  it: it cannot write it as it arrived. This is the second barrier; the first is the engine's (see task
  9 below).
- **A secret inside a row went unseen**: the rows a result delivers were not recorded, and `secrets`
  promises to look at everything returned. Now the columns and each batch are recorded.
- **`settings_versions` did not require the resource options** in the saved example of a `tabular` or
  `api` connector. If some step from that version converts them, the example has to include them:
  otherwise that conversion went untested.
- Some broken versions were missing: the wrong name escape in the other direction (it declares backslash
  and the source doubles the quote), and a password in URL-encoded form, which the `secrets` check
  already looked for without any test exercising it.
- `session_methods` uses `missingSessionMethods`, as ADR 0022 asked, and a job's receipt is checked as
  JSON data instead of having its type forced.

Reviewed and unchanged: the two things ADR 0022 asked of this task are met. The two odd names expose a
wrong `identifierEscape` in all six combinations of quote and escape (doubled quote or backslash, with
double quote, backtick or bracket), including on a source that accepts both forms of escape. The
harness, the declaration of what a source does not support, the default times and the report in English
all hold up.

Noted, without change:

- **Task 9 (engine).** Before calling `literal`, and before sending any parameter, the engine checks
  each value with `isCommonValue` against its type. The suite only checks that `literal` does not make
  things worse if that failed.
- The fixed message is not compared with the connection data (server, user). There is no way to do it
  without false alarms: a test user is usually named after some ordinary word. Passwords are searched
  for, in `secrets`.
- A connector that declares `cancel` and whose harness does not provide `activeWork` passes without
  anyone having seen the source stop working. The reference connectors (5, 15, 17, 18) must provide it
  if their source allows counting the queries in progress.
- When a source declares that it does not support odd names, `identifier_names` is skipped and the name
  escape goes untested: with a name that does not exist, a wrong escape and a right one fail the same
  way.

## Change of task 17

The test source can leave out `wrongCredential` and `unreachable` (ADR 0040): a file connector has no
credential or network. This is only valid if the connector has no secret fields (`wrong_credential` is
skipped) or does not declare `outbound_network` (`unreachable` is skipped); otherwise the check fails
with a message saying so. Sources that provide them keep going through the same checks as before.

## Change of task 26 (ADR 0066, 2026-11-20)

The suite goes from 22 to 26 checks. The new ones: `read_options` (a read's options are validated
against the manifest), `parameter_types` (two parameters with no column next to them are compared
according to their type), `string_escape` (the text escape the dialect declares is the source's) and
`single_statement` (two statements without a semicolon fail, if the dialect says one is needed). The
test source also provides `missingRead(marca)`, required without a catalog (`error_classes` and
`error_messages` are no longer skipped), and `partialWriter`, an account that can write only in part
(`connection_test`). `memory-sql` passes 25 and skips `read_options`; `memory-rows` passes 17. Details
in [ADR 0066](0066-second-round-of-the-connector-contract.md).

## A later change (ADR 0106, 2026-11-22)

The suite goes from 26 to 27 checks. The new one, `limits`, sits between `row_limit` and `read_options`.
It calls every method that takes limits (`execute` or `read`; `start` and `collect` if the connector
declares `async_jobs`; `introspect` if it declares `catalog`) with each limit that is not a finite
number greater than 0, with each required one missing and with no limits at all. It requires each call
to fail as `invalid_limits` without leaving the session busy. As with `read_options`, the contract
enforces this, not the connector: the check is there so that a change to the contract that stops
checking the limits makes everyone's suite fail. Each connector passes one more: `memory-sql` passes 26
and skips `read_options`, and `memory-rows` passes 18. Details in [ADR
0106](0106-the-contract-checks-the-limits.md).
