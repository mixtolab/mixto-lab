# 0022. Connector contract

Date: 2026-11-18. Status: approved by the team on 2026-11-18, with all the proposals (a
one-time contract). Task 1 of F1. What is marked as a proposal was not asked for. Reviewed in a
new session on the same day: what changed is in "Changes from the review", and the team approved those
changes on 2026-11-18.

What was asked: the contract any data source meets to connect to the product, in
`packages/connectors`: manifest, methods, ten common types and seven error classes. It is finished
when a fake connector, in memory, compiles against the contract and registers.

## Decision

**A connector is three things.** Its manifest, `test` (tests a connection) and `open` (opens a
session). The other methods go on the session. The connector stores nothing between sessions and does not
see anything of the app: it receives its connection data already validated and a context with the signal to
cancel, the network door and the log.

**The manifest is plain data**, without functions: it goes out through the API as is. It declares:

| Part                                           | What it says                                                                       |
| ---------------------------------------------- | ---------------------------------------------------------------------------------- |
| `contract`                                     | For which version of the contract it was written. Today, 1.                        |
| `id`, `version`, `name`, `description`, `icon` | Identity. Texts go in Spanish and English.                                         |
| `family`                                       | `sql` (the source runs the query), `tabular` or `api` (the source delivers rows).  |
| `config.fields`                                | The connection's fields, with which are secret.                                    |
| `dialect` (only `sql`)                         | Quotes of names and their escape, parameter style and how to limit.                |
| `resource` (only `tabular` and `api`)          | The fields that say what is read, and whether the content is uploaded by a person. |
| `capabilities`                                 | What it knows how to do.                                                           |
| `requirements`                                 | What it requires of the installation.                                              |
| `settingsVersion`                              | The version of what is saved of this connector.                                    |

**Six capabilities**: `catalog` (listing resources and columns), `estimate` (cost without running),
`cancel` (canceling stops the work in the source), `streaming` (delivers without having everything in
memory), `read_only_session` (opens the session read-only) and `async_jobs` (launches a
query and collects it later). The three that depend on running a query (`estimate`,
`read_only_session`, `async_jobs`) are only of the `sql` family.

**Three requirements**: `outbound_network`, `native_binaries` and `local_disk`.

**The session's methods come from what is declared**, and the compiler requires it: a connector that
declares a capability and does not bring its method does not compile.

| Declares                  | The session has                          |
| ------------------------- | ---------------------------------------- |
| `sql` family              | `execute(consulta, parámetros, límites)` |
| `tabular` or `api` family | `read(recurso, opciones, límites)`       |
| `catalog`                 | `introspect`                             |
| `estimate`                | `estimate`                               |
| `async_jobs`              | `start`, `check`, `collect` and `stop`   |
| always                    | `close`                                  |

**Values are never pasted into the query's text.** They travel apart, with their type. The
dialect says how the source receives them: with a number (`$1`), in order (`?`), with a name (`@p1`)
or `inline`. With `inline` the source has no parameters and the connector is obliged to deliver
`literal`, its escape function. A list of values is expanded by the engine: one mark per value.

**A result is read in batches**: `columns`, `next()` (a batch or `null`), `stats()` and
`close()`. Whoever asks for it always closes it. The limits (`maxRows`, `maxBatchRows`,
`timeoutMs`, `maxBytesRead`) are enforced by the engine counting; the connector receives them to
ask the source for less work when it can.

**Ten common types, each with a single way of traveling**, that fits in JSON without losing anything:

| Type       | How it travels                                                               |
| ---------- | ---------------------------------------------------------------------------- |
| `text`     | Text.                                                                        |
| `integer`  | Number if it fits exactly; if not, text with its digits.                     |
| `decimal`  | Always text, with its decimals: `-1234.5600`.                                |
| `float`    | Number.                                                                      |
| `boolean`  | `true` or `false`.                                                           |
| `date`     | `AAAA-MM-DD`.                                                                |
| `datetime` | `AAAA-MM-DDTHH:mm:ss`, with `Z` at the end if it is an instant (always UTC). |
| `time`     | `HH:mm:ss`.                                                                  |
| `json`     | A JSON value.                                                                |
| `binary`   | Text in base64.                                                              |

Any of them can be null. What the type cannot represent (NaN, infinities, years outside
0001 to 9999) arrives as null. `toCommonValue` does the conversion and `isCommonValue` checks it.

**Seven error classes**, as `SourceError`: `configuration`, `authentication`, `permission`,
`syntax`, `limit_exceeded`, `timeout` and `unavailable`. Each one carries a fixed message, written
by the connector, and apart the source's original message. The class and the fixed message go out through
the API to anyone who receives the error. The original message does not: it can name tables or bring
the value of a row, so only the route delivers it to whoever has permission to see it. What
a connector throws that is not a `SourceError` is treated as a failure of the connector: it goes out as an
internal error, without detail.

