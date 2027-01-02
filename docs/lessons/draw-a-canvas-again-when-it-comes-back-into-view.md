# Draw a canvas again when it comes back into view

Date: 2027-01-02

**What happened.** Someone left a page open, looked at something else and came back: the line of the chart was not there. Its
title, its dates and its figures were. On clicking it, it came back. In the same page the chart was also blurred, drawn with half
of the pixels of the screen.

**Cause.** A browser lets go of what is drawn on a canvas while nobody looks at the page, and some do not put it back on their own:
the drawing is still in the canvas, and the screen shows it empty until something is drawn on it. It was proven with four plain
canvases and nothing of this app: of those, only the one that drew itself again on coming back was seen. We drew a chart once and
nothing told it that it was seen again. The blur has another cause: the library asks for the pixels of the screen once, on
loading, and that page was loaded out of view, where the browser said it had fewer.

**Since then.** Every chart is drawn again when the page is seen, when the browser gives a canvas back and when the page goes to a
screen with other pixels or is zoomed (`packages/charts/src/on-screen.ts`). Nothing is drawn while nobody looks. The other canvas of
the app, the light of the sign-in page, already woke up on coming back; the rest only measure text and are never seen.

**Guarded by.** `packages/charts/src/on-screen.test.ts`, in a real browser. What the browser does is imitated there by erasing the
canvas: the test browser never lets go of it.
