# 0022. Connector contract

Phase and task: F1 · 1

Date: 2026-11-18. Status: approved by the team on 2026-11-18, with all the proposals (a one-time
contract). Task 1 of F1. Anything marked as a proposal was not requested. Reviewed in a new session on
the same day: what changed is in "Changes from the review", and the team approved those changes on
2026-11-18.

The request: the contract every data source meets to connect to the product, in `packages/connectors`:
manifest, methods, ten common types and seven error classes. It is done when a fake in-memory connector
compiles against the contract and registers.

## Decision

**A connector is three things.** Its manifest, `test` (tests a connection) and `open` (opens a session).
The other methods go on the session. The connector stores nothing between sessions and sees nothing of
the app: it receives its connection data already validated and a context with the cancellation signal,
the network door and the log.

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
`cancel` (canceling stops the work at the source), `streaming` (delivers without holding everything in
memory), `read_only_session` (opens the session read-only) and `async_jobs` (launches a query and
collects it later). The three that depend on running a query (`estimate`, `read_only_session`,
`async_jobs`) belong only to the `sql` family.

**Three requirements**: `outbound_network`, `native_binaries` and `local_disk`.

**The session's methods come from what is declared**, and the compiler requires it: a connector that
declares a capability and does not provide its method does not compile.

| Declares                  | The session has                          |
| ------------------------- | ---------------------------------------- |
| `sql` family              | `execute(consulta, parámetros, límites)` |
| `tabular` or `api` family | `read(recurso, opciones, límites)`       |
| `catalog`                 | `introspect`                             |
| `estimate`                | `estimate`                               |
| `async_jobs`              | `start`, `check`, `collect` and `stop`   |
| always                    | `close`                                  |

**Values are never pasted into the query text.** They travel separately, with their type. The dialect
says how the source receives them: numbered (`$1`), positional (`?`), named (`@p1`) or `inline`. With
`inline` the source has no parameters and the connector must provide `literal`, its escape function. The
engine expands a list of values: one placeholder per value.

**A result is read in batches**: `columns`, `next()` (a batch or `null`), `stats()` and `close()`.
Whoever requests it always closes it. The engine enforces the limits (`maxRows`, `maxBatchRows`,
`timeoutMs`, `maxBytesRead`) by counting; the connector receives them so it can ask the source for less
work when possible.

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

Any of them can be null. Whatever the type cannot represent (NaN, infinities, years outside 0001
to 9999) arrives as null. `toCommonValue` does the conversion and `isCommonValue` checks it.

**Seven error classes**, as `SourceError`: `configuration`, `authentication`, `permission`, `syntax`,
`limit_exceeded`, `timeout` and `unavailable`. Each carries a fixed message, written by the connector,
and separately the source's original message. The class and the fixed message go out through the API to
anyone who receives the error. The original message does not: it can name tables or include a row's
value, so only the route gives it to someone with permission to see it. Anything a connector throws that
is not a `SourceError` is treated as a connector failure: it goes out as an internal error, with no
detail.

**The connection test returns a step-by-step diagnosis**: `resolve`, `connect`, `authenticate`, `read`
and `write_check`, each of which passed, failed or was skipped, with the error of the one that failed.
It also says whether the credential can write: `detected`, `not_detected` or `unknown`.

**The registry** (`createConnectorRegistry`) checks each connector as it is registered, rejects a
repeated `id` and returns the manifests in order.

**A fake connector of each class** lives in `@mixto/connectors/testing`, over an in-memory
source with accounts, tables and jobs: `memory-sql` declares the six capabilities and
`memory-rows` reads resources and uploaded content. The data are made up.

## Proposals (they were not asked for)

The team approved them all on 2026-11-18, as they were. The review then changed two points of
what was approved: who sees the source's original message and how quoted names are escaped.
The team approved both changes on the same day (see "Changes from the review").

- **Sessions.** The plan listed separate methods, each taking the connection data. Here `open` returns a
  session and the methods go on it. That way the engine reuses connections, decides how many to open and
  always closes them, and read-only mode and cancellation have somewhere to live. A session handles one
  call at a time.
