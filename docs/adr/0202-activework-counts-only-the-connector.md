# 0202. `activeWork()` of the Postgres harness counts only what the connector runs

Phase and task: -

Date: 2026-11-29. Status: proposed. It touches only the test harness of `connector-postgres`.

## Context

`activeWork()` says how many queries are still running in the source. The conformance suite and the
connector tests use it to check that cancelling released the work on the server: they expect 0.
Until now it counted every `active` process of the test database. In that database the
server also works: an autovacuum worker appears `active` while it analyzes or cleans a table. The control measured it (from 5 to 17 per run) and with that «cortar una consulta que corre en el servidor…»
can give `expected 1 to be +0` without the connector having anything to do with it.

## Decision

The `active` processes of the database that meet both things are counted:

- `backend_type = 'client backend'`: a connection of a client, not a process of the server
  (autovacuum, its parallel workers and those of a parallel query, which are part of a
  query already counted).
- `usename` is one of the four accounts the harness creates for the source (reader, editor,
  partial and without permissions): the only ones the connector connects with. What a test runs with the
  administering account, and the query that counts, are not work of the connector.

Neither of the two alone is enough. With only the reader account, as `stopLeftovers` cuts, the
queries of the other accounts of the source would not be seen, which the suite also uses. With only `client backend`
what the test runs with the administering account would be counted.

## How it is tested

The filter is `CONNECTOR_WORK`, in `harness.ts`, and it is tested in two ways, neither of which
waits for the server to decide something:

- `src/testing/harness-filter.test.ts` runs the filter over rows with the shape of
  `pg_stat_activity`: the autovacuum (`autovacuum worker` and `autovacuum launcher`, without an account, as
  the test Postgres 16 shows it), a parallel worker, the administering account, `idle`
  rows and another database. Only the queries of the source accounts count.
- `src/testing/harness.test.ts`, against the server: the queries of the source accounts
  count, and those of the administering account and the worker of a parallel query do not.
  That worker is a server process the test does control: with
  `debug_parallel_query = on`, `select pg_sleep(30)` runs in a separate worker. The test
  checks that the worker exists before counting and that it was still there after.

With main's harness, the two cases that look at the filter over rows fail, because the filter does not
exist. The two server cases that look at what must not be counted also fail: both give
`expected 2 to be 1`.

### What was ruled out: forcing a real autovacuum

The first version of the test created a table with thresholds at 0 and waited for the autovacuum
to take it (up to 150 s). Alone it passed, in 14 to 60 s. In the control, with the whole suite and
load 10, it did not arrive in 150 s. When it visits a database is decided by the launcher, and with dozens of test
databases competing for few workers there is no deadline that is always enough. Raising the deadline did not make
it deterministic, and lowering `autovacuum_naptime` changes the configuration of a shared server.
That is why the autovacuum is tested by the shape of its rows, and the server process that is
tested live is the parallel worker.

## What is assumed

- **The shape of the autovacuum.** It is assumed that its rows are still `autovacuum worker` without an account.
  If a version of Postgres put an account on it, `backend_type` leaves it out all the same.
- **A free parallel worker.** The parallel case needs one (`max_parallel_workers`, 8
  by default). If there is none, the query runs without a worker and the test says so
  (`nothing active … matched backend_type = 'parallel worker'`) instead of passing without testing anything.
