# Look at what is drawn, not only at what is saved

Date: 2027-01-02

**What happened.** A cut added to a table had to go before its figures. The tests said it did and it was given for
ready. On the page it was still last, out of sight, and six rows in a row said the same name.

**Cause.** The tests looked at the document, where the order was right. Under 620 px the table put its texts after its
figures, whatever the document said: a rule of the drawing that nobody remembered and that its own test defended.

**Since then.** The table draws its columns in the order that is written, at any width. What is changed from a panel is
tried on the page, at the width people have it, before it is said to work. The other widgets were not looked at for the
same mistake.

**Guarded by.** `apps/web/e2e/touch-a-row.spec.ts`, which reads the headings of a narrow table.
