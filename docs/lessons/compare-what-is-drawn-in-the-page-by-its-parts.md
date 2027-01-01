# Compare what is drawn in the page by its parts, not by its picture

Date: 2027-01-01

**What happened.** The walk that checks that the heat map ends up the same with and without motion passed on a Mac,
six times out of six, and failed in the checks of its pull request.

**Cause.** The map stopped being a canvas and became part of the page, and the walk began to compare two pictures of it
byte by byte. On Linux, two pictures of the same map differ in two dots of a letter out of 76,160, by 6 in 255: it is
how the browser draws the text, and not the map. It was seen with the same browser in a Linux container.

**Since then.** What is part of the page is compared by what the browser works out for each part: where it is, its
colors, how opaque it is and its text. That is exact, and it is different if a cell stays at 97% or one pixel lower.
A picture is only compared exactly when it comes from a canvas.

**Guarded by.** `apps/web/e2e/entrance.spec.ts`.
