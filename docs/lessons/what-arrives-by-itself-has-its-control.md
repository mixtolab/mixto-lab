# What arrives by itself has its control too

Date: 2027-01-02

**What happened.** A table made from a model showed its total, and its settings did not say a word about it: it could not be
taken off, renamed or moved to the other end. Two tables of the same page had theirs at the bottom and one at the top, and
there was no way on screen to make them alike.

**Cause.** An option is offered when the widget brings the data it draws, or can ask for it. Over a model the answer was always
no, because a question to a model has no additional shapes. Later the total of a model began to arrive by itself,
from another place, and nobody went back to that answer.

**Since then.** Each type says which figures its source gives without anybody asking, and the panel offers what
draws them. What is seen on a page is looked for in the panel before it is called finished.

**Guarded by.** `apps/web/src/server/page-editor.test.ts` («offers over a model what its source gives without anybody writing
it»), which goes over every installed widget and fails with the old mistake.
