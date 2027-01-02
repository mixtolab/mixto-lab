# Use for what does not exist a name nobody would give it, not the next one of a list

Date: 2027-01-02

**What happened.** Two tests of the sizes of the theme went red when the scale of widths of a cell grew. They
checked that a width out of the scale is caught, and the one they used as an example was `2xl`.

**Cause.** The example was the next step of the scale the day it was written. The scale took that step, and
the example stopped being one. Nothing was wrong with the rule or with the change.

**Since then.** The example has a name that no scale will have (`@cell-none:`). The third red test of that file was
right: the lines of the row of figures were written by hand and not taken from the theme.

**Guarded by.** `apps/web/src/lib/theme-tailwind.test.ts`.
