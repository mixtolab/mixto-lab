# 0123. The process console goes through the log

Phase and task: F1

Date: 2026-11-23. Status: accepted, reviewed. Fix (N4, boundary F1-5), from minor finding 3 of the
review (ADR 0117). It touches F1 criterion "No secret comes out through the API, logs, errors or audit".
It touches no path in `docs/templates/sensitive-routes.md`. Anything marked as a proposal was not
requested.

## What was happening

A failed query's error is built by the data layer (`DrizzleQueryError`) with the sent values: in its
message (`Failed query: <consulta>\nparams: <valores>`) and its `params` property. The app log already
masked it (`redact` writes the query without values), but only for what goes through the log.

An uncaught error in a page, route or action bypasses the log: Next prints it with
`console.error(error)`, and Node shows it whole, with message, properties and cause. With the sessions
table locked and a short query timeout, reading the session fails and the process output says
`params: <token de la cookie>,2592000`. Reproduced on the account page, the provider reauthentication
route and the password reauthentication action.

Also, a Postgres message can echo a received value even when the query does not show it:
`invalid input syntax for type uuid: "<valor>"` (class 22), `syntax error in tsquery: "<valor>"` (class
42).

Next prints these in several places: when a page, action or route fails (calling `onRequestError` only
afterwards), when the server fails, for uncaught errors and rejections in the process, and in
post-response work (`after`). All go through the console.

## Decision

### 1. The process console emits log lines

`routeConsoleThroughLog()` (in `packages/core/src/log.ts`, next to the log) replaces the console methods
that print values. `register()` in `apps/web/src/instrumentation.ts` calls it before loading app
startup. Next awaits `register()` before serving.

- Each call becomes **one JSON log line**, `msg: "console.<método>"`. Strings and numbers go in `text`,
  with format specifiers (`%s`, `%d`…) applied. Objects and errors go in `args` unstringified, and the
  log masks them by shape: a query error appears with the query and without `params`. If a specifier
  receives an object, the specifier stays in `text` and the object goes to `args`: an object is never
  stringified here.
- The line is passed to the previous method (`log` for stdout, `error` for stderr), not written
  directly. Whatever Next installed in the console keeps working.
- Each method keeps its behavior:
  - `assert` writes only if its first argument is false.
  - `group` writes its title without changing indentation, so no line starts with spaces.
  - `trace` puts its frames in `stack`.
  - `dir` and `table` write the value, not their options.
  - `count`, `timeLog` and `timeEnd` are unchanged: they write via `this.log`, which is the new one, so
    their output is masked too.
  - `countReset`, `time`, `groupEnd`, `clear`, `profile` and `timeStamp` print no values and are left as
    is.
- The app's log writes directly to output (`process.stdout.write`): its lines bypass the console and are
  not rewrapped.
- Calling it twice on one console patches once: the marker is stored on the console under a `Symbol.for`
  key, since the app loads this module more than once per process. It returns an undo function.
  Importing the module changes nothing.
- Node only. The edge runtime is left alone: it does not query the database.

### 2. Postgres messages are written only for a closed list of classes

An error with a SQLSTATE code (five digits or capitals) writes its message only if its class (first two
characters) is in a closed list, verified with real errors:

| Class | What it is           | Example message                                                          |
| ----- | -------------------- | ------------------------------------------------------------------------ |
| 08    | Connection, protocol | `bind message supplies 1 parameters, but prepared statement…`            |
| 23    | Integrity            | `duplicate key value violates unique constraint "x"` (value in `detail`) |
| 25    | Transaction state    | `current transaction is aborted…`                                        |
| 40    | Rollback             | `deadlock detected`, `could not serialize access…`                       |
| 55    | Object not available | `could not obtain lock on row in relation "t"`                           |
| 57    | Intervention         | `canceling statement due to statement timeout`                           |

- Any other class writes `[redacted]` instead of the message, keeping the code and the names the error
  carries: routine, schema, table, column, type and constraint. The stack is rebuilt with the masked
  message.
