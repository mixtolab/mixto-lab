# 0104. The slot queue receives its wait from outside

Date: 2026-11-22. Status: accepted, reviewed (see "Changes from the review", at the end). Fix (N2, minor ones of the review). It touches `apps/web/src/server/query-slots.ts`, which is not in
[the list of sensitive routes](../templates/sensitive-routes.md); the same fix changes a test
of `packages/platform/src/materialization/`, which is, and that is why it carries its own review. It
touches no approved contract (`SlotOptions` is not one of them). It follows
[ADR 0042](0042-test-deadlines.md) and
[ADR 0092](0092-tests-that-do-not-depend-on-machine-speed.md) (which adds what is of this task
in "Changes from the review"). What is marked as a proposal was not asked for.

## What was happening

The queue of `acquireSlot` slept with a function of its own (`pause`) that could not be changed. Two things
were left untested because of that (ADR 0092, "It is only closed in part"):

- Nobody saw that canceling wakes up at once whoever sleeps: without the line that listens to the signal
  the eleven tests passed, because after sleeping the signal is looked at and it exits all the same with
  `cancelled`, up to 250 ms later.
- "With the queue full it answers without waiting" was checked with a spy signal: it passed if nobody
  listened to it, not if nobody slept.
- The tests that saw several handovers (nine in "they never exceed the cap") each waited the
  poll of up to 250 ms: the tightest in the file, and with 60 ms more per statement it went past the deadline.

## Decision

1. **`SlotOptions.sleep` (proposal, not asked for).** A new, optional option: how whoever waits sleeps
   between one poll and the next. By default it is `pause` (now exported), so no caller
   of the product changes. Every wait of the queue goes through there. It is not a new way of configuring the
   queue in production: it is the seam the test uses.
2. **What the test sees with that.**
   - "Canceling wakes up at once": `pause` is tested alone with a fake clock
     (`setTimeout` and `clearTimeout`): the signal is activated and, in one turn of the event loop, the
     wait has already returned and no live timer is left. Without measuring time. Without the line that listens to the
     signal, it goes red for its reason. And the queue passes its signal to the `sleep` it receives: a wait that
     only ends with the signal takes it out of the `cancelled` test; if the queue did not pass it, the
     test says so (it does not sit until the deadline).
   - "Without waiting": whoever is rejected for `queue_full` never calls its `sleep`. It goes red with a
     1 ms pause before the rejection.
   - Handovers without a clock: the test gives each wait a "a place was released" notice (with a count, so
     that none is lost) and in any case the product's poll as backup. The notice only
     hurries; no result depends on it.
3. **The `query-slots` tests do not run against the policy's clock.** The wait of the test
   policy goes from 2 s to a minute; those that look after the wait set their own.
4. **The wait loops end with their test.** `untilWaiting`, `untilBlocked` and the two loops
   with `setTimeout` exit with the signal of Vitest's context or with one of their own (`stop`) that the
   test activates on finishing, whether it fails or not. The queues the test leaves waiting receive that signal.

## What it does not close (it is said)

The "without waiting" test assumes that **every** wait of the queue goes through `sleep`. If someone puts
a plain `setTimeout` before the rejection, the test passes even if the response sleeps (what happens
then is a slow response that no test sees; no data is lost or corrupted).
The small, robust option closes half: every wait _of the queue_ is visible. Closing the other
half asks for a lint rule that forbids `setTimeout` in `query-slots.ts`, or measuring time, which is what
another change removes. It is left for an issue.

## For the tasks that follow

- A queue or share-out that sleeps receives its wait from outside (`sleep`), with the signal as
  second argument, and the test uses it to see whether it sleeps or not, without measuring. No other wait is added
  inside the file with a timer of its own.
- A test's wait loop carries `signal.throwIfAborted()` on each turn; one that leaves something
  waiting (a queue, a connection taken) releases it in a `finally`.
- A fact that arrives by a notice must not be lost: the wait keeps the count of notices it has already seen
  and exits at once if there was one since its last look (the example is in `query-slots.test.ts`,
  `releases`).
- From the review: a race between the fact being waited for and the request still in the queue
  (`Promise.race`) has to say who won. That the request finishes first, even with a place,
  is a failure and not the fact (`whileQueued`, in `query-slots.test.ts`).
