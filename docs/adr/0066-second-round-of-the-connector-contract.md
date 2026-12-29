# 0066. Second round of the connector contract

Date: 2026-11-20. Status: accepted, reviewed (boundary F1-2; see "Changes from the review"). **Approved by the team on 2026-11-20**, in two
answers on the same day: first the ten decisions of "For the team" (0 to 9), with the recommended
way out in each (A in point 2); then, on a case the proposal did not bring,
that **lists go without a type** (way out B of "Point 2, the lists"). Task 26 of F1, a contract the team approves. What is marked as a proposal was not asked for.

What was asked: closing the gaps of the connector contract (ADR 0022) that ADRs
0030, 0031, 0035, 0036 and 0044 left noted, plus the three another pending item added. They are nine points. It is
finished when the team approved each change, the expanded conformance suite tests each point, the
four references and the template pass it, and the guide is up to date.

It was done in two phases: first the proposal, without code (the section "For the team", at the end), and
after the team's answer, the build.

**Change of 21-Nov-2026 (team decision, another pending item, ADR 0089):** `time` accepts `24:00:00` and
second 60 moves to the following minute, like Postgres. It is in point 10 of "Decision". The
review of its own corrected that point the same day: second 60 carries its fraction. And the team decided,
also that day, that a time Postgres rejects is an error that is seen, never a null.

**Change of 22-Nov-2026 (team decision, another pending item, ADR 0106):** the contract checks the
limits of each call before it reaches the connector, as point 4 does with the options of
`read`. A limit that is not a finite number greater than 0 is rejected without calling the connector. It is
in point 11 of "Decision", and the suite goes from 26 to 27 checks (`limits`). The contract
version does not change (it has been 3 since ADR 0100): the manifest is the same.

## Decision

**The contract moves to version 2** (`contract: 2`). A connector written for 1 is rejected on
registering it, with a clear message. There is nothing to convert: the manifest is not saved.

| Point | What changes in the contract                                                                                                                                               |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | The dialect declares `stringEscape` (`doubled` or `backslash`): how a quote is escaped inside a text between single quotes. Mandatory, without a default value.            |
| 2     | The dialect may declare `parameterTypes`: what each parameter's type is called at the source. With that `placeholder` writes the mark with its type: `CAST($1 AS bigint)`. |
| 3     | The dialect declares `statementSeparator` (`semicolon` or `optional`). Mandatory, without a default value.                                                                 |
| 4     | `checkConnector` validates and completes the options of `read` against `resource.fields` before calling the connector.                                                     |
| 5     | The suite's harness delivers `missingRead(marca)`: a read that has to fail.                                                                                                |
| 6     | `read_only_session` promises the effect, and says who decides: the source.                                                                                                 |
| 7     | `not_detected` is a complete check. Whoever looked at a part says `unknown`.                                                                                               |
| 8     | The 1,000-digit cap also holds for a `bigint` (it does not change the contract).                                                                                           |
| 9     | New requirement, `local_files`. No new step in the connection test.                                                                                                        |

### 1. Texts between single quotes

- `SqlDialect.stringEscape` is declared by looking at the source's documentation, like
  `identifierEscape`. They do not have to be the same.
- The analyzer and the read-only filter (`@mixto/query`) read texts with `stringEscape` and
  quoted names with `identifierEscape`. Before they read both with that of names.
- When the text brings a backslash, the filter and the analyzer of a source without
  parameters still compare several readings. Among them is always the dialect's, exact.
  If the dialect declares backslash in texts and not in names, that reading is added
  separately: with the previous ones it did not come out, and a `delete` behind a name ending in a backslash passed
  as text (there is a test, and it fails without that reading).
- For today's dialects nothing changes: in the four, texts and names are escaped the same.
- **Postgres** declares `doubled` and the session fixes `standard_conforming_strings = on` on opening
  (`connection.ts`). So what is declared does not depend on the server, the database or the account.
- **The warehouse** declares `backslash`. **The materialization store**, `doubled`.

### 2. The parameter mark with its type

- `parameterTypes` has eight keys: `integer`, `decimal`, `float`, `boolean`, `date`,
  `datetime`, `instant` and `time`. `datetime` is split in two because at the source they are usually two
  types: `instant` is the one that ends in `Z`, `datetime` the wall-clock time. A null `datetime` goes
  as wall-clock time.
- Text never carries a type: so it is still compared with columns like `uuid`.
- **Neither does a list** (team decision of 2026-11-20, way out B). A list always goes next to
  a column (`id in ({{ids}})`), which gives it a type. With a type, a list of numbers would travel
  as decimal, because a list's declaration has no "integer": against an integer column
  the database would not use its index, and against a text one it would fail. For a list nothing changes
  with respect to before. `placeholder` has `{ typed: false }` for that.
- The form is the standard one, `CAST(<marca> AS <tipo>)`, and the dialect declares only the name of the
  type. The name goes written in the query, so the manifest accepts it only if it is a type
  name: one to five words and, if wanted, its size between parentheses.
- `placeholder(dialecto, posición, parámetro)` now receives the whole parameter, not only its
  name.
- **Postgres** and **the materialization store** declare it: they receive values as text.
  The integer is `bigint` and not `integer`, so that a 19-digit identifier does not fail depending on
  the value; against an integer column of any size it still uses its index.
- **The warehouse** declares nothing: it sends the type through its protocol.
- **When the source rejects a query with parameters that traveled with a type**, the error carries
  the name of each and the type it traveled with (`typedParameters`), never its value, and the editor
  says what to declare, in es and en. It goes only to whoever may see the source message. It is a notice:
  it appears with any syntax error of such a query, whether about types or not.

### 3. Statements without a semicolon

- `SqlDialect.statementSeparator`: `semicolon` if two statements need a semicolon,
  `optional` if a space or a line break is enough.
