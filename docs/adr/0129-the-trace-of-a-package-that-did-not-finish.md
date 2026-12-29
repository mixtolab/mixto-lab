# 0129. The trace of a package that did not finish

Date: 2026-11-23. Status: accepted, reviewed. Fix, N3, of maintenance.
It touches sensitive paths (`scripts/compuerta/` and `.github/workflows/ci.yml`): it goes through a review of its
own.
It follows [ADR 0119](0119-the-test-gate-from-main.md) (the gate) and
[ADR 0107](0107-real-service-suites-are-not-skipped-silently.md) (a suite that needs a service is not skipped).
What is marked as a proposal was not asked for.

## What was happening

On 23-Nov-2026, in the control, three packages (`apps/web`, `packages/db`,
`packages/platform`) went past the gate's cap of 15 minutes. All that was left of it was one line,
"did not finish in 15 min: possible hang": the output is deleted when the command ends, and nobody saved
which processes were still alive or what the database was waiting for. The same tree ran in 91 s when
repeated, so the hang is intermittent and its cause could not be looked for. Besides, cutting a package left its
tests out of run P, and the comparison "no test of main disappears" counted them
as disappeared: "3013 disappear", 211 reasons for red that were not true and hid the three
real ones.

## Decision

**On going past its cap, before being killed, the package leaves a trace in a file that survives the
run.** `scripts/compuerta/rastro.mjs` saves it; `correr` (`ejecutar.mjs`) calls it with the option
`alVencer`, for the vitest run of each step (P, A, C) and for the listing of main's tests.
The trace carries:

1. the end of the package's output (up to 100,000 characters) and what vitest had in progress:
   the files and tests that started and did not finish, according to the gate's reporter
   (`reportero.mjs`, which now notes the start and end of each file and each test). It is needed because
   with the JSON report vitest writes nothing until the end, and without this the output of a hung
   package comes out empty;
2. the processes of its group and those hanging from them even if they are in another group, with their state,
   their time and their command line (`ps -axo`, which works the same on macOS and on Linux);
3. from the database, with `TEST_DATABASE_URL` (which the gate already requires: no `.env` is read): the
   sessions that are not idle or are blocked (`pg_stat_activity`: state, `wait_event_type`,
   `wait_event`, time, who blocks them and the query without values), the locks not granted
   (`pg_locks`) and, per session, how many advisory locks it has granted: the reservations of the
   tests are session advisory locks (ADR 0098), and that shows who holds the places of the
   connections gate (with their application name and their state). Whoever waits for a turn makes
   attempts without blocking (`pg_try_advisory_lock`), so it does **not** show up as a session waiting nor
   as a lock not granted: all that is left of it is what the process is doing, in the processes and in what
   vitest had in progress. _(Proposal: the locks.)_

**Where.** `$XDG_CACHE_HOME/mixto/compuerta-rastros`, or `~/.cache/mixto/compuerta-rastros`;
`COMPUERTA_RASTROS` changes it. Folder 0700, file 0600 created with `wx`, name
`<fecha>-<paquete>-<8 hex al azar>.txt`: never a process number. When a new one is written the
20 most recent are kept and the oldest ones are deleted, only those that have that name; if deleting fails, it is noted
as a warning and it goes on. Its path appears in the package's reason, in the summary.

**The collection cannot wait without a deadline.** It has a cap of 20 s (`COMPUERTA_RECOLECCION_MS` in the
tests), and its two parts that can hang run at the same time, each as a separate process that
`correr` kills when its deadline expires: `ps` (5 s) and `rastro-base.mjs` (the database). If the database does not answer, the
trace says "The database did not answer in N s" and it goes on; the package is killed all the same. Besides, `correr` does not
wait for `alVencer` more than 30 s: if it hung even so, the package is killed and whatever arrives late is
discarded. The database is looked at in a child and not in the gate's process for two reasons: a `pg` that
does not reply cannot hold back the cut, and the `pg` comes from the PR's tree (the gate comes from a copy
of main that does not bring dependencies), so its code does not run inside the process that gives the verdict.
The child receives only `PATH` and `TEST_DATABASE_URL`, and dies with the rest if the gate is cut.

**The listing of main's tests** has as its cap the smaller of 5 minutes and the package's cap,
and if it does not finish it is the same "did not finish" (without counting how many tests of main were left unrun: it is
not known, its list is missing) and red.

