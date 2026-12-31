# 0036. API connector

Phase and task: F1 · 18

Date: 2026-11-18. Status: the builder's proposal, reviewed in another session on the same day (see
"Changes from the review", at the end). Task 18 of F1. Anything marked as a proposal was not requested.

The request: the reference implementation of the API family, a generic HTTP service that answers JSON.
It tests header authentication, pagination and response flattening. It is done when it passes the
conformance suite against a simulated server, with pagination and a request limit, and when no internal
or metadata destination is reached (with task 4's validation).

## Decision

**A package of its own, `@mixto/connector-api`** (`packages/connector-api`, id `http-json`). It is added
to the registry with `createApiConnector()`, in a single place in the app (`server/connectors.ts`). It
brings no third-party dependencies: it talks to the service only through `context.network.fetch`.

**What the manifest declares.** `api` family, `settingsVersion` 1.

| Part             | Value                                                                                       |
| ---------------- | ------------------------------------------------------------------------------------------- |
| Connection       | `baseUrl`, `authType`, `headerName`, `token` (secret), `testPath`, `allowPlainHttp`         |
| Resource         | `path`, `query`, `recordsPath`, `pagination` and its parameters, `maxPages`, `flattenDepth` |
| Capabilities     | `cancel`, `streaming`                                                                       |
| Requirements     | `outbound_network`                                                                          |
| Does not declare | `catalog`: a generic HTTP service does not say which paths it has                           |

The connection is the service (its address and its credential). What is read is set by each resource's
options, which the manifest declares as fields: the form is built from them.

**The credential goes in a header, never in the address.** Three modes: `Authorization: Bearer`, a
header whose name the person chooses, or none. A custom header cannot be one of those the connection
manages (`Host`, `Content-Length`, `Cookie`...). The service address cannot include a user, parameters
or a fragment, and `http` is only accepted with `allowPlainHttp` turned on (like `sslMode` in Postgres:
the safe option is the default).

**A path always hangs from the service.** `path` starts with a slash, has no parameters (they go in
`query`) and does not go up a folder. A path that changes server (`//otro`, a full address, `/../`) is
rejected before anything is requested.

> **Note (2026-11-25, [ADR 0156](0156-encoded-paths-in-the-api-connector.md)).** "Does not go up a
> folder" is judged on the path decoded and fully without blanks, split by `/` and `\`:
> `/..%2Fadmin`, `/%5C..%5Cadmin`, `/%252E%252E%252F` or `/%2%20e%2%20e/` are rejected. An encoded
> slash that leaves no segment of dots (`/archivos/a%2Fb`) is requested as written.

**Pagination, four styles and one without paginating.**

| Style      | How it asks for the next page                                                     |
| ---------- | --------------------------------------------------------------------------------- |
| `none`     | A single request.                                                                 |
| `page`     | Page number, starting from `firstPage`. Ends on an empty page.                    |
| `offset`   | Offset, adding what arrived (not what was asked for). Ends on an empty one.       |
| `cursor`   | The cursor the previous page gave (`nextPath`). Ends when it is missing or empty. |
| `next_url` | The link the previous page gave, only if it has the same origin as the service.   |

The first page is requested when the read is opened, because the columns come from it. The rest are
requested as the reader asks for batches: no more than one page is held at a time, and once the row cap
is reached (or the result is closed) no more are requested.

**Request limit, in two parts.**

- _Per read_ (`maxPages`, 100 by default): a read that needs more requests stops with a `limit_exceeded`
  error instead of requesting endlessly. If the service repeats the previous page, or gives a cursor or
  link already requested (a service that ignores pagination or goes in circles), the read stops earlier,
  with a `configuration` error.
- _The service's_: on a 429, or a 503 with `Retry-After`, it waits as long as it says (up to 10 seconds,
  up to 3 retries, stopping if canceled). If the service keeps asking to wait, or asks for more than 10
  seconds, the read stops with `limit_exceeded`.