**The connection test returns a diagnosis by steps**: `resolve`, `connect`,
`authenticate`, `read` and `write_check`, each one passed, failed or was skipped, with the error of the one that
failed. It also says whether the credential can write: `detected`, `not_detected` or `unknown`.

**The registry** (`createConnectorRegistry`) checks each connector on noting it, rejects a repeated
`id` and delivers the manifests ordered.

**A fake connector of each class** lives in `@mixto/connectors/testing`, over an in-memory
source with accounts, tables and jobs: `memory-sql` declares the six capabilities and
`memory-rows` reads resources and uploaded content. The data are made up.

## Proposals (they were not asked for)

The team approved them all on 2026-11-18, as they were. The review then changed two points of
what was approved: who sees the source's original message and how quoted names are escaped.
The team approved both changes on the same day (see "Changes from the review").

- **Sessions.** The plan listed the loose methods, each with the connection's data.
  Here `open` returns a session and the methods go on it. That way the engine reuses
  connections, decides how many to open and always closes them, and the read-only mode and
  cancellation have somewhere to live. A session attends one call at a time.
- **Declared fields instead of a Zod schema per connector.** The plan said "Zod schema".
  A Zod schema is code: it does not travel through the API or say how to draw a form. The connector
  declares a list of fields of five classes (text, secret, integer, yes or no, closed list)
  and from that single list come the form, the validation, what is encrypted and the types at compile time.
  Zod is still used inside to check the manifest.
- **The connector's texts go in its manifest**, in Spanish and English required. Adding a
  connector does not touch the app's language files.
- **`settingsVersion` and conversions.** What is saved of a connector carries a version, the same as every
  document (ADR 0005). Changing its fields requires raising it and delivering the conversion of each
  previous version; without it the connector does not register. What was saved by a newer version
  is rejected, not guessed.
- **The network door.** A connector never opens a connection on its own: it asks
  `context.network.endpoint` for the destination or uses `context.network.fetch`. There destinations are checked (task
  4), and it is the point of "transport" the plan asked for: a tunnel is added there without touching any
  connector.
- **New error code in `core`: `source_error`, status 424.** That way the failure's class and
  the connector's fixed message go out through the API instead of remaining an internal error. 424 was
  chosen and not 502 because proxies tend to replace the response of a 502 with a page
  of their own.
- **The exact form of each type**: the integer as a number when it fits, the `Z` that distinguishes an
  instant from a wall-clock time, the fraction of a second without trailing zeros, and null for what
  cannot be represented. The plan only fixed that large integers and decimals travel as text.
- **Jobs collected later** as four methods with a receipt that is saved and
  serves from another session. It is what a long query needs in serverless mode (task 11).
- **Resource options, uploaded content and corrected types.** `read` receives the options
  declared in `resource.fields`, the content a person uploaded (`upload`) and the types
  they corrected by hand (`typeOverrides`). Task 17 confirms or adjusts these last two.
- **Parameters can be of eight types**: all except `json` and `binary`.
- **The dialect does not declare types.** The plan named them. The translation of types is done by the
  connector in code and each parameter travels with its common type, so the engine does not
  need them. If the editor or the agent ask for them, they are added as an optional datum.
- **Contract version in the manifest** (`contract: 1`). A connector written for another
  version is rejected on registering it with a clear message.
- **The icon is an optional SVG** the interface shows only as an image, never inserted into
  the page.
- **Caps**: 64 fields, texts of 500 characters, source message of 4,000, numbers of
  1,000 digits.

## Changes from the review (2026-11-18)

Another session reviewed the contract from scratch. The first two change what the team had approved:
the review proposed them and the team approved them on 2026-11-18. The rest are fixes.

- **The source's original message no longer goes out through the API on its own.** Before it went in the public
  detail of every `source_error`. A source answers things like "it is not a number: (the value)",
  with the datum of a row, or names tables the person cannot see: whoever only looks at a
  page would have received it, and task 25 promises that a datum without permission does not come out by any
  path. Now the public error brings the class and the connector's fixed message. The original goes
  in the error (`sourceMessage`) and in `toSourceErrorData`, and the route adds it for whoever edits
  the query or administers the connection. The connection test's diagnosis still
  brings it, because it is for whoever administers the connection.
- **The dialect declares how a quoted name is escaped** (`identifierEscape`: `doubled` or
  `backslash`), without a default value. Before the quote was always repeated. In sources that
  read the backslash as escape inside a quoted name, that does not enclose the name: one
  built on purpose closed the quotes and went on as a query. Among F1's references
  there is one such source (task 15).
- The checked connector (`checkConnector`, `defineConnector`, the registry) enforces two
  promises on each call: `test` and `open` receive the connection's data validated against
  the manifest's fields, and the session `open` delivers brings `close` and each declared
  method. Before they were rules the caller had to remember.
- The control characters rejected in a one-line field and in a name now include
  the second control block and the line and paragraph separators.
