# 0106. The contract checks the limits before they reach the connector

Date: 2026-11-22. Status: accepted, reviewed. N4, contract the team approves, with the
team's decision of 22-Nov-2026: **the contract rejects them** (way out 1 of the issue). It changes the
connector contract ([ADR 0022](0022-connector-contract.md)) just as point 4 of the second
round ([ADR 0066](0066-second-round-of-the-connector-contract.md)) did with the options of
`read`. It comes from the review of [ADR 0072](0072-body-budget-and-503-in-the-api-connector.md).
It touches sensitive routes: `packages/connectors/src/` and tests in `packages/connector-*/src/`. What is
marked as a proposal was not asked for.

## What was happening

The contract did not check the limits a connector receives. Each connector had to defend itself
alone against a limit that is not a finite number, and one that did not lost its cap without warning:
comparing with `NaN` always gives false, so the question "did I go over?" never says yes.

- **The API connector** read a 40 MiB body with a `NaN` budget (measured in the review). The review closed it on its side: `readWithinBudget` and `readBody` close instead of
  opening.
- **The catalog** had the same gap through `maxResources`. Read in the code: with `NaN`, the warehouse
  cuts the list with `slice(0, NaN)` and delivers an empty catalog with `truncated` false (it says "there
  is nothing", without warning), and Postgres sends `NaN + 1` to its query.

## Decision

### 1. What a limit is

A finite number greater than 0: of type `number`, which is not `NaN` or infinite, and which is more than 0
(`-0` is also left out). A fraction and a very large number pass: the team decided "finite and
positive", not "integer" (see "What remains open").

### 2. Where it is checked

In the session `checkConnector` delivers, which is the same one `defineConnector` returns and what the
app registers (`registry.register` runs everything through `checkConnector` again). Before, the session of
a `sql` connector passed without wrapping; now that of every family is wrapped.

| Method       | What is checked                                                         |
| ------------ | ----------------------------------------------------------------------- |
| `execute`    | `request.limits`                                                        |
| `read`       | `request.limits`, and the options as before (ADR 0066, point 4)         |
| `start`      | `request.limits`                                                        |
| `collect`    | `request.limits` (the request is the second argument)                   |
| `introspect` | `request.maxResources` (proposal: the only thing it adds to the team's) |

- It also holds for a method the manifest does not declare (proposal). The caller asks for the method and
  uses it (the engine calls `session.execute` if it exists), so every method present is checked.
- `estimate`, `check`, `stop` and `close` receive no limits: they pass as they are, with their `this`.
- In `read` the limits are checked first and then the options (proposal). With both wrong,
  the limits error comes out.

### 3. What reaches the connector (proposal)

A new, frozen copy, with only the four limits of the contract (`maxRows`, `maxBatchRows`,
`timeoutMs` and `maxBytesRead`). `maxBytesRead` may be missing, and if missing it does not appear. Each value is read
only once: an object that reads differently the second time (a `get` that first gives 10 and then
`NaN`) does not slip through, because what was checked is what reaches the connector (there is a test). The rest of the request
(`sql`, `params`, `resource`, `upload`, `typeOverrides`) passes as it is. An extra key inside
`limits` does not get through. In `introspect`, the request arrives with its `maxResources` checked.

### 4. The error

`AppError` with code `internal`, reason `invalid_limits`:

```text
Invalid limits for "read" of connector "api": maxBytesRead is NaN. Every limit must be a finite number above 0
```

- `details`: `connector`, `method` and `problems`, one entry per limit with its name and its problem:
  `missing`, `not_an_object` (for `limits` as a whole), `not_a_number`, `nan`, `infinite` or
  `not_positive`.
- The message says what each bad value is: the number if it is a number (`NaN`, `Infinity`, `-5`) and the
  type if it is not (`is a string, not a number`). It never repeats a text.
- It carries nothing of the connection: neither its data nor its secrets. There is a test, also with the connector
  wrapped by `guardConnector`, which is how the app calls it.
- **Why `internal` and not `validation_failed`** (the builder's proposal, agreed with the
  coordinator). The `read` options come from what a person saved, and an error there can be
  fixed by them. The limits are always built by the platform: the engine, the load, the jobs and the
  catalog. What a person asks through the API is already validated earlier, with integers of 1 or more
  (`query-api.ts`). A bad limit is a failure of the platform, never of the asker. In the API
  it comes out as `500 Internal error`, without detail.
- **The detail stays in the log, and the contract writes it** (the review's proposal). Before
  throwing the error, the session writes a line of level `error` in the log of the context with
  which it was opened (`context.log`, which in the app is the installation's log, with the usual
  redaction):

  ```text
  connector.invalid_limits  connector, method, problems, detail
  ```

  `problems` is the list of `details` (limit and problem) and `detail` is the error message, which
  repeats no text. Whoever detects it notes it because no other place did: the API
  answers an internal `AppError` without writing anything, the query history keeps only the reason
  (`invalid_limits`, without the limit or the method), and with an access policy the error is changed
  to "The query failed". Without this line, a failure of the platform left no trace of which
  limit it was or where it came from. Only the rejection for limits is noted: options that do not match
  or a connector error follow their path without it.

- The engine already used the reason `invalid_limits` for a limit a person asks for, with
  `validation_failed` (`narrowLimits`). It is the same rule seen from another side, and the code says
  whose failure it is. Since an internal error comes out without details, the interface never shows the
  engine's text for this one.

### 5. The contract version does not change

It stays at 3. The number says what a connector declares, and the manifest does not change: a connector written
for 3 is still valid as it is, and now receives more guarantees. The same happened with point 4 of
ADR 0066, which did not raise the version on its own. Nothing saved depends on this: no file of
`packages/db` or `packages/core` names the version (searched), and limits are not saved with
the connector.

### 6. The conformance suite: `limits`

A new check, the 27th, between `row_limit` and `read_options`:

- For each method with limits the session has, it sends each limit with each value that is not one
  (`NaN`, `Infinity`, `-Infinity`, `0`, `-1`, a text and `null`), each missing mandatory one, and a
  request without limits. Each has to fail as `invalid_limits`. They are 32 requests per method.
- With `async_jobs`: launch, and collect a real, already finished job. Then it collects it with
  limits that are valid, and it has to bring its rows.
- With `catalog`: `introspect` with each `maxResources` that is not valid, and without it.
- At the end, the same session reads the table `types` and has to bring its rows: nothing rejected
  left it busy.

Like `read_options`, no connector can break it: the contract enforces it. It serves so that a
change to the contract that stops checking the limits makes every connector's suite fail. With the
previous `connector.ts`, it fails in the six connectors of the repo and in the fake ones. How the
count changes:

| Connector          | Passed before | Pass now |
| ------------------ | ------------- | -------- |
| Postgres           | 24            | 25       |
| Warehouse          | 24            | 25       |
| Files              | 12            | 13       |
| API                | 16            | 17       |
| Online spreadsheet | 16            | 17       |
| Template           | 17            | 18       |
| `memory-sql`       | 25            | 26       |
| `memory-rows`      | 17            | 18       |
| Template in sql    | 22            | 23       |
| A local source     | 18            | 19       |

The template adds it to its minimum (`testing/required-checks.ts`). The copy of the online spreadsheet
was not touched: the check runs the same and passes.

### 7. What stays the same in the connectors

No connector code changes.

- **The API connector** keeps its fix (`readWithinBudget` and `readBody`) as a second
  defense. Its two tests with a `NaN` or infinite budget now test two things
  separately. Through the session, the contract rejects the request and nothing is asked of the network. Calling the
  reader directly (`readResource`), without the contract, the 16 MiB cap still stands. If
  `readWithinBudget` is broken on purpose, with the calculation from before the review, the direct test
  goes red (measured).
- **Postgres** still clamps its deadline (`serverTimeout`), with its test. The query with an infinite
  deadline through the session now expects the contract's rejection.

## What changes for what is already saved

Nothing. No saved document carries connector limits or the contract version, and there is no
conversion. What changes is that a request with a bad limit fails instead of running.

## What it costs

- **A caller with a bad limit fails.** Today there is none in the product (below, "What is
  assumed"). The app's tests (1423 when last merging main) pass without changes.
- **Tests that already existed and changed**:
  - `connector.test.ts`: the `sql` session is no longer the same object the connector delivered. The
    test now says that everything passes with its `this`.
  - `memory-connectors.test.ts`: `maxRows: 0` gave an empty result and now it is rejected.
  - The two API ones and the Postgres one, those of section 7.
  - The fixed counts of the suite: in `@mixto/connectors` (`conformance.test.ts` and
    `command.test.ts`), in the conformance tests of API, warehouse, Postgres and files, and in
    `verificacion/` of the template (`minimo-de-comprobaciones` and `conversion-a-sql`).
- **Each call builds a copy** of the limits and the request. They are four numbers: it is not noticed.

## What is assumed, and what happens if it fails

- **Every caller of the product sends finite limits greater than 0.** Checked by reading each
  call to the session:
  - the engine (`executeQuery`: `Math.max(1, …)` in the deadline, `Number.MAX_SAFE_INTEGER` as the cap of
    rows with a row filter);
  - the jobs (`query-jobs.ts`: `Math.max(1, …)`, and what is saved is validated with integers of 1 or
    more);
  - the load and the preview of resources and files (`resource-load.ts`, `files.ts`: caps from
    the configuration, which is validated with integers of 1 or more);
  - the catalog (`catalog.ts`: `Math.min(tope, CATALOG_MAX_RESOURCES)`).

  Measured: the app's, the engine's and the platform's tests pass without changes. If a caller
  nonetheless sends a bad one, the request fails with an internal error that is seen in the log, without reading
  anything from the source. No data is lost or corrupted: that is precisely what is wanted.

## What remains open

- **Integers are not required.** The team decided "finite and positive", and the coordinator agreed
  not to add "integer" (22-Nov-2026). Today, with a fraction, a connector can deliver a batch larger
  than `maxBatchRows`: with 1.5, the template gathers batches of 2 rows (it cuts when the batch
  reaches 1.5 or more). Or the source may reject the request, because the warehouse passes the page
  size to its API. No caller sends fractions. No data is lost: it is an error that is seen or
  a larger batch.
- **A very large finite limit passes the rule**, for example a deadline of more than 24.8 days, the
  maximum of a Node timer. What each connector does with it is said by its own test
  (Postgres clamps it). No caller sends it.
- **The materialization store** (`packages/platform/src/materialization/`) delivers a session
  that does not go through `checkConnector`, so this check does not cover it. Its limits are built by the
  engine, like a connector's. It can use `assertExecutionLimits`, which is exported. It was not
  touched, because it belongs to another thread: another change, which went into main meanwhile, did not change this.
- **The copy of `required-checks.ts` of the online spreadsheet** does not require `limits`. The check
  runs the same and passes. It is added when that connector is touched.

## For the tasks that follow

- **Whoever writes a connector:** their limits and their `maxResources` arrive checked, like the
  options. No need to check them. A cheap defense of their own, like the API connector's, does not
  get in the way.
- **Whoever adds a method to the session that receives limits:** adds it to `LIMITED_REQUEST_AT`
  (`connector.ts`) and to the `limits` check (`checks.ts`), with its test in `connector.test.ts`.
- **Whoever adds a limit to `ExecutionLimits`:** adds it to `EXECUTION_LIMIT_KEYS` and to
  `parseExecutionLimits` (`limits.ts`). If it is mandatory, it is a contract change with its version.
- **The materialization store:** see "What remains open".

## How it is tested

- **The contract** (`packages/connectors`):
  - `connector.test.ts`, "los límites de cada llamado":
    - each limit with each bad value, in `execute`, `start`, `collect` and `read`, does not reach the
      connector;
    - what is missing, and a request without limits or that is not a request;
    - the error names the limit and why, without repeating a text;
    - the frozen copy, without extra keys;
    - the `get` that changes;
    - a method the manifest does not declare;
    - the session still works after a rejection;
    - `read`, with limits and options;
    - `maxResources` of `introspect`;
    - the error does not show the connection, also with `guardConnector`.
    - each rejection leaves its line in the log, and only a rejection for limits; the line does not
      show the connection either (the three, from the review).
  - `limits.test.ts`: the check alone.
- **The suite** (`conformance.test.ts`, "los límites de cada llamado"):
  - with `memory-sql` and `memory-rows`, the suite sends each method with limits that are not valid, passes, and
    only what is valid reaches the connector;
  - run on a session the contract did not check, the check fails with
    `a read with maxRows set to NaN was accepted`.
- **They fail with the previous code** (measured, restoring only `connector.ts` to main's):
  - 59 of the 494 tests of `@mixto/connectors` fail: the 11 of the limits in
    `connector.test.ts`, that of `maxRows: 0`, those of the suite that run the new check and each
    broken version (which now also fails in `limits`);
  - the suite of the six connectors of the repo fails, also the online spreadsheet;
  - the two API ones and the Postgres one of section 7 fail too.

## For the team

What changes, plainly:

1. **A limit that is not a finite number greater than 0 never reaches the connector.** A `NaN`, an
   infinity, a zero, a negative or something that is not a number is rejected earlier, with an error that says
   which limit and why. It holds for every method that receives limits, in all connectors. It is what
   you approved.
2. **The conformance suite checks it for all connectors**, with a new check
   (`limits`). It is what you approved.
3. **The API connector's fix stays** as a second defense, with its test. It is what you
   approved.
4. **The only thing it adds (proposal): also `maxResources` of `introspect`** (how many tables to ask for when listing the
   catalog), with the same rule. With a `NaN`, the warehouse delivered an empty catalog without warning.
5. **The contract stays at version 3** and there is nothing saved to convert.
6. **A bad limit is a failure of Mixto Lab, not of the asker** (proposal). Limits are always built by the
   platform, so the error is internal: the asker sees "Internal error" and the detail stays in the
   log. They are not required to be integers: that remains open.
7. **Each rejection leaves a line in the log** (the review's proposal): which connector, which
   method and which limit, with nothing of the connection. It is what makes point 6 true: before the
   review the detail did not reach the log.

## Changes from the review

A review of its own (2026-11-22), in another session and from scratch. One serious finding, of
maintenance (it loses no data and opens no access), fixed with its test. The minor ones stayed
in the review report, for an issue.

**The detail of the rejection did not reach the log (serious: the PR and this ADR claimed it did).**
Section 4 and "For the team" said that the asker sees "Internal error" and the detail stays in the
log, and that is why the error could be internal. Measured in the app, with a bad limit set on
purpose:

- In the catalog (`maxResources` as `NaN`), the response was `500 Internal error` and the log
  was left without a single line. The same, measured with the contract from before the fix, in the
  preview, the first load and the refresh of a resource (`maxBytesRead` as `NaN`).
- Read in the code, not measured: `errorResponse` (`apps/web/src/server/api.ts`) only notes
  errors that are not an `AppError`; and in a query, `query.run.failed` and the history keep
  only the reason (`invalid_limits`), without the limit, the method or the problem (`storedError`, in
  `query-run.ts`).

It was fixed in the contract, which is who detects the failure and has the context's log: the
session writes `connector.invalid_limits` before throwing (section 4). So it does not depend on every
caller, of today or later, taking the error to a place that notes it. With the fix, the same
measurement leaves one line per rejection and the response stays without detail. Three new tests in
`connector.test.ts`; two fail without the fix and the third checks that the line comes out only with a
rejection for limits. `@mixto/connectors` is left at 497 tests.

**What the review checked and holds** (measured, except where it says read):

- **No path escapes** (read). The app opens sessions in a single place (`connection-vault.ts`), with
  the connector of the registry (checked) wrapped in `guardConnector`. Those that build limits (the
  engine, the jobs, the load, the files and the catalog) come from the configuration, which asks for
  integers of 1 or more, from constants or from `Math.max(1, …)`.
- **Each part of the rule goes red if broken.** Removing one at a time `introspect`, `execute`,
  `read`, `start` and `collect` from `LIMITED_REQUEST_AT`, 16 to 47 tests fail, and in all of them
  the suite's `limits` check fails. The same letting through an infinity, a 0, a negative or an
  unchecked `maxBytesRead`. Without the `NaN` branch or without the frozen copy the contract's tests
  fail.
- **What the PR claims reproduces.** With main's `connector.ts`, 59 of 494 fail. With
  `readWithinBudget` as it was before the review the direct reader test with `NaN` fails,
  and with `readBody` broken its two tests fail. In Postgres, without the `NaN` branch or without
  the clamp of `serverTimeout` the deadline test fails. `pnpm conformance:connectors`: 9
  harnesses, 0 failing.
- **The wrapper changes nothing else.** The connector's error arrives as is (the same object,
  also if thrown without awaiting), the result is the same object and extra arguments pass.
  Read: no connector reads from `limits` anything outside the four.
- **A bad limit loses no data.** A refresh with `maxBytesRead` as `NaN` leaves the previous
  table whole and ready, and the following refresh works. A first load leaves no table.
- **The materialization store, measured with each bad value** (still open, minor): with a
  bad deadline it cuts with `timeout`; with `maxRows` as `NaN`, infinite or absent it delivers all
  rows (3000 of 3000) and the cut is left only in the engine; with infinite `maxBatchRows` it delivers a
  single batch. No caller sends those values, and the engine cuts the same by rows, bytes and time.
- **An enormous finite limit** (still open, minor; read, not measured): Postgres clamps its deadline
  (that does have a test), and the warehouse stops sending its cap of billed bytes above 9e15 but keeps
  comparing the estimate. The configuration does not allow more than 1e15 bytes.
