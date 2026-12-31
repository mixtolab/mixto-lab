# 0314. The desktop app is signed for any Mac

Phase and task: The team, 30-Dec

- State: accepted
- Date: 2026-12-30

## Context

The desktop app (ADR 0303) only opens on the computer that built it. macOS stops what comes from the internet without
a Developer ID signature and without having been checked by Apple (notarized). What is published today (ADR 0308) is
only useful to whoever has the app already.

## Options

1. **Explain how to skip the warning of macOS.** It costs nothing, and it teaches people to ignore a security warning.
2. **Let Tauri sign and notarize.** It does it while building, before the runtime is inside: Node, Postgres and the
   server would be left out of the signature.
3. **Sign and notarize with scripts of our own**, once the app is whole.

## Decision

Option 3, in `apps/desktop/scripts`.

- **Everything that runs is signed, from the inside out** (`apple.mjs`). Programs and libraries are found by their first
  bytes and not by a list: a new dependency with a native part does not have to be written down anywhere.
- **Only Node has a permission**, to compile while it runs. The rest has none.
- **The first download is a disk image** (`pack-dmg.mjs`) with the app and the folder to drag it to. Its name has no
  version and it is also in `desktop-latest`, so the link to it never changes.
- **The app and the image are notarized separately**, and each carries the answer of Apple: the updates carry it too, and
  they open without a connection.
- **Signing goes after compiling**, in a step of its own: nothing of what is compiled runs with the certificate at hand.
- **Without the account of Apple it publishes as before**, with no image, and warns. With half of it, it stops.
- **Before publishing, the workflow asks macOS whether it would open them.**

## Measured

On a Mac with an Apple chip and macOS 27.2, on 2026-12-30, with the protections Apple asks for and a local signature:

- 51 programs and libraries signed in 3 seconds. The image weighs 115 MB and is made in 12 seconds.
- The app opened in about 5 seconds, created its database and showed the first screen.
- Without its permission, Node dies on starting ("Failed to reserve virtual memory for CodeRange").

A local signature has no team, and macOS does not let a protected program load libraries without one. For that test Node
and Postgres were allowed to. With the real certificate all of it has the same team and that permission is not needed.

With the account of Apple, version 0.4.1 was the first one published this way, on 2026-12-31. Signing the app and waiting
for its answer took 114 seconds, and the image 115. Downloaded on a Mac with an Apple chip, macOS accepts both, each
carries its answer, and the app opened without that permission.

## What is missing

- Opening the downloaded image on a Mac that never had the app.
- Macs with an Intel chip, Windows and Linux.
