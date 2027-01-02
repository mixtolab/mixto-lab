# A button has the height of one line, so its text takes one

Date: 2027-01-02

**What happened.** After inviting someone, «Copiar enlace» broke in two lines inside a button of 30 px: half of each word was
drawn over its edge. It was seen in a screenshot of Settings, People.

**Cause.** The class of every button let its text break, so that a long name coming from the data would not stick out. But the
height is that of one line, and a second one sticks out anyway. Beside a field that asks for the whole width, the button was
the one that gave way. The same block was written twice in the same file, and the break had been fixed in the other one.

**Since then.** The text of a button never breaks (`buttonBase`, `packages/ui/src/classes.ts`), and the field beside it is what
gives way. A name that comes from the data goes in its own `<span className="min-w-0 truncate">`. Two buttons that do not fit
side by side go one under the other. A failure is fixed in the shared class or piece, not where it was seen: what is written
twice is joined first.

**Guarded by.** `packages/ui/src/classes.test.ts`, and `apps/web/e2e/buttons-in-one-line.spec.ts`, which looks for text drawn
outside its button in 18 screens at four widths.
