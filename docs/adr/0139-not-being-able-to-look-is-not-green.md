# 0139. The checks of the pass: not being able to look is not green

Date: 2026-11-24. Status: accepted, reviewed. Another pending item (track (a) of the pass between F1 and F2),
with another change. It follows [ADR 0119](0119-the-test-gate-from-main.md). It touches the sensitive path
`scripts/compuerta/`. The track goes in four parts (K14, K1, K2 and K3); this ADR is completed with each one.

## Part 1: K14 and another change

### The problem

Several reads of the gate treated "I could not read" as "there is nothing": git with `tolerar` returned an empty
list of lines or "the file does not exist" on any failure; without biome there was a warning and green; with the
Playwright configuration deleted, the walks were not compared; and a cut list of tests was taken as whole. The
other way round, a network failure of `gh` on reading the PR description went red as if it were the PR's.

### Decision

**A read that fails is red, with the name of what could not be read.**

- Git: that a file does not exist in a revision is said by its tree (`ls-tree`); if the tree or the content
  cannot be read, it is an error. The diff is asked for as text (`--text`), because a `.gitattributes` of the PR
  (`*.test.ts -diff`) left the text rules without a single line to look at, and with the paths taken literally
  (`--literal-pathspecs`). The diff headers are recognized by their place and not by how the line starts.
- A `compuerta` block opened and not closed is an error.
- Without biome it is red.
- The list of a package's tests does not hold if vitest exits badly without saying which file failed, if its
  report cannot be read or if it comes out empty. A tree without any package with tests is red.
- node:test that exits badly without a failed test in the output that was read is red.
- The list of walks does not hold with load errors or if Playwright exits badly. Having walks without
  `playwright.config.ts` is red. If the PR is left without walks or configuration, they all disappear (they are
  declared like any deleted walk).
- The launcher asks main's tree whether it brings the gate: if git cannot read it, it stops in red instead of
  saying "main does not bring it yet".

**The PR description is asked for up to 5 times**, with waits of 5, 10, 20 and 40 s and a cap of 60 s per
attempt (at most 6 min 15 s). If none answers, the gate runs nothing, exits with **3** and ends with
`RESULTADO DE LA COMPUERTA: NO SE PUDO LEER LA DESCRIPCIÓN DEL PR`: neither green nor `ROJO`. The same with a
`--cuerpo` or `--declaracion` that cannot be read. The local check already reads the description with its own
retry (`gh_r`) and stops before starting if it cannot, so it does not change. It is the only call to `gh` of the
gate.

### What it assumes, and what happens if it fails

- That every failure of `gh pr view` deserves a retry. A PR number that does not exist is retried all the same
  and takes 75 s to say so; it changes no result.
- That vitest and Playwright exit with a non-zero code when their list is left half done. Besides, the failed
  files of the report and Playwright's load errors are looked at.

### For the tasks that follow

- `~/.mixto/compuerta.sh` is a copy of `scripts/compuerta/lanzador.sh`, outside the repo: when this change is in
  main it has to be copied again. While it is not copied, the previous one keeps working, with the launcher's
  hole.
- A new read of the gate does not use `git(..., { tolerar: true })` unless the failure is an answer
  (`esAncestro`), and comes in with its unreadable-input test in `scripts/compuerta-read.test.mjs`.

## Part 2: K1

### The problem

A new test that also passes without the change proves nothing, and an assertion that compares a value with
itself always passes. The gate already ran the new or changed tests against main's code (step C), but only to
give figures.

### Decision

**A new or changed test that passes with main's code is declared** (`igual-con-main: <prueba>` or, with more
than three in a file, `igual-con-main-archivo: <archivo>`). The message brings the file and the line. It holds
for vitest and for node:test (`scripts/` and `deploy/`).