- **Declared fields instead of a Zod schema per connector.** The plan said "Zod schema". A Zod schema is
  code: it does not travel through the API or say how to draw a form. The connector declares a list of
  fields of five classes (text, secret, integer, yes or no, closed list), and from that single list come
  the form, the validation, what gets encrypted and the compile-time types. Zod is still used internally
  to check the manifest.
- **The connector's texts go in its manifest**, with Spanish and English required. Adding a connector
  does not touch the app's language files.
- **`settingsVersion` and conversions.** What is saved for a connector carries a version, like every
  document (ADR 0005). Changing its fields requires raising it and supplying the conversion from each
  previous version; without it the connector does not register. Anything saved by a newer version is
  rejected, not guessed.
- **The network door.** A connector never opens a connection on its own: it asks
  `context.network.endpoint` for the destination or uses `context.network.fetch`. Destinations are
  checked there (task 4), and it is the "transport" point the plan asked for: a tunnel is added there
  without touching any connector.
- **New error code in `core`: `source_error`, status 424.** That way the failure class and the
  connector's fixed message go out through the API instead of remaining an internal error. 424 was
  chosen over 502 because proxies tend to replace a 502 response with a page of their own.
- **The exact form of each type**: an integer as a number when it fits, the `Z` that tells an instant
  from a wall-clock time, fractions of a second without trailing zeros, and null for what cannot be
  represented. The plan only fixed that large integers and decimals travel as text.
- **Jobs collected later** as four methods with a receipt that is saved and works from another session.
  It is what a long query needs in serverless mode (task 11).
- **Resource options, uploaded content and corrected types.** `read` receives the options declared in
  `resource.fields`, the content a person uploaded (`upload`) and the types they corrected by hand
  (`typeOverrides`). Task 17 confirms or adjusts the last two.
- **Parameters can be of eight types**: all except `json` and `binary`.
- **The dialect does not declare types.** The plan named them. The connector translates types in code
  and each parameter travels with its common type, so the engine does not need them. If the editor or
  the agent ask for them, they can be added as an optional field.
- **Contract version in the manifest** (`contract: 1`). A connector written for another version is
  rejected at registration with a clear message.
- **The icon is an optional SVG** that the interface only shows as an image, never inserting it into the
  page.
- **Caps**: 64 fields, texts of 500 characters, a source message of 4,000, numbers of 1,000 digits.

## Changes from the review (2026-11-18)

Another session reviewed the contract from scratch. The first two points change what the team had
approved: the review proposed them and the team approved them on 2026-11-18. The rest are fixes.

- **The source's original message no longer goes out through the API by itself.** Before, it was in the
  public detail of every `source_error`. A source answers things like "it is not a number: (the value)",
  with a row's data, or names tables the person cannot see: someone who only views a page would have
  received it, and task 25 promises that data without permission does not get out by any path. Now the
  public error carries the class and the connector's fixed message. The original goes in the error
  (`sourceMessage`) and in `toSourceErrorData`, and the route adds it for people who edit the query or
  administer the connection. The connection test's diagnosis still includes it, because it is for
  whoever administers the connection.
- **The dialect declares how a quoted name is escaped** (`identifierEscape`: `doubled` or `backslash`),
  with no default. Before, the quote was always doubled. In sources that read a backslash as an escape
  inside a quoted name, that does not contain the name: a name crafted on purpose closed the quotes and
  carried on as a query. One of F1's reference sources is like this (task 15).
- The checked connector (`checkConnector`, `defineConnector`, the registry) enforces two promises on
  every call: `test` and `open` receive the connection data validated against the manifest's fields, and
  the session `open` returns has `close` and every declared method. Before, these were rules the caller
  had to remember.
- The control characters rejected in a single-line field and in a name now include the second control
  block and the line and paragraph separators.
- JSON nested more than 64 levels deep arrives as null, like anything else a type cannot represent.
  Before, it made the whole query fail as a connector error.
- `localize` with a regional variant the connector does not provide (`es-419`) returns the language
  (`es`) before falling back to English.
