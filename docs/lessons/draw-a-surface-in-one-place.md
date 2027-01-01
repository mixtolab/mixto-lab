# Draw a surface in one place, also where something else crosses it

Date: 2027-01-01

**What happened.** On the public screens, the light on the floor did not start where its arch ends. The
foot of each arch was lit from side to side and the strip of light began further in, more so the more the
sun went to one side.

**Cause.** The floor was drawn twice: outside, where a point is lit if its light crosses both faces of the
wall, and inside the opening, taken as lit without asking. At the line between the two they were apart by
what the light moves sideways while it crosses the wall, up to two fifths of the width of the arch.

**Since then.** There is one floor, and what crosses the wall is asked of both faces of the same arch.
Three more places asked only one face: the reflection, as wide as the opening instead of as the glass;
the light in the air at night; and, in very wide windows, the glass of the next arch, seen through the
wall. The sides of the openings have no light of their own that could be out of place.

**Guarded by.** `apps/web/e2e/arch-light.spec.ts`, which draws the light and reads its points at both
sides of the line of the floor, with the sun on each side, by day, at night and while it comes up. The
light in the air was only looked at.