**If the command finishes on its own while collecting**, it did not expire: its result holds, nothing is killed
(its group number could already belong to another process) and the trace is deleted before handing over the result.

**What is not written** (`limpieza.mjs`, with its test). In queries, every value: strings (`'…'`,
`E'…'`, `$$…$$`, `$tag$…$tag$`), numbers and comments become `?`; what is left unclosed because the
database cuts the query at 1024 characters is discarded to the end; and if even so a loose quote
remains, the query is not written. In command lines and in the output: the password of a URL
(`://usuario:clave@`), `NOMBRE=valor` and `--nombre valor` when the name sounds like a secret, the
`Bearer` ones, and the whole value of every environment variable whose name sounds like a secret or a connection,
wherever it appears as it is (not the bare password of a URL: the control's password is `postgres`, and
striking it out would cover half the text, such as the connector's name; a URL's is already struck out by its form). No environment variable nor the database URL is written, and `ps` is called without
`e`, which is what shows a process's environment. The cleaning of the output is the best that can be
done on free text: what does not have the form of a secret nor is the value of a known variable is
not detected. That is why the folder is 0700 and the file 0600.

**A package that did not finish is not a package that lost tests.** `correrVitest` and `listarVitest`
return `noTermino` (package, step, cap, path of the trace) and no `problema`. `index.mjs` gathers a
single reason per package even if it expires in more than one step: "`apps/web` did not finish: the PR's tests
went past the cap of 15 min (N tests of main were left unrun; trace: …)", with N taken from main's
list for that package. Those tests do not go into "disappear". The result **is still red**, it cannot
be declared, and the summary says "Packages that did not finish: n". What the PR has declared about that
package is not left "unused" for this, but it does not fix it either: the package's red is not declared. In
the figures of C (informative) a hang is a warning with its trace and the figures say which package they do not
count.

_Note of 2026-11-24:_ since [ADR 0139](0139-not-being-able-to-look-is-not-green.md) (part 2, K1), a
package that does not finish in C asks for its test files to be declared (`igual-con-main-archivo`): without that
it is not known which ones pass with main.

**The test of the trace uses a real Postgres.** `scripts/compuerta-rastro.test.mjs` provokes a
session that waits for another's lock, with a random key on each run, and checks that the
file brings that session with its `wait_event` and that its query comes out without the value. It requires
`TEST_DATABASE_URL` and fails if it is missing (ADR 0107). That is why the `agnostic` job of `ci.yml`, which runs
`node --test scripts/*.test.mjs`, adds a Postgres 16 service and that variable. The local control already
exports it.

_Note of 2026-11-26:_ since
[ADR 0170](0170-a-hang-is-cut-by-a-signal-and-a-silent-death-is-named.md), a vitest that
ends on its own and without a report also leaves a trace, which says with what signal or code it ended, and its
tests of main do not count as disappeared either. In the gate's tests, what is hung on
purpose is cut when it gives notice, and `ps` has its own deadline there.

## What is assumed, and what happens if it fails

- **That `ps` and `pg` answer within 20 s.** If not, the trace says so and it goes on; the verdict does not change.
- **That the cache folder can be written to.** If not, the package's reason says "no trace (it could not
  be saved…)": the package still has not finished and is in red, and no data is lost.
- **That the sessions seen belong to this package.** They do not: the server is one and up to 4
  packages run at a time. The file says so and attributes none. Whoever reads it tells them apart by the query and
  by who blocks whom.
- **That 20 traces are enough.** If more are needed, the constant is raised; the cost of losing an old one
  is not having that trace, nothing more.

## What is left out

- **GitHub Actions does not keep the trace.** It has to be uploaded as an artifact, and that changes the gate's
  step in `ci.yml`.
- The variables `COMPUERTA_RASTROS` and `COMPUERTA_RECOLECCION_MS` are for the tests, but the real
  gate also obeys them, like the other `COMPUERTA_*` ones (point 7 of another change, which is not fixed
  here).
- Looking for the cause of the hang: it can only be done with the trace of a time it happens again.

## For the tasks that follow

- Whoever reads a "did not finish" from the gate opens the file of its reason before anything else, and notes in another
  change what they see: processes, sessions that wait and locks not granted.
