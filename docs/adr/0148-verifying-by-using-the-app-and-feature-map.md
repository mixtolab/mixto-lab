# 0148. Verifying by using the app: own instance, steps by role and a feature map

Phase and task: Pass

Date: 2026-11-25. Status: in main, not reviewed. It does not touch sensitive paths or product code.

## Context

A thread changing a screen ran prewritten tests and walkthroughs, but did not use the app or leave
evidence. And every thread rediscovered where things lived. The idea of an in-repo skill driving the
real app plus a feature map with four fixed sections comes from a public agent add-on; text and pieces
were written from scratch.

## What was decided

1. **The skill** `.claude/skills/verify-mixto/` with one command, `verificar`. Code in
   `apps/web/e2e/verificar/`, using the app's Playwright and packages, no new dependencies.
2. **Its own instance, none of the walkthroughs'.** "Reusing `serve.ts`" became reusing its pieces
   (`appEnvironment`, migrations, `dropReaderStoresIn`, `crearFuente`): `serve.ts` only knows fixed
   ports and databases, and taking them would slow other threads' walkthroughs. It was not changed. The
   verification instance takes a free system port and a database named after the copy's folder plus a
   piece of the full path. It runs the `standalone` `server.js`, like walkthroughs and installations,
   and may reach its Postgres (`CONNECTOR_INSTALLATION_ALLOW=database`, ADR 0121) to connect the
   invented source.
3. **Which version runs.** `/api/health` deliberately reports no versions. `construir` records a source
   fingerprint (including uncommitted files; excluding walkthroughs and tests) beside the `BUILD_ID`,
   and refuses if sources changed during the build. `diagnostico` compares commit, fingerprint and
   `BUILD_ID` on disk and in `/login`'s HTML. `BUILD_ID` alone is not enough: turbo cache is shared
   across copies and may return another folder's build. The database is checked via Postgres (sessions
   on the instance database right after it answered) and via the process (an open connection to the
   copy's port), not by reading the server environment: on the real server, `ps -wwE` does not show its
   `DATABASE_URL`.
4. **What gets stopped.** Everything created is recorded first in
   `~/.mixto/verificar/<copia>/estado.json` (schema-versioned; another version is rejected untouched,
   with no conversion since 1 is the first). A process cannot be recorded before existing, so `limpiar`
   does not depend on its pid: it looks for **the mark**, a file in the instance's temp folder (new each
   start, recorded before launch) that the server inherits open for writing from birth. `lsof` finds
   whoever holds it that way, even if `arrancar` died right after launching and the app is not listening
   yet. It stops those and no others; read-only holders do not count. Each is signalled by pid and start
   time, and the mark is rechecked after reading the time. Putting the mark in arguments or environment
   was rejected: the app changes its title (`next-server`), overwriting the arguments `ps` shows, and
   reading another process's environment differs across systems. The database is dropped without
   `force`. A database or account existing with no state explaining it is left alone. And before
   deleting anything, any process of the copy's app (or of an unreadable folder) listening on the
   instance port without the mark stops the cleanup.
5. **One command at a time per copy.** `construir`, `arrancar`, `manejar`, `fuente` and `limpiar` take
   the walkthroughs' server lock (`withServerLock`), waiting at most 10 seconds. Deleting what the app
   creates outside its tables also waits for the walkthroughs' cleanup lock, which has no deadline:
   `limpiar` cuts it at 120 seconds and can be rerun. Every command first checks the Postgres address
   includes the copy's port. `diagnostico` and `base` write nothing and take no turn.
6. **Batch driving, no resident process.** Each command opens a browser, performs its steps and closes
   it; it saves session and address. The cost: a form is filled and submitted in one command; in return
   nothing else needs cleanup. Elements are targeted by role and name, label or text; app texts, by
   language key. Before closing, no write request (non-`GET`) may be in flight: it counts its own
   because Playwright's `networkidle`, once reached in a document, returns immediately. Reads get 4
   seconds: a cancelled preload may never notify.
7. **The evidence** goes to `~/.mixto/evidencia/<rama>/<hora>-<letras>/`, a new folder per startup;
   `limpiar` leaves it.
8. **The check** `scripts/check-feature-map.mjs`: red for an unmapped screen, a named nonexistent
   screen, a file lacking its four sections, and being unable to look. A screen counts only if named in
   «Cómo se llega». Exceptions with reasons in `unmapped.json`, empty today. Runs with
   `node --test scripts/*.test.mjs`.
9. **Proposals, not requested by the plan:** the check also requires the index and files to match and
   each cited key to be a text in `es` and `en`; an app test reads all the map's `V manejar` commands
   (steps, data and keys) and compares the skill's step table with the helper's; and the map adds two
   features to the issue's ("the workspace and its settings" and "one's own account") so no screen is
   left as an exception.

## What is assumed and what happens if it fails

- The free port stays free until the app takes it. If another takes it first, the server does not start,
  `arrancar` says so and undoes its own work. `diagnostico` also requires the listener to be the started
  process.
- No two processes share pid, start time to the second and mark.
- The server process keeps inherited files open while alive. If it closed the mark, or something deleted
  the temp folder with the app running, `limpiar` would not find it by mark; if it listens, the port
  guard prevents dropping its database and says so. Either way the data is invented.
- Anyone opening the mark for writing would pass as a server. Nothing writes or names it outside
  `lanzarServidor`, and it sits in a randomly named temp folder.
- `ps` and `lsof` behave as on macOS and Linux. If missing or unresponsive, the command fails: never
  read as "there is nothing".
- The lock is a Postgres session's. If that connection drops mid-command, another could get in. None of
  this touches installation data: the database and files are invented.

## For the tasks that follow

- A change adding or altering a user path updates its map file and drives the affected commands. The
  check cannot tell whether a recipe works.
- The instance is server mode, without email or identity provider. Verifying serverless, email or
  provider sign-in would need `arrancar` variants.
- `@…` keys resolve to Spanish: an English verification writes the texts literally.
- A periodic pass could drive every recipe and fix the map; none exists today.
- If `construir` and the turbo cache get slow, the fingerprint allows skipping the build when nothing
  changed.
