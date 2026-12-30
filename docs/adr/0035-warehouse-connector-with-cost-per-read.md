# 0035. Cloud warehouse connector with cost per read

Phase and task: F1 · 15

Date: 2026-11-18. Status: the builder's proposal, reviewed in another session on the same day (see
"Changes from the review", at the end). Task 15 of F1. Anything marked as a proposal was not requested.

The request: the reference implementation of the family of cloud warehouses that charge per read. It
tests cost estimation, jobs collected later, a credential that is a file and the byte cap. It is done
when it passes the conformance suite and a query over the byte limit is rejected before it runs.

There is no real credential: it is tested against a simulated source that speaks the same protocol, with
made-up data. Nothing in the connector contract changed.

## Decision

**A package of its own, `@mixto/connector-bigquery`** (`packages/connector-bigquery`), like the Postgres
one. Everything that names the source lives there. It is added to the app's registry with
`createBigQueryConnector()` (one line in `server/connectors.ts`, its package in `package.json` and in
`next.config.ts`).

**Without the source's library.** A library brings its own networking and would bypass the door that
checks destinations (ADR 0025) without `check-deps` seeing it. The connector speaks REST by hand over
`context.network.fetch` and signs the access token request with `node:crypto`. It adds no third-party
dependency.

**What the manifest declares.** `sql` family, `settingsVersion` 1.

| Part         | Value                                                                                               |
| ------------ | --------------------------------------------------------------------------------------------------- |
| Fields       | `credentials` (secret, multiline), `projectId`, `location`, `apiUrl`, `tokenUrl`                    |
| Dialect      | Names with backticks and backslash as escape; parameters `?`; `LIMIT`                               |
| Capabilities | `catalog`, `estimate`, `cancel`, `streaming`, `async_jobs` (no `read_only_session`, see the review) |
| Requirements | `outbound_network`                                                                                  |

**The credential is a service account's JSON file**, pasted whole into a multiline secret field. Its key
signs a request (RS256) that the source exchanges for a one-hour access token. The token lives only in
the session, renews itself when less than 60 seconds remain and, if the source answers 401, a new one is
requested and the request is repeated once. A file that cannot be read comes out as a `configuration`
class error with a fixed message: the errors from reading JSON and keys repeat what they were given, so
they are discarded.

