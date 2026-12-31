# Do not let a job of the checks run in a cancelled run: say `!cancelled()`, not `always()`

Date: 2026-12-31

**What happened.** A push left the checks of the earlier push cancelled, and the new round did not
start for minutes: 3 minutes 50 seconds in one, 2 and a half in another. Two had to be cancelled again
by hand.

**Cause.** The jobs that close a round (`Pruebas`, `Flujos`, `Everything passed`) said `always()`, so
GitHub ran them also after the run was cancelled. Each waited for a free machine, as any job, and the
next run of the pull request stayed pending until the cancelled one ended.

**Since then.** They say `!cancelled()`. With it, the jobs of a cancelled run are marked cancelled, not
skipped (seen in run 52982631350): a skipped job would count as passed for the rule that protects
`main`. Looked for in the other workflows: no `always()` is left in a condition of a job.

**Guarded by.** `scripts/ci-test-jobs.test.mjs`, "a cancelled run leaves no job waiting for a machine".
