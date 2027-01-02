# Ask the source for the figure of the whole when its parts do not add up to it

Date: 2027-01-02

**What happened.** A donut of the late payments of three stores said «Total 40.81 %». It was 12.23 %. Another one, of an
average, said 306,391 where the source says 61,268. It was seen trying the app from an empty installation, after every
test of the donut had passed.

**Cause.** The widget added up its rows to have a whole. Its tests used sums, where that is right, and a widget is not told
what its data is about, so nobody asked whether the rows could be added up. The bars that are stacked and the
combined chart asked it only of their first measure.

**Since then.** A type says which whole its rows are parts of, and the server asks the source for it when adding up may
not give it. It was looked for in every widget that adds up rows: the donut, the treemap, the 100 % bars, the stacked
bars and the combined chart had it; the table, the heat map, the ranking, the findings and the goal already asked. The
same mistake was inside the charts
layer: the library adds up the rectangle around all the others by itself, and said it on pointing at it. A widget that
puts rows together is tried with an average, a ratio, a distinct count and a sum.

**Guarded by.** `packages/widgets-kit/src/wholes.test.ts`, `packages/widget-donut/src/component.test.tsx`,
`packages/widget-treemap/src/component.test.tsx`, `packages/widget-percent-bars/src/model.test.ts`,
`packages/widget-bar-chart/src/component.test.tsx`, `packages/charts/src/exact-values.test.ts` and
`apps/web/src/server/page-data.test.ts`.