- From the review: a cap test does not release the places as soon as it fills up. It waits for the fact that
  those missing looked at the queue with the cap full; otherwise, seeing one place too many depends on luck.
- From the review: what a test looked after by its deadline is lost when the clock is removed. Before
  making a test stop depending on a wait of the product, one has to see whether its deadline was the
  only thing that looked at that wait, and leave it a test of its own (here, how long the queue asks to sleep).
- From the review: the signal Vitest gives each test is only activated when the test ends
  by its deadline, not when a check fails. What the test leaves waiting is released in a
  `finally` (its own signal, `stop`), not only with that signal.

## Changes from the review

A review of its own (2026-11-22), in another session and from scratch, with the review method: for each changed test, what it looks after was broken on purpose, with the PR's test and with `main`'s.
A change to the product that `main`'s sees and the PR's does not is a loosened check.
Four came out, all four serious and of maintenance (they are of the tests: they lose no data and open
no access), and they were fixed in `query-slots.test.ts`. The product did not change in the review. The rest
holds.

**1. "With the queue full… without waiting": it looked only at the `sleep` the queue receives**

- The PR's test stopped passing a signal to whoever is going to be rejected and moved to looking only that it did not
  call its `sleep`. But `pause` is still at hand inside `query-slots.ts`: with a 1 ms pause
  made with it plainly before the rejection (`await pause(1, signal)` before
  `throw busy("queue_full")`), the PR's test passed (21 of 21) and `main`'s went red (the
  spy signal was listened to once). The PR tested that pause only with `sleep`.
- Now the test asks for both things: that it does not call the `sleep` it received and does not listen to its
  signal. It goes red with the pause made with `pause` and with the one made with `sleep`.
- **It stays open, as this ADR already said:** a plain `setTimeout` before the rejection is not seen (not
  with `main`'s test, nor with the PR's, nor with this one).

**2. "Whoever lost their row…": the race took as good that it received a place**

- To see the queue's error instead of the deadline, the PR changed
  `await untilWaiting(…)` to `Promise.race([untilWaiting(…), waiting])`. That race is also
  met if the request **receives a place**, and the test went on: it released the running place and at
  the end saw a single `running`, the same as in the good case. With the share-out changed so that whoever
  brings a turn that is no longer there takes a place without looking at the cap, the PR's test passed (2 of 2) and
  `main`'s went red (2 of 2, by deadline: it never returned to the queue).
