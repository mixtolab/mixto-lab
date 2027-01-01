# Offer to choose only what can be answered

Date: 2026-12-30

**What happened.** Reading the code of an empty chart axis, a model with a calendar and no dated table
was seen to offer the common date as a cut, and to count as a model that can be split.

**Cause.** The calendar was taken as proof that there is a date. It stays when the last table with a date
leaves the model.

**Since then.** The common date is offered only if some table says which one is its date. The page editor
and the map of the model ask the same function (`modelFields`), so there is one place to get it right.

**Guarded by.** `apps/web/src/server/page-editor.test.ts`.
