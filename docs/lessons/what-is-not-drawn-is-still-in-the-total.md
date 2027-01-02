# What is not drawn is still in the total

Date: 2027-01-02

**What happened.** A donut of some sales with refunds said «Total $1,290.9 M». The source says $1,225.4 M. Beside it, a card
with the same measure said the right one. It was published, and the note under the chart only said that some rows were
not drawn. It was seen by someone trying the app as a new person.

**Cause.** A part below zero has no area, so it was left out of the drawing, and the total was added up from what was
drawn. A test fixed it that way: it said that 80, 20 and -50 are a total of 100.

**Since then.** The total comes from the rows, and the drawing from those that have an area. What is below zero is said with how
much it takes off, and no part says a share, because those drawn add up to more than the whole. It was looked for in the
other widgets that say a total or a share: the ranking and the table already counted it, and the 100 % bars say no
total. A figure a widget says is tried with a row below zero, and compared with the source.

**Guarded by.** `packages/widget-donut/src/parts/reading.test.ts`, `packages/widget-donut/src/component.test.tsx`,
`packages/widget-treemap/src/model.test.ts` and `packages/widget-treemap/src/component.test.tsx`.
