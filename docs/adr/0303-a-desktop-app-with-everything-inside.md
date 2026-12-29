# 0303. A desktop app with everything inside

- State: accepted
- Date: 2026-12-29

## Context

Installing Mixto Lab asks for Docker or for a Postgres and a terminal. Someone who wants to try it on
their own computer, or use it alone, gives up before seeing a page. The app also has to reach more
than one system: Mac, Windows and Linux first, phones later.

## Options

1. **A window over a server that is installed apart.** It is small, but the hard part stays.
2. **Electron with everything inside.** It brings its own browser: more weight and more memory, and no
   way to phones.
3. **Tauri with everything inside.** It uses the browser of the system, and the same project can
   build for phones, where the window would open a server that runs elsewhere.
4. **A database written for the browser (PGlite) instead of Postgres.** It has a single session. Mixto
   Lab uses locks between sessions, `SKIP LOCKED`, several readers at once and roles.

## Decision

Option 3, in `apps/desktop`.

- **The server does not change.** The app carries the same build as the server image, with Node and
  a real Postgres 16, and runs them as separate processes. There is no second version of the product.
- **`runtime/start.mjs` looks after the processes**, and not the window: it creates the database the first
  time, applies the migrations, starts the server and the scheduler, and stops everything in order. It
  can be run and tested without a window.
- **Nothing is left running.** The window keeps the input of that process open. If the window closes or
  dies, the input closes and everything stops.
- **Only this computer reaches it.** The server and Postgres listen on `127.0.0.1`. The secrets are
  made on first run and stay in a file only its owner can read.
- **The window treats the pages as any website.** They cannot call the window's program. What is not of the
  installation opens in the person's browser.
- **The downloads are pinned.** Node and Postgres are fetched when building, and each file is checked against the
  digest written in `scripts/prepare-runtime.mjs`.

## Measured

On a Mac with an Apple chip, on 2026-12-29: 319 MB installed and 104 MB compressed. It takes about 4 seconds to
open. It closes in 2 seconds or less. After killing the window by force, nothing was running half a
second later.

## What is missing

- Windows, Linux and Macs with an Intel chip: `prepare-runtime.mjs` says so and stops.
- Opening a server that runs elsewhere, which is what phones need.
- **It cannot be handed out yet.** It has only a local signature. The license text of each library that
  comes with Postgres also has to travel with it.
- Keeping the secrets in the system's keychain, and updates.
- The automatic checks do not build the app: they run the tests of `start.mjs`.
