# 0106. The contract checks the limits before they reach the connector

Phase and task: F1

Date: 2026-11-22. Status: accepted, reviewed. N4, contract the team approves, with the team's decision
of 22-Nov-2026: **the contract rejects them** (way out 1 of the issue). It changes the connector
contract ([ADR 0022](0022-connector-contract.md)) as point 4 of the second round ([ADR
0066](0066-second-round-of-the-connector-contract.md)) did with `read`'s options. It comes from the
review of [ADR 0072](0072-body-budget-and-503-in-the-api-connector.md). It touches sensitive routes:
`packages/connectors/src/` and tests in `packages/connector-*/src/`. Anything marked as a proposal was
not requested.

## What was happening

The contract did not check the limits a connector receives. Each connector had to defend itself against
a non-finite limit, and one that did not silently lost its cap: comparisons with `NaN` are always false,
so "have I exceeded it?" never says yes.

- **The API connector** read a 40 MiB body with a `NaN` budget (measured in the review). The review
  fixed it on its side: `readWithinBudget` and `readBody` fail closed instead of open.
- **The catalog** had the same gap through `maxResources`. Per the code: with `NaN`, the warehouse cuts
  the list with `slice(0, NaN)` and returns an empty catalog with `truncated` false (saying "there is
  nothing", without warning), and Postgres sends `NaN + 1` into its query.

## Decision

### 1. What a limit is

A finite number greater than 0: of type `number`, neither `NaN` nor infinite, and greater than 0 (`-0`
is excluded too). Fractions and very large numbers pass: the team decided "finite and positive", not
"integer" (see "What remains open").

### 2. Where it is checked

In the session `checkConnector` returns, which is the same one `defineConnector` returns and what the
app registers (`registry.register` runs everything through `checkConnector` again). Before, a `sql`
connector's session passed through unwrapped; now every family's is wrapped.

| Method       | What is checked                                                         |
| ------------ | ----------------------------------------------------------------------- |
| `execute`    | `request.limits`                                                        |
| `read`       | `request.limits`, and the options as before (ADR 0066, point 4)         |
| `start`      | `request.limits`                                                        |
| `collect`    | `request.limits` (the request is the second argument)                   |
| `introspect` | `request.maxResources` (proposal: the only thing it adds to the team's) |

- It also applies to methods the manifest does not declare (proposal). The caller just looks for the
  method and uses it (the engine calls `session.execute` if it exists), so every method present is
  checked.
- `estimate`, `check`, `stop` and `close` receive no limits: they pass through unchanged, with their
  `this`.
- In `read` the limits are checked first and then the options (proposal). If both are wrong, the limits
  error is raised.

### 3. What reaches the connector (proposal)

A new, frozen copy with only the contract's four limits (`maxRows`, `maxBatchRows`, `timeoutMs` and
`maxBytesRead`). `maxBytesRead` is optional and, if absent, stays absent. Each value is read only once:
an object that reads differently the second time (a `get` returning 10 and then `NaN`) cannot slip
through, because what was checked is what reaches the connector (there is a test). The rest of the
request (`sql`, `params`, `resource`, `upload`, `typeOverrides`) passes unchanged. Extra keys inside
`limits` do not get through. In `introspect`, the request arrives with its `maxResources` checked.

### 4. The error

`AppError` with code `internal`, reason `invalid_limits`:

```text
Invalid limits for "read" of connector "api": maxBytesRead is NaN. Every limit must be a finite number above 0
```

- `details`: `connector`, `method` and `problems`, one entry per limit with its name and problem:
  `missing`, `not_an_object` (for `limits` as a whole), `not_a_number`, `nan`, `infinite` or
  `not_positive`.
- The message describes each bad value: the number if it is a number (`NaN`, `Infinity`, `-5`) and the
  type if not (`is a string, not a number`). It never echoes a string.
- It carries nothing from the connection: neither data nor secrets. There is a test, including with the
  connector wrapped by `guardConnector`, which is how the app calls it.
- **Why `internal` and not `validation_failed`** (the builder's proposal, agreed with the coordinator).
  `read` options come from what a person saved, so that person can fix such an error. Limits are always
  built by the platform: the engine, the load, the jobs and the catalog. What a person requests through
  the API is validated earlier, as integers of 1 or more (`query-api.ts`). A bad limit is a platform
  failure, never the requester's. The API returns it as `500 Internal error`, without detail.
- **The detail stays in the log, and the contract writes it** (the review's proposal). Before throwing,
  the session writes an `error`-level line to the log of the context it was opened with (`context.log`,
  which in the app is the installation log, with the usual redaction):

  ```text
  connector.invalid_limits  connector, method, problems, detail
  ```

  `problems` is the `details` list (limit and problem) and `detail` is the error message, which echoes
  no string. The detector logs it because nothing else did: the API answers an internal `AppError`
  without writing anything, the query history keeps only the reason (`invalid_limits`, without the limit
  or method), and under an access policy the error is replaced with "The query failed". Without this
  line, a platform failure left no trace of which limit it was or where it came from. Only limit
  rejections are logged: mismatched options or connector errors take their usual path without it.

- The engine already used the reason `invalid_limits`, with `validation_failed`, for a limit a person
  requests (`narrowLimits`). It is the same rule from the other side, and the code says whose fault it
  is. Since internal errors go out without details, the interface never shows the engine's text for this
  one.

### 5. The contract version does not change

It stays at 3. The number describes what a connector declares, and the manifest does not change: a
connector written for 3 remains valid as is, and now gets more guarantees. The same happened with point
4 of ADR 0066, which did not bump the version on its own. No stored data depends on this: no file in
`packages/db` or `packages/core` names the version (searched), and limits are not stored with the
connector.

### 6. The conformance suite: `limits`

A new check, the 27th, between `row_limit` and `read_options`:

- For each method with limits the session has, it sends each limit with each invalid value (`NaN`,
  `Infinity`, `-Infinity`, `0`, `-1`, a string and `null`), each missing mandatory one, and a request
  without limits. Each must fail as `invalid_limits`. That is 32 requests per method.
- With `async_jobs`: it launches and collects a real, finished job. Then it collects it with valid
  limits, and it must return its rows.
- With `catalog`: `introspect` with each invalid `maxResources`, and without it.
- At the end, the same session reads the `types` table and must return its rows: no rejection left it
  busy.

Like `read_options`, no connector can fail it: the contract enforces it. Its purpose is that a contract
change that stops checking limits makes every connector's suite fail. With the previous `connector.ts`,
it fails for the repo's six connectors and the fakes. How the counts change:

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

The template adds it to its required minimum (`testing/required-checks.ts`). The online spreadsheet's
copy was not touched: the check runs anyway and passes.

### 7. What stays the same in the connectors

No connector code changes.

- **The API connector** keeps its fix (`readWithinBudget` and `readBody`) as a second line of defense.
  Its two tests with a `NaN` or infinite budget now test two things separately. Through the session, the
  contract rejects the request and nothing reaches the network. Calling the reader directly
  (`readResource`), bypassing the contract, the 16 MiB cap still holds. If `readWithinBudget` is
  deliberately broken with the pre-review calculation, the direct test goes red (measured).
- **Postgres** still clamps its deadline (`serverTimeout`), with its test. A query with an infinite
  deadline through the session now expects the contract's rejection.

## What changes for existing data

Nothing. No stored document carries connector limits or the contract version, and there is no
conversion. The change is that a request with a bad limit now fails instead of running.

## What it costs

- **A caller with a bad limit fails.** There is none in the product today (see "What is assumed" below).
  The app's tests (1423 as of the last merge of main) pass unchanged.
- **Tests that already existed and changed**:
  - `connector.test.ts`: the `sql` session is no longer the same object the connector returned. The test
    now checks that everything is passed through with its `this`.
  - `memory-connectors.test.ts`: `maxRows: 0` used to give an empty result and is now rejected.
  - The two API ones and the Postgres one, those of section 7.
  - The fixed counts of the suite: in `@mixto/connectors` (`conformance.test.ts` and
    `command.test.ts`), in the conformance tests of API, warehouse, Postgres and files, and in
    `verificacion/` of the template (`minimo-de-comprobaciones` and `conversion-a-sql`).
- **Each call copies** the limits and the request. It is four numbers: negligible.

## What is assumed, and what happens if it fails

- **Every product caller sends finite limits greater than 0.** Checked by reading each session call:
  - the engine (`executeQuery`: `Math.max(1, …)` in the deadline, `Number.MAX_SAFE_INTEGER` as the cap of
    rows with a row filter);
  - the jobs (`query-jobs.ts`: `Math.max(1, …)`, and what is saved is validated with integers of 1 or
    more);
  - the load and the preview of resources and files (`resource-load.ts`, `files.ts`: caps from the
    configuration, which is validated as integers of 1 or more);
  - the catalog (`catalog.ts`: `Math.min(tope, CATALOG_MAX_RESOURCES)`).

  Measured: the app, engine and platform tests pass unchanged. If a caller sends a bad one anyway, the
  request fails with an internal error visible in the log, without reading anything from the source. No
  data is lost or corrupted: that is exactly the goal.

## What remains open

- **Integers are not required.** The team decided "finite and positive", and the coordinator agreed not
  to add "integer" (22-Nov-2026). Today, with a fraction, a connector can deliver a batch larger than
  `maxBatchRows`: with 1.5, the template produces batches of 2 rows (it cuts when the batch reaches 1.5
  or more). Or the source may reject the request, since the warehouse passes the page size to its API.
  No caller sends fractions. No data is lost: it is either a visible error or a larger batch.
- **A very large finite limit passes the rule**, for example a deadline over 24.8 days, the maximum of a
  Node timer. Each connector's own tests define what it does with it (Postgres clamps it). No caller
  sends one.
- **The materialization store** (`packages/platform/src/materialization/`) returns a session that does
  not go through `checkConnector`, so this check does not cover it. Its limits are built by the engine,
  like a connector's. It could use `assertExecutionLimits`, which is exported. It was not touched
  because it belongs to another thread: another change, merged into main meanwhile, did not change this.
- **The copy of `required-checks.ts` of the online spreadsheet** does not require `limits`. The check
  runs anyway and passes. It will be added when that connector is next touched.

## For the tasks that follow

- **Connector authors:** limits and `maxResources` arrive already checked, like options. No need to
  check them. A cheap defense of your own, like the API connector's, does no harm.
- **Whoever adds a method to the session that receives limits:** adds it to `LIMITED_REQUEST_AT`
  (`connector.ts`) and to the `limits` check (`checks.ts`), with its test in `connector.test.ts`.
- **Whoever adds a limit to `ExecutionLimits`:** adds it to `EXECUTION_LIMIT_KEYS` and to
  `parseExecutionLimits` (`limits.ts`). If it is mandatory, it is a contract change with its version.
- **The materialization store:** see "What remains open".

## How it is tested

- **The contract** (`packages/connectors`):
  - `connector.test.ts`, "los límites de cada llamado":
    - each limit with each bad value, in `execute`, `start`, `collect` and `read`, never reaches the
      connector;
    - missing values, and a request without limits or that is not a request;
    - the error names the limit and why, without echoing a string;
    - the frozen copy, without extra keys;
    - the changing `get`;
    - a method the manifest does not declare;
    - the session still works after a rejection;
    - `read`, with limits and options;
    - `maxResources` of `introspect`;
    - the error does not show the connection, also with `guardConnector`.
    - each rejection leaves its log line, and only limit rejections; the line does not show the
      connection either (all three from the review).
  - `limits.test.ts`: the check on its own.
- **The suite** (`conformance.test.ts`, "los límites de cada llamado"):
  - with `memory-sql` and `memory-rows`, the suite sends each method invalid limits, passes, and only
    valid ones reach the connector;
  - run on a session the contract did not check, the check fails with
    `a read with maxRows set to NaN was accepted`.
- **They fail with the previous code** (measured, restoring only `connector.ts` to main's):
  - 59 of the 494 `@mixto/connectors` tests fail: the 11 limits tests in `connector.test.ts`, the
    `maxRows: 0` one, the suite tests that run the new check and each broken version (which now also
    fails `limits`);
  - the suite fails for all six repo connectors, the online spreadsheet included;
  - the two API tests and the Postgres one from section 7 fail too.

## For the team

What changes, plainly:

1. **A limit that is not a finite number greater than 0 never reaches the connector.** A `NaN`,
   infinity, zero, negative or non-number is rejected earlier, with an error saying which limit and why.
   It applies to every method that receives limits, in all connectors. This is what you approved.
2. **The conformance suite checks it for all connectors**, with a new check (`limits`). This is what you
   approved.
3. **The API connector's fix stays** as a second defense, with its test. This is what you approved.
4. **The only addition (proposal): `introspect`'s `maxResources` too** (how many tables to request when
   listing the catalog), under the same rule. With a `NaN`, the warehouse returned an empty catalog
   without warning.
5. **The contract stays at version 3** and there is no stored data to convert.
6. **A bad limit is Mixto Lab's fault, not the requester's** (proposal). Limits are always built by the
   platform, so the error is internal: the requester sees "Internal error" and the detail stays in the
   log. Integers are not required: that remains open.
7. **Each rejection leaves a line in the log** (the review's proposal): which connector, which method
   and which limit, with nothing of the connection. It is what makes point 6 true: before the review the
   detail never reached the log.

## Changes from the review

A review of its own (2026-11-22), in another session and from scratch. One serious finding,
maintenance-level (it loses no data and opens no access), fixed with its test. The minor findings stayed
in the review report, for an issue.

**The rejection detail did not reach the log (serious: the PR and this ADR claimed it did).** Section 4
and "For the team" said the requester sees "Internal error" and the detail stays in the log, which is
why the error could be internal. Measured in the app, with a deliberately bad limit:

- In the catalog (`maxResources` as `NaN`), the response was `500 Internal error` and the log had not a
  single line. The same, measured with the pre-fix contract, in the preview, first load and refresh of a
  resource (`maxBytesRead` as `NaN`).
- From reading the code, not measured: `errorResponse` (`apps/web/src/server/api.ts`) only logs errors
  that are not an `AppError`; and in a query, `query.run.failed` and the history keep only the reason
  (`invalid_limits`), without the limit, method or problem (`storedError`, in `query-run.ts`).

It was fixed in the contract, which detects the failure and has the context's log: the session writes
`connector.invalid_limits` before throwing (section 4). So it does not depend on every caller, present
or future, routing the error somewhere that logs it. With the fix, the same measurement leaves one line
per rejection and the response still carries no detail. Three new tests in `connector.test.ts`; two fail
without the fix and the third checks that the line only appears for limit rejections.
`@mixto/connectors` now has 497 tests.

**What the review checked and holds** (measured, except where it says read):

- **No path escapes** (read). The app opens sessions in one place (`connection-vault.ts`), with the
  registry's (checked) connector wrapped in `guardConnector`. The values the limit builders (engine,
  jobs, load, files and catalog) use come from the configuration, which requires integers of 1 or more,
  from constants or from `Math.max(1, …)`.
- **Breaking any part of the rule turns it red.** Removing `introspect`, `execute`, `read`, `start` and
  `collect` from `LIMITED_REQUEST_AT` one at a time makes 16 to 47 tests fail, the suite's `limits`
  check among them each time. The same when letting through infinity, 0, a negative or an unchecked
  `maxBytesRead`. Without the `NaN` branch or without the frozen copy the contract tests fail.
- **What the PR claims reproduces.** With main's `connector.ts`, 59 of 494 fail. With the pre-review
  `readWithinBudget`, the direct reader test with `NaN` fails, and with `readBody` broken its two tests
  fail. In Postgres, without the `NaN` branch or `serverTimeout`'s clamp the deadline test fails.
  `pnpm conformance:connectors`: 9 harnesses, 0 failing.
- **The wrapper changes nothing else.** The connector's error arrives as is (the same object, including
  when thrown synchronously), the result is the same object and extra arguments are passed through.
  Read: no connector reads anything from `limits` beyond the four.
- **A bad limit loses no data.** A refresh with `maxBytesRead` as `NaN` leaves the previous table intact
  and ready, and the next refresh works. A first load leaves no table.
- **The materialization store, measured with each bad value** (still open, minor): with a bad deadline
  it cuts off with `timeout`; with `maxRows` `NaN`, infinite or absent it returns all rows (3000 of
  3000), leaving only the engine to cut; with infinite `maxBatchRows` it delivers a single batch. No
  caller sends those values, and the engine still cuts by rows, bytes and time.
- **A huge finite limit** (still open, minor; read, not measured): Postgres clamps its deadline (that
  one has a test), and the warehouse stops sending its billed-bytes cap above 9e15 but still compares
  the estimate. The configuration does not allow more than 1e15 bytes.
