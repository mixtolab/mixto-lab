# Look for every limit of what merges a pull request, before pushing it

Date: 2027-01-02

**What happened.** A branch of 130 commits was pushed after making sure that they entered one by one. GitHub said that it had no conflicts, and
also that it could not be rebased. It could not have entered.

**Cause.** GitHub applies up to 100 commits in a pull request that merges by rebase. Our check replayed them as the queue does, but
it did not know that the queue has a limit.

**Since then.** The check also counts them. Nobody finds out at the time of merging, when the branch has already been reviewed.

**Guarded by.** `scripts/check-replay.mjs`, with its test: a branch of 100 enters, and one of 101 does not.
