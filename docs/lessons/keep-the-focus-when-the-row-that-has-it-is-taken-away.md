# Keep the focus when the row that has it is no longer drawn

Date: 2027-01-02

**What happened.** In a table that only draws the rows in sight, whoever went with the keyboard and pressed End,
or moved the wheel, lost their place: the next key did nothing and the next Tab started at the top of the
page. It was found by trying the new look with 4,000 rows, before it was published.

**Cause.** The browser gives the focus to the page when the element that has it is removed, and does not say so to
anyone. Scrolling removes the rows that go out of sight, and the key that takes to a far row looks for it
before it is drawn.

**Since then.** The keys go by the number of the row: the table scrolls to it and gives it the focus once it is
there. If the row with the focus goes out of sight, the area of the table takes it and the keys go on from
it. The looks of before were not changed: their rows have nothing to reach with the keyboard but the
checkbox and the links.

**Guarded by.** `apps/web/e2e/compact-table.spec.ts`, that goes to the last of 100,000 rows and back, and scrolls
away the row with the focus.
