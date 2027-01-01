# The desktop app

A window with a whole Mixto Lab inside: its own Postgres, the server and the scheduler. It needs no
Docker. It is a preview, and for now only for Macs with an Apple chip and macOS 13 or later. The reasoning
behind it is in [ADR 0303](../adr/0303-a-desktop-app-with-everything-inside.md).

## Installing it

1. [Download the disk image](https://github.com/mixtolab/mixto-lab/releases/download/desktop-latest/mixto-lab-mac-arm64.dmg).
   That address always has the last version, signed and checked by Apple.
2. Open it and drag Mixto Lab to Applications.
3. Open it from Applications. The first time, it asks you to create your account, which stays on your computer.

What each version brings is in the [releases](https://github.com/mixtolab/mixto-lab/releases).

## Building it from the code

Only to change it or to try what is not published yet. You need:

- Node.js 24 and pnpm 10.
- [Rust](https://rustup.rs), up to date.
- The Xcode command line tools (`xcode-select --install`).

Then:

```sh
pnpm install
pnpm --filter @mixto/web build
pnpm --filter @mixto/web build:ops
pnpm --filter @mixto/db build:migrate
pnpm --filter @mixto/desktop run runtime
pnpm --filter @mixto/desktop run app
```

The last command prints where it left `Mixto Lab.app`. What you build this way only opens on your computer, because it
does not have Apple's signature. `pnpm --filter @mixto/desktop run dmg` puts it in a disk image.

## Updates

The app looks for a newer version when it opens, every hour and on coming back to it, and brings it in the background. The button
**New version**, in the header, says what it brings and how much has arrived. Once it is here, it is put in place on
restarting or, if you prefer to go on, on closing. **Check for Updates…**, in the menu of the app, looks at once. What it did is in
`logs/updates.log`. To do this it asks GitHub for a file, and
sends nothing about you or your data.

Before a new version changes the database, the app keeps a copy of it in `backups`, inside the folder of the data. It keeps the
last two. To go back to one, with the app closed: move `database` somewhere else, copy the one from `backups` with
the name `database`, and open the version of the app you had.

### Publishing a version

First write what it brings in `apps/desktop/news.json`, in each language: it is what people read before restarting, and
a version without it is not built. With that and what is to be published already in `main`:

```sh
git tag desktop-v0.4.2 && git push origin desktop-v0.4.2
```

The `Desktop app` workflow builds it, signs it, publishes it as a release and, at the end, tells the installed apps.
The version is the one in the tag.

Which number goes up does not depend on how much a version brings, but on what it asks of whoever has the app:

| Number | When it goes up                                                                                  | Example       |
| ------ | ------------------------------------------------------------------------------------------------ | ------------- |
| Last   | In every version, with something new or with a fix                                               | 0.4.1 → 0.4.2 |
| Middle | When it makes them do something, such as making their pages again or connecting their data again | 0.4.9 → 0.5.0 |
| First  | When it stops being a preview                                                                    | 0.9.3 → 1.0.0 |

No number is skipped. For the middle or the first one, write why in `LARGER`, in `apps/desktop/scripts/news.mjs`: without
that, the tests stop the version.

The reasoning is in [ADR 0308](../adr/0308-the-desktop-app-keeps-itself-up-to-date.md) and
[ADR 0319](../adr/0319-a-newer-version-is-announced-inside-the-app.md).

### Apple's signature

For the app to open on any Mac, the workflow signs it and has Apple check it. It needs a paid membership of the
[Apple Developer Program](https://developer.apple.com/programs/enroll/) and five secrets of the repository:

| Secret                     | What it is                                                                                                  |
| -------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `MAC_CERTIFICATE`          | The "Developer ID Application" certificate with its key, exported from Keychain Access as `.p12`, in base64 |
| `MAC_CERTIFICATE_PASSWORD` | The password it was exported with                                                                           |
| `MAC_NOTARY_KEY`           | The content of the `.p8` file of a team key of App Store Connect, with the Developer role                   |
| `MAC_NOTARY_KEY_ID`        | The id of that key                                                                                          |
| `MAC_NOTARY_ISSUER`        | The issuer id, on the same page as the keys                                                                 |

To store them without leaving them in the history of the terminal:

```sh
base64 -i certificate.p12 | gh secret set MAC_CERTIFICATE
gh secret set MAC_CERTIFICATE_PASSWORD
gh secret set MAC_NOTARY_KEY < AuthKey.p8
gh secret set MAC_NOTARY_KEY_ID
gh secret set MAC_NOTARY_ISSUER
```

With them, each version also has `mixto-lab-mac-arm64.dmg`. The last one is always in the `desktop-latest` release.
Without any of them, the version is published only for the apps already installed. The reasoning is in
[ADR 0314](../adr/0314-the-desktop-app-is-signed-for-any-mac.md).

### Signing in with Google

The app signs people in with Google without them setting anything up, if it is built with its own Google client (ADR
[0383](../adr/0383-google-apple-and-another-provider-set-up-from-the-app.md)). It is a client of the type "Desktop
app", created in [Google Cloud](https://console.cloud.google.com/auth/clients), in two secrets of the repository:

```sh
gh secret set GOOGLE_DESKTOP_CLIENT_ID
gh secret set GOOGLE_DESKTOP_CLIENT_SECRET
```

Google does not treat that secret as confidential: it travels inside the app, and anybody can read it there. Without
the two, the app is the same and its button only appears if whoever uses it writes a client of theirs in Settings, Sign-in.
With only one, the build stops. Apple does not allow its sign-in in an app that is not from its store.

## Where the data is

In `~/Library/Application Support/com.mixtolab.desktop`: the database, the uploaded files, the logs
and `settings.json`. That last file has the keys that open the saved credentials. **Without it they cannot be
read again**: copy the whole folder, with the app closed, if you want a backup.

To try the app without touching that data, give it another folder:

```sh
open --env MIXTO_DESKTOP_DATA=/path/to/another/folder "Mixto Lab.app"
```
