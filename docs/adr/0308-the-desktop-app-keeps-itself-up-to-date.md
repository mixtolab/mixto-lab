# 0308. The desktop app keeps itself up to date

Phase and task: The team, 29-Dec

- State: accepted
- Date: 2026-12-29

## Context

The desktop app (ADR 0303) carries the server and the database inside. Each version had to be built by hand and copied
over the previous one. Whoever has it installed would stay on an old version, without knowing it.

An update here is not only replacing a program: the new version also changes the database of the person, and that
cannot be undone by putting the old program back.

## Options

1. **Say that there is a new version and open the download page.** It is the least work, and the person does all of it.
2. **The updater of Tauri**, with the versions published as releases of the repository. It checks a signature of our
   own before installing, and exchanges the app in a single step.
3. **A service of updates of our own.** It would allow handing out a version little by little, and it is one more thing to run.

## Decision

Option 2.

- **It looks on its own and does not interrupt.** On opening and every four hours. The package comes in the background,
  and the notice appears only when it is ready, once for each version. Whoever does not want to restart goes on, and it is put
  in place on closing.
- **Nothing is installed without the signature of the project.** The public key goes inside the app, and the private one is
  only in the secrets of the repository. The version goes inside the signature: an old package cannot be passed off
  as a new one. A package that waits on disk is checked again before installing.
- **First everything stops, and then it is replaced.** The database and the server run from the folder of the app.
- **The database is copied before it is changed**, by `runtime/start.mjs` and not by the window: it is what knows whether
  this version brings changes (the last one applied is noted in `settings.json`). On a Mac disk the copy is made at
  once and shares its room with the original. If a change fails and is tried again, the first copy stays,
  because it is the good one.
- **The pages of the installation have nothing to do with this.** They still cannot call the program (ADR 0303): the
  notice belongs to the window.
- **The installed apps read an address of their own**, `desktop-latest`, and not the last release of the repository, which
  one day may be of something else. That address cannot change: it is written in each app that was handed out.

## Measured

On a Mac with an Apple chip, on 2026-12-29, from 0.1.0 to 0.2.0 with a test key and address:

- The package weighs 105 MB. With the server on the same computer, it was ready 13 seconds after opening the app.
- From "Restart now" to the new version answering, about 8 seconds.
- An altered package, and version 0.2.0 announced as 0.9.0, were refused and nothing was left on disk.

## What is missing

- **Apple's signature.** Updating does not need it, but downloading the app for the first time does.
- Losing the private key means that the apps already installed cannot be updated any more: it needs a copy
  outside the repository.
- Going to another major version of Postgres: its files are not the same, and this copy is not enough.
- Windows and Linux.
