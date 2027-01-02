# Whether it fits is measured, not counted in letters

Date: 2027-01-02

**What happened.** In a narrow place, a ranking list cut names in the middle of a word («ACCE-SORI-OS») and left the change of the
last column past the edge of the card. With other names, in that same place, it read well.

**Cause.** The change went beside the value or under it by how many letters the longest name had. That says nothing of the
width of the card, nor of how long the value is written. Short names went beside always, also where there was no room.

**Since then.** The widest line is drawn without being seen, with the letter it is read with, and it is compared with the
room there is: if it does not fit, the change goes under the value, and if not even so, every figure goes below the name, which
keeps the whole line for itself. Taking away the number of the place was tried first: it gave a few pixels, and a longer word
or a narrower card broke again. It is done again when the card changes width.

**Guarded by.** `apps/web/e2e/ranking-panel.spec.ts` («in a narrow place no name is broken in two and no figure goes past the
edge»), that walks seven widths and fails with the old rule.