- Deliberately excluded: 22 (echoes the value), 42 (`tsquery`, `regclass` and `set_config` echo it), P0
  (a `RAISE` text is written by the function author) and 53, which could not be provoked in tests.
  Unverified classes stay out.
- `detail` is never written: that is where the duplicate row or key goes.
- A Postgres error is recognized by shape: `severity` plus a code of five digits or capitals, not by its
  class name, which may be minified in the built app. Without `severity`, a five-letter code is from
  elsewhere (Node's `EPIPE`, `EPERM`) and its message is written as usual.
- `cleanError` belongs to `redact`, so this applies to everything passing through it, not just the log.
  Outside the log, `describeFailure` uses it for the stored reason of a failed job run: there too an
  excluded class's message is `[redacted]`. Audit passes a change's before and after through `redact`,
  which are not errors.

### 3. Next's `digest` (proposal)

When Next shows a 500, it attaches a `digest` to the error, also shown to the page visitor. The log
writes it, only if all digits, to locate that error's line. A redirect's `digest` carries the URL and is
not written.

## What is assumed, and what happens if it fails

- **That everything Next prints goes through console methods, and nobody saved one before
  `register()`.** If a future version writes directly to output, or a library captured `console.error`
  by loading earlier, that prints as before this fix: the value could leak that way. Nothing else is
  lost or changed. The walkthrough `error-sin-atrapar.spec.ts` runs the deployed build and goes red if a
  query error comes out raw, so a Next upgrade changing this shows up there.
- **That the class list is right.** If a listed class echoed a value in an untried message, it would
  leak. Hence only verified ones are listed. The cost of the list is only diagnostics: messages of
  excluded classes (22, 42, P0, 53 and others), in the log and in a failed job's stored reason. No value
  leaks for being excluded: code, names and the valueless query still say what failed.
- **That Postgres errors carry `severity`.** The driver always sets it on server errors. If a new layer
  copied the code but not `severity`, its message would be written like any error's (through `scrub`),
  and an echoed value would leak. Whoever adds such a layer adds its case to `log.test.ts`.
- Next's pre-`register()` output prints as before: version, URLs and "✓ Ready". It carries no values,
  and no request is served before `register()` finishes. Later output is a JSON line.

## Discarded

- **The instrumentation's `onRequestError`.** Next calls it after printing the error, and it does not
  cover output outside a request.
- **Catching the error in each route.** There are many, and a new one that forgets leaks again. Nor does
  it cover Next's output outside requests.
- **Changing `process.stdout.write`.** It receives already-formatted text, where values cannot be
  identified, and would rewrap the app log's lines.
- **Changing how each error class is shown** (`util.inspect.custom`). Covers only known classes; a new
  one would print whole again.
- **An inverted list (writing all but value-echoing classes).** An unchecked class would write its
  message.

## What it costs

- `packages/core/src/log.ts` goes from 358 to 632 lines. It stays one file because `index.ts` already
  re-exports it whole; a separate file re-exported by `log.ts` would create a circular import.
- Messages of excluded Postgres classes no longer appear in the log or a failed job's stored reason (see
  above).
- Every console call goes through `redact`. The console is little used in production: errors and Next
  warnings.

## How it is tested

- `packages/core/src/log-console.test.ts`: a real Node console (`new Console`) with both outputs
  captured; each method actually used, delegation to the previous method, marker and undo, and the
  counter-case (without the change, the console prints the token).
- `packages/core/src/log.test.ts`: one case per listed and excluded class, a five-letter code without
  `severity` (`EPIPE`), and `digest`.
- `packages/db/src/log-query-errors.test.ts`: real Postgres errors, with a made-up password and key in
  the query (42P01, 22P02, 42601 of `tsquery`, 23505 and 57014).
- `apps/web/src/instrumentation.test.ts`: `register()` patches the console before loading startup, and
  does not outside Node.
