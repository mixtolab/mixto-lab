# 0035. Cloud warehouse connector with cost per read

Date: 2026-11-18. Status: the builder's proposal, reviewed in another session on the same day (see
"Changes from the review", at the end). Task 15 of F1. What is marked as a proposal was not asked for.

What was asked: the reference implementation of the cloud warehouse family with cost per
read. It tests cost estimation, jobs that are collected later, a
credential that is a file and the byte cap. It is finished when it passes the conformance
suite and a query over the byte limit is rejected before running.

There is no real credential: it is tested against a simulated source that speaks the same protocol, with
made-up data. Nothing of the connector contract changed.

## Decision

**A package of its own, `@mixto/connector-bigquery`** (`packages/connector-bigquery`), the same as
the Postgres one. Everything that names the source lives there. It is added to the app's registry with
`createBigQueryConnector()` (a line in `server/connectors.ts`, its package in `package.json`
and in `next.config.ts`).

**Without the source's library.** A library brings its own network and would skip the door that
checks destinations (ADR 0025) without `check-deps` seeing it. The connector speaks REST by hand
over `context.network.fetch` and signs the access token request with `node:crypto`. It
adds no third-party dependency.

**What the manifest declares.** `sql` family, `settingsVersion` 1.

| Part         | Value                                                                                                    |
| ------------ | -------------------------------------------------------------------------------------------------------- |
| Fields       | `credentials` (secret, several lines), `projectId`, `location`, `apiUrl`, `tokenUrl`                     |
| Dialect      | Names with backticks and backslash as escape; parameters `?`; `LIMIT`                                    |
| Capabilities | `catalog`, `estimate`, `cancel`, `streaming`, `async_jobs` (without `read_only_session`, see the review) |
| Requirements | `outbound_network`                                                                                       |

**The credential is the JSON file of a service account**, pasted whole in a multi-line
secret field. With its key a request is signed (RS256) that the source exchanges for a
one-hour access token. The token lives only in the session, renews itself when less than
60 seconds are left and, if the source answers 401, another is asked for and the request is repeated once.
A file that cannot be read comes out as a `configuration` class error with a fixed message: the
JSON and key reading errors repeat what they were given, so they are discarded.

