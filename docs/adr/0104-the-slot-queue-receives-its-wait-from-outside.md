# 0104. The slot queue receives its wait from outside

Phase and task: F1

Date: 2026-11-22. Status: accepted, reviewed (see "Changes from the review", at the end). Fix (N2, the
review's minor findings). It touches `apps/web/src/server/query-slots.ts`, which is not in [the list of
sensitive routes](../templates/sensitive-routes.md); the same fix changes a test of
`packages/platform/src/materialization/`, which is, which is why it carries its own review. It touches
no approved contract (`SlotOptions` is not one). It follows [ADR 0042](0042-test-deadlines.md) and [ADR
0092](0092-tests-that-do-not-depend-on-machine-speed.md) (whose "Changes from the review" records this
task's part). Anything marked as a proposal was not requested.

## What was happening

`acquireSlot`'s queue slept using its own function (`pause`), which could not be swapped. As a result
some things went untested (ADR 0092, "It is only closed in part"):

- Nothing verified that canceling wakes a sleeper at once: without the line that listens to the signal,
  the eleven tests passed, because after sleeping the signal is checked and it exits with `cancelled`
  anyway, up to 250 ms later.
- "With the queue full it answers without waiting" was checked with a spy signal: it passed if nobody
  listened to it, not if nobody slept.
- The tests observing several handovers (nine in "they never exceed the cap") waited out the poll of up
  to 250 ms each time: the tightest in the file, and with 60 ms extra per statement it exceeded the
  deadline.

## Decision

1. **`SlotOptions.sleep` (proposal, not asked for).** A new, optional option: how a waiter sleeps
   between polls. The default is `pause` (now exported), so no product caller changes. Every queue wait
   goes through it. It is not a new way to configure the queue in production: it is the seam the test
   uses.
2. **What the test can observe with it.**
   - "Canceling wakes up at once": `pause` is tested alone with a fake clock (`setTimeout` and
     `clearTimeout`): the signal fires and, within one turn of the event loop, the wait has returned and
     no live timer remains. No time measurement. Without the line that listens to the signal, it goes
     red for its reason. And the queue passes its signal to the `sleep` it receives: in the `cancelled`
     test a wait that ends only on the signal is used; if the queue did not pass the signal, the test
     says so (instead of sitting until the deadline).
   - "Without waiting": a request rejected with `queue_full` never calls its `sleep`. It goes red with a
     1 ms pause before the rejection.
   - Clock-free handovers: the test gives each wait a "a slot was released" notification (with a count,
     so none is lost), with the product's poll as a fallback. The notification only speeds things up; no
     result depends on it.
3. **The `query-slots` tests no longer race the policy's clock.** The test policy's wait goes from 2 s
   to a minute; tests that check the wait set their own.
4. **Wait loops end with their test.** `untilWaiting`, `untilBlocked` and the two `setTimeout` loops
   exit on the Vitest context's signal or their own (`stop`), which the test triggers on finishing, pass
   or fail. Waiters the test leaves queued receive that signal.

## What it does not close (stated openly)

The "without waiting" test assumes that **every** queue wait goes through `sleep`. If someone puts a
plain `setTimeout` before the rejection, the test passes even if the response sleeps (the result is a
slow response no test sees; no data is lost or corrupted). The small, robust option closes half: every
wait _of the queue_ is visible. Closing the other half requires a lint rule banning `setTimeout` in
`query-slots.ts`, or time measurement, which is what another change removes. It is left for an issue.

## For the tasks that follow

- A queue or scheduler that sleeps receives its wait from outside (`sleep`), with the signal as second
  argument, and the test uses it to observe whether it sleeps, without measuring. No other wait with its
  own timer is added inside the file.
- A test's wait loop calls `signal.throwIfAborted()` on each iteration; a test that leaves something
  waiting (a queue entry, a held connection) releases it in a `finally`.
- An event delivered by notification must not be lost: the wait keeps the count of notifications already
  seen and returns at once if one arrived since its last look (the example is in `query-slots.test.ts`,
  `releases`).
- From the review: a `Promise.race` between the awaited event and the request still queued has to report
  who won. The request finishing first, even with a slot, is a failure and not the event (`whileQueued`,
  in `query-slots.test.ts`).
- From the review: a cap test does not release slots as soon as the cap fills. It waits until the
  remaining requests have looked at the queue with the cap full; otherwise catching one slot too many is
  down to luck.
- From the review: whatever a test guarded through its deadline is lost when the clock is removed.
  Before making a test stop depending on a product wait, check whether the deadline was the only thing
  covering that wait, and give it a test of its own (here, how long the queue asks to sleep).
- From the review: the signal Vitest gives each test only fires when the test hits its deadline, not
  when an assertion fails. Whatever the test leaves waiting is released in a `finally` (its own `stop`
  signal), not only via that signal.

## Changes from the review

A review of its own (2026-11-22), in another session and from scratch, with the review method: for each
changed test, what it guards was broken on purpose and run against the PR's test and `main`'s. A product
change that `main`'s catches and the PR's does not is a loosened check. Four turned up, all serious and
maintenance-level (they are in the tests: they lose no data and open no access), and they were fixed in
`query-slots.test.ts`. The product did not change in the review. The rest holds.

**1. "With the queue full… without waiting": it only checked the `sleep` the queue receives**

- The PR's test stopped passing a signal to the request to be rejected and only checked that it did not
  call its `sleep`. But `pause` is still available inside `query-slots.ts`: with a 1 ms pause made
  directly with it before the rejection (`await pause(1, signal)` before `throw busy("queue_full")`),
  the PR's test passed (21 of 21) and `main`'s went red (the spy signal was listened to once). The PR
  had tested that pause only via `sleep`.
- Now the test requires both: that it neither calls the `sleep` it received nor listens to its signal.
  It goes red with a pause made with `pause` and with one made with `sleep`.
- **It remains open, as this ADR already said:** a plain `setTimeout` before the rejection is not caught
  (by `main`'s test, the PR's or this one).

**2. "Whoever lost their row…": the race accepted being granted a slot**

- To surface the queue's error instead of the deadline, the PR changed `await untilWaiting(…)` to
  `Promise.race([untilWaiting(…), waiting])`. That race is also won if the request **receives a slot**,
  and the test carried on: it released the running slot and at the end saw a single `running`, just as
  in the good case. With the allocation changed so that a request whose turn is gone takes a slot
  without checking the cap, the PR's test passed (2 of 2) and `main`'s went red (2 of 2, by deadline: it
  never rejoined the queue).
- Now the race goes through `whileQueued`: if the request finishes before the event, with an error or a
  slot, the test fails and says which. It also checks that, before releasing, there is one running and
  one waiting. The file's other two races ("cancelled" and "the wait by default") use the same helper;
  those already went red from their later checks.

**3. "They never exceed the cap": catching one slot too many was down to luck**

- Each request released its slot as soon as the cap filled. To catch a cap one too high, someone has to
  arrive or check the queue exactly while the cap is full, which depended on the poll and the number of
  requests. Going from 12 requests with a poll to 8 with notifications (which wake waiters only after a
  slot is already released) made that less likely. With the cap raised by one:

  | Where the cap is raised                    | `main`'s test | The PR's test |
  | ------------------------------------------ | ------------- | ------------- |
  | On both paths                              | red 10 of 10  | red 7 of 10   |
  | Only on receiving the place from the queue | red 10 of 14  | red 5 of 14   |
  | Only on arriving                           | red 14 of 14  | red 12 of 14  |

  The PR said "4 of 3, 3 of 3 runs". Without the connection's lock both always went red
  (12 of 12).

- Now it is deterministic. Each time the cap fills, nobody releases their slot until all the remaining
  requests are queued (they arrived with the cap full) and each has checked the queue again with the cap
  full (renewed its turn; the renewal step runs under the lock, after the one that filled the cap). Then
  a single slot is released: the first in the queue gets it, the cap fills again including that
  handover, and the remaining ones see it full again. At the end the test checks that the full cap was
  observed both times. With the three mutants it goes red 10 of 10, on its assertion ("4 of 3"); without
  the lock, 40 of 40 (`main`'s, also 40 of 40).
- **Decision: five requests, not eight.** Three take a slot and two wait; that is enough because no
  check is left to luck. Each check is a step under the connection's lock, and with a slow database that
  is the cost. Measured with 120 ms extra per statement, waiting for all to check and releasing the
  three slots at once (the first version of this fix): with eight requests it exceeded the deadline
  three of three times; with six, one of three; with five it passed all three. The final version (five,
  releasing a single slot each time the cap fills) is in the measurements below.

**4. How often the queue polls: a deadline used to cover it and no longer did**

- With the poll ten times sparser (up to 2.5 s between checks instead of 250 ms), `main`'s test went red
  2 of 5 times: "they never exceed the cap" exceeded its deadline, because its handovers waited for that
  poll. The PR's passed 5 of 5: its handovers are driven by notifications, which is exactly what makes
  it independent of the poll. It is the weakest of the four: a deadline covered it, unintentionally and
  not always. But the poll determines how long a waiter takes to get a released slot and how often it
  renews its turn, and after the PR nothing checked it.
- Now a test checks it deterministically, without a clock, using this ADR's seam: the injected wait
  records how long it was asked to sleep and returns at once, and each request must be between 25 and
  250 ms (ADR 0034). It goes red with the sparse poll ("800 is not less than or equal to 250") and also
  with a poll that does not pause, which neither `main`'s test nor the PR's caught.

**The review's measurements** (on the same 12-core machine)

- Alone, on the final state: the file, 22 of 22; "they never exceed the cap" takes 0.03 to
  0.06 s (the PR's, 0.085 s).
- With a slow database (a `pg_sleep` trigger per statement on `query_slot`, three runs each), on the
  final state: with 120 ms all 22 pass and the slowest is "never exceed", 3.0 to 3.6 s of 5 s; with 60
  ms, 1.6 to 1.8 s. The PR's test, measured the same way, passes with 120 ms but takes 3.8 to 4.7 s (the
  PR said 2.7 s).
- With the machine loaded and within the control run's turn: 14 CPU processes and the three changed
  tests at once, 10 rounds per batch, two batches, all green.
  - First batch, commit `48ee634` (before the poll test existed); the system load rose from 8 to 30. In
    `query-slots`, the slowest 0.65 s of 5 s ("never exceed", 0.41 s); in `connection-delete`, each
    round with its hooks 4.1 s; in `postgres.test.ts`, the slowest test 2.9 s of 5 s.
  - Second batch, commit `108b584` plus a temporary timer in the `connection-delete` rounds (not kept in
    the code); the load rose from 3 to 36. `query-slots` 220 of 220, the slowest 0.62 s of 5 s ("never
    exceed", 0.54 s; the poll one, 0.47 s); `connection-delete` 300 of 300, the body of each round 2.6 s
    of 5 s and its hook 1.7 s of 30 s (the PR measured 1.14 s of body, with load of 21);
    `postgres.test.ts` 760 of 760, the slowest 2.2 s of 5 s.

**What was checked and holds**

- `SlotOptions.sleep` cannot come from any request: the three product callers (`query-jobs.ts`, and two
  in `query-run.ts`) build the options as an object literal right there, without `sleep`, and the
  default wait is `pause`, as before.
- With the PR's test these go red for the right reason: `pause` not listening to the signal, the default
  wait made with a plain `setTimeout`, the queue not passing the signal to `sleep`, the 1 ms pause made
  with `sleep`, the third slipping in, a lost row not rejoining, and a canceler not giving up its turn.
  With `main`'s, the first three passed: they are new checks.
- `postgres.test.ts`: with a role that cannot be dropped (granted a permission on another database) and
  two other stray ones, the run comes out red with both the PR and `main`; with the PR the other two are
  dropped and the error names the failed one, with `main` all three remain. A clean run leaves no role
  on the server. The isolated-role tests did not change: the PR only touches the final hook. Of the 108
  roles in the list, only one is still alive by the hook (the low-privilege owner): the connections'
  roles are already gone once the test database is dropped.
- `connection-delete.test.ts`: each round's setup moves from the test's deadline (5 s) to the hook's (30
  s). It holds: setup is not what the round tests, and 20 other tests in the same file call `populate()`
  inside their body, under the 5 s deadline. What the round checks is unchanged.
- Codex did not review the PR: it failed for lack of quota in `b47221d`. It left no threads.

The review's minor findings go in the report and the orchestrator turns them into issues.
