# Feature map of Mixto Lab

What is in the app, how a person gets to each thing and how it is checked. Read this index and open
only the file of what you are going to verify. How to bring up and drive the app is in
[`../SKILL.md`](../SKILL.md).

## Starting state of every recipe

- A freshly started instance (`verify arrancar`) is **empty**: no people and no workspace. The first
  batch is the first run in [sign-in](sign-in.md); the other recipes assume it is done, with Ana
  (`--como ana`) inside the workspace `espacio-de-prueba`.
- `V` is `.claude/skills/verify-mixto/verify`.
- The people and passwords in the recipes are made up.

## Features

- [Sign-in and first run](sign-in.md): create the installation, sign in, sign out and recover the
  password.
- [Data](data.md): the sources, the tables and the models in one place, searched and with their figures.
- [Connections](connections.md): create, test, change and delete the connection to a source.
- [Datasets and SQL editor](datasets.md): write a query, run it, save and publish.
- [Data models](models.md): bring tables together on a map, join them, define measures and publish.
- [People and permissions](members.md): invite, accept, change roles and see what cannot be done.
- [Appearance and theme](appearance.md): the workspace theme and light or dark mode.
- [Agents](agents.md): who can get in, how far each agent goes and what it did, how to connect one, and the analyst of the pages.
- [Audit](audit.md): who changed what.
- [The workspace and its settings](workspace.md): the workspace home page and the general settings.
- [Your own account](account.md): details, password and sessions of whoever signed in.
- [Pages](pages.md): open a published page and see each widget in its state.

## Shape of each file

A `#` title, a paragraph and these four sections, in this order:

1. `## What it covers`: one line per sub-feature, with a short name.
2. `## How to get there`: each entry point from the person's side. Each screen the file covers is
   named here as `` `screen:/path` ``, with the path of its folder in the app without the `(…)`
   groups.
3. `## How to drive it`: each action with its exact command and what should be seen.
4. `## Pitfalls`.

No implementation details. A text of the app is quoted with its language key (`@data.connect`),
not copied, also when describing a menu or a button. What does not come from the app's keys (made-up
data, or the label of a field a connector declares) is written out.

`node scripts/check-feature-map.mjs` turns red if a screen is in no file, if the map names one that
no longer exists, if a section is missing, if a file is not in this index or if it quotes a language
key that is not in `es` and in `en`. It runs on its own with the tests of `scripts/`. A screen that
should not be there goes, with its reason, in [`../unmapped.json`](../unmapped.json).
