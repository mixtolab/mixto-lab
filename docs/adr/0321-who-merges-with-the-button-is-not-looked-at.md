# 0321. Who merges with the button of GitHub is not looked at

Phase and task: The team, 30-Dec

Date: 2026-12-30. Status: proposed, not reviewed. It changes one point of
[ADR 0277](0277-no-commit-goes-out-with-the-wrong-email.md).

## Context

The check of ADR 0277 looks for the words of the private list in what each commit says, and also in who saved it. When a
PR is merged with the button, GitHub saves its commits again with the account of whoever merges. If that name is on the
list, main turns red with commits that had passed in their PR: it happened with PR 72, whose author and messages did not
change.

That red warns of nothing: the name was put by GitHub, it is already public in the PR, and there is nothing to correct in
the code. A main that is red for no reason hides the next one that has a reason.

## Decision

**On a push to main, the check does not look at who saved a commit if their address is the private one of GitHub**
(`…@users.noreply.github.com`). The workflow says so with `MIXTO_MERGED_ON_GITHUB`.

- **In a PR everything is still looked at.** Nobody has merged yet, so who saved the commit is whoever wrote it on their
  machine.
- **In main the author, the message and any other address are still looked at.** An account that shows its real address
  leaves it in the commit when merging, and that one does turn main red.

## What was discarded

- **Taking the name off the list.** It would also stop being watched in the files and in the messages.
- **Not using the button.** It depends on everyone remembering it, and GitHub does not allow leaving a repo without any.

## What is assumed

- **That what reaches main went through a PR.** The rules of the repo ask for it. A commit pushed straight to main with a
  forbidden name and a private address of GitHub would not be noticed.
