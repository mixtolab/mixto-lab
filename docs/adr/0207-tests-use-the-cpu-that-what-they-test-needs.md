# 0207. Tests spend the CPU that what they test needs

Phase and task: Part

Date: 2026-11-29. Status: accepted. Extends ADR 0096 ("Tests").

## What was happening

Two test files of `apps/web` went past vitest's deadline of 5 s with the machine loaded, already
for the third time on 29-Nov: `src/server/auth/password-reset.test.ts` (up to 11 tests in one
run) and `src/server/page-review-pool.test.ts` (two tests). Measured inside the turn:

- **`password-reset.test.ts`**: its 44 tests added up to 38 s without load, 52 s with the suite alongside and
  57 s with one burner per core (the slowest, 2.6 s, 3.5 s and 4.0 s). With the same code and the
  small cost of the hash, 1.0 s, 1.4 s and 2.4 s: more than 95% of the time was scrypt with the cost of the
  app (about 280 ms per transformation without load, 128 MiB). Each
  new person and each sign-in transform once, and the tests of "using the link" create two or
  three people and sign in several times. It was not waiting on the database or on the attempt brake.
- **`page-review-pool.test.ts`**: starting a thread with the TypeScript loader costs about 150 ms
  without load and 300 ms with one burner per core; it is not the cause. What costs is the page of the
  test: 60 heavy widgets, which are checked in 1.6 s without load and 3.4 s with one burner per core,
  and the test of yielding the thread checks that page and another. More load than that and it goes past the 5 s.

In both cases the test does not measure times: it looks at the order of things or what is left in the database.
The time came from the size of the work, which was not needed for what they test.

## Decision

1. **A test spends the CPU that what it tests needs, no more.** If it looks at order, state or the
   database, the work it does on the way is the minimum that shows it. Deadlines are not raised to
   cover work the test does not need.
2. **The app's cost in the hash is tested by the files that look at it**: `password-hash.test.ts` and
   `password-storage.test.ts`, the latter also on creating, changing and resetting with a
   link. The other files that create accounts or sign in put the small cost with the `vi.mock` of
   `testing/cheap-password-hash.ts`, as those that count attempts already did (ADR 0096). It replaces
   the rule of ADR 0096 "everything else uses the real cost". The app code does not change: the cost
   is still `SCRYPT_COST`, and what is for testing only exists in the test files.
3. `password-reset.test.ts` moves to the small cost, and stops using `better-auth/crypto` to build a
   hash (ADR 0096, "For the tasks that follow").
4. `page-review-pool.test.ts` checks a page of 6 heavy widgets instead of 60. Each one is still
   the same (11 shapes over 400 columns). What "while it checks, the process
   keeps serving" and "a long check yields the thread to it" test does not depend on how many there are as long as they are
   at least three, more than those of the broken page of the same test (2); the test demands it.

5. **Each place that transforms or writes a password is walked with the app's cost, and the
   list comes from the code**. The common point is `hashPassword` of `password-hash.ts`, the only thing
   that builds the hash that is saved. `testing/password-writers.ts` reads `src` and finds who
   calls it and each write of `account.password` (`update(account).set({ password })` or
   `insert(account).values({ password })`; a transformation can end in two writes,
   as on resetting). It does not use function names: the place is the file and the line.
   `password-storage.test.ts` observes without replacing (`hashPassword` passes to the app's and
   `update`/`insert` of drizzle are still the same) from which line of the app each one
   was called, and its last block demands having gone through all of them. A new path gives red there until
   its case is added. `password-writes.guard.test.ts` takes care of what the reader assumes: that nobody else
   transforms (scrypt, `createPasswordHasher`, `better-auth/crypto`), that there are no writes by hand
   in SQL or in the packages, that the `account` table is not used under another name, that of better-auth
   only what does not write passwords is called, that the app imports nothing from `testing/`, and that
   `password-storage` is still without the small cost.
   The test that runs was chosen and not a list written by hand: the list would fall behind, and reading
   the code alone does not say whether a test really went through that place.

   **What the reader does not see is forbidden, it is not attempted to be read**.
   `forbiddenPasswordForms` in `testing/password-writers.ts` gives red, in the app and in the packages,
   with each of these forms:
   - `update(account)`/`insert(account)` that does not continue with `.set(`/`.values(` in the same chain
     (`const q = tx.update(account); q.set(…)`);
   - a `.set(`/`.values(` over `account` whose object is not in sight: without `{` (a variable,
     a ternary, a list), with `...`, or with a quoted or computed key
     (`{ "password": x }`, `{ [columna]: x }`);
   - `onConflictDoUpdate` over `account`: its `set` writes without going through `.set(`;
   - SQL by hand: a `sql` template that names `account` and `password`, or any string that says
     `update … account` (also `public.account` or `"account"`), `insert into … account` or
     `set … password =` (also as a second column);
   - the `internalAdapter` of better-auth outside its list (`INTERNAL_ADAPTER_USES`: today
     `start-session.ts` with `findUserById`, `createSession` and `findSession`), and the password
     function of the library (`ctx.context.password`, `password.hash(`, `auth.$context`).

   Why forbid and not read: each form the reader learned to read opens the next one (a
   `...cambios` built in another file, a string split across functions, SQL with computed
   columns). Following them to the end is writing a TypeScript analyzer, and even so it would not
   know what is in a variable. Today the app uses none of these forms over `account`
   (measured: zero in 355 files of the app and 448 of the packages), so forbidding them costs
   nothing and leaves the reader with the only thing it knows how to see. Whoever needs one of them changes this rule
   here, with its test. Each prohibition has its example in `password-writes.guard.test.ts`, which
   demands that the example, alone, give red; and what the reader does see passes.

