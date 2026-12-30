# 0170. A test hang is cut by notice, and a death without a report is named

Phase and task: Fix

Date: 2026-11-26. Status: accepted, reviewed. Maintenance fix, part of another change (class
K2). It touches a sensitive path (`scripts/compuerta/` and its test): it carries its own review. It follows
ADRs [0119](0119-the-test-gate-from-main.md),
[0129](0129-the-trace-of-a-package-that-did-not-finish.md) and [0139](0139-not-being-able-to-look-is-not-green.md).

## What was happening

In the control (26-Nov-2026) «un paquete colgado no terminó…» of
`scripts/compuerta.test.mjs` failed. Another change explains it so: with the machine loaded, the healthy packages did not
make it within the cap of 20 s. **The log does not support it**
(`~/.mixto/ci-local/pr-638-2b3db2d.log`):

- The test failed at 22 s. When it passes it takes some 45 s (in the same log, 45,017 ms): a
  cut of 20 s in P and another in C. The phases go in series and C did cut at 20 s, so P could not
  have used up its cap.
- If a healthy package had passed the cap, the output would say it did not finish and its tests would not
  count as vanished (ADR 0129). Those of `uno` and those of `tres` came out as vanished.

From that it is inferred that P ended without tests and without expiring: its vitest died or did not start. The line that
said so was left out, because the test showed only the last 3000 characters of the output. **That
death is still unexplained.** This ADR does not fix it: it makes it be seen next time.

Apart from that, the clock dependency another change describes does exist and is demonstrated without load: with the
vitest of a single package starting 25 s late, three of these tests give red with main's
code (see "Measured").

## Decision

**1. What is hung on purpose is cut when it gives notice.** `COMPUERTA_CORTE_POR_AVISO=<carpeta>` is a
seam for the tests of the gate. With it, each run and each listing of vitest receives in
`COMPUERTA_AVISO` a file of its own, with a random name, inside that folder. Creating it expires that
command by the same path as its cap: the trace is collected and its group is killed. The fake
test gives notice only after the reporter noted that it started, so that the trace can name it.
The reason says "se cortó porque avisó que estaba colgado", not "pasó el tope".

Without the variable nothing changes: there is no notice, no command receives `COMPUERTA_AVISO` and only the
cap cuts. The PR cannot set it: the gate reads it from its own environment, that of the control. And a notice
can only cut earlier, which is red (or, in C, asks to be declared); it never gives a green.

What in those tests has to answer no longer competes against a short deadline: `COMPUERTA_PS_MS`
(the deadline of `ps` on collecting the trace, before the lesser of 5 s and that of the collection) and
`COMPUERTA_ALVENCER_MS` (how long the cut waits for its trace, 30 s) are changed only by the tests. The
deadline of the database stays at 3 s in them because their database never answers: the result does not depend on
how long it is. The cap per package stays at that of the other tests of the file, 3 min, as a net.

**The real clock cap has its test**, without the seam: a vitest that does not finish in any
package or step. There is no healthy work the load can leave out, so it does not depend on the
machine.

**2. A vitest that ends without a report is named** (asked by the orchestrator, for another change). The reason
says the phase and how it ended: the signal (`signalCode`), the exit code or why it did not start. With
a code greater than 128 it adds which signal it usually hides: a shell whose child dies by a signal exits
so, without a signal of its own. It leaves a trace like that of ADR 0129, with that datum, the output, the processes
left in its group and what the database says. It holds for running and for listing.

In P, the main tests of that package **no longer count as vanished**: a reason comes out with
how many were left without running, and the figures count them apart. What is declared of that package is not left
"without use". It is still red and is not declared. If what died was the listing, the reason says that it
could not be counted, not "0".

**3. The failures of `compuerta.test.mjs` show all the reasons for red** and afterwards the end of the
output.

## Measured

Commands from the root, inside the turn. The harness uses `arrancarCarga` of
`scripts/compuerta/carga.mjs` and runs `node --test --test-name-pattern=<las pruebas>
scripts/compuerta.test.mjs` ten times.

- **The failure did not reproduce with the harness**, with main's code (`010a6fb`): 0 failures in
  10 laps with 12 burners (1 min load between 30 and 87) and 0 in 10 with 48
  (`COMPUERTA_QUEMADORES=48`; between 119 and 167). They were the seven tests that have a deadline or a
  hang, alone: not the whole file or the others of `node --test`.
