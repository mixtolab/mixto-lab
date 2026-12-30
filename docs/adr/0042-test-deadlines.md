# 0042. Test deadlines

Phase and task: Maintenance

Date: 2026-11-18. Status: the builder's proposal, pending review. Maintenance. Everything below is a
proposal: nobody asked for a rule on timeouts.

## What happened

Several tests sometimes failed with "Test timed out in 5000ms" on loaded machines and in the automated
review, and passed when run alone or repeated: the concurrent migrations one in `@mixto/db`, the
parser's work cap one in `@mixto/query`, the saved bytes one in `@mixto/platform` and the first-start
one in `apps/web`. They blocked healthy PRs.

Each was measured alone and with the whole repo running at once (`pnpm test --force`, on a Mac loaded
with other sessions and several databases in the same Docker). None was a race or a wait without a
timeout:

- **Concurrent migrations** (reproduced here on every full run before the fix). Alone, 0.4 s; with the
  whole repo, 3.4 to 9 s. The four instances finished less than 0.2 s apart and the migration count was
  correct: the lock works, the first applies them and the others find nothing pending. The lock is per
  database (checked: held in one database, another database takes it without waiting), so each test uses
  its own. The slow part is creating, migrating and dropping test databases many at once. Turning off
  `synchronous_commit` in the test databases was tried and gave no improvement distinguishable from the
  machine's noise (3.9 to 9 s depending on the run, with and without), so it was not kept.
- **First start** (`apps/web`, `audit.test.ts`): it creates and migrates a second database inside the
  test. 2.4 s alone; it went over 5 s with the whole repo running.
- **The parser's work cap**: 0.3 to 0.4 s alone, 0.6 to 0.9 s under load here. The failure was not
  reproduced locally. In the automated review (few cores, all packages at once) the same test took 5.2,
  7.6 and 8.1 s, and the whole file 37 s versus 2.4 s here: it is the shared processor, not this test in
  particular. It was also a bigger risk than it looked: its internal 10 s cap left barely twice the
  margin over the 8.1 s observed.
- **Saved bytes**: 0.4 to 0.9 s alone, up to 1.7 s under load here; 5.5 s in the automated review. The
  failure was not reproduced locally. Part of the cost was `toEqual` over 3 million bytes (some 250 ms
  of CPU, against 0 ms with `Buffer.equals`).

## Decision

1. **The global 5 s timeout is not touched.** A short timeout warns when something hangs; raising it for
   everything would hide those failures.
2. **A test that really needs more time carries its own timeout** (`{ timeout: 30_000 }` on the test or
   its `describe`) and a short comment with the reason: it creates and migrates its own database inside
   the body, it repeats dozens of password logins (a deliberately slow hash) or it is deliberately
   CPU-bound. The 30 s are the same as the `hookTimeout` of the packages with a database. The parser's
   one carries 60 s, and its internal cap goes from 10 s to 30 s: that cap looks for runaway work, not
   for measuring the machine.
3. **A test that waits for something without a timeout is fixed at the cause**, with a test that
   demonstrates it, not with more time. None in this task was of that kind.
4. **`@mixto/db` has its own `vitest.config.ts`** with a `hookTimeout` of 30 s, like the other packages
   with a database: creating and dropping a database under load went over Vitest's 10 s (it happened to
   `migration-0005.test.ts`).
5. **The 3 MB comparison** in the file store suite uses `Buffer.equals`.

## How to find the ones that follow

Running a package with `vitest run --testTimeout=1500` shows the tests whose body alone takes more than
1.5 s (hooks have their own timeout). Those that show up and can come near 5 s under load get the same
treatment: their own timeout and the reason for it.

## Remaining risk

The parser's internal cap (30 s) and the 30 s timeouts are slack, not guarantees: a machine 50 times
slower than the automated review's would make them fail again.

## Review (2026-11-18)

Another session reviewed the change from scratch, deliberately breaking what each test guards.

- **The parser's 10 s were not the product's cap.** The product's cap is `LEX_WORK_LIMIT`: 10 million
  character reads (ADR 0030), and this change does not touch it. The 10 s, now 30 s, are a clock
  measurement inside the test. But the test only pinned the cap between 9.6 and 82 million: it could be
  raised up to 8 times and only the clock would have noticed, and the clock became three times looser.
  The exact edge was added, without a clock: 2442 characters times 4096 reads (10 002 432) are rejected
  with `too_complex`. Checked: with the cap raised by 1% or 8 times, the previous test passes and the
  new one fails.
- **What the clock still guards** is the cost of each read. ADR 0030 says the worst accepted case takes
  less than a second; with 30 s, a regression of up to some 100 times would pass on a fast machine. It
  is left that way: going back to 10 s trades a timeout failure for a failure of the measurement (8.1 s
  were seen in the automated review).
- **Concurrent migrations: it is not a race.** Without the lock, the test fails instantly (the `drizzle`
  schema is created twice), three times out of three; with the lock it passes. A race here shows up as
  an error, not as a wait: what went over the timeout was slowness.
- **`Buffer.equals` still sees differences.** With the disk store changed to return the last byte
  altered, or one byte less, the test fails. When it fails, the message only says `false`. The type of
  what it returns is fixed by `FileStore`, and the other two comparisons in the same block check it.
- **Timeouts.** The global 5 s was not touched: no configuration sets a `testTimeout`. Checked that a
  `describe` timeout reaches its tests. No test that was touched waits on a real clock: the attempt
  limit one uses its own clock.
- `synchronous_commit` does not remain in the code, only in this text.
- Number 0039 was already used by other parallel work: this ADR goes to 0042 (0040 and 0041 are also
  taken).
