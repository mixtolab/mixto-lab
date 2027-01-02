# Do not take the focus from a box that is open

Date: 2027-01-02

**What happened.** In the editor, a click on a date filter opened its box and closed it at once. It happened only on a slow computer: it was
seen once, in the tests of GitHub, and repeated here with the processor four times slower.

**Cause.** One click does two things there: it opens the box and chooses the filter. Choosing it moves the focus to the bar and to
the title of its settings, which was meant for the keyboard, and a box closes when the focus leaves it. On a fast computer the box opened last and
nobody saw it.

**Since then.** What moves the focus on its own does it with `takeFocus`, which leaves it where it is if a box that is open has it. It does
not depend on what arrives first.

**Guarded by.** `apps/web/e2e/gallery-filters.spec.ts` («two selects and a date range filter together, like the source»), which clicks the
filters with the processor slowed down.
