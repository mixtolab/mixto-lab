# 0096. Common passwords and hash cost

Date: 2026-11-21. Status: accepted, reviewed (see "Changes from the review", at the end); one point replaced by ADR 0207. Fix (level N4), which comes from the
security walk (`SA-04` in the internal log). It changes a point of
[ADR 0007](0007-authentication.md) (how the password is saved) and one of
[ADR 0020](0020-password-recovery.md) (the rule for the new password). It touches
`apps/web/src/server/auth/`, which is a sensitive route. What is marked as a proposal was not asked for.

## Context

Until now the new password only had to be 12 to 128 characters long: `password123456` or
`mixto12345678` went in without a problem. And the library transformed it with scrypt N = 16384, r = 16,
p = 1, below what OWASP asks, without saving those parameters next to the result. So, the day
the cost went up there would be no way of knowing with what each hash was made.

The password is set by four paths: the first startup, the invitation, the account screen
and the reset link. The console is not a separate path, because it builds a link that is used
on the same reset screen. The library's own routes are not published
([ADR 0007](0007-authentication.md)); the app only calls `getSession`, `signInEmail` and `signOut`, so
there is no other path that sets a password.

## Decision

### The list of common ones

- **Source.** `Passwords/Common-Credentials/xato-net-10-million-passwords-1000000.txt` from
  SecLists (Daniel Miessler), pinned at commit `64e7d0b910015fa4e8dffa9fed7aba7d73e4673d` and
  at SHA-256 `424a3e03a17df0a2bc2b3ca749d81b04e79d59cb7aeec8876a5a3f308d0caf51`. SecLists uses the
  MIT license; its notice goes complete in the header of the generated file. The data come from the
  ten million passwords Mark Burnett published in 2015 and left in the public domain ("I am
  releasing to the public domain", in his article of the time). The list is ordered from the most
  used to the least used.
- **Two lists of 10,000 each**, in `apps/web/src/server/auth/common-passwords.ts`:
  - `WHOLE` has the 10,000 most used that are 12 to 128 long and are rejected as they are.
    ASVS (`V6.2.4`) asks for at least the 3,000 most used.
  - `CORE` has the 10,000 most used of any length that begin and end with a letter. A
    password is rejected whose center, without the numbers and symbols at the ends, is one of
    them: `Password123456!`, `2026superman!!`, `!!iloveyou2026`. It is a proposal: the plan asked for
    "the common ones", but `password123456`, the walk's example, is not in the source.
- **Fingerprints are saved, not text.** Each entry carries the first 64 bits, in hex, of the SHA-256
  of the password written in its comparison form. The source brings brands, other people's names and
  swear words that cannot go written in the repo (`check:agnostic` would detect them, and rightly).
  With 64 bits and 20,000 entries, the chance of any password colliding with a fingerprint
  is one in 10¹⁵. That collision would only make another password be asked for.
- **The comparison form** goes to NFKD, removes the marks (the accents) and lowercases everything, so
  `Contraseña` and `contrasena` count as the same. The generator and the app use it the same,
  because both call `comparisonKey` in `password-words.ts`.
- **How it is built.** `generate-common-passwords.ts` is run by hand with the source downloaded separately
  (the instructions are in its header). If the SHA-256 does not match, it writes nothing, and with the
  same source the result comes out the same byte for byte. The list travels with the app and nothing is
  consulted on the internet. It takes about 320 kB of code. The set is built the first time a
  password is validated and stays in memory: about 3 MB and 30 ms, measured.

### The installation's words

Proposal: the issue asked to see whether it was worth it. Along with the list, one's own words are checked:

- the whole email, what goes before the @ and each of its parts;
- the email's domain without its ending (`empresa` from `empresa.com`) and its parts;
- the person's name and each of its parts;
- the product's name (`mixto`).

They are deleted from the password, the longest first, and it is rejected if what is left is less than 12
or is common. So `LuciaFerrada-1985` or `mixto12345678` do not pass, but `lucía camina al cerro cada
domingo` does.

Words of fewer than 4 letters do not count, nor the ending of the domain (`com`, `org`, `cl`).
Since they are also deleted from inside other words, with 3 letters "ana" came out of "mañana" and "com"
out of "como", and one's own phrases like `como comer compota` or `mañana anaranjada` were rejected.
The domain's ending belongs to everyone, not to the person.

It is checked in the four paths. When the password is reset, the name and the email come from the
person who owns the link.

The names of the spaces and the installation's domain are not checked for now: they are configuration
data, they change, and a person can be in several spaces. It remains open.

### The message

Each reason has its key in `forms.errors`: `passwordShort`, `tooLong`, `passwordCommon` and
`passwordContext`, in es and en. The actions translate it with `passwordErrorKey`. They go in
`forms.errors` and not in a new block because `Field` reads the flat keys from there, same as
`passwordShort`.

### The algorithm and its cost

- **scrypt with N = 2¹⁷ (131072), r = 8, p = 1**, the minimum OWASP gives today for scrypt. It uses a
  random 16-byte salt, gives a 32-byte result, compares with `timingSafeEqual` and applies NFKC
  as before.
- **Why not Argon2id.** OWASP puts it first, but Node only brings `crypto.argon2` since
  24.7. The image uses 24.22.3, which does have it, but `engines` accepts from 24.0. Using it
  would force raising that minimum or adding a native dependency, and both are separate
  decisions. scrypt has always come in `node:crypto`, and OWASP accepts it at this cost. The format
  that follows allows moving to Argon2id later without migrating.
- **The cost is paid on each attempt.** Each attempt asks for 128 MiB and about 300 to 400 ms of a
  core, also those of whoever attacks. Measured on the development Mac with load 51: 378 ms to
  make a hash and 309 ms to compare. Since the review there are 2 turns per process
  (`PASSWORD_TURNS`): there are no more than 2 at once (256 MiB) and the rest wait in line, in the order in
  which they arrived. The small size, of 2 GB (`docs/size-targets.md`), withstands them.

### How the parameters are saved

- **PHC format**, in the same field `account.password`:
  `$scrypt$ln=17,r=8,p=1$<sal>$<resultado>`, with unpadded base64. That prefix acts as the version
  of the data's schema. On comparing, the parameters are read from what is saved, not from the constant,
  so raising the cost later does not force migrating anything.
- **The previous format** (`<sal hex 32>:<resultado hex 128>`) is still read with its fixed
  parameters (N = 16384, r = 16, p = 1, 64 bytes, the salt as text). There are vectors written as is and
  one just made by the library that test it.
- **The conversion is the rehash on signing in.** `needsRehash` gives true for everything that does not have
  today's format and cost. After a good sign-in, `signIn` transforms again with today's
  cost and saves with an UPDATE that only writes if what is saved is still the text that was
  checked. If at that moment there is something else, such as a password change or the rehash of another
  sign-in, it overwrites nothing. If the rehash fails, `auth.password_rehash_failed` stays in the log and
  the person gets in all the same; it is tried again next time. There is no migration: no old hash
  stops working and each is converted when its owner signs in.
- **Parameters with a cap.** What is saved is only read with ln from 10 to 22, r from 1 to 32 and p from 1 to 16, and
  with work (N·r·p) of up to 8 times today's, which gives at most 1 GiB of memory. That is why
  ln = 22 with r = 32, which is inside the ranges and would ask for 16 GiB, is not compared. If it goes over,
  it is not transformed with those parameters: what a comparison of today costs is spent and it gives false. The
  cap rises along with `SCRYPT_COST`.

### What does not change

- **Even time (`SA-05`).** Every comparison does the work (N·r·p) of one of today, whatever
  is saved. After comparing, what the saved one lacked is completed with another
  transformation, which is discarded: with today's N and p and a smaller r. The old format does
  a quarter, so it is completed with r = 6 of 8; a today format saved at a lower cost,
  with what it lacks. What is not a hash spends a today transformation and gives false. The library
  already transformed the password when the email did not exist or the account had no password, and
  now it does it with the same transformer. So the time of a response does not say whether the account
  exists or what format it has saved.
  - The two transformations go one after the other, not at once, and inside the same turn
    (`createTurns` in `password-hash.ts`). Each transformation or comparison takes a turn and holds
    it until finished; there are 2 per process and the others wait in line. So each comparison
    occupies a single thread, adds the same work, and no other gets between the two steps (see
    "Changes from the review").
  - A difference of 3 to 6 ms over some 200 remains (1.5 to 3 %): what starting the
    second transformation costs. With another format saved there is no way to do it in one. It adds up for
    each comparison that goes through a turn: with the 10 at once that the per-email limit allows, the
    last one comes back at 1,035 ms against a today hash, 1,042 ms against an old one and 1,051 ms against
    one with ln = 15.
  - The r is rounded up: less work than today's is never done. If the difference does not fall
    exactly, up to one eighth extra is done.
  - scrypt only accepts N lower than 2^(16·r). If so little is missing that r comes out as 1 and today's N does not
    fit, the filler halves N and doubles r, which is the same work: it never throws because of its
    parameters.
  - What is saved with more work than today's (up to the cap of 8 times) takes longer and is not equalized:
    only a version with more cost leaves it, and it is redone on signing in.
- **The races.** If the saved password changed between before and after signing in, `signIn`
  checks it again against what is there now. If it no longer gets in, it deletes the just-made session and answers
  like a wrong password. On the account screen, if what is saved changed because of the rehash of the
  same password, the change is retried (up to 3 times); if it really changed, it still
  answers `changed_meanwhile`. Each case has its test in `password-storage.test.ts`, with
  row locks and without deadlines.

### Tests

`password-hash.test.ts`, `password-rules.test.ts` and `password-storage.test.ts` use the real cost.
`auth.test.ts`, `account.test.ts` and `oidc.test.ts` do dozens of consecutive sign-ins to count
attempts and cross sessions, so they replace `./password-hash` with the same code with N = 2¹⁰
(`testing/cheap-password-hash.ts`). With the real cost in all, the tests of `src/server/auth`
went from 17.6 s to 70 s, and the slowest took 8.85 s against a 30 s deadline: little margin for
a loaded machine. No deadline changed. Since the review, `sign-in-cost.test.ts` also uses the
small cost: it counts where each sign-in goes through, not how much work it does.

## What it assumes, and what happens if it fails

- **It assumes that one does not go back to an earlier version without its backup.** An earlier version does not read
  the new format. If only the code is changed, whoever already signed in with the new version cannot
  get in with the previous one. Nothing is lost: the hash is still in the database and the new version reads it
  again. The console reset link exists for that. It is the same thing
  [ADR 0019](0019-restore.md) asks: going back is restoring the backup from before
  updating.
- **It assumes that the machine has memory for 2 attempts at once** (256 MiB; they were 4 and 512 MiB
  before the review). If it does not,
  two things can happen: `scrypt` fails and that sign-in answers an error, or the system stops the
  process and the container starts it again. In both cases nothing is left half written,
  because the hash is computed before opening the transaction and the rehash writes in a single UPDATE.
  `maxmem` goes explicit so that Node does not cut an attempt early, because its factory
  cap is 32 MiB.
- **It assumes that the source does not change at its commit.** If it changes, the generator refuses to write.
- **It assumes that libuv has at least 2 threads** (it brings 4 from the factory, and nothing in the repo or in the
  image changes `UV_THREADPOOL_SIZE`). With a single thread, the two turns share it and the
  second step of a comparison waits for the other: measured, 396 ms against 198 ms. There the time
  again tells what was saved. Nothing is lost, and sign-in keeps working.

## What it costs

- Signing in takes some 300 to 400 ms, and each attempt takes 128 MiB for a moment.
- With 2 turns, the process transforms or compares some 10 passwords per second (120 at once
  take 12 s; with the 4 threads they took 6.4 s). Those waiting occupy no threads or memory.
- A short phrase that carries, inside another word, a name of 4 letters or more may be rejected
  (`demora morada` for someone with the surname Mora). The message says so, and adding words is enough.
- The first validation of a password in each process builds the set (some 30 ms).
- Tests that use the real cost take longer. The numbers, with the machine's load, are in
  the log.

## What remains open

- The names of the spaces and the installation's domain as installation words.
- Checking against online leaks (`V6.2.12`, for example with k-anonymity). It asks to go out to the
  internet, so it is a team decision.
- A rule for repeated characters or sequences (`aaaaaaaaaaaa`): today they pass if they are not
  on the list.
- Moving to Argon2id when `crypto.argon2` is stable in the Node version the repo asks for. The
  rehash already allows it.
- The MIT license notice in the image, with the rest of the notices.

## For the tasks that follow

- The password is transformed and compared only with `password-hash.ts`, never with
  `better-auth/crypto`. Tests that count attempts set the cheap cost with the `vi.mock` of
  `testing/cheap-password-hash.ts`, and everything else uses the real cost. (Replaced by [ADR 0207](0207-tests-use-the-cpu-that-what-they-test-needs.md): the real cost goes only in the files that look at it.)
- A new path that sets a password calls `assertPasswordAllowed(password, { email, name })`
  and shows the reason with `passwordErrorKey`.
- To raise the cost it is enough to change `SCRYPT_COST`: what is old gets in, is completed up to today's
  work on comparing and is redone by itself. To change algorithm its PHC format has to be added in
  `verifyPassword` and in `needsRehash`, with the test that what was there before still gets in and that
  comparing what was there before does today's work (`password-hash.test.ts`, "toda comparación hace el
  trabajo de una de hoy").
- To change the list the generator is run with the new source pinned in `SOURCE` (commit and
  SHA-256), and the change is noted here.

## Changes from the review

A review of its own (2026-11-22), in another session and from scratch. The whole diff was read,
all the paths that write a password were searched, each piece was broken on purpose (21
changes, one at a time) and it was measured with the real cost. One serious one came out, of maintenance, and it was fixed
with its tests. The rest holds; the minor ones go to the review's issue.

The figures are from the development Mac (12 cores, load from 3 to 6), with the real `hashPassword` and
`verifyPassword`, interleaving the forms and inside the turn of the local control. "Probe"
is a single comparison against whatever is said to be saved.

**1. The even time was a patch (`SA-05`)**

The PR said that comparing an old hash costs the same as one of today, and that to raise the cost
it is enough to change the constant. Three things did not hold:

- **The filler of the old format went at the same time as the comparison**: 1.25 times the work, on two
  threads. It took the same only with a free thread, which is what CLAUDE.md calls a patch (it works if
  two things do not happen at once).
  - With the 4 threads free, 191 ms both.
  - With a single thread (`UV_THREADPOOL_SIZE=1`), 237 ms the old one against 192 ms today's.
  - 120 comparisons at once: 8.3 s against old hashes and 6.4 s against today's. Whoever measures
    fills the threads with their own burst, and the difference tells them which emails have an account that
    has not yet been redone.
- **A today format at a lower cost was not filled.** It is what is left saved the day
  `SCRYPT_COST` is raised, until each person signs in. With ln = 15 the probe took 47 ms against 191 ms for
  an email that does not exist.
- **Nothing tested the cost of the email that does not exist.** Without `hash: hashPassword` in `auth.ts`, the
  library transforms with its factory cost (a quarter), and all the tests stayed
  green.

**The review's first fix did not work either, and it was discarded.** Putting the filler
afterwards, by the difference, equalized the work and the thread. But the second step was asked for
only when the first finished, and it was left behind everything that had arrived meanwhile. With a
probe and 100 comparisons launched right after, the probe against an old hash came back at 5.2 s
and today's at 203 ms: it was told apart with a single attempt, worse than before. It was the same defect
the other way round: it worked if nobody got between the two steps.

**The fix that stayed** (`password-hash.ts`):

- `fill` completes after comparing, with a transformation for the difference.
- `createTurns` gives turns in line: each `hashPassword` or `verifyPassword` takes one and holds it until
  finished, also between its two steps. There are `PASSWORD_TURNS` = 2 per process (proposal), kept
  in `globalThis` like the database and the session. Whoever finishes hands the turn to the first in
  line, also if it failed.
- With 2 turns over 4 threads, the second step finds its thread free, and 2 threads are left for the
  rest.

| What is measured                            | Before                         | Now                       |
| ------------------------------------------- | ------------------------------ | ------------------------- |
| Probe today / old / ln = 15, 4 threads      | 191 / 191 / 47 ms              | 198 / 201 / 202 ms        |
| The same with a single thread               | 192 / 237 / 47 ms              | 198 / 200 / 201 ms        |
| Probe and 100 comparisons behind            | 203 / 203 / 51 ms              | 200 / 203 / 206 ms        |
| 120 comparisons at once, today's / old ones | 6.4 s / 8.3 s                  | 12.1 s / 12.2 s           |
| Wait to read a file and resolve a name      | 6.3 s (until the line emptied) | 0 ms median, 9 ms maximum |
| Peak process memory in that burst           | 555 MiB / 620 MiB              | 281 MiB / 345 MiB         |

What it costs: the process compares half as many per second (2 turns and not 4 threads). What is left: from 3
to 6 ms of difference between a one-step and a two-step comparison (from 7 to 16 ms over 1,040 in the
last of 10 at once), and the case of a single libuv thread, which is in "What it assumes".

The tests do not look at the clock. They count the work of each transformation and how many were in progress, and
for the order they use a transformer the test unblocks by hand:

- `password-hash.test.ts`, "toda comparación hace el trabajo de una de hoy": the old one adds up today's
  work in two consecutive steps; a today format at a lower cost too; every form of what
  is saved, whether it gets in or not, does the same work, one at a time, and does not answer with a step in progress;
  today's does not transform extra; one with more cost gets in without filler; and with 7 of 8 done, the
  filler uses N = 2^16 and r = 2, because scrypt does not accept N = 2^17 with r = 1.
- `password-hash.test.ts`, "los turnos": nothing gets between the two steps of a comparison; no
  more than 2 run at once, whether hashes or comparisons; the line is by order of arrival; the turn
  is handed over even if the transformation fails.
- The test "comparar uno viejo cuesta lo de uno de hoy" changed: before it asked that there be one old
  transformation and one of today, in any order. Now it asks for the two in order, with the exact
  r, that add up today's work, that do not run at once and that none is left in progress on
  answering. It is stricter.
- `sign-in-cost.test.ts` (new): a failing sign-in goes once through Mixto Lab's transformer,
  with an email that does not exist, with an account without a password and with a wrong password.
- The two new blocks carry the 30 s deadline of the others in the file. The slowest test
  takes 2.5 s alone and 2.5 to 2.8 s with 14 processes occupying the CPU (load from 15 to 24 with 12
  cores), in three runs.
- Each one was checked by breaking what it looks after: with the PR's code 8 of `password-hash` fail and,
  without `hash: hashPassword`, 2 of `sign-in-cost`. Seven breakages of the turns and the filler (without
  turns, without handing over on failing, line reversed, filler without waiting, turn released between the steps,
  4 turns, filler at the same time) go red all seven.

**What was checked and holds**

- **The paths.** `createUserWithPassword` (first startup and
  invitation), `changeOwnPassword`, `completePasswordReset` and the rehash of `signIn` write a password; the first
  three go through the rule, and all through `password-hash.ts`. The console only builds the link. There are
  no published library routes or another script that creates accounts. The four screens paint
  the error with the same `Field`.
- **The rehash.** Breaking one at a time the conditional UPDATE, `stillValid`, the account's
  retry, the `catch` and the warning, the tests go red. The log removes the values of the
  query (`packages/core/src/log.ts`), so the warning carries no hash.
- **The format.** The `$scrypt$` prefix with its parameters acts as the data's version: no
  other field is needed. The schema version rule is for saved documents (ADR 0005), and the
  hash is not one.
- **The list.** With the source downloaded from its commit, the SHA-256 matches and the generator gives the same
  file byte for byte. The copied notice is equal to the `LICENSE` of that commit. `CORE` has no
  entries of one or two letters, so it does not reject long passwords made almost only of
  numbers.
- **The tests with the small cost.** `auth.test.ts`, `account.test.ts` and `oidc.test.ts` only add
  the `vi.mock`; no assertion changed. With the real cost in all, the folder takes 71 s and the
  slowest 8.9 s, as the PR says.
- **Of the 21 changes made on purpose on the PR, 18 go red.** The other three: that of the email
  that does not exist (now with a test), the ranges of the parameters (minor, below) and a repeated
  check in `completePasswordReset`, which changes nothing.

**What is left said, without fixing here** (minor ones, to the review's issue)

- The turns line has no maximum length. With many sign-ins at once, the real ones wait
  behind (120 ahead are 12 s), and without `CLIENT_IP_HEADER` there is no per-address limit to
  stop them. It already happened before, with libuv's queue. Proposal: reject with "too many attempts"
  when the line passes a length.
- Parameters that pass the ranges and scrypt rejects (r = 1 with ln of 16 or more): `verifyPassword`
  throws instead of giving false. It fails closed, but its comment says it never throws.
- The ranges of `LIMITS` have no test of their own: removing them leaves everything green, because the work
  cap cuts first.
- The 1 GiB cap is per attempt: 2 at once against hashes of that cost would be 2 GiB. It is only
  reached by writing to the database.
- `needsRehash` also redoes what is saved at a higher cost than today's: if one goes back to a version
  with less cost, it lowers that of whoever signs in.
- The list is of passwords in English: `contraseña12345`, `bienvenido2026` and `cambiame123456`
  pass.
- The copied list does not appear in the component list or in `check:supply`, which come from
  `pnpm-lock.yaml`: another change has to name it, or the MIT notice does not reach the image.
- The PR says "the 14 test files already in `src/server/auth` (252 tests)". There were 7,
  with 188 tests; with the 3 new ones, 10 and 225. The times of 28 s and 70 s do reproduce (28.9 s
  and 71 s); the 17.6 s from before the change were not run again.
- In the first startup and the invitation the hash runs inside the transaction (`setup.ts`,
  `invitations.ts`): the connection and the lock are held some 200 ms more plus whatever it waits for its
  turn. It was already so, at a lower cost.

**For the team**

- **The 2 turns.** It is a starting number: less memory (256 MiB and not 512) and free threads for
  the rest, in exchange for some 10 sign-ins per second per process and not 20. With 3 turns one
  thread is left free; with 4, none.
- **The copied list.** It is the first material of another project copied into the repo, and not as a
  dependency. They are public domain data gathered by a project with an MIT license, saved
  as fingerprints. It is not code, design, texts or names of another product, which is what the
  rule of writing Mixto Lab from scratch looks after. But it escapes the license checks, which look only at
  dependencies. With the notice in the file header and another change naming the list, it is enough
  as long as the image is not delivered to anyone. Whether it holds like this or another source is preferred, the team decides.
