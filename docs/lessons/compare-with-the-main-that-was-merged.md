# Compare a pull request with the `main` it was merged into, not with the one the event names

Date: 2026-12-31

**What happened.** The first pull request that did not hold the latest `main` after the merge queue was
turned on went red for a lint suppression in a file it does not touch. Another pull request had added it,
with its reason, two minutes before.

**Cause.** `github.event.pull_request.base.sha` stays at the `main` of when the pull request was opened,
also after a later push. What the checks check out is the pull request merged into the `main` of now. The
gate compared those two, so what others added counted as this pull request's. Seen in run 53001024637:
base `f36f95c5`, merged into `0eb273ae`. While `main` asked a pull request to be up to date, the two were
brought together by hand.

**Since then.** The jobs that compare what was checked out (the gate and the migrations) take the first
parent of that merge; in the queue, the base the queue gives. The image and the walks compare the head
of the branch with that older base: at worst they run when they need not.

**Guarded by.** `scripts/ci-test-jobs.test.mjs`, "the main a run compares with".
