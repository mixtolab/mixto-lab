# 0023. Connector conformance suite

Date: 2026-11-18. Status: built and reviewed in a new session on the same day; what
the review changed is in "Changes from the review". Task 2 of F1. What is marked as a proposal
was not asked for.

What was asked: a suite that any connector, one's own or a third party's, has to pass, and that is
run with one command. It is finished when the fake connector passes it and a version broken
on purpose fails at the expected point. Besides, because of ADR 0022: the list of malicious
inputs also attacks names quoted with `quoteIdentifier`, and the suite checks that the
fixed message of an error does not repeat what was sent to the source.

## Decision

**The suite brings its own data; the connector brings how to load it.** Whoever tests a connector
delivers a harness (`ConformanceHarness`): the connector and a function `start` that brings up its
test source and loads the suite's data into it, with that source's means (for a database,
`create table` and `insert`; for the fake one, in-memory tables). Then the suite does everything
through the connector, as the engine would. That way all connectors are measured against the same,
and the suite does not know which source it is.

**The suite's data** (`fixture.ts`), made up:

| Table            | What for                                                                                                                                              |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `types`          | One column per common type, with nulls, decimals of 29 figures, integers over 2^53, zoned dates, wall-clock time without zone and text outside ASCII. |
| `long`           | 250 numbered rows, for batches and the row limit.                                                                                                     |
| `hostile`        | 34 values built to break a query: quotes, backslashes, comments, parameter marks, look-alike quotes of other alphabets, line breaks.                  |
| `hostile_column` | A column whose name brings the three closing quotes, backslashes and a backslash followed by a quote.                                                 |
| `hostile_table`  | A table with such a name.                                                                                                                             |

**The queries the suite builds** are always `SELECT * FROM <tabla> [WHERE <columna> =
<valor>]`, quoted with `qualifiedName` and `quoteIdentifier`, with the dialect's parameter
mark or, if the dialect has no parameters, with the connector's `literal`. Plus a badly
written query and, if the connector declares a read-only session, a `DELETE`. The `tabular` and
`api` families receive the read their harness says corresponds to each table.

**22 checks, in order.** Each one runs on its own, with a maximum time, and closes
what it opened; one failing does not stop the others.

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

**The command.** `pnpm conformance <archivo>[#exportación] [--only id,id]`, from the root or
from the package. The file exports the harness or a function that builds it. It prints one line per
check (`PASS`, `FAIL` or `SKIP`, with the reason) and exits with 0 if everything passes, 1 if something
fails and 2 if the command is badly written. It ends as soon as it writes the report, even if the connector
has left something alive. From a test `runConformance(arnés)` is used, which returns the report. Continuous integration runs the command on the three fake
connectors.

**A third fake connector, `memory-inline`.** Its source has no parameters and reads the
backslash as escape inside a value and inside a name. It is the test bench of
`literal` and of `identifierEscape: "backslash"`, which `memory-sql` does not exercise.

## Proposals (they were not asked for)

- **The harness and its pieces.** The exact form of what whoever tests a connector delivers:
  accounts of each class (good, bad credential, server with nobody there, without permission, that can
  write), the path of each table, a slow query to cancel, and `activeWork` to know
  whether the source keeps working after canceling.
- **What a source cannot store is declared.** `unsupportedTypes` removes those columns from
  the data; `hostileNamesUnsupported` explains why the odd names were not created and the
  check is skipped with that reason in view. Without explanation, it fails.
- **Canceling is tested even if the connector does not declare `cancel`.** The contract asks every
  connector that a canceled call end soon; `cancel` adds that the source stop
  working, and that is checked only if the harness gives `activeWork`. A connector that declares
  `cancel` without a slow query in its harness does not pass.
- **Secrets are searched before any cleaning**, in what the connector delivers and
  writes, and also written as in an address (`encodeURIComponent`). The app's log
  hides fields with a secret's name, but the contract says the connector does not write them.
  A test secret of less than 8 characters is rejected: it cannot be searched without false
  alarms. The report replaces secrets with `[secret]`, because it is printed in integration.
