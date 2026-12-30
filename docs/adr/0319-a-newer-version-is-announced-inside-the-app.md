# 0319. A newer version is announced inside the app

Phase and task: The team, 30-Dec

- State: accepted
- Date: 2026-12-30
- Changes one point of [ADR 0308](0308-the-desktop-app-keeps-itself-up-to-date.md): how the notice is given.

## Context

The desktop app brings a newer version on its own and used to say so with a message of macOS, once. Whoever closed it
or was looking elsewhere had no other sign, it did not say what the version brought, and while it was arriving nothing
was seen.

The notice belonged to the window because the pages cannot call the program (ADR 0303): they come from the
installation, and are treated as any website.

## Options

1. **A window of our own for the notice.** The pages stay apart, and it is one more window on top of what is being done.
2. **Give the pages some commands of the program**, with the permissions of Tauri. It is the usual way, and it opens a door
   that has to be looked after in every version.
3. **The program tells the page, and the page can only ask for one thing.** It already told the waiting page how it was
   going in this same way.

## Decision

Option 3.

- **The program leaves in the page what there is** (`window.mixtoUpdate`): the version, how much has arrived and what it
  brings. It says it again to each page that opens. In a browser nobody writes there and nothing is shown.
- **To restart, the page goes to `mixto-app:restart`.** The program reads it, does not go there and restarts, only if a
  version is waiting. The pages still have no command. The worst a page could do is put in place a version that is
  already here and signed.
- **It is seen in the header:** the button **New version** is there from the moment the version starts to arrive, with a
  ring that fills up, and stays until it is put in place. It opens a box with what the version brings and how much has
  arrived. Once it is here, the same place offers **Restart and update** and **On closing**.
- **What it brings is written in `apps/desktop/news.json`**, in every language of the app, and travels in `latest.json`.
  A version without news is not built. The signature does not cover them, so the page takes them as text.
- **The message of macOS stays for two cases:** whoever asks from the menu, and an installation that did not open. The
  second has no page to say it on, and it is when a newer version is needed the most.
- **The app declares its languages** (`Info.plist`). Without them macOS took it as an English one, and the pages came out
  in English on a computer in another language.
- **A trial with other data says so in the title of the window.** It was taken for the app of whoever was using it.

## What is missing

- The editor of pages, the account and signing in have their own header, or none: the button is not seen there. The
  version is put in place on closing all the same.
- Whoever skips versions reads only what the last one brings.
