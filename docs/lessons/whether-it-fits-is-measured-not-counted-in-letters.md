# Whether it fits is measured, not counted in letters

Date: 2027-01-02

**What happened.** In a narrow place, a ranking list cut names in the middle of a word («ACCE-SORI-OS») and left the change of the
last column past the edge of the card. With other names, in that same place, it read well.

**Cause.** The change went beside the value or under it by how many letters the longest name had. That says nothing of the
width of the card, nor of how long the value is written. Short names went beside always, also where there was no room.

**What was left.** Measuring was not enough, and it took four rounds to see it. Each fix was made for the width that had
failed: the number of the place was taken away, then the air before the figures, then the name went over them, and each time
another width broke. Three things were not measured: the room the column of the bar keeps for itself, what each column is
called (with short names, «Value ↓» is the widest of its column) and the line of the total. And the grid did not know the
least a name takes, so it gave that room to the others.

**Since then.** The widest line is drawn without being seen, with the letter it is read with, with the bar, the heads and the
total, and it is compared with the room there is: the change goes beside the value, under it, all the figures below the name,
or each in its own line. The grid knows that a name is never narrower than its longest word. A layout that changes with its
width is tried at every width, with names, figures and heads of several lengths, before it is fixed for one.

**Guarded by.** `apps/web/e2e/ranking-panel.spec.ts` («in a narrow place no name is broken in two and no figure goes past the
edge»), that walks 35 widths with two places of the bar.