**Network destinations are readable fields, not part of the file** (ADR 0024). `apiUrl` and `tokenUrl`
(advanced, empty = the service's public addresses) are cleared with the network door. The file's
`token_uri` is ignored: that way changing a destination requires writing the credential again, and a
saved key is never sent wherever someone else chose. The token request goes with `redirect: "error"`,
like all the others.

**Each query is a job with a name we choose before launching it** (`mixto_<uuid>`). That way it can be
canceled at any time, even if the request that created it has not come back yet. A job's receipt is
`{ jobId, location }`: it works from another session and carries nothing secret. `execute` is `start`
plus waiting plus reading; `start`, `check`, `collect` and `stop` are the four `async_jobs` methods.

**The byte cap is enforced in four places**, from farthest to closest to the source (the second one was
added by the review):

1. The engine (ADR 0031, step 6) calls `estimate` and rejects what goes over the cap before running.
   `estimate` is a dry run (`dryRun`) at the source: it costs nothing and creates no job.
2. `execute` and `start` do their own dry run (the one for the `SELECT` barrier) and do not launch the
   job if it says it goes over the cap, whether or not the query goes through the engine.
3. `execute` and `start` send the same cap to the source (`maximumBytesBilled`), which on its own
   rejects anything that would exceed it if the dry run fell short.
4. The engine checks what the source reports (`totalBytesProcessed`) after each batch.

**Canceling** sends the job cancellation with its own signal and its own deadline (5 seconds), because
the call's one is already canceled, and waits for the answer before returning the error. A call that
starts out canceled never reaches the source. The engine's deadline also travels to the source
(`jobTimeoutMs`).

**Results** are requested in pages (`getQueryResults`), with long polling while the job runs. Instants
are requested as whole microseconds so as not to lose the fraction. An array or a record arrives as
`json`; anything with no common type (geography, intervals) arrives as `text`. Integers, decimals and
dates arrive from the source as text and are converted with `toCommonValue`, without going through a
machine number.

| Source type                                       | Common type                                   |
| ------------------------------------------------- | --------------------------------------------- |
| `INT64`                                           | `integer`                                     |
| `FLOAT64`                                         | `float` (`NaN` and infinities arrive as null) |
| `NUMERIC`, `BIGNUMERIC`                           | `decimal`                                     |
| `BOOL`                                            | `boolean`                                     |
| `DATE`, `TIME`                                    | `date`, `time`                                |
| `DATETIME`, `TIMESTAMP`                           | `datetime` (only the instant has `Z`)         |
| `JSON`, `ARRAY`, `STRUCT`                         | `json`                                        |
| `BYTES`                                           | `binary`                                      |
| the rest (`STRING`, geography, intervals, ranges) | `text`                                        |

A parameter travels with its type: `decimal` is `NUMERIC` if it fits (29 integer digits and 9 decimals)
and `BIGNUMERIC` if not; `datetime` with `Z` is `TIMESTAMP` and without it `DATETIME`.

**The catalog** comes from the source's REST catalog (at no cost): datasets, their tables and each one's
record (columns, rows, comment), eight at a time. A table the credential cannot read is not listed. A
resource's path is `[conjunto, tabla]`, within the connection's project.

**The connection test.** `resolve` (the network door checks the address of the API and of the token),
`connect` (requesting the token: if there is no answer, it fails here), `authenticate` (the source
answered and rejected the credential), `read` (listing data and dry running `SELECT 1`, which amounts to
being able to launch queries) and `write_check`. A credential file that cannot be read fails at
`authenticate`; a badly written address, at `resolve`. Opening the session also requests the token: a
bad credential or a server with nothing there fails on open, not on the first query.

**The suite.** `testing/harness.ts` (`bigQueryHarness`) runs it against the simulated source. 20 of 22
pass; `identifier_names` is skipped, with its reason shown (see "What it costs"), and so is
`read_only_session`, which the connector has not declared since the review. It also runs through the
real network door, with sockets (`bigquery.http.test.ts`).

### The simulated source

`testing/simulated-source.ts` is a `(Request) => Response` function: access token with signature, dry
run, jobs with a chosen name, long waits, cancellations, pages, catalog and per-table permissions. It
rejects what the real source rejects (a signature that is not the account's, a mismatched audience, an
expired token, an account without permission, a nonexistent project, an exceeded byte cap, table names
with quotes) and counts what happens (`stats`) so as to assert, for example, that a query rejected for
its cost never launched a job. It understands the little SQL the suite builds
(`SELECT ... FROM ... WHERE col = ? LIMIT n` and `DELETE`).

It is a function and not a server because test helper files (`testing/`) cannot import `node:http` (rule
5 of `check-deps`, which ADR 0026 kept for them). The harness plugs it into an in-process network; a
test (`*.test.ts`, which can) puts it behind a local server and reaches it through
`createGuardedNetwork`. The keys are generated on each run: none is kept in the repository.

## Proposals (not requested)

- **`read_only_session` without a read-only session at the source** (the review did not accept it: the
  barrier stays and the capability is not declared; see "Changes from the review"). ADR 0022 defines the
  capability as "opens the session read-only", and this source has no such thing: the barrier is in the
  connector, not in the source. It is a broader reading of the contract, and the review decides it. The
  source does not have it. Before running or launching, a dry run says what type of statement it is, and
  only `SELECT` passes: a `DELETE`, a `CALL`, a script or a response without a type are rejected as
  `permission`, even with an account that can write. It costs one more dry run per query (no cost in
  bytes, but some latency). If the review prefers not to declare it, it is removed from the capabilities
  and the check is skipped; the credential is still the real guarantee and the connection test still
  warns if it can write.
- **Our own simulated source, rather than an emulator from a fixed image.** No third-party emulator was
  tried. The task's condition requires asserting that no job was launched, and that requires counting
  what reaches the source, plus per-account signatures, per-account permissions, a job that keeps
  running and the bytes of a dry run: all easier to write and to see in a source of our own of 700 lines
  than in an image whose details are unknown. If the review knows a reliable emulator that covers this,
  it can be added as a second run.
- **The `connector-bigquery` package and its allowed folder in `agnostic.config.json`.** The source's
  public addresses (`bigquery.googleapis.com`, `oauth2.googleapis.com`) contain a word from the platform
  list. ADR 0022 says each connector names its platform only inside its folder, but the rule only
  allowed `deploy/examples` and `docs`. `packages/connector-bigquery` is added to `platformAllowedDirs`:
  it is the only change outside the connector's folder, besides registering it and adjusting the
  connections walkthrough (below). Nothing in the app, the engine or the interface names the platform.
- **An adjusted end-to-end walkthrough** (`e2e/conexiones.spec.ts`). With two connectors installed, "New
  connection" first shows the list to choose from, and the walkthrough assumed a single connector. Now
  it picks the Postgres card (and checks the warehouse one is there) and the others go straight there
  with `?connector=postgres`. The walkthroughs of tasks 17 and 18 will run into the same when they
  register.
- **Destinations as readable fields, and the file's `token_uri` ignored** (above).
- **A location field and a project field.** If the project is left empty, the file's is used.
- **`write_check` with a table's permissions.** The source is asked what permissions the account has on
  the first table there is (`updateData`, `delete`). Without tables, it stays `unknown`. The suite sees
  `detected` with an account that writes and `not_detected` with a read-only one.
- **The source's message is stripped of the token, the signed request and the key** before being saved
  in the error (`createScrubber`), on top of what ADR 0024's wrapper already does: the wrapper does not
  know the token, which the connector obtains itself.
- **A secrets test of its own** (`bigquery.test.ts`): it looks for the key's body, the signed request
  and the token in errors, logs and receipts, besides what the suite already looks for (the whole file).
  The suite's secret is only searched for whole; these, in pieces.

## What it costs

- **None of this was tested against the real source.** There is no credential. The shape of requests and
  responses comes from the source's documentation. What someone with a credential must confirm by
  running the suite by hand (still pending: a harness against the real source is missing, one that
  creates and deletes a test dataset):
  - **the first thing to try with a credential**: that the dry run of a `SELECT` returns
    `statistics.query.statementType` (the documentation says statistics are filled in on a dry run). The
    barrier fails closed: if the source does not send it, every query is rejected as `permission`. The
    same for a `DELETE` or a script, which must send their type;
  - that a null parameter is accepted as `{ value: null }`;
  - that a `maximumBytesBilled` below the minimum the source charges per query does not reject small
    queries;
  - that the reason of a job that ran out of time is recognized (today, any reason containing
    `timeout`);
  - that the `bigquery` permission (the one `jobs.insert` and its cancellation require) is the minimum,
    and that `testIamPermissions` on a table returns the permissions asked about;
  - that `identifierEscape: "backslash"`, declared from the source's lexical documentation, is what the
    source applies. **The suite does not test it**: according to the source's documentation, a table
    name only allows letters, marks, numbers, connectors, hyphens and spaces, and a column name does not
    allow double quotes, backticks, brackets or backslashes, so `identifier_names` is skipped with its
    reason written down. The only thing backing the escape is `quoteIdentifier`, which with
    `"backslash"` keeps any name enclosed.
- One more dry run per query (the read-only barrier), besides the one the engine does when estimating.
  If the contract later lets `estimate` also return the statement type, the engine and the connector can
  share it.
- **Gaps in the contract** this task found, without changing it (the team decides them):
  - an HTTP connector cannot separate `resolve` from `connect`: `fetch` does both at once. It was solved
    by first asking for `network.endpoint`, as a probe for the `resolve` step, with one more resolution
    per test;
  - `estimate` cannot return the statement type, so there are two dry runs per query;
  - if a source does not allow odd names, `identifier_names` is skipped and the declared escape goes
    untested (already noted in ADR 0023).
- The catalog requests one record per table (eight at a time): for a source with a thousand tables that
  is a thousand requests. Task 7 can request fewer if the contract lets it ask for a part.
- A table from another project can be reached by writing its full name in the query, but the catalog
  only lists the connection's project.
- There is no schema of an earlier `settingsVersion` to convert: this is version 1.

## For the tasks that follow

- **Task 6 (form).** `credentials` is a multiline secret: the field accepts a pasted file (the form
  draws it as a text box, `connection-form.tsx`). A multiline box does not mask what is typed, unlike a
  one-line secret: while it is being pasted, the key is visible on screen. It was not changed here.
  `location`, `apiUrl` and `tokenUrl` are advanced and stay folded. Changing `apiUrl` or `tokenUrl`
  requires writing the credential again (ADR 0024).
- **Task 9 (engine), already in main.** With `estimate` declared, a byte cap rejects without running
  (walkthrough in `bigquery.test.ts`). With `async_jobs`, task 11 can keep a several-minute query
  outside the request.
- **Task 11 (queue and cancellation).** `start` returns the receipt `{ jobId, location }`; `stop` is
  idempotent. A job still running at the source when the wait is cut off is stopped with `stop`, not by
  closing the session.
- **Tasks 16, 17 and 18.** A harness that needs a simulated server and cannot import `node:http` does
  the same: a `(Request) => Response` function behind an in-process network for the harness, and a
  `*.test.ts` test that puts it on a local server (`bigquery.http.test.ts`).
- **Task 20 (guide).** This package is the example of an HTTP connector with a file credential: `api.ts`
  (requests and token), `errors.ts` (translation into the seven classes), `values.ts` (types).

## How it is tested

- `conformance.test.ts` and
  `pnpm conformance packages/connector-bigquery/src/testing/harness.ts#bigQueryHarness`: 21 checks pass
  and `identifier_names` is skipped, with the reason in the report (20, with two skipped, since the
  review).
- `bigquery.http.test.ts` (2): the same suite through `createGuardedNetwork` and sockets; a destination
  the installation does not allow fails at `resolve` as `configuration`.
- `bigquery.test.ts` (24):
  - **The task's condition**: with the engine's `executeQuery` and a real session against the simulated
    source, a query that would read 50 MB with a 1 MB cap is rejected with `limit_exceeded` and
    `limit: "bytes_read"`, and the source's counter shows one or more dry runs and **zero jobs
    launched**; with the cap above that it runs and launches one.
  - The cap travels to the source: `execute` and `start` that bypass the engine are rejected
    (`limit_exceeded`).
  - Read-only: a `DELETE` through `execute` and through `start`, with an account that can write, is
    rejected before being launched and no row changes.
  - Canceling: midway, the job stops running at the source; a call that starts out canceled makes no
    request at all; stopping twice does not fail; the engine's deadline cuts off on time; a damaged
    receipt is rejected without reaching the source.
  - The token: it is renewed when about to expire, the request is repeated if the source revokes it, and
    a single one serves several queries.
  - The credential: files that cannot be read repeat nothing of what was written; with no project on the
    connection the file's is used; badly written addresses come out as a failed step.
  - Secrets: neither the key's body, nor the signed request, nor the token show up in errors, logs or
    results, and a source error that repeats the token does not let it through.
- `values.test.ts` (14) and `errors.test.ts` (5): each type, nulls, nesting, parameters, and each error
  reason to its class.
- Each key test was checked by breaking the code: without the `SELECT` barrier, without the cap at the
  source or without stripping the token from the message, the corresponding test fails.

## Changes from the review (2026-11-18)

Cold review, in another session, with the level's reviewer model. Everything was run locally without the
turbo cache, and the code was broken on purpose to see which test failed. There were no serious
findings: no query runs over the cap, writing is not possible, no secret comes out through errors, logs
or results, and no internal destination is reached. The task's condition is met and its test defends it:
if `estimate` does not return the bytes, the 50 MB test fails (the source launches a job).

### The two decisions the builder asked for

- **`read_only_session` is no longer declared; the barrier stays.** The barrier is good: the source
  itself says what the statement is (its parser, not a text we read), only something that says exactly
  `SELECT` passes, and it fails closed (no type, another type, different capitalization or a
  multi-statement script are rejected without launching anything). But declaring it as this capability
  changes what the contract approved by the team promises: ADR 0022 and `manifest.ts` say "it opens each
  session in read-only mode in the source", and the plan places the read-only session in the Postgres
  reference, not the warehouse one. The suite's check (a `DELETE` with an account that writes) does not
  distinguish a source session from a connector filter, and this package is task 20's template: if a
  barrier of our own is enough to declare it, the next connector can declare it with a text filter. What
  the capability promises is for the team to decide. Meanwhile, the suite skips `read_only_session` for
  this connector (20 pass, 2 are skipped) and the barrier has its own tests.
  - **Proposal for the team** (contract, without changing it here): have the capability say "the session
    runs nothing that is not a read: the source opens it read-only, or the source classifies each
    statement and the connector rejects, without launching it, any that is not a read", or add a
    separate capability for the second case. That would let this barrier be declared.
  - What the barrier does not cover, per the source's public documentation: a federated query
    (`EXTERNAL_QUERY`) is read-only according to the source, but a remote function called inside a
    `SELECT` can have effects outside the warehouse. It is the same case as a custom function in
    Postgres (ADR 0026): the credential is the real guarantee.
- **The connector's folder stays in `platformAllowedDirs`.** It is what ADR 0022 says (each connector
  names its platform only in its folder) and it does not open the door to the outside: the rule compares
  against the folder plus `/`, and a new test with the real configuration (`check-agnostic.test.mjs`)
  checks it with a similarly named folder, the app, the engine and another connector. What it costs, for
  task 20: it frees all the platforms on the list within the whole folder, when only `manifest.ts` needs
  `googleapis`; and each new connector that names a platform has to touch this file, against the
  criterion that "adding a connector does not modify any file outside its folder". One way out: each
  folder declares the word it needs and the rule reads it from there.

