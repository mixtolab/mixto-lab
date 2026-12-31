# 0290. Public text is written in English

Phase and task: Publishing

Date: 2026-12-28. Status: proposed.

## Context

The project is opening as free software, and the repository people will find was written in Spanish:
guides, code comments, test names, decisions and many file names. No earlier decision set a language
for the repo as a whole. The only rule was one line in the contribution guides, "commit messages and
documentation in plain Spanish". Someone who does not read Spanish can neither install nor
contribute.

The public repository is built from the working repository (the copy script and its configuration),
so the change is made in the source and goes out with the next copy.

## Decision

- **Whatever gets published is written in English**: code, comments, test names, decisions, guides
  and the names of new files. This applies to pull requests opened after this decision is merged.
  Those already open can land with what they have in Spanish, which is translated with its zone.
- **The app does not change.** Its texts still go through the language keys, in Spanish and English.
- **What does not get published stays in Spanish**: project status, plan, logbook and work
  templates. In the working repository, so do commit messages and pull request descriptions, because
  the person who decides reads them there. In the public repository both are in English.
- **What readers see first is translated now**: README, installation, deployment, connector guide,
  key inventory, contributing, security, the packages' READMEs and the example environment files.
  Their file names kept the Spanish at first, because scripts, error messages and other documents
  point to them. Since 2026-12-29 the guides, the folders of `docs/` and every decision record have
  English names, changed together with whatever pointed to them. The number of a decision does not
  change, so "ADR 0119" still finds it.
- **The rest is translated by zones**, one zone per pull request and with no other change in it,
  when no open pull request touches that zone. Until its turn comes, a file in Spanish can receive
  new comments in English. A pull request with other work does not translate the rest of a file: the
  review would no longer show what changed.
- **English text carries no issue or pull request numbers, no personal names and no mention of
  internal documents.** It cites the ADR instead. The copy script repairs those references by
  writing Spanish phrases, so in an English file the repair would leave a sentence in two languages.
  The files already in English are listed in the script's configuration, and the copy fails if it
  would have to change one of them.
- **The names of the CI checks do not change yet.** The public repository's branch rules require
  them by exact name: renaming one without updating the rules at the same time would leave every
  pull request waiting for a check that no longer exists.

## What is assumed

- That whoever adds an English file adds it to the list. If they forget, and the file cites an
  issue, the copy comes out with a Spanish phrase in it. No data is lost: the working repository is
  not modified, and the text is corrected there.
- That the translated guides say the same as the Spanish ones did. Automated checks cover the paths,
  commands, variables and links they name, not their meaning: that is read by whoever reviews the
  change.
