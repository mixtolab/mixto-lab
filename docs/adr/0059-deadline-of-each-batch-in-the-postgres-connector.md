# 0059. The deadline of each batch in the Postgres connector

Phase and task: F1

Date: 2026-11-19. Status: accepted, reviewed (see "Changes from the review"). Fix (N4). It changes how the Postgres connector reads ([ADR 0026](0026-postgres-connector.md)). Anything marked as a proposal was not requested.

On 2026-11-20 the fix (`client_encoding`) was added, at the end: "Changes from the fix". That part is also reviewed: "Changes from the review of the fix".

## Changes from the review

A review of its own (Fable 5.2, high effort, 2026-11-20), against Postgres 16.16 and 17.12. Two serious
findings, both fixed with their test. The rest held: no batch runs without a deadline, what does not fit
in a cursor hands over no rows and writes nothing, and the new tests fail with main's code.

1. **The query author's text traveled in a simple query message.** The copy of the query (point 7) went
   as a `--` comment at the start of each batch's message, and that message accepted several statements.
   That it did not execute depended on a single thing: how the source's server reads a comment.
   - Today it does not break. What was measured:
     - in 16.16 and 17.12, by simple query message, a `--` comment followed by each ASCII character
       (from 1 to 127) and by Unicode's line breaks and spaces (U+0085, U+2028, U+2029 and others):
       only `\n` and `\r` end it;
     - the encoding conversions the server brings by default, with the function
       `convert`, looking for a line break or a null in what was converted. In 16.16 and 17.12: every sequence
       of one and of two bytes of each conversion, every sequence of three bytes of the thirteen
       multibyte encodings, and each code point from UTF-8 to each server
       encoding. None makes a line break appear;
     - four-byte sequences (GB18030, EUC_TW, MULE_INTERNAL) were not tested.
   - But the ADR said that, if the assumption failed, no data is lost, and it was not true. With the
     copy's sanitizing removed, the test left the table at 0 rows, with the credential that writes. And
     the assumption is about the client's source, not about the test Postgres: another version, or a
     server that speaks the same protocol with another parser.
   - There was a way that does not depend on that, so it was a patch where a robust solution was
     possible.

   **Fix:** a batch's message is no longer a simple query message. It is now prepared statements, one
   after another, in a single request with a single close (`BatchRequest`):
   - the first is the `fetch`, with the copy as a comment **at the end**. The session writes
     nothing after the person's text;
   - the following ones set `transaction_timeout` (where it exists) and the idle deadline, as before.

   In a prepared statement the server accepts no more than one statement, and what follows the `fetch`
   without being separated is a syntax error. With the sanitizing removed, the table now stays whole in
   the 24 cases of the copy tests (the batch fails with an error). Whoever administers the source sees
   the same in `pg_stat_activity`: `fetch forward n from "mixto_read" -- <consulta>`. The long query
   walkthroughs did not change and pass.
   - **Why a single request and not two.** The idle deadline has to be set before the
     server starts waiting. With the `fetch` in one request and the deadline in the next, between
     the two the server waits with the one the query set.
   - There is a test that looks at what travels over the wire, with an intermediary between the session and the
     server: no simple query message carries query text, neither on reading in batches, nor on
     rejecting what is not a read, nor on estimating. With the previous code it fails.
   - Another builds by hand an unsanitized copy (with `\n`, with `\r`, with one and with several
     statements) and sends it with the credential that writes: the server rejects the whole request
     (42601) and the table stays whole.
2. **If the source cut the connection while the session opened, the process crashed.** On opening, the
   session reads two settings of the source (point 4). That read ended up between the moment the session
   starts listening to the connection's errors and the moment it declares its state. If the connection
   dropped right there, the notice touched a variable that did not yet exist, and the error
   (`ReferenceError`) escaped every call: that brings down the whole process. A source that accepts the
   connection and cuts it is enough. In main it did not happen: there was no wait in between. **Fix:**
   the state is declared before listening. The test uses a server that greets and cuts: opening fails as
   `unavailable` and nothing escapes.

**What in the text did not hold**, corrected below:

- "In those encodings, no second byte can be a line break." It can. With `convert`, BIG5 to `EUC_TW` and
  to `MULE_INTERNAL` converts fine 166 two-byte sequences whose second byte is `\n` or `\r` (measured in
  17.12; to the other encodings none was found). It was tried on an `EUC_TW` database (16.16), with the
  request as the PR built it: the line break the session wrote ended up inside the comment, the whole
  request was a comment and the server answered no `fetch`. No short read got through, but only because
  `fetchedOf` required it. With the copy at the end there is nothing to swallow: on the same database,
  the batch fails with an error.
- The encodings only whoever connects can use are seven, not six:
  `SHIFT_JIS_2004` was missing. The test adds it.
- "Seven of nine failed with main's code; raising the deadline to the cap already passed." It was true
  with the first tests. With today's, eight fail, including the one that raises the deadline, because a
  check that the process ends `idle` was added to it afterwards (point 6). Nothing was loosened.

**What the fix assumes, and what happens if it fails.**

- That the server accepts no more than one statement in a prepared statement. `declare`, `estimate` and
  the catalog already assumed the same. If a server accepted it, we are back to depending on the copy's
  sanitizing, as before the review.
- That a batch's request arrives whole or does not arrive. It goes out in a single write. If the network were
  cut silently right in the middle of that write, after the `fetch` and before the close, the
  server would be left waiting for the rest with the transaction open and without an idle deadline, until
  the system takes the connection for dead. It is also needed that the query has removed the idle
  deadline in that same batch. No datum is lost or corrupted.
  - **It is a trade-off made by the review, and is a proposal.** The PR's simple query message did not
    have this window: the server does not start running a message that did not arrive whole. In
    exchange, if what it assumed failed, it wrote to the source.
  - It was not provoked: it is what is deduced from how the server reads a request of several prepared
    statements (it runs each on arriving and only arms the idle deadline with the close). Nor was it
    checked whether encryption prevents it.

**Minor ones that remain** (left for an issue, not fixed here):