- **New:** its name was not in main (following git's renames). Main's list is that of pure main (vitest) or that
  of the run of step A (node:test).
- **Changed:** it was in main and the PR added, within its stretch, a line that is not empty or a comment. The
  line of each test is said by vitest (`--includeTaskLocation`) and, for node:test, by a reporter of its own
  (`reportero-node.mjs`), because TAP does not bring it. The stretch goes from that line to the one that closes
  with the same indentation and `;`; in an `it.each`, it goes up to where the table starts. If the close is not
  found, it reaches the end of the file.
- A main test left untouched in a changed file is not marked.
- **C stops being informative.** What cannot be read (vitest without a report or with a broken report,
  node:test without results, a file without any test or failure) is red and is not declared. If the run against
  main goes past its cap or exits badly without saying what failed, it is not known which pass, but it is also
  what the test of a fix of a hang or of an uncaught error does: it is declared per file
  (`igual-con-main-archivo`). A file that does not load with main counts as "fails with main", the same as the
  tests of a package main does not have. A main test whose line is not known is taken as changed if the PR
  touched its file.
- `leerTap` removes the escape of `#` and `\` from names, which the reporter with lines does not put.

**An assertion that compares a value with itself is declared** (`contra-si-misma: <archivo>`), and the message
brings each file and line: `expect(x).toBe(x)` (also `toEqual`, `toStrictEqual` and `toMatchObject`) and
`assert.equal`, `strictEqual`, `deepEqual` and `deepStrictEqual` with the first two arguments written the same.
Also a conditional whose last branch is the expected thing (`expect(c ? x : a.b).toEqual(a.b)`), which is the
shape of another change. Only those the PR writes or touches, on the test side, and whether split over several
lines or not. It can be declared because comparing two equal calls is sometimes a test that the result does not
change. The text is read with `codigo.mjs`, which covers strings, templates, regular expressions and comments;
if it cannot (something unclosed), it is red with the file and is not declared. Two equal literals
(`expect(1).toBe(1)`) count too.

### What it assumes, and what happens if it fails

- That the tests follow the shape the repo's format leaves (biome, which the gate demands). With another, the
  stretch comes out longer and too much is marked.
- That a test that fails with main's code fails because of what the PR changed. If it fails for another reason (a
  service, chance), it is not marked: the mark is lost, nothing is corrupted.
- That the code reader recognizes well where a regular expression starts. If it is wrong about something
  unclosed, it is a red with the file, never a silent green.
- A test to which lines are only removed is not seen as changed (if it loses assertions, the `afloja` mark
  flags it).
- A change outside the test's stretch is not seen: a helper, a `beforeEach`, the data of an `it.each` declared
  apart. Nor two sides equal in value and written differently.
- The walks are not run against main; the summary says how many walk files were left unlooked at.

### For the tasks that follow

- The rule "your test has to fail without your fix" stays in the template: the gate compares with all of main's
  code, not with each guard separately.
- A test that on purpose pins down a behavior that was already there (a guard) is declared with that reason.

## Part 3: K2

### The problem

A test that waits a fixed while or measures how long something took passes on the machine of whoever writes it
and fails on a loaded one, or the other way round. The gate did not look at waits, and ran each test only with
whatever load there was at that moment.

### Decision

**A test line the PR adds that waits or reads the clock is declared** (`reloj: <archivo>`, with each file and
line in the message). On the test side: `setTimeout`, `setInterval`, `waitForTimeout`, `sleep`, `delay`, the
import of `node:timers/promises` and SQL's `pg_sleep` (waits); `Date.now()`, `performance.now()`,
`process.hrtime`, `process.uptime` and `new Date().getTime()` or `.valueOf()` (measured times). It is looked for
with strings and comments covered, except `pg_sleep`, which goes inside a string. A file the reader cannot read
is red and is not declared.

Caps (`{ timeout: 30_000 }`), comparisons (`toBeLessThan`) and waits with a condition (`vi.waitFor`,
`expect.poll`) are not marked: there are hundreds in main, and marking them would make almost every PR declare
something that is not of this class. A measured time that is compared later is seen by the line that reads the
clock.

**The new or changed test files, of vitest and of node:test, are run one more time with the machine loaded**, at
the end, when the other steps have already finished. Loaded is one CPU process of its own per core
(`quemador.mjs`), which is how these tests have been repeated by hand (ADR 0104 and 0114). They run over the PR
tree with the same flags as in P.

- A test that passed without load and fails with it is declared (`falla-con-carga: <prueba>` or
  `falla-con-carga-archivo: <archivo>`, this one also for a file that under load does not load). Since such a
  failure may not repeat, **its declaration is not left "unused" when the test passes**: it is enough that what
  it names has run under load. The summary says so. It is a decision the plan did not set.
- It is red and not declared: that the load does not start, that a load process dies before the end, that the run
  leaves no report or exits badly without saying what failed, that a file leaves no test or is missing tests
  that ran without load, and that a package goes past its cap (ADR 0129).
- The files of a package that in P did not finish or could not be run are not run under load: it is already red,
  and waiting for it again would only add its cap.
- The load processes have no deadline: they live while their input stays open. The gate stops them on finishing
  or on being cut, and if it dies with `kill -9` the system closes the pipe and they end on their own. Only
  their startup has a cap (30 s).

### What it assumes, and what happens if it fails

- That a test that fails only in the second run fails because of the load. If it fails because the first one left
  state, it is named "load" while being "state": it is a red all the same.
- That one busy core per process is enough load for it to be seen. A fragile test can pass all the same: the
  mark is lost, nothing is corrupted. It does not load the disk, the network or the database.
- The load takes the whole machine. The gate runs within the turn (`~/.mixto/ci-local.turno`), so it does not
  take the machine away from another heavy job.
- The walks are not run under load; the summary says how many files were left out.
- The text rule does not see a wait written another way (a helper of its own with another name, or inside a
  string that runs in another process, like `node -e`).

### For the tasks that follow

- A new wait in a test can almost always be changed for a condition (`vi.waitFor`, `expect.poll`, a barrier) or
  an injected clock. The declaration is for what cannot.
- The short real-clock deadlines and leases (`leaseMs: 300`) remain unchecked.
- `COMPUERTA_QUEMADORES` and `COMPUERTA_QUEMADOR` are for the gate's tests: with real load, the end-to-end ones
  would saturate the machine for the others.

## Part 4: K3

### The problem

A run that leaves a database, a role, a live query, a process or a file looks green, and the one that fails is
the next. And two runs that write the same port trample each other.

### Decision

**A port written in a test line the PR adds is declared** (`puerto: <archivo>`, with each file and line). The
only file that can write them is `apps/web/e2e/env.ts`. What counts is an address of this machine with a port
(also inside a URL that is only a piece of data), `port:` or a `…_PORT` constant with a number, `listen(N` and
`--port N`. Port 0 and computed ones do not.

**"No residue" is the last step.** It takes a snapshot before the last run (that of the PR's files, under load)
and looks afterwards. What is left is declared per class (`residuo: <clase>`), and the message names each thing.
Each class says what belongs to this run:

- **processes:** those that were still in the group of a command of that run when the command finished (they are
  noted down at that moment) and that are still there after the wait;
- **containers:** the new ones that mount, or were started from, the tree or the folder of the run;
- **files:** everything `git status` sees in the tree, which started clean (also what P wrote; what git ignores
  is not seen);
- **databases, roles and sessions:** what is new in `TEST_DATABASE_URL` and `TEST_PG17_URL` (a session counts if
  it is doing something). They are looked at if some `package.json` of main declares `pg`.

What is closing is given up to 10 s; the step goes on as soon as nothing is left. The snapshot of each Postgres
is taken by a separate process the gate cuts at 15 s; git, ps and docker have the same cap. **Not being able to
look is red and is not declared**, and what failed is not waited for again. The gate neither kills nor deletes
anything it finds. A `residuo` declaration without anything that corresponds to it is left "unused", like the
others: it is not declared beforehand.

Decisions the plan did not set: the window (the run of the PR's files, so as not to charge a PR with what a test
it does not touch leaves), the key per class (the names of what is left change in each run), and that a residue
is named for what it is and not by a file and a line (of a database or a loose file it is not known which line
left it; a process does say which command left it).

### What it assumes, and what happens if it fails

- That nobody else uses the run's Postgres while it runs. If another uses it, there is one red too many; nothing
  is deleted.
- That the number of a group whose leader has just finished does not pass to another before the `ps` list, which
  is asked for right away. If it happened, there is one red too many; nothing is killed.
- That 10 s are enough for what is closing to close. If not, there is one red too many, which can be declared.

### What it does not look at

- A process that splits off into its own group (`detached`). On macOS `ps -E` does not show the environment of
  system programs (`sleep`, `sh`), so a mark in the environment is no use to find it.
- A database or a role with a fixed name that P already left: in the last snapshot it is not new.
- A container that mounts nothing of the run, and what is written outside the tree (`/tmp`) or in a file git
  ignores.
- The walks: the gate does not run them.
- What the suite leaves outside the window: if the PR brings no test files the gate runs, the window is left
  empty and only the tree's files are looked at. A process, a database or a container that the PR's code, or a
  test helper, leaves on running main's tests in P is not seen (the review found it; see "Changes from the
  review").
- Redis and the S3 bucket of the run: neither their keys nor their objects.

### For the tasks that follow

- A test that needs a port asks for 0 and reads which one it got.
- A `TMPDIR` of its own per run would give exact attribution of temporaries; it remains to be measured whether
  the tests stand it (longer socket paths, tool caches).
- `COMPUERTA_RESIDUOS_BASE`, `COMPUERTA_RESIDUOS_PLAZO_MS`, `COMPUERTA_RESIDUOS_GRACIA_MS`, `COMPUERTA_DOCKER`
  and `COMPUERTA_PS` are for the gate's tests.

## Changes from the review

Review (25-Nov-2026). One serious, of maintenance, fixed as far as could be done without changing the design:

- **"No residue" said it looked without having looked.** With a PR without test files the gate runs, no command
  runs between the two snapshots, and the summary still said «se miraron procesos, contenedores, archivos,
  bases, roles, sesiones; quedaron 0». A PR that only changes code, and whose code leaves a live process each
  time main's tests use it, gave green with that sentence (reproduced: three live processes on finishing). Now
  the watcher counts the commands that finished while it was looking; with zero, the step looks only at the
  tree's files and the summary says it ran no test of the PR. It stays green: that case is not of this window.
  Test: «un PR sin archivos de prueba no dice que miró los procesos que deja la suite».
- **The figures kept quiet about a test file the gate does not run.** A test file outside a package with vitest
  and that is not node:test of `scripts/` or `deploy/` (for example `deploy/server/…`) does not run in any step,
  and the summary said «el PR no agrega ni cambia archivos de prueba». Now it names them. Test: «un archivo de
  prueba que la compuerta no corre se nombra…».

**Left open, of design:** the window of "No residue" is only the run under load of the PR's files. The leaks
that happen most come from the code or from a helper, and main's tests in P run them. A proposal: a second
window around P (never of C, where the PR's tests run against main's code and can leave things with reason),
after measuring once which processes P leaves on main; what it leaves today is fixed or stays on the K3 list.

**Note (2026-11-26).** [ADR 0179](0179-the-main-tree-only-receives-tests-main-can-run.md) changes two things of
C. A test of a package main has that names something on the test side of a package main does not have no longer
counts as "fails with main": it is not run in C and is declared per file (`igual-con-main-archivo`). And a
node:test file that does not load with main counts its tests (those that ran in P), not a single one.
