# 0340. A mistake becomes a rule with its guard

Phase and task: The team, 30-Dec

Date: 2026-12-30. Status: accepted.

## Context

The same kinds of mistake came back: a fixed measure in a widget, a failure taken for chance, a choice
added in one widget and missing in its siblings. What was learned stayed in a conversation, in the
message of a commit or in a paragraph of `CLAUDE.md`. That file is one for everybody: it already had three
of them, every new one makes it longer for all tasks, and two pull requests that add one collide, which
is what the table of decisions did ([ADR 0328](0328-the-folder-is-the-index-of-decisions.md)).

## Decision

- **One file per mistake in `docs/lessons/`**, with the rule as its name and its first line, and four parts:
  what happened, its cause, what is done since, and the test that guards it.
- **It is written the same day, in the pull request of the fix.** `CLAUDE.md`, `CONTRIBUTING.md` and the
  template of a pull request say so.
- **It is read before starting.** `node scripts/check-lessons.mjs --list` prints one line for each.
- **It is checked.** A file without one of its parts goes red, and so does one whose guard was deleted or
  renamed: a rule that nothing looks after any more is seen. What nothing can guard says why.
- The three that were in `CLAUDE.md` moved to the folder.

## What this does not do

No check knows that a mistake was made and not written down: that is still up to whoever fixes it and
whoever reviews. Nor does it prove that the guard fails with the old mistake: that is shown in the pull
request.
