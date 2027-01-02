# What is chosen from a list looks like a list, and Enter goes on

Date: 2027-01-02

**What happened.** Whoever added a column to a table could not find how to choose which ones it was made with, and Enter in its name did nothing.

**Cause.** There was a list, and it was hidden twice: it came after choosing how the column is made, and its box said «touch a column» without the
arrow that every other list has. It had been drawn for touching the table, and was only tried by who had drawn it. Enter was never
tried either: the walk filled in the name and clicked on «Add».

**Since then.** What has to be chosen is in sight when the screen opens, with the look of what opens. A form is walked once without
the mouse before it is called finished: Enter in a field adds it or goes to what is missing.

**Guarded by.** `apps/web/e2e/calculated-column.spec.ts` («it is made without leaving the keyboard: its name, its columns from a list, and
Enter»).
