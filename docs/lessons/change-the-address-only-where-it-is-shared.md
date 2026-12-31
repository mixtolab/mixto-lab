# Do not write the address behind the router on a page that also refreshes

Date: 2026-12-30

**What happened.** Right after adding a filter in the page editor, the page sometimes loaded again
whole and closed the form being filled in. It was first taken for a test that fails by chance.

**Cause.** The preview wrote its values in the address with `history.replaceState`. The router does not
learn of it, so the `router.refresh()` after each save brought another address than the one it
remembered. At the second time in a row Next loads the whole page.

**Since then.** The address is written only on a published page, where it is shared. A walk that fails
one time in three is looked into until its cause is known, not run again.

**Guarded by.** `apps/web/e2e/gallery-filters.spec.ts`, "adding filters one after another does not load the
editor again".
