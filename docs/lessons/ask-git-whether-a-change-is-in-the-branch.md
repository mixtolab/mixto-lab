# Ask git whether a change is in the branch before saying so

Date: 2026-12-30

**What happened.** A merge commit and a note for other people said that a change of `main` was already in
a branch. It was not. Everything had been tested without it, and it had to be merged and tested again.

**Cause.** The branch had taken another one that did carry an earlier `main`, and it was taken for granted
that the latest was there too. Nobody asked git.

**Since then.** Before writing that something is in, `git merge-base --is-ancestor <commit> HEAD` says it,
and before calling a branch finished, `git log HEAD..origin/main` says what it lacks.

**Guarded by.** Nothing yet: what a person writes in a message or a note is not read by any check.
