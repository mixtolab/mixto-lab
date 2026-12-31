# What the editor proposes on its own can be published as it is

Date: 2026-12-31

**What happened.** A line chart added from the gallery with everything it proposed could not be published, and
neither could a page with a new selector.

**Cause.** The gallery proposed the first column that fit. In a dataset with two dates, the first one was not the
one its period moves, and only by that one can two periods be compared. The selector proposed that same date as
its options, and a filter on a date cuts the period compared.

**Since then.** The date a period of the dataset moves is proposed before the others, and the options of a control
start with a column that is not a date.

**Guarded by.** `apps/web/src/lib/page-editor/page-editor.test.ts`.