- `apps/web/e2e/error-sin-atrapar.spec.ts`: the `standalone` build with the sessions table locked, on a
  page, route and action; it reads all process output (stdout and stderr) and finds neither token nor
  `params`. It also checks the action's typed password does not appear, in case Next printed its input;
  today the action fails before using it, so no breakage turns that assertion red. A route catching the
  error writes its `api.failed` once, unwrapped.

## For the tasks that follow

- App code writes through the log (`createLogger`), not the console. Console output appears as
  `console.<método>`, masked, but without an event name.
- A SQLSTATE class is added only with a verified real error and its case in `log.test.ts` (and
  `log-query-errors.test.ts` if provocable against Postgres).
- A new app process not starting via `register()` (another runtime, a separate worker) calls
  `routeConsoleThroughLog()` at startup.
- When upgrading Next or Node, run `error-sin-atrapar.spec.ts`: it detects changes in where errors are
  printed.

## What remains open

- Another change (maintenance, N3): with the database down, sign-out clears the cookie but leaves the
  session alive. Noticed while reproducing this issue; outside this task. Closed on 27-Dec-2026 by [ADR
0245](0245-without-deleting-the-session-there-is-no-sign-out.md).

## Changes from the review

Own review (Fable 5.2, high effort, 2026-11-23). It did not pass clean: three serious findings, all
fixed in `packages/core/src/log.ts`. Each has tests that fail on the code as it arrived at review: 10 in
core (`log.test.ts` and `log-console.test.ts`) and 3 against a real Postgres
(`packages/db/src/log-query-errors.test.ts`).

1. **Serious, phase-level by the letter: the rebuilt stack leaked query values.** To strip the message,
   the stack was cut at the first `\n    at `. But the message comes first and may contain exactly that: a
   received value with a newline and an indented `at` left everything after it in the stack.
   - With a real Postgres and a test query: `select * from no_existe where a = $1 and b = $2`, with
     `"x\n    at y"` as the first value and a password as the second, `stack` showed `at y,<contraseña>`.
   - Same in the new masked-message branch: a `22P02` with a multiline value echoed it in the cause's
     stack.
   - The review found no product query placing multiline free text before a secret today: secret-bearing
     tables (`session`, `account`) have identifiers first. What leaks today is the rest of that text and
     following values. It is phase-level because the promise names the stack, not because a secret leaks
     today.
   - The cut already existed in main for query errors; this PR extended it to masked messages and
     promised the stack would not repeat the message.
   - Now (`stackSteps`) it finds where the message **ends** (the whole message is known), and frames
     count only if what follows is solely `    at …` lines. If the message is not at the start of the
     stack, or something else follows, no frames are written.
2. **Serious, maintenance-level: a `RAISE` with a listed code wrote its text.** P0 was excluded because
   the function author writes `RAISE` text, but `RAISE … USING ERRCODE` carries any code, listed ones
   included.
   - Migration 0004's (`workspace % must keep at least one owner`, `check_violation`, class 23) echoes
     the space id. Not a secret, but it belies class 23 being verified as value-free.
   - With a real Postgres: a function with
     `raise exception 'repetido: %', v using errcode = 'unique_violation'`, called with `$1`, wrote the
     received value.
   - The server says where errors originate: a PL/pgSQL `RAISE` has `routine` `exec_stmt_raise`. Its
     message is now never written, whatever the class. Code and names (`constraint`, `table`) still are.