- With `optional`, the read-only filter also rejects the words that open a statement
  (`STATEMENT_START_WORDS`: `drop`, `create`, `alter`, `exec`, `truncate`, `grant`, `set`, `use`
  and another 37), as `multiple_statements` with the word. It looks for them in the whole statement and never
  in a text, a quoted name or a comment. Stuck to a number it counts the same (`1drop`).
- The four connectors and the store declare `semicolon`. The list was tested with an invented
  dialect.

### 4. The options of `read`

- The session a checked `tabular` or `api` connector delivers validates `request.options` against
  `resource.fields` and completes them with their default values, like `test` and `open` with the
  connection data. With options that do not match the connector is not called: it fails with
  `validation_failed`, reason `invalid_fields`, and each field's problem without its value.
- The session still brings the methods it brought, also an extra one: the
  suite still sees that (`session_methods`).
- The template stops checking `firstRows` on its own. `0` and `1.5` are rejected without reading anything.

### 5. The harness: a read that has to fail

- `ConformanceSource.missingRead(marca)` delivers a read of something that does not exist, which the source
  rejects as `configuration`. The mark belongs to the suite, to look for it in the fixed message.
- It is mandatory when the harness's reads bring no `resource`. With a catalog resource,
  the suite still builds the nonexistent path by itself.
- `error_classes` and `error_messages` are never skipped anymore: without `missingRead`, they fail.
- In the API connector it is a path the service does not have. In the files one, asking for a resource
  by its name without uploading anything.

### 6. What `read_only_session` promises

"Even if the credential can write, the session rejects, without executing it, every statement that is not
a read. Whoever decides what is a read is the source: either it opens the session in read-only
mode, or it classifies each statement before executing it and the connector rejects the one that is not a read
(and the one the source did not classify). A filter of the connector that reads the query's text does not
count."

The warehouse declares it: its dry run says what each statement is and the session rejects what is not a
`SELECT`. The suite sends a `DELETE` with an account that writes and it passes.

### 7. What `not_detected` promises

- `detected`: at least one write permission was found.
- `not_detected`: the connector checked everything its source lets it check and found none.
- `unknown`: it could not be found out, or only a part was checked and there was none there.

**The warehouse** now asks about all the project's tables, eight at a time and up to 500
(`WRITE_CHECK_MAX_TABLES`). It says `detected` as soon as it finds one and stops asking;
`not_detected` only if it looked at all; and `unknown` if there are more tables than the cap, if the source did not
let it ask about one, if there is no table or if the check's time ran out
(`WRITE_CHECK_MAX_MS`, 10 seconds; the review added it). Postgres already looked at everything.

The screen's text changes to "No se encontró ningún permiso de escritura para esta credencial"
("No write permission was found for this credential"): not even a complete check is a guarantee.

The suite adds `partialWriter` to the harness: an account that writes only in one part, and not in the
first thing the source lists. With it `connection_test` requires that `not_detected` not come out.

### 8. The digit cap

`toInteger` and `toDecimal` accepted a `bigint` without looking at its length. Now `10n ** 1000n` gives null
in `integer` and in `decimal`, and `10n ** 999n` passes. The `bigint` is compared with a bound: it is not
written out to count its digits.

### 9. A local source

- `REQUIREMENTS` adds `local_files`: "reading files from the server where the installation runs".
- The contract already said that a connector reports the steps that apply to it. Now it says so with the
  example: a local source has no `resolve`, and one without a credential has no `authenticate`.
- The template admits a local driver (`LocalDriver`: delivers `open` instead of `resolve` and
  `connect`) and a `SourceLink` without `authenticate`. Nobody asks it for a network destination.

### 10. The end of day and the leap second (21-Nov-2026, team decision)

The contract said that what a type cannot represent arrives as null, and among that were
`24:00:00` and second 60: values the source delivers well (Postgres writes
`time '24:00:00'` and `timestamp '… 24:00:00'`) and that were lost without warning. The team decided: **like
Postgres**. It is left so:

- **`time`** accepts `24:00:00`, the end of day. It is the largest value of `time`: it orders and compares
  after any other time, also as text. Second 60 moves to the following minute, with
  its fraction: `23:59:60` is left `24:00:00`, `12:00:60` is left `12:01:00` and `12:00:60.5` is left
  `12:01:00.5`. `24:00:00` is the only form that does not fit in 00:00:00 to 23:59:59.999…, and the single
  form is still one: `24:00`, `24:00:00.000` and `23:59:60` arrive as `24:00:00`.
