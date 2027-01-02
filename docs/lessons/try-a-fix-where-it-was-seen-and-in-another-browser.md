# Try a fix where it was seen, twice, and the same page in another browser

Date: 2027-01-02

**What happened.** Someone left a page open in the browser of another app, came back, and the line of the chart was not there until it was
touched. We said that our charts had to be drawn again on coming back, and called it fixed after seeing it once in a page made to try it. In
the real page it still went blank.

**Cause.** Two things, and only one was ours. That browser turns a page on, off and on again when it is shown, sometimes without telling
it, and loses every canvas that was drawn before the second time: it was proven with plain canvases and nothing of this app, and in
Chrome 159 the same page lost none. What was ours came out on the way: the library asks for the pixels of the screen once, on loading, so a
chart was blurred after moving the window to a sharper screen, zooming, or opening the page out of view.

**Since then.** A chart is made again with the pixels of the screen it is on, and drawn again when the browser says that it gives back an empty
canvas (`packages/charts/src/on-screen.ts`). Nothing waits for a while to draw again: that would be a guess at the time another app takes. And a
fix is called one after trying it in the page where it was seen, more than once, and after asking whether another browser fails too.

**Guarded by.** `packages/charts/src/on-screen.test.ts`, for the pixels and the empty canvas. Nothing can guard the rest.
