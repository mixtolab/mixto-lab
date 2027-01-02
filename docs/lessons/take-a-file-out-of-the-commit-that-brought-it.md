# Take a file out of the commit that brought it, and not in a later one

Date: 2027-01-02

**What happened.** A commit brought the results of a test, with the paths of the computer where it ran. A later one deleted them, and all the
checks were green. They were still in the history that was about to be published. It was seen by looking at every line of every commit
before pushing.

**Cause.** The folder where Vitest writes its results was not among those that git ignores, so `git add -A` took it. And the checks look at the
files as they end up, while what is published is every commit.

**Since then.** A file that should not have entered is taken out of its own commit. Nobody has to remember it: the folder is ignored, and no
commit may carry a file that git ignores.

**Guarded by.** `scripts/check-commits.mjs`, with its test in `scripts/commit-authorship.test.mjs`.