- What was implicit is now written down: the context's signal cancels only the test or the opening;
  while a result is still open, the session is busy; and an error's fixed message contains no names or
  values from the source.

Reviewed and left unchanged: declared fields instead of a Zod schema per connector, and the dialect
without types, both hold up. No problem reported by `fields.ts` names a value, `placeholder` only writes
plain names, and the types that tie the session to the manifest (`SessionOf`, `AnyConnector`) do what
they say.

## What it costs

- A form that does not fit the five field classes cannot be declared. The known case is signing in to a
  source through a permission window (OAuth with redirect). It is not in F1; when it arrives, a field
  class is added.
- Declaring the fields with their texts in two languages takes longer than writing a schema.
- The types that tie the session to the manifest are dense to read. In return, errors show up at compile
  time and not in production.
- `introspect` returns the whole catalog at once, up to a cap, and warns if it was truncated. There is
  no way to ask for just a part (one schema, what matches a search). In a source with more resources
  than the cap, whatever is left out cannot be explored. If task 7 needs it, it is added as an optional
  field of the request (noted by the review).

## For the tasks that follow

- **Task 2 (conformance suite).** It starts from `@mixto/connectors/testing`. It must check with
  `missingSessionMethods` that the session provides what is declared, with `isCommonValue` that every
  value comes in its single form, that the result follows the batch protocol, that `literal` withstands
  the list of malicious inputs, and require a saved example for each previous `settingsVersion`. The
  malicious inputs must also attack names: create in the test source a table or column with quotes and
  backslashes in its name and read it quoted with `quoteIdentifier`, to check that the declared
  `identifierEscape` is the source's. And check that an error's fixed message does not repeat what was
  sent to the source.
- **Task 3 (connections and secrets).** `splitSecrets` separates what gets encrypted. What is saved is
  read with `readStoredConfig`. The contract hides passwords written inside a URL; it remains to strip
  the connection's secrets from errors and logs by their value, before they go anywhere. That also
  covers a password written as `clave=valor` in the source's message, which the contract does not
  recognize.
- **Task 4 (network destinations).** It implements `ConnectorNetwork`. A rule that stops a connector
  from importing the network directly is advisable.
- **Task 6 (form).** It is drawn from `config.fields`: `advanced` collapses, `visibleWhen` shows or
  hides, `example` appears in gray, and a `multiline` secret accepts a key file.
- **Task 9 (engine).** It enforces the limits by counting, even if the connector does not respect them,
  and uses `quoteIdentifier`, `qualifiedName` and `placeholder` to build the query. The cap on result
  size is its own: it does not travel to the connector. It records each source failure in full
  (`toSourceErrorData`) in the history and in the log, because the general log does not include the
  original message.
- **Routes that return a source failure (6, 9, 13).** The public error does not include the original
  message. The route adds it only after asking with `can` whether the requester can edit that query or
  administer that connection.
- **Task 15 (warehouse).** It declares its source's `identifierEscape` looking at its documentation.
- **Tasks 5, 15, 17 and 18.** Each connector is declared with `defineConnector` and registered when the
  app starts. None of them names its platform outside its own folder.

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
- A name built to close the quotes with a backslash stays enclosed.

## Second round of the contract (ADR 0066, 2026-11-20)

The team approved on 2026-11-20 the second round, which changes this contract. The detail is in [ADR
0066](0066-second-round-of-the-connector-contract.md). What no longer holds as described above:

- The contract's version is 2 (`contract: 2`).
- The dialect also declares how it escapes texts (`stringEscape`) and what separates two statements
  (`statementSeparator`), and can declare the name of each parameter type (`parameterTypes`): with that,
  the placeholder carries its type.
- The requirements are four: `local_files` is added.
- `read_only_session` promises the effect and says the source decides how: it either opens the session
  read-only or classifies each statement before running it.
- `not_detected` means the write permissions were checked completely; a connector that only looked at
  part of them says `unknown`.
- `read`'s options are validated and completed by `checkConnector` before the connector is called.
- The cap of 1,000 digits also applies to a `bigint`.
