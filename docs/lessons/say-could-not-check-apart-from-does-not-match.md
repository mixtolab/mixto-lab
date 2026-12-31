# Say "could not check" apart from "does not match", in the log too

Date: 2026-12-31

**What happened.** The serverless app logged `app.migrations_mismatch` also when it had not reached
the database, and a certificate failure carried no code. Noted in a review and listed in issue #12.

**Cause.** The start logged the same event for every error of the app, and the check kept only codes
of up to 20 characters, shorter than most TLS ones.

**Since then.** Only a comparison that was made and failed is a mismatch; the rest is
`app.migrations_check_failed`, with its code. The shape of a code admits the TLS ones, in the check
and in the start.

**Guarded by.** `apps/web/src/instrumentation-node.test.ts` and `packages/db/src/migrate-check.test.ts`.