- **The fake connectors declare `outbound_network`.** They reach their source through the context's
  network door, even if the network is fake; without declaring it, `requirements` fails.
- **Default times**: 60 seconds per check and 5 for a canceled call
  to end. The harness can change them.
- **Report texts in English**, like the product's error messages: whoever
  writes a connector reads them.
- **The decimal is compared by its value** (`1.50` is `1.5`), because it keeps its column's
  decimals in the source. Everything else is compared as is.

## What it costs

- The suite's queries are the simplest possible. A connector that understands only those
  passes, even if it fails with longer queries: that is tested by the connector's own tests.
- The suite does not see whether a connector really delivers in parts (`streaming`): only that it respects the
  batch protocol.
- Passing the suite does not prove the result is cut and reported on reaching the limit: the
  engine does that (task 9), which counts. The suite requires of the connector its part: never delivering
  less than the limit and ending in time when canceled.
- "The form is generated without errors", which the plan asked for, is today only checked as that the
  fields and the test data are valid: the form arrives with task 6, which must add
  that check.

## For the tasks that follow

- **Tasks 5, 15, 17 and 18.** Each reference brings its harness, like `testing/memory-harness.ts`, and
  a test that runs `runConformance` and requires that nothing fail. 5 brings up its database in a
  container and creates the tables with odd names; 15 declares what its source does not admit.
- **Task 6.** It adds to `manifest` that the form be drawn from the fields.
- **Task 9.** The engine counts the limits; the suite only guarantees that the connector does not cut
  earlier.
- **Task 20.** The guide to writing a connector starts from the fake connectors' harness.

## How it is tested

- The three fake connectors pass: `memory-sql` the 22 checks; `memory-rows` 16,
  and skips those that are only for `sql`; `memory-inline` 19.
- 31 versions broken on purpose, at least one for each check that can be broken. Each
  one fails at its check and only at that one. Among them: a `literal` that only repeats the quote in a
  source that reads backslashes (`malicious_values`), an `identifierEscape` that is not the
  source's (`identifier_names`), a fixed message that repeats the query (`error_messages`), a
  connector that writes the password in the log (`secrets`) and one that does not cut on canceling
  (`abort`).
- A connector that does not pass the check fails at `manifest` and does not run the rest; a source that
  does not start is reported; a check that hangs fails by time without stopping the others.
- The command: what it loads, what it prints and what it exits with in each case, and that it ends with a connector
  that leaves a timer alive.

## Changes from the review (2026-11-18)

Another session reviewed the suite from scratch. The three fake connectors passed and the 22
broken versions failed where they should. What follows was found by building broken connectors the
suite let through, or by using the command. Three points (the encoded secret in the report, the
secret inside a row and the resource options) were also marked by the repository's automatic
reviewer. All was left with its test. What is marked as a proposal is from the review and was not
asked for.

- **The fixed message was looked at in three failures, all of `execute`.** A connector passed that
  repeated the query in capitals, one that named the column that does not exist and one that
  repeated the query only on estimating or on launching a job. Now the mark is searched without looking at
  capitals, a column that does not exist is also provoked, and `error_messages` goes through
  `estimate` and through `start` and `check` when the connector declares them.
- **Canceling.** A connector that kept delivering rows after canceling only failed
  when the slow query ended on its own. Now it has `abortWithinMs` from the signal, whatever
  call it is in. And a second case is tested (proposal): the call that starts with the
  signal already canceled, which is how it arrives when its time expired just before. A connector that
  only listens for the notice and does not look whether the signal already came canceled hung there. The
  title said "also by time" without testing it apart: the expired time reaches the connector
  as one more cancellation, and that is what is tested.
- **The command hung** if the connector left something alive (an unclosed connection, a
  timer), which is exactly what a connector with failures does. Now it exits as soon as it writes the
  report.
- **A test source that failed on shutting down made the whole report be lost.** Now the
  report is delivered all the same, and shutting down has the same maximum time as a check.
