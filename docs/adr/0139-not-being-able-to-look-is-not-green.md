# 0139. The checks of the pass: not being able to look is not green

Phase and task: Pass

Date: 2026-11-24. Status: accepted, reviewed. Another pending item (track (a) of the F1–F2 pass), with
another change. It follows [ADR 0119](0119-the-test-gate-from-main.md). It touches the sensitive path
`scripts/compuerta/`. The track has four parts (K14, K1, K2 and K3); this ADR grows with each.

## Part 1: K14 and another change

### The problem

Several gate reads treated "I could not read" as "there is nothing": git with `tolerar` returned an
empty line list or "the file does not exist" on any failure; without biome there was a warning and
green; with the Playwright configuration deleted, walkthroughs were not compared; and a truncated test
list was taken as complete. Conversely, a `gh` network failure reading the PR description went red as if
the PR's fault.

### Decision

**A read that fails is red, with the name of what could not be read.**

- Git: a file's absence in a revision is determined from its tree (`ls-tree`); if tree or content cannot
  be read, it is an error. The diff is requested as text (`--text`), since a PR `.gitattributes`
  (`*.test.ts -diff`) left text rules with no lines to check, and with paths taken literally
  (`--literal-pathspecs`). Diff headers are recognized by position, not by how the line starts.
- An unclosed `compuerta` block is an error.
- Without biome it is red.
- A package's test list is invalid if vitest exits with an error without naming the failed file, its
  report cannot be read or it comes out empty. A tree with no package with tests is red.
- node:test exiting with an error without a failed test in the output read is red.
- The walkthrough list is invalid with load errors or if Playwright exits with an error. Walkthroughs
  without `playwright.config.ts` are red. If the PR removes all walkthroughs or the configuration, all
  disappear (declared like any deleted walkthrough).
- The launcher checks main's tree for the gate: if git cannot read it, it stops red instead of saying
  "main does not bring it yet".

**The PR description is requested up to 5 times**, with 5, 10, 20 and 40 s waits and a 60 s cap per
attempt (at most 6 min 15 s). If none answers, the gate runs nothing, exits with **3** and ends with
`RESULTADO DE LA COMPUERTA: NO SE PUDO LEER LA DESCRIPCIÓN DEL PR`: neither green nor `ROJO`. Same for
an unreadable `--cuerpo` or `--declaracion`. The local check already reads the description with its own
retry (`gh_r`) and stops before starting if it cannot, so it is unchanged. It is the gate's only `gh`
call.

### What it assumes, and what happens if it fails

- That every `gh pr view` failure deserves a retry. A nonexistent PR number is retried too and takes 75
  s to report; no result changes.
- That vitest and Playwright exit non-zero when their list is incomplete. The report's failed files and
  Playwright's load errors are also checked.

### For the tasks that follow

- `~/.mixto/compuerta.sh` is a copy of `scripts/compuerta/lanzador.sh`, outside the repo: once this
  change is in main it must be recopied. Until then the old one keeps working, with the launcher's gap.
- A new gate read does not use `git(..., { tolerar: true })` unless failure is an answer (`esAncestro`),
  and ships with its unreadable-input test in `scripts/compuerta-read.test.mjs`.

## Part 2: K1

### The problem

A new test that also passes without the change proves nothing, and an assertion comparing a value with
itself always passes. The gate already ran new or changed tests against main's code (step C), but only
for figures.

### Decision

**A new or changed test passing on main's code must be declared** (`igual-con-main: <prueba>` or, for
more than three in a file, `igual-con-main-archivo: <archivo>`). The message gives file and line.
Applies to vitest and node:test (`scripts/` and `deploy/`).

- **New:** its name was not in main (following git renames). Main's list is pure main's (vitest) or step
  A's run (node:test).
- **Changed:** it was in main and the PR added, within its span, a non-empty, non-comment line. Each
  test's line comes from vitest (`--includeTaskLocation`) and, for node:test, a custom reporter
  (`reportero-node.mjs`), since TAP lacks it. The span runs from that line to the one closing with the
  same indentation and `;`; in an `it.each`, to where the table starts. If no close is found, it extends
  to end of file.
- An untouched main test in a changed file is not flagged.
- **C stops being merely informative.** What cannot be read (vitest without or with a broken report,
  node:test without results, a file with no test or failure) is red and not declarable. If the run
  against main exceeds its cap or exits with an error without saying what failed, which tests pass is
  unknown, but that is also what a test fixing a hang or an uncaught error does: declared per file
  (`igual-con-main-archivo`). A file that fails to load on main counts as "fails on main", as do tests
  of a package main lacks. A main test with unknown line counts as changed if the PR touched its file.
