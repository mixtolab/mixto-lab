# Measure only what is there from the first drawing

Date: 2027-01-02

**What happened.** While a scatter was being built, its drawing came out shorter than its cell.

**Cause.** `useHeight` and `useWidth` start to watch a box once, when the widget is first drawn. That box was only
there when there was something to draw: it came later, nobody watched it, and its height stayed `null`.

**Since then.** What is measured is there from the first drawing and in the same place, whether it has something
or not, and what comes later goes inside it. That way a filter that leaves nothing and is taken off changes
nothing either.

**Guarded by.** Nothing yet: the tests without a browser measure nothing. It is written beside that box in
`packages/widget-scatter/src/component.tsx`.