- **The report could print part of a secret**: long texts are cut before
  removing secrets, and one cut in half was not recognized. Nor was the secret
  written as in an address removed. Both cases are covered.
- **`literal` was only attacked with values of type text** (proposal). The other seven types
  reach `literal` and almost all are written without quotes. Now, with a value that does not have its
  type's form (an integer that is not digits, built to close a quote), `literal`
  has to reject it or enclose it: it cannot write it as it arrived. It is the second barrier;
  the first is the engine's (see task 9 below).
- **A secret inside a row was not seen**: the rows a result delivers were not
  noted, and `secrets` promises to look at everything returned. Now the columns and each batch are noted.
- **`settings_versions` did not require the resource options** in the saved example of a
  `tabular` or `api` connector. If some step from that version converts them, the example has to
  bring them: without that, that conversion passed untested.
- Broken versions were missing: the wrong name escape in the other direction (it declares
  backslash and the source repeats the quote), and the password written as in an address,
  which the `secrets` check already looked for without any test exercising it.
- `session_methods` uses `missingSessionMethods`, as ADR 0022 asked, and a job's
  receipt is checked as JSON data instead of forcing its type.

Reviewed and without changes: the two things ADR 0022 asked of this task are met. The two
odd names give away a wrong `identifierEscape` in the six crossings of quote and escape
(repeating the quote or backslash, with double quote, backtick or bracket), also on a
source that accepts both forms of escape. The harness, what a source declares it does not admit,
the default times and the report in English hold up.

Noted, without change:

- **Task 9 (engine).** Before calling `literal`, and before sending any parameter, the
  engine checks each value with `isCommonValue` against its type. The suite only looks that
  `literal` does not make things worse if that failed.
- The fixed message is not compared with the connection's data (server, user). There is no way
  of doing it without false alarms: a test user is usually called like any word.
  Passwords are searched, in `secrets`.
- A connector that declares `cancel` and whose harness does not deliver `activeWork` passes without anyone having
  seen the source stop working. The references (5, 15, 17, 18) must deliver it if their
  source allows counting the queries in progress.
- When a source declares it does not admit odd names, `identifier_names` is skipped and the
  name escape remains untested: with a name that does not exist, a wrong escape and a
  correct one fail the same.

## Change of task 17

The test source can omit `wrongCredential` and `unreachable` (ADR 0040): a files
connector has no credential or network. It only holds if the connector has no secret fields
(`wrong_credential` is skipped) or does not declare `outbound_network` (`unreachable` is skipped); if not,
the check fails with a message that says so. Whoever delivers them, as before, keeps
passing them through the same checks.

## Change of task 26 (ADR 0066, 2026-11-20)

The suite goes from 22 to 26 checks. The new ones: `read_options` (a read's options
are validated against the manifest), `parameter_types` (two parameters without a column beside them are
compared with their type), `string_escape` (the escape of texts the dialect declares is the
source's) and `single_statement` (two statements without a semicolon fail, if the dialect says
it is needed). The test source also delivers `missingRead(marca)`, required without catalog
(`error_classes` and `error_messages` are no longer skipped), and `partialWriter`, an account that writes
only in a part (`connection_test`). `memory-sql` passes 25 and skips `read_options`; `memory-rows`
passes 17. The detail, in [ADR 0066](0066-second-round-of-the-connector-contract.md).

## Change of another change (ADR 0106, 2026-11-22)

The suite goes from 26 to 27 checks. The new one, `limits`, goes between `row_limit` and
`read_options`. It sends each method with limits (`execute` or `read`; `start` and `collect` if the
connector declares `async_jobs`; `introspect` if it declares `catalog`) with each limit that is not a
finite number greater than 0, with each required one missing and without limits. It requires that each one
fail as `invalid_limits` without leaving the session busy. Like `read_options`, the
contract enforces it and not the connector: it is there so that a change to the contract that stops checking the limits make
everyone's suite fail. Each connector passes one more: `memory-sql` passes 26 and skips
`read_options`, and `memory-rows` passes 18. The detail, in
[ADR 0106](0106-the-contract-checks-the-limits.md).
