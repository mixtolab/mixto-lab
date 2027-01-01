# Say the same figure in the rows of a column and in its total

Date: 2027-01-01

**What happened.** A table with a column drawn as a change said +34,805 %, +33,573 % and +34,213 % in its rows, and
105,000 in its total. Sorting by it went by another figure too. It was seen in a picture of the
page, after 84 tests of the table and 22 walks had passed.

**Cause.** The cell worked out the change, and the total, the order, the search and the filter took the value of the
measure, each by itself. The tests of the change looked only at its rows, the ones of the total only at columns that say their
value, and the one that tries every control asked whether the table changes, not whether it makes sense.

**Since then.** What a column says is worked out in one place, and everything of the column takes it from there. It was
looked for in the rest of the table: the progress had the same mistake in its total, its subtotals, its
order, its search and its filter. When something is drawn in another way, its total and its order are tried in
that way too.

**Guarded by.** `packages/widget-table/src/component.test.tsx`, `packages/widget-table/src/filter.test.ts` and
`apps/web/e2e/table-panel.spec.ts`, that fail with the code of before.
