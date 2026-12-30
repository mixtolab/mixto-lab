# 0206. The gate keeps the output of a failing test

Phase and task: Fix

Date: 2026-11-29. Status: accepted. It touches the test gate (ADR 0119): `scripts/compuerta/`.

## What was missing

The gate runs everything in a temporary folder and deletes it whole on finishing, with green or with red.
The report (`.json`) and the writeup (`.reporte`) of each package lived there, and the raw output of each
command was deleted as soon as it was read. Of a failing test only the first line of the reason was left.
That is how the failure of `query-slots-person.test.ts` of 29-Nov at 11:14 was lost: it could not be
known what happened. The same happened with node:test: only the name of the test was left, and that is how the message of a red
of `scripts/compuerta-read.test.mjs` in the control was lost.

## Decision

1. **New argument, `--guardar-en <carpeta>`.** Whoever launches the gate passes it. The gate does not
   know where the local control leaves its record (`~/.mixto/ci-local/`), so it does not guess it.
   Without the argument, it leaves it in a new folder `compuerta-caidas-*` next to `--cuerpo`, which the
   control already passes to it. Without either of the two nothing is saved, and the reason says so.
   If the folder of `--guardar-en` already has something, it is saved in a new one inside it
   (`corrida-*`): runs are not mixed and nothing is overwritten.
2. **When.** Only if the result is red. A test of main that fails in A and the PR declares leaves
   nothing if in the end everything gives green.
3. **What.** Of each package that failed in P, A, C or with load: its `.json`, its `.reporte` and its raw
   output (`.salida.txt`), in one folder per phase (`P/`, `A/`, `C/`, `carga/`). Of each node:test
   file that failed, its raw output (`<archivo con _ por />.salida.txt`), in the folder of the
   same phase: node runs one process per file and leaves no separate report, so the message of the
   failure is there. Failed means that
   it did not finish, left no report, could not be read, its configuration turns off rules, left no
   test or, except in C, had a test that did not pass or a file that did not load. In C, that a new
   test fail with the code of main is the expected thing, so that alone does not count. The packages that
   passed are not saved.
4. **The raw output stays next to its report.** `correr` accepts `salidaEn`: the output goes to that
   file and is not deleted. `correrVitest` puts it in the folder of its phase, next to the `.json`, and
   `correrNode` in the folder it is passed (`carpetaSalida`). Before,
   it went to `compuerta-salidas-*/salida-N.txt` and was deleted as soon as it was read.
5. **Where it is seen.** A line at the end of "Motivos del rojo": "La salida de las pruebas que cayeron
   (P: packages/x, P: scripts/y.test.mjs, …) quedó en <ruta>". A test that already failed without load and
   fails again with load appears in both phases.

## Why this way

- The rest keeps being deleted: the work trees weigh hundreds of megabytes and say nothing about the
  failure. What explains it is the report, the writeup and what vitest printed.
- Copy before deleting, and do not stop deleting: a gate cut by a signal still leaves
  nothing behind (ADR 0119).
- The trace of a package that did not finish (ADR 0129) does not change: it stays in its folder and with its pruning.

## What it does not do

- It does not take a sample of the load or of `pg_stat_activity` at the moment of the failure: the
  watchman knows how to take that, which is not yet in main.
- It does not prune what was saved: whoever asked for it deletes it (the control, with its record).