### Fixes (each with a test that fails with the previous code)

- **`execute` and `start` do not launch a job the dry run says goes over the cap.** Before, only the
  engine rejected it before launching; `start` (task 11's path) launched the job and the source stopped
  it. Now the dry run already done for the barrier compares the bytes with the cap and cuts with
  `limit_exceeded`. The cap still travels to the source, in case the dry run falls short (tested with a
  table whose dry run says zero, like an external one).
- **Canceling while launching stops the job in a single region too.** If the connection does not give
  the location, the cancellation went out without it, and the cancellation documentation says it must be
  given for a job in a single region or outside `US` and `EU`. The cancellation did not reach the job
  (the simulated source answers that it does not exist, and the connector said nothing about it) and the
  job ran on until its deadline. Now the location returned by the dry run is used.
- **A cancellation the source does not accept is logged** (`warn`, with the job and the error class,
  without the message). Before, it was silently lost.
- **A receipt has to name one of the product's jobs** (prefix `mixto_`) and a well-formed location.
  Before, `check`, `collect` and `stop` accepted any name: with a crafted receipt you could read or
  cancel a job the product did not launch.
- **The shared token:** if the call that requested it is canceled, the others request it again with
  their own signal. The comment said so; the code passed them the other call's cancellation (with one
  cancellation at a time, the cancellation could fail).
