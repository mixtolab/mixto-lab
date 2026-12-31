# Run the text rules of the test gate before opening a pull request

Date: 2026-12-31

**What happened.** A pull request with every check in order on the machine that wrote it went red in the
test gate, and the whole round had to run again.

**Cause.** Two things the gate asks a reason for had not been looked at: a walk that waited by the clock
and a lint warning silenced in the code. `pnpm lint` and `pnpm test` say nothing of either. The log of
the job could not be downloaded; both were found by running the same rules here.

**Since then.** The text rules take a second and need no services, so they are run before opening:
`textRules` of `scripts/compuerta/estatica.mjs`, over the files that changed. A wait is replaced by
what is waited for, here a number of frames. Only what has no other way is declared.

**Guarded by.** `scripts/compuerta-k2.test.mjs`, for the waits, and the gate itself in the CI.
