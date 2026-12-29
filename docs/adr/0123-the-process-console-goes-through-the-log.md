# 0123. The process console goes through the log

Date: 2026-11-23. Status: accepted, reviewed. Fix (N4, boundary F1-5), which
comes from minor one 3 of the review (ADR 0117). It touches the F1 criterion "No
secret comes out through the API, logs, errors or audit". It touches no path of
`docs/templates/sensitive-routes.md`. What is marked as a proposal was not asked for.

## What was happening

The error of a query that fails is built by the data layer (`DrizzleQueryError`) with the values
that were sent: in its message (`Failed query: <consulta>\nparams: <valores>`) and in its property
`params`. The app's log already covered it (`redact` writes the query without the values), but
only what goes through the log.

An error that nobody catches in a page, a route or an action does not go through the log: Next
prints it with `console.error(error)`, and Node shows it whole, with its message, its properties and its
cause. With the sessions table locked and a short query deadline, reading the session fails
and the process output says `params: <token de la cookie>,2592000`. It was reproduced on the account
page, on the route that identifies again with the provider and on the action of identifying with the
password.

Besides, the Postgres message can repeat a received value even if the query does not show it:
`invalid input syntax for type uuid: "<valor>"` (class 22), `syntax error in tsquery: "<valor>"`
(class 42).

Next prints these errors in several places: when a page, an action or a route fails (and only
afterwards it calls `onRequestError`), when the server fails, in errors and promises that nobody
caught in the process, and in what runs after answering (`after`). All of them go through the console.

## Decision

### 1. The process console comes out as log lines

`routeConsoleThroughLog()` (in `packages/core/src/log.ts`, next to the log) changes the methods
of the console that print values. `register()` in `apps/web/src/instrumentation.ts` calls it,
before loading the app's startup. Next waits for `register()` before serving.

- Each call comes out as **one JSON line** of the log, `msg: "console.<método>"`. What is text
  or a number goes in `text`, with the format marks (`%s`, `%d`…) applied. Objects and
  errors go in `args` without being turned into text, and the log covers them by their shape: a query
  error comes out with the query and without `params`. If a format mark receives an object, the mark
  stays in `text` and the object goes to `args`: an object is never turned into text here.
- The line is handed to the method that was there before (the `log` one for standard output, the `error`
  one for the error output), without writing on its own. What Next put in the console earlier keeps working.
- Each method keeps doing its own thing:
  - `assert` writes only if its first argument is false.
  - `group` writes its title and does not move the indentation, so no line starts with spaces.
  - `trace` carries the steps of its trace in `stack`.
  - `dir` and `table` write the value, not their options.
  - `count`, `timeLog` and `timeEnd` are not changed: they write through `this.log`, which is the new one, and what is
    theirs comes out covered the same.
  - `countReset`, `time`, `groupEnd`, `clear`, `profile` and `timeStamp` do not print values and are left
    as they are.
- The app's own log writes directly to the output (`process.stdout.write`): its lines do not
  go through the console and are not wrapped again.
- Calling it twice on the same console does not change it twice: the mark goes on the console, with
  a `Symbol.for` key, because the app loads this module more than once in the same process.
  It returns what undoes it. Importing the module changes nothing.
- Only on Node. In the edge runtime nothing is changed: the database is not queried there.

### 2. The Postgres message is written only for a closed list of classes

An error with a SQLSTATE code (five digits or capitals) writes its message only if its class
(the first two characters) is in a closed list, checked with real errors:

| Class | What it is           | Example message                                                          |
| ----- | -------------------- | ------------------------------------------------------------------------ |
| 08    | Connection, protocol | `bind message supplies 1 parameters, but prepared statement…`            |
| 23    | Integrity            | `duplicate key value violates unique constraint "x"` (value in `detail`) |
| 25    | Transaction state    | `current transaction is aborted…`                                        |
| 40    | Rollback             | `deadlock detected`, `could not serialize access…`                       |
| 55    | Object not available | `could not obtain lock on row in relation "t"`                           |
| 57    | Intervention         | `canceling statement due to statement timeout`                           |

- Any other class writes `[redacted]` in place of the message, and keeps the code and the
  names the error brings: routine, schema, table, column, type and constraint. The trace is rebuilt
  with the covered message.