- **A table or dataset called `Project`** is no longer mistaken for a nonexistent project: the start of
  the message is checked (`Not found: Project`).
- The statement type the source reports was copied as is into the source's message: now it is stripped
  of the token and cut to 64 characters.

### New tests of what already worked

- The barrier fails closed with anything the source says that is not exactly `SELECT`: `SCRIPT`, `CALL`,
  `CREATE_TABLE_AS_SELECT`, `CREATE_TABLE`, `INSERT`, `MERGE`, `UPDATE`, `EXPORT_DATA`, `select`,
  ` SELECT`, empty and no type; and a script `SELECT 1; DELETE ...` with an account that writes deletes
  nothing and launches no job.
- Through the real network door: a metadata address (IPv4 and IPv6) in `tokenUrl` or `apiUrl` fails at
  `resolve` on test and as `configuration` on open or query, with private networks open, and the reason
  is that it is a metadata address (not a name that could not be resolved: the door removes IPv6
  brackets); and a redirect from the token or the API is not followed: the other server receives nothing
  (if `redirect: "error"` is changed to follow it, the test fails).
- The simulated source gained what that needed: the single-region location (it requires the location,
  like the real one), separate dry-run bytes, what each query is said to be, and multi-statement
  scripts.

### What was left open

- **The multiline secret field is visible on screen.** Confirmed: `connection-form.tsx` (task 6, shared
  form) draws a `multiline` secret as an unmasked `<textarea>`, while a one-line one is a password
  field. While the file is pasted, the whole key is visible. It does not travel anywhere (it is not
  saved in the browser or spell-checked), but it affects every connector: it is left for the
  orchestrator, outside this task.