**Network destinations are readable fields, they do not go inside the file** (ADR 0024). `apiUrl` and
`tokenUrl` (advanced, empty = the service's public addresses) are asked of the network
door. The `token_uri` the file brings is ignored: that way changing a destination requires writing
the credential again and a saved key is never sent where another person chose. The token
request goes with `redirect: "error"`, like all the others.

**Each query is a job with a name we choose before launching it**
(`mixto_<uuid>`). That way it can be cut at any moment, also if the request that created it
has not come back yet. A job's receipt is `{ jobId, location }`: it works from another
session and carries nothing secret. `execute` is `start` plus waiting plus reading; `start`, `check`,
`collect` and `stop` are the four methods of `async_jobs`.

**The byte cap is enforced at four places**, from farthest to closest to the source
(the second one the review added):

1. The engine (ADR 0031, step 6) calls `estimate` and rejects what goes over the cap before
   running. `estimate` is a dry run (`dryRun`) of the source: it costs nothing and creates no job.
2. `execute` and `start` do their own dry run (that of the `SELECT` barrier) and do not launch the
   job if it says it goes over the cap, whether or not the query goes through the engine.
3. `execute` and `start` send the same cap to the source (`maximumBytesBilled`), which rejects on
   its own what would pass it if the dry run fell short.
4. The engine looks at what the source reports (`totalBytesProcessed`) after each batch.

**Canceling** sends the cut of the job with a signal of its own and a deadline of its own (5 seconds),
because the call's one is already canceled, and waits for the answer before returning the error. A
call that starts canceled does not reach the source. The engine's deadline also travels to the source
(`jobTimeoutMs`).

**Results** are asked for by pages (`getQueryResults`), with long waiting while the
job runs. Instants are asked for as whole microseconds so as not to lose the fraction.
An array or a record arrives as `json`; what has no common type (geography, intervals)
arrives as `text`. Integers, decimals and dates arrive as text from the source and are
converted with `toCommonValue`, without going through a machine number.

| Source type                                       | Common type                                   |
| ------------------------------------------------- | --------------------------------------------- |
| `INT64`                                           | `integer`                                     |
| `FLOAT64`                                         | `float` (`NaN` and infinities arrive as null) |
| `NUMERIC`, `BIGNUMERIC`                           | `decimal`                                     |
| `BOOL`                                            | `boolean`                                     |
| `DATE`, `TIME`                                    | `date`, `time`                                |
| `DATETIME`, `TIMESTAMP`                           | `datetime` (with `Z` only the instant)        |
| `JSON`, `ARRAY`, `STRUCT`                         | `json`                                        |
| `BYTES`                                           | `binary`                                      |
| the rest (`STRING`, geography, intervals, ranges) | `text`                                        |

A parameter travels with its type: `decimal` is `NUMERIC` if it fits (29 integer digits and 9 decimals) and
`BIGNUMERIC` if not; `datetime` with `Z` is `TIMESTAMP` and without it `DATETIME`.

**The catalog** comes from the source's REST catalog (without cost): datasets, their tables
and each one's record (columns, rows, comment), eight at a time. A table the
credential cannot read is not listed. A resource's path is `[conjunto, tabla]`, of the connection's
project.

**The connection test.** `resolve` (the network door checks the address of the API and that of
the token), `connect` (asking for the token: if there is no answer, it fails here), `authenticate` (the source
answered and rejected the credential), `read` (listing data and dry running `SELECT 1`, which is being able to
launch queries) and `write_check`. A credential file that cannot be read fails at
`authenticate`; a badly written address, at `resolve`. Opening the session also asks for the token:
a bad credential or a server with nobody there fail on opening, not on the first query.

**The suite.** `testing/harness.ts` (`bigQueryHarness`) runs it against the simulated source.
20 of 22 pass; `identifier_names` is skipped, with its reason in view (see "What it costs"), and
`read_only_session`, which the connector does not declare since the review.
It also runs through the real network door, with sockets (`bigquery.http.test.ts`).

### The simulated source

`testing/simulated-source.ts` is a `(Request) => Response` function: access token with
signature, dry run, jobs with a chosen name, long waits, cuts, pages, catalog and permissions
per table. It rejects what the real source rejects (a signature that is not the account's, a
recipient that does not match, an expired token, an account without permission, a project that does not exist,
a byte cap that is passed, table names with quotes) and counts what happens (`stats`) to
assert, for example, that a query rejected for its cost never launched a job. It understands
the little SQL the suite builds (`SELECT ... FROM ... WHERE col = ? LIMIT n` and `DELETE`).

It is a function and not a server because the test helper files (`testing/`) cannot
import `node:http` (rule 5 of `check-deps`, which ADR 0026 kept for them). The harness
connects it to a network of the process; a test (`*.test.ts`, which can) puts it behind a
local server and reaches it through `createGuardedNetwork`. The keys are generated on each run:
none is saved in the repository.

## Proposals (they were not asked for)

- **`read_only_session` without a read-only session in the source** (the review did not accept it:
  the barrier stays and the capability is not declared; see "Changes from the review"). ADR 0022 defines the
  capability as "opens the session read-only", and this source has no such thing: the barrier
  is in the connector, not in the source. It is a broader reading of the contract, and the
  review decides it. The source does not have it. Before
  running or launching, a dry run says what type of statement it is, and only `SELECT` passes: a
  `DELETE`, a `CALL`, a script or a response without type are rejected as `permission`, also
  with an account that can write. It costs one more dry run per query (without cost in bytes, with
  its latency). If the review prefers not to declare it, it is removed from the capabilities and the
  check is skipped; the credential is still the real guarantee and the connection test
  still warns if it can write.
- **A simulated source of our own, instead of an emulator with a fixed image.** No third-party
  emulator was tried. The task's condition asks to assert that no job was launched, and
  that requires counting what reaches the source, besides signatures per account, permissions per account,
  a job that keeps running and the bytes of a dry run: things that are written and seen better
  in a source of our own of 700 lines than in an image whose detail is not known.
  If the review knows a reliable emulator that covers it, it is added as a second run.
- **Package `connector-bigquery` and its allowed folder in `agnostic.config.json`.** The
  source's public addresses (`bigquery.googleapis.com`, `oauth2.googleapis.com`) carry
  a word of the list of platforms. ADR 0022 says that each connector names its
  platform only inside its folder, but the rule only allowed `deploy/examples` and `docs`.
  `packages/connector-bigquery` is added to `platformAllowedDirs`: it is the only change outside
  the connector's folder, besides registering it and the adjustment of the connections walk
  (below). Nothing of the app, the engine or the interface names the platform.
- **An adjusted end-to-end walk** (`e2e/conexiones.spec.ts`). With two connectors
  installed, "New connection" first shows the list to choose from, and the walk assumed a
  single connector. Now it chooses the Postgres card (and checks the warehouse one is there) and
  the others go straight with `?connector=postgres`. The same will happen to the walks of
  tasks 17 and 18 on registering.
- **Destinations as readable fields and the file's `token_uri` ignored** (above).
- **A location field and a project one.** If the project is left empty the file's is used.
- **`write_check` with a table's permissions.** The source is asked what permissions
  the account has on the first table there is (`updateData`, `delete`). Without tables, it stays
  `unknown`. The suite sees `detected` with an account that writes and `not_detected` with one that
  only reads.
- **The source's message is cleaned of the token, of the signed request and of the key** before
  saving it in the error (`createScrubber`), besides what the wrapper of ADR 0024 already does:
  the wrapper does not know the token, which the connector itself obtains.
- **A secrets test of its own** (`bigquery.test.ts`): it looks for the key's body, the signed
  request and the token, in errors, logs and receipts, besides what the suite already looks for
  (the whole file). A secret of the suite is looked for only whole; these, by pieces.

## What it costs

- **None of this was tested against the real source.** There is no credential. The shape of the
  requests and responses comes from the source's documentation. What whoever has a
  credential must confirm, running the suite by hand (it remains pending: a harness against
  the real source is missing, one that creates and deletes a test dataset):
  - **the first thing to try with a credential**: that the dry run of a `SELECT` returns
    `statistics.query.statementType` (the documentation says statistics are filled in a
    dry run). The barrier fails closed: if the source does not bring it, every query is rejected as
    `permission`. The same for a `DELETE` or a script, which must bring their type;
  - that a null parameter is accepted as `{ value: null }`;
  - that `maximumBytesBilled` below the minimum the source charges per query does not
    reject small queries;
  - that the reason of a job that went over its time is recognized (today, any reason that
    contains `timeout`);
  - that the `bigquery` permission (the one `jobs.insert` and its cut ask for) is the minimum, and that
    `testIamPermissions` on a table brings the permissions asked of it;
  - that `identifierEscape: "backslash"`, declared from the source's lexical documentation,
    is what the source applies. **The suite does not test it**: according to the source's documentation, a
    table name admits only letters, marks, numbers, connectors, hyphens and spaces, and a
    column one does not admit double quotes, backticks, brackets or backslashes, so
    `identifier_names` is skipped with its reason written. The only thing that supports the escape is `quoteIdentifier`, which with
    `"backslash"` leaves any name enclosed.
- One more dry run per query (the read-only barrier), besides the one the engine does on
  estimating. If later the contract lets `estimate` also return the statement
  type, the engine and the connector can share it.
- **Gaps of the contract** this task found, without changing it (the team decides them):
  - an HTTP connector cannot separate `resolve` from `connect`: `fetch` does both things together.
    It was solved by asking for `network.endpoint` first, as a probe of the `resolve` step, with one
    more resolution per test;
  - `estimate` cannot return the statement type, so there are two dry runs per query;
  - if a source does not admit odd names, `identifier_names` is skipped and the declared escape
    remains untested (already noted in ADR 0023).
- The catalog asks for one record per table (eight at a time): for a source with a thousand tables it is
  a thousand requests. Task 7 can ask for less if the contract allows asking for a part.
- A table of another project is reached by writing the full name in the query, but the
  catalog only lists the connection's project.
- There is no schema of a previous `settingsVersion` to convert: it is version 1.

## For the tasks that follow

- **Task 6 (form).** `credentials` is a multi-line secret: the field accepts pasting
  the file (the form draws it as a text box, `connection-form.tsx`). A
  multi-line box does not mask what is written, unlike the one-line secret: while it is
  pasted, the key is seen on screen. It was not changed here. `location`, `apiUrl` and `tokenUrl` are advanced and stay folded. Changing
  `apiUrl` or `tokenUrl` requires writing the credential again (ADR 0024).
- **Task 9 (engine), already in main.** With `estimate` declared, a byte cap rejects without
  running (walk in `bigquery.test.ts`). With `async_jobs`, task 11 can keep a
  query of several minutes outside the request.
- **Task 11 (queue and cancellation).** `start` returns the receipt `{ jobId, location }`;
  `stop` is idempotent. A job that keeps running in the source when the wait is cut is
  stopped with `stop`, not by closing the session.
- **Task 16, 17 and 18.** A harness that needs a simulated server and cannot import
  `node:http` does the same: a `(Request) => Response` function behind a network of the process
  for the harness, and a `*.test.ts` test that puts it on a local server (`bigquery.http.test.ts`).
- **Task 20 (guide).** This package is the example of an HTTP connector with a file credential:
  `api.ts` (requests and token), `errors.ts` (translation to the seven classes), `values.ts` (types).

## How it is tested

- `conformance.test.ts` and `pnpm conformance packages/connector-bigquery/src/testing/harness.ts#bigQueryHarness`:
  21 checks pass and `identifier_names` is skipped, with the reason in the report (20 and two
  skipped since the review).
- `bigquery.http.test.ts` (2): the same suite through `createGuardedNetwork` and sockets; a destination
  the installation does not allow fails at `resolve` as `configuration`.
- `bigquery.test.ts` (24):
  - **The task's condition**: with the engine's `executeQuery` and a real session against the
    simulated source, a query that would read 50 MB with a 1 MB cap is rejected with
    `limit_exceeded` and `limit: "bytes_read"`, the source's counter shows one or more
    dry runs and **zero jobs launched**; with the cap above it runs and launches one.
  - The cap travels to the source: `execute` and `start` without going through the engine are rejected
    (`limit_exceeded`).
  - Read-only: a `DELETE` through `execute` and through `start`, with an account that can write,
    is rejected before being launched and no row changes.
  - Cutting: halfway the job stops running in the source; a call that starts
    canceled does not make a single request; stopping twice does not fail; the engine's deadline cuts by
    time; a damaged receipt is rejected without reaching the source.
  - The token: it is renewed when about to expire, the request is repeated if the source revokes it and
    a single one serves several queries.
  - The credential: files that cannot be read repeat nothing of what is written; without a project in the
    connection the file's is used; badly written addresses come out as a failed step.
  - Secrets: neither the key's body, nor the signed request, nor the token appear in errors,
    logs or results, and a source error that repeats the token does not let it through.
- `values.test.ts` (14) and `errors.test.ts` (5): each type, nulls, nesting,
  parameters, and each error reason to its class.
- Each key test was checked by breaking the code: without the `SELECT` barrier, without the cap in
  the source or without cleaning the token from the message, the corresponding test fails.

## Changes from the review (2026-11-18)

Cold review, in another session, with the level's reviewer model. Everything was run locally without
the turbo cache and the code was broken on purpose to see which test failed. There were no
serious findings: no query runs over the cap, it is not possible to write, no secret
comes out through errors, logs or results, and no internal destination is reached. The task's
condition is met and its test defends it: if `estimate` does not return the bytes, the 50 MB
test fails (the source launches a job).

### The two decisions the builder asked for

- **`read_only_session` is no longer declared; the barrier stays.** The barrier is good: the
  source itself says what the statement is (its analyzer, not a text we read), only
  what says exactly `SELECT` passes and it fails closed (without type, another type, other capitals
  or a script of several statements are rejected without launching anything). But declaring it as this
  capability changes what the contract approved by the team promises: ADR 0022 and `manifest.ts`
  say "it opens each session in read-only mode in the source", and the plan puts the read-only
  session in the Postgres reference, not in the warehouse one. The suite's check
  (a `DELETE` with an account that writes) does not distinguish a session of the source from a filter
  of the connector, and this package is task 20's mold: if a barrier of our own is enough to
  declare it, the next connector can declare it with a text filter. What the capability
  promises is for the team to decide. Meanwhile, the suite skips `read_only_session` for this
  connector (20 pass, 2 are skipped) and the barrier has its own tests.
  - **Proposal for the team** (contract, without changing it here): that the capability say "the session does not
    run anything that is not a read: the source opens it read-only, or the source classifies
    each statement and the connector rejects, without launching it, the one that is not a read", or a separate
    capability for the second. With that this barrier can be declared.
  - What the barrier does not cover, from the source's public documentation: a federated query
    (`EXTERNAL_QUERY`) is read-only according to the source, but a remote function called
    inside a `SELECT` can have effects outside the warehouse. It is the same case as a
    custom function in Postgres (ADR 0026): the credential is the real guarantee.
- **The connector's folder in `platformAllowedDirs` stays.** It is what ADR 0022 says
  (each connector names its platform only in its folder) and it does not open the door outside: the rule
  compares with the folder plus `/`, and a new test with the real configuration
  (`check-agnostic.test.mjs`) checks it with a similarly named folder, the app, the engine
  and another connector. What it costs, for task 20: it frees all the platforms of the list
  inside the whole folder, when only `manifest.ts` needs `googleapis`; and each new
  connector that names a platform has to touch this file, against the criterion of "adding
  a connector does not modify any file outside its folder". A way out: that each folder
  declare the word it needs and the rule read it from there.

### Fixes (each with a test that fails with the previous code)

- **`execute` and `start` do not launch a job the dry run says goes over the cap.** Before
  only the engine rejected it before launching; `start` (the path of task 11) launched the
  job and the source stopped it. Now the dry run already done for the barrier compares the
  bytes with the cap and cuts with `limit_exceeded`. The cap still travels to the source, in case the
  dry run falls short (test with a table whose dry run says zero, like an external one).
- **Canceling while launching cuts the job also in a single region.** If the connection does not
  say the location, the cut went out without it, and the cut's documentation says it has to
  be given for a job in a single region or outside `US` and `EU`. The cut did not reach the
  job (the simulated source answers that it does not exist, and the connector kept quiet about it) and the job
  went on until its deadline. Now the location the dry run brings is used.
- **A cut the source does not accept remains in the log** (`warn`, with the job and the class
  of the error, without the message). Before it was lost silently.
- **A receipt has to name a job of the product** (prefix `mixto_`) and a
  well-formed location. Before `check`, `collect` and `stop` accepted any name: with a
  built receipt one could read or cut a job the product did not launch.
- **The shared token:** if the call that asked for it is canceled, the others ask for it again
  with their signal. The comment said so; the code passed them the other's cancellation (with one
  cut at a time, the cut could fail).
