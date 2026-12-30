# Building the desktop app

A window with a whole Mixto Lab inside: its own Postgres, the server and the scheduler. It needs no
Docker. It is a preview: it is built from the code, and for now only on a Mac with an Apple chip. The reasoning
behind it is in [ADR 0303](../adr/0303-a-desktop-app-with-everything-inside.md).

## What you need

- Node.js 24 and pnpm 10.
- [Rust](https://rustup.rs), up to date.
- The Xcode command line tools (`xcode-select --install`).

## Steps

```sh
pnpm install
pnpm --filter @mixto/web build
pnpm --filter @mixto/web build:ops
pnpm --filter @mixto/db build:migrate
pnpm --filter @mixto/desktop run runtime
pnpm --filter @mixto/desktop run app
```

The last command prints where it left `Mixto Lab.app`. It only opens on the computer that built it: it does not
have Apple's signature yet.

## Updates

The app looks for a newer version when it opens and every four hours, and brings it in the background. Once it is
ready it says so: it is put in place on restarting or, if you prefer to go on, on closing. **Check for Updates…**, in
the menu of the app, looks at once. What it did is in `logs/updates.log`. To do this it asks GitHub for a file, and
sends nothing about you or your data.

Before a new version changes the database, the app keeps a copy of it in `backups`, inside the folder of the data. It keeps the
last two. To go back to one, with the app closed: move `database` somewhere else, copy the one from `backups` with
the name `database`, and open the version of the app you had.

### Publishing a version

With what is to be published already in `main`:

```sh
git tag desktop-v0.2.0 && git push origin desktop-v0.2.0
```

The `Desktop app` workflow builds it, signs it, publishes it as a release and, at the end, tells the installed apps.
The version is the one in the tag. The reasoning is in [ADR 0308](../adr/0308-the-desktop-app-keeps-itself-up-to-date.md).

## Where the data is

In `~/Library/Application Support/com.mixtolab.desktop`: the database, the uploaded files, the logs
and `settings.json`. That last file has the keys that open the saved credentials. **Without it they cannot be
read again**: copy the whole folder, with the app closed, if you want a backup.

To try the app without touching that data, give it another folder:

```sh
open --env MIXTO_DESKTOP_DATA=/path/to/another/folder "Mixto Lab.app"
```
