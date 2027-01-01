# How to write a connector

This guide is for anyone who wants to add a data source to Mixto Lab without having written the
connector contract. With it and the template you get to a connector that passes the conformance
suite without touching the core. All the examples use made-up sources and data.

What changes outside your connector's folder is measured and named in the section [Which files
change outside your folder](#4-which-files-change-outside-your-folder). What the contract does not
say yet is in [What the contract does not say yet](#7-what-the-contract-does-not-say-yet).

The contract is at version 3 (ADR 0100, 22 November 2026): an upload says which of its extensions
are text and in which encodings (see [`tabular` with uploaded
content](#tabular-with-uploaded-content-files)). What changed from 1 to 2 is summarized in [What the
second round closed](#what-the-second-round-closed), and from 2 to 3 in [What version 3
closed](#what-version-3-closed).

Since 22 November 2026 (ADR 0106), without a version change, the limits of each call arrive already
checked: a limit that is not a finite number greater than 0 never reaches your connector (step 3,
rule 8, and [Limits arrive already checked](#limits-arrive-already-checked)).

Some names in the repo are still in Spanish. The ones you will meet here: `plantilla` is "template",
`imagen` is "image", `caso` is "case", `fuente-simulada` is "simulated source", `verificacion` is
"verification" and `guia` is "guide".

## 1. What a connector is

A connector is a package in the repo (`packages/connector-<id>`) that teaches Mixto Lab to talk to a
source. The core knows nothing about any source: it reads the connector's **manifest** (plain data
with its fields, its dialect and what it can do) and asks it for three things:

| What                  | What for                                                                                                                        |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `test(data, context)` | Testing a connection. Returns a step-by-step diagnosis; a problem in the source is not thrown, it goes in the step that failed. |
| `open(data, context)` | Opening a **session** against the source.                                                                                       |
| The session           | The methods the manifest declares: `execute` or `read`, `introspect`, `estimate`, and the ones for long jobs. Always `close`.   |

The connector keeps nothing between sessions and sees nothing of the app (not the database, nor the
cache, nor other connections). It receives the connection's data already validated against its
fields, and a `context` with the cancellation signal, the **network gateway** and the log.

The complete contract is in `packages/connectors/src/connector.ts` and `manifest.ts`, with its
decision in [ADR 0022](../adr/0022-connector-contract.md) and its second round in [ADR
0066](../adr/0066-second-round-of-the-connector-contract.md). The suite that checks a connector is
in [ADR 0023](../adr/0023-conformance-suite.md).

### The three families

Choose by **how the source is queried**, not by its brand.

| Family (`family`) | The source…                                          | The session has                      | Reference example                                            |
| ----------------- | ---------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------ |
| `sql`             | runs a SQL query                                     | `execute(query, parameters, limits)` | `packages/connector-postgres`, `packages/connector-bigquery` |
| `tabular`         | delivers the rows of a resource (table, sheet, file) | `read(resource, options, limits)`    | `packages/connector-files`                                   |
| `api`             | answers HTTP requests with data                      | `read(resource, options, limits)`    | `packages/connector-api`                                     |

`tabular` and `api` are written the same way: what changes is what `read` reads. The template
belongs to the `tabular` family; section 5 says what changes for `sql`.

## 2. Before you start

You need Node 24 and pnpm 10 (see `README.md`), and to have run `pnpm install` at the root of the
repo. To work on your connector (`pnpm --filter @mixto/connector-<id> test`, `pnpm conformance ...`)
with a simulated source you need neither Postgres nor containers. The complete run (`pnpm test`,
`pnpm conformance:connectors`) does: it asks for a test Postgres (`TEST_DATABASE_URL`) and an S3
service (`TEST_S3_*`), the same ones CI uses; see `.github/workflows/ci.yml` for the values. All the
commands in this guide are run from the root of the repo. The template's creation test, which runs
inside `pnpm test`, also needs `git` and a full pnpm store (it runs `pnpm install --offline`).

## 3. Recipe, step by step

### Step 1. Create the package from the template

```sh
pnpm connector:new spreadsheets   # the id: lowercase letters, numbers and hyphens
pnpm install                      # links the package, adds it to the app and updates pnpm-lock.yaml
pnpm --filter @mixto/connector-spreadsheets test
```

That copies `packages/connector-plantilla` to `packages/connector-spreadsheets`, changing the names,
and it **passes the suite as it comes**, against a fake source. Start from there: every change you
make is tested against the same suite, and whichever check fails tells you what you broke.

What the package contains (`src/`, and next to it `imagen/` and `package.json`):

| File                         | What it is                                                                                                                             | Do you change it?                                                                                  |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `../imagen/caso.mjs`         | The case that the server image test runs against your connector (step 9). It goes outside `src/`                                       | Yes, once the driver exists                                                                        |
| `../package.json`            | `mixto.factory`: the function that creates the connector (the app discovers it through this, step 8); `mixto.conformance`: its harness | No, unless you rename the function                                                                 |
| `manifest.ts`                | What the connector declares about itself                                                                                               | Yes, first of all                                                                                  |
| `source.ts`                  | The seam: the two interfaces (`SourceDriver`, `SourceLink`) that separate the contract from your source                                | Only if what you ask of the source changes (in `sql`, `scan` becomes `execute`; section 5)         |
| `driver.ts`                  | The code that talks to your real source. Today it is a `TODO`                                                                          | **Yes, this is the work**                                                                          |
| `connector.ts`               | Fulfills the contract on top of the driver: test steps, session, batches, limits                                                       | Little (in `sql`, the session goes from `read` to `execute`)                                       |
| `testing/fake-source.ts`     | The fake source it passes with today                                                                                                   | It gets replaced                                                                                   |
| `testing/harness.ts`         | The harness: how the suite starts your test source                                                                                     | Yes                                                                                                |
| `index.ts`                   | What the package exports, for the app and the tests                                                                                    | Only if you remove or add something it exports (when you remove `resource`, the compiler flags it) |
| `conformance.test.ts`        | The test that runs the suite in `pnpm test`; it requires the checks your manifest makes mandatory to pass                              | No: the list comes from the manifest and works for any family (step 5)                             |
| `testing/required-checks.ts` | Which checks your connector has to pass according to its manifest; `conformance.test.ts` uses it                                       | No                                                                                                 |

### Step 2. Declare the connector (`manifest.ts`)

- `id`: unique, lowercase letters and hyphens. `contract: 3`. The connector's `version`.
- `name` (required) and `description` (optional, shown in the gallery) in **Spanish and English**,
  both. The connector's texts go here, not in the app's language files: adding a connector does not
  touch those. The generator leaves a `TODO` in the manifest's description and in the one in
  `package.json`, and nothing detects it: before you call the connector ready, run
  `grep -rn TODO packages/connector-<id>`.
- `icon` (optional): an SVG as text. If you draw it with `currentColor`, the app only takes its shape
  and paints it with the color of the theme, in light and dark: it is the way that is always seen. If
  you use your own colors, they are kept as they are, and you check that they can be seen on both
  backgrounds. Do not mix the two: everything would come out in one color.
- `config.fields`: the connection's data. Each field is one of five kinds: `text`, `secret`,
  `integer`, `boolean` or `select`. The form, the validation, what gets encrypted and the
  compile-time types all come from that list. **Anything that is a credential is `secret`**: it is
  saved encrypted, it never goes back to the screen, and the suite looks for it in everything the
  connector writes. If an option of a `select` leaves the connection unencrypted, mark it with
  `unencrypted: true`: the screen warns when someone picks it.
  **A `text` field that is an address declares its form** with `format` (ADR 0295), and whatever does
  not have it is rejected when a person types it, with an error that names the field and not the value:

  | `format`      | Accepts                                                                               |
  | ------------- | ------------------------------------------------------------------------------------- |
  | `server`      | The name of one server, or its IP. The port has its own field                         |
  | `servers`     | One or more servers separated by commas, each with its port if it needs one           |
  | `web_address` | `https://` or `http://`, a server, its port and a path; no user, password, `?` or `#` |

  `servers` also accepts, on its own, `<source>+srv://` and a name whose servers are listed in the DNS,
  with nothing else in it (ADR 0293).

  It is only for `config.fields`. An address already saved is read without that check, so your
  connector still checks what it receives. The suite fails if a field gets a web address in the test
  data and does not say so.
- `resource.fields` (`tabular` and `api` families): the options for what is read from a resource.
  `resource.upload` if a person uploads the content (a file): the extensions you accept and, with no
  default, which of them are text and in which encodings (section 5).
- `capabilities`: what it can do. Declare only what you fulfill; each one requires its method in the
  session, and the compiler checks it.

  | Capability                  | Promises                                                                   | Method                              |
  | --------------------------- | -------------------------------------------------------------------------- | ----------------------------------- |
  | `catalog`                   | Listing the resources with their columns                                   | `introspect`                        |
  | `streaming`                 | Delivering without holding the whole result in memory                      | (the batch protocol)                |
  | `cancel`                    | On cancelling, the source **stops working** (not just the client)          | (the signal)                        |
  | `estimate` (`sql`)          | Saying the cost without running                                            | `estimate`                          |
  | `read_only_session` (`sql`) | The session rejects anything that is not a read, and the source decides it | (see below)                         |
  | `async_jobs` (`sql`)        | Launching a query and collecting it later, from another session            | `start`, `check`, `collect`, `stop` |

  `read_only_session` promises the effect: even if the credential can write, the session rejects,
  without running it, every statement that is not a read. What decides what counts as a read is
  **the source**, in one of two ways: it opens the session in read-only mode (Postgres), or it
  classifies each statement before running it and your connector rejects the ones that are not reads
  and the ones the source did not classify (the data warehouse). **A filter of yours that reads the
  query's text does not count**: do not declare the capability because of one. The suite cannot tell
  one from the other, so whoever reviews your connector looks at it.

- `requiresReadOnlyCredential: true` (optional): your connector does not query with an account that
  can write, nor with one it could not check. It is for a source with no way to open a read-only
  session, and it does not go together with `read_only_session`. The connection test says so, and the
  suite checks it both ways: if you declare it, your connector must reject the `writer` and
  `partialWriter` accounts; if you do not, it must be able to read with them.

- `dialect.maxParameters` (optional, `sql`): how many values your source accepts in one query, if it
  is fewer than 10,000. Give the number that can really be used, minus the ones the protocol spends,
  and test it against the source with exactly that number and with one more. Mixto Lab warns before
  going over.

- `requirements`: what it demands of the installation. There are four: `outbound_network` (going out
  to the network), `native_binaries` (running programs compiled for the machine), `local_disk` (a
  disk for writing temporary files) and `local_files` (reading files on the server where the
  installation runs). If you reach the source over the network, declare `outbound_network`: it is
  the only one the suite checks (it fails if you use it without declaring it); the other three are
  on your word. A local source, such as a file on the server, declares `local_files` and not
  `outbound_network` (see [A source with no network or
credential](#a-source-with-no-network-or-credential)).
- **If you change `config.fields`**, three other files have to follow: the `Connection` type in
  `source.ts` comes from the fields, so the compiler flags what is missing; `testing/fake-source.ts`
  (what it reads from `config`) and `testing/harness.ts` (the test accounts' data).
- `settingsVersion`: the version of what is saved about your connector. **If you change the
  connection's fields, raise it and write the conversion** from the previous version in `upgrades`
  (there is a commented example in `connector.ts`). Without the conversion, the connector is not
  registered. Also add to the harness an example saved by the old version (`storedExamples`, with
  the commented example in `testing/harness.ts`), or the suite cannot know whether the conversion
  works. This applies once someone has saved a connection with your connector, not while you are
  building it: when you start from the template, changing its example fields does not require
  raising the version (it stays at 1).

### Step 3. Write the driver (`driver.ts`)

It is the only file that talks to your source. It implements two functions and a connection:

```ts
export const myDriver: SourceDriver = {
  resolve(config, context) {
    /* where to connect: context.network.endpoint(...) */
  },
  connect(endpoint, config, context) {
    /* opens the connection and returns a SourceLink */
  },
};
```

A `SourceLink` has `authenticate`, `checkRead`, `detectWrite`, `version`, `catalog`, `scan` and
`close`. Together with the driver's `resolve` and `connect`, they make up the five steps of the
connection test, in this order: `resolve`, `connect`, `authenticate`, `read` (`checkRead`) and
`write_check` (`detectWrite`). A connector reports only the steps that apply to it: a local source
has no `resolve` (its driver provides `open` instead of `resolve` and `connect`), and one without a
credential has no `authenticate` (its `SourceLink` does not include it).

`detectWrite` says whether the credential can write. **`not_detected` means a complete check**: say
it only if you looked at everything your source lets you look at and found no write permission. If
you looked at a part (the first table, the first hundred) and there was none there, or there is no
way to know, return `unknown`. With a single permission found, `detected`.

Rules that are **not negotiable** (the suite or `pnpm lint` checks them):

1. **The network.** Never open a connection on your own. The destination comes from
   `context.network.endpoint({ host, port })`, which checks it (internal and metadata destinations)
   and is the point where a tunnel can be added; an HTTP service uses `context.network.fetch`.
   If the source lists its servers in the DNS (SRV records), `context.network.discover({ host,
   service })` returns them unchecked: each one is then requested from `endpoint` (ADR 0293).
   Importing `net`, `tls`, `http`, `https`, `dns`, `undici` or calling the global `fetch` in the
   connector's code is a `pnpm lint` error (rule 5). The files in `src/testing/` and the tests are
   exempt.
2. **Errors.** Every problem in the source is thrown as
   `SourceError(class, fixedMessage, { sourceMessage })`. There are seven classes:

   | Class            | When                                                                                                |
   | ---------------- | --------------------------------------------------------------------------------------------------- |
   | `configuration`  | The data or the request is wrong: a resource that does not exist, a destination that is not allowed |
   | `authentication` | The credential is bad                                                                               |
   | `permission`     | The credential gets in but cannot read (or the session is read-only and a write was requested)      |
   | `syntax`         | The query is badly written (`sql` family)                                                           |
   | `limit_exceeded` | The source cut it off because of a limit of its own                                                 |
   | `timeout`        | The source took too long                                                                            |
   | `unavailable`    | The source cannot be reached                                                                        |

   If the problem is fixed at the source and you know how, the error can carry `help`: a text in
   each language and, if useful, commands to copy. The screen shows it, instead of the class's
   general text, to whoever manages the connection (ADR 0234).

   The **fixed message** (in English) goes out through the API to anyone who receives the error: it
   never names tables, columns or values. The source's original message goes separately in
   `sourceMessage`, and only whoever manages the connection sees it. Anything you throw that is not
   a `SourceError` is treated as a failure of the connector and comes out as an internal error.
3. **Secrets.** Never write them in an error, in the log or in what you return.
4. **Types.** Each column has one of ten common types (`text`, `integer`, `decimal`, `float`,
   `boolean`, `date`, `datetime`, `time`, `json`, `binary`), and each one travels in **a single
   form** (large integers and decimals as text, instants in UTC with `Z`...). Do not convert by
   hand: `createRowEncoder(columns)` converts a raw row from your library. What a type cannot
   represent (NaN, years outside 0001–9999) arrives as null; a value the source delivers correctly
   does not (`24:00:00`, see below), and a time that does not exist is an error. Translate the
   source's type to the common one in your `catalog` and in `scan`; the original type goes in
   `sourceType`. What `createRowEncoder` accepts from the library, by type (the details are in
   `toCommonValue`, in `packages/connectors/src/values.ts`): `text`, only text; `integer`, an exact
   integer, a `bigint` or text made of digits; `decimal`, text, a `bigint` or a number; `float`, a
   number, a `bigint` or numeric text; `boolean`, only `true` or `false` (if your source stores 0
   and 1, convert it first); `date`, text `YYYY-MM-DD` (not a `Date`); `datetime`, text with date
   and time, with or without a zone, or a `Date`; `time`, text `HH:mm[:ss[.fraction]]`; `json`, any
   JSON value (if your source stores it as text, run it through `JSON.parse` first: a text is a
   text); `binary`, bytes or base64. **The end of the day and the leap second** (decided on 21
   November 2026, ADR 0066 point 10): like Postgres, a `time` accepts `24:00:00` (the end of the
   day, the highest of the `time` values), and second 60 moves to the next minute, with its fraction
   (`23:59:60` becomes `24:00:00`, and `12:00:60.5`, `12:01:00.5`). A `datetime` with `24:00:00` or
   with second 60, with or without a zone, arrives on the next day or minute: the same instant. The
   written time does not go past `24:00:00`: `24:00:00.5`, `23:59:60.5`, `25:00:00` or `10:61:00`
   are an error, as in Postgres, and never a null: `createRowEncoder` throws the internal error and
   the query fails. If your source has times longer than a day (a duration), declare that column as
   `text`. Do not normalize by hand: pass the times as they are through `createRowEncoder`. If your
   source does not accept `24:00:00` in a `time` parameter, the source's error is shown: the value
   is not silently changed.
5. **Cancelling.** Every call carries `call.signal`. If it fires, finish soon (with any error) and
   release whatever you were holding. With the `cancel` capability, the source also stops working.
   Also check whether the signal is **already cancelled** when you start.
6. **Batches.** The result is delivered in batches of at least one row, none larger than
   `maxBatchRows`, `null` at the end and again after that, and never fewer rows than `maxRows` (the
   engine counts; you do not cut early). `connector.ts` already does it for you from the rows of
   `scan`.
7. **The options of `read`.** They arrive validated against `resource.fields` and with their
   defaults: the contract does it before calling your `read`. With options that do not fit (an
   integer at 0 where the minimum is 1, a 1.5, a key you did not declare), your `read` is not even
   called. Do not check them again; check only what a list of fields cannot express.
8. **Limits.** `request.limits` (in `execute`, `read`, `start` and `collect`) and `maxResources` (in
   `introspect`) arrive checked: each one is a finite number greater than 0. A `NaN`, an infinity, a
   0, a negative or something that is not a number is rejected earlier, and your method is not even
   called (ADR 0106). You get a frozen copy with only the contract's limits. There is no need to
   check them again. What can arrive is a fraction or a very large number: if your source wants an
   integer, or has a maximum (a timer's duration, a page size), round or trim it yourself, as
   Postgres does with its timeout.

### Step 4. Write the harness (`testing/harness.ts`)

The suite brings its own made-up data; **you tell it how to load that data into your test source**.
The harness returns your connector and a function `start(fixture)` that starts the source, loads the
tables in `fixture.tables` into it and returns a `ConformanceSource`:

| Field                         | What it is                                                                                         |
| ----------------------------- | -------------------------------------------------------------------------------------------------- |
| `config`                      | An account that can read everything that was loaded                                                |
| `wrongCredential`             | The same data with a credential the source rejects                                                 |
| `unreachable`                 | Data that points to a server where nobody answers                                                  |
| `noReadPermission`            | An account that gets in but cannot read                                                            |
| `writer`                      | An account that can write (to check that the connection test warns about it)                       |
| `partialWriter`               | One that writes only in one part, and not in the first thing the source lists                      |
| `network`                     | The network gateway that reaches the test source                                                   |
| `path(table)` / `read(table)` | Where each of the suite's tables ended up and how to ask for it (with `upload`, if it is uploaded) |
| `missingRead(mark)`           | A read of something that does not exist. Mandatory if your reads carry no `resource`               |
| `slow`                        | Something that takes several seconds to be delivered, to prove that cancelling cuts it off         |
| `activeWork()`                | How many reads are still running at the source. Mandatory if you declare `cancel`                  |
| `stop()`                      | Shuts the source down and deletes what was loaded                                                  |

The template's `testing/harness.ts` is commented field by field. Examples with real sources: the
Postgres one creates a new database on a test server (`TEST_DATABASE_URL`), the tables with
`create table` and accounts with different permissions; the API one starts a simulated service; the
files one writes the data as CSV.

`partialWriter` is the account that exposes a half-done check: it writes in a single table, which is
not the first one. With it the suite requires that the connection test does not say `not_detected`.
Leave it out only if your source does not grant permissions per resource.

`missingRead(mark)` is for a connector without a catalog, which defines what it reads through
options or through what is uploaded: the suite does not know how to ask it for something that does
not exist, so you provide it, with the mark you are given in the path or in the name (in the API
connector, `path: "/" + mark`). It has to fail as `configuration`, and the fixed message cannot
repeat the mark. With a catalog it is not needed: the suite builds the nonexistent path itself.

If your source cannot provide something, the harness omits it and **the suite skips it and says so
in the report** (without a credential there is no wrong one; without a network there is no server
that cannot be reached; a source that does not accept strange names declares
`hostileNamesUnsupported` with the reason). An omission without a reason does not pass. The test
data you add is made up, and the test passwords have at least 8 characters and are recognizable: the
suite looks for them in everything the connector delivers or writes.

The whole harness must be able to run **without anyone preparing it by hand**: if the source is a
container, the harness starts it; if that is not possible (there are no credentials), the connector
is tested against a simulator, like the API one and the data warehouse one.

### Step 5. Run the suite

```sh
pnpm conformance packages/connector-spreadsheets/src/testing/harness.ts#spreadsheetsHarness
pnpm conformance:connectors connector-spreadsheets   # yours, discovered the way CI does it
pnpm conformance:connectors                          # all of them (Postgres needs TEST_DATABASE_URL, see its harness)
pnpm --filter @mixto/connector-spreadsheets test     # the same suite from vitest
```

The report prints one line per check: `PASS`, `FAIL` (with the cause) or `SKIP` (with the reason).
It exits with 0 if nothing fails. There are 28 checks: the 22 of ADR 0023, the four ADR 0066 added
(`read_options`, `parameter_types`, `string_escape` and `single_statement`), `limits` from ADR 0106
and `formulas` from ADR 0228. A `FAIL` tells you which check and what it expected; run a single one
with `--only id,id`.

A `tabular` connector that declares `catalog` passes 18 and skips 10 (the query ones and the ones
for `sql` capabilities). A `sql` one with a credential and a network passes 23 and skips 5
(`read_options`, which is for connectors that read resources, and `formulas`, `estimate`,
`async_jobs` and `read_only_session`, if it does not declare them); a local one, with no credential
or network, 19 and 9. **Skipping is valid only if the report gives the reason and the reason is
true**: a test that passes because almost everything was skipped proves nothing. That is why
`conformance.test.ts` requires that the checks your manifest makes mandatory actually _pass_
(`wrong_credential` and `secrets` if you have a secret field, `unreachable` if you declare
`outbound_network`, the query ones if you are `sql`, `formulas` if you declare them, `read_options`
if you read resources, `abort` if you declare `cancel`, and always the two error ones and `limits`).
The list comes from the manifest (`testing/required-checks.ts`): there is no need to change it when
you change families, and you should keep it. It accepts only three being skipped, and only with
their reason: `no_read_permission` (your source has no permissions), `identifier_names` (your source
does not accept quoted names, and you say so with `hostileNamesUnsupported` in the harness) and
`single_statement` (your dialect declares that two statements are separated without a semicolon).
Any other skipped check makes the test fail.

### Step 6. Your own tests

The suite uses the simplest possible queries and reads; a connector that understands only those
passes. Everything specific to your source you test yourself, in `src/*.test.ts` (vitest):
pagination, each source error code mapped to its class, unusual types, a server that drops halfway
through, a secret not showing up in a message. Use `packages/connector-api/src/connector.test.ts` as
a model.

**If your connector loads resources** (it declares `resource` and the app keeps what it reads in the
store), it also brings two tests that live in the app, because what they test is the whole path and
not just your folder. They are new files: they change none that already exists.

- **Its test in the app**, against the real database and store: loading, querying from a dataset,
  refreshing and seeing the change, the ways it can fail (the previous load stays whole), the
  permissions, and no secret leaking through any output. Models:
  `apps/web/src/server/resource-load.test.ts` and `resource-load-spreadsheet.test.ts`.
- **Its end-to-end test**, in the browser: the connection, the load, the dataset in the editor and
  the refresh. Models: `apps/web/e2e/recurso-api.spec.ts` and `apps/web/e2e/planilla.spec.ts`.

### Step 7. The rules of the repo

Before you call the connector ready, run from the root: `pnpm lint`, `pnpm typecheck`, `pnpm test`
(it needs the test Postgres and S3, see section 2), `pnpm build` and `pnpm check:agnostic`, and look
for whatever the generator left for you to write (`grep -rn TODO packages/connector-<id>`). What
each one checks that may affect you:

- **Agnosticism.** No file names someone else's brand or a customer, or hard-codes a time zone or a
  currency. The examples and the test data are made up. A connector **can** name the public
  addresses of its own source (for example, a cloud's domain): declare which ones in its
  `package.json`, and it applies only inside its folder:

  ```json
  "mixto": { "platforms": ["googleapis"], "conformance": "src/testing/harness.ts#myHarness" }
  ```

  `platforms` are the names from the list in `scripts/agnostic.config.json` that your connector
  needs. A platform you do not declare is still forbidden.
- **Dependencies.** Declare in your `package.json` the repo packages you use. `core` imports nothing
  from the repo, and nothing imports `apps/web`.
- **No connector depends on another.** Your `package.json` declares no `@mixto/connector-*`, in any
  dependency field: removing a connector means deleting its folder, and that stops being true if
  another one uses it. `pnpm lint` checks it (`check:deps`), and
  `scripts/independent-connectors.test.mjs` deletes each connector in a copy and checks that the
  others install.
- **What two connectors share goes in `packages/source-kit`** (`@mixto/source-kit`, ADR 0095), never
  in one of them: it is moved there, its `exports` line is added, and each connector that uses it
  declares it. Today it contains cell inference and conversion (`./cells`), the limits of a text
  table (`./limits`), a service account's key (`./service-account`), an HTTP client over
  `context.network` (`./http`) and the file readers (see "`tabular` with uploaded content" in
  section 5). That package runs inside the connectors, with their credentials, so the same rules
  apply to it: all its code lives in its `src/` (step 8), it does not go out to the network on its
  own and it depends on no connector. A change in `packages/source-kit/src/` goes through the same
  review as a connector's `src/`.
- **The harness is discovered automatically.** `mixto.conformance` in your `package.json`
  (`file#export`) is what `pnpm conformance:connectors` reads, which is what CI runs. A connector
  without that line makes the command fail; it is not skipped silently.
- **Texts and colors.** A connector draws no screens: its texts go in the manifest, in `es` and
  `en`. If your source needs a screen of its own, that is outside this guide.
- **Every saved document carries its schema version**: hence `settingsVersion` and `upgrades`.

### Step 8. Install it in the app

There is nothing to do: the app includes **all** the connectors in `packages/connector-*` and
discovers them by itself (ADR 0081). You already did what is needed in the previous steps:

1. The connector's `package.json`, with `"name": "@mixto/connector-<id>"`, `"exports"` pointing to
   its `src/index.ts` and `"mixto": { "factory": "createSpreadsheetsConnector", ... }`: the name of
   the function that creates the connector. `pnpm connector:new` already leaves it written. The
   function can also create a list, when the same code serves several connection types that declare
   different things (MySQL and MariaDB): each with its `id` and its image case (step 9). **All the
   connector code the app loads lives in its `src/`** (ADR 0094): `exports` (and `main`, `module`,
   `types`, `imports` if you set them) point only to files in `./src/`, each entry written in full:
   no `..`, no wildcards (`"./*": "./src/*"` is not valid) and no symbolic links. The connector's
   folder is a real folder (not a link to another one), its `src/` is called exactly that, in
   lowercase, and under `src/` there are no links and no `node_modules` folder. No file in `src/`
   imports anything from outside `src/` (not even `../lib`). Whatever is not `src/` (the `imagen/`
   folder, for example) is not loaded by the app. The sensitive paths rule sends every change in
   `src/` to a separate review; that is why there cannot be code the app includes that lives
   somewhere else. If this is not met, the installation and the generation of the registry fail
   naming the connector and the field or the file, and `pnpm check:deps` names the import.
2. `pnpm install`: `.pnpmfile.cjs` adds the connector to the app (`@mixto/web`) and writes the
   connector in `pnpm-lock.yaml` (do not edit it by hand). Commit your folder and the lockfile.

On every `build`, `dev`, test and `typecheck` of the app, `scripts/generate-connectors.mjs` builds
`apps/web/src/server/connectors.generated.ts` (not committed to the repo) with one `import` per
connector, and `connectors.ts` registers them. With that the app shows it in the "New connection"
gallery, draws its form from the manifest, encrypts its secrets, explores its catalog and offers it
in datasets, without changing routes or screens. You do **not** have to touch
`apps/web/package.json`, `connectors.ts`, `next.config.ts`, the server mode `Dockerfile`, CI, the
agnosticism rule, the list of end-to-end tests or the image test (each connector brings its own
case, step 9).

If something is wrong, the build stops with an error that names the package: a
`packages/connector-*` folder without a `package.json` or with another name, without
`mixto.factory`, or whose function does not exist; an `exports` that leaves `src/` or uses a
wildcard; a symbolic link in place of the folder or under `src/`; two connectors with the same `id`;
or a connector that `pnpm install` has not linked to the app yet. Nothing is skipped or overwritten
silently. The template (`mixto.template: true`) is the only folder the app does not include.

### Step 9. The image case (`imagen/caso.mjs`)

Mixto Lab is installed as a Docker image (`deploy/server/Dockerfile`), and a connector can work in
the repo and not inside the image: a dependency the image does not install, a missing binary, a path
that changes. The image test (`deploy/server/image-connectors.test.mjs`) builds the real image,
starts it with a temporary Postgres and runs each connector's case against it. It is what tells you,
before the change goes into main, that your connector works in an installation (ADR 0087).

**The case travels with the connector**, in its folder and outside `src/` (it is not product code):

```text
packages/connector-<id>/imagen/caso.mjs             mandatory; `pnpm connector:new` leaves it written
packages/connector-<id>/imagen/caso-<other>.mjs     one for each additional connector in the same package
packages/connector-<id>/imagen/fuente-simulada.mjs  only if your source does not run in the test
```

**If your source is a server that runs in a container** (a MySQL, for example), `caso.mjs` also
exports `servicio`: `{ imagen, entorno, listo }`, with the image at a fixed tag, its environment
variables and the command that succeeds once it is ready. The test starts it on the app's network
and your case reaches it with `ctx.servicio(connectorId)`: `{ host, exec(args, { input }) }`. The
module itself makes up whatever password it needs when it loads. The model is in
`packages/connector-mysql/imagen/`.

The test discovers the cases the way the app discovers the connectors
(`scripts/connectors-installed.cjs` and `scripts/image-cases.mjs`): **there is no list to add
yourself to**, and nothing in `deploy/` changes. A connector without `imagen/caso.mjs` makes the
test fail with a message that names it; it is never skipped.

`caso.mjs` exports your manifest's `id` (`connectorId`) and a function `run(ctx)` that throws if
something fails (use `node:assert/strict`). All the cases load into the same workspace: give your
tables a name no other case uses (for example, with your connector's name), or the load collides
with `table_taken`. `ctx` carries `api(path, options)` (calls the app, in the test's workspace, and
returns `{ status, text, json }`), `db` and `psql(sql)` (a temporary Postgres, for seeding data) and
`fuenteUrl(id)` (where your simulated source answers). The models are in
`packages/connector-postgres/imagen/` (with a real database), `packages/connector-api/imagen/` and
`packages/connector-bigquery/imagen/` (with a simulated source) and
`packages/connector-files/imagen/` (uploads a file and queries it).

**What a case has to prove**, all of it against the running image and not against the repo's code:

1. **That the connection is tested**: `POST /connections/test` with a valid configuration and
   `report.ok === true`. This is what exercises the driver and its dependencies as the image
   installed them.
2. **That it is saved**: `POST /connections` answers 201 (it encrypts the secrets with the image's
   key).
3. **That it reads something from the source**: a query (`POST /queries/run`), or loading a file,
   and the rows that come back are the expected ones. A connection that opens and does not read does
   not prove the driver.
4. **Made-up data**, and no real secret: the source is your fake one.

The template brings only the bare minimum (that the image includes your connector and the app
announces it) and a `TODO`: once the driver exists, the case has to get as far as point 3. If your
source cannot run in a container in the test, write `imagen/fuente-simulada.mjs`: a module **without
imports** whose `export default async (req, res, p) => …` answers and returns `true` if it handled
the request (`p`: `{ path, method, headers, readJson(req), sendJson(res, status, body) }`). The test
runs it on the same network as the app, under `http://mock-sources:8080/<id>/`; your case reads the
address with `ctx.fuenteUrl(id)`. To try it on your machine:

```sh
node --test deploy/server/image-connectors.test.mjs   # needs Docker; builds the whole image
```

**When it runs.** In CI, and in the local check, only if the change can affect the image:
`node scripts/image-affected.mjs <base> <head>` writes `si` ("yes") or `no` by looking at which
files changed (`deploy/`, the lockfile, `pnpm-workspace.yaml`, the `package.json` files,
`.pnpmfile.cjs`, the scripts that build the registry and a connector's folder, yours included). When
in doubt it says `si`. A change only in the app's code does not run it.

## 4. Which files change outside your folder

The criterion is that adding a connector modifies no file outside its folder except the lockfile,
and today it is met (ADR 0081; before that it touched two files of the app, ADR 0044).
`packages/connector-plantilla/verificacion/crear-conector.test.ts`, which runs in `pnpm test`,
measures it in a copy of the repo:

| Act                                                                                                   | Files outside the connector's folder | Why                                                                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Creating** the connector, installing it, and passing the suite, the lint, the types and agnosticism | Only `pnpm-lock.yaml`                | It is a generated file: `pnpm install` writes it when a package is added to the workspace. Nobody edits it. With pnpm it cannot be avoided                                                                                                  |
| **Installing it** in the app                                                                          | None                                 | `.pnpmfile.cjs` adds everything in `packages/connector-*` to the app at install time, and the app's registry is generated on each build, test and development start (`apps/web/src/server/connectors.generated.ts`, which is not committed) |

A connector that loads resources also adds its test in the app and its end-to-end test (step 6):
they are new files in `apps/web`, and they change none that already exists. And if it needs code
that another connector already has, that code moves to `packages/source-kit` (step 7): moving the
file does touch the other connector, only once, and no connector gets an `exports` opened.

What used to change and no longer does: the transpilation list in `next.config.ts` (ADR 0044), the
conformance steps in CI, the `platformAllowedDirs` list of the agnosticism rule, the end-to-end
tests, and also `apps/web/package.json` and `apps/web/src/server/connectors.ts`.

**The dependency rule still holds in full.** "Each package declares in its `package.json` the repo
packages it uses": for the app, that declaration is its `package.json` plus what `.pnpmfile.cjs`
adds to it, and `pnpm check:deps` checks that the lockfile installs exactly that for `apps/web`. It
is code that runs at install time: its checksum is recorded in `pnpm-lock.yaml`
(`pnpmfileChecksum`), and `pnpm install --frozen-lockfile` fails if the file changed without the
lockfile.

### How it is checked

`pnpm test` runs `verificacion/crear-conector.test.ts` in `packages/connector-plantilla`. It makes a
disposable copy of the repo, creates a made-up connector there (`hojas-inventadas`) with
`pnpm connector:new`, runs `pnpm install`, the types, its tests, the conformance suite by command
and through CI's discovery, the lint and the dependency and agnosticism rules on it, and compares
the content of every file before and after. Then it checks that the app sees it: that its generated
registry imports it, that its types compile and that its registry lists it. It also checks that the
dependency rule fails if the lockfile does not match, that the frozen install fails if
`.pnpmfile.cjs` changes without its checksum, and that a half-made connector stops the build with an
error.

It fails if anything changes outside the folder other than the lockfile, if a file that names the
connectors appears in the app, if fewer than 15 checks pass, or if this guide does not name
`pnpm-lock.yaml` and `.pnpmfile.cjs`.

**What it does not measure**: that the app builds (`pnpm build`) and works end to end with the
connector installed. CI and the local check run that on the PR that installs a real connector (ADR
0081).

## 5. What changes for each family

### `sql`

It also declares a `dialect` in the manifest (the engine builds the query with it):

- `name`: the name of your SQL variant, in lowercase letters, numbers, hyphens and underscores (up
  to 40 characters, starting with a letter): `my-sql`. Whoever writes the query, a person or the
  agent, sees it.
- `identifierQuote`: `double_quote`, `backtick` or `bracket`.
- `identifierEscape`: `doubled` (the quote is repeated) or `backslash` (a backslash is put before
  it). **Declare it by looking at the source's documentation**, not because it resembles another
  one: a wrong value lets a name crafted on purpose close the quotes and carry on as part of the
  query.
- `stringEscape`: the same for **strings in single quotes**: `doubled` (`''`) or `backslash` (`\'`,
  and the backslash is escaped too). It does not have to be the same as for names: some sources
  repeat the quote in names and read the backslash in strings. The parser and the read-only filter
  use it to read your query. If your source changes it with a server setting, fix it when you open
  the session (Postgres does it in `connection.ts`).
- `statementSeparator`: `semicolon` if two statements need a semicolon between them, or `optional`
  if a space or a line break is enough. With `optional` the read-only filter also rejects the words
  that start a statement (`drop`, `create`, `exec`...); if your source has others, add them to
  `STATEMENT_START_WORDS` in `packages/query/src/read-only.ts`, with their test. Declaring
  `semicolon` on a source that does not require it lets `select 1 drop table t` through.
- `parameters`: an object with their style: `{ style: "numbered", prefix: "$" }` (`$1`),
  `{ style: "positional" }` (`?`), `{ style: "named", prefix: "@" }` (`@p1`) or
  `{ style: "inline" }`. Values are **never** pasted into the text: they travel separately with
  their type. With `inline` (a source without parameters) you must also provide `literal`, your
  escaping function, and the suite attacks it with values crafted to break the query.
- `parameterTypes` (optional): what each parameter's type is called in your source
  (`{ integer: "bigint", decimal: "numeric", ... }`; text has none). With that the engine writes the
  marker with its type, `CAST($1 AS bigint)`, and a parameter has the type it was declared with even
  if there is no column next to it (`{{a}} < {{b}}`). **Declare it if your source receives values as
  text and guesses their type from where they are** (Postgres). If it receives them with their type
  through the protocol (the data warehouse), declare nothing. `datetime` has two keys: `instant`
  (ends in `Z`) and `datetime` (wall-clock time). The suite checks it by comparing two parameters
  without a column. The items of a list (`id in ({{ids}})`) always go with the bare marker, whatever
  you declare: they have a column next to them that gives them a type.
- `rowLimit`: `limit`, `fetch_first`, `top` or `none`.
- `grouping` (optional): how your source compares a text letter by letter. Declaring it promises
  that the source accepts the author's query inside another one (ADR 0226). Also test whether it
  keeps that query's order: if it loses it when numbering the rows, declare `losesQueryOrder`; if it
  loses it even when filtering them, declare `filteringLosesOrder` as well ([ADR
0267](../adr/0267-mariadb-summarizes-at-the-source.md)). If your source compares, adds or nests in its
  own way, there is a field for each difference ([ADR
0288](../adr/0288-sql-server-summarizes-in-the-source.md)). The one most often missed: group "a" and "a "
  with your `exactText`. If they come out as one group, `distinctText` is missing, and **a row-level
  permission on one would show the other**.
- `formulas` (optional, requires `grouping`): one template for each operation of a formula, with its
  slots numbered (`divide: "({0} / NULLIF({1}, 0))"`). The list, with what each one has to give, is
  in `FORMULA_OPERATIONS` (`packages/connectors/src/manifest.ts`), and `formula-postgres.ts` is the
  model. Without declaring it, your connector does not compute formulas in the source. **A template
  that looks fine usually fails at an edge** (the last day of the month, a text with an accent,
  dividing by zero): declare it only if you can test it against a real database. The `formulas`
  check compares it with the server's calculation; for that, your harness loads the table
  `fixture.formulas` and says where it ended up with `formulasPath()`. If your source stores a
  narrower range of dates and times than the years 0001 to 9999, say so with `instantRange`. If in
  your source a comparison is not a value (you cannot ask for `select a = b`), declare `flag` and
  `condition`, which turn one into the other ([ADR 0291](../adr/0291-formulas-in-sql-server.md)).
- `exactNumbers` (optional): how many integer digits and how many decimals your source stores in an
  exact number, if it has a cap. Declaring it together with `formulas` requires three more
  operations (`fits`, `multiply` and `short_float`), because **a calculation that does not fit has
  to fail, never give another figure**. Before you say there is no cap, multiply two long numbers
  and pass one through a subquery: some sources truncate without warning.
  `packages/connector-mysql/src/formulas.ts` is the model ([ADR
0266](../adr/0266-formulas-in-mysql.md)).
- `valueTypes` (optional): the column type that stores each value of a formula. Only if your source
  cannot name a value without saying what type it is: then the `once` template writes it with `{3}`
  ([ADR 0270](../adr/0270-formulas-in-mariadb.md)). Test your templates on several versions of
  your source: if any gives another figure, the session checks for it before running the formula, as
  in `packages/connector-mysql/src/formula-check.ts`.
- `nestedSelects` (optional): how many `SELECT`s your source accepts inside one another, not
  counting the outermost, if it has a cap. It is compared with the finished query: one that exceeds
  it is rejected before it is sent, with the reason.
- `writtenText` (optional): how a text is written inside a query that a person will read, which the app
  writes when somebody keeps only some rows of a table
  ([ADR 0392](../adr/0392-the-drawing-over-a-column-looks-at-its-rows.md)). `exact` says that a plain `=`
  tells two texts apart letter by letter: do not declare it if your source, or the collation of a column,
  merges capitals or accents. `prefix` is what goes before the quotes, such as the `N` of SQL Server. Without
  it, the texts are compared with `grouping.exactText`.

The session has `execute(query, parameters, limits)` instead of `read`.

**Converting the template to `sql` takes six changes.**
`packages/connector-plantilla/verificacion/conversion-a-sql.test.ts`, which runs in `pnpm test`,
makes them and measures them: with the template's credential and network, the suite passes 23 checks
and skips 5 (`read_options`, plus `formulas`, `estimate`, `async_jobs` and `read_only_session`,
which were not declared).

1. `manifest.ts`: `family: "sql"`, remove `resource` and add `dialect`.
2. `source.ts`: in `SourceLink`, `scan(path, call)` becomes `execute(sql, params, call)`, which
   returns the same thing (`columns` and `rows`). An error in the query is `syntax`.
3. `connector.ts`: in the session, `read` becomes `execute(request, call)`, which calls
   `link.execute(request.sql, request.params, call)` and splits into batches with `request.limits`.
   There is no `firstRows` any more: the request brings the limits.
4. `testing/fake-source.ts` (or your test source): make it understand the queries the suite builds
   with the dialect. There are few forms, and they are listed in
   `packages/connectors/src/conformance/harness.ts`:
   - `SELECT * FROM <table> [WHERE <column> = <value>]`, where the value is the marker (alone or
     with its type, `CAST(<marker> AS <type>)`, if you declare `parameterTypes`) or a string in
     single quotes written with your `stringEscape`;
   - `SELECT * FROM <table> WHERE <value> < <value>`, two parameters without a column next to them;
   - two of those in a row without a semicolon, which have to fail if you declare `semicolon`;
   - a badly written one and, if you declare `read_only_session`, a `DELETE` with the `writer`
     account.

   A badly written query, or a table or column that does not exist, is `syntax`. And as in SQL,
   comparing with a null parameter returns no rows: the suite checks it. **With a real database
   there is nothing to write.** With an in-memory fake source there is not either, if your dialect
   uses double quotes and `$n` markers: `planMemoryQuery`, from `@mixto/connectors/testing`, reads
   exactly those queries and picks the rows (it is what the test above uses). With another dialect,
   start from that reader (`packages/connectors/src/testing/memory-sql-connector.ts`) or from the
   data warehouse's (`packages/connector-bigquery/src/testing/sim-sql.ts`).
5. `testing/harness.ts`: remove `read` and, if you declare `cancel`, set
   `slow: { sql: "SELECT * FROM <slow table>" }`, with the table quoted by
   `qualifiedName(manifest.dialect, path)`.
6. `index.ts`: remove the export of the resource's fields, which no longer exist.

`conformance.test.ts` does not change. Complete models:
`packages/connectors/src/testing/memory-sql-connector.ts` (all the capabilities, over an in-memory
source), `memory-inline-connector.ts` (an `inline` dialect with `literal` and backslash escaping),
`packages/connector-postgres` (native parameters, read-only session, cancellation) and
`packages/connector-bigquery` (estimation, jobs collected later, byte limit).

### `api`

Same as `tabular`: `read(resource, options, limits)`. What is specific is everything around HTTP:
the credential goes in a **header, never in the address**; requests go out through
`context.network.fetch`, which checks the destination at every hop; redirects are followed only
within the same origin; pagination has a cap on pages and on requests, and the JSON is flattened
into rows. Look at `packages/connector-api` (ADR 0036). The harness starts a simulated service.

### `tabular` with uploaded content (files)

If a person uploads the content, declare `resource.upload`, and `read` receives `request.upload`
(`stream()` delivers the bytes) and `request.typeOverrides` (the types the person corrected by hand:
deliver them with that type or fail with `configuration`). A connector like this may have no
credential and no network: the harness omits `wrongCredential` and `unreachable`, and the suite
skips those two checks. Look at `packages/connector-files` (ADR 0040).

`resource.upload` has two parts, both mandatory:

```ts
upload: {
  // The ones you accept: without a dot, in lowercase, without repeats.
  extensions: ["csv", "xlsx"],
  // Which of those are text, and in which encodings each one can come.
  text: [{ extension: "csv", encodings: ["utf-8", "windows-1252"] }],
},
```

- **`text` says what is text.** An extension that is in `text` is text; an accepted one that is not
  there is not (a spreadsheet workbook, which is a zip). If none is text, write `text: []`: there is
  no default, because any default would be an assumption about your files.
- **Encodings go by their `TEXT_ENCODINGS` name** (`packages/connectors/src/uploads.ts`): those of
  the web's encoding standard, which is what the platform's decoder reads, such as `utf-8`,
  `windows-1252`, `utf-16le` or `shift_jis`. Another name for the same encoding (`latin1`, `utf8`)
  is rejected, and the error says which one to write. Declare only the ones your connector can read:
  the platform accepts a file that is text in any of them.
- **What the check rejects** when your connector is registered (`defineConnector` and
  `checkConnector`), with an error that says what is missing and where: `text` missing; a text
  extension without an encoding; an encoding the platform does not know, or a repeated one; a text
  extension that is not among the accepted ones, or is declared twice.
- **What the platform does with it.** When an upload with a text extension completes, it looks at
  the first 8 KiB and rejects it (`not_text`) if they are not text in any of your encodings: because
  of control characters no text carries (a null, for example) or bytes none of them reads (ADR
  0079). Your connector never sees that file. An extension that is not text goes through without
  that check: **you check what it contains** when you read it, and if you cannot read it you fail
  with `configuration`. If the installed version of your connector no longer accepts the extension
  of an upload that started earlier, the upload is removed when it completes, with
  `unsupported_extension`.
- **A broad encoding affects the check.** With `utf-16le`, or with one that reads any byte
  (`windows-1252`, `x-user-defined`), more files that are not text get through: you will see them
  when reading. Declare the ones you really need.
- **What the suite checks.** The `manifest` check makes sure that what your harness uploads matches
  the declaration: that you upload only if you declare `upload`, that each file has an accepted
  extension, and that the beginning of each file with a text extension is text in your encodings, by
  the platform's same rule. Otherwise, the platform would reject the very file your connector is
  tested with. For the slow read (`slow`) it looks only at the name.
- **If you declare `upload`, your harness uploads.** At least one of the two tables the suite reads
  from your connector (`types` and `long`) has to arrive as an uploaded file (`read(table)` with
  `upload`). If your connector also reads from a catalog and your harness asks for everything that
  way, `manifest` fails: the suite would not read any upload, and your declaration would pass
  without anyone looking at it. The slow read does not count.

The rule for what is text (`looksLikeText`, `TEXT_SNIFF_BYTES`) and a name's extension
(`uploadExtensionOf`, whatever follows the last dot, in lowercase) are in `uploads.ts`, and the
platform and the suite use them alike.

**To read a CSV, an Excel workbook or a JSON, do not write your own reader.**
`@mixto/source-kit/file-reader` (`readFile`) is the reading that the files connector and the remote
file one use: the same file gives the same table, whether uploaded or read from outside (ADR 0108).
It takes the content as an upload (`UploadedContent`) and what it is (`kind`: text, workbook, JSON
or JSON Lines), and returns the row cursor, with type inference, limits and batches already taken
care of. A file's reading options (their fields in the manifest and their validation) are in
`./file-options`, the CSV reader in `./csv` and the `.xlsx` workbook one, with its limits on
decompressed size, in `./workbook`. If the content does not come from a platform upload, pass it
through `textChecked` before reading it as text: it is the same check the platform makes on an
upload (ADR 0100). The tests have their builders in `./testing/csv-text` and `./testing/workbook`.

### A source with no network or credential

A file on the server, or something embedded. This was tried with a made-up connector of the `sql`
family over a local SQLite file. Today the same conversion test measures it
(`verificacion/conversion-a-sql.test.ts`, the local variant): the suite passes 19 checks and skips
9, each with its reason. What changes:

- **Manifest:** no `secret` field, and `local_files` instead of `outbound_network` (the connection's
  data can be just the file's path). `local_disk` is something else: a disk for temporary files.
- **Driver:** it provides `open(config, context)` instead of `resolve` and `connect` (`LocalDriver`,
  in `source.ts`). There is no server to find: the connection test does not report the `resolve`
  step, and nobody asks you for a network destination. If your source has no credential either, your
  `SourceLink` does not include `authenticate` and that step is not reported either. `open` checks
  that the file exists (`configuration` if not).
- **Permissions:** opening the file for reading is the job of `checkRead`, which throws `permission`
  if it cannot: that way, "an account that gets in and cannot read" is a file without read
  permission. `detectWrite` looks at whether the file can be written.
- **Harness:** it omits `wrongCredential` and `unreachable` (the suite skips them with their
  reason). Build `config` with a read-only file, `writer` with a copy that can be written (so that
  the connection test warns) and `noReadPermission` with a file without read permission. `network`
  can be `createTestContext().network`, from `@mixto/connectors/testing`.
- **`conformance.test.ts`:** it does not change.

**Be careful with what you read.** A local connector reads from the server where the installation
runs, and today nothing stops it from reading any file the process can open. The contract does not
yet have a gateway to files, like the network one, where the installation says which folders can be
read (ADR 0066, still open). **A local connector does not go into main without it**: if you are
going to write one, that gateway comes first.

## 6. What the suite does not check (you test it)

- That a result **is cut off and reported** when it reaches the limit: the engine does it, by
  counting. The suite only requires that you do not deliver fewer rows than the limit and that you
  finish in time when cancelled.
- That you **really deliver in parts** (`streaming`): only the batch protocol is checked.
- Queries longer or more complex than the suite's, or more than one resource at a time.
- That `identifierEscape` is your source's **when the source does not accept strange names**: with
  `hostileNamesUnsupported`, `identifier_names` is skipped and the escaping goes untested. Verify it
  against the source's documentation and leave the test written.
- That the fixed message does not repeat the **connection's** data (server, user): there is no way
  to look for them without false alarms. Passwords are looked for.
- That `cancel` really stops the work, if your harness does not provide `activeWork`: without it the
  suite cannot see it. Provide it whenever your source lets you count what is running.
- Your source's own security: which statements or functions can write even though the query starts
  with `SELECT`. The read-only credential is the real guarantee.
- That `read_only_session` is decided by **the source** and not by a filter of yours: the suite
  sends a `DELETE` with an account that can write and requires it to be rejected, and a well-made
  text filter passes that too. State in your connector's ADR which of the two ways your source uses.
- That `detectWrite` looks at **everything** before saying `not_detected`, if your harness does not
  provide `partialWriter`.
- That your `stringEscape` is the source's under **any server setting**: the suite runs against your
  test source, with its default settings.
- That you **read each encoding you declare** in `resource.upload.text`: the suite checks that your
  test file is text in one of them, not that your connector reads them all. Test a file in each one
  (`packages/connector-files/src/connector.test.ts` does it with windows-1252).
- That you **reject what you cannot read** from an extension that is not text: the platform does not
  check it for you. A broken file, or one in another format, with that extension fails with
  `configuration`.
- The **extensions your harness does not upload**: the suite looks only at the files you give it. If
  you declare `csv` and `tsv` and upload only `.csv`, it checks nothing about `tsv`. Test a file of
  each extension you declare.

## 7. What the contract does not say yet

The contract's second round (ADR 0066, approved on 20 November 2026) closed seven of the gaps this
section used to list. First comes what was closed, with what you do now; then what is still open.
**What is open is not changed here:** changes to the contract are decided by the project's
maintainers.

### What the second round closed

| Gap                                                                            | How it ended up                                                                                                                                                                  |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The suite could not provoke "a resource that does not exist" without a catalog | The harness provides `missingRead(mark)`, mandatory without a catalog. `error_classes` and `error_messages` are no longer skipped (step 4).                                      |
| `checkConnector` did not validate the options of `read`                        | The contract validates and completes them before calling `read`. Do not check them again (step 3, rule 7).                                                                       |
| The dialect did not declare how strings are escaped                            | `stringEscape`, mandatory and with no default. `string_escape` checks it (section 5).                                                                                            |
| The dialect did not declare a parameter's marker with its type                 | `parameterTypes`: the engine writes `CAST($1 AS bigint)`. Nobody has to write `{{n}}::int`. `parameter_types` checks it (section 5).                                             |
| Statements without a semicolon                                                 | `statementSeparator`, mandatory and with no default. `single_statement` checks it (section 5).                                                                                   |
| What `read_only_session` promises                                              | The effect, and that the source decides: a read-only session, or classifying each statement. The data warehouse declares it (step 2).                                            |
| A local source had no requirement or step of its own                           | The `local_files` requirement; the connection test reports only the steps that apply; the template accepts a local driver (section 5, "A source with no network or credential"). |

Two more things were written down: `not_detected` means a complete check of the write permissions
(step 3), and a number of more than 1,000 digits arrives as null also if your library delivers it as
a `bigint`.

**What the typed marker costs**, so you know when you declare `parameterTypes` (measured against
Postgres 16 in `packages/connector-postgres/src/postgres.dialect.test.ts`): a number parameter that
was not declared an integer travels as a decimal and, compared with an integer column, the database
does not use its index; a number compared with a text column stops working; and where the database
wants a small integer (`left(name, {{n}})`) you still have to write the conversion. When the source
rejects a query like that, the editor tells the person which type each parameter traveled with and
what to declare. Lists pay none of this: they go without a type, as before.

### What version 3 closed

Version 3 (ADR 0100, 22 November 2026) closed a gap left by the check that an upload is text (ADR
0079): the contract did not say which uploads are text, and the platform checked them all as if they
were, with the encodings it read from the files connector's `encoding` field (and only `utf-8` if a
connector did not have that field).

| Gap                                                                            | How it ended up                                                                                                                                  |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| The contract did not say which uploads are text or in which encodings          | `resource.upload.text`, mandatory and with no default: each text extension with its encodings. The other accepted ones are not text (section 5). |
| The text check read the encodings from a field with a fixed name               | It reads them from `resource.upload.text`. The names of your fields do not matter.                                                               |
| An upload that is not text (a spreadsheet workbook) was rejected as `not_text` | If you do not declare it as text, it goes through without that check and you check it when reading.                                              |

**From 2 to 3, one number changes and, if you have uploads, one list.** `contract: 3` in the
manifest and, if you declare `resource.upload`, its `text`. A connector written for 2 is rejected
when it is registered. Nothing saved changes: the manifest is not saved.

### Limits arrive already checked

A change on 22 November 2026 (ADR 0106) closed a gap left by the review of the API connector (ADR
0072): the contract did not check the limits a connector receives, and one that did not defend
itself lost its cap with a `NaN` (comparing with `NaN` is always false). The API connector read 40
MiB that way.

| Gap                                                     | How it ended up                                                                                                                                   |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `checkConnector` did not check the limits of each call  | It checks them in `execute`, `read`, `start` and `collect`, and `maxResources` in `introspect`, before calling your method (step 3, rule 8).      |
| Each connector had to defend itself against a bad limit | A limit that is not a finite number greater than 0 fails with an internal error (`invalid_limits`) that says which one and why, and it is logged. |
| The suite did not check it                              | The `limits` check requires it of every connector (step 5).                                                                                       |

**The version does not change, and there is nothing to do in your connector.** If you already
checked your limits, you can leave it: it does no harm. What the contract does not require yet is
that they be integers: a fraction goes through.

### What is still open

1. **`fetch` does not separate `resolve` from `connect`** (ADR 0035). An HTTP connector cannot
   report the two steps separately; `connector-api` asks for `network.endpoint` first as a probe for
   the `resolve` step, with one extra resolution per test. _Proposal:_ a step of its own for HTTP.
2. **`estimate` does not return the statement type** (ADR 0035): there are two dry runs per query
   when the engine asks for it. _Proposal:_ let `estimate` return it.
3. **`introspect` delivers the catalog all at once, up to a cap** (ADR 0022): a source with more
   resources than the cap leaves out the rest, and there is no way to ask for a part. _What you do:_
   order the catalog by what matters most and signal it with `truncated`.
4. **Long queries in serverless mode** (ADR 0034). It is not a gap, but it is worth knowing: an
   `sql` source that wants long queries without tying up a request declares `async_jobs` (a job's
   receipt is a small piece of JSON data, without secrets, that works from another session), and the
   suite tests its four methods. Without `async_jobs`, a long query occupies a request.
5. **The gateway to a local source's files** (ADR 0066). `local_files` only declares that the
   connector reads files on the server: nothing stops it from reading any of them. A gateway is
   missing, like the network one, where the installation says which folders can be read. _What you
   do:_ do not write a local connector without it; it is the first thing it needs.
6. **Whatever else the parser deduces from the dialect** (ADR 0030, 0066). What opens a comment
   (`#`, `--` without a space) and whether `$$` or `'''` open a string is still deduced from how it
   quotes names. With separate parameters, a wrong reading only rejects the query or makes it fail,
   and in a source without parameters the parser already reads all the variants. _What you do:_ if
   your source reads any of that differently, note it in your connector's ADR.
7. **Nobody reads `requirements` yet** (ADR 0066). The requirements are a declaration: the app does
   not refuse to register a connector that asks for something the installation does not offer. _What
   you do:_ declare them anyway; it is what the app will read once it checks it.
8. **Limits do not have to be integers** (ADR 0106). The contract rejects what is not a finite
   number greater than 0, but lets through a fraction and a very large number. No caller in the app
   sends them today. _What you do:_ if your source wants an integer or has a maximum, round or trim
   it yourself (step 3, rule 8).

## 8. Where to look

| If you need…                                      | Look at                                                                                      |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| The contract, type by type                        | `packages/connectors/src/connector.ts`, `manifest.ts`, `fields.ts`, `values.ts`, `errors.ts` |
| A minimal connector that passes the suite         | `packages/connector-plantilla`                                                               |
| A SQL source with all the capabilities, in memory | `packages/connectors/src/testing/memory-sql-connector.ts`                                    |
| The suite's checks                                | `packages/connectors/src/conformance/checks.ts` and ADR 0023                                 |
| How to build a harness for a real source          | `packages/connector-postgres/src/testing/harness.ts` and the other `harness.ts` files        |
| How the app registers and shows the connectors    | ADR 0027, ADR 0081 and `apps/web/src/server/connectors.ts`                                   |