- `fetch forward n` accepts up to 2 147 483 647 (checked in 16.16). With a larger
  `maxBatchRows`, the batch fails as `syntax` (`batchRowsOf`, in `session.ts`). The engine asks for batches of
  at most 1000 rows (`BATCH_ROWS`, in `packages/query/src/execute.ts`).
- What stays in the session even if the transaction is rolled back, and already happened in main:
  session locks (`select pg_advisory_lock(…)` is a read and leaves it taken for the following call) and
  prepared statements. If the source has `max_prepared_transactions` greater than 0, a
  `prepare transaction` by the one-shot path would leave a prepared transaction on the source; it was
  not checked, because from the factory it is 0. The engine's filter lets neither of the two through.
- A cancel that reaches the server before an already sent `fetch` is lost, and the canceled call waits
  until its deadline ("What it costs"). It already happened in main. The robust way is to repeat the
  cancel until the call finishes.
- A slow `copy … to stdout`, by the one-shot path, is rejected only when its first chunk arrives, and
  the server gathers them before sending them: in the test it took the query's 30 s, with a deadline
  of 60. It never goes past its deadline. It already happened in main.
- The idle deadline may reach almost double ("What it costs"). It could be set exactly by
  computing it on the server on finishing the batch.
- The waits of `withTimeout` are not canceled when the response arrives earlier: each opening leaves
  a 15 s timer and each close a 5 s one, which do not hold the process.

## What was happening

It was checked first, with tests against the test Postgres (version 16) and main's code.
The `transaction_timeout` part was checked by hand against a Postgres 17.12.

- **A query could remove its own deadline.** The session read with `pg-cursor`: a single statement
  of the extended protocol and one `Execute` per batch. The server looks at `statement_timeout` again
  on each `Execute`, and if it is 0 it turns off the deadline that was running. A query that on its
  first row does `set_config('statement_timeout', '0', true)` ran without a deadline from the
  second batch on. In the test, with 1.5 seconds of deadline, it slept 30.
- Of the first nine tests of the block "lo que una consulta no puede quitarse", seven
  failed with main's code:
  - removing the deadline, also changing role or `search_path` in the same row;
  - waiting for a lock in the following batch, without a lock or statement deadline;
  - a result nobody finishes reading: between two `Execute` the server does not consider the transaction
    idle, so its idle deadline did not close it either;
  - canceling when the cancel does not manage to get in, and closing the session with a batch in progress. In both
    cases the session releases the connection, and the query went on in the source without a deadline.
- Two already passed and stay as a guard: raising the deadline to the cap (the server does not restart a deadline
  already running) and canceling in the middle of the batches (the cancel from another connection works).
- **From version 17 on, also with `transaction_timeout`.** While that deadline is greater than 0 and not
  larger than the other two, the server assumes it will cut first, and does not arm the statement one or
  the idle transaction one. On changing it inside the transaction, it arms it only if there is not one
  running. A query that raises it to the cap (it arms it at almost 25 days) and then lowers it to 1
  leaves the transaction without any useful deadline. With the first fix, against 17.12, the two new
  tests failed: the following batch slept in full, and a result nobody finished reading left the
  transaction open.
- **`estimate` allowed escaping read-only** (found in point 4 of the task). It sent the `explain`
  without values by the simple query message, which accepts several statements. With the credential that
  can write,
  `select 1; rollback; set default_transaction_read_only = off; commit; delete from …; commit` deleted
  the whole table. The app could not reach it, because the engine's filter does not let two statements
  through. But the connector's session is the second layer, and did not meet it.

## Decision

1. **What fits in a cursor is read with a database cursor**, as in the store
   ([ADR 0033](0033-materialization-store.md)):
   - `declare "mixto_read" no scroll cursor for <consulta>`, always as a prepared statement,
     with the values separately;
   - `fetch forward <n>` per batch.
2. **Before each batch, a request of its own sets the deadlines** with the time left:
   `set local statement_timeout` and `set local idle_in_transaction_session_timeout`. The `fetch` goes
   alone in the following request.
   - From version 13, the server counts the deadline separately for each statement of a request. Before,
     it counted it once for the whole request, from its start, with the value at that moment, which may
     be the one the query set (the documentation of `statement_timeout` says so).
   - In separate requests it holds the same in all versions.
3. **The `fetch` request ends by setting the idle deadline again.** The server arms it with the
   value there is when it finishes answering, and the query could have changed it during the batch. Without
   this line, a query that turns it off leaves the transaction open without a deadline while nobody
   reads. It was checked: removing it, the test "un resultado que nadie termina de leer" fails.
   Since the review, the `fetch` and this line are prepared statements inside one same request,
   not a simple query message with several statements.
4. **`transaction_timeout` at 0, before each batch and on finishing it**, only where the server has
   it (on one before 17, naming it would be an error).
   - At 0, the server disarms that deadline and always arms the other two. It goes before them in each
     request.
   - On opening, before any query runs, the session reads from `pg_settings` whether the server
     has it and how much it is. So it knows the one set by whoever administers the source.
   - **That deadline is not lost** (proposal): the session factors it into its own. A call never has
     more time than the source's transaction deadline. Before the fix, that deadline cut the connection
     (`unavailable`). Now the session cuts it, as `timeout`, and the session keeps serving.
5. **The deadline also runs in the session.** If no time is left, the batch is not asked for and the
   call comes out with an error of class `timeout`. Between the deadlines request and that of the
   `fetch`, the session checks whether it was canceled and, if so, does not ask for the batch.
6. **A failing batch rolls back the transaction right away**, also when its deadline expires, and not
   only when whoever reads closes the result. An aborted transaction would be left waiting with the idle
   deadline the query set. The test looks at the server: the process ends `idle`, not
   `idle in transaction (aborted)`. Removing the fix, three tests fail.