- Now the race goes through `whileQueued`: if the request finishes before the fact, with an error or with
  a place, the test fails and says which of the two. Besides, it is checked that, before releasing, there is
  one running and one waiting. The other two races of the file ("cancelled" and "the wait by
  default") use the same helper; those already went red by what they check afterwards.

**3. "They never exceed the cap": seeing one place too many depended on luck**

- Each request released its place as soon as the cap filled. To see one cap too many, someone has
  to arrive or look at the queue just with the cap full, and that was decided by the poll and the number of
  requests. Going from 12 requests with a poll to 8 with notices (which wake those waiting
  once a place has already been released), that look became less likely. With the cap raised by one:

  | Where the cap is raised                    | `main`'s test | The PR's test |
  | ------------------------------------------ | ------------- | ------------- |
  | On both paths                              | red 10 of 10  | red 7 of 10   |
  | Only on receiving the place from the queue | red 10 of 14  | red 5 of 14   |
  | Only on arriving                           | red 14 of 14  | red 12 of 14  |

  The PR said "4 of 3, 3 of 3 runs". Without the connection's lock both always went red
  (12 of 12).

- Now it is a fact. Each time the cap fills, nobody releases their place until all those
  missing are in the queue (they arrived with the cap full) and each one looked at the queue again with the cap
  full (renewed its turn; the step that renews runs under the lock, after the one that filled the
  cap). Then a single place is released: the first of the queue receives it, the cap fills
  again with that handover inside and those left look at it full again. The test checks at the
  end that the full cap was looked at both times. With the three mutants it goes red 10 of 10, by its
  check ("4 of 3"); without the lock, 40 of 40 (`main`'s, also 40 of 40).
- **Decision: five requests, not eight.** Three take a place and two wait; they are enough because no
  look is left to luck. Each look is a step under the connection's lock, and with a slow
  database that is the cost. Measured with 120 ms more per statement, waiting for all to look and
  releasing the three places at once (the first version of this fix): with eight requests it went past
  the deadline three of three times; with six, one of three; with five it passed all three. The final version
  (five, and a single place released for each full cap) is in the measurements below.

**4. How often the queue polls: a deadline looked after it and stopped looking after it**

- With the poll ten times more spaced (up to 2.5 s between one look and the next, instead of 250 ms), `main`'s
  test went red 2 of 5 times: "they never exceed the cap" went past the deadline, because its
  handovers waited for that poll. The PR's passed 5 of 5: its handovers leave by notices, which is precisely
  what makes it not depend on the poll. It is the weakest of the four: a deadline looked after it, without
  meaning to and not always. But on that poll depends how long whoever waits takes to receive the place
  that was released and how often they renew their turn, and after the PR nobody looked at it.
- Now there is a test that looks at it as a fact, without a clock, with the same seam of this ADR: the
  wait the queue receives notes how long it asked to sleep and returns at once, and each request has
  to be between 25 and 250 ms (ADR 0034). It goes red with the spaced poll ("800 is not less than or equal
  to 250") and also with a poll without pause, which neither `main`'s test nor the PR's saw.

**Measurements of the review** (on the same 12-core machine)

- Alone, on the final state: the file, 22 of 22; "they never exceed the cap" takes 0.03 to
  0.06 s (the PR's, 0.085 s).
- With a slow database (a trigger with `pg_sleep` per statement on `query_slot`, three runs
  each time), on the final state: with 120 ms all 22 pass and the slowest is "never exceed", from 3.0
  to 3.6 s of 5 s; with 60 ms, from 1.6 to 1.8 s. The PR's test, measured the same, passes with 120 ms but
  takes from 3.8 to 4.7 s (the PR said 2.7 s).
- With the machine loaded and inside the turn of the control: 14 CPU processes and the three changed
  tests at once, 10 rounds per batch, two batches, all green.
  - First batch, commit `48ee634` (without the poll test, which was not there yet); the system
    load rose from 8 to 30. In `query-slots`, the slowest 0.65 s of 5 s ("never exceed",
    0.41 s); in `connection-delete`, each round with its hooks 4.1 s; in `postgres.test.ts`, the
    slowest test 2.9 s of 5 s.
  - Second batch, commit `108b584` plus a temporary stopwatch in the rounds of
    `connection-delete` (it did not stay in the code); the load rose from 3 to 36. `query-slots` 220 of
    220, the slowest 0.62 s of 5 s ("never exceed", 0.54 s; the poll one, 0.47 s);
    `connection-delete` 300 of 300, the body of each round 2.6 s of 5 s and its hook 1.7 s of 30 s
    (the PR measured 1.14 s of body, with load of 21); `postgres.test.ts` 760 of 760, the slowest
    2.2 s of 5 s.

**What was checked and holds**

- `SlotOptions.sleep` does not arrive from any request: the three callers of the product
  (`query-jobs.ts`, and two in `query-run.ts`) build the options with an object written right there, without
  `sleep`, and by default the wait is `pause`, the usual one.
- They go red for their reason, with the PR's test: `pause` without listening to the signal, the wait by
  default made with a plain `setTimeout`, the queue that does not pass the signal to `sleep`, the 1 ms
  pause made with `sleep`, the third that slips in, whoever lost their row and does not come back, and whoever cancels
  and does not leave their turn. With `main`'s, the first three passed: they are new checks.
- `postgres.test.ts`: with a role that cannot be deleted (it was given a permission on another database) and
  another two loose ones, the run comes out red with the PR and with `main`; with the PR the other
  two are deleted and the error names the one that failed, with `main` the three remain. A clean run leaves
  no role on the server. The isolated-role tests did not change: the PR only touches the final
  hook. Of the 108 roles of the list, only one reaches the hook alive (the owner with little reach):
  those of the connections are already gone when deleting the test database.
- `connection-delete.test.ts`: the setup of each round moves from the test's deadline (5 s) to the
  hook's (30 s). It holds: the setup is not what the round looks after, and another 20 tests of the same
  file call `populate()` inside their body, with the 5 s deadline. What the round
  checks did not change.
- Codex did not review the PR: it failed for lack of quota in `b47221d`. It left no threads.

The minor ones of the review go in the report and the orchestrator turns them into issues.
