# A key is tried with two questions that only differ in a value

Date: 2027-01-02

**What happened.** Right after the answers of a model began to be kept, a page looking at November delivered the figures of
December, with the dates of November above them. Its comparison with the year before said the same figure twice. It was seen
by comparing every figure of the page with the database, before anything was published.

**Cause.** The fingerprint of a statement wrote each of its values with `String(value)`, and each value is an object with its
type: all of them read `[object Object]`. Two questions with other dates had the same key. The fingerprint had been like that
since before, without harm, because nothing was kept under it. The new tests asked different questions and other people, and
never the same question with another value.

**Since then.** The fingerprint carries the type and the value of each one. What is kept under a key is tried with two
requests that differ in one single value, each asked twice. And when something starts to be kept, the whole suite of what goes
through it runs once with it on by default: only what counts readings may change.

**Guarded by.** `apps/web/src/server/model-query.test.ts`.