7. **Whoever administers the source still sees the query.** With the cursor, what runs in each
   batch is the `fetch`, and `pg_stat_activity` showed only that: the query was not seen, and the
   long query walkthroughs ([ADR 0034](0034-cancellation-queue-and-concurrency.md)) did not
   find it. Now each batch request carries a copy of the query as a line comment
   (`--`), at the end of the `fetch`.
   - **It is text of whoever writes the query, and it travels only inside a prepared statement**,
     where the server accepts no more than one statement. It changed in the review: before it went at the
     start of a simple query message, which accepts several (see "Changes from the review").
   - The copy has its line breaks removed (`\n` and `\r`), which would end the comment, and the null
     character, which would cut the request. If something of it were left outside the comment anyway,
     the server rejects the whole request: it does not execute.
   - A block comment would not serve: they nest, and a `/*` inside a quoted text
     would leave it open.
   - It is trimmed to what the server shows (`track_activity_query_size`, read on opening, minus what
     the session writes before), without splitting a character. Anything more would not be visible. By
     default it is 1024 bytes per batch.
   - The test uses the credential that writes and a valid read whose second line, if the comment ended
     at the line break, would escape read-only and delete the table. It is run with `\n`, with `\r` and
     with both: the table stays whole and the rows arrive.
8. **What does not fit in a cursor runs only once, and never hands over rows.** It is what the
   server rejects in the `declare` with 42601 or 0A000.
   - The session rolls back, opens another read-only transaction with the time left and runs the
     statement as is, asking for one row.
   - If it fails, its own error comes out: a write comes out as `permission` (the conformance
     suite requires it) and something badly written, as `syntax`.
   - If it does not fail, it comes out as `syntax`, with "only a read runs" in the source's message.
   - There is never a second `Execute`, so everything it does runs inside the deadline set on
     opening the transaction. Test: a `prepare` in one call and its `execute` in the next,
     with the query that removes its deadline, finish within it.
9. **`lock_timeout` is not set.** The wait for a lock always happens inside a statement,
   which already has its deadline, and Postgres's documentation says that a `lock_timeout` equal to or larger
   than `statement_timeout` is of no use. Setting it, besides, would lengthen the one whoever
   administers the source may have set. The task named `lock_timeout` among the deadlines no batch
   may lose. What it asks is met anyway: no lock wait runs without a deadline.
   - A test checks it: with `lock_timeout` of 300 ms set on the account, the cut is given by
     that one, not by the session's minute.
   - Another test shows the behavior asked for: a query that removes both deadlines and
     waits for a lock in the following batch comes out by deadline.
10. **There is always a deadline** (proposal). With `timeoutMs` at 0, negative or `NaN`, the session uses 1 ms;
    before, 0 was "no deadline". The contract says `timeoutMs` is the time left, and the engine
    always sends 1 or more.
11. **`estimate` and the catalog always send a prepared statement**, also without values: so
    the server does not accept two statements. `estimate` also runs with a deadline of its own of
    30 seconds (proposal); before it had none.
12. **`cursor_tuple_fraction = 1` on opening** (proposal, like the store). By default, a cursor
    is planned to hand over the first rows fast. So it is planned as before, when the
    query did not go in a cursor.

## What a query can change in its transaction

What the task asked to test with `set_config(…, true)`:

- **`statement_timeout`**, to 0 or to the cap: it is set before each batch. There are tests.
- **`idle_in_transaction_session_timeout`**: it is set before and after each batch. There is a test.
- **`lock_timeout`**: see point 9. There are tests.
- **`transaction_timeout`** (from version 17): see point 4. There are three tests: raising it and
  lowering it with the following batch sleeping, the same with a result nobody finishes reading, and
  the source's transaction deadline, which still holds. Where the server does not have it, they are
  skipped and the report shows it.
- **`role`**: it can only move to a role the credential is a member of. That gives no more than what the
  credential can already do, and deadlines can be set by any role. There is a test.
- **`search_path`**: what the session sends (`set local`, `fetch`, `rollback`, `select 1`) does not
  name tables, functions or operators, so there is nothing to redirect. What it reads on opening
  (`pg_catalog.pg_settings`) runs before any query. There is a test.
- **The read-only mode**:
  - `transaction_read_only` can no longer be changed after the initial `select 1` (25001,
    `permission`).
  - `default_transaction_read_only` holds for following transactions, and the session opens each one
    with `begin read only`.
  - Through `estimate` it was possible to escape, with several statements: see "What was happening".
- **`idle_session_timeout`** (from version 14): it only counts outside a transaction, and what the query
  puts in it is discarded on rollback. There is a test: with 1 ms set for the whole session, the session
  keeps serving after a pause.
- A change with `set_config(…, false)` lasts as long as the transaction: the session always ends with a
  rollback, and on rollback the server discards those changes too. There is a test.
- **`client_encoding`**: with it, the server reads the copy of the query (point 7) with another
  encoding, and sends the batch's rows with it. There is a test with the seven encodings only
  whoever connects can use (SJIS, SHIFT_JIS_2004, BIG5, GBK, GB18030, UHC, JOHAB), with the
  credential that writes and non-ASCII text before each line break: the copy never runs.
  - Since the fix the session sets UTF-8 before each `fetch` and reads it afterwards, in the
    same request: if the query left it in another encoding, the batch is not handed over and the call
    fails. See "Changes from the fix". Before that fix, the texts the query
    returned after the change arrived badly decoded and without error (the library always reads
    UTF-8).

## What it costs

- One more round trip per batch, and two more per call: the `declare` and the first batch's deadlines.
  With batches of thousands of rows it weighs little. With a distant source and small batches, it shows.
  Opening the session costs another, to read the two settings.
- Each batch request carries the copy of the query: up to `track_activity_query_size` bytes, 1024
  by default.
- `execute` no longer accepts what is not a read: `show`, `explain`, `set`, `do`, `call`,
  `execute`, `listen`. The engine did not let them through either: its filter accepts `select`, `with` and
  `values`. The test "un cambio de ajustes de la sesión no llega al llamado siguiente" used
  `show` and `set`. Now it reads with `current_setting`, checks that `set` is rejected and still
  asserts the same.
- What is not a read runs once before being rejected, within the deadline. A `prepare` stays
  in the session, as already happened (ADR 0026), and an `explain analyze` executes its query.
