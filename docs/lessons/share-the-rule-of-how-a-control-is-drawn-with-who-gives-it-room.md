# Share the rule of how a control is drawn with what gives it room

Date: 2027-01-01

**What happened.** In the panel of a table, as soon as there was something to compare a column with, the three
buttons of «which change is good» fell in half the width and the last one went out of the panel, cut by the
edge of the window. The walks of the panel passed: they pressed the controls by their name and nobody looked
at where they ended.

**Cause.** Two places decided about the same control without telling each other. `PanelValue` draws a list of
up to three short names as buttons beside each other, and `FieldsGrid` gave half the width to everything
without a long name. Short names are exactly what is drawn as buttons, so the shorter they were the less they
fit. With the whole width one more was left, only in English: the buttons shared it in equal parts, and «Going
down» took two lines while the one beside it had room to spare.

**Since then.** Both ask the same function, `areTogether`, and what is drawn as buttons takes the whole width, in
every widget and not only in the table. Each button gets what its name needs and, if they do not fit, they go
on another line. What divides the room of a control asks how it is going to be drawn instead of guessing it from
its names, and it is looked at in both languages. Every group of buttons of the panels of the bars, the line, the
heat map and the table was measured in both.

**Guarded by.** `apps/web/e2e/table-panel.spec.ts`, that measures where every control of the panel ends and
whether a name is cut, in both languages. It fails with the old division and with the equal parts.
