# Look up a column by the same name the screen offers to mark

Date: 2026-12-31

**What happened.** A column without a name, or with a very long one, was marked as protected from the
screen, and the dataset stopped delivering data to everyone.

**Cause.** The dataset renamed those columns on saving, and the access door looked for the source's
name. Two places named the same column, each in its own way.

**Since then.** One function says the stored name, and the door uses it (ADR 0349). The other callers
of the door give it the saved columns, whose names the function leaves as they are.
A name that only says a place is also confirmed for one query and its columns, and asked for again
when they change: reaching the column by its place was not enough to know that it is still the same.

**Guarded by.** `packages/query/src/access.test.ts`, «las columnas que el dataset guarda con otro
nombre».
