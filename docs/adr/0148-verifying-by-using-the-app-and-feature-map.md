# 0148. Verifying by using the app: own instance, steps by role and a feature map

Date: 2026-11-25. Status: in main, not reviewed. It does not touch sensitive paths or product code.

## Context

A thread that changed a screen ran tests and walks written beforehand, but did not use the app or leave
evidence. And each thread discovered again where each thing lived. The idea of having in the repo a skill that
drives the real app and a feature map with four fixed sections comes from a public add-on for agents; the text
and the pieces were written from scratch.

## What was decided

1. **The skill** `.claude/skills/verify-mixto/` with a single command, `verificar`. The code is in
   `apps/web/e2e/verificar/`: it uses the app's Playwright and packages, without new dependencies.
2. **An instance of its own, none of those of the walks.** "Reuse `serve.ts`" ended up as reusing its pieces
   (`appEnvironment`, the migrations, `dropReaderStoresIn`, `crearFuente`): `serve.ts` only knows the fixed
   ports and databases, and taking them would slow down the walks of the other threads. It was not changed. The
   verification one takes a free port from the system and a database with the name of the copy's folder plus a
   piece of the whole path. It runs the `server.js` of the `standalone` output, like the walks and like an
   installation, and can reach its Postgres (`CONNECTOR_INSTALLATION_ALLOW=database`, ADR 0121) to connect the
   invented source.
3. **Which version runs.** `/api/health` does not say versions, on purpose. `construir` notes down a
   fingerprint of the sources (also what is not saved in a commit; without walks or tests) next to the
   `BUILD_ID`, and refuses if the sources changed while it was building. `diagnostico` compares commit,
   fingerprint and `BUILD_ID` on disk and in the HTML of `/login`. The `BUILD_ID` alone is not enough: the turbo
   cache is shared between copies and can return a build made in another folder. The database is checked through
   Postgres (there are sessions on the instance's database right after it answered) and through the process
   (open connection to the port of the copy), and not by reading the server's environment: in the real server,
   `ps -wwE` does not show its `DATABASE_URL`.
4. **What is stopped.** What is created is noted down first in `~/.mixto/verificar/<copia>/estado.json` (with a
   schema version; another version is rejected without touching anything, and there is no conversion because 1 is
   the first). A process cannot be noted down before it exists, so `limpiar` does not depend on its number: it
   looks for **the mark**, a file of the instance's temporary folder (different at each startup and noted down
   before launching) that the server inherits open for writing from birth. With `lsof` whoever has it that way
   is found, even if `arrancar` has died right after launching and even if the app is not listening yet. It
   stops those and no other; whoever only reads it does not count. Each one is signaled by its number and its
   start time, and the mark is looked at again after reading the time. Putting the mark in the arguments or in
   the environment was discarded: the app changes its title (`next-server`), which overwrites the arguments `ps`
   shows, and reading the environment of another process changes between systems. The database is dropped
   without `force`. If the database or the account exists and there is no state that explains it, it is not
   touched. And before deleting anything, whoever listens on the instance's port from the app of the copy (or
   from a folder that cannot be read) without having the mark stops the cleanup.
5. **One order at a time per copy.** `construir`, `arrancar`, `manejar`, `fuente` and `limpiar` take the server
   lock of the walks (`withServerLock`) and wait 10 seconds at most. The deletion of what the app creates
   outside its tables also waits for the lock of the walks' cleanups, which has no deadline: `limpiar` cuts it
   at 120 seconds and it can be repeated. Every order first checks that the Postgres address has the port of the
   copy written. `diagnostico` and `base` do not write and take no turn.
6. **Driving in batches, without a resident process.** Each order opens a browser, does its steps and closes
   it; it saves the session and the address. It costs that a form is filled and sent in the same order, and in
   return nothing else is left to clean. Elements are pointed out by role and name, label or text; the app's
   texts, by their language key. Before closing, no writing request (those that are not `GET`) can be left on
   the way: the count is its own because Playwright's `networkidle`, once reached in a document, returns
   instantly. Reads are given 4 seconds: a cut preload may never notify.
7. **The evidence** goes to `~/.mixto/evidencia/<rama>/<hora>-<letras>/`, a new folder per startup; `limpiar`
   does not touch it.
8. **The check** `scripts/check-feature-map.mjs`: red for a screen without a map, for a named screen that does
   not exist, for a file without its four sections, and for not being able to look. A screen only counts if it
   is named in «Cómo se llega». Exceptions with a reason in `unmapped.json`, empty today. It runs with
   `node --test scripts/*.test.mjs`.
9. **Proposals, which the plan did not ask for:** the check also demands that the index and the files match and
   that each cited key be a text in `es` and in `en`; an app test reads all the `V manejar` orders of the map
   (steps, data and keys) and compares the skill's table of steps with that of the helper; and the map adds two
   features to those the issue asked for ("the workspace and its settings" and "one's own account") so that no
   screen is left as an exception.

## What is assumed and what happens if it fails

- The free port stays free until the app takes it. If another takes it first, the server does not start,
  `arrancar` says so and undoes its own. `diagnostico` also demands that whoever listens be the started
  process.
- Two processes do not have the same number, the same start time to the second and the same mark.
- The server process keeps open what it inherits while it lives. If it closed it, or if something deleted the
  temporary folder with the app running, `limpiar` would not see it by the mark; if it listens, the port guard
  prevents dropping its database and says so. In both cases the data are invented.
- Whoever opened the mark for writing would pass for a server. Nothing writes it or names it outside
  `lanzarServidor`, and it is in a temporary folder with a random name.
- `ps` and `lsof` behave as on macOS and Linux. If they are not there or do not answer, the order fails: it is
  not taken as "there is nothing".
- The lock is that of a Postgres session. If that connection drops in the middle of an order, another one could
  get in. None of this touches data of an installation: they are an invented database and files.

## For the tasks that follow

- A change that adds or changes a person's path updates its file of the map and drives the orders it touches.
  The check does not see whether a recipe works.
- The instance is that of server mode, without email and without an identity provider. Verifying serverless
  mode, email or sign-in with a provider would ask for variants of `arrancar`.
- The `@…` keys are read from the Spanish: a verification in English writes the texts.
- A periodic pass could drive all the recipes and correct the map; today there is none.
- If the `construir` orders and the turbo cache become slow, the fingerprint allows skipping the build when
  nothing changed.
