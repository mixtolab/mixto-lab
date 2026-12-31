# Technical decisions

Each technical decision goes as a short ADR in this folder. **The list of decisions is the folder
itself**: the file names, above this text on GitHub, carry the number and the topic. There is no
table to keep up to date, so adding a decision touches no file that another pull request also
touches ([ADR 0328](0328-the-folder-is-the-index-of-decisions.md)).

To see them with their title, date and phase:

```sh
node scripts/check-adr-index.mjs --list
```

## Adding a decision

One new file, `NNNN-topic.md`, with the next free number. It starts like this:

```markdown
# NNNN. What was decided

Phase and task: F5a · 7

Date: 2026-12-30. Status: accepted.
```

The title, the date and the status are required; the phase and task is optional. Do not add the
decision to this page. `node scripts/check-adr-index.mjs` checks the folder, and the CI runs it.

A decision that changes is not rewritten: another one is written and the previous one becomes
"replaced by".

Numbers are not reused. If one is missing from the folder, another task that was being built in
parallel had it reserved and has not reached `main` yet.

Each decision tells the state on the day it was written. What appears as open may have been
closed afterwards: the code rules.
