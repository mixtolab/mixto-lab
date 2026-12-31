# Test that a button over a drawing can be clicked, not only that it is visible

Date: 2026-12-31

**What happened.** On a phone and a tablet, the button that pauses the background of the sign-in screen
could not be seen or touched. On a computer it could.

**Cause.** The drawing carried `order-last`, to go below the form. In a flex box `order` also decides
what is painted on top, so the drawing covered the button that comes after it in the page. Giving the
button the same order did not fix it: one with `absolute` always counts as order 0. A check that it "is
visible" passed: for the browser, a covered button is.

**Since then.** The frame is a grid: the drawing goes first in the page and each piece says its row, which
does not change what is painted on top. The walkthrough on a phone clicks it: a click fails if something in
front takes it.

**Guarded by.** `apps/web/e2e/public-backdrop.spec.ts`.
