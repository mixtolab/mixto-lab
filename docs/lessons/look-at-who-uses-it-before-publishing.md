# Look at everything that uses a thing before publishing it

Date: 2026-12-30

**What happened.** Publishing a dataset without a column said it had gone well, and left metrics and
published widgets broken. The list of what to fix in a page did not see it either.

**Cause.** Each check looked at one link of the chain: a page against its model, a model against its
datasets. A column that leaves breaks two links further on.

**Since then.** Publishing a dataset or a model first says what works today and would stop, up to the
widget. A page is checked against the datasets of its models too.

**Guarded by.** `apps/web/src/server/publish-impact.test.ts` and `apps/web/src/server/page-references.test.ts`.
