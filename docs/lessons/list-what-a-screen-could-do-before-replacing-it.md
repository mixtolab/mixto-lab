# List what a screen could do before replacing it

Date: 2026-12-31

**What happened.** The place that took over from the list of tables searched by their name and columns.
The old one also searched in the description and in the text of the query, and for a while that was lost.

**Cause.** The new screen was drawn from what is seen in it. What the old one did without showing it was
only written in its walk and in the label of its search box.

**Since then.** Before a screen is replaced, its walks are read and each thing they do is found a place in
the new one, or is said to be gone. A walk is not cut down to what the new screen does.

**Guarded by.** `apps/web/e2e/datasets.spec.ts`, which still searches by the text of the query, and "finds a
table by its description or its query, and says so" in `apps/web/src/lib/data-place/blocks.test.ts`.