**Flattening and types.** Each record has to be an object. Nested objects are flattened up to
`flattenDepth` levels (3 by default) with the names joined by dots (`cliente.dir.ciudad`); lists and
anything deeper remain as a JSON column. Columns and their types come from the first page's records:
integer, float, boolean, date and date-time (if all values are in ISO form; a date that does not exist,
such as `0000-00-00`, arrives as null in a date column and turns any other into text), text and JSON; if
values are mixed, text (or JSON, if there are objects or lists). An object that is null or empty in some
record does not add a column of its own. A field that changes shape on a later page (an object that
becomes a plain value) is an error that names the field; a plain value that becomes an object is read
with its column's type. What JSON does not distinguish (decimals, times, binaries, an integer stored as
text, a document that must not be flattened) is fixed by the person with the read's type corrections
(`typeOverrides`); a corrected column is read whole. An integer that does not fit exactly in a number
(such as a 19-digit identifier) arrives with all its digits.

**Errors fall into the seven classes** by response status: 401 `authentication`, 403 `permission`, 404
and the other 4xx `configuration`, 408 and 504 `timeout`, 429 `limit_exceeded`, 5xx `unavailable`. The
fixed message contains neither the path nor anything the service answered; the source's one contains the
status and the path the person wrote (with the page number, if it is not the first), never an address
the service gave. A response body is never copied.

**Network destinations.** Every request goes out through `context.network.fetch`, which checks the
destination of each hop. In addition, the connector does not let the service choose another server: it
follows a redirect only if it has the same origin as the service address (one at a time, up to 5, each
hop through the door again), and rejects without requesting it a next-page link that points to another
origin. That way a request never reaches an internal server that the installation allows but nobody
wrote down, or drops to `http` when the connection requires encryption, and the credential, whatever
header it is in, never leaves the service's origin.

**Opening a session requests the test path once**, like the connection test. That way a bad credential,
a missing permission or a service that is down show up on open, which is what the suite requires, and
not on the first read.

## Proposals (not requested)

- **The package name, the id `http-json` and the three credential modes.** The plan only said "header
  authentication".
- **`allowPlainHttp`**, off by default: over `http` the credential travels unencrypted.
- **Four pagination styles and the fields each asks for.** The plan said "pagination".
- **Stopping on an empty page** (`page`, `offset`) rather than on one shorter than requested: a service
  that caps page size returns less than asked and still has more. It costs one extra request.
- **The per-read request limit and the wait on 429 / `Retry-After`**, with caps of 3 retries and 10
  seconds.
- **Cutting off on a repeated page, cursor or link.**
- **`write_check` with `OPTIONS` and `Allow`.** A request that writes is never sent. If the test path
  announces write methods, the diagnosis says `detected`. That it does not announce them proves nothing,
  so it never says `not_detected`: it stays `unknown`. It is a weak signal and the screen must not
  present it as a guarantee.
- **Types are inferred from the first page**, recognizing ISO dates; a column that appears on a later
  page is not included (unless the person corrects it to a type), and a later value that does not fit
  its column's type is a `configuration` error that names the column, not the value, instead of a null.
- **Large integers without losing digits** when reading the response (`JSON.parse` with the number's
  original text).
- **A cap of 16 MiB per response and of 500 columns.** A larger response is not cut halfway: it is a
  limit error, because truncated JSON cannot be read. The review added a cap of one million values per
  response (see "Changes from the review").
- **No catalog.** A read with `resource` or `upload` is rejected with a configuration error; the
  resource is defined by the options.
- **The simulated service** lived in a file with `.test.` in its name, to get past rule 5 of
  `scripts/check-deps.mjs`. The review changed this: it is now `src/testing/simulated-service.ts` and
  the rule exempts the connectors' test helpers (see "Changes from the review").

## What it costs

- **Without a catalog there is no explorer.** The person writes the path. Discovering paths (from an
  OpenAPI file, for example) would be another capability or a new family.
- **The columns are those of the first page.** A column that only some page includes is silently lost
  unless corrected. A service with very uneven records needs that correction.
- **An integer on the first page and a decimal on the third** is an error: JSON does not distinguish
  `10` from `10.0`. The person corrects the column to float.
- **Dates as numbers** (seconds since 1970) are not read: they are not among the forms `toCommonValue`
  accepts for `datetime`. They are read as integers and converted in the query.
- **`page` and `offset` make one request too many** (the empty page that confirms the end), and it
  counts toward `maxPages`.
