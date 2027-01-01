# Let whoever builds the page choose each thing a widget says, and not only all of it or nothing

Date: 2027-01-01

**What happened.** The heat map said three figures above it: the highest, the lowest and the total. Its panel could
only show the three or none. Which ones, in which order and what they are called was in the code, and so were its
colors. It was noticed by asking about it before it was merged, and it was the second time the same was asked for.

**Cause.** The panel was written from the options the widget had, and not from what is seen in it. A test checked that
every option had a control; none checked that everything that is seen had an option. A switch for the whole summary
looked like enough.

**Since then.** Before building a widget, what is seen in it is gone over part by part (each figure, its order and its
name, each color, names, bars, totals, the card on pointing) and each one has its control. What the code chooses is
where it starts, and it is seen in the panel: a list now says what it starts with, and its order is changed there.
The other widgets were gone over too. Those that still write words nobody can change are listed in the test, and that
list only gets shorter.

**Guarded by.** `apps/web/src/server/widget-words.test.ts`, where every word of a widget says which option changes it,
and `packages/widget-heatmap/src/component.test.tsx`.
