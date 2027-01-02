# A pause of a test goes where what it changes is seen

Date: 2027-01-02

**What happened.** A test of sales that arrive halfway through a question failed now and then. Mended, another one started failing always, and only running
the whole file showed it.

**Cause.** Both used the same pause, before each statement waits for its turn. To change the data it came too early: another statement
went ahead of the change. Moved into the turn, the one that counts how many are asked for at once could only see one.

**Since then.** They are two: one in the turn, for what changes halfway, and one on arrival. What is asked for at once is tried with a door that
opens when all of them are there (`untilTogether`), and not by waiting some milliseconds. After touching the helper of a file, the whole
file is run.

**Guarded by.** `apps/web/src/server/model-engine.test.ts` («asks at once for what does not depend on each other») and
`apps/web/src/server/model-query.test.ts` («the whole is asked for at the same time as its parts»).