- Left out on purpose: 22 (it repeats the value), 42 (`tsquery`, `regclass` and `set_config`
  repeat the value), P0 (the text of a `RAISE` is written by whoever makes the function) and 53, which
  could not be provoked in the tests. What was not checked does not go in.
- `detail` is never written: the repeated row or key goes there.
- The Postgres error is recognized by its shape: it brings `severity` and a code of five digits or
  capitals. Not by the name of its class, which may come shortened in the built app. Without
  `severity`, a five-letter code is from elsewhere (`EPIPE`, `EPERM`, from Node) and its message is
  written as always.
- `cleanError` is that of `redact`, so this holds for everything that goes through it, not only in the
  log. Outside the log it is used by `describeFailure`, the reason saved for a failed run of
  a job: there too the message of a class from outside is left `[redacted]`. The
  audit passes through `redact` the before and the after of a change, which are not errors.

### 3. Next's `digest` (proposal)

When Next shows a 500, it puts on the error a `digest`, which whoever opened the page also sees. The
log writes it, only if it is digits, to find the line of that error. A redirect
carries the address in its `digest` and it is not written.

## What is assumed, and what happens if it fails

- **That everything Next prints goes through the console methods, and that nobody saved one of those
  methods before `register()`.** If a future version writes directly to the output, or a library
  saved `console.error` when loading earlier, that is printed as before this fix: the value
  could come out that way. Nothing else is lost or changed. The walk
  `error-sin-atrapar.spec.ts` runs the output that is deployed and goes red if a query error
  comes out raw, so an upgrade of Next that changes this is seen there.
- **That the list of classes is right.** If a class of the list repeated a value in a message
  that was not tried, that value would come out. That is why the list has only what was checked. What is lost
  with the list is only diagnostics: the messages of the classes outside (22, 42, P0, 53 and the
  others), in the log and in the saved reason of a job that failed. A value is never leaked
  for being outside the list: the code, the names and the query without values still say what
  failed.
- **That a Postgres error brings `severity`.** The driver always puts it in the errors the
  server sends. If a new layer copied the code and not `severity`, its message would be written
  like that of any error (with `scrub`), and a value it repeated would come out. Whoever adds such a
  layer adds its case in `log.test.ts`.
- What Next prints before `register()` comes out as always: the version, the addresses and
  "✓ Ready". It brings no values, and no request is served before `register()` finishes. What
  it prints afterwards comes out as a JSON line.

## Discarded

- **The instrumentation's `onRequestError`.** Next calls it after printing the error, and it does not cover
  what it prints outside a request.
- **Catching the error in each route.** There are many, and a new one that forgets leaks again. It does not
  cover either what Next prints outside a request.
- **Changing `process.stdout.write`.** It receives text already built, where it cannot be known what is a value,
  and it would wrap the lines of the app's log again.
- **Changing how each class of error is shown** (`util.inspect.custom`). It covers only the classes that
  are known; a new error's class would be shown whole again.
- **The list the other way round (writing everything except the classes that repeat values).** A class that was not
  checked would write its message.

## What it costs

- `packages/core/src/log.ts` goes from 358 to 632 lines. It stays in the same file because
  `index.ts` already exports it whole; a separate file that `log.ts` re-exported would build a
  circular import.
- The Postgres messages of the classes outside are no longer read in the log or in the saved
  reason of a job that failed (see above).
- Each call to the console goes through `redact`. In production the console is little used: errors and
  Next's warnings.

## How it is tested

- `packages/core/src/log-console.test.ts`: a real Node console (`new Console`) with its two
  outputs in view; each method used for real, the hand-over to the previous method, the mark and the
  undo, and the counterpart (without the change, the console prints the token).
- `packages/core/src/log.test.ts`: one case per class of the list and per class outside, the
  five-letter code without `severity` (`EPIPE`), and the `digest`.
- `packages/db/src/log-query-errors.test.ts`: real errors against Postgres, with an invented password
  and key in the query (42P01, 22P02, 42601 of `tsquery`, 23505 and 57014).
- `apps/web/src/instrumentation.test.ts`: `register()` changes the console before loading the startup,
  and outside Node it does not.