- **The idle deadline may reach almost double.** After a batch it counts from when the batch
  finishes, with what was left on asking for it. If whoever reads disappears, the transaction may stay
  open up to almost double the deadline, and never without it. It also holds for the source's
  transaction deadline: the session meets it in what it runs, but with a reader that
  disappears the transaction may last up to almost double.
- **The idle deadline cuts the connection**, not only the transaction: that is what the server does. A
  session whose result stayed unread until the deadline no longer serves, and its following call comes out
  as `unavailable`.
- **A cancel may not arrive in time.** If the cancel request reaches the server before an already sent
  `fetch`, the server discards it, the same as before the fix. It only happens if the network
  delays the `fetch` longer than it takes to open a whole connection. Then that batch ends
  with its deadline.
- A 55P03 (the lock deadline the source set) comes out as `unavailable`, not as `timeout`.
  It remains open.
- `pg-cursor` stays. The path for what does not fit in a cursor uses it, which asks for one row and
  guards against `COPY`.

## What is assumed

- **That the server is Postgres 9.6 or later**, because of `idle_in_transaction_session_timeout`. With
  an earlier one, the session fails on opening the first transaction: it reads nothing, and no data is
  lost or changed.
- **That a `--` comment ends only at `\n` or `\r`.** It is what Postgres 16 and 17 do
  (checked character by character). If a server ended it with something else, the rest of the
  copy would be left outside the comment, but inside a prepared statement: the batch fails with
  an error and nothing of the copy executes.
- **That the server accepts no more than one statement in a prepared statement**, and **that a batch's
  request arrives whole or does not arrive**: see "Changes from the review".
- **That a batch's request answers with its `fetch` and gets to its last statement.** If not, the
  session does not treat what arrived as an empty batch: the call fails, so the read never ends short.
- **That `pg_settings` reports what the source's administrator set.** It is read before any query, and
  the query cannot change what was already read. If it does not, the session still disarms
  `transaction_timeout` and meets its own deadlines. The only thing lost is the source's shorter
  deadline.

## For the tasks that follow

- **Store.** The store's session has the same idle-deadline gap: it sets the deadlines only before the
  `fetch`. The fix is point 3: ending the `fetch` request with
  `set local idle_in_transaction_session_timeout`. From version 17 it also has the `transaction_timeout`
  gap (point 4). Point 6 applies there too: rolling back when a batch fails. This ADR's tests can serve
  as a template. (Done in [ADR 0069](0069-cancellation-with-its-row-and-on-the-server.md): the idle
  deadline at the end of the `fetch` and the rollback when a batch fails. `transaction_timeout` in 17
  remains open.)
- **A new connector of the SQL family that reads in batches** has to set the deadline before each batch
  and the idle deadline on finishing it, and disarm any deadline the server puts above those two. It is
  tested with a query that removes them. If it reads with a database cursor, whoever administers the
  source stops seeing the query: see point 7. The query author's text travels only in prepared
  statements, never in a request that accepts several statements; the test that inspects the wire can
  serve as a template.
- **CI runs Postgres 16.** The three `transaction_timeout` tests are skipped there. They were
  checked by hand against 17.12. A CI job with 17 would always run them.
- **`client_encoding`.** Resolved in another change ("Changes from the fix"). A new session that reads
  rows of another person's query through a cursor has to set the encoding before each `fetch` and read
  it afterwards, in the same request. The store's session does not do it yet.
- **Task 24 (load test).** Measure with the extra round trip per batch.
- **Task 26 (second round of the contract).** If the contract fixes which class comes out for what is not
  a read, look at point 8.

## How it is tested

In `packages/connector-postgres/src/postgres.test.ts`, against a real Postgres. It was run against the
test server (16) and against a 17.12.

- **"Lo que una consulta no puede quitarse"**, fifteen tests. Deadline of 1.5 s, batches of
  one row and a query that changes something on its first row and sleeps from the second. Each
  test looks at the server's state in `pg_stat_activity`, not only the clock. Before canceling or
  closing, it waits for the server to show the query sleeping, without counting on how long it takes to
  get there.
  - Removing the deadline, raising it to the cap, changing role or `search_path`, and playing with
    `transaction_timeout`. Each comes out as `timeout` before 5 s, and the process ends `idle`.
  - A lock without a lock or statement deadline, and the source's lock deadline, which
    still holds. The same with the source's transaction deadline.
  - A result nobody finishes reading, also with `transaction_timeout`: the server
    closes the transaction.
  - Whoever administers the source sees the query while a batch runs, and stops seeing it when it is
    canceled.
  - An `idle_session_timeout` the query sets does not reach the session.
  - Canceling in the middle of the batches: the query stops running on the server.
  - Canceling when the cancel request cannot get through, and closing the session with a batch in
    progress: the query ends on the source with its deadline.
- **The copy of the query**: with the credential that writes, a read with line breaks `\n`, `\r` and
  `\r\n` that would be statements outside the comment. The table stays whole and the rows arrive.
  When the query changes `client_encoding`, in seven encodings and with three texts, the batch
  fails (since another change; before, the rows arrived).
  Separately, the copy carries no line breaks or nulls and is trimmed without splitting a character.
- **From the review**:
  - what travels over the wire: no simple query message carries query text;
  - a copy without cleaning, with the credential that writes: the server rejects the request and the
    table stays whole;
  - a batch request that does not answer a `fetch`, or does not reach its last statement, is not treated
    as a batch;
  - a query longer than what the server shows is seen as far as it fits;
  - a source that cuts the connection while the session opens.
- **What is not a read**: `show`, `explain`, `set`, `do`, `listen`, `commit`, a cursor
  with the name of the session's and `select … into`. None hands over rows and the session keeps
  serving. Besides, `prepare` and `execute` in two calls.
- **`estimate`** with several statements: it comes out `syntax` and the table stays whole.
- **The deadline asked of the server**: the cap, the minimum when there is no time or there is no
  number, and `transaction_timeout` named only where it exists and before the others.
