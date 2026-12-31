# Offer help for as long as what it gives is missing, not until something else is made

Date: 2026-12-31

**What happened.** Someone installed the app, made their account and created an empty page. From then on nothing
in the app said there was a page with sample data: they had nothing on screen and did not know how to go on.
The only way to it was to delete their page.

**Cause.** The home offered it inside `if (pages.length === 0)`. What the sample gives is data to look at, and what was
asked was whether there were pages. The tests walked only the path in which the sample comes first.

**Since then.** The condition names what is missing: no connection and no dataset. And what is offered once has a
second place that does not depend on the state of the workspace, here the screen where a page is
created. It was looked for in the rest of the home: «Connect more data» was said to whoever had none, for the same
reason.

**Guarded by.** `apps/web/e2e/sample-data.spec.ts`, that makes an empty page first and then looks for the sample.
