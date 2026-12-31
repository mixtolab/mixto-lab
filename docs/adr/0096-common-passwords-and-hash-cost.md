# 0096. Common passwords and hash cost

Phase and task: F1

Date: 2026-11-21. Status: accepted, reviewed (see "Changes from the review", at the end); one point replaced by ADR 0207. Fix (level N4), which comes from the
security walkthrough (`SA-04` in the internal log). It changes a point of
[ADR 0007](0007-authentication.md) (how the password is saved) and one of
[ADR 0020](0020-password-recovery.md) (the rule for the new password). It touches
`apps/web/src/server/auth/`, which is a sensitive route. Anything marked as a proposal was not requested.

## Context

Until now a new password only had to be 12 to 128 characters long: `password123456` or `mixto12345678`
were accepted without complaint. And the library transformed it with scrypt N = 16384, r = 16, p = 1,
below what OWASP asks, without saving those parameters next to the result. So when the cost was raised
there would be no way of knowing what each hash had been made with.

A password can be set through four paths: the first startup, the invitation, the account screen and the
reset link. The console is not a separate path, because it generates a link used on the same reset
screen. The library's own routes are not published ([ADR 0007](0007-authentication.md)); the app only
calls `getSession`, `signInEmail` and `signOut`, so no other path sets a password.

## Decision

### The list of common ones

