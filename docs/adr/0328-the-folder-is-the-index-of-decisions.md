# 0328. The folder is the index of decisions

Phase and task: The team, 30-Dec

Date: 2026-12-30. Status: accepted. It changes the check K6c of
[ADR 0140](0140-checks-for-documents-and-end-to-end-tests.md).

## Context

Every pull request with a decision added its row at the end of the same table, in
`docs/adr/README.md`. After one of them was merged, four open ones were left in conflict with
`main`, and that table was the only conflicting file of the four. Of the last 53 merge commits of
`main`, 21 conflict in it when the merge is done again. `main` asks for branches up to date, so each
conflict costs another whole run of the CI.

## Decision

- **No index is stored.** The folder is the list: GitHub shows the file names, with number and topic,
  above the text of `docs/adr/README.md`. A table with titles is printed on request with
  `node scripts/check-adr-index.mjs --list`.
- **Each decision carries its own data.** The title is its heading, and the date and status were
  already in the file, except in two (0171 and 0256). The column «Phase and task» existed only in the
  table: it moved to a line of each decision, as it was.
- **The table had shorter titles than the files in 148 of 297 decisions.** The heading of the file
  stays; the short titles are in the history of git.
- **The check** (`scripts/check-adr-index.mjs`) goes red with a repeated number, a file with another
  name, a heading without the number of the file, a decision without title, date or status, a link to
  a decision that does not exist, and a row of decisions written back in the README.

## Why not the others

- **A table generated and saved.** Either something writes to `main`, which nothing does, or each
  pull request saves it again and they collide as before.
- **`merge=union` in `.gitattributes`.** It only hides the conflict where the merge honors it, and
  whether GitHub does when it looks for conflicts was not tried. It would also leave the order of the
  rows to chance.
- **A table published outside the repository.** One more thing to run and to keep, for what the list
  of files already shows.

## Consequences

- Two open pull requests can still take the same number. Git merges both files with no conflict;
  because `main` asks for branches up to date, the second one runs the check with both and goes red.
- A pull request opened before this one that added a row conflicts once: it takes the README of
  `main`.
