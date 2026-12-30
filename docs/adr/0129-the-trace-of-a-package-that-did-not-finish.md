# 0129. The trace of a package that did not finish

Phase and task: F1

Date: 2026-11-23. Status: accepted, reviewed. Fix, N3, of maintenance. It touches sensitive paths
(`scripts/compuerta/` and `.github/workflows/ci.yml`): it gets its own review. It follows [ADR
0119](0119-the-test-gate-from-main.md) (the gate) and [ADR
0107](0107-real-service-suites-are-not-skipped-silently.md) (suites needing a service are not skipped).
Anything marked as a proposal was not requested.

## What was happening

On 23-Nov-2026, in the control, three packages (`apps/web`, `packages/db`, `packages/platform`) exceeded
the gate's 15-minute cap. All that remained was one line, "did not finish in 15 min: possible hang":
output is deleted when the command ends, and nothing saved which processes were alive or what the
database was waiting on. The same tree ran in 91 s on repeat, so the hang is intermittent and its cause
could not be investigated. Also, cutting a package left its tests out of run P, and "no main test
disappears" counted them as gone: "3013 disappear", 211 false red reasons hiding the three real ones.

## Decision

**On exceeding its cap, before being killed, a package leaves a trace in a file that survives the run.**
`scripts/compuerta/rastro.mjs` saves it; `correr` (`ejecutar.mjs`) calls it via `alVencer`, for each
step's vitest run (P, A, C) and main's test listing. The trace holds:

1. the tail of the package output (up to 100,000 characters) and what vitest had in progress: files and
   tests started but unfinished, per the gate's reporter (`reportero.mjs`, which now records each file's
   and test's start and end). Needed because with the JSON report vitest writes nothing until the end,
   so a hung package's output would be empty;
2. its process group and descendants, even in other groups, with state, time and command line
   (`ps -axo`, same on macOS and Linux);
3. from the database, via `TEST_DATABASE_URL` (already required by the gate: no `.env` is read):
   non-idle or blocked sessions (`pg_stat_activity`: state, `wait_event_type`, `wait_event`, time,
   blockers and the query without values), ungranted locks (`pg_locks`) and each session's granted
   advisory lock count: test reservations are session advisory locks (ADR 0098), so this shows who holds
   the connection gate's places (with application name and state). Turn waiters try without blocking
   (`pg_try_advisory_lock`), so they show up **neither** as waiting sessions nor ungranted locks: only
   what the process is doing, in processes and vitest's in-progress list. _(Proposal: the locks.)_

**Where.** `$XDG_CACHE_HOME/mixto/compuerta-rastros`, or `~/.cache/mixto/compuerta-rastros`;
`COMPUERTA_RASTROS` changes it. Folder 0700, file 0600 created with `wx`, name
`<fecha>-<paquete>-<8 hex al azar>.txt`: never a process number. Writing a new one keeps the 20 most
recent and deletes older ones, only files with that name pattern; a failed delete is a warning and
execution continues. Its path appears in the package's reason in the summary.

**Collection never waits unbounded.** It has a 20 s cap (`COMPUERTA_RECOLECCION_MS` in tests), and its
two hang-prone parts run concurrently, each a separate process `correr` kills on timeout: `ps` (5 s) and
`rastro-base.mjs` (the database). If the database does not respond, the trace says "The database did not
answer in N s" and continues; the package is killed regardless. Also `correr` waits for `alVencer` at
most 30 s: if it still hangs, the package is killed and late data discarded. The database is queried in
a child, not the gate process, for two reasons: an unresponsive `pg` cannot delay the kill, and `pg`
comes from the PR's tree (the gate, a copy of main, has no dependencies), so its code never runs in the
verdict process. The child gets only `PATH` and `TEST_DATABASE_URL`, and dies with the rest if the gate
is interrupted.

**Main's test listing** is capped at the lesser of 5 minutes and the package cap; if unfinished it is
the same "did not finish" (without counting unrun main tests: unknown, the list is missing) and red.

**If the command finishes on its own during collection**, it did not time out: its result stands,
nothing is killed (its group id might already belong to another) and the trace is deleted before
returning the result.

**What is not written** (`limpieza.mjs`, with its test). In queries, every value: strings (`'…'`,
`E'…'`, `$$…$$`, `$tag$…$tag$`), numbers and comments become `?`; anything left unclosed by the
database's 1024-character query cut is dropped to the end; and if a stray quote remains, the query is
omitted. In command lines and output: URL passwords (`://usuario:clave@`), `NOMBRE=valor` and
`--nombre valor` when the name sounds secret, `Bearer` tokens, and the full value of every environment
variable whose name sounds like a secret or connection, wherever it appears verbatim (not a URL's bare
password: the control's password is `postgres`, and masking it would cover half the text, such as the
connector name; URLs are already masked by form). No environment variable or database URL is written,
and `ps` runs without `e`, which would show process environments. Cleaning free-text output is best
effort: anything neither secret-shaped nor a known variable's value goes undetected. Hence folder 0700
and file 0600.