- **GET only.** A service queried with `POST` (GraphQL, for example) does not fit yet.
- **The default test path is `/`.** Many services do not answer there. Since opening a session requests
  it, a test path that returns 404 prevents reading: that is why the field is visible rather than
  folded, and the person changes it to a path that does answer and provides the credential.
- **It does not space out requests on its own.** It only reacts to a 429: a service's per-second limit
  is discovered by hitting it.
- **Responses are not decompressed** (the network door does not) and `gzip` is not requested.
- `cancel` here means cutting the request in flight and requesting no more: what the service had already
  started doing for that request is up to the service.
- **A service that delivers from another server cannot be read.** A redirect to another origin (another
  domain, another port, or `http` instead of `https`) is an error. The person writes into the connection
  the address the service redirects to.
- **A response with more than one million values is not read**, even if it weighs less than 16 MiB. This
  happens with a service that delivers everything on a single page; with pagination it is not reached.

## For the tasks that follow

- **Tasks 16 and 17 (materialization).** Whoever reads this connector passes `options` and, almost
  always, `typeOverrides`. A connector without a catalog cannot be explored: the dataset form must ask
  for the path and show the columns that come out of a short read (with a low `maxRows`).
- **Task 20 (guide).** Two gaps in the contract this connector found (they are not changed here;
  contract changes belong to the team):
  - The suite skips `error_classes` and `error_messages` for a connector that defines its resource by
    options: it only provokes "a nonexistent resource" if the read includes `resource`. The harness has
    no way to give a failing read. It is covered by the package's own tests (`connector.test.ts`, "cada
    estado cae en su clase").
  - `checkConnector`'s wrapper validates the connection data but not the resource options, and
    `ResourceOptionsOf` types them with their defaults already filled in. Whoever calls `read` has to
    write everything, and the connector checks again with `parseFieldValues`. The natural thing would be
    for the wrapper to validate and complete them, as it does for the connection.
- **Task 19 (retention, audit).** The source's message contains the status and the path the person
  wrote, without parameters.
- **Tasks 22 and 23.** They share with this connector the rule that the service does not choose another
  server: a redirect or link is followed only within the origin the person wrote. Under the
  installation's default rule, the network door allows this machine and the private network, so
  following a redirect to another origin leads where nobody chose.

## How it is tested

- **The task's condition**, in `conformance.test.ts`: the suite passes 13 of 22 against the simulated
  service, and 9 are skipped with their reason shown: `catalog`, `estimate`, `async_jobs` and
  `read_only_session` (not declared); `parameters`, `malicious_values` and `identifier_names` (only the
  `sql` family runs queries); and `error_classes` and `error_messages` (see above). The test checks that
  the suite went through several pages with the cursor the service gave, that the service rate-limited
  (429) and the connector waited, that there was no write request and that nothing was left in flight at
  the service.
- **The simulated service** (`testing/simulated-service.ts`) listens on a port assigned by the system,
  with made-up data: a credential in a header with three accounts, a table for each pagination style, a
  request limit and a slow path.
