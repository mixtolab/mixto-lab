# 0482. A whole answer is worked out by every processor

Date: 2027-01-02. Status: accepted. It completes how the connector of Postgres reads
([ADR 0059](0059-deadline-of-each-batch-in-the-postgres-connector.md)).

## Context

The connector reads every query with a cursor: it never loads a result whole, and what goes after `for` can only be a read.
Postgres plans a cursor to be stopped at any moment, and because of that it never shares its work among several processes. A
total of a month over four million rows was worked out by one processor while seven had nothing to do.

What a chart asks for is almost always whole: a total, or one row for each group. Nobody reads half of it.

Giving the query to the server whole was not enough. To know if a table that is joined has a repeated key, the engine counted
its rows with a window function, and Postgres does not share out a query with a window in any of its tables. One question by
chain took 170 ms; the same one without the window, 66.

## Decision

- **Whoever asks says that it needs the whole answer** (`ExecuteRequest.whole`). The engine says it of what it groups. A
  connector can ignore it: it changes neither the rows nor how they are delivered.
- **In Postgres, a whole answer is prepared and executed** instead of going in a cursor. The server keeps the rows and delivers them in
  the same batches, with the same deadlines. It is still one statement and only a read.
- **A repeated key is looked for by grouping the joined table by its key**, where the source says how to take any value of a
  group (`anyInGroup`). A key with one row is still that row, and one with more is marked as it was. The table is still read once.
- **If the server cannot reserve what sharing asks for, it is read with the cursor.** The processes share memory that comes
  out of a place of its own; a container gives it 64 MB, and a server with a high `work_mem` fills it. Before
  this change that question was answered, so it still is.

## Options that were left out

- Joining apart the keys that are repeated. It won the same with a small table, but it reads the joined one twice: with one that is a
  long query it took more than the window (586 ms against 486; grouping, 409).
- Asking the catalog if the key is unique. What a dataset reads is a query, and not a table.
- Setting how many processes share a query. That belongs to whoever administers the server.

## Consequences

- Of one million rows joined, the question takes 1.7 s where it took 2.7.
- Relations with dates of validity, the rates of a currency and the photos of a table still use windows.
- A query a person wrote with a window inside is still read by one process: it is theirs.
- The store of saved copies still reads with a cursor, so a question over a copy is answered by one process.
