# Walk a new ability from the start, with nothing prepared, before saying it works

Date: 2026-12-31

**What happened.** Any column of a model could already be put in a chart without declaring it. A model with
nothing declared, which is who that was for, could not be published: its button waited for a measure. So no
page could use it.

**Cause.** The tests of each part, and what was looked at on screen, started from models that already had
measures. The condition of the button was from when a page could only use what the model declared, and
nobody looked for what else relied on that.

**Since then.** A rule that is lifted is looked for in every place that repeats it. And the ability has a walk
that starts where its person starts: an empty installation, a table, and nothing else prepared.

**Guarded by.** `apps/web/e2e/any-column.spec.ts`.
