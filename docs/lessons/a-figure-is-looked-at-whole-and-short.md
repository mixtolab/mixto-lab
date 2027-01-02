# A figure is looked at whole and short

Date: 2027-01-02

**What happened.** On one page a loss was written «$-175» in a table and «-$5,8 M» in the card over it.

**Cause.** The shapes of a figure were tried one by one, each one with what the language gives for it, and no test put the whole form beside
the short one. Each one was right on its own.

**Since then.** What is written in more than one form is tried in all of them together, with a value below zero and with its plus sign, and in
several regions: the language of whoever writes the test can be the one that hides the fault.

**Guarded by.** `packages/core/src/format.test.ts` («writes the sign of an amount before its currency, whole and short, in every
language»).