**A package that did not finish has not lost tests.** `correrVitest` and `listarVitest` return
`noTermino` (package, step, cap, path of the trace) and no `problema`. `index.mjs` produces one reason
per package even if it times out in several steps: "`apps/web` did not finish: the PR's tests went past
the cap of 15 min (N tests of main were left unrun; trace: …)", N from main's list for that package.
Those tests do not count as "disappear". The result **is still red**, cannot be declared, and the
summary says "Packages that did not finish: n". The PR's declarations about that package are not thereby
"unused", but neither do they fix it: the package's red is not declarable. In C's figures (informative)
a hang is a warning with its trace, and the figures name the uncounted package.

_Note of 2026-11-24:_ since [ADR 0139](0139-not-being-able-to-look-is-not-green.md) (part 2, K1), a
package that does not finish in C requires declaring its test files (`igual-con-main-archivo`):
otherwise it is unknown which pass on main.

**The test of the trace uses a real Postgres.** `scripts/compuerta-rastro.test.mjs` provokes a session
waiting on another's lock, with a random key per run, and checks the file includes that session with its
`wait_event` and the query without the value. It requires `TEST_DATABASE_URL` and fails without it (ADR
0107). So `ci.yml`'s `agnostic` job, running `node --test scripts/*.test.mjs`, adds a Postgres 16
service and that variable. The local control already exports it.

_Note of 2026-11-26:_ since [ADR 0170](0170-a-hang-is-cut-by-a-signal-and-a-silent-death-is-named.md), a
vitest exiting on its own without a report also leaves a trace, naming the signal or exit code, and its
main tests do not count as disappeared either. In the gate's tests, deliberately hung processes are cut
when they signal, and `ps` has its own timeout there.

## What is assumed, and what happens if it fails

- **That `ps` and `pg` respond within 20 s.** Otherwise the trace says so and continues; the verdict is
  unchanged.
- **That the cache folder is writable.** Otherwise the package's reason says "no trace (it could not be
  saved…)": it is still unfinished and red, and no data is lost.
- **That the sessions seen belong to this package.** They may not: one server, up to 4 concurrent
  packages. The file says so and attributes none. Readers tell them apart by query and blocking
  relations.
- **That 20 traces suffice.** If not, raise the constant; losing an old one only means not having it.

## Out of scope

- **GitHub Actions does not keep the trace.** It must be uploaded as an artifact, which changes the gate
  step in `ci.yml`.
- The variables `COMPUERTA_RASTROS` and `COMPUERTA_RECOLECCION_MS` are for tests, but the real gate
  honors them too, like other `COMPUERTA_*` ones (point 7 of another change, not fixed here).
- Finding the hang's cause: only possible with a trace from a recurrence.

## For the tasks that follow

- Anyone reading a gate "did not finish" first opens the file named in its reason, and records in
  another change what they see: processes, waiting sessions and ungranted locks.
- A new `correr` call that can genuinely hang and merits a trace passes `alVencer` (today each package's
  vitest and listing do; `biome`, install and `node:test` do not).
- All new text going into the trace passes through `limpieza.mjs`; database queries through
  `limpiarConsulta`. A new writing rule brings its test in `compuerta-rastro.test.mjs`.

## Changes from the review

Own review (Fable 5.2, high effort, 2026-11-23). The review tried to make the trace leak a secret, make
the gate kill something not its own or let something through, and make a wait never end. The following
used to happen and no longer does; each point has a test in `scripts/compuerta-rastro.test.mjs` (point
5's in `scripts/compuerta.test.mjs`), each verified by breaking its fix. All are serious
maintenance-level findings: none loses product data or grants access.

1. **The line split by truncation is no longer written.** Output was cut to 100,000 characters, then
   cleaned line by line. The cut can fall mid-line, leaving `usuario:clave@servidor` from
   `postgres://usuario:clave@servidor`, neither URL-shaped nor any variable's full value. With output
   repeating the URL (a retry loop), the password reached the file in 12 of 73 cut positions. Now the
   first line of truncated output is discarded (`finalDeLaSalida`); a single line over the cap leaves
   nothing.
2. **The whole value after a secret's name is masked.** Only one word after `nombre=` or `nombre:` was
   masked, and quoted names were not matched. Leaking: a JSON password (`"password":"…"`, also escaped
   inside another), `Authorization: Token …` (`Token` masked, key left), `Cookie: a=b; sid=…` and
   space-containing phrases. Now names may be quoted; quoted values are masked to the closing quote
   (without one, to end of line); and after `: ` masking runs to end of line. Text after a quoted value
   is kept.
3. **The database child's output is external data.** The child loads `pg` from the PR's tree, and the
   gate wrote whatever it said unchecked: with a fake `pg`, the database URL with password, raw values
   and fabricated lines (even a fake section) got through. And an unexpected response shape crashed
   collection: the package was left "without a trace", no output or processes. Now `textoDeLaBase`
   validates each field (numbers are numbers; states and lock types are Postgres words; names are
   single, clean, short lines; queries lose their values again) and masks known secrets, which the child
   never receives. Nonconforming values appear as `-`, and a failure there loses only that section.
   Likewise the reporter's notes (written by vitest's process): non-text data no longer crashes
   collection, and a test name with newlines takes one line.
