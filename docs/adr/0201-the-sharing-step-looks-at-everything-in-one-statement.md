# 0201. The allocation step looks at everything in a single statement

Phase and task: Fix

Date: 2026-11-29. Status: accepted, not reviewed. Fix. It touches only
`apps/web/src/server/query-slots.ts` and a test of `query-signal.test.ts`. No migrations. It does not
change what ADRs 0034, 0114 and 0118 promise: the caps, the order of the locks, who receives
the slot or the errors.

## What was happening

Each allocation step (`attempt`) takes the person's row (`query_person_lock`) and holds it
until committing. With that lock held it made six round trips with Node when it took no slot, and
seven when it took it: taking the connection, cleaning what had expired, reading the signal, reading the rows of the
connection, reading what the people have, writing and committing. Between one and another the transaction
stays `idle in transaction` waiting for Node. All the requests of a person queue on that
lock. With the CPU full, each round trip takes longer and the whole queue lengthens.

## Decision

The cleanup, the signal, the live rows of the connection and the foreground work of the people
involved are read in **a single statement** (`lookStatement`), after taking the connection. With the
person's lock held, three round trips remain when it takes no slot and four when it takes it.

- The signal statement (`signalStatement`) goes inside unchanged, as a subquery. It still
  records the version read in `mixto.signal_seen`.
- Everything comes from the same snapshot. The cleanup is not seen in what is read and need not be: it deletes expired rows,
  and what is read filters `expires_at >= now()`.
- The people whose use is counted are the same as before: whoever asks, those waiting in the direct queue
  of the connection and those of the signal on that connection.
- The connection is still taken in its own statement, before reading. If it were taken in the same one, what
  is read could be from a snapshot from before waiting for that lock and not see what whoever
  held it wrote.
- A test looks that the estimated cost of the new statement stay below `jit_above_cost`, as was already
  done with that of the signal.

## What was measured

`query-slots-person.test.ts` alone, the test «en el borde» (24 requests at once, 3 rounds), with 8
CPU burners. "Held" is the time with the person's lock held in each step.

| Servers              | Code   | Pass     | Test duration   | Retries | Held (median) |
| -------------------- | ------ | -------- | --------------- | ------- | ------------- |
| Normal priority      | before | 10 of 10 | 348 to 450 ms   | 0       | 3.4 to 4.1 ms |
| Normal priority      | after  | 10 of 10 | 294 to 405 ms   | 0       | not measured  |
| `--baja` (`nice` 10) | before | 10 of 10 | 2381 to 4370 ms | 3 to 21 | 21 to 47 ms   |
| `--baja` (`nice` 10) | after  | 10 of 10 | 1922 to 3462 ms | 2 to 17 | 13 to 38 ms   |

With the cap broken (the person's row read without `for no key update`), the test fails 10 of 10,
with load and without it: it still guards the cap.

The tests ran inside the turn, with `nice` 5 for the test and the burners. With `--baja`,
Postgres was left at `nice` 15, that is, 10 below both, as in the measurement.

What weighs most is the priority of the servers, not the code. With `--baja`, Postgres runs behind
the burners and each step takes about ten times longer. The single statement lowers the average duration
from 3.2 s to 2.9 s with `--baja`. It helps, but it does not solve it alone.

## What remains open

- While there are several round trips with the lock held, the queue depends on how long Node takes to
  send the next statement. For it not to depend, the whole step would have to run in the database,
  in a single call. That requires writing `planSeats` in SQL and keeping it the same as in TypeScript.
  It is a longer change and was not done here.
- The controls that run the tests with `--baja` servers under load measure above all how
  the system allocates the CPU.
