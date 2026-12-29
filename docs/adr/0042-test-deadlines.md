# 0042. Test deadlines

Date: 2026-11-18. Status: the builder's proposal, pending review. Maintenance. Everything below is a proposal: nobody asked for a rule on deadlines.

## What happened

Several tests sometimes failed with "Test timed out in 5000ms" on loaded machines and in the
automatic review, and passed alone or on repeating them: that of simultaneous migrations of
`@mixto/db`, that of the work cap of the analyzer of `@mixto/query`, that of saved bytes of
`@mixto/platform` and that of first startup of `apps/web`. They stopped healthy PRs.

Each one was measured alone and with the whole repo running at once (`pnpm test --force`, Mac loaded
with other sessions and several databases in the same Docker). None was a race or a wait without a
deadline:

- **Simultaneous migrations** (it was reproduced here in every full run before the fix).
  Alone, 0.4 s; with the whole repo, from 3.4 to 9 s. The four instances ended less than
  0.2 s apart and the count of migrations was correct: the lock works, the
  first applies and the others find nothing pending. The lock holds per database (it was
  checked: taken in one database, another database takes it without waiting), so each test uses its own.
  The slow part is creating, migrating and deleting test databases with many at once. Turning off
  `synchronous_commit` in the test databases was tried and gave no improvement that can be told apart from the noise
  of the machine (from 3.9 to 9 s depending on the run, with and without), so it is not left.
- **First startup** (`apps/web`, `audit.test.ts`): it creates and migrates a second database inside the
  test. 2.4 s alone; it went over 5 s with the whole repo running.
- **Work cap of the analyzer**: 0.3 to 0.4 s alone, 0.6 to 0.9 s with load here. The failure was not
  reproduced locally. In the automatic review (few cores, all the packages at
  once) the same test took 5.2, 7.6 and 8.1 s, and the whole file 37 s against 2.4 s here:
  it is the shared processor, not this test in particular. It was besides a bigger risk than it
  seemed: its internal cap of 10 s left barely double the margin over the 8.1 s seen.
- **Saved bytes**: 0.4 to 0.9 s alone, up to 1.7 s with load here; 5.5 s in the automatic
  review. The failure was not reproduced locally. Part of the cost was `toEqual` over 3
  million bytes (some 250 ms of processor, against 0 ms with `Buffer.equals`).

## Decision

1. **The global deadline of 5 s is not touched.** A short deadline warns when something hangs; raising it
   for all would cover up those failures.
2. **A test that really needs more time carries its own deadline** (`{ timeout: 30_000 }`
   in the test or in its `describe`) and a short comment with the reason: it creates and migrates its own
   database inside the body, it repeats dozens of logins with password (hash slow on purpose) or it is
   processor work on purpose. The 30 s are the same as the `hookTimeout` of the packages
   with a database. The analyzer's carries 60 s, and its internal cap of 10 s goes to 30 s: that cap looks for
   work that blows up, not measuring the machine.
3. **A test that waits for something without a deadline is fixed at the cause**, with a test that
   demonstrates it, not with more time. None of those of this task was of that type.
4. **`@mixto/db` has its `vitest.config.ts`** with a `hookTimeout` of 30 s, like the other packages
   with a database: creating and deleting a database under load went over Vitest's 10 s (it happened to
   `migration-0005.test.ts`).
5. **The 3 MB comparison** of the file store's suite uses `Buffer.equals`.

## How to find the ones that follow

Running a package with `vitest run --testTimeout=1500` shows the tests that alone go over
1.5 s in the body (the hooks have their own deadline). Those that come out and can get near the
5 s under load receive the same treatment: a deadline of their own and its reason.

## Remaining risk

The analyzer's internal cap (30 s) and the 30 s deadlines are slack, not guarantees: a
machine 50 times slower than that of the automatic review would fail them again.

## Review (2026-11-18)

Another session reviewed the change from scratch, breaking on purpose what each test looks after.

- **The analyzer's 10 s were not the product's cap.** The product's cap is
  `LEX_WORK_LIMIT`: 10 million character reads (ADR 0030), and this change does not touch it.
  The 10 s, now 30 s, are a clock measure inside the test. But the test only
  enclosed the cap between 9.6 and 82 million: it could be raised up to 8 times and only the clock would have
  noticed, and the clock became three times looser. The exact edge was added, without clock:
  2442 characters by 4096 reads (10 002 432) are rejected with `too_complex`. Checked: with
  the cap raised by 1% or 8 times, the previous test passes and the new one fails.
- **What the clock still looks after** is the cost of each read. ADR 0030 says the worst
  accepted case takes less than a second; with 30 s, a regression of up to some 100 times on a
  fast machine would pass. It is left that way: going back to 10 s swaps the failure by deadline for a failure of
  the measure (8.1 s were seen in the automatic review).
- **Simultaneous migrations: it is not a race.** Without the lock, the test fails instantly
  (the `drizzle` schema is created twice), three out of three times; with the lock it passes. A race
  here shows as an error, not as a wait: what went over the deadline was slowness.
- **`Buffer.equals` still sees differences.** With the disk store changed to return
  the last byte altered, or one byte less, the test fails. If it fails, the message says only
  `false`. The type of what it returns is fixed by `FileStore` and the other two comparisons
  of the same block look at it.
- **Deadlines.** The global one of 5 s was not touched: no configuration brings `testTimeout`. It was checked
  that the deadline of a `describe` reaches its tests. No test touched waits for a real clock:
  the attempt limit one uses its own clock.
- `synchronous_commit` does not remain in the code, only in this text.
- The number 0039 was already used by other work in parallel: this ADR goes to 0042 (0040 and 0041
  are also taken).
