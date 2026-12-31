# Give the focus back once its element is drawn, not on the next frame

Date: 2026-12-31

**What happened.** On the agents screen, after changing the daily calls with Enter, the focus was sometimes lost instead of
going back to the number. It was seen as a walk that failed once, in a pull request that does not touch that screen.

**Cause.** The number asked for the focus with `requestAnimationFrame`, taking for granted that the button would be there by
then. After waiting for the server, React draws when its turn comes, and a frame may come first: there was no button yet
and nothing said so. Delaying the drawing by two frames makes it fail every time.

**Since then.** The focus is given in an effect, that runs after drawing. No other place in the app or the packages gives the
focus on a frame or a timer.

**Guarded by.** `apps/web/e2e/agentes.spec.ts`, that delays the drawing and fails with the old mistake.