6. **The real cost goes only where the cost is tested, and a piece that always runs watches over it**. `testing/real-cost-watch.ts` goes in `setupFiles` of `apps/web`. It counts each call to
   `scrypt` or `scryptSync` with work of the app's cost, looking at scrypt itself and not at
   `password-hash.ts`. That way it replaces nothing, and a file that loads real copies of the module keeps
   testing the same. On finishing each file,
   if it transformed with the app's cost and is not in `testing/real-cost.ts`, the file fails and
   says what to do. Today the list has three files, each with its why:
   - `password-hash.test.ts`, which tests the cost;
   - `password-storage.test.ts`, which tests that each place that saves uses the app's cost (point
     5);
   - `password-queue-copies.test.ts`, which loads two real copies of the module with
     `vi.resetModules`, where a `vi.mock` would replace what it tests.

   What writes passwords is covered in `password-storage` (point 5). The rest goes with the small
   cost, however each file builds it (`withCheapCost`, or `CHEAP_COST` in `password-queue`): what
   counts is what runs, and `real-cost-watch` sees that. Tested with a file that transformed
   once without the list: it failed with the warning.

   How the watchman itself is taken care of:
   - **The threshold is measured against `SCRYPT_COST`, not against the small cost**: it counts the call that
     does at least half the work of the app (`isRealCostWork`, in `testing/real-cost.ts`).
     Raising the small cost does not turn it off. Half because every operation with the app's cost has
     such a call: transforming is one with all the work, and comparing does today's in one or
     two (what is saved and the padding), and of two that add up to the total one is at least half. With the
     old format they are 1/4 and 3/4. Comparing an old hash with the small cost (1/4 of today's) no longer
     counts: it is the cost of what is saved, not that of the app.
   - To read `SCRYPT_COST` without loading `password-hash.ts`, the cost lives in `password-cost.ts`,
     which imports nothing, and `password-hash.ts` exports it again. A module loaded by the
     startup of the tests stays saved, and the `vi.mock` of the small cost would no longer replace it.
   - **Nothing leaves it mute without giving red**: `password-hash.test.ts` transforms and compares with the cost
     of the app and demands that the counter go up, with `scrypt` and with `scryptSync`, and that the small cost
     stay below the threshold. If `password-hash.ts` left scrypt of `node:crypto` for something else, that
     test fails.
   - **It goes first in `setupFiles`**, before the startup of the connections gate. Vitest runs
     the `afterAll` of the startups backwards and stops running those that follow as soon as one throws:
     first in the list, the watchman's runs at the end, and even if it fails the gate has already released its
     reserve and given its report. The guard demands that order.
   - The counter is set to zero at the very top of `real-cost-watch.ts`, which runs before loading
     each file, and not in a `beforeAll`: that way it also counts what is transformed on loading it.

   `src/ops/reset-link.test.ts` moves to the small cost. It transformed 14 times in the process of the
   test, on creating people and on resetting; the command, in the child process, does not transform. It did not
   look at the cost or the format of what is saved: `password-storage` tests that (block 2). Its
   15 tests added up to 4.6 to 5.0 s without load and 5.7 to 6.0 s with 8 burners; now 0.5 s and
   1.0 to 1.2 s (3 runs of each).

## What it does not cover

- The prohibitions of point 5 read the text: they do not see `account` passed through another variable
  (`const t = account`) or taken out of an object (`schema.account`). What they do take care of is that the
  name not change with `as`. Nor do they look outside `src` or the packages (`scripts/`,
  `deploy/`), which today write no passwords.
- `real-cost-watch` does not see a child process. Today the children launched in the tests do not
  transform (`reset-link`) or check a hash saved with the small cost
  (`session-cap-processes`).
- `oidc.test.ts` › «confirmar dos veces a la vez deja un solo enlace» failed by 5 s in the control, with load 11. It is not the cost of the hash: the file already used the small one, and the test takes
  23 ms without load and 62 to 77 ms with 8 burners (3 runs of each). Three sign-ins at once
  of the same person wait for each other (ADR 0112), and with the suite alongside something leaves them
  waiting more than 5 s. It stays in another change.
- The other tests another change names (`query-cache-stale`, `redis.test.ts` and the rest) were not
  looked at here.
