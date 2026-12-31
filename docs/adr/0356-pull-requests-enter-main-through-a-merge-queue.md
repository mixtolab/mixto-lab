# 0356. Pull requests enter main through a merge queue

Phase and task: The team, 31-Dec

Date: 2026-12-31. Status: accepted; its build concurrency is replaced by [ADR 0365](0365-the-merge-queue-builds-two-at-once.md).
The queue is turned on in the settings of GitHub, and has been on
since 31-Dec. It changes [ADR 0310](0310-main-does-not-test-the-same-code-twice.md) (who
reuses a proof and which proofs count), [ADR 0119](0119-the-test-gate-from-main.md) (the gate runs in the
queue too) and [ADR 0321](0321-who-merges-with-the-button-is-not-looked-at.md) (the queue too).

## Context

The rules of `main` ask a pull request to be up to date. Each one that enters leaves the others behind,
and each of those has to bring `main` in by hand and run every check again, without one line of its own
having changed.

Measured on GitHub on the last 20 pull requests merged (all within 13 hours of 31-Dec), 40 runs of
`ci.yml`:

- 5 runs, in 5 pull requests, brought nothing but a clean merge of `main`: 58 minutes of waiting (12 the
  median) and 713 minutes of machine.
- 2 of those merges cut a run that was going: another 180 minutes of machine.
- Together, one minute of machine in five went into being behind.
- 2 more runs carried a merge of `main` that needed a hand. Those still need one.

## What GitHub asks

[A merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue)
is available to a public repository of an organization, which this is. It builds a branch with `main`
and the pull request, sends the event `merge_group` and waits for the checks that the rules require,
with the same names. A workflow that does not run on that event leaves the queue waiting until it gives
up. CodeQL is not among the required checks today, so nothing waits for it.

## Decision

- **`ci.yml` runs on `merge_group`** and every required check reports there.
- **The queue does not test tested code again either** (the rule of ADR 0310, by the tree). While `main`
  has not moved since the checks of the pull request, the queue's run takes about a minute. When it has,
  everything runs once, on what is going to enter, and nobody does anything by hand.
- **A proof counts only from a run of a branch of this repository.** A pull request from a fork runs its
  own copy of `ci.yml` and can leave a proof with any name. Before, main could only reuse a proof of code
  already tested; with the queue, that proof could spare the only run that looks at another pull request
  on today's `main`. The price: after a fork pull request, everything runs once more.
- **The test gate runs in the queue**, against the `main` the pull request is going to enter, with the
  description asked to GitHub by the number in the name of the queue's branch. Without a number it is
  red. A description edited after the checks of the pull request is the one that counts.
- **In the queue, as in `main`, who GitHub says saved a commit is not looked at** (ADR 0321). Author and
  message are.
- **A pull request is compared with the `main` it was merged into** (the first parent of what is checked
  out), not with the base the event names, which stays where `main` was when it was opened. With the queue
  a pull request no longer holds the latest `main`.
- **Each push to `main` has its own concurrency group**, so that two entries in a row do not cancel each
  other. A push waits up to 3 minutes for the queue's run of that same commit to leave its proof.

### It merges by rebase

- A **merge commit** would be written by GitHub with the account of whoever adds the pull request to the
  queue as its **author**. That name is on the private list and the check of ADR 0277 looks at authors: it
  would turn every entry red unless the check stopped looking. It keeps looking.
- **Squash** loses the commits.
- **Rebase** keeps each commit, its author and its message. GitHub writes them again: they get new
  hashes, and who saved them becomes whoever added them to the queue, as with the button.

What rebase cannot do: replay a merge that solved conflicts. A branch with one does not enter; its
commits are brought to a new branch from `main` and a new pull request is opened, without rewriting what
was pushed. Of the 20 measured, 3 would have needed it (98, 99 and 100, which joined branches). On
31-Dec, of the three open ones, 119 would not enter and 113 and 116 would.

This ends entering with `git push origin <commit>:refs/heads/main`: the queue is the only way in.

## Turning it on

After this is in `main`, in the rules of the branch ("Reglas de main"):

| Setting                                          | Value            |
| ------------------------------------------------ | ---------------- |
| Require merge queue                              | on               |
| Merge method                                     | Rebase and merge |
| Build concurrency                                | 1                |
| Only merge non-failing pull requests             | on               |
| Minimum and maximum pull requests to merge       | 1 and 1          |
| Status check timeout                             | 60 minutes       |
| Require branches to be up to date before merging | off              |

The nine required checks stay as they are. The repository already allows rebase merging.

- **Concurrency 1** because one full run asks for some 20 machines at once, all the free plan gives. It
  also keeps the base of each queue branch on `main`, which is what the gate compares with. To raise it,
  look first at what that base is with another entry ahead: if it were still `main`, the gate would take
  the other pull request's changes for this one's and go red.
- **"Up to date" goes off** because the queue does that. **If the queue is ever turned off, it goes back
  on.**

## What was discarded

- **Turning "up to date" off without a queue.** Two pull requests that are green apart and broken
  together would reach `main`, and it would be seen there, after.
- **Running everything in the queue always.** Simpler, and one more full run for every pull request.
- **Leaving the gate out of the queue.** It would judge each pull request against the `main` of when it
  was checked, which today it cannot.

## Seen, and not tried

Seen with the first pull request that went through (122, 31-Dec): the run of the queue took 47 seconds
and reused the proof; the commit that landed on `main` is the head of the queue's branch; each commit
kept its author, and who saved it is who queued it; no run of CodeQL was listed for the queue; and
`gh pr merge` failed because the repository does not allow auto-merge.

Not tried: a run of the queue after `main` moved, where everything runs and the gate judges; and whether
the private list of words reaches the queue's run of a pull request from a fork. If it does not, it is
looked at on `main`, as today.
