# Give each warning the way to what it asks for, also when nothing else is on screen

Date: 2026-12-31

**What happened.** A table closed by its own access rules said "confirm it in Who sees each column", and there was no way to
get there: that panel is opened from a column, and without rows there are no columns to touch.

**Cause.** The panel used to be a tab, always in sight. On moving it to the line of each column (ADR 0359) nobody looked
at the table that delivers nothing, which is exactly the one that needs it. The text of the error stayed the same.

**Since then.** Where the rows would be, whoever can say who sees each column has the button that opens it, and then the one
that reads the rows again. When a screen changes the place of something, the messages that name it are looked for
(`grep` of its name in `messages/`) and each one is tried from the state in which it appears.

**Guarded by.** `apps/web/e2e/columnas-sensibles.spec.ts`, «a column known by its place is blocked when the query changes».