- **Gaps in the contract the builder noted, confirmed:** `fetch` does not separate `resolve` from
  `connect` (the probe with `endpoint` works); `estimate` cannot return the statement type, so there are
  two dry runs per query when the engine asks for it (the engine's could be reused inside the session;
  this was not done); with `identifier_names` skipped, the declared escape goes untested. Added: what
  `read_only_session` promises (above), and that registering a connector touches three app files, the
  agnosticism rule and a walkthrough, against the phase's criterion (the pattern comes from Postgres;
  for task 20).
- **To confirm with a credential**, besides the list in "What it costs": that the dry run returns
  `jobReference.location` (if not, canceling during launch again depends on the location field); and
  whether a `maximumBytesBilled` below the minimum the source charges per query rejects every query that
  reads a table (from memory, not confirmed in the documentation): if so, an installation cap under that
  minimum leaves the connection unable to read.
- `apiUrl` and `tokenUrl` accept `http`: the token and the signed request would travel unencrypted if
  the administrator writes them that way. It was left so to allow testing against a local server; a rule
  requiring `https` outside private networks is a proposal for the team.
- `write_check` asks about one table's permissions. An account that can create tables in a dataset with
  no tables stays `unknown`.

### How it was tested

- `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` and `pnpm check:agnostic` green, without the
  turbo cache; `pnpm conformance ...#bigQueryHarness`: 20 pass, 0 fail, 2 are skipped; and the
  walkthroughs with `e2e-con-turno.sh`.