- The conformance suite (`pnpm conformance:connectors`) passes the same, in 16 and in 17: 21
  checks, and the one for the jobs is skipped, as before.
- The long query walkthroughs find the query in the source again.

## Changes from the fix (`client_encoding`)

Fix (N3, it touches `packages/connector-postgres/src/`, which is a sensitive route: it carries
a review of its own). It comes from the "What remains open" of another change. Status: accepted, reviewed (see "Changes
from the review of the fix", below). Anything marked as a proposal was not requested.

### What was happening

A query can change the encoding in which the server sends texts to the session:
`select set_config('client_encoding', 'SJIS', true)` on one row, or a database function that executes a
`set`. The library always reads UTF-8, so `日本` arrived as `���{`, without error and as if it were good
data. A dataset published with that query shows others wrong data.

Looking at the notice the server sends is not enough. From version 14 it sends it when the request
finishes, and only if the value differs from the last one it said: a change that is reverted within the
same request goes unseen. The same holds for reading the value at the end: it says what is there at that
moment, not what was there before.

### What was measured, and what is deduced from it

It was run against Postgres 16.16 and 17.12, with `declare … cursor` and `fetch forward`. The bytes of
each `DataRow` were inspected via simple query message in both versions, and the tests below look at
what the session hands over (parse, bind and execute in a single request) with each encoding:

- **All the rows of a `fetch` come out in the encoding in effect when the `fetch` finishes**, also those
  the query had already computed before changing it. With a query that changes it on row 3 of 6 and does
  not return it, the six rows come out in SJIS (`93fa967b`). With one that changes it on row 3 and
  returns it on 5, the six come out in UTF-8. With a table scan, with `order by`, with `values` and with
  `generate_series` the same happens.
- The reason: a `fetch` is a utility statement that returns rows, and the server runs it whole into a
  temporary row store and only then sends them (the strategy `PORTAL_UTIL_SELECT`). It is not a
  coincidence of timing: it is the same for any `fetch`, and it is what the tests measure. The builder
  did not read the Postgres sources; the review did read them and confirms it ("Changes from the review
  of the fix").
- A plain query (without a cursor) does not behave this way: it sends each row as it computes it, and a
  change reverted within it would spoil the rows in between. The session reads with a cursor since
  another change, and this fix leans on that: a connector that read with a plain query would not have
  this safeguard.

From that it follows that, **for a `fetch`, the encoding read right after is that of all its rows**, and
that a change reverted within the same batch spoils nothing: the batch comes out in UTF-8. What does
spoil a batch is a query that leaves the encoding changed when the batch finishes.

### What was chosen

**Setting UTF-8 before each `fetch` and reading it afterwards, in the same request.** It is the first
option in the issue, and a batch request's statements end up like this (`fetchStatements`):

1. `set local client_encoding = 'UTF8'`
2. the `fetch`, with the copy of the query at the end (point 7)
3. `show client_encoding`
4. what was there before: `transaction_timeout` at 0 where it exists and the idle deadline

If the read does not say `UTF8`, the batch **is not handed over**: the call fails with the class
`syntax` ("The source could not run the query") and the source's message says what happened. The
transaction is rolled back, and with it the change.

- **It goes in the same request**, with nothing between the `fetch` and the read: the server runs the
  statements in order and runs no part of the query between the two. The read says with
  which encoding the rows came out. It does not depend on the server's notice.
- **The setting goes before the `fetch`** for two reasons: the server reads the copy of the query (which
  goes in the `fetch` text) and writes the column names with it, and a query may have changed the
  encoding on being planned (`declare` executes what the planner folds: a function that claims to be
  immutable runs there, before any row). There is a test of both.
- **It is `show`, not `current_setting(…)`.** The query can change the transaction's
  `search_path`, and a name without a schema could resolve to a function of its own that says `UTF8`. A
  `show` resolves no name. There is a test with a fake `current_setting` put first in the
  `search_path`.
- **It fails closed.** The request only counts as a batch if the `fetch` and the read answered what
  was asked (`FETCH` and `SHOW`), the read brought a single row with text, and the server got to
  the last statement. The read's rows do not mix with the `fetch`'s: each row is
  assigned to the statement the server is answering.
- **What is not UTF-8 is rejected, even if equivalent.** `SQL_ASCII` (the server does not convert) and
  the alias `UNICODE` (the server accepts it and `show` says `UNICODE`, not `UTF8`) fail the same way:
  rejecting is safe, and accepting them would require comparing names and not asking the server. The
  aliases the server writes as `UTF8` (`utf8`, `utf-8`) pass.

### Why not the other option (rejecting the query)

The issue offered "rejecting the query that changes it, in the engine's filter or with a role that cannot
set it". It cannot be done, and that is why it was not chosen:

- **The filter does not see what runs.** The query may call a database function whose body
  does the `set` (there is a test, and the query text does not name `client_encoding`), build the
  parameter's name with other functions, or be planned with an immutable function. A filter over the
  text would let through what it does not know how to read, and what it lets through is today's gap.
- **No role can be barred from setting it.** `client_encoding` is a parameter any account can change
  (there is nothing to take away from it), and the credential belongs to whoever administers the source,
  not to us.
- Checking in the session, on the other hand, holds for every query, however it was changed.

Asking for rows one by one with a read between each pair was not chosen either: it would let the same
cases through, because the server already sends each batch with a single encoding, and it would cost one more
statement per row.

### What it was tested with

`postgres.encoding.test.ts` (218 tests), against Postgres 16.16 and 17.12. The list of encodings is
compared in the run with the one the server accepts on the client side: 41 (all those the server names,
except `MULE_INTERNAL`, which the server names but does not leave as `client_encoding`; another test
checks that it is a source error). For each one, a text the encoding can represent and whose bytes in it
differ from UTF-8's (the server is asked with `convert_to`: with a text the encoding does not have, the
server fails to convert even without the fix, and the test would show nothing). The text is built on the
server, not written in the query: a literal comes in with whatever encoding there is and goes out with
the same, so it arrives intact even if the session is in another (it was seen with `select '日本'` in
SJIS), so it cannot tell which encoding the session is in.

For each encoding:

- the query changes it and leaves it, with a single batch and with one batch per row: it fails, and no
  row arrives;
- it changes it in one batch and returns it in the next: it fails, and the bad batch does not arrive;
- it changes it in a later batch: the earlier batches arrive fine and the one that changed it fails;
- a database function changes it, without the query text naming it: it fails;
- it changes it and changes it back within the same batch, with four plan shapes (`generate_series`,
  `values`, `order by` and a table scan), returning it by a name, by an alias and with `null`: the texts
  come out fine (this is the guard of the assumption, see below).

And, separately: the change made during planning, the copy with the credential that writes (the table
stays whole), the fake `current_setting` in the `search_path`, the aliases, an account with another
default encoding (`alter role … set client_encoding = 'SJIS'`: the library sends UTF-8 when connecting
and that wins), a bare `set client_encoding`, `set_config(…, false)`, and a query error after the
change: in all, the session keeps serving and in UTF-8.

**With the code from before the fix**, 164 of the 218 tests of the new file fail, and 11 of the
21 of the copy of the query in `postgres.test.ts`:

- for each encoding that is not UTF8: the one that leaves it, that of the following batch and that of the
  later batch (40 each) and that of the database function (39: in SQL_ASCII it is not tested);
- five of those below: the change on planning, the fake `current_setting`, an alias of another
  encoding, `UNICODE` and `set_config(…, false)`.

**Four of those 164 fail only because the session now rejects more, not because a bad
text arrived**: the three of SQL_ASCII (the server does not convert, and the text arrived fine) and that of `UNICODE`
(it is UTF-8). The other 160 are texts that arrived badly decoded and without error.

**Those of "changes it and changes it back within the same batch" do not fail**: they already arrived
fine, and are the guard of the assumption, not a test of the fix. Those of UTF8 do not fail either: they
change nothing.

**The witnesses of "the session stays in UTF-8"** are a text written in the query, besides one
built on the server and `current_setting`. Since each batch sets UTF-8 before the `fetch`, the
last two come out fine even if the session had been left in another encoding. The written one does not: the
server reads it on declaring the cursor, with the session's encoding, and with SJIS it comes out as
`譌･譛ｬ…` (checked by hand with a connection set to SJIS).

### What is assumed, and what happens if it fails

- **That the server runs the whole `fetch` before sending the first row.** It is what Postgres does with
  every utility statement that returns rows (checked in 16.16 and 17.12, with each encoding). If a
  server sent rows as it computes them, a query that changes the encoding and changes it back within the
  same batch would hand over the texts in between badly decoded, without error; one that leaves it
  changed would still be caught. No saved datum is lost or changed. The test "la devuelve a UTF8 dentro
  del mismo lote" guards it: it runs with each encoding and fails if the server changes. A check on
  opening the session was not added: it cannot be done without depending on the database's encoding (a
  text an `EUC_JP` database does not have cannot even be written), and it would complicate something
  meant to be simple.