- A new `correr` that can really hang and is worth a trace passes `alVencer` (today the
  vitest of each package and its listing do, not `biome`, the installation or `node:test`).
- Every new text that goes into the trace passes through `limpieza.mjs`; a query from the database, through
  `limpiarConsulta`. A new rule about what is written brings its test in `compuerta-rastro.test.mjs`.

## Changes from the review

Own review (Fable 5.2, high effort, 2026-11-23). The review tried to make the trace let out a
secret, to make the gate kill something not its own or let something through, and to make some wait never end.
What follows used to happen and no longer does; each point has its test in `scripts/compuerta-rastro.test.mjs` (point
5's, in `scripts/compuerta.test.mjs`), and each test was checked by breaking its fix. All are
serious ones of maintenance: none loses product data or opens an access.

1. **The line that the cut of the output splits is no longer written.** The output was cut to 100,000
   characters and then cleaned line by line. The cut falls anywhere in a line,
   and of `postgres://usuario:clave@servidor` what can be left is `usuario:clave@servidor`, which no longer has
   the form of a URL nor is the whole value of any variable. With an output that repeats the URL (a
   retry loop), the password reached the file in 12 of the 73 positions of the cut. Now
   the first line of a cut output is discarded (`finalDeLaSalida`); a single line longer
   than the cap leaves nothing.
2. **The value that follows a secret's name is struck out whole.** A single word was struck out
   after `nombre=` or `nombre:`, and the name could not come in quotes. The following got through: the password of
   a JSON (`"password":"…"`, also escaped inside another), `Authorization: Token …` (`Token` was struck out
   and the key remained), `Cookie: a=b; sid=…` and a phrase with spaces. Now the name
   admits quotes; a value in quotes is struck out up to its closing one (without a closing one, to the end of
   the line); and after `: ` it is struck out to the end of the line. What comes after a
   value in quotes is kept.
3. **What the database child answers is data from outside.** The child loads `pg` from the PR's tree,
   and the gate's process wrote into the file whatever the child said, without looking at it: with a
   `pg` that is not the real one, the database URL with its password, raw values and invented
   lines (up to a false section) got through. And an answer with another shape brought down the whole
   collection: the package was left "without a trace", without its output or its processes. Now `textoDeLaBase`
   checks each field (a number is a number; a state or a lock type is a word of
   Postgres; a name goes on one line, clean and short; the query loses its values again) and
   strikes out the known secret values, which the child does not receive. What does not fit comes out as `-`, and a
   failure there loses that section, not the trace. The same with what the reporter notes (vitest's process
   writes it): a datum that is not text no longer brings down the collection, and the name of a
   test with line breaks takes up only one.
4. **A run does not prune its own traces.** Pruning protected only the file just written. With
   more than 20 traces in one run (there are 16 packages with vitest and up to four steps per package;
   it happens precisely when the whole machine stands still) the first ones were deleted before the
   summary showed their path: of 24, 20 survived. Now the process remembers the ones it wrote and does not
   prune them; the next run prunes them.
5. **The figures of C say which package they do not count also when the hang is only in C.** The line
   of figures named the packages that did not finish in P, A or the listing, but not those that do not
   finish in C. With a new test that finishes with the PR's code and not with main's (the
   test of a fix of a hang), the line said "with main's code 0 fail" with nothing else, and
   that is the line a PR quotes.
6. **A very long line is cut before cleaning it.** The rules of `limpiarLinea` cost the
   square of the length on a line without spaces. Measured without load: a line of 99,000 dots, 4.7
   s; in base64url, 13.6 s; with pieces of secret names, 16.5 s. It is code that does not let go of the
   process, so no deadline cuts it and the whole gate is held up that long, for each
   hung package. Now a line of more than 4000 characters is cut first (after striking out the
   known values over the whole line), and the word left half done is discarded, because
   it cannot be cleaned safely either.
7. **The database test does not hang nor leave connections open if it fails.** The wait for the
   session to get to waiting for the lock had no end. If it did not get there (checked with a lock
   deadline of 1 ms on the connection), the test was cut at 60 s, but the loop stayed alive: the
   `finally` did not run, three connections were left open and the file's process never
   ended (it was still alive at 112 s, until it was killed). Now the wait has a cap that does not decide
   whether the test passes: it only makes it fail. The scenario closes the owner of the lock before waiting
   for the other session, so closing does not depend on the release query working. Besides, a
   process of the test that has already finished leaves the list of those killed at the end: `after` kills
   by group number, and that number may already belong to another.

**Measured in the review.**

- Main's gate (f384aae, where the branch starts from; main moved forward afterwards only in documents)
  against the tip of the PR (fd9b27a), inside the turn: GREEN, 266 s. P 5661 tests, 0 fail, 0 without
  assertion, 0 skipped; A 0 packages; tests of main 5661, 0 disappear; `node:test` 402;
  walks 99 and 99. It matches what the PR says, which declares nothing. That step also runs
  main's `compuerta.test.mjs` against the PR's code: it passes.
- With the review: `scripts/compuerta-rastro.test.mjs` goes from 24 to 32 tests, and
  `scripts/compuerta.test.mjs` adds one. The same gate of main on the reviewed branch: GREEN,
  255 s, the same figures and `node:test` 411, without asking for any declaration.
- What could not be provoked: the cap killing someone else's group. With `process.kill` spied on, `correr`
  sends no signal to a group if the command finishes on its own while collecting, if the
  collection goes past its deadline with the command already finished, nor with `cortarTodo()` afterwards or during;
  in the control case (a command really hung) it sends one, to its group. The count of sessions
  right after closing the connections did not fail once in 700 rounds, 400 of them with the
  machine loaded.

**What is assumed after the review, and what happens if it fails.**

- **That two gates at once do not add up to more than 20 new traces while one is still running.**
  Each run protects its own, not another's. If it happens, the summary of the first names a
  file that the second pruned: that trace is lost, nothing more. On the normal path gates
  run one at a time, inside the turn.
- **That the last line of the output is whole.** The package keeps writing while its
  output is read. If its last line was left half written right inside a key, that piece does not have
  the form of a secret. It is not discarded because the last line is what says the most about a hang.

**What remains unclosed** (minor ones; they go to issues):

- Two gates at once can prune each other's traces from a run in progress (the first assumption
  above). Closing it asks for knowing from one process whether another run is still alive.
