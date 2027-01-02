# When a row gets lower, look at every state of a cell in the lowest one

Date: 2027-01-02

**What happened.** «Loading data…» was drawn under its card and over the next one in a widget of one row, on the page and in
the editor.

**Cause.** The state had padding of its own, 16 px, inside a card that already has it, so its text started 16 px under
the title whatever room was left. With the rows of before it fitted. They were made lower so that more fits on the
screen, and the walk that measures the states only had cells of two rows.

**Since then.** What fills a cell brings no padding, always has one whole line to say its state, and of the silhouette
draws what fits whole.

**Guarded by.** `apps/web/e2e/visor-celda.spec.ts`, with cells of one, two and three rows, without a title and with a long
one, loading, empty and failed, on the page, on a phone and in the editor.