- **A table or a dataset called `Project`** is no longer taken for a project that
  does not exist: the start of the message is looked at (`Not found: Project`).
- The statement type the source says was copied as is to the source's message: now it is
  cleaned of the token and cut to 64 characters.

### New tests of what already worked

- The barrier fails closed with whatever the source says that is not exactly `SELECT`: `SCRIPT`,
  `CALL`, `CREATE_TABLE_AS_SELECT`, `CREATE_TABLE`, `INSERT`, `MERGE`, `UPDATE`,
  `EXPORT_DATA`, `select`, ` SELECT`, empty and without type; and a script `SELECT 1; DELETE ...` with
  an account that writes deletes nothing and launches no job.
- Through the real network door: a metadata address (IPv4 and IPv6) in `tokenUrl` or in
  `apiUrl` fails at `resolve` on testing and as `configuration` on opening or querying, with the
  private networks open, and the reason is that it is a metadata one (not a name that could not be
  resolved: the door removes the IPv6's brackets); and a redirect of the token or the API is not followed: the other
  server receives nothing (if `redirect: "error"` is changed to follow it, the test fails).
- The simulated source adds what was needed for that: the single-region location (it asks for the
  location like the real one), the dry run's bytes apart, what each query is said to be and
  multi-statement scripts.

### What was left open

- **The multi-line secret field is seen on screen.** Confirmed: `connection-form.tsx`
  (task 6, common form) draws a `multiline` secret as a `<textarea>` without masking,
  while the one-line one goes as a password. While the file is pasted, the key is seen
  whole. It does not travel anywhere (it is not saved in the browser or spell checked),
  but it belongs to all connectors: it remains for the orchestrator, outside this task.
- **Gaps of the contract the builder noted, confirmed:** `fetch` does not separate `resolve` from
  `connect` (the probe with `endpoint` works); `estimate` cannot return the statement
  type, so there are two dry runs per query when the engine asks for it (the engine's could be
  reused inside the session; it was not done); with `identifier_names` skipped, the declared
  escape remains untested. Added: what `read_only_session` promises (above), and that
  registering a connector touches three app files, the agnosticism rule and a walk,
  against the phase's criterion (the pattern comes from Postgres; for task 20).
- **To confirm with a credential**, besides the list in "What it costs": that the dry run
  brings `jobReference.location` (if not, the cut during launching depends again on the
  location field); and whether a `maximumBytesBilled` below the minimum the source charges
  per query rejects every query that reads a table (from memory, not confirmed in the
  documentation): if so, an installation cap under that minimum leaves the connection unable to
  read.
- `apiUrl` and `tokenUrl` accept `http`: the token and the signed request would travel unencrypted if
  the administrator writes it so. It was left to be able to test against a local server; a
  rule that requires `https` outside private networks is a proposal for the team.
- `write_check` asks for a table's permissions. An account that can create tables in a
  dataset without tables remains as `unknown`.

### How it was tested

- `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` and `pnpm check:agnostic` green, without
  the turbo cache; `pnpm conformance ...#bigQueryHarness`: 20 pass, 0 fail, 2 are skipped; and
  the walks with `e2e-con-turno.sh`.
- The package goes from 46 to 57 tests: seven in `bigquery.test.ts` (cap in `execute` and `start`,
  cap in the source with a short dry run, barrier that fails closed, script, capability not
  declared, cut in a single region, failed cut noted, statement type clean and
  short; one was rewritten), two in
  `api.test.ts` (the shared token) and two in `bigquery.http.test.ts` (metadata and
  redirects). `errors.test.ts` and the receipts test add cases. One more in
  `scripts/check-agnostic.test.mjs`. Each fix was checked by going back to the previous code:
  its test fails.

## Change of task 26 (ADR 0066, 2026-11-20)

- **`read_only_session` is declared.** The team approved that the capability promise the effect and that the
  source decide, in one of two ways. This connector's barrier is the second: the source
  classifies each statement and the session rejects what is not a `SELECT`. The suite passes 24
  checks and skips 2 (`read_options` and `identifier_names`).
- **`write_check` looks at all tables.** Before it looked at the first, and an account that wrote in
  another came out `not_detected`. Now it asks about all, eight at a time and up to 500: `detected` as soon as
  it finds one, `not_detected` only if it looked at all, `unknown` if it was left halfway.
- The dialect declares `stringEscape: "backslash"` and `statementSeparator: "semicolon"`, from the
  source's lexical documentation. It does not declare `parameterTypes`: the type travels through the protocol.

The detail, in [ADR 0066](0066-second-round-of-the-connector-contract.md).