- **The fixed delay.** A `COMPUERTA_VITEST` that waits 25 s before starting the vitest of a single
  package, with the six tests that used a short cap. With main's code they give red: with the
  delay in `uno`, «se cuelga solo con la máquina cargada» and «se cuelga en dos pasos»; with the
  delay in `tres`, «un paquete colgado no terminó» and «se cuelga solo con la máquina cargada».
- The other three (the listing, hiding a deletion and hanging only against main) tolerate the delay:
  their assertions do not tell a cut by slowness from one by hang, so they could pass without
  having provoked theirs. They have the same cause and go the same.
- «El tope corta un comando colgado aunque un proceso suelto…» gave 10 s for node to start and
  print. Now it gives notice after printing.

The figures of the new code are in the PR and in the log.

## What is assumed, and what happens if it fails

- **That the whole run of each test fits in the test's own deadline** (150 or 200 s), and each
  healthy package in the cap of 3 min of the whole file. They are nets, not deadlines these tests
  wait for. In the 10 laps with the harness the longest took 9.1 s; with the start of a package
  delayed 25 s, 106 s, because the delay adds up at each step. If it fails, the test gives red.
- **That vitest tells the reporter that a test started while it is still running.** The
  fake test waits for that note before giving notice. If it did not arrive, it does not give notice and the test expires
  its own deadline: red.
- **That the group number of a dead vitest did not pass to another process** on listing the processes of the
  trace. There they are only read, nothing is killed. If it did, the trace shows a foreign process.

None of this touches data.

## For the tasks that follow

- A test of the gate that hangs something uses `cuelgue()` and gives notice (`COLGARSE`). It is not given a
  short `COMPUERTA_LIMITE_MS` unless **everything** that cap cuts is hung.
- The next time P is left without tests, the reason brings the signal and the path of the trace: it goes to another change.
- The tests of `compuerta.test.mjs` bring up their fake services in the same process that runs
  them, and the gate gives them 4 s to answer (`comprobarServicios`). While a test builds its
  repo with `git` without releasing the process, those servers do not answer. It was not seen to fail; if it happens, the
  way is to take the servers out to a separate process.
- The previous step of the `scripts.test` and `node:test` say how they ended only in part (the previous step
  yes; `node:test` does not yet name the signal).

## Changes from the review

Reviewed by: Opus 5.5, high (26-Nov-2026). **Nothing serious:** the gate does not loosen. It does not change code; it leaves
one minor item and three observations. Everything was run inside the turn, on the tip `71a5137`.

**A vitest that dies is still red, and the reason says how.** A wrapper put in
`COMPUERTA_VITEST` launches the real vitest in `packages/uno`. When the reporter notes the first
test that starts, it kills it, and afterwards dies itself with SIGTERM, with SIGKILL or with `exit 0`. For A
it waits 2 s: there the code of the PR takes 6 s. The wrapper checks that the report did not yet
exist. It was tried at each step: the list of main, P, A, C and the run with load.

- The 15 cases give red. The reason says "lo mató la señal SIGTERM", "lo mató la señal SIGKILL" or
  "salió con 0, sin señal", and brings the path of the trace.
- In P "N pruebas de main quedaron sin correr" comes out and none as "desaparece".
- In C it cannot be declared: "No se pudo mirar qué pruebas pasan con el código de main".
- A configuration with broken syntax and one that imports a package that does not exist give red with
  "no arrancó".
- **Deleting a test and making the package not report does not serve to hide it.** The case tried
  deletes `resta.test.ts`, puts `process.exit(0)` in the configuration and declares `quita-archivo` and
  `config`. It gives red "vitest no dejó informe en la fase P (salió con 0…)", which is not declared.
- Killing vitest directly with TERM, INT or HUP leaves no JSON report (vitest 5.1).

**The new variables cannot be set by a PR.** `ajuste()` and `recogerRastro` read them from the
environment of the gate. `compuerta.sh` takes the gate out of main with `git archive`.
`ci-local.sh` and `entorno-base.sh` set no `COMPUERTA_*` and read no files of the tree.