- **That `show client_encoding` reports the encoding in use.** What it says is not always the canonical
  name (with `UNICODE` it says `UNICODE`): it is rejected, and rejecting is safe.
- **That the library sends UTF-8 when connecting.** `pg-protocol` writes `client_encoding=UTF8` in the
  startup message; it takes precedence over what the account or the database say. There is a test with
  an account in SJIS. If a version of the library stopped sending it, that test fails.

### What it costs

- Two more statements per batch, in the same request: no extra round trip.
- A query that changes `client_encoding` and leaves it different from UTF8 on finishing a batch no
  longer runs. Whatever ran that way was already handing over garbled texts.
- **It does not cover the text of an error message.** If the query changed the encoding and then fails,
  the source's message (`sourceMessage`, which only whoever administers the connection sees) may carry
  garbled text. It is not data. It remains open.
- **It does not cover `estimate`**, which runs `explain` on the query: it only reads numbers from the plan.
- **The store's session has the same gap** (`packages/platform/src/materialization/`), and it remains
  open: the same happens there with the dataset author's query.

### Other parameters that change how values arrive

They were run through the connector, with the change in effect when the batch finishes (Postgres 16.16
and 17.12):

| Parameter                     | What arrives                                                         | Without error                     |
| ----------------------------- | -------------------------------------------------------------------- | --------------------------------- |
| `standard_conforming_strings` | task 26 looks after it (the session sets it; the filter reads it)    | does not apply                    |
| `DateStyle` (German, SQL…)    | error: "A connector produced a value that is not a valid date"       | no                                |
| `bytea_output = escape`       | error: `TypeError` ("did not come in hexadecimal form")              | no                                |
| `TimeZone`                    | the same instant (the converter brings it to UTC)                    | yes, right                        |
| `IntervalStyle`               | the interval, which arrives as text, with another writing (`P1DT2H`) | yes, right                        |
| `lc_monetary`                 | the text of a `money`, which arrives as text                         | yes, right                        |
| **`extra_float_digits`**      | **`0.1 + 0.2` arrives as `0.3` instead of `0.30000000000000004`**    | **yes, and it changes the value** |

Only `extra_float_digits` hands over, without error, a value different from what the session promises
(floating point decimals come out in full, `SESSION_OPTIONS`). It is not badly decoded text: it is
precision the query asks to lose. The fix left it open; **the review closed it**, the same way (setting
it before the `fetch` and reading it afterwards) and the same per-batch guarantee: see "Changes from the
review of the fix". `DateStyle` and `bytea_output` fail loudly, but with an `AppError`/`TypeError` that
is not a source error: it remains open that they come out as `syntax`.

### For the tasks that follow

- A session that reads another person's query in batches through a cursor sets the encoding before each
  `fetch` and reads it afterwards, in the same request, with `show`. The encodings test
  (`postgres.encoding.test.ts`) can serve as a template, also for the text built on the server.
- Any session parameter that changes how a value arrives and that the query can touch is
  treated like this one: set it before and read it afterwards; setting it on opening is not enough.