- `leerTap` unescapes `#` and `\` in names, which the line-aware reporter does not add.

**An assertion comparing a value with itself must be declared** (`contra-si-misma: <archivo>`), and the
message gives each file and line: `expect(x).toBe(x)` (also `toEqual`, `toStrictEqual`, `toMatchObject`)
and `assert.equal`, `strictEqual`, `deepEqual` and `deepStrictEqual` with identically written first two
arguments. Also a conditional whose last branch is the expected value
(`expect(c ? x : a.b).toEqual(a.b)`), another change's shape. Only those the PR writes or touches, on
the test side, on one line or several. Declarable because comparing two identical calls is sometimes a
test that the result is stable. The text is read with `codigo.mjs`, covering strings, templates, regular
expressions and comments; if it cannot (something unclosed), it is red with the file and not declarable.
Two equal literals (`expect(1).toBe(1)`) also count.

### What it assumes, and what happens if it fails

- That tests follow the repo's formatted shape (biome, required by the gate). Otherwise the span comes
  out longer and too much is flagged.
- That a test failing on main's code fails because of the PR's change. If it fails for another reason (a
  service, chance), it is not flagged: the flag is lost, nothing is corrupted.
- That the code reader correctly detects where regular expressions start. A mistake leaving something
  unclosed yields red with the file, never a silent green.
- A test with only removed lines is not seen as changed (lost assertions are flagged by `afloja`).
- Changes outside the test's span go unseen: a helper, a `beforeEach`, separately declared `it.each`
  data. Nor two sides equal in value but written differently.
- Walkthroughs are not run against main; the summary says how many walkthrough files were not checked.

### For the tasks that follow

- The template keeps "your test must fail without your fix": the gate compares against all of main's
  code, not each guard separately.
- A test deliberately pinning existing behavior (a guard) is declared with that reason.

## Part 3: K2

### The problem

A test waiting a fixed time or measuring duration passes on the author's machine and fails on a loaded
one, or vice versa. The gate ignored waits and ran each test only under whatever load existed then.

### Decision

**A PR-added test line that waits or reads the clock must be declared** (`reloj: <archivo>`, with each
file and line in the message). On the test side: `setTimeout`, `setInterval`, `waitForTimeout`, `sleep`,
`delay`, importing `node:timers/promises` and SQL's `pg_sleep` (waits); `Date.now()`,
`performance.now()`, `process.hrtime`, `process.uptime` and `new Date().getTime()` or `.valueOf()`
(measured times). Searched with strings and comments masked, except `pg_sleep`, which lives inside
strings. A file the reader cannot read is red and not declarable.

Caps (`{ timeout: 30_000 }`), comparisons (`toBeLessThan`) and conditional waits (`vi.waitFor`,
`expect.poll`) are not flagged: main has hundreds, and flagging them would make nearly every PR declare
something outside this class. A measured time compared later is caught by the clock-reading line.

**New or changed vitest and node:test files run once more under load**, at the end, after the other
steps. Load is one dedicated CPU process per core (`quemador.mjs`), as these tests have been repeated by
hand (ADR 0104 and 0114). They run on the PR tree with P's flags.

- A test passing unloaded and failing loaded is declared (`falla-con-carga: <prueba>` or
  `falla-con-carga-archivo: <archivo>`, the latter also for a file that fails to load under load). Since
  such a failure may not recur, **its declaration is not reported "unused" when the test passes**: it
  suffices that what it names ran under load. The summary says so. A decision the plan did not make.
- Red and not declarable: the load not starting, a load process dying early, the run leaving no report
  or exiting with an error without saying what failed, a file producing no tests or missing ones that
  ran unloaded, and a package exceeding its cap (ADR 0129).
- Files of packages that did not finish or run in P are skipped under load: already red, waiting again
  would only add their cap.
- Load processes have no deadline: they live while their input is open. The gate stops them on finishing
  or being cut, and if it dies by `kill -9` the system closes the pipe and they exit. Only startup is
  capped (30 s).

### What it assumes, and what happens if it fails

- That a test failing only in the second run fails due to load. If it fails because the first run left
  state, it is labelled "load" though it is "state": red either way.
- That one busy core per process is enough load to expose it. A fragile test may still pass: the flag is
  lost, nothing is corrupted. Disk, network and database are not loaded.
- The load takes the whole machine. The gate runs within its turn (`~/.mixto/ci-local.turno`), so it
  does not starve another heavy job.
- Walkthroughs are not run under load; the summary says how many files were left out.
- The text rule misses waits written otherwise (a custom helper with another name, or inside a string
  run in another process, like `node -e`).

### For the tasks that follow

- A new test wait can almost always be replaced by a condition (`vi.waitFor`, `expect.poll`, a barrier)
  or an injected clock. The declaration is for what cannot.
- Short real-clock deadlines and leases (`leaseMs: 300`) remain unchecked.
- `COMPUERTA_QUEMADORES` and `COMPUERTA_QUEMADOR` are for the gate's tests: with real load, end-to-end
  ones would saturate the machine for others.

## Part 4: K3

### The problem

A run leaving behind a database, role, live query, process or file looks green, and the next one fails.
And two runs using the same port clobber each other.

### Decision

**A literal port in a PR-added test line must be declared** (`puerto: <archivo>`, with each file and
line). Only `apps/web/e2e/env.ts` may write them. Counted: a local address with a port (even inside a
URL used only as data), `port:` or a `…_PORT` constant with a number, `listen(N` and `--port N`. Port 0
and computed ones do not count.

**"No residue" is the last step.** It snapshots before the last run (the PR's files under load) and
checks afterwards. Leftovers are declared per class (`residuo: <clase>`), and the message names each.
Each class defines what belongs to this run:

- **processes:** those still in a run command's group when the command finished (recorded then) and
  still present after the wait;
- **containers:** new ones mounting, or started from, the run's tree or folder;
- **files:** everything `git status` sees in the tree, which started clean (including P's writes;
  git-ignored files are unseen);
- **databases, roles and sessions:** what is new in `TEST_DATABASE_URL` and `TEST_PG17_URL` (a session
  counts if active). Checked if some main `package.json` declares `pg`.

Things still closing get up to 10 s; the step proceeds as soon as nothing remains. Each Postgres
snapshot is taken by a separate process the gate kills at 15 s; git, ps and docker have the same cap.
**Being unable to look is red and not declarable**, and what failed is not retried. The gate neither
kills nor deletes anything it finds. A `residuo` declaration with nothing matching is "unused", like the
others: not declared in advance.

Decisions the plan did not make: the window (the run of the PR's files, so a PR is not charged for what
a test it did not touch leaves), the per-class key (leftover names change every run), and naming a
residue by what it is, not by file and line (for a database or loose file the creating line is unknown;
a process does name its command).

### What it assumes, and what happens if it fails

- That nobody else uses the run's Postgres meanwhile. Otherwise there is one spurious red; nothing is
  deleted.
- That a just-finished leader's group id is not reused before the immediately requested `ps` list. If it
  were, one spurious red; nothing is killed.
- That 10 s suffice for closing things to close. Otherwise one spurious red, which can be declared.

### What it does not look at

- A process detaching into its own group (`detached`). On macOS `ps -E` does not show system programs'
  environment (`sleep`, `sh`), so an environment marker cannot find it.
- A fixed-name database or role already left by P: not new in the last snapshot.
- A container mounting nothing from the run, and writes outside the tree (`/tmp`) or to git-ignored
  files.
- The walkthroughs: the gate does not run them.
- What the suite leaves outside the window: if the PR brings no test files the gate runs, the window is
  empty and only tree files are checked. A process, database or container left by the PR's code, or a
  test helper, while running main's tests in P goes unseen (the review found it; see "Changes from the
  review").
- The run's Redis and S3 bucket: neither keys nor objects.

### For the tasks that follow

- A test needing a port requests 0 and reads the assigned one.
- A per-run `TMPDIR` would attribute temporaries exactly; whether tests tolerate it (longer socket
  paths, tool caches) remains to be measured.
- `COMPUERTA_RESIDUOS_BASE`, `COMPUERTA_RESIDUOS_PLAZO_MS`, `COMPUERTA_RESIDUOS_GRACIA_MS`, `COMPUERTA_DOCKER`
  and `COMPUERTA_PS` are for the gate's tests.

## Changes from the review

Review (25-Nov-2026). One serious maintenance-level finding, fixed as far as possible without changing
the design:

- **"No residue" claimed to have looked without looking.** With a PR with no test files the gate runs,
  no command runs between the snapshots, yet the summary said «se miraron procesos, contenedores,
  archivos, bases, roles, sesiones; quedaron 0». A code-only PR whose code leaves a live process each
  time main's tests use it got green with that sentence (reproduced: three live processes at the end).
  Now the watcher counts commands finished while watching; at zero, the step checks only tree files and
  the summary says it ran no PR test. It stays green: that case is outside this window. Test: «un PR sin
  archivos de prueba no dice que miró los procesos que deja la suite».
- **The figures omitted a test file the gate does not run.** A test file outside a vitest package and
  not node:test in `scripts/` or `deploy/` (e.g. `deploy/server/…`) runs in no step, while the summary
  said «el PR no agrega ni cambia archivos de prueba». Now it names them. Test: «un archivo de prueba
  que la compuerta no corre se nombra…».

**Left open (design):** the "No residue" window is only the loaded run of the PR's files. The most
common leaks come from code or a helper and run in P's main tests. Proposal: a second window around P
(never C, where PR tests run against main's code and may legitimately leave things), after measuring
once which processes P leaves on main; what it leaves today gets fixed or stays on the K3 list.

**Note (2026-11-26).** [ADR 0179](0179-the-main-tree-only-receives-tests-main-can-run.md) changes two
things in C. A test in a package main has that names test-side code of a package main lacks no longer
counts as "fails on main": it is not run in C and is declared per file (`igual-con-main-archivo`). And a
node:test file that fails to load on main counts its tests (those run in P), not one.
