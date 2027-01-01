# Carry the cause of an error all the way to the screen

Date: 2026-12-30

**What happened.** A widget whose column had left said «something went wrong, try again». Trying again
gave the same, and nothing said what to change.

**Cause.** The engine answered that a field was missing, and which. The answer of the page kept only the
causes it had in a list, that one was not in it, and it came out as an unknown error.

**Since then.** A cause that a person can fix has its own name in the answer, its own sentence and no
«try again». Which field it is reaches only whoever edits the page, by the name the page already
asks for it with: one hidden by a permission gives the same reason.

**Guarded by.** `apps/web/src/server/model-query.test.ts`, "a column that a published page draws, and no
longer arrives", and `apps/web/src/components/viewer/widget-cell.test.tsx`.
