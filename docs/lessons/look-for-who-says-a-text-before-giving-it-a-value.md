# Look for who says a shared text before giving it a value

Date: 2027-01-02

**What happened.** The note under a chart that compares only a part of its rows started to say the two
figures the change comes out of. The charts that were being changed gave them. The ordered list says the
same note, and it broke when what it was compared with had rows missing. Its own tests were not run with
that change.

**Cause.** The texts are in one file and who says them is spread over the packages of the widgets. The
types do not see what a text needs, and only the tests of each package draw it.

**Since then.** Before changing what a text needs, it is looked for by its key in all the packages. It was
looked for in the rest of them: nobody else said it.

**Guarded by.** `apps/web/src/i18n/widget-values.test.ts`, that reads every widget and fails with a text
that is asked for without what it needs.