If the control had them set, `COMPUERTA_PS_MS` and `COMPUERTA_ALVENCER_MS` only change what
the trace brings. `COMPUERTA_CORTE_POR_AVISO` lets a test cut itself, which is the
same as hanging up to the cap. That gives red, except in C, where it was already declared. None of the
three weighs more than `COMPUERTA_LIMITE_MS`, which already existed. Without a notice the cap cuts: it is tested by «sin la
costura, el tope de reloj…».

**The done condition is met on the tip.** With the harness of the PR and 12 burners (1 min load
between 23 and 46), the nine tests of hang, cap and death passed 90 of 90 in 10
laps. «Un paquete colgado no terminó» took between 7.8 and 11.8 s.

Two mutations, each with its tests:

- M5, a reason per step instead of one per package: «dos pasos» gives red.
- M1, P stops setting aside the tests of the hung package: «un paquete colgado no terminó» gives red.

`node --test` over `compuerta`, `compuerta-rastro`, `-k1`, `-k2`, `-k3` and `-lectura` gave 166 of
166.

**The cost.** The gate of this PR on its own tip took 622 s. That of main, in the control, took 470 s, and in that of another change, 324 s. By phase, the list and P take the same (P: 155 s
against 147 s). The difference is in node:test (242 s against 149 s) and in the run with load
(164 s against 28 s). There the new or changed tests of the PR run again, and this PR changes
`compuerta.test.mjs`. On the healthy path, the gate adds no work: without the seam there is no
notice or polling, and the trace is only collected when the report is missing. That run gave red because of my
environment, not because of the PR: the Postgres 17 of my copy cut the connection.

**Minor (K6b).** A vitest that leaves its report and afterwards dies by a signal does not say it well. On
listing, it says "vitest salió con 1 sin decir qué archivo falló", without the signal. On running, it says "vitest
salió con 1 … (lo mató la señal SIGTERM, sin código de salida)", which contradicts itself. Both give
red. The cause:

- `terminar(codigo ?? 1, …)` in `ejecutar.mjs:276` keeps a 1 nobody returned.
- The message of the list (`ejecutar.mjs:662`) does not use `comoTermino`.

This ADR says that naming how it ended "holds for running and for listing". A test in
the `describe` of this ADR would catch it: a `COMPUERTA_VITEST` that leaves the report and kills itself with SIGTERM, on
listing and on running. The reason would have to name SIGTERM and not say "salió con 1".

**Observations** (without a concrete failure):

- No test takes care that a vitest **with** a report leave no trace. The two of `compuerta-rastro`
  that asked for the empty folder were of a vitest without a report, so that coverage was not lost.
  Today the code does not do it.
- In C, a vitest that leaves its report and exits non-zero without a failure is declared per file,
  even if a signal killed it. It is the previous rule (`sinExplicacion`); this PR only adds
  the signal to the text.
- The reason of the `reloj` declaration names the two waits the rule marks (the 60 s net of the
  `after` and the 50 ms polling). The 20 ms polling of `COLGARSE` goes in a string, and the rule does not
  mark it.

## Note of 26-Nov-2026: the seam reaches the trace tests

The test «un paquete que pasa su tope…» of `scripts/compuerta-rastro.test.mjs` failed in the scripts
step with the machine loaded: it demanded that the fake vitest write its line before a cap
of 1.5 s. Now, in that file, the same as above holds, without changing the gate:

- What is hung gives notice when what the trace has to show is already true (the line written and the
  loose process visible in `ps`). `limiteMs` is left as a net (120 s). It holds for `correrVitest`,
  `listarVitest` and the two tests of `correr` that demanded an output before the cap.
- Where it is asserted which processes there are in the trace, `ps` carries `COMPUERTA_PS_MS` of 30 s.
- The race "it ended by itself while being collected" is built with two facts: the fake vitest does not exit
  until the collection starts, and the fake `pg` does not answer until the former no longer exists.
- "No process was left" waits for them to go, with a cap.

The real clock cap is still tested by «sin la costura, el tope de reloj…»
(`compuerta.test.mjs`) and «si termina solo mientras se recoge…» (`correr`). The figures are in the
PR and in the internal record.

**What is assumed, and what happens if it fails:** that collecting the trace fits in the 30 s the cut waits for it
(in these tests, which run the gate in their own process, that deadline is the usual one) and that
a `node` that looks at a real database starts and answers within the 20 s of the collection. They are nets. If
they fail, the test gives red; nothing touches data.
