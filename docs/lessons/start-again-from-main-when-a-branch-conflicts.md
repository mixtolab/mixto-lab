# Start a new branch from main when yours conflicts with it, instead of merging main into yours

Date: 2026-12-31

**What happened.** A pull request with all its checks green, and that GitHub showed as ready to merge, was
taken out of the merge queue seconds after entering it, for a conflict with `main`. Its author had already
merged `main` into it and solved that conflict.

**Cause.** The queue merges by rebase: it applies the commits of the branch on `main` one by one and leaves
out the merges, and with them what they solved. The first commit that conflicted did it again. The checks
and the merge button look only at the final result, which did not conflict. The guide already said it
(CONTRIBUTING, «How a pull request enters main») and it was not read before merging `main`. The same day it
had happened to another pull request.

**Since then.** A branch that conflicts starts again from `main` with `git cherry-pick`, in a new pull
request, and its final tree is compared with the one that had passed. Before asking to merge a pull request,
`gh api repos/<owner>/<repo>/pulls/<number> --jq .rebaseable` has to say `true`. The pull requests open that
day were looked at: only the one stacked on this one had the same problem.

**Guarded by.** Nothing yet: applying the commits one by one with `git merge-tree`, as the queue does, told
apart the two that could not enter from the four that could, but only by hand. It has to become a check of
each pull request.