- `apps/web/e2e/error-sin-atrapar.spec.ts`: the `standalone` output, with the sessions table locked,
  on a page, a route and an action; it reads all the process output (standard and error) and
  finds neither the token nor `params`. It also looks that the password typed in the action does not come out,
  in case Next printed what it received; today the action fails before using it, so that
  assertion has no breakage that turns it red. A route that catches the error writes its
  `api.failed` once and without wrapping.

## For the tasks that follow

- The app's code writes with the log (`createLogger`), not with the console. What goes through
  the console comes out as `console.<método>`, covered, but without the name of what happened.
- A SQLSTATE class enters the list only with a real checked error and its case in
  `log.test.ts` (and in `log-query-errors.test.ts` if it can be provoked against Postgres).
- A new process of the app that does not start through `register()` (another runtime, a separate worker)
  calls `routeConsoleThroughLog()` when starting.
- On upgrading the version of Next or Node, `error-sin-atrapar.spec.ts` is run: it is the one that sees whether it changed
  where an error is printed.

## What remains open

- Another change (maintenance, N3): with the database down, signing out deletes the cookie but leaves the session alive. It was
  seen while reproducing this issue; it is not from this task. Closed on 27-Dec-2026 by
  [ADR 0245](0245-without-deleting-the-session-there-is-no-sign-out.md).

## Changes from the review

Own review (Fable 5.2, high effort, 2026-11-23). It did not pass without serious ones: three, all three
fixed in `packages/core/src/log.ts`. Each has tests that fail with the code as it arrived
at the review: 10 in core (`log.test.ts` and `log-console.test.ts`) and 3 against a real Postgres
(`packages/db/src/log-query-errors.test.ts`).

1. **Serious, of the phase by the letter: the rebuilt trace let out values of the query.** To
   remove the message from the trace it was cut at the first `\n    at `. But the message goes first and
   can bring that very thing: a received value with a line break and an `at` with its indentation left in
   the trace everything that followed it.
   - With a real Postgres and a query built for the test: `select * from no_existe where a =
     $1 and b = $2`, with `"x\n    at y"` in the first value and a password in the second, it printed
     `at y,<contraseña>` in `stack`.
   - The same in the new branch of the covered message: a `22P02` with a value of several lines
     repeated it in the trace of the cause.
   - The review did not find in the product a query that today puts a free text of several
     lines before a secret: the tables with secrets (`session`, `account`) have identifiers in front.
     What came out today is the rest of that text and the values that follow it. It is of the
     phase because the promise names the trace, not because today there is a secret that comes out.
   - The cut was already in main for query errors; this PR extended it to the covered
     messages and promised that the trace does not repeat the message.
   - Now (`stackSteps`) it looks for where the message **ends**, which is known whole, and the steps
     only count if what follows is only `    at …` lines. If the message is not in the first
     line of the trace, or something else follows it, no step is written.
2. **Serious, of maintenance: a `RAISE` with a code of the list wrote its text.** P0 was left
   out because the text of a `RAISE` is written by whoever writes the function, but a
   `RAISE … USING ERRCODE` carries whatever code they want, also one of the list.
   - That of migration 0004 (`workspace % must keep at least one owner`, `check_violation`, class
     23) repeats the workspace's identifier. It is not a secret, but it belies that class 23 is
     checked without values.
   - With a real Postgres: a function with `raise exception 'repetido: %', v using errcode =
     'unique_violation'`, called with `$1`, wrote the received value.
   - The server says where the error comes from: the `routine` field of a PL/pgSQL `RAISE` is
     `exec_stmt_raise`. Now its message is not written, whatever its class. The code and the
     names (`constraint`, `table`) are still written.
3. **Serious, of maintenance: a huge value through the console brought the process down.** Node's
   console cuts what it prints (100 elements, 10,000 characters, the first bytes of a binary).
   The changed one wrote everything, down to 6 levels.
   - `console.error("x", new Uint8Array(64 MB))`: the process ran out of memory and died (with
     a 1 GB cap, exit 134). With Node's console: 1 ms and 371 bytes.
   - A 64 MB `Buffer`: 3.5 s with the process stopped and a line of 134 MB. Besides, its bytes
     came out one by one, without going through `scrub`.
   - Now the console lines carry caps (`Limits`): a binary comes out as
     `[binary N bytes]`, a collection is cut at 100 elements, a text inside an object at
     10,000 characters (first it is covered and then cut, so as not to split a secret) and the whole
     line at 10,000 values. What is cut is marked with `[truncated]`. The loose text of the
     call comes out whole, as in Node.
   - The caps are only the console's. The app's log and `redact` do not change: there whoever
     writes chooses their fields, and the audit saves whole what it is passed.

