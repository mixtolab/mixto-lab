# When a model is cut down to some tables, cut everything that names the others

Date: 2027-01-02

**What happened.** Counting the rows of a table, trying a relation or looking at a column of a model that has sets failed with a 400, and was asked
again each time: nineteen requests to open a screen, nine of them rejected. The screen only showed a gap, so nobody saw a failure.

**Cause.** These questions are asked with a small model, made from the open one with one or two tables. It was left without the other tables
but kept its sets, which name columns of them, so the small model was not a valid one.

**Since then.** `onlyTables` also leaves the sets out: none of these questions uses them. And when a screen is checked in a browser, its rejected requests
are counted, not only what is drawn.

**Guarded by.** `apps/web/src/lib/model-map/questions.test.ts`, that checks the small model with the same rules the server does.
