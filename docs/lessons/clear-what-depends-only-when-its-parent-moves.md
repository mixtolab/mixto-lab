# Return a dependent value to the page's only when what it depends on really changed

Date: 2026-12-31

**What happened.** Choosing again the region already chosen in a control emptied the city chosen under it.

**Cause.** The viewer dropped the value that had not changed only after it had applied every action of the
event, so the actions that depend on that change ran all the same.

**Since then.** The viewer looks at whether anything the event writes moved before clearing. It also
compares values by their content, as the controls do, so the same range with its keys in another order
is not a change.

**Guarded by.** `apps/web/src/lib/viewer/interactions.test.ts`, choosing again what is already chosen.
