# What checks a document stays out of the page that is only looked at

Date: 2027-01-02

**What happened.** A published page with one line went over what it may download: 526 kB, with a limit of 525. 65 kB of them
were the checks of the documents, that whoever only looks at a page never uses. They were there from before, and the
limit had been passing with them inside.

**Cause.** A few constants and two functions of color lived in the modules that check documents, and everything of a module
comes with what is asked of it. Besides, the package did not say that its modules do nothing on being loaded, so those that
nobody asked for came as well.

**Since then.** What a page needs to be drawn lives in modules without checks, and the package says it has no effects on loading.
Before raising a limit, one looks at what is inside: here it went down to 461 kB.

**Guarded by.** `apps/web/e2e/chart-modules.spec.ts`, that looks for the library of the checks in what the page downloads and
has a lower limit.
