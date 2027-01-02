# Measure a figure as the page writes it, not with a pen

Date: 2027-01-02

**What happened.** A donut decided how wide its columns were by measuring their text with a canvas. Its tests passed.
Drawn for real, the names were cut by a letter, and in a narrow card the middle of the hoop had room for a figure that
was left out. It was seen before publishing it, by looking at the widget at each size a card can have.

**Cause.** A canvas writes with the font and nothing else. The page writes the figures of a table all as wide as each other, and
with the space between letters of the theme. «$1,111.1 k» takes 54 px in one and 71 px in the other. Measuring a
zero in place of each figure errs to the other side: 84 px.

**Since then.** How wide a figure is comes from one written on the page with the same class, and only words are
measured with a canvas. It was looked for in everything that measures: the plot with columns of `widgets-kit` measures its
figures with a canvas too, and that one is still to be done.
A piece that decides what fits is looked at in every size and with both the longest name and the largest figure before its
tests are called enough.

**Guarded by.** `packages/widget-donut/src/parts/columns.test.ts`.
