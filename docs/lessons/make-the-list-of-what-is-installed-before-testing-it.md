# Make the list of what is installed before testing what was just joined

Date: 2027-01-02

**What happened.** The bridge was joined with the rest and 5,787 tests of the app passed. In the browser, a page made from a table
offered a bridge where it had always offered a donut. Its own test says «donut», and it passed too.

**Cause.** Two things. The list of widgets the app carries is made by a script and is not in the repo: `pnpm test` makes it, and
Vitest called on its own does not. The tests ran with the list of the day before, without the bridge. And what was proposed for
the parts of a total was the first widget by its name: any new one could take the place.

**Since then.** The tests of the app make the list themselves, however they are called. What goes first in each place of a proposal is the
widget that declares it answers what is asked there (`starts`), and not the one whose name comes first.

**Guarded by.** `apps/web/src/server/testing/installed-parts.ts`, which runs before any test, and
`apps/web/src/server/propose-page.test.ts`, which failed as soon as the bridge was in the list.
