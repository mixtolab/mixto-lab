# Write lists, figures and dates with the shared formatter, and run the tests of `scripts/`

Date: 2026-12-31

**What happened.** A screen joined a list of words with its own `Intl.ListFormat`. The lint, the types and
the tests of the app passed; the check that the repo formats in one place went red on GitHub.

**Cause.** That check is a test of `scripts/`, which the tests of the app do not run.

**Since then.** The screen uses `useAppFormat().list`, as the others do. Before pushing a new screen,
`node scripts/check-format.mjs`.

**Guarded by.** `scripts/check-format.test.mjs`.