- **Source.** `Passwords/Common-Credentials/xato-net-10-million-passwords-1000000.txt` from SecLists
  (Daniel Miessler), pinned at commit `64e7d0b910015fa4e8dffa9fed7aba7d73e4673d` and at SHA-256
  `424a3e03a17df0a2bc2b3ca749d81b04e79d59cb7aeec8876a5a3f308d0caf51`. SecLists uses the MIT license; its
  full notice goes in the header of the generated file. The data come from the ten million passwords
  Mark Burnett published in 2015 and released into the public domain ("I am releasing to the public
  domain", in his article of the time). The list is ordered from the most used to the least used.
- **Two lists of 10,000 each**, in `apps/web/src/server/auth/common-passwords.ts`:
  - `WHOLE` holds the 10,000 most used that are 12 to 128 characters long, which are rejected as they
    are. ASVS (`V6.2.4`) requires at least the 3,000 most used.
  - `CORE` holds the 10,000 most used of any length that begin and end with a letter. A password is
    rejected if its core, after stripping leading and trailing numbers and symbols, is one of them:
    `Password123456!`, `2026superman!!`, `!!iloveyou2026`. It is a proposal: the plan asked for "the
    common ones", but `password123456`, the walkthrough's example, is not in the source.
- **Fingerprints are stored, not text.** Each entry carries the first 64 bits, in hex, of the SHA-256 of
  the password written in its comparison form. The source contains brands, people's names and swear
  words that cannot be written into the repo (`check:agnostic` would catch them, and rightly). With 64
  bits and 20,000 entries, the chance of any password colliding with a fingerprint is one in 10¹⁵. Such
  a collision would only cause another password to be requested.
- **The comparison form** applies NFKD, removes combining marks (accents) and lowercases everything, so
  `Contraseña` and `contrasena` count as the same. The generator and the app apply it identically,
  because both call `comparisonKey` in `password-words.ts`.
- **How it is built.** `generate-common-passwords.ts` is run by hand with the source downloaded
  separately (the instructions are in its header). If the SHA-256 does not match, it writes nothing, and
  with the same source the result comes out the same byte for byte. The list travels with the app and
  nothing is consulted on the internet. It adds about 320 kB of code. The set is built the first time a
  password is validated and stays in memory: about 3 MB and 30 ms, measured.

### The installation's words

Proposal: the issue asked whether it was worth it. Alongside the list, context-specific words are
checked:

- the whole email, what goes before the @ and each of its parts;
- the email's domain without its ending (`empresa` from `empresa.com`) and its parts;
- the person's name and each of its parts;
- the product's name (`mixto`).

They are removed from the password, longest first, and it is rejected if what remains is shorter than 12
or is common. So `LuciaFerrada-1985` or `mixto12345678` do not pass, but
`lucía camina al cerro cada domingo` does.

Words of fewer than 4 letters do not count, nor does the domain ending (`com`, `org`, `cl`). Since they
are also removed from inside other words, with 3 letters "ana" was stripped out of "mañana" and "com"
out of "como", and genuine passphrases like `como comer compota` or `mañana anaranjada` were rejected.
The domain ending is shared by everyone, not personal.

It is checked in the four paths. On password reset, the name and email come from the person the link
belongs to.

The names of the spaces and the installation's domain are not checked for now: they are configuration
data, they change, and a person can belong to several spaces. It remains open.

### The message

Each reason has its key in `forms.errors`: `passwordShort`, `tooLong`, `passwordCommon` and
`passwordContext`, in es and en. The actions translate it with `passwordErrorKey`. They go in
`forms.errors` rather than a new block because `Field` reads flat keys from there, as with
`passwordShort`.

### The algorithm and its cost

- **scrypt with N = 2¹⁷ (131072), r = 8, p = 1**, the minimum OWASP currently recommends for scrypt. It
  uses a random 16-byte salt, gives a 32-byte result, compares with `timingSafeEqual` and applies NFKC
  as before.
- **Why not Argon2id.** OWASP puts it first, but Node only brings `crypto.argon2` since 24.7. The image
  uses 24.22.3, which does have it, but `engines` accepts from 24.0. Using it would force raising that
  minimum or adding a native dependency, both separate decisions. scrypt has always been part of
  `node:crypto`, and OWASP accepts it at this cost. The format below allows moving to Argon2id later
  without a migration.
- **The cost is paid on each attempt.** Each attempt needs 128 MiB and about 300 to 400 ms of a core, an
  attacker's attempts included. Measured on the development Mac with load 51: 378 ms to make a hash and
  309 ms to compare. Since the review there are 2 turns per process (`PASSWORD_TURNS`): there are never
  more than 2 at once (256 MiB) and the rest queue in arrival order. The small size, 2 GB
  (`docs/size-targets.md`), copes with them.

### How the parameters are stored

- **PHC format**, in the same field `account.password`: `$scrypt$ln=17,r=8,p=1$<sal>$<resultado>`, with
  unpadded base64. That prefix acts as the data's schema version. When verifying, the parameters are
  read from the stored value, not from the constant, so raising the cost later requires no migration.
- **The previous format** (`<sal hex 32>:<resultado hex 128>`) is still read with its fixed parameters
  (N = 16384, r = 16, p = 1, 64 bytes, the salt as text). It is tested with hard-coded vectors and one
  freshly produced by the library.
- **The conversion is the rehash on signing in.** `needsRehash` returns true for anything not in today's
  format and cost. After a successful sign-in, `signIn` hashes again with today's cost and saves with an
  UPDATE that only writes if the stored value is still the text that was verified. If something else is
  there by then, such as a password change or another sign-in's rehash, nothing is overwritten. If the
  rehash fails, `auth.password_rehash_failed` stays in the log and the person still gets in; it is
  retried next time. There is no migration: no old hash stops working, and each is converted when its
  owner signs in.
- **Parameters with a cap.** Stored values are only accepted with ln from 10 to 22, r from 1 to 32 and p
  from 1 to 16, and with work (N·r·p) of up to 8 times today's, which means at most 1 GiB of memory. So
  ln = 22 with r = 32, which is within the ranges but would need 16 GiB, is not evaluated. If it exceeds
  the cap, it is not hashed with those parameters: the cost of one of today's comparisons is spent and
  the result is false. The cap rises along with `SCRYPT_COST`.

### What does not change

- **Constant time (`SA-05`).** Every comparison does the work (N·r·p) of one of today's, whatever is
  stored. After comparing, whatever the stored one fell short by is made up with another hash, which is
  discarded: with today's N and p and a smaller r. The old format does a quarter, so it is topped up
  with r = 6 of 8; a current-format value stored at a lower cost, with what it lacks. Something that is
  not a hash spends one current hash and returns false. The library already hashed the password when the
  email did not exist or the account had no password, and now does so with the same function. So
  response time does not reveal whether the account exists or which format it has stored.
  - The two hashes run one after the other, not concurrently, within the same turn (`createTurns` in
    `password-hash.ts`). Each hash or comparison takes a turn and holds it until finished; there are 2
    per process and the rest queue. So each comparison occupies a single thread, does the same work, and
    nothing else gets between the two steps (see "Changes from the review").
  - A difference of 3 to 6 ms out of some 200 remains (1.5 to 3 %): the cost of starting the second
    hash. With another stored format there is no way to do it in one. It accumulates for each comparison
    queued on a turn: with the 10 concurrent ones the per-email limit allows, the last one returns at
    1,035 ms against a current hash, 1,042 ms against an old one and 1,051 ms against one with ln = 15.
  - r is rounded up: less work than today's is never done. If the difference does not divide exactly, up
    to one eighth extra is done.
  - scrypt only accepts N lower than 2^(16·r). If so little is missing that r comes out as 1 and today's
    N does not fit, the filler halves N and doubles r, which is the same work: it never throws on
    account of its parameters.
  - Values stored with more work than today's (up to the 8x cap) take longer and are not equalized: only
    a version with higher cost produces them, and they are redone at sign-in.
- **Races.** If the stored password changed between the start and end of signing in, `signIn` checks
  again against what is there now. If it no longer matches, it deletes the just-created session and
  answers as for a wrong password. On the account screen, if the stored value changed because of a
  rehash of the same password, the change is retried (up to 3 times); if it really changed, it still
  answers `changed_meanwhile`. Each case has its test in `password-storage.test.ts`, with row locks and
  without deadlines.

### Tests

`password-hash.test.ts`, `password-rules.test.ts` and `password-storage.test.ts` use the real cost.
`auth.test.ts`, `account.test.ts` and `oidc.test.ts` do dozens of consecutive sign-ins to count attempts
and interleave sessions, so they replace `./password-hash` with the same code with N = 2¹⁰
(`testing/cheap-password-hash.ts`). With the real cost in all, the tests of `src/server/auth` went from
17.6 s to 70 s, and the slowest took 8.85 s against a 30 s deadline: little margin on a loaded machine.
No deadline changed. Since the review, `sign-in-cost.test.ts` also uses the small cost: it counts which
path each sign-in takes, not how much work it does.

## What it assumes, and what happens if it fails

- **It assumes nobody rolls back to an earlier version without its backup.** An earlier version cannot
  read the new format. If only the code is rolled back, anyone who already signed in with the new
  version cannot get in with the old one. Nothing is lost: the hash is still in the database and the new
  version reads it again. The console reset link exists for that case. It is what [ADR
0019](0019-restore.md) already requires: rolling back means restoring the backup taken before
  updating.
- **It assumes that the machine has memory for 2 attempts at once** (256 MiB; they were 4 and 512 MiB
  before the review). If it does not, one of two things happens: `scrypt` fails and that sign-in returns
  an error, or the system kills the process and the container restarts it. In both cases nothing is left
  half written, because the hash is computed before opening the transaction and the rehash writes in a
  single UPDATE. `maxmem` is set explicitly so that Node does not cut an attempt short, since its
  default cap is 32 MiB.
- **It assumes the source does not change at its commit.** If it does, the generator refuses to write.
- **It assumes that libuv has at least 2 threads** (it brings 4 from the factory, and nothing in the
  repo or in the image changes `UV_THREADPOOL_SIZE`). With a single thread, the two turns share it and
  the second step of a comparison waits for the other: measured, 396 ms against 198 ms. There timing
  again reveals what was stored. Nothing is lost, and sign-in keeps working.

## What it costs

- Signing in takes some 300 to 400 ms, and each attempt takes 128 MiB for a moment.
- With 2 turns, the process hashes or compares some 10 passwords per second (120 at once take 12 s; with
  4 threads they took 6.4 s). Waiters occupy no threads or memory.
- A short phrase containing a name of 4 letters or more inside another word may be rejected
  (`demora morada` for someone with the surname Mora). The message says so, and adding words is enough.
- The first validation of a password in each process builds the set (some 30 ms).
- Tests that use the real cost take longer. The numbers, with the machine's load, are in
  the log.

## What remains open

- The names of the spaces and the installation's domain as installation words.
- Checking against online breach data (`V6.2.12`, for example with k-anonymity). It requires reaching
  the internet, so it is a team decision.
- A rule for repeated characters or sequences (`aaaaaaaaaaaa`): today they pass if they are not on the
  list.
- Moving to Argon2id when `crypto.argon2` is stable in the Node version the repo requires. The rehash
  already allows it.
- The MIT license notice in the image, with the rest of the notices.

## For the tasks that follow

- Passwords are hashed and compared only with `password-hash.ts`, never with `better-auth/crypto`. Tests
  that count attempts set the cheap cost with `testing/cheap-password-hash.ts`'s `vi.mock`, and
  everything else uses the real cost. (Replaced by [ADR
0207](0207-tests-use-the-cpu-that-what-they-test-needs.md): only the files that check the real cost
  use it.)
- A new path that sets a password calls `assertPasswordAllowed(password, { email, name })`
  and shows the reason with `passwordErrorKey`.
- To raise the cost it is enough to change `SCRYPT_COST`: old hashes still work, are topped up to
  today's work when compared and are rehashed automatically. To change algorithm, add its PHC format to
  `verifyPassword` and `needsRehash`, with a test that old hashes still work and that comparing them
  does today's work (`password-hash.test.ts`, "toda comparación hace el trabajo de una de hoy").
- To change the list, run the generator with the new source pinned in `SOURCE` (commit and SHA-256), and
  record the change here.

## Changes from the review

A review of its own (2026-11-22), in another session and from scratch. The whole diff was read, every
path that writes a password was searched, each piece was broken on purpose (21 changes, one at a time)
and it was measured with the real cost. One serious finding came out, maintenance-level, and it was
fixed with tests. The rest holds; the minor findings go to the review's issue.

The figures are from the development Mac (12 cores, load from 3 to 6), with the real `hashPassword` and
`verifyPassword`, interleaving the forms and inside the turn of the local control. "Probe" is a single
comparison against the stored value indicated.

**1. The constant time was a patch (`SA-05`)**

The PR said comparing an old hash costs the same as comparing a current one, and that raising the cost
only requires changing the constant. Three things did not hold:

- **The old format's filler ran concurrently with the comparison**: 1.25 times the work, on two threads.
  It took the same time only with a free thread, which is what CLAUDE.md calls a patch (it works as long
  as two things do not happen at once).
  - With the 4 threads free, 191 ms for both.
  - With a single thread (`UV_THREADPOOL_SIZE=1`), 237 ms the old one against 192 ms today's.
  - 120 comparisons at once: 8.3 s against old hashes and 6.4 s against today's. An attacker fills the
    threads with their own burst, and the difference tells them which emails have an account not yet
    rehashed.
- **A current-format hash at a lower cost was not topped up.** That is what remains stored the day
  `SCRYPT_COST` is raised, until each person signs in. With ln = 15 the probe took 47 ms against 191 ms
  for an email that does not exist.
- **Nothing tested the cost for a nonexistent email.** Without `hash: hashPassword` in `auth.ts`, the
  library hashes with its default cost (a quarter), and all the tests stayed green.

**The review's first fix did not work either, and it was discarded.** Running the filler afterwards,
sized to the difference, equalized work and threads. But the second step was only requested when the
first finished, so it queued behind everything that had arrived meanwhile. With a probe and 100
comparisons launched right after, the probe against an old hash came back at 5.2 s and today's at 203
ms: it was told apart with a single attempt, worse than before. It was the same defect in reverse: it
worked only if nobody got between the two steps.

**The fix that was kept** (`password-hash.ts`):

- `fill` tops up after comparing, with a hash covering the difference.
- `createTurns` hands out queued turns: each `hashPassword` or `verifyPassword` takes one and holds it
  until finished, also between its two steps. There are `PASSWORD_TURNS` = 2 per process (proposal),
  kept in `globalThis` like the database and the session. Whoever finishes hands the turn to the first
  in line, even on failure.
- With 2 turns over 4 threads, the second step finds its thread free, and 2 threads remain for
  everything else.

| What is measured                            | Before                         | Now                       |
| ------------------------------------------- | ------------------------------ | ------------------------- |
| Probe today / old / ln = 15, 4 threads      | 191 / 191 / 47 ms              | 198 / 201 / 202 ms        |
| The same with a single thread               | 192 / 237 / 47 ms              | 198 / 200 / 201 ms        |
| Probe and 100 comparisons behind            | 203 / 203 / 51 ms              | 200 / 203 / 206 ms        |
| 120 comparisons at once, today's / old ones | 6.4 s / 8.3 s                  | 12.1 s / 12.2 s           |
| Wait to read a file and resolve a name      | 6.3 s (until the line emptied) | 0 ms median, 9 ms maximum |
| Peak process memory in that burst           | 555 MiB / 620 MiB              | 281 MiB / 345 MiB         |

The cost: the process compares half as many per second (2 turns instead of 4 threads). What remains: a 3
to 6 ms difference between a one-step and a two-step comparison (7 to 16 ms out of 1,040 for the last of
10 concurrent ones), and the single-libuv-thread case, which is under "What it assumes".

The tests do not look at the clock. They count each hash's work and how many were in progress, and for
ordering they use a hasher the test releases by hand:

- `password-hash.test.ts`, "toda comparación hace el trabajo de una de hoy": an old hash adds up to
  today's work in two consecutive steps; a current format at a lower cost does too; every kind of stored
  value, matching or not, does the same work, one step at a time, and does not answer with a step in
  progress; a current hash does no extra hashing; a higher-cost one is verified without filler; and with
  7 of 8 done, the filler uses N = 2^16 and r = 2, because scrypt does not accept N = 2^17 with r = 1.
- `password-hash.test.ts`, "los turnos": nothing gets between the two steps of a comparison; no more
  than 2 run at once, whether hashing or comparing; the queue is in arrival order; the turn is handed
  over even if the hash fails.
- The test "comparar uno viejo cuesta lo de uno de hoy" changed: before, it required one old-format hash
  and one current hash, in any order. Now it requires the two in order, with the exact r, adding up to
  today's work, not running concurrently, and none left in progress when it answers. It is stricter.
- `sign-in-cost.test.ts` (new): a failed sign-in goes through Mixto Lab's hasher exactly once, for a
  nonexistent email, an account without a password and a wrong password.
- The two new blocks have the same 30 s deadline as the others in the file. The slowest test takes 2.5 s
  alone and 2.5 to 2.8 s with 14 processes occupying the CPU (load from 15 to 24 with 12 cores), in
  three runs.
- Each was checked by breaking what it guards: with the PR's code, 8 `password-hash` tests fail and,
  without `hash: hashPassword`, 2 of `sign-in-cost`. All seven breakages of the turns and the filler (no
  turns, no handover on failure, reversed queue, filler not awaited, turn released between steps, 4
  turns, concurrent filler) go red.

**What was checked and holds**

- **The paths.** `createUserWithPassword` (first startup and invitation), `changeOwnPassword`,
  `completePasswordReset` and the rehash of `signIn` write a password; the first three go through the
  rule, and all through `password-hash.ts`. The console only builds the link. There are no published
  library routes and no other script that creates accounts. The four screens render the error with the
  same `Field`.
- **The rehash.** Breaking the conditional UPDATE, `stillValid`, the account screen's retry, the `catch`
  and the warning one at a time turns the tests red. The log strips query values
  (`packages/core/src/log.ts`), so the warning carries no hash.
- **The format.** The `$scrypt$` prefix with its parameters acts as the data's version: no other field
  is needed. The schema-version rule applies to saved documents (ADR 0005), and the hash is not one.
- **The list.** With the source downloaded from its commit, the SHA-256 matches and the generator
  produces the same file byte for byte. The copied notice matches that commit's `LICENSE`. `CORE` has no
  entries of one or two letters, so it does not reject long passwords made almost entirely of numbers.
- **The tests with the small cost.** `auth.test.ts`, `account.test.ts` and `oidc.test.ts` only add the
  `vi.mock`; no assertion changed. With the real cost everywhere, the folder takes 71 s and the slowest
  test 8.9 s, as the PR says.
- **Of the 21 changes made on purpose on the PR, 18 go red.** The other three: the nonexistent-email one
  (now tested), the parameter ranges (minor, below) and a duplicate check in `completePasswordReset`,
  which changes nothing.

**Noted here and not fixed** (minor findings, sent to the review's issue)

- The turn queue has no maximum length. With many simultaneous sign-ins, legitimate ones wait at the
  back (120 ahead means 12 s), and without `CLIENT_IP_HEADER` there is no per-address limit to stop
  them. This already happened before, with libuv's queue. Proposal: reject with "too many attempts" when
  the queue exceeds a length.
- Parameters that pass the ranges and scrypt rejects (r = 1 with ln of 16 or more): `verifyPassword`
  throws instead of returning false. It fails closed, but its comment says it never throws.
- The ranges of `LIMITS` have no test of their own: removing them leaves everything green, because the
  work cap applies first.
- The 1 GiB cap is per attempt: 2 at once against hashes of that cost would be 2 GiB. It can only be
  reached by writing to the database.
- `needsRehash` also rehashes values stored at a higher cost than today's: rolling back to a lower-cost
  version lowers the cost for whoever signs in.
- The list is of English passwords: `contraseña12345`, `bienvenido2026` and `cambiame123456` pass.
- The copied list does not appear in the component list or in `check:supply`, which are derived from
  `pnpm-lock.yaml`: another change has to name it, or the MIT notice does not reach the image.
- The PR says "the 14 test files already in `src/server/auth` (252 tests)". There were 7, with 188
  tests; with the 3 new ones, 10 and 225. The 28 s and 70 s timings do reproduce (28.9 s and 71 s); the
  pre-change 17.6 s was not re-run.
- In the first startup and the invitation the hash runs inside the transaction (`setup.ts`,
  `invitations.ts`): the connection and the lock are held some 200 ms longer, plus however long it waits
  for its turn. It was already so, at a lower cost.

**For the team**

- **The 2 turns.** It is a starting number: less memory (256 MiB instead of 512) and free threads for
  everything else, in exchange for some 10 sign-ins per second per process instead of 20. With 3 turns
  one thread stays free; with 4, none.
- **The copied list.** It is the first material from another project copied into the repo other than as
  a dependency. It is public-domain data gathered by an MIT-licensed project, stored as fingerprints. It
  is not another product's code, design, texts or names, which is what the rule of writing Mixto Lab
  from scratch protects against. But it escapes the license checks, which only look at dependencies.
  With the notice in the file header and another change naming the list, that is enough as long as the
  image is not distributed to anyone. Whether to keep it this way or use another source is the team's
  decision.