- A JSON with more than 64 levels arrives as null, the same as the rest of what a type cannot
  represent. Before it made the whole query fail as a connector error.
- `localize` with a regional variant the connector does not bring (`es-419`) delivers the language
  (`es`) before falling to English.
- What was implicit was written down: the context's signal cancels only the test or the
  opening; while a result is still open, the session is busy; and an error's fixed
  message brings no names or values of the source.

Reviewed and without changes: declared fields instead of a Zod schema per connector and the
dialect without types hold up. No problem of `fields.ts` names a value, `placeholder`
only writes plain names, and the types that tie the session to the manifest (`SessionOf`,
`AnyConnector`) do what they say.

## What it costs

- A form that does not fit in five field classes cannot be declared. The known case is
  entering a source with a permission window (OAuth with redirect). It is not in F1; when
  it arrives, a field class is added.
- Declaring the fields with their texts in two languages is longer than a schema.
- The types that tie the session to the manifest are dense to read. In exchange, the error appears at
  compile time and not in production.
- `introspect` returns the catalog at once, up to a cap, and warns if it was cut. There is no
  way to ask for only a part (a schema, what matches a search). In a source with
  more resources than the cap, what is left out cannot be explored. If task 7 needs it,
  it is added as an optional datum of the request (noted by the review).

## For the tasks that follow

- **Task 2 (conformance suite).** It starts from `@mixto/connectors/testing`. It must check with
  `missingSessionMethods` that the session meets what is declared, with `isCommonValue` that each value
  comes in its single form, that the result respects the batch protocol, that `literal`
  withstands the list of malicious inputs, and require a saved example for each previous
  `settingsVersion`. The list of malicious inputs must also attack names:
  create in the test source a table or column with quotes and backslashes in the
  name and read it quoted with `quoteIdentifier`, to check that the declared `identifierEscape`
  is the source's. And check that the fixed message of an error does not repeat what was
  sent to the source.
- **Task 3 (connections and secrets).** `splitSecrets` separates what is encrypted. What is saved is
  read with `readStoredConfig`. The contract hides passwords written inside an address;
  it remains to remove from errors and logs the connection's secrets by their value, before they
  go out anywhere. That also covers a password written as `clave=valor` in the
  source's message, which the contract does not recognize.
- **Task 4 (network destinations).** It implements `ConnectorNetwork`. A rule preventing a
  connector from importing the network directly is advisable.
- **Task 6 (form).** It is drawn from `config.fields`: `advanced` folds, `visibleWhen`
  shows or hides, `example` goes in gray, and a `multiline` secret accepts a key file.
- **Task 9 (engine).** It enforces the limits by counting, even if the connector does not respect them, and
  uses `quoteIdentifier`, `qualifiedName` and `placeholder` to build the query. The result's size
  cap is its own: it does not travel to the connector. It notes each source failure complete
  (`toSourceErrorData`) in the history and in the log, because the general log does not bring
  the original message.
- **Routes that return a source failure (6, 9, 13).** The public error does not bring the
  original message. The route adds it only after asking with `can` whether whoever asks can
  edit that query or administer that connection.
- **Task 15 (warehouse).** It declares its source's `identifierEscape` looking at its documentation.
- **Tasks 5, 15, 17 and 18.** Each connector declares with `defineConnector` and is noted in the
  registry on starting the app. None names its platform outside its own folder.

## How it is tested

- 239 tests in `packages/connectors` and a new one in `core`.
- The two fake connectors are declared, registered and used end to end: connection
  test with each failure, catalog, query with the ten types, parameters, batches,
  limits, cancellation, estimate, jobs between sessions, reading of resources and of
  uploaded content.
- `contract.types.test.ts` checks what must not compile: a capability without its method, a
  session without `close`, an `inline` dialect without `literal`, a field the manifest does not declare.
- The test password does not appear in any diagnosis, error or log line.
- The datum of a row the source repeats in its message does not appear in the public error.
- A name built to close the quotes with a backslash is left enclosed.

## Second round of the contract (ADR 0066, 2026-11-20)

The team approved on 2026-11-20 the second round, which changes this contract. The detail is in
[ADR 0066](0066-second-round-of-the-connector-contract.md). What stopped being as said above:

- The contract's version is 2 (`contract: 2`).
- The dialect also declares how it escapes texts (`stringEscape`) and what separates two statements
  (`statementSeparator`), and can declare the name of each parameter type
  (`parameterTypes`): with that the mark goes with its type.
- The requirements are four: `local_files` is added.
- `read_only_session` promises the effect and says the source decides: it opens the session
  read-only, or classifies each statement before running it.
- `not_detected` is a complete check of the write permissions; whoever looked at a part
  says `unknown`.
- `read`'s options are validated and completed by `checkConnector` before calling the connector.
- The cap of 1,000 digits also holds for a `bigint`.
