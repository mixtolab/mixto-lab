# 0080. `client_encoding` and `extra_float_digits` on each batch of the store

Date: 2026-11-20. Status: accepted, reviewed (see "Changes from the review"). Fix (N3). It touches `packages/platform/src/materialization/`, a sensitive route: it carries a review of its own.
It follows the shape of [ADR 0059](0059-deadline-of-each-batch-in-the-postgres-connector.md) ("Changes to the
fix" and its review), which closed the same in the Postgres connector. What is marked as a
proposal was not asked for.

## Changes from the review

A review of its own (Fable 5.2, high effort, 2026-11-20), against Postgres 16.16 and 17.12.
**It passes without serious findings: the code and the tests did not change.** The review corrected two sentences
of this ADR that did not hold (those of `TimeZone`, further below) and leaves a finding that is not of this
fix, for an issue of its own.

### What was reproduced

- **The runs the PR claims.** The 260 tests of `postgres-session.settings.test.ts` pass
  in 16.16 and in 17.12, and the whole of `src/materialization` too: 378 in each version. With
  `origin/main`'s `postgres-session.ts`, 194 of the 260 fail in both versions: the 3 of the
  request and 191 of behavior, and of those, the 11 that fail only because now more is rejected.
  The 47 of "lo devuelve dentro de la misma tanda" pass with main, as the PR says.
- **`postgres.test.ts` and `reader-pool.test.ts` were not touched** (`git diff origin/main...HEAD` on
  both is empty) and pass in both versions. `pnpm lint` (the same `info` warning, which is not
  of this PR), `pnpm check:agnostic` and the `typecheck` of `platform`, green.
- **Codex did not review** (it failed because of quota): there are no threads of its own, open or closed.

### The assumption's guard really gives it away

The tests "lo devuelve dentro de la misma tanda" are the guard that the server runs the
whole `fetch` before writing its first row. It was checked that they give away a server that does not,
running their same forms without a cursor, with a connection of their own, in 16.16 and 17.12:

- with the change on row 2 and the way back on row 4, of five rows, rows 2 and 3 arrive wrong: the
  text as `���{��` instead of `日本語`, and `0.1 + 0.2` as `0.3`;
- through the session, a single batch of 200,000 wide rows (about 70 MB, calculated and not measured: well
  above `work_mem`, which leaves the server's tuple store in memory only up to
  4 MB), with the encoding change on row 1,000 and the
  way back on row 150,000, and that of the digits between 2,000 and 140,000: 0 rows misread. The
  same with the change left in place: an error, and no row arrives.

### What was tried to break it, and held up

All through the store's session, in both versions. In each case an error arrived or the
good values arrived, and the session was left serving in `UTF8` and `3`:

- **Another read path.** There is none: what a person writes runs only through `execute`
  (`declare` and `fetch`). The catalog (`introspect`) sends two fixed queries of the session on
  `pg_catalog`, with nothing of the query in between, and the load uses another connection and carries nobody's
  text.
- **Mixed scopes** (local and session `set_config`, in any order, with `null`, and the
  change on the last row of a batch with the way back on the first of the next): the one that
  stays at the end of the batch counts, which is what `show` reads.
- **Database functions:** with a `SET` clause (the server undoes it on leaving the function, and
  the rows are written afterwards: they arrive well), that return a set (in `plpgsql` and in `sql`, in
  the `from` and in the list), stable ones (they run on executing: it fails), with an exception block that
  undoes the change (it arrives well), with `set session`, with `reset` and with `reset all` (they fail).
- **Column names** outside ASCII, with one that SJIS can write (`列名`): the
  server writes them on finishing the `fetch`, like the rows. With the change left in place it fails with the
  setting's message; with the change returned they arrive well.
- **What the session already looked after.** A batch after the first that fails because of the setting, with
  the idle deadline set to 0 by the query, leaves the connection `idle` in `pg_stat_activity` before
  anyone closes the cursor: it is undone right there. A query that removes both deadlines and
  sleeps on the following batch comes out as `timeout` at its deadline (1.5 s).
- **The message** is fixed and the class is `syntax`, the same the connector chose (ADR 0059): the
  source did not run the query as it was written.
- **`DateStyle`** with its nine variants over `date`, `timestamp`, `timestamptz` and `time`: an error,
  or the same value. The converter only accepts the ISO writing.

### What did not hold in the text: `TimeZone` (corrected; it is not of this fix)

This ADR said that `TimeZone` "delivers the same instant with any zone" and that no other
setting "delivers a different value silently". It is not true at the edges of the calendar:

- `select timestamptz '9999-12-31 23:00:00+00' as t, set_config('timezone', 'Asia/Tokyo', true)`
  delivers `null` instead of `9999-12-31T23:00:00Z`, without error. The same with
  `timestamptz '0001-01-01 00:00:00+00'` and `America/Santiago`. In 16.16 and 17.12.
- **The cause is not in the session.** With another zone the server writes the same instant with the
  time of that place (`10000-01-01 08:00:00+09`), and the common converter (`toDatetime`, in
  `packages/connectors/src/values.ts`) looks at whether the year fits **before** moving the instant to UTC:
  a year 10000, or one marked `BC`, comes out as null even if the instant fits in UTC. It happens with
  any source that writes an instant with its offset, without anyone changing a setting.
- **It already happened in main**, with the session from before this fix, and it happens the same in the
  Postgres connector, which does not fix the zone on each batch either. Both things were run: the store with
  `origin/main`'s `postgres-session.ts`, and the same two queries through the connector's session,
  in 16.16 and 17.12.
- **It was not fixed here, and `TimeZone` was not added to `PINNED_SETTINGS`.** Fixing the zone on each batch
  would cover the symptom only in the store and make every query that leaves the zone changed fail,
  which today delivers all other instants well. The robust way is that the converter move the instant
  to UTC and only then look whether it fits. That file belongs to the connector contract and is not of
  this PR: it goes to an issue of its own. It is a wrong value without warning, of the class another change calls
  "not a minor one", even though it only reaches instants less than a day from the start of year
  0001 or the end of 9999 (the "end of time" sentinels fall there).

### Minor ones that remain (they go to an issue, they were not fixed here)

All in `postgres-session.settings.test.ts`, except the last:

- The test "después del error la conexión queda suelta" (line 920) looks at `pg_stat_activity`
  after closing the cursor (`run` closes it, line 124): it does not distinguish "it is undone right there" from
  "it is undone on closing". The code does it well (checked by hand, above).
- There is no test of column names outside ASCII or of a large batch, with the server's tuple
  store on disk. Both pass by hand.
- Two of the 260 tests assert nothing: "una función de la base la cambia" returns right away
  with `UTF8` and with `SQL_ASCII` (`if (trivial) return`, line 448). They count as passing tests.
- The test "TimeZone: llega el mismo instante" (line 991) uses a single date, from 2026: it does not see the
  case above.
- `afterAll` closes the owner's connection twice (lines 92 and 95). It does no harm.
- In `beginRead` (`postgres-session.ts`, line 159) the two settings go before `setTimeouts`: in
  main the first thing fixed was the deadlines. Nothing requires that order (the query is read in the
  `declare`, which is another request), and the two statements belong to the session and wait for nothing: that the
  deadlines go first again is only order.

## What was happening

The store's session ([ADR 0033](0033-materialization-store.md), `postgres-session.ts`) reads
a person's query over the tables of a files or materialized connection. It had the
two gaps another change closed in the connector:

- **`client_encoding`.** It neither fixed it nor read it. The library always decodes as UTF-8. A
  query that changes it (`set_config('client_encoding', 'SJIS', true)`, or a database function
  whose body executes a `set`) made texts arrive badly decoded, without error and as if
  they were the datum.
- **`extra_float_digits`.** It fixed it only once, on opening the transaction (`beginRead`). The
  query can lower it while delivering rows: with 0 downward the server rounds floating-point
  decimals on writing them, and `123456.789` arrived as `100000`.

A query over a files table may end up in a published dataset, and then it
delivers a wrong datum to others as if it were good.

## Decision

**Each batch fixes the two settings before the `fetch` and reads them after, in the same request.** A
batch's request (`fetchPlan`) is left like this, and the session sends it through the simple protocol, as it already
did:

1. `set local statement_timeout = …` and `set local idle_in_transaction_session_timeout = …`, with the
   time that remains (`setTimeouts`, the same as in main);
2. `set local client_encoding = 'UTF8'`
3. `set local extra_float_digits = '3'`
4. the `fetch`
5. `show client_encoding`
6. `show extra_float_digits`
7. `set local idle_in_transaction_session_timeout = …` again, last, as since another change.

The list of settings (`PINNED_SETTINGS`) is one, and the three steps use it: fixing them, reading them and
comparing them. If some read does not say the value the session fixed (`UTF8` and `3`, by exact
equality), the batch **is not delivered**: the call fails with class `syntax` and the
source message says which setting changed, with nothing of the query or its rows. The transaction is undone
right there (as with any batch that fails), and with it the change.

- **It goes in the same request**, with nothing between the `fetch` and the reads: the query runs only
  inside the `fetch`, and the server runs no part of it between the two. It does not depend on the
  server's notice (`ParameterStatus`): since version 14 it sends it on finishing the request and only if the
  final value differs from the last one said, so a change and its way back within the same request
  are not seen.
- **It is fixed before the `fetch`** because a function that says it is immutable runs on planning (in
  the `declare`), and would leave the setting changed for the batch; and so that the batch does not depend on what
  the connection took on opening (the store's session works the same through a connection
  intermediary, which hands out a different connection per transaction).
- **`beginRead` fixes them too**, with the same list, before everything else. The query's text
  is read on declaring the cursor with the encoding the session has at that moment, and
  it must not be the one left by whoever used the connection before. It is a proposal: it was not asked for, but it costs
  one statement in a request that already existed.
- **It is `show` and not `current_setting(…)`.** The query can change the transaction's `search_path`
  and put first a function of its own with that name that says `UTF8`. A `show` does not
  resolve any name. There is a test, with a fake `current_setting` put first in the
  `search_path`, for both settings.
- **It fails closed.** The request counts as a batch only if the library delivered one result per
  statement, not one more or less; the `fetch` answered a `FETCH`; each read answered a
  `SHOW` with a single row of a single text. Anything else is taken as a lost connection
  (`unavailable`), never as an empty batch, which would end the read short and without error. It is read
  by position (`batchOf`), not with `find`.
- **Everything that is not the session's value is rejected**, even if equivalent: `SQL_ASCII`
  (the server does not convert), `UNICODE` (the server accepts it as UTF-8 but `show` says
  `UNICODE`), and `1` and `2` of `extra_float_digits` (the server writes the same as with 3).
  Accepting them would require comparing names and knowing what each server version writes with each
  value; rejecting is safe.
- **`BatchRequest` was not copied.** The connector has a request through the extended protocol because the
  copy of the query travels in the `fetch`. The store's carries nobody's text (the query goes
  in the `declare`, as a prepared statement), so it is still a simple request, all in ASCII,
  and the library delivers one result per statement.
- **`@mixto/connector-postgres` was not added as a dependency** of `platform`: the list of settings
  is local, so as not to touch `package.json` or `pnpm-lock.yaml`. Both files say which is the
  other.

### Why not reject the query that changes it

It is the same ADR 0059 says: the filter does not see what a database function does, and no role
can be prevented from fixing `client_encoding` or `extra_float_digits`. Checking in the session holds
for every query, whatever path it changed them by.

## What was measured

Against Postgres 16.16 and 17.12.

- **The tests** (`postgres-session.settings.test.ts`, 260) run the store's session with each
  of the 41 encodings the server accepts on the client side (the list is compared
  with the server's on each run) and with the six values of `extra_float_digits` that are
  tested (`-15`, `-8`, `-1`, `0`, `1`, `2`). For each one: it changes it and leaves it (with a single
  batch and with one per row), changes it on one batch and returns it on the next, changes it on a
  later batch, a database function changes it without the query naming it. And, separately:
  the change on planning, the fake `current_setting`, the aliases, `UNICODE`, `set_config(…, false)`,
  a loose `set`, an account with another default value (`alter role … set …`), an error of the
  query after the change, the fixed message, and that after the error no open
  transaction is left. The witnesses are built on the server, or come from a store table, never from a
  literal: a literal goes in with whatever encoding there is and comes out with the same, and gives nothing away.
- **With `origin/main`'s `postgres-session.ts`, 194 of the 260 fail**: three are those of the request
  (`fetchPlan` and `batchOf` do not exist in main) and 191 are of behavior. Of those 191, eleven
  fail only because the session now rejects more and not because a bad datum arrived: three of
  `SQL_ASCII`, `UNICODE`, the six of `1` and `2`, and that of returning to the database its default value.
  The rest are texts that arrived badly decoded or numbers that arrived rounded, without
  error. It is reproduced with `git checkout origin/main -- packages/platform/src/materialization/postgres-session.ts`
  and the test file.
- **They do not fail with main** those of "it changes it and returns it within the same batch" (47: one per
  encoding and one per value of `extra_float_digits`): they already arrived well. They are the guard of the
  assumption, not a test of the fix. Neither do those of `UTF8` fail, which change nothing, nor those
  below about the other settings and the accounts with another default value: they say that what already
  worked keeps working.
- **The other settings the session fixes** (`DateStyle`, `bytea_output`, `TimeZone` and
  `IntervalStyle`), with the change in force at the end of the batch, have their tests in the same
  file, and run in both versions: `DateStyle` with `German`, `SQL`, `Postgres` and their
  variants gives an error (`AppError`, "a connector produced a value that is not a valid date" or
  "datetime"), with `ISO, DMY` it delivers the same value; `bytea_output = escape` gives an error; `TimeZone`
  delivers the same instant with the three zones and the date tested (from 2026);
  `IntervalStyle` delivers the interval as text with another writing (`P1DT2H`). They were not added to
  the list. It is the same the connector measured (ADR 0059).
  - **Corrected in the review:** here it said that `TimeZone` delivers the same instant "with
    any zone" and that none "delivers a different value silently". With an instant less
    than a day from the start of year 0001 or the end of 9999 `null` arrives, without error. The cause
    is in the common converter and already happened in main: see "Changes from the review".
- **Two tests of an account with another default value** (`alter role … set …`) run with a new
  store: an `alter role` only holds for new connections, and the other tests have the pool with
  open connections. They are guards: the store's connection has fixed both values on each
  transaction from before, and they pass also with main's code.
- **Each change test asserts the source message that names the setting**, not only the class
  `syntax`: any query error also gives that one (a character without conversion, a
  function that is not found) and the test would pass for another reason.
- **What the session already looks after did not change.** `postgres.test.ts` was not touched (`git diff main` on it
  is empty) and passes whole: the deadline, the idle deadline, canceling on the server, the isolated role, the
  removal with its row.

## What is assumed, and what happens if it fails

- **That the server runs the whole `fetch` before writing its first row.** It is what
  Postgres does with a utility statement that returns rows (`PORTAL_UTIL_SELECT`: `FillPortalStore`
  and then `RunFromStore`; `printtup` turns each value into text and converts it at that moment). It is
  what ADR 0059 measured through the connector, and it holds the same here because the store's session also
  reads with a cursor since another change. If a server sent the rows as it computes them, a
  query that changes a setting and returns it within the same batch would deliver the rows in
  between badly written, without error. No saved datum is lost or changed: it is a read. The
  tests "lo devuelve dentro de la misma tanda" guard it, which run with each encoding and
  each value and fail if the server changes.
- **That the library delivers one result per statement of a simple request, in order.** If it did
  not, `batchOf` does not find what it expects and the batch fails as a lost connection: it is never
  delivered. `batchOf` tests it with responses built by hand.
- **That the library sends UTF-8 on connecting.** With the encoding fixed in each transaction it is no longer
  needed for the batches, but the `declare` reads the query's text before the first one.
  `beginRead` fixes it before. There is a test with an account whose default encoding is SJIS.
- **That `show` says what is in use.** Not always with the canonical name (`UNICODE`): it is rejected.

## What it costs

- Four more statements per batch, in the same request: no more round trips.
- A query that leaves `client_encoding` or `extra_float_digits` different at the end of a batch no longer
  runs. What ran delivered its data wrong.
- A query that returns a setting "to its default value" (`set_config(…, null, true)`) fails
  if that value is not the session's. With the digits, the database's is `1`, not `3`: what arrived
  is not incorrect, but neither is it what was promised. Rejecting is safe.
- **It does not cover the text of an error message.** If the query changed the encoding and then
  fails, the source message (`sourceMessage`, which only whoever administers the connection sees) may
  bring its texts misread. It is not a datum. It is the same the connector left open.

## For the tasks that follow

- A session that reads by batches with a cursor what another person writes fixes each setting that
  changes how a value arrives before each `fetch` and reads it after, with `show`, in the same
  request. It is added to `PINNED_SETTINGS`, and the tests of `postgres-session.settings.test.ts` serve
  as a mold.
- On upgrading the Postgres version, run that file: its tests "lo devuelve dentro de la misma
  tanda" say whether the server still sends a whole `fetch` at once.
- **Proposal:** that the connector and the store share the list of settings and the building of the
  request, in a package both use. Today they are two copies of three lines of data; sharing them
  requires a new dependency between `platform` and a connector, and it did not fit here.
- `DateStyle` and `bytea_output` fail with an `AppError`, not with a source error (the same as in
  the connector): that they come out as `syntax` remains open.

## Changes from the local control: the connections of the whole run

The local control of another change gave red in `pnpm test` on main 1f9952f: with all packages at
once against the same Postgres (97 connections for roles without privileges, ADR 0045), the connections
ran out. Eight tests of `connector-postgres` failed ("The source ran out of a resource")
and one of this PR ("una cuenta con otros dígitos por defecto…"). The previous control, without these
tests, had passed. What is marked as a proposal was not asked for.

### What was measured

With `TURBO_FORCE=true pnpm test` against a Postgres with factory `max_connections` (100), and
a sampling of `pg_stat_activity` every 50 ms (client connections, without counting the monitor):

| Run                                            | Peak  | Result                                                                                                                           |
| ---------------------------------------------- | ----- | -------------------------------------------------------------------------------------------------------------------------------- |
| The PR as it was (without a thread cap)        | 97    | red: 6 failures, also `legacy`, `reader-pool` and `jobs` of platform                                                             |
| The trimmed file, without a thread cap (twice) | 97    | red both: failures in `connector-postgres` and in `platform`                                                                     |
| Main without this PR's file                    | 94    | green, but 3 from the limit                                                                                                      |
| Thread cap, with the file as it was (two)      | 85-87 | green both                                                                                                                       |
| Thread cap, with the trimmed file (five)       | 84-90 | green four; one red for a deadline test of the app, not for connections (`query-jobs.test.ts`, "con proceso residente también…") |

What is seen:

- **Main was already at the edge.** Without this PR the peak was 94 of 97 (ADR 0045 measured 46-72): the
  packages with a database (`platform`, `db`, `connector-postgres`) open as many threads as cores and
  each adds its database, its pool of 4 and a connection of the owner (that of the cleanup, ADR 0053). In the whole
  run there are between 20 and 34 connections to the `postgres` database at once. Any file with a database
  added pushes the peak above 97, and whoever runs out of a connection is the one just opening one:
  that is why failures fall in tests that are not the new ones.
- **This PR's file added between 4 and 6 to platform's peak** (44 without it, 48-50 with it).
  Measured alone, the file reaches 5 connections.

### What was done

1. **The file opens just what is needed and closes what it opens** (`postgres-session.settings.test.ts`):
   - The tests' store has a read cap of 1 (`readerPoolMax: 1`): the tests run one
     at a time and each uses a single session. Before they were 4, and each `newStore()` with another 4.
   - The owner's own connection and the two of the settings tests (`new Client`) were removed: the
     owner uses the test database's pool, which already has its 4 connections, and the test ones come
     from that same pool and are discarded on finishing (`release(true)`). One connection is left at the end,
     to delete the role, and those of the pool.
   - The two tests of "an account with another default value" need a new store (an
     `alter role` only holds for new connections). Now the store and its session are closed on
     finishing the test (`withFreshSession`) and not at the end of the file.
2. **Proposal: `maxWorkers: 4` in `platform`, `db` and `connector-postgres`**, as ADR 0045 already
   did with `apps/web`. It does not remove Turbo's parallelism between packages, does not raise any deadline or
   `max_connections`, and changes no test. The complete run takes between 85 and 100 s (with
   the machine loaded by other runs), against about 90 before. With only the trimmed file it was
   not enough: two red runs. With only the cap it was enough, but the file kept adding; the
   two things together leave the peak at 84-90.

### What remains open

- **The margin is still short: 84-90 of 97.** The big peaks are not of this PR: a file of
  `platform` with 17-22 read connections at once, another of `web` with 12 (`query-cache`) and one
  owner connection for each thread of each package. Each file with a database added from
  here eats into that margin. The robust way is that the run not depend on how many files there are: a
  cap on connections for the whole run (for example, a single process that hands out the test
  databases), or running the packages with a database one at a time with `turbo --concurrency`. It did not fit here.
- A test of `apps/web` (`query-jobs.test.ts`, "con proceso residente también: no se queda
  esperando para siempre") failed once in seven runs with the machine loaded: a short
  deadline of 1 s. It is not about connections and was not touched.