- **The connector's own tests** (`connector.test.ts`, 44): each step of the connection test, each
  pagination style (what it asked for, in what order), the row and byte caps, the request limit and the
  429, cancellation midway, during a wait and while the server's name is being looked up, closing a
  result or the session with a page in flight (it cuts off at once and leaves the service with no work),
  each status to its class and that the message does not repeat the path or the body, that the
  credential does not come out in any error, report or log even if the service repeats it, and the
  destinations: metadata (as an address, via a name, after a redirect and as the next page's link),
  closed private networks, a path or link that changes server, and a redirect to another server. Each of
  these tests fails if the rule it guards is removed (this was checked by removing it).
- `records.test.ts` (17): flattening, types, values and large integers.
- After the review: 77 tests in the package (before 62): 54 in `connector.test.ts`, 22 in
  `records.test.ts` and that of the suite. Detail below.

## Changes from the review

Cold review of 2026-11-18, in another session, with the plan's reviewer model. The task's condition was
met: the suite passes 13 of 22 against the simulated service (by command and in `conformance.test.ts`),
with pagination and a real request limit. The review looked for places where a request could go
elsewhere, limits that did not bound what they claimed and data lost silently. Each fix has its test,
and each new test fails with the previous code.

**Serious, closed**

- **The service chose which server the request went to.** With a `bearer` credential or none, a redirect
  was followed to any origin the installation's rule allowed. Under the default rule that includes this
  machine and the private network: an outside service redirecting to `http://10.0.0.5/...` made the app
  request from there and return those rows. An editor could also achieve this, without being able to
  create connections, if the service had a path that redirects wherever asked (`path` and `query` are
  written by whoever builds the dataset). By the same route, a redirect to `http` was followed even if
  the connection did not allow `http`. Now the connector requests with `redirect: "manual"` and follows
  a redirect only if it has the same origin as the service address, one at a time and up to 5, each hop
  through the network door again. One to another origin is a `configuration` error that does not name
  the address. Since the credential no longer leaves the origin, a custom header no longer needs to
  block every redirect: a redirect within the service now works with any credential.
- **The 16 MiB cap did not bound memory.** A 15 MB response made of empty objects took over 1.2 GB while
  being read and blocked the process for 2.6 seconds (measured). Memory depends on how many values the
  response contains, not on its bytes, and the `reviver` that keeps large integers tripled it. Now the
  values are counted before reading (one pass over the text, not counting what is inside a string):
  above one million, the read stops with `limit_exceeded`. And the `reviver` only runs if the response
  contains a run of 16 digits, the minimum for an integer that does not fit exactly in a number.

**Minor, closed**

- **A cursor going in circles delivered repeated rows.** It was only cut off if the same cursor came
  twice in a row: with A, B, A, B... the read delivered the same rows up to the row or request cap. Now
  every requested cursor and link is remembered (their fingerprint, not the text) and a repeat cuts off
  with `configuration`. The previous page is also compared by its fingerprint, without keeping its text.
- **A field that changed shape after the first page was silently left null**, against what this ADR
  promised. A number that became an object, or an object flattened into columns that became a number,
  produced null columns. Now an object that stops being one is an error that names the field; a plain
  value that becomes an object is read with its column's type (text or JSON accept it, a number does not
  and it is an error); and null, `{}` or `[]` are still null.