- Forms of secret that are not recognized: short options (`-pclave`, `-a clave`, `-password clave`),
  `pwd=` and `contraseña=`, keys with their own form (`sk-…`, `ghp_…`, a JWT, a PEM block), a
  URL password with `/` or `@` not encoded, and `--password "con espacios"` (in `ps` the quotes are not
  seen: the first word is struck out). In queries, a value without quotes (`SET x TO valor`)
  and strings with a backslash when the server has `standard_conforming_strings` off.
- The folder: if `COMPUERTA_RASTROS` points to a folder that already existed (or to a link), that
  folder is given 0700 permissions; and a relative path in `XDG_CACHE_HOME` or in
  `COMPUERTA_RASTROS` is accepted, so the trace can end up inside the repo. A package with
  a name outside `[A-Za-z0-9_.-]` leaves a trace that pruning never deletes.
- Reading the reporter's file and writing the trace are calls that do not let go of the process: with a
  disk that does not reply, the 30 s deadline of `correr` does not get to cut (its comment says it does).
- With a package that did not finish, all the PR's declarations about that package are taken as
  used, also those that do not depend on the run (`afloja`, `supresion`, `config`) and also
  when only A or the listing hung. The result is already red; when the hang is fixed they are
  looked at again.
- The reason of a listing that does not finish says "the tests of main that were left unrun
  could not be counted", although those tests do run in P: what is not known is whether any disappeared.
- A trace that is discarded because the command finished on its own has already pruned an old one: 19 remain.
- A preliminary step of `scripts.test` that hangs still counts the package's tests as
  disappeared (the PR leaves it open as "without a trace", but it also brings back the long
  list of reasons).
- The position of an error in a file with a secret's name (`session.ts:45:10`) comes out struck out
  (`session.ts:***`): the rule takes the file name for a secret's. It already happened before
  the review; the line is lost, nothing extra is written.
- Of the tests: `Candados consultivos concedidos…candados=1` fits any session of the
  server, not only the test's; and `process.kill(pid, 0)` on a number that may already have passed
  to another process gives a false red (never a green), as does a test that was already in main.