### What is assumed since the review, and what happens if it fails

- **That an error's message is the same one its trace was built with, or is not an initial piece of
  it.** If someone shortens the message afterwards, just before a `\n    at ` that came in a
  value, that piece would come out as if it were a step. Any other change of the message leaves the trace
  without steps: where it happened is lost, nothing comes out.
- **That the functions of the installation's database are PL/pgSQL.** It is the only thing the
  migrations create. A function in another language that raised an error with a code of the list and a value
  in the text would write it: its `routine` is another. Whoever adds another language adds its routine and its
  case.
- **That what the console cuts was not needed whole.** It is the same thing Node already cut. What is
  lost is diagnostics, and the `[truncated]` mark says it was cut.

### What the review provoked and was left as it was

- **Errors nobody waits for, in the `standalone` output.** With a preload that throws an error with
  the shape of a query: a rejected promise without `await`, an exception in `setTimeout`, in
  `setImmediate` and in `queueMicrotask`, and an `emit("error")` without a listener. Next prints all five
  through the console (its handlers of `unhandledRejection` and `uncaughtException`), they come out covered and the
  process keeps serving.
- **The six classes, with real errors.** `08P01`, `25006`, `25P02`, `40001`, `40P01`, `55P03`
  (with `nowait` and with `lock_timeout`) and `57014`, against Postgres 16: none repeats a value.
- **The edge.** `proxy.ts` runs on Node (the edge manifest comes out empty), renews the session and
  catches its error: the app's log writes it.
- **`describeFailure`.** The error of a person's query arrives wrapped by the connector
  (`SourceError`, with its `sourceMessage`), not as a Postgres error: what they see on screen does not
  change. Nobody shows `job_run.error`.
- **Main's tests and the gate.** `log.test.ts` only adds cases at the end. The gate,
  against the main the branch started from (`20a8736`), gives the figures the PR writes.

### Minor ones (not fixed here)

1. **A Node warning with the error already turned into text.** `process.emitWarning(error)` reaches the
   console as text (`(node:…) Error: Failed query: …\nparams: …`) and the value comes out. No
   path of the product, of Next or of the session library that does this with a
   query error was found.
2. **`describeFailure` leaves `error: [redacted]`, without the code,** when the top error is a
   Postgres one of a class outside. The log does carry the code; the saved reason does not.
3. **Classes 08, 25, 40 and 55 are tested with built errors,** not against Postgres. The review
   provoked them for real and they match, but that was not left as a test.
4. **Class 55 can repeat a received name** if it is that of an object that exists:
   `currval($1::regclass)` names the sequence and `set_config($1, …)` the parameter (`55000`,
   `55P02`).
5. **`console.trace` throws if `Error.prepareStackTrace` returns an object or a number**
   (`framesOf` calls `indexOf`), and the line is lost. Node's console did not throw. With an
   array, which is what the libraries that change it return, it does not throw: the trace comes out empty.
6. **What Node's console showed and the changed one does not:** a function or a class comes out as
   `null`, and `Headers` or `Response` as `{}` (Node: `Headers { 'x-uno': '1' }`). `console.log()`
   without arguments writes a JSON line and not an empty line.
7. **Next's lines carry their color codes** inside `text` (`\u001b[31m⨯`).
8. **The app's log still has no caps** and writes a `Buffer` byte by byte. There whoever writes
   chooses their fields; putting caps on it asks for looking first at what the audit saves.
9. **The PR says 33 breakages (31 of vitest and 2 of the walk)** and lists 29 and 2.
10. **Next prints an uncaught exception twice** outside a request (it has two
    handlers). It already happened before this fix; both come out covered.

## Migration and dependencies

No migration, no new dependency, no changes in `pnpm-lock.yaml`.
