# A value goes to a source by the one way there is

Date: 2027-01-01

**What happened.** Looking for some rows in all of a table failed if the column had whole numbers. With
texts, dates and decimals it worked, and the tests of the query passed: they looked at its text.

**Cause.** The filters of the charts already knew that a whole number is sent as a decimal. The new search
converted its values on its own and kept the type of the column: the value and its type did not agree, and
the engine refuses that only when it runs.

**Since then.** Both use `sourceValueOf`. Before converting a value for a source, look for who already does
it. What is written for a source is tested against one, with a column of each type that is offered.

**Guarded by.** `packages/query/src/looking.test.ts` and `apps/web/src/server/bring.test.ts`.