4. **A run does not prune its own traces.** Pruning protected only the latest file. With over 20 traces
   in one run (16 vitest packages, up to four steps each; exactly when the whole machine stalls), the
   first were deleted before the summary showed their paths: of 24, 20 survived. Now the process
   remembers what it wrote and skips them; the next run prunes them.
5. **C's figures name uncounted packages even when only C hangs.** The line named packages unfinished in
   P, A or listing, not C. With a new test finishing on the PR's code but not main's (a hang fix's
   test), it said just "with main's code 0 fail", the line a PR quotes.
6. **Very long lines are cut before cleaning.** `limpiarLinea`'s rules are quadratic on lines without
   spaces. Measured unloaded: 99,000 dots, 4.7 s; base64url, 13.6 s; secret-name fragments, 16.5 s. It
   blocks the process, so no timeout interrupts it, stalling the whole gate per hung package. Now lines
   over 4000 characters are cut first (after masking known values across the whole line), and the half
   word left is discarded, since it cannot be safely cleaned.
7. **The database test neither hangs nor leaks connections on failure.** Waiting for the session to
   block on the lock was unbounded. If it never did (checked with a 1 ms lock timeout on the
   connection), the test was cut at 60 s but the loop lived on: `finally` never ran, three connections
   stayed open and the file's process never ended (still alive at 112 s, until killed). Now the wait has
   a cap that never decides a pass, only a failure. The scenario closes the lock owner before waiting on
   the other session, so teardown does not depend on the release query. Also, a finished test process
   leaves the end-of-run kill list: `after` kills by group id, which might belong to another by then.

**Measured in the review.**

- Main's gate (f384aae, the branch base; main later moved only in docs) against the PR head (fd9b27a),
  within the turn: GREEN, 266 s. P 5661 tests, 0 fail, 0 without assertion, 0 skipped; A 0 packages;
  tests of main 5661, 0 disappear; `node:test` 402; walkthroughs 99 and 99. Matches the PR's claims,
  which declare nothing. That step also runs main's `compuerta.test.mjs` against the PR's code: passes.
- With the review: `scripts/compuerta-rastro.test.mjs` goes from 24 to 32 tests, and
  `scripts/compuerta.test.mjs` adds one. Main's gate on the reviewed branch: GREEN, 255 s, same figures,
  `node:test` 411, no declarations requested.
- Not provocable: the cap killing another's group. With `process.kill` spied, `correr` signals no group
  when the command finishes during collection, when collection times out after the command finished, or
  with `cortarTodo()` during or after; in the control case (really hung command) it signals once, its
  group. The session count right after closing connections did not fail in 700 rounds, 400 on a loaded
  machine.

**Assumptions after the review, and what happens if they fail.**

- **That two concurrent gates do not produce over 20 new traces while one is running.** Each run
  protects only its own. If it happens, the first's summary names a file the second pruned: just that
  trace is lost. Normally gates run one at a time, within the turn.
- **That the output's last line is complete.** The package keeps writing while output is read. A last
  line half-written inside a key would not look like a secret. It is kept because the last line says the
  most about a hang.

**What remains open** (minor findings; go to issues):

- Two concurrent gates can prune each other's in-progress traces (first assumption above). Closing it
  needs one process knowing whether another run is alive.
- Secret forms not recognized: short options (`-pclave`, `-a clave`, `-password clave`), `pwd=` and
  `contraseña=`, self-shaped keys (`sk-…`, `ghp_…`, a JWT, a PEM block), URL passwords with unencoded
  `/` or `@`, and `--password "con espacios"` (`ps` drops quotes: only the first word is masked). In
  queries, unquoted values (`SET x TO valor`) and backslash strings when the server has
  `standard_conforming_strings` off.
- The folder: if `COMPUERTA_RASTROS` names an existing folder (or a link), it is chmodded 0700; and
  relative paths in `XDG_CACHE_HOME` or `COMPUERTA_RASTROS` are accepted, so traces can land inside the
  repo. A package name outside `[A-Za-z0-9_.-]` leaves a trace pruning never deletes.
- Reading the reporter file and writing the trace are blocking calls: with an unresponsive disk,
  `correr`'s 30 s timeout cannot fire (its comment says it does).
- For an unfinished package all its PR declarations count as used, including run-independent ones
  (`afloja`, `supresion`, `config`), even when only A or listing hung. The result is already red; once
  the hang is fixed they are re-examined.
- An unfinished listing's reason says "the tests of main that were left unrun could not be counted",
  though those tests do run in P: what is unknown is whether any disappeared.
- A trace discarded because the command finished has already pruned an old one: 19 remain.
- A hanging `scripts.test` pre-step still counts the package's tests as disappeared (left open by the PR
  as "without a trace", but it also brings back the long reason list).
- An error position in a secret-named file (`session.ts:45:10`) comes out masked (`session.ts:***`): the
  rule reads the filename as a secret name. Pre-existing; the line is lost, nothing extra written.
- In tests: `Candados consultivos concedidos…candados=1` matches any server session, not only the
  test's; and `process.kill(pid, 0)` on a possibly reused pid gives a false red (never green), as does a
  test already in main.
