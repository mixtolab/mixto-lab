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

The last command prints where it left `Mixto Lab.app`. It only opens on the computer that built it: it has no
signature to hand it out.

## Where the data is

In `~/Library/Application Support/com.mixtolab.desktop`: the database, the uploaded files, the logs
and `settings.json`. That last file has the keys that open the saved credentials. **Without it they cannot be
read again**: copy the whole folder, with the app closed, if you want a backup.

To try the app without touching that data, give it another folder:

```sh
open --env MIXTO_DESKTOP_DATA=/path/to/another/folder "Mixto Lab.app"
```
