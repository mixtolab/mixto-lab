# Say "could not check" apart from "does not match", in the log and on the screen

Date: 2026-12-31

**What happened.** The serverless app logged `app.migrations_mismatch` also when it had not reached
the database, and a certificate failure carried no code. Noted in a review and listed in issue #12.

Again on 2027-01-01, on the screen: a table that did not fit in a reading was compared only by the
names of its columns, and where they said nothing the page that brings a table answered that it joins
with «none», with every row matching. The sample data never reached the limit: the walks, that run with
a limit of 50 rows, did.

**Cause.** The start logged the same event for every error of the app, and the check kept only codes
of up to 20 characters, shorter than most TLS ones.

In the second case, what was left out was a `null` like any other.

**Since then.** Only a comparison that was made and failed is a mismatch; the rest is
`app.migrations_check_failed`, with its code. The shape of a code admits the TLS ones, in the check
and in the start. An answer that leaves something out carries it (`costs`, `large`), and the screen says
so next to what it found, with how to ask for the rest.

**Guarded by.** `apps/web/src/instrumentation-node.test.ts`, `packages/db/src/migrate-check.test.ts`,
`apps/web/src/server/bring.test.ts`, `apps/web/src/lib/model-map/counted.test.ts` and
`apps/web/e2e/bring-tables.spec.ts`.