- **A 19-digit numeric cursor** arrived as a large integer and was rejected ("is neither text nor
  number"). Now it travels with all its digits.
- **A nonexistent date turned a column into an all-null date column.** `0000-00-00` or `2031-02-30` on
  the first page produced a `date` column whose values arrived null. Now a nonexistent date only arrives
  as null in a column that has other dates of the same shape (like anything the type cannot represent);
  in any other column, it turns it into text and keeps its value. A first fix in the review simply
  discarded it, and a column with `5` and `0000-00-00` became integer and failed: this was caught before
  merging and has its test.
- **An object that is sometimes null added an empty column.** With `{ "a": { "b": 1 } }` and
  `{ "a": null }`, out came `a.b` and a text column `a`, always null; and since `a` was a column, an `a`
  that later arrived as a number went unnoticed. Now an object that is sometimes null, `{}` or `[]` on
  the first page adds no column, and still counts as an object.
- **The source's message included the address's whole path**, even that of a link given by the service,
  which may carry a signature or key in the path (ADR 0025 writes no paths in any error). Now it
  contains the path the person wrote and, if it is not the first, the page number:
  `HTTP 500 on GET /pedidos (page 3)`.
- **Closing the session did not stop a read waiting for its first page**: it went on until the service
  answered and then delivered a result for a closed session. Now it stops at once.
- **The caps of 16 MiB per response and of 500 columns had no test.** Now they do (with and without a
  declared size), and the tests fail if the cap is removed.

**Rule 5 of `check-deps` and the simulated service.** The builder left the simulated service in a file
with `.test.` in its name, excluded from vitest, so that it could open a server. The review changed
this: the service is not a test but a helper used by the suite command and the walkthroughs, and the
name opened a gap in the rule (any file with such a name skips it, and the package exports this one).
Now the `src/testing/` folder of a `@mixto/connector-*` package is outside rule 5, because its helpers
start fake servers on the machine itself, and a new rule prevents the rest of the connector from
importing those helpers (by relative path or via `<paquete>/testing`). This changes what task 5's review
decided (ADR 0026: "test helpers remain under the rule") only for connector packages; those of
`@mixto/connectors` remain under it. It also serves tasks 17, 22 and 23, which will need a fake server.
The service ended up in `src/testing/simulated-service.ts`.

**The review's proposals** (not requested, in effect by default): following redirects only within the
service's origin; the cap of one million values per response; a nonexistent date arriving as null among
dates and turning any other column into text; a sometimes-null object adding no column; the page number
in the source's message; and the `src/testing/` exception in rule 5 with its rule against importing the
helpers.

**Reviewed with no changes**: every request goes out through `context.network.fetch` and there is no
other way to the network; a path, the test path and the service address do not escape the service (dots,
`//`, backslashes, spaces, `%2e`); the next-page link is only valid within the same origin; the
credential only goes in a header, cannot go in one the connection manages, and a value with line breaks
is rejected without repeating it; the credential does not appear in errors, reports or logs even if the
service repeats it; the wait on 429 is capped at 3 retries and 10 seconds and stops on cancel; only
`GET` and `OPTIONS` are requested, and `write_check` never says `not_detected`; the connector contract
(ADR 0022) was not touched.

**The two gaps of the contract, confirmed** (they were not changed, they are the team's):

- The suite cannot provoke "a nonexistent resource" in a connector whose resource is defined by options:
  `provokeErrors` (`conformance/checks.ts`) only tries it if the harness's read includes `resource`.
  That is why `error_classes` and `error_messages` are skipped here. The package's own tests cover them.
  To close this, the harness could supply a read that must fail.
- `checkConnector` wraps `test` and `open` with `assertFieldValues`, but returns the session as is:
  `read` receives `options` unvalidated, although `ReadRequest.options` says "already validated" and
  `ResourceOptionsOf` types them with the defaults filled in. The connector checks them again with
  `parseFieldValues`.

**Left open**

- Adding this connector touched three app files (`server/connectors.ts`, `package.json`,
  `next.config.ts`), the lockfile, CI and the walkthroughs (`conexiones.spec.ts` changed because with
  two connectors the gallery appears). It is the minimum given how the app registers connectors today
  (ADR 0027), but F1's criterion "adding a connector does not modify any file outside its folder" is not
  met to the letter. It is left for task 20 or 21.
- The new rule prevents the connector's code from importing its test helpers, but not the app's non-test
  code from doing so.
- An empty key in a record (`""`) comes out as a column without a name: the materialization store (tasks
  16 and 17) will have to give it one.
- A large integer inside a JSON column loses digits: the JSON type carries numbers.
- An integer on the first page and a decimal on another is still an error (see "What it costs").
- The waits on 429 can add up to 30 seconds per page. What bounds the whole read is the deadline the
  engine sets.

## Change of task 26 (ADR 0066, 2026-11-20)

The two gaps in the contract this connector found were closed in [ADR
0066](0066-second-round-of-the-connector-contract.md): the harness supplies a read that has to fail
(`missingRead`: a path the service does not have), so `error_classes` and `error_messages` are no longer
skipped; and `read`'s options are validated and completed by the contract before calling the connector.
The suite passes 16 checks and skips 10.

## Change of the fix (ADR 0072, 2026-11-20)

Two things of this ADR were better said in
[ADR 0072](0072-body-budget-and-503-in-the-api-connector.md). A read's byte cap is
enforced as each body is read, with the lower of the per-response cap and what is left of the budget,
not afterwards. And a 503 with `Retry-After`, like a 429, is `limit_exceeded` once retries are
exhausted: the list of classes above ("5xx `unavailable`") applies to a 5xx without `Retry-After`.

## Note of 2026-11-25

How the service address is joined with a path, and what happens with a `//` in the address, is covered
by [ADR 0155](0155-a-single-slash-between-service-address-and-path.md): an address without a path built
`//ruta`.

## Note of 2026-12-31

A `Retry-After` counts only if it is whole seconds or an HTTP date (RFC 9110). Any other value is as
if there were none: a 429 waits its own time before asking again, and a 503 is `unavailable`.