- **`datetime`**, with or without zone, with `24:00:00` arrives as the start of the following day, and
  with second 60, in the following minute, with its fraction: `2017-01-01T08:59:60.5+09:00` (a
  leap second written with a place's time) arrives as `2017-01-01T00:00:00.5Z`. It is the
  same instant. The single form of a `datetime` does not change: it never carries `24` or `60`.
- **The written time does not pass `24:00:00`.** It is Postgres's rule, in `time`, `timestamp` and
  `timestamptz`: second 60 holds with a fraction as long as the time does not pass the end of day. That is why
  `24:00:00.5` and `23:59:60.5` are not values (Postgres rejects them), the same as `25:00:00`,
  `24:00:60` or `10:61:00`. A fraction of zeros (`24:00:00.000`) does hold. It holds for `23:59:60.5`
  also with a zone, even if in UTC it falls at another time: Postgres looks at the written time.
- **A time Postgres rejects is an error that is seen, never a null** (team decision of
  21-Nov-2026, after the review). Before it arrived null, also `10:61:00` and `25:00:00`, which
  the contract counted among "what the type cannot represent". The case that decided it is
  `2016-12-31T23:59:60.5Z`: a leap second that existed, written in UTC and with a fraction, which
  Postgres rejects. How the error is seen:
  - `toCommonValue` throws the same internal error as when it receives something that does not correspond to the
    type (`invalid_common_value`), without the value. The time is looked at before the date and the year:
    `2031-02-30T25:00:00` and `10000-01-01T25:00:00` are an error, not a null.
  - Through the API connector and through files, that error comes out as a configuration error that names
    the column (and the row, in files), and it is fixed by reading the column as text. In the API,
    a nonexistent time alone in its column leaves it as text, without error and without losing the value.
  - Through a connector that uses `createRowEncoder`, the query fails with the internal error: a
    connector whose source has times wider than a day (a duration) declares them text.
    Postgres never writes such a time, so through its connector and through the store it does not happen.
- **What does not fit.** The start of the day following 9999-12-31 is year 10000: it arrives null,
  like any year outside 0001 to 9999 (there is nowhere to take it). The year is looked at after
  moving to the day: without a zone, the end of the last day before year 0001 (`0001-12-31 24:00:00 BC`, or
  `0000-12-31T24:00:00` in ISO 8601) arrives as `0001-01-01T00:00:00`. The form with `BC` is
  Postgres's. The form `0000` Postgres always rejects, with any time: the converter reads it
  as ISO 8601, as it already did with a zone (ADR 0084).
- **`isCommonValue`** accepts `24:00:00` as `time` and nothing else with hour 24 or second 60.
- **`timetz`** is not part of the contract: it still arrives as text, as the database writes it.
- **The store saves up to the microsecond and rounds.** A `time` of `23:59:59.9999995` is left
  `24:00:00` (before it came back null). A `datetime` from `9999-12-31T23:59:59.9999995` would be
  rounded to year 10000, which the common type does not have: the load rejects it with a
  configuration error that is seen, and does not save it to come back null.
- **The difference with Postgres.** Postgres saves up to the microsecond: with a fraction of up to
  half a microsecond (`24:00:00.0000001`, `23:59:60.0000005`) it rounds it to zero and accepts. The
  converter saves up to nine digits and does not round: for it that time passes `24:00:00`, and gives the
  error. It is stricter: where Postgres delivers `24:00:00`, here there is an error that is seen (before
  the team's decision, a null). It is the only difference in the time, and is a proposal of the
  builder, not part of what the team decided.
- **What still arrives null.** The decision is about the written time. Years outside
  0001 to 9999 do not change (the team, 21-Nov-2026: they stay as ADR 0022 says), nor do nonexistent dates
  (`2031-02-30`, `0000-00-00`), which Postgres also rejects and which through the API connector arrive
  null among other dates by written decision (ADR 0036). Neither does year `0000` with a well-written
  time (`0000-06-15T10:00:00`, `0000-01-01 10:00:00 BC`): Postgres rejects it, and here it is a
  year out of range, which arrives null.

Checked against Postgres 16.16 and 17.12, with fractions of up to six digits and years that
Postgres writes (without ISO 8601's `0000`): the converter delivers the same as the database for everything
it accepts, and an error for everything it rejects. A test against the database checks it
(`postgres.fin-del-dia.test.ts`).

### 11. The limits of each call (22-Nov-2026, team decision)

The contract did not check the limits a connector receives, and one that did not defend itself lost its
cap with a `NaN`: the API connector read 40 MiB (ADR 0072, review). The team decided that the
contract rejects them. The detail is in [ADR 0106](0106-the-contract-checks-the-limits.md):

- The session `checkConnector` (and `defineConnector`) delivers checks the limits of `execute`,
  `read`, `start` and `collect`, and the `maxResources` of `introspect`, before calling the connector.
  It holds for every family: the session of an `sql` connector is also wrapped.
- A limit is a finite number greater than 0. A `NaN`, an infinity, a 0, a negative or something that
  is not a number fails with an internal error, reason `invalid_limits`, which says which limit and why.
  Integers are not required. Each rejection also leaves a line in the context's log
  (`connector.invalid_limits`), because an internal error reaches whoever asked without detail.
- The connector receives a frozen copy of the limits, with only those of the contract.
- As in point 4, the options of `read` are still checked, after the limits.
- The new check `limits` requires it of every connector. No connector can break it: the
  contract enforces it, like `read_options`.

### The conformance suite

It goes from 22 to 26 checks:

| Check              | What it requires                                                                                                                                                                                           |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `read_options`     | A read with an option the manifest does not admit is rejected as `invalid_fields`, and one that leaves out those with a default value runs the same. The options that do not match come from the manifest. |
| `parameter_types`  | Two parameters without a column beside them are compared with their type: 9 is less than 10, as integer, decimal and float.                                                                                |
| `string_escape`    | A value with quotes and backslashes, written as text with the declared `stringEscape`, brings its row and no other.                                                                                        |
| `single_statement` | If the dialect declares `semicolon`, two statements in a row without it fail as `syntax`.                                                                                                                  |

Besides: `connection_test` looks at `partialWriter`, and `error_classes` and `error_messages` use
`missingRead`.

| Connector | Pass | Are skipped                                                |
| --------- | ---- | ---------------------------------------------------------- |
| Postgres  | 24   | `read_options`, `async_jobs`                               |
| Warehouse | 24   | `read_options`, `identifier_names`                         |
| Files     | 12   | 14: what belongs to `sql`, credential, network and catalog |
| API       | 16   | 10: what belongs to `sql` and catalog                      |
| Template  | 17   | 9: what belongs to `sql`                                   |

Since another change (22-Nov-2026, ADR 0106) there are 27: `limits` (point 11) passes in every connector, so
each one passes one more and skips the same.

## What changes for what is already saved

**No saved document changes schema.** A parameter's declaration
(`dataset-definition`) stays the same, and nothing saves the manifest or the built query. No
dataset is deleted or touched.

What changes is how what is saved runs, and only in the connections whose dialect declares
`parameterTypes`: **those of Postgres and those of files** (the store). In the warehouse nothing changes.

| Saved declaration                                                                                             | How it travels now         |
| ------------------------------------------------------------------------------------------------------------- | -------------------------- |
| `text`, `choice`, `list` (of texts or numbers), `{{user.email}}`, `{{user.groups}}`, `{{workspace.timezone}}` | As before: without a type. |
| `number` with "integer"                                                                                       | As `bigint`.               |
| `number` without "integer"                                                                                    | As `numeric`.              |
| `boolean`                                                                                                     | As `boolean`.              |
| `date`, `date_range`                                                                                          | As `date`.                 |
| `{{now}}`                                                                                                     | As `timestamptz`.          |

A dataset saved with those declarations may change so (measured against Postgres 16, in
`postgres.dialect.test.ts`):

- **It starts giving the right result**: `{{a}} < {{b}}` and `select {{n}}`, which compared as
  texts or failed.
- **It stops failing**: a number with decimals against an integer column is no longer an error; it finds no
  rows.
- **It stops running, with an error from the source**: a number, a date or a yes or no compared with
  a **text** column; and a number where the database asks for a small integer (`left(x, {{n}})`,
  `round(x, {{n}})`). It is fixed by declaring the parameter as text, or writing the conversion
  (`{{n}}::int`), which still works. The error tells whoever edits with what type each
  parameter traveled and what to declare.
- **It runs slower**: a number not declared integer against an integer column with an index. It is
  fixed by marking it as integer.
- **A column of its result changes type**: a column that repeats a parameter
  (`select {{n}} as n`) came out as text and now comes out with the declared type (measured in the same
  test). The published dataset saves each column's type, and facing a different type task
  14 leaves the schema change notice (its test: "un tipo distinto nombra la columna con el
  antes y el después", in `apps/web/src/server/dataset-schema.test.ts`). The whole case, with a
  dataset published before this change, was run by the review
  (`apps/web/src/server/query-typed-published.test.ts`): it runs, the column comes out with the declared
  type and the notice is left, which is true, because the type changed.

What does **not** change: a dataset with a list. `id in ({{ids}})` still uses the index of an
integer column and `codigo in ({{ids}})` still works against a text one
(`apps/web/src/server/query-lists.test.ts`, with the engine and a real Postgres).

**The result cache.** A result saved with the previous engine may not be what
today's gives. The key version (`KEY_VERSION`, in `apps/web/src/server/query-cache.ts`) goes up
to 2: what was saved before is not served and expires by itself.

## Proposals (they were not asked for)

- **Version 2 of the contract** (point 0 of "For the team", approved).
- **`partialWriter` in the harness**, so the suite sees a half-done permissions check.
- **Postgres fixes `standard_conforming_strings`** on opening the session, and **the store** on opening
  each read (`beginRead`): what their dialects declare does not depend on how the database is.
- **The materialization store declares the same as Postgres**, also `parameterTypes`: a
  files dataset behaves the same as one of a database.
- **The "what to declare" notice** in the error, asked by the orchestrator on approving point 2.
- **The cache key version goes up to 2.**
- **The form `CAST(marca AS tipo)`** instead of a free template per type: it is standard SQL and does not
  let anything that is not a type name be written in the query.
- **`planMemoryQuery`**, exported from `@mixto/connectors/testing`: the reader of the queries of
  the in-memory source's suite, so that the harness of an `sql` connector without a real database
  does not write its own.
- **The guide's recipe for turning the template into `sql` is now a test**
  (`verificacion/conversion-a-sql.test.ts`). Before it was a manual measurement.
- **The 500-table cap** of the warehouse's permissions check, and eight at a time.
- **A new walk** (`e2e/consultas.spec.ts`): through the API and against Postgres, two parameters
  without a column beside them are compared as numbers, and a number against a text column fails
  saying with what type it traveled.

## What it costs

- **The mark with type**, in Postgres and in files: that of "What changes for what is already
  saved".
- **A list without a column beside it is still read as texts** (a loose `{{ids}}`, rare in a
  list). It is what was left as it was so as not to lose the index in `id in ({{ids}})`.
- **The types notice does not distinguish**: it comes out with any syntax error of a query with
  typed parameters, even if the error is another (a column that does not exist). The seven error
  classes do not say "the types do not match", and adding one is another contract change.
- **The warehouse asks about each table** in the connection test: with 500 tables that is 500
  requests, eight at a time. With more, it says `unknown` even if the account cannot write in any. And
  also if it does not finish in 10 seconds: a large warehouse or a slow network give `unknown`.
- **A warehouse account that can create tables and write in none** comes out as
  `not_detected`: the source does not let that permission be asked table by table. It already happened.
- **Each fake source understands more queries**: a text between quotes, two compared
  values and two statements in a row. With a real database it costs nothing.
- **The suite does not distinguish** a read-only session of the source from a well-made text
  filter. It stays in the guide and whoever reviews each connector looks at it.
- **With a dialect that escapes texts and names differently**, a text with a backslash is read
  one more way (12 readings where before 8). A long query with many signs reaches
  the work cap (`too_complex`) sooner. No dialect of today is so.
- **In an `optional` source**, a column named like a command (`set`, `use`, `open`)
  has to be quoted, and a second `select` behind the first is not distinguished from a subquery.
- **Nothing of the warehouse was tested against the real source** (ADR 0035): neither was this.

## What is assumed, and what happens if it fails

- **The warehouse's permissions check manages to look at all the tables.** If it does not manage (more
  than 500, a table the source does not let it ask about, or it does not finish in its time), it says
  `unknown`. There is a test of the three cases.
- **The words that open a statement are those of the list.** If an `optional` source has
  another, it passes the filter. The filter is a net: the guarantee is the credential and, where it exists, the
  read-only session. The connector of such a source adds its words with its test.

## What remains open

- **The door to the files of a local source.** `local_files` only declares. What is missing is that the
  installation say which folders can be read, as the network does with destinations. The first
  local connector does not go into main without it.
- **Nobody reads `requirements`.** The app does not refuse to register a connector that asks for something the
  installation does not offer.
- **"Integer" in a list's declaration** (way out C of "Point 2, the lists"). With that
  a list of numbers could carry its type without losing the index. It changes the saved schema of the
  dataset, with its version and its conversion, and the editor.
- **The editor does not warn** when a number was not declared integer (proposal of point 2).
- **The rest of what the analyzer deduces from the dialect**: what opens a comment and texts with
  `$$` or three quotes still come from how names are quoted.
- **The three gaps of the guide that were not of this round**: `fetch` does not separate `resolve` from
  `connect`, `estimate` does not return the statement type and `introspect` does not let a part be asked for.
- **Another change** (the queue of minor ones of the read-only filter) was not done here.

## For the tasks that follow

- **22 and 23 (remote file, online spreadsheet).** They start from contract 2 and the template. Their
  harnesses deliver `missingRead`, and `partialWriter` if the source gives permissions per resource. Their
  `read`s do not check options: they arrive validated.
- **27 (the app discovers connectors by itself).** `contract: 2`. It is a good place for the app to read
  `requirements` and refuse if one is missing.
- **28 (queryable API connector).** The options of `read` arrive validated and complete.
- **A new `sql` connector.** It declares `stringEscape` and `statementSeparator` looking at its source's
  documentation. If it receives values as text, it declares `parameterTypes`. If its
  source is `optional`, it adds its words to `STATEMENT_START_WORDS` with its test.
- **Whoever touches the filter or the analyzer.** The dialect's reading has to always be
  among those compared (`profilesFor`). There is a test that requires it. What a source reads
  differently from one piece to the next (a text that goes on on another line with the escapes of the
  first) does not come out of combining variants that hold for the whole text: it is a variant of its own
  (`continuedEscapes`, from the review). Before giving a change as good, it is compared with the real
  source (`apps/web/src/server/query-filter-postgres.test.ts`).
- **Whoever touches the materialization store**: its dialect declares
  `parameterTypes` and `beginRead` fixes `standard_conforming_strings`. There is a test of both things
  in `materialization/postgres.test.ts`.
- **Whoever adds "integer" to lists**: then the list may carry its type. Today `compile.ts`
  always writes it with the mark alone (`isList`).
- **F2 (pages).** `typedParameters` goes only to whoever may see the source message. Whoever
  only looks at a page does not receive it.
- **The internal log** says that whoever writes a query with a parameter without a type puts the
  conversion (`{{n}}::int`). It is no longer needed in Postgres or in files. The
  orchestrator updates it.

## How it is tested

- **The contract** (`packages/connectors`): `manifest.test.ts` (version 2, the new data of the
  dialect, the mark with its type and what a type name does not admit), `connector.test.ts`
  (the options of `read`: they arrive validated, the rest of the request passes as is, and with options
  that do not match the connector is not called), `contract.types.test.ts` and `values.test.ts` (the digit
  cap).
- **The suite** (`conformance.test.ts`): the fake connectors pass it, also one without a
  catalog and a local source. Each new check has its broken version, which fails there and
  only there: a dialect without the name of its types, or without that of decimals; the texts' escape
  wrong in both directions; a source that runs two statements without a semicolon;
  a connection test that looks only at the first table; a fixed message that repeats what was
  asked to be read. `read_options` has no broken version in the suite: the contract validates the options
  before calling the connector, so no connector can break it.
- **The engine** (`packages/query`): `template.test.ts`, `read-only.test.ts` and `compile.test.ts`.
  Among them, the `delete` behind a name ending in a backslash, and each word that
  opens a statement.
- **Postgres** (`postgres.dialect.test.ts`, against a real Postgres): the mark with type, what
  it costs (the index, the text column, `left`) and that texts are read the same with
  `standard_conforming_strings = off` on the account.
- **The warehouse** (`bigquery.test.ts`): the account that writes only in a table that is not the
  first, all the tables of all the datasets, stopping asking on finding one, more
  tables than the cap, right at the cap, a table that cannot be asked about, no
  table, and a test canceled halfway.
- **The template** (`verificacion/`): `firstRows` at 0 and at 1.5, the local driver, the minimum of
  checks and the conversion to `sql`.
- **Lists** (`apps/web/src/server/query-lists.test.ts`): the engine builds the query with
  Postgres's dialect and a real Postgres says what it does with it. `id in ({{ids}})` uses the
  index, `codigo in ({{ids}})` works, and with the type on the mark it would have been the other way round.
- **The store** (`materialization/postgres.test.ts`): parameters go with their type, and
  texts are read the same with the database set to `standard_conforming_strings = off`.
- **The app**: `query-run.test.ts` (the types notice, without the value), `dataset-client.test.ts`,
  `datasets-ui.test.tsx` (the text in es and en) and `e2e/consultas.spec.ts`.
- **Checked by breaking on purpose**, without leaving anything in the repo: see the log.

## For the team (the phase 1 proposal, as approved)

**The team approved on 2026-11-20 the recommended way out of each point, 0 to 9, with A in
point 2.** This section stays as it was when taken to them: what the contract promised, the
ways out with their cost and which was recommended. "Today" is before this change.

### 0. The contract version (proposal: it was not on the list, it comes from points 1 and 3)

- **Today.** Each connector says for which version of the contract it was written (`contract: 1`), and one
  written for another version is rejected on registering it, with a clear message.
- **Ways out.**
  - **A. It moves to 2.** Points 1 and 3 ask every `sql` connector for two new, mandatory data.
    A connector written for version 1 does not bring them, and the number exists to say that. It costs
    changing a number in the four reference connectors, the template and the fake ones. There are
    no connectors outside the repo or anything installed, and the manifest is not saved in any database:
    there is nothing to convert.
  - **B. It stays at 1, with the new data optional.** No number changes, but each new
    datum needs a default value, and that value is an assumption about the source. It is the same
    mistake ADR 0022 corrected with the names' escape ("without a default value").
- **I recommend A.**

### 1. How texts between single quotes are escaped

- **Today.** The dialect says how a quote is escaped inside a quoted **name**
  (`identifierEscape`). Of **texts** it says nothing: the analyzer assumes it is the same as in
  names. There are sources where it is not (names that repeat the quote, texts with a
  backslash). There a well-written query with `'O\'Brien'` before a parameter is rejected.
- **Ways out.**
  - **A. The dialect declares it** (`stringEscape`: `doubled` or `backslash`), mandatory and without
    a default value, looking at the source's documentation. The analyzer and the read-only
    filter read texts with that. The suite checks it against the source: it looks for a value with
    quotes and backslashes written as text, and that row and no other has to come back.
    It costs one line per `sql` connector, and each fake source understanding a text between
    quotes in the query.
  - **B. Leaving it deduced.** It costs nothing today; the first connector with different rules for
    names and texts rejects correct queries.
- **I recommend A.**

### 2. The parameter mark with its type

- **Today.** The contract says that each parameter travels with its type, but the mark that goes in the text
  (`$1`) does not carry it. In Postgres the value arrives as text and the database guesses its type by the place
  where it is. Where there is no place to say it, it comes out wrong: `{{a}} < {{b}}` with 9 and 10 gives false (it
  compares them as texts) and `select {{n}}` fails. That is why today one writes `{{n}}::int`. In the warehouse it
  does not happen: its protocol sends the type separately.
- **Ways out.**
  - **A. The dialect says what each type is called at its source and the engine always writes the mark
    with its type**, with the standard form `CAST($1 AS bigint)`. It holds for number, yes or no, date,
    date and time, and time. Text stays without a type, so as not to break the comparison with columns such as
    `uuid`. A source that receives the type through its protocol (the warehouse) declares nothing. The suite
    checks it with a query where the parameter has no column beside it. With this a
    parameter declared number is a number at every source, not what each database guesses. What
    it costs, checked against Postgres 16:
    - A number parameter **not declared integer** travels as decimal. Compared with an
      integer column, the database converts the column and **does not use its index**: in a large table the
      query is slower. It is fixed by marking the parameter as integer (then it does use it).
    - A number compared with a **text** column stops working (today the database takes it
      as text). The parameter has to be declared as text.
    - Where the database asks for a small integer (`left(nombre, {{n}})`, `round(x, {{n}})`) today it works
      without anything and would come to ask for `{{n}}::int`. Adding days to a date already asks for it today.
  - **B. Leaving it as it is** and having whoever writes the query put the conversion. It costs nothing
    and breaks nothing, but the gap stays: a comparison between two parameters gives a wrong
    result without warning.
- **I recommend A.** A wrong result without warning is worse than a slow query or an error
  that says what is missing, and the three costs are fixed in the parameter's declaration. It remains as a
  separate proposal that the editor warn when a number was not declared integer.
- **What this proposal did not see.** That last sentence does not hold for a list of numbers, which
  cannot be declared integer. It was taken to the team separately: see "Point 2, the lists", further below.

### 3. Statements without a semicolon

- **Today.** The read-only filter assumes that a second statement needs `;`. In a source
  where a space is enough, `select 1 drop table t` passes the filter. None of the four
  connectors of today is so.
- **Ways out.**
  - **A. The dialect declares it** (`statementSeparator`: `semicolon` or `optional`), mandatory and
    without a default value. For an `optional` source the filter also rejects the words that
    open a statement (`drop`, `create`, `alter`, `exec`, `truncate`, `grant` and others). The suite
    checks the declaration against the source: if it says `semicolon`, two statements in a row without
    `;` have to fail as a badly written query. It costs one line per `sql` connector, and in an
    `optional` source a column named like one of those commands has to be quoted.
  - **B. Not declaring it** and leaving it as a warning in the guide. The filter keeps that hole
    for the first connector of that kind.
- **I recommend A.** The filter is still a net, not the guarantee: the guarantee is the credential.

### 4. Validating and completing the options of `read`

- **Today.** The contract says that `read` receives the options "already validated against the
  manifest's fields", with their default values. Nobody does it: the session receives them as is. That is why
  the template accepts `firstRows: 0` (delivers one row) and `1.5` (may deliver two), even though its
  manifest asks for an integer of 1 or more.
- **Ways out.**
  - **A. The contract does it**, as it already does with the connection data: before calling
    `read`, the options are validated and completed against the manifest's fields. With options
    that do not match the connector is not even called: it fails with `validation_failed` and each
    field's problem, without its value. I see no cost: each connector stops checking them on its own.
  - **B. That each connector check them.** It is today's way, and it is how the template's
    defect slipped in, which is the mold of every new connector.
- **I recommend A.**

### 5. Provoking "a resource that does not exist" without a catalog

- **Today.** The suite only knows how to ask for something that does not exist if the connector has a catalog. In those that
  define what they read by options (API, files), two checks are skipped: that the error
  fall in its class and that the fixed message not repeat what was sent.
- **Ways out.**
  - **A. The harness delivers a read that has to fail** (`missingRead`), built with a mark
    the suite gives it, so it can be looked for in the message. It is mandatory in a connector without a
    catalog: those two checks stop being skipped. It costs a function in the API harness and
    in the files one.
  - **B. Leaving it in each connector's own tests**, as today.
- **I recommend A.** It belongs to the suite (ADR 0023), not to the approved contract; it goes here because the issue
  asks for it.

### 6. What `read_only_session` promises

- **Today.** "It opens each session in read-only mode at the source." Postgres meets it. The warehouse
  has no such mode: before each query it asks the source what kind of statement it is and
  only lets a read through. That barrier is good, but it does not fit the sentence, so the warehouse
  does not declare the capability.
- **Ways out.**
  - **A. The capability promises the effect, and says who decides.** "Even if the credential can
    write, the session rejects, without executing it, every statement that is not a read. Whoever
    decides what is a read is the source: either it opens the session read-only, or it classifies each
    statement before executing it. A filter of the connector that reads the text does not count." The warehouse
    comes to declare it. It costs that the suite does not distinguish a barrier of the source from a well-made
    text filter: that is left written in the guide and the review of each connector looks at it.
  - **B. A separate capability** for the second form. More precise, but they are two names for the
    same thing that matters to whoever uses the product, and two equal checks.
  - **C. Leaving the sentence as it is.** The warehouse still does not declare it and its barrier does not count.
- **I recommend A.**

### 7. What `write_check` promises when it says `not_detected`

- **Today.** The connection test says whether the credential can write: `detected`, `not_detected`
  or `unknown`. The contract does not say how much has to be looked at to say `not_detected`, and the screen
  shows it as "La credencial no puede escribir". Postgres looks at everything it can; the warehouse looks
  at **only the first table**: an account that writes in another comes out as "cannot write".
- **Ways out.**
  - **A. `not_detected` means "I checked everything this source lets me check and found no
    write permission".** Whoever checked only a part says `unknown`. The warehouse comes to look
    at all the tables, with a cap: if it finds one where it can write it says `detected`; if it
    looked at all and in none, `not_detected`; if it did not manage to look at all, `unknown`. The suite
    adds an account that writes only in one part and requires that `not_detected` never come out
    (proposal). The screen's text changes to "No se encontró ningún permiso de escritura para
    esta credencial" ("No write permission was found for this credential"), because not even the complete
    check is a guarantee (a function of the source may write). It costs the warehouse's
    connection test making one request per table, up to the cap.
  - **B. `not_detected` means only "I saw nothing in what I looked at".** The warehouse does not change and
    only the text changes. It does not meet what the issue asks: the person still does not know how much was
    looked at.
- **I recommend A.**

### 8. The digit cap (it does not change the contract)

The contract already says that a number of more than 1,000 digits arrives as null. A `bigint` skipped it.
It is fixed without waiting: `10n ** 1000n` gives null in `integer` and in `decimal`, and
`10n ** 999n` passes.

### 9. A local source, without network or credential (gap 12 of the guide)

- **Today.** Looking closely they are three different things:
  - **The steps.** The contract already says that a connector reports only the test steps that
    apply to it: the files one reports only `read` and passes the suite. Nothing is missing, except saying so in
    the guide.
  - **The `NetworkEndpoint`.** The contract does not ask for it: the template does, which forces its
    `resolve` to return a network destination.
  - **The requirement.** There are three (`outbound_network`, `native_binaries`, `local_disk`) and none
    says "reads files from the server": `local_disk` is a disk for temporary files. Today,
    besides, nothing in the app reads requirements: they are only a declaration.
- **Ways out.**
  - **A. A new requirement, `local_files`** ("reads files from the server where the
    installation runs"), no new step, and the template stops requiring a network destination of a source
    that has no network. It costs little. What it does not do: it does not prevent such a connector from reading any
    file on the server. For that a door to the files is needed, like the network's, and
    the installation deciding which folders can be read. There is no local connector in the plan,
    so that stays for when the first one arrives.
  - **B. A plus the door to the files now.** It is the robust way if tomorrow there is a local connector,
    but it is a new security piece with nobody to use it or anything to really test it with.
  - **C. Not touching the contract:** only fixing the template and the guide.
- **I recommend A.** It leaves the contract saying the truth without building a piece nobody uses.
  The first local connector does not go into main without the door to the files: it stays as an issue.

### Point 2, the lists (decided on 2026-11-20, after the proposal)

The proposal said that the three costs of the typed mark "are fixed in the parameter's
declaration". On building it was seen that for a list of numbers it is not so, and it was taken to the team
before opening the PR.

- **The case.** A list's declaration has no "integer": a list of numbers always travels
  as decimal. Measured against Postgres 16: `id in ({{ids}})` over an indexed integer column
  stops using it, without a fix in the declaration (only rewriting the query:
  `id = any(array[{{ids}}]::bigint[])`); and `codigo in ({{ids}})` over a text column starts
  failing.
- **Ways out.**
  - **A. As approved**: the list of numbers goes with a type. Even with the other numbers, but
    `id in ({{ids}})` loses the index.
  - **B. Lists go without a type, as until today**; everything else, with a type. For lists nothing
    changes. The rare case of a list without a column beside it, which the database
    takes as texts, stays as it was.
  - **C. Adding "integer" to a list's declaration**, and then giving it a type. It changes the saved
    schema of the dataset and the editor: it does not fit in this task.
- **B now and C as an issue was recommended. The team chose B on 2026-11-20.** C stays open.

## What was not decided here

- The rest of what the analyzer deduces from the dialect by likeness (what opens a comment, texts
  with `$$`). The issue did not ask for it. With parameters separately a wrong reading only
  rejects or makes the query fail, and without parameters the analyzer already reads all the variants.
- Another change (the queue of minor ones of the read-only filter).

## Changes from the review (2026-11-20)

Fable 5.2 reviewed, high effort, against Postgres 16 and with the repo's test sources. Two
serious findings, each fixed with its test, which fails without the fix. Neither changes a
team decision. The rest was reproduced without finding a failure, or goes in the list of minor ones of the
report (review PR).

### Serious 1: a text with escapes that goes on on the next line passed the filter

- **What was happening.** In Postgres a text goes on in the quoted piece of the next line, and
  that piece is read like the first: behind `E'x'`, in `'\''` the backslash escapes the quote,
  even if `standard_conforming_strings` is on. The analyzer read each piece
  separately, as a loose text. The readings the filter compares are variants that hold
  for the whole text, and no combination gave Postgres's, which changes from one piece to the
  next.
- **The case.** `select E'x'⏎'\'' as a, 'a\' as b; delete from t --'` and
  `select E'x'⏎'\'' as a, 'a\' as b into t2` passed the filter without any problem, with
  Postgres's dialect and with the store's. Measured against Postgres 16 with an account that
  writes, outside the connector's session: the first deletes the rows and the second creates the table.
- **How far it reached.** It did not reach writing from the app: the query travels in a
  prepared statement (a single statement) and inside a read-only transaction, and the
  guarantee is still the credential. But the filter is the net this task declares and changes,
  and it had a hole. With parameters, besides, the analyzer put the mark where Postgres reads a
  text (the query failed at the source) or saw it in a text where Postgres reads query.
  It came from before this task (tasks 8 and 9).
- **The fix.** One more reading variant, `continuedEscapes`: a text `E'...'` goes on in the
  next piece if between the two there are only spaces and line comments, with at least a
  line break, and each following piece carries the first's escapes. It is the base reading of
  a dialect that quotes with double quotes, and for the others it is compared when the text may
  change it (it brings a backslash, an `E` with a quote and a line break). In the filter, like the
  other variants, it can only reject too much.
- **The tests.** `read-only.test.ts` and `template.test.ts` ("un texto con escapes que sigue en
  la línea siguiente") and, against a real Postgres,
  `apps/web/src/server/query-filter-postgres.test.ts`: each case is first run in the database, to
  check that it writes, and then through the filter, with both dialects.
- **How more was searched for.** With a random comparer, which does not stay in the repo: queries built
  with pieces of quotes, backslashes, prefixes, comments and `$$`, plus a write; those that pass
  the filter are run in Postgres and it is looked whether they wrote. Before the fix it found this case
  and no other. Afterwards, in 2,000,000 queries (928,281 passed the filter and 35,991 ran
  in the database), none wrote.

### Serious 2: the warehouse's permissions check had no time of its own

- **What was happening.** The check lists all the datasets and asks table by table. The
  500-table cap bounds the questions, but not the listing requests (a project with thousands
  of almost empty datasets) or the time. What cut was the deadline of the whole connection test
  (30 seconds in the app), and then the test did not say `unknown`: it failed whole, with
  "it took too long", even if connecting, authenticating and reading had passed. The ADR said that a
  half-done check gives `unknown`.
- **Reproduced.** With the simulated source, 104 tables, 40 ms per question and a 300 ms deadline,
  the test throws `TimeoutError` instead of delivering its report.
- **The fix.** The check has its own time, `WRITE_CHECK_MAX_MS` (10 seconds,
  proposal). On being met, it stops asking and says `unknown`, and the connection test delivers its
  report with the other steps. What it finds before it says the same (`detected`). If whoever asked for
  the test cuts it, their reason comes out, as before.
- **The tests.** `bigquery.test.ts`, "la revisión tiene su propio tiempo": it does not manage to
  ask about all, does not finish listing, finds before it runs out, with time to spare
  and cut by whoever asked. The tests that count questions use a connector with time to
  spare, so as not to depend on the machine.

### What was run and gave no failure

Each point has its run. The tests that stay in the repo are named.

- **The dataset published before the change** whose column repeats a parameter: end to end,
  with the engine, the connector and a real Postgres
  (`apps/web/src/server/query-typed-published.test.ts`). "Before" is the same connector without
  `parameterTypes`, which builds the query like the previous engine. The column goes from `text` to
  `integer`, the run delivers its result and the notice of task 14 is left (`retyped`).
  By the way: with the previous engine `select {{n}}` did not fail in Postgres, it came out as text.
- **The time zone.** In the same test, with the database set to a zone that is not UTC:
  `{{now}}` against a wall-clock column and a date against an instant find the
  same row before and after the change, and `select {{now}}` returns the same instant. A
  control in the test shows that with the database's zone they would not find it. They do not take the
  server's zone because both sessions fix theirs on opening; that was already so.
- **`standard_conforming_strings`.** The query cannot leave it changed. A read that
  calls `set_config(..., false)` sees it `off`, and the following read of the same session
  sees it `on`: each read runs in a transaction that is undone. Tested in the connector
  (`postgres.dialect.test.ts`) and in the store (`materialization/postgres.test.ts`).
- **The digit cap** holds before the source also for a parameter. Through the engine
  (`prepareQuery`, with Postgres's dialect), an integer and a decimal of 1,001 digits,
  `1e99999` and `1e-99999` are rejected as `wrong_type`; one of 1,000 digits passes. It was a
  loose run: the package already has its cap tests.
- **The types notice** does not reach whoever cannot see the source message, carries names
  and types and never the value, and is not left in the history
  (`apps/web/src/server/data-access.test.ts`, "con qué tipo viajó un parámetro").
- **The suite.** The PR's tables were reproduced: 8 harnesses, 0 failing, and each check
  that is skipped says why. The tests of the eight packages the PR touches passed on its
  head (in the Postgres connector, 149 and 3 skipped, as it declares).
- **The cache key version.** With `KEY_VERSION` back to 1, the cache tests
  pass the same: none fixes it. It goes in the list of minor ones.

### What was checked by reading, without a run of its own

- **The options of `read`.** The only path of the app that reads resources is `readUpload`
  (`apps/web/src/server/files.ts`), and the session comes from the registry's connector, which
  `registry.register` passes through `checkConnector`; `guardConnector` calls that connector's
  `open`. The API connector is not yet read from the app (task 28).
- **`local_files`.** The template is not a dependency of the app, the registry names only the four
  connectors, and neither the template nor the contract read server files.
- **What is saved.** The PR does not touch `packages/core` or `packages/db`: no document changes
  shape. The key version enters the only function that builds the result cache
  key (`queryCacheDigest`).
- **The types notice and the audit.** The engine does not write to the audit on running a
  query, and the notice is built only in the error answered to whoever asked.
- **`memory-sql-connector.ts`** was not read whole: it was looked at by what makes each broken
  version of the suite fail and by its tests.

### What the review leaves said

- **The 10 seconds of the permissions check are a proposal.** With a slow network, a
  warehouse with fewer than 500 tables may also end up `unknown`. It is the cost of the connection
  test always delivering its report. If something else is preferred (more time, or more questions
  at once), `WRITE_CHECK_MAX_MS` or `WRITE_CHECK_PARALLEL` is changed.
