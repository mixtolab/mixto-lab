# Look at the text rules before pushing, not only at what runs

Date: 2027-01-02

**What happened.** With everything green in `scripts/check-against-main.mjs`, the gate turned down the pull request for 124 reasons. 44
were to be declared and were in sight in the change itself: fewer assertions, waits by the clock, silenced rules. 19 more
were a helper of a test called like the mark that isolates one, and a variable called like another.

**Cause.** The command ran the two long phases of the gate and said at the end that it did not look at the text. It was the quickest part,
the one that runs nothing, and the one left out.

**Since then.** The command also looks at the text, with the rules of the gate, and says it with the rest. In a test nothing is
named like a mark of Vitest: the name of a mark is not declared, it is changed.

**Guarded by.** `scripts/check-against-main.test.mjs` («says what the text of the change asks to declare, and what it cannot carry»).
