# 0085. The queue's cap is measured by the peak concurrency, not by how many finish in one call

Phase and task: F1

Date: 2026-11-21. Status: accepted, reviewed.

## What happened

The test "varias a la vez sobre una conexión con tope 2 nunca pasan del tope" (`query-jobs.test.ts`)
failed with `expected 3 to be 2` when the machine was loaded. A defect in the queue's cap was feared
(ADR 0034).

## What it was

**It was the test's fault, not the cap's.** The test launched five queries in a single call and asserted
that `succeeded` was exactly 2 and `waiting` 3. But that number is not what the cap promises. The cap
promises there are never more than 2 `running` slots at once on the connection, and the database
guarantees it: `acquireSlot` takes the slot in a short transaction under `select … for update` on the
connection's row (`query-slots.ts`), counts the `running` ones and only then inserts. Nothing depends on
the order of events.

The five queries of a call run at once (`Promise.all` in `runQueryJobs`), each on its own path. If one
of the first two finishes and releases its slot before a third asks for one, the third finds it free and
also finishes in that same call: 3 of 2, without there ever having been more than 2 running. On a fast
machine the five ask for their slot almost simultaneously and you get 2 and 3; on a slow one they are
staggered and you get 3, 4 or 5.

## How it was checked

- A watcher in the test database (a trigger on `query_slot` that, on each change, records the maximum
  `running` slots on that connection): the peak was 2 or less in all runs, 32 of them with the CPU
  loaded on purpose (24 busy-loop processes of its own, stopped by PID).
- The reproduction on purpose: three of the five queries wait on a condition (the first two already
  closed), not on a deadline, before asking for their slot. Result: more than 2 finish in the same call
  and the peak is still 2. It is exactly the "3 of 2", forced.

## Decision

1. The cap test asserts the watcher's peak (`≤ 2` and `> 0`) and that all five eventually finish. It
   does not assert how many finish in one call. The watcher uses no deadline. (The review went back to
   asserting the exact 2 and 3, by holding in the source those that take a slot: see "Changes from the
   review".)
2. The staggered test is added: it forces with a condition what a slow machine does with timing.
3. The queue code does not change: the database already guaranteed the cap.
4. The `account.test.ts` tests pay for password hashing that is deliberately slow, up to 2.3 s on their
   own; on a loaded machine they exceeded 5 s. They carry `{ timeout: 30_000 }` per `describe`, as ADR
   0042 (point 2) prescribes and as `auth.test.ts` already does.

## For the tasks that follow

- A test that checks a cap, an order or "never more than N" must not count what a single call returned:
  how many finish in one call depends on speed. Either it holds those that took a slot until it has
  looked (the `withGate` gate in `query-jobs.test.ts`), and then the assertion is exact, or it measures
  the peak with the watcher.
- The watcher (`installSlotWatcher`) can be copied, but in full: its writers are serialized by their own
  lock. A trigger that only counts sees committed rows plus its own, and under-records precisely when
  two take a slot at once (see "Changes from the review").
- To force an order that a slow machine produces on its own, wait for a condition (`until` on the
  database), not a short deadline. And make it the right condition: a query closes and then releases its
  slot, in two writes. Whoever is going to inspect the slots waits for both.
- A 30 s deadline of its own is for a test that does slow work on purpose (ADR 0042, point 2). If the
  test sometimes fails without that work, find the cause.

## Changes from the review (2026-11-21)

Another session reviewed the change from scratch, deliberately breaking what each test guards. The
conclusion holds: the "3 of 2" was the test's. Every path that takes or releases a slot was read
(taking, waiting for a turn, canceling, expiring, a call that dies, a resumed one, releasing twice) and
no ordering leaves three slots taken with cap 2: every change to `running` goes through `step`, under
the connection's lock, and the rest only delete rows or shorten their expiry. What did change, all in
`query-jobs.test.ts`:

1. **The watcher under-recorded precisely when the cap fails.** It counted slots from its own
   transaction's view, and a transaction does not see what another has not yet committed: two slots
   taken at once without a lock were recorded as 1. The 32 runs with a peak of 2 or less could not show
   the failure that was feared. Now its writers are serialized by a per-connection lock held until
   commit, and the watcher has its own test: two transactions take a slot without seeing each other and
   it has to record 2. With the previous watcher that test gives `expected 1 to be 2`.
2. **Without the connection's lock, the two cap tests could pass.** Removing the `for update` in
   `query-slots.ts`: green 6 of 6 in one batch and 4 of 10 in another. The five queries reached the slot
   request a few milliseconds apart and serialized on their own. The cap test now does two things. The
   five ask for their slot together (none proceeds until all have arrived). And those that take a slot
   are held in the source until the test has looked: that way it waits on a condition (each one is held
   or back in the queue) and asserts exact values, as before: 2 running, 3 in the queue, `succeeded: 2`
   and `waiting: 3`. It no longer depends on the machine, because the first two do not release their
   slot until the other three have left. Checked: without the lock, red 15 of 15 (the watcher records
   it, in that call or in later ones); with cap 3, red; with the queue ignoring the connection's own
   cap, red (4 running). `query-slots.test.ts` already guarded the lock on its side (red 10 of 10
   without it).
3. **The staggered test depended on which write won.** `finish` closes the query and then releases its
   slot: two writes. The latecomers waited only for the close, and if they arrived before the slot was
   released they found none and the test failed with `expected 2 to be greater than 2`. Now they wait
   for both conditions, and the test slows the release on purpose (a trigger that waits 0.1 s before
   deleting the slot): with the previous wait it always fails; with the current one it passes.
4. **"With a resident process too" had that same race, and more deadline did not remove it.** The test
   waited for the close and immediately required that no slot remain. With the slow release it always
   fails with `expected [ … ] to have a length of +0 but got 1`, with 5 s or 25 s of waiting. Now it
   waits for both conditions. The issue said it failed 1 of 3 runs on its own. That this race caused
   that failure is most likely, but not proven: the natural failure could not be reproduced (0 of 30 on
   its own and 0 of 20 with 36 load processes) and the cause was demonstrated by provoking it. If it was
   something else, the test will sometimes fail again, with the 5 s deadline.
5. **Deadlines that were removed.** The 30 s of the `describe` of the driver's deadlines, the 30 s of
   "un tiempo máximo corto la corta" and of "una consulta larga dura más que el tiempo de una petición",
   and the 25 s of the wait of the resident process. They were not headroom for slow work (ADR 0042,
   point 2): with 60 processes occupying the machine (load of 81 on 12 cores) those tests take 1.3 s at
   most. And they loosened a check: the tests say that Vitest's deadline is the cap on how long closing
   a query with a 1 s deadline may take. This point has no test that turns red: the measurements back
   it.
6. **What was kept.** The 30 s in `account.test.ts` are headroom for the slow hash: under that same load
   two of its tests took 6.6 s and 5.2 s. No check of the file changed.
7. **The product's 1 s deadline.** The tests need to reach the hanging call before that second elapses.
   On their own they get there in 7 to 71 ms; with 60 load processes, in 31 to 117 ms. It remains a
   noted risk, not a failure: it would take a machine about eight times slower than that one. The "1 s
   deadline" failure the issue mentions remains unidentified.

Runs of the reviewed version: `query-jobs.test.ts`, `account.test.ts` and `query-slots.test.ts` (84
tests) 20 of 20 with 36 processes of its own occupying the machine (load from 56 to 85 on 12 cores),
stopped by PID. With the whole `apps/web` suite running concurrently on the same database, the tests
whose deadline was removed took 1.3 s at most.