- On upgrading Postgres version, run `postgres.encoding.test.ts`: its guard says whether the
  server still sends a whole `fetch` at once.

## Changes from the review of the fix

A review of its own (Fable 5.2, high effort, 2026-11-20), against Postgres 16.16 and 17.12. It found one
serious finding and fixed it in another change, on the task's branch. Anything marked as a proposal was
not requested.

### The assumption holds, and it is not about timing

The fix leans on the server running a whole `fetch` before sending its first row. The
review checked it two ways.

**In the Postgres sources** (branches `REL_16_STABLE` and `REL_17_STABLE`, equal in this stretch):

- `ChoosePortalStrategy` (`tcop/pquery.c`) gives a utility statement that returns rows the
  strategy `PORTAL_UTIL_SELECT`, and `UtilityReturnsTuples` (`tcop/utility.c`) says that a `fetch`
  that is not a `move` returns them.
- With that strategy, `PortalRun` first calls `FillPortalStore`, which runs the whole statement
  (here, the cursor's query for the rows asked) into a row store, and only then
  `PortalRunSelect`, which takes them out of that store (`RunFromStore`) and sends them. Nothing of the
  query runs between one step and the other.
- Rows stay in the store as values, not as text. `printtup`
  (`access/common/printtup.c`) turns each value into text with its type's output function and
  converts it to the client encoding (`pq_sendcountedtext`, which calls
  `pg_server_to_client`) on sending the row. That is why the same holds for every setting that changes how
  a value is written, not only for the encoding: what counts is the one there is when the `fetch`
  finishes.
- For a loose query the strategy is `PORTAL_ONE_SELECT`, which sends each row on
  computing it. It is what the fix already said.

**With a reproduction that tries to break it**, in 16.16 and 17.12: a single `fetch` of 200,000 wide
rows (some 120 MB, far above `work_mem`, so the row store goes to disk), with the change on row 1,000
and the return on 150,000, with a `no scroll` cursor and with `scroll`, and with the change and return
in a `fetch` after the first.

- With a cursor, changes and returns: 0 rows badly read of 200,000. Changes and stays: all 200,000 badly
  read, also the 999 computed before the change.
- The same query without a cursor: 149,000 rows badly read (from 1,000 to 149,999). So the test does
  expose a server that sends rows as it computes them.
- Through the session, with a batch of 100,000 rows: the same, 0 badly read.

### What else was checked

- **The runs the PR reports reproduce.** The 218 tests pass in 16.16 and in 17.12. With main's
  `session.ts`, 164 of the 218 fail and 11 of the 21 of the copy of the query. The whole package: 368
  pass and 3 are skipped in 16; 371 in 17.
- **Each batch's request is a single one.** Looking at the wire: one write and one close (`Sync`) per
  batch, with the settings, the `fetch` and the reads inside. Ahead of it goes, as since another change,
  the simple query message that sets the deadlines. Now there is a test (the wire one, in
  `postgres.test.ts`).
- **The deadline still holds.** The server arms the deadline of each statement of a request
  when it starts reading it and disarms it when it finishes (`start_xact_command` and
  `exec_execute_message`, in `tcop/postgres.c`). The statements that now go before the `fetch` are
  the session's, so the `fetch` is armed with the deadline the session set in the previous request.
  The deadline tests pass in both versions.
- **An error of this fix releases the connection** like the others: it rolls back the transaction right
  there, the source stays `idle` and the session serves for the following call.
- **The message** is fixed: it carries no rows, values or the query text.
- **No test was loosened.** Those of the copy of the query now always expect the error, and their
  witness (a text written in the query) is stronger than the previous one.
- **The other parameters**, run again through the session in both versions. `DateStyle` gives an
  error with `SQL`, `German` and `Postgres`, in dates and in instants, and with `ISO, DMY` hands over the
  same value. `bytea_output = escape` gives an error, also with an empty value and with one that begins
  with a backslash. `TimeZone` hands over the same instant, also with an offset with
  seconds (a date of 1880). None handed over a different value silently in a typed
  column.

### Serious finding: `extra_float_digits` (fixed; proposal)

The fix left it open for the team to decide. The review classified it as serious and closed it, because
it is the same class of defect as another change, which the issue declares "is not a minor one": a wrong
datum, without warning, that a published dataset shows others as good.

- **What was happening.** A query that leaves `extra_float_digits` at 0 or below (with `set_config`, with
  a database function or on being planned) received its `float`s rounded. Not only
  `0.1 + 0.2` as `0.3`: with `-15`, `123456.789` arrived as `100000` and `pi()` as `3`. The same
  inside an array. The session promises the opposite (`SESSION_OPTIONS`: floating point
  decimals come out in full), and setting it on opening is not enough, as this very ADR says in "For the
  tasks that follow".
- **What was done.** The same as with the encoding, and with the same code. `session.ts` now has
  a list of settings (`PINNED_SETTINGS`: `client_encoding` at `UTF8` and
  `extra_float_digits` at `3`). Each batch's request sets them all before the `fetch` and reads them
  all afterwards, each with its `show`:
  1. `set local client_encoding = 'UTF8'`
  2. `set local extra_float_digits = '3'`
  3. the `fetch`, with the copy of the query at the end
  4. `show client_encoding`
  5. `show extra_float_digits`
  6. what was there before: `transaction_timeout` at 0 where it exists and the idle deadline

  If some read does not say the session's value, the batch is not handed over and the call fails with the
  class `syntax`. `BatchRequest` fails closed the same as before, now with each read: if a
  single one is missing, or does not answer a value, or a `show` does not answer it, the request does not count as a batch.
- **It is set before the `fetch`**, although for this setting it is not needed to read the request: so a
  change made during planning does not reach the batch (there is a test), and the batch does not depend
  on the source having taken what the session asked of it when connecting.
- **Anything other than `3` is rejected**, also `1` and `2`, with which the server writes the same. It
  is the same decision as with `UNICODE`: rejecting is safe, and accepting would require knowing what
  each server version writes with each value.
- **What changes for whoever writes queries (proposal, for the team):** a query that leaves
  `extra_float_digits` changed on finishing a batch no longer runs. Whoever wants fewer decimals
  asks for them with `round()` or by casting the number to `numeric`. If the team prefers that be allowed, the
  entry is removed from `PINNED_SETTINGS` with its tests; the encoding does not change.
- **`DateStyle`, `bytea_output`, `IntervalStyle` or `TimeZone` were not added to the list.** The first
  two already give an error. `TimeZone` does not change the instant that arrives, and a source function
  may change it for a reason: rejecting it would break queries that today hand over the right thing. They remain as
  minor ones, below.

### What it was tested with

`postgres.float-digits.test.ts` (31 tests), in 16.16 and 17.12, with `float8`, `float4` and a `float8`
inside an array, and with six values: four that round (`-15`, `-8`, `-1`, `0`) and two that do not (`1`,
`2`). A test asks the server, without going through the session, what it writes with each. For each
value: it changes it and leaves it (one batch and one batch per row), in one batch and returns it in the
next, in a later batch, and changes it and changes it back within the same batch, in three ways.
Separately: a database function changes it without the query naming it, a function that claims to be
immutable changes it during planning, the error message, a loose `set`, `set_config(…, false)` and the
connection's state on the source after the error.

- **Without the review's fix, 23 of the 31 fail**, in 16 and in 17. In 17 of them rounded
  numbers arrive without error (`[0.3, 100000, 1, 3, '{0.3}']` with `-15`). The other 6 are those
  of `1` and `2`, which fail only because more is now rejected.
- **The 6 of "changes it and changes it back within the same batch" do not fail without the fix**: they
  are the guard of the assumption, the one that asks the server and the one of the loose `set`.
- **The witness of "the session stays at 3"** is a number turned into text with fixed values
  (`(0.1::float8 + 0.2::float8)::text`): the server computes it during planning, when the cursor is
  declared, with the value the session has and before the batch sets it. With a session at 0 it comes
  out `0.3` (checked by hand in both versions).
- In `postgres.test.ts` the tests that named the shape of the request changed: the exact list
  of statements, what `BatchRequest` does not take for a batch (now also if one of the two
  reads is missing) and the wire one, which now also checks that each batch is a single request.
- The whole package, with the fix: 399 pass and 3 are skipped in 16; 402 in 17. The conformance
  suite passes in both (24 pass, 0 fail, 2 are skipped).

### What is assumed, and what happens if it fails

- The same as the fix: that the server runs the whole `fetch` before writing the first row. It is no
  longer only a measurement: it is in the sources, above. If a server did it differently, a change and
  its return within a batch would hand over wrong values in between, without error. No saved datum is
  lost or changed. The tests of "returns it within the same batch", in both files, guard it.
- That `show extra_float_digits` says `3` when it is 3. If a source wrote it differently,
  every call would fail with an error: it would be seen in the first query, and hands over nothing bad.

### What it costs

- Two more statements per batch (four counting those of the fix), in the same request: no extra
  round trip.
- A query that leaves `extra_float_digits` different from 3 on finishing a batch no longer runs.

### What remains open (minor ones, for an issue)

1. **Two of the 218 tests assert nothing**: "una función de la base la cambia" ends with
   `if (trivial) return` for UTF8 and SQL_ASCII and counts as passed
   (`postgres.encoding.test.ts`). They should be skipped visibly.
2. **There is no test of a non-ASCII column name** with the encoding changed on
   planning. The ADR says there is; the test uses ASCII names. By hand it works.
3. **The guard of the assumption uses batches of 5 rows.** Add to it a batch that does not fit in `work_mem`,
   like that of the reproduction above.
4. **`estimate` does not set the encoding.** With a function that changes it on planning and a non-ASCII
   name in the plan, the plan's JSON arrives in another encoding: it fails when it is read, as
   `unavailable` ("The source failed") and with a chunk of the plan in the source's message. It gives an
   error, not a bad number, but the class is not the right one.
5. **`DateStyle` and `bytea_output`**: they give an error, but as `AppError` and `TypeError`, not as a
   source error. Besides, the error arises during conversion, after the batch is handed over: the
   transaction stays open until whoever reads closes the cursor (the idle deadline cuts it). Adding them
   to `PINNED_SETTINGS` is one line each and turns them into a `syntax` that releases the connection
   there.
6. **What arrives as text is written differently** with `DateStyle`, `IntervalStyle`, `TimeZone` and
   `lc_monetary`: an array or a date range (`[01/02/2026,01/03/2026)` with `SQL, DMY`), an interval
   (`P1DT2H`), a `money`. They are not typed values and the contract says they arrive "as the source
   writes them", but they no longer depend only on the source. Decide whether to pin them; with
   `TimeZone`, bear in mind that a source function may change it for a reason.
7. **The source's message of an error after the change** may carry garbled text (the fix already said
   so).
8. **The user-facing message** (es and en keys) explaining why the query failed is missing (the fix
   already said so).
9. **A query that lowers `statement_timeout` in the middle of a batch** leaves that deadline on the
   session's statements that follow the `fetch` in the same request (the server arms each one's deadline
   on starting to read it). With 1 ms it was not seen to fail: the rows arrived. If it ever were not
   enough, the server would cut that statement and the batch would come out as an error, not as bad
   data. It already happened since another change with the statements that set deadlines.

**The store's session** (`packages/platform/src/materialization/postgres-session.ts`) has both
gaps: it neither sets nor reads `client_encoding`, and sets `extra_float_digits` only once, on starting.
It belongs to another change along with another change, which are being built now: it was not touched.

### For the tasks that follow

- A new setting the query can change and that hands over a different value without error is added
  to `PINNED_SETTINGS`, with its value as `show` writes it, and with its tests on the mold of
  `postgres.float-digits.test.ts`. Neither the request nor `BatchRequest` has to be touched.
- To know with which value the session was left after a call, reading it inside a batch is no use: the
  batch sets it before. Something the server computes when declaring the cursor works: a text written in
  the query (encoding) or a conversion with fixed values (digits).
