# Keep what is known in sight while it is asked again

Date: 2026-12-31

**What happened.** In the editor of a page, right after saving, pointing at a column marked none of the
charts that use it, and the map of the model went back to «Reading…» with its figures blank. The walk of
the new screen found it before anybody used it.

**Cause.** Saving brings the page again from the server, with new lists of tables and models although
nothing of them changed. What is published of a model was renewed by deleting it, and whatever is worked
out from it (the map, the marks, the figures) had nothing to work with until it arrived. The marks were
also put only at the moment of pointing, so they did not appear afterwards.

**Since then.** Renewing keeps what was known and asks again; the answer takes its place, and one that does
not arrive takes nothing away. A figure only stays if the question is still the same. What each column
brings already did it this way; the same was looked for in the other stores of the editor and there are no
more.

**Guarded by.** `apps/web/src/lib/model-map/published.test.ts`, that fails if renewing forgets, and
`apps/web/e2e/page-origin.spec.ts`, that points at a column right after saving.