- The package goes from 46 to 57 tests: seven in `bigquery.test.ts` (cap in `execute` and `start`, cap
  at the source with a short dry run, barrier that fails closed, script, capability not declared,
  cancellation in a single region, failed cancellation logged, statement type clean and short; one was
  rewritten), two in `api.test.ts` (the shared token) and two in `bigquery.http.test.ts` (metadata and
  redirects). `errors.test.ts` and the receipt test gain cases. One more in
  `scripts/check-agnostic.test.mjs`. Each fix was checked by going back to the previous code: its test
  fails.

## Change of task 26 (ADR 0066, 2026-11-20)

- **`read_only_session` is declared.** The team approved that the capability promise the effect and that
  the source decide, in one of two ways. This connector's barrier is the second: the source classifies
  each statement and the session rejects anything that is not a `SELECT`. The suite passes 24 checks and
  skips 2 (`read_options` and `identifier_names`).
- **`write_check` checks all tables.** Before, it checked the first one, and an account that could write
  in another came out `not_detected`. Now it asks about all of them, eight at a time and up to 500:
  `detected` as soon as it finds one, `not_detected` only if it checked them all, `unknown` if it
  stopped partway.
- The dialect declares `stringEscape: "backslash"` and `statementSeparator: "semicolon"`, from the
  source's lexical documentation. It does not declare `parameterTypes`: the type travels in the
  protocol.

The detail, in [ADR 0066](0066-second-round-of-the-connector-contract.md).
