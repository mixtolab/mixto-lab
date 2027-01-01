# Ask which walks open a screen when it moves or changes its shape

Date: 2027-01-01

**What happened.** The settings went from tabs to a list of sections, each at its own address. The CI went
red with a walk that looked for the line under a tab there, and two of the new addresses had no walk that
checks them: one at all, the other on a phone.

**Cause.** The walks to run had been chosen by the texts and the addresses that changed. That one names
neither: it reaches the tabs by their shape (`main nav a`) to look at how they move. And the check that
says which screen nobody opens was not run, because it is not one of the walks.

**Since then.** When a screen moves or changes its shape, `node scripts/check-page-walks.mjs` is run, which
takes a second, and `apps/web/e2e` is also searched for the part that goes away (here, `nav a` and `tab`),
not only for its words.

**Guarded by.** `scripts/check-page-walks.test.mjs`, that goes red with a screen that no walk opens, and
`apps/web/e2e/screens-arrive.spec.ts`, that looks at the sections and at a tab where there is one.