3. **Serious, maintenance-level: a huge value through the console crashed the process.** Node's console
   truncates output (100 elements, 10,000 characters, a binary's first bytes). The patched one wrote
   everything, 6 levels deep.
   - `console.error("x", new Uint8Array(64 MB))`: the process ran out of memory and died (with a 1 GB
     limit, exit 134). Node's console: 1 ms and 371 bytes.
   - A 64 MB `Buffer`: 3.5 s with the process blocked and a 134 MB line. And its bytes came out one by
     one, bypassing `scrub`.
   - Console lines now have caps (`Limits`): binaries appear as `[binary N bytes]`, collections truncate
     at 100 elements, strings inside objects at 10,000 characters (masked first, then cut, so a secret
     is not split) and the whole line at 10,000 values. Truncation is marked `[truncated]`. The call's
     loose text is kept whole, as in Node.
   - The caps apply only to the console. The app log and `redact` are unchanged: there the writer
     chooses fields, and audit stores what it is given in full.

### Assumptions since the review, and what happens if they fail

- **That an error's message is the one its stack was built with, or not a prefix of it.** If something
  shortened the message afterwards, right before a `\n    at ` from a value, that part would appear as a
  frame. Any other message change leaves the stack without frames: location is lost, nothing leaks.
- **That the installation database's functions are PL/pgSQL.** Migrations create nothing else. A
  function in another language raising a listed code with a value in the text would have it written: its
  `routine` differs. Whoever adds a language adds its routine and case.
- **That what the console truncates was not needed whole.** Node truncated the same. Only diagnostics
  are lost, and `[truncated]` shows it.

### Provoked by the review and left as is

- **Unawaited errors in the `standalone` build.** With a preload throwing a query-shaped error: a
  rejected promise without `await`, exceptions in `setTimeout`, `setImmediate` and `queueMicrotask`, and
  `emit("error")` without a listener. Next prints all five through the console (its `unhandledRejection`
  and `uncaughtException` handlers), masked, and the process keeps serving.
- **The six classes, with real errors.** `08P01`, `25006`, `25P02`, `40001`, `40P01`, `55P03` (with
  `nowait` and with `lock_timeout`) and `57014`, against Postgres 16: none echoes a value.
- **The edge.** `proxy.ts` runs on Node (the edge manifest is empty), renews the session and catches its
  error: the app log writes it.
- **`describeFailure`.** A user query's error arrives wrapped by the connector (`SourceError`, with
  `sourceMessage`), not as a Postgres error: what they see is unchanged. Nothing displays
  `job_run.error`.
- **Main's tests and the gate.** `log.test.ts` only appends cases. The gate, against the branch's base
  main (`20a8736`), gives the figures the PR states.

### Minor findings (not fixed here)

1. **A Node warning with the error already turned into text.** `process.emitWarning(error)` reaches the
   console as text (`(node:…) Error: Failed query: …\nparams: …`) and the value leaks. No path in the
   product, Next or the session library doing this with a query error was found.
2. **`describeFailure` leaves `error: [redacted]`, without the code,** when the top error is a Postgres
   error of an excluded class. The log has the code; the stored reason does not.
3. **Classes 08, 25, 40 and 55 are tested with constructed errors,** not against Postgres. The review
   provoked real ones and they match, but no test was left.
4. **Class 55 can echo a received name** if it names an existing object: `currval($1::regclass)` names
   the sequence and `set_config($1, …)` the parameter (`55000`, `55P02`).
5. **`console.trace` throws if `Error.prepareStackTrace` returns an object or a number** (`framesOf`
   calls `indexOf`), and the line is lost. Node's console did not throw. With an array, what libraries
   overriding it return, it does not throw: the stack comes out empty.
6. **Shown by Node's console but not the patched one:** a function or class appears as `null`, `Headers`
   or `Response` as `{}` (Node: `Headers { 'x-uno': '1' }`). `console.log()` with no arguments writes a
   JSON line, not an empty one.
7. **Next's lines keep their color codes** inside `text` (`\u001b[31m⨯`).
8. **The app log still has no caps** and writes a `Buffer` byte by byte. There the writer chooses
   fields; capping it needs first checking what audit stores.
9. **The PR states 33 breakages (31 vitest and 2 walkthrough)** and lists 29 and 2.
10. **Next prints an uncaught exception twice** outside a request (two handlers). Pre-existing; both are
    masked.

## Migration and dependencies

No migration, no new dependency, no `pnpm-lock.yaml` changes.
