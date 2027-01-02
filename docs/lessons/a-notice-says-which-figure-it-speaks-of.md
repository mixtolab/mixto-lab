# A notice says which figure it speaks of

Date: 2027-01-02

**What happened.** A table of eleven columns said «Some calculations came out empty because a value was missing», and
nothing else. To know which one, every column had to be looked at.

**Cause.** The engine gives each notice with the name of its measure. The server kept only the codes, without repeating
them, because one text for each code was all that was written on the screen.

**Since then.** A notice about some figures travels with their names, and the widget says them as it calls them in its own
columns. One that is not drawn is not named: whoever looks would not find it.

**Guarded by.** `apps/web/src/components/viewer/widget-cell.test.tsx` («says which figures were left empty, as the widget
calls them») and `apps/web/src/server/model-query.test.ts` («says which figures were left empty because a value was
missing»).
