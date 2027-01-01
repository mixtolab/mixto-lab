# Look at every route that leans on a check before loosening it

Date: 2027-01-01

**What happened.** Reading the published tables and models was opened to whoever only uses the data. With it also opened
the chain of a model that is being written, looking at the drafts of a table and leaving a long query running: seven
routes that nobody meant to open. At the same time the published version of a model stayed closed, and the page of
whoever was given the new role would have failed on opening its model.

**Cause.** Those routes did not ask for a permission of their own. They opened the table or the model with the shared
function, which asked for `query.edit`, and leaned on its answer. Loosening that one question loosened all of them, and
none of their files changed. The closed one was the opposite: it asked by itself, and nobody looked at who used it.

**Since then.** Each route that changes, tries or leaves something running asks for it where it does it
(`assertChangesDataset`). When a shared check changes, the whole test of permissions runs before anything else is
written: it goes through every route with every role, so it says what opened and what closed.

**Guarded by.** `apps/web/src/app/api/permisos.test.ts`, which goes red if a route answers a role it is not declared for.
