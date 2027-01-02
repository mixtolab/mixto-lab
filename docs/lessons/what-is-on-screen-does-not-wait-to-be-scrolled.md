# What is on screen does not wait to be scrolled

Date: 2027-01-02

**What happened.** On opening a page, the table that showed up at the bottom had its title, its header and empty rows. It
looked broken, and its data had been there for seconds.

**Cause.** A widget waits to arrive until enough of it is in view, so that its movement is not missed. Somebody who was not
going to scroll was not thought of: what was already painted stayed without the rest for as long as the page was open.

**Since then.** With less than enough in view, it waits half a second of nobody moving the page and arrives. What counts is
that its title is read: the first fix started with one pixel of its edge, and the movement of what nobody had seen yet was
over when it was reached.

**Guarded by.** `apps/web/e2e/entrance.spec.ts` («a piece whose top is all that is seen arrives too, if nobody goes on»),
that fails with the old mistake, and «a cell further down waits to be seen», that fails with the first fix.
