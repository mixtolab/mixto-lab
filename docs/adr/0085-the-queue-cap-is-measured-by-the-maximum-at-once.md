# 0085. The queue's cap is measured by the maximum at once, not by how many finish in one call

Date: 2026-11-21. Status: accepted, reviewed.

## What happened

The test "varias a la vez sobre una conexión con tope 2 nunca pasan del tope"
(`query-jobs.test.ts`) failed with `expected 3 to be 2` when the machine was loaded. A
defect of the queue's cap was feared (ADR 0034).

## What it was

**It was the test's, not the cap's.** The test launched five queries in a single call and
asserted that `succeeded` was exactly 2 and `waiting` 3. But that number is not what the
cap promises. The cap promises that there are never more than 2 `running` places at once on the connection, and that
is guaranteed by the database: `acquireSlot` takes the place in a short transaction under
`select … for update` of the connection's row (`query-slots.ts`), counts the `running` ones and only
then inserts. Nothing depends on the order of events.

The five queries of a call run at once (`Promise.all` in `runQueryJobs`), each on
its own path. If one of the first two finishes and releases its place before a third gets to
ask for its own, the third finds it free and also finishes in that same call: 3 of 2, without
there ever having been more than 2 running. On a fast machine the five ask for their place almost at the
same time and 2 and 3 come out; with the machine slow they are staggered and 3, 4 or 5 come out.

## How it was checked

- A watcher in the test's database (a trigger on `query_slot` that, on each change, notes
  the maximum of `running` places of that connection): the peak was 2 or less in all runs, 32
  of them with the CPU loaded on purpose (24 loop processes of its own, stopped by their number).
- The reproduction on purpose: three of the five queries wait, for a fact (the first two
  already closed) and not for a deadline, before asking for their place. Result: more than 2 finish in the same
  call and the peak is still 2. It is exactly the "3 of 2", forced.

## Decision

1. The cap's test asserts the watcher's peak (`≤ 2` and `> 0`) and that the five finish in
   the end. It does not assert how many finish in one call. The watcher uses no deadline.
   (The review went back to asserting the exact 2 and 3, holding in the source those that take a
   place: see "Changes from the review".)
2. The staggered test is added, which does with a fact what the slow machine does with the clock.
3. The queue's code does not change: the cap was already guaranteed by the database.
4. The `account.test.ts` tests pay for a password with a hash that is slow on purpose, up to 2.3 s alone;
   with the machine loaded they went over the 5 s. They carry `{ timeout: 30_000 }` per `describe`, as
   ADR 0042 (point 2) orders and as `auth.test.ts` already does.

## For the tasks that follow

- A test that wants to check a cap, an order or "never more than N" does not count what a
  loose call returned: how many finish in one call depends on speed. Either it holds
  those that took a place until having looked (the `withGate` gate of `query-jobs.test.ts`), and
  then what is asserted is exact, or it measures the maximum with the watcher.
- The watcher (`installSlotWatcher`) can be copied, but whole: those that note go in line
  with their own lock. A trigger that only counts sees what is committed and its own, and notes too
  little precisely when two take a place at once (see "Changes from the review").
- To force an order the slow machine produces by itself, wait for a fact (`until` over the
  database), not a short deadline. And let it be the right fact: a query closes and afterwards releases
  its place, in two writes. Whoever is going to look at the places waits for both.
- A deadline of 30 s of its own is for a test that does slow work on purpose (ADR 0042,
  point 2). If the test sometimes fails without that work, the cause is looked for.

## Changes from the review (2026-11-21)

Another session reviewed the change from scratch, breaking on purpose what each test looks after. The
conclusion holds: the "3 of 2" was the test's. Each path that takes or releases a
place was read (taking, waiting a turn, canceling, expiring, the call that dies, the one taken up again, releasing twice)
and there is no order that leaves three places taken with cap 2: every change to `running` goes
through `step`, under the connection's lock, and the rest only delete rows or shorten their expiry.
What did change, all in `query-jobs.test.ts`:

1. **The watcher noted too little precisely when the cap fails.** It counted the places with the view
   of its own transaction, and a transaction does not see what another has not yet committed: two places
   taken at once without a lock were noted as 1. The 32 runs with a peak of 2 or less could not
   show the failure that was feared. Now those that note go in line, with a lock of its own
   per connection that lasts until committing, and the watcher has its test: two transactions take a
   place without seeing each other and it has to note 2. With the previous watcher that test gives `expected 1 to
   be 2`.
2. **Without the connection's lock, the two cap tests could give green.** Removing the
   `for update` of `query-slots.ts`: green 6 of 6 in one batch and 4 of 10 in another. The five
   queries got to asking for a place a few milliseconds apart and lined up by themselves.
   The cap test now does two things. The five ask for their place together (none passes until
   all have arrived). And those that take a place are held in the source until the test
   looked: with that a fact is awaited (each one is held or went back to the queue) and the
   exact thing is asserted, as before: 2 running, 3 in the queue, `succeeded: 2` and `waiting: 3`. It no longer
   depends on the machine, because the first two do not release their place until the other three have already
   left. Checked: without the lock, red 15 of 15 (the watcher notes it, in that call or
   in those that follow); with cap 3, red; with the queue not looking at the connection's own cap,
   red (4 running). `query-slots.test.ts` already looked after the lock on its side (red 10 of 10 without
   it).
3. **The staggered test depended on which write won.** `finish` closes the query and
   afterwards releases its place: they are two writes. The late ones waited only for the closing, and if they
   arrived before the place was released they found no place and the test failed with
   `expected 2 to be greater than 2`. Now they wait for both facts, and the test makes the
   release slow on purpose (a trigger that waits 0.1 s before deleting the place): with the previous
   wait it always fails; with today's it passes.
4. **"With a resident process too" had that same race, and more deadline did not remove it.** The
   test waited for the closing and right away required that no place be left. With the slow release
   it always fails with `expected [ … ] to have a length of +0 but got 1`, with 5 s or with 25 s of
   waiting. Now it waits for both facts. The issue said it failed 1 of 3 runs alone. That that
   failure was this race is most likely, but it is not proven: the natural failure could not be reproduced
   (0 of 30 alone and 0 of 20 with 36 load processes) and the cause was demonstrated
   by provoking it. If it was something else, the test will sometimes fail again, with the 5 s deadline.
5. **Deadlines that were removed.** The 30 s of the `describe` of the driver's deadlines, the
   30 s of "un tiempo máximo corto la corta" and of "una consulta larga dura más que el tiempo de
   una petición", and the 25 s of the wait of the resident process. They were not slack for slow
   work (ADR 0042, point 2): with 60 processes occupying the machine (load of 81 on 12 cores)
   those tests take 1.3 s at most. And they loosened a check: the tests
   say that the cap on how long closing a query with a 1 s deadline takes is Vitest's.
   This point does not carry a test that gives red: the measurements back it.
6. **What was left.** The 30 s of `account.test.ts` are slack for the slow hash: with that
   same load two of its tests took 6.6 s and 5.2 s. No check of the file changed.
7. **The product's 1 s deadline.** The tests need to get to the hanging call
   before the second is met. Alone they get there in 7 to 71 ms; with 60 load processes, in 31
   to 117 ms. It stays as a noted risk, not as a failure: it would take a machine about eight times
   slower than that one. The failure "by a 1 s deadline" the issue names remains unidentified.

Runs of the reviewed version: `query-jobs.test.ts`, `account.test.ts` and `query-slots.test.ts`
(84 tests) 20 of 20 with 36 processes of its own occupying the machine (load from 56 to 85 on 12
cores), stopped by their number. With the whole suite of `apps/web` running at once on the
same database, the tests whose deadline was removed took 1.3 s at most.
