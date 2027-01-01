# Renew the reference pictures of the phone with those of the computer

Date: 2027-01-01

**What happened.** The icon of Data in the menu changed, and the reference pictures of the computer were renewed
the same day. Those of the phone, where the same icon is in the bar below, stayed with the old one for
several stages and were found by running every walk before joining another branch.

**Cause.** The pictures of the components are in two walks, `componentes` and `componentes-telefono`, and only the one
that was known to have the menu was run. The menu is in both, drawn by different pieces.

**Since then.** After a change in the frame of the app (the menu, the top bar, the bar of the phone) both walks are
run, and both are renewed for the Mac and for Linux with the browser of `scripts/e2e-browser.mjs`.

**Guarded by.** `apps/web/e2e/componentes-telefono.spec.ts`, that fails with the old pictures: it has to be run.
