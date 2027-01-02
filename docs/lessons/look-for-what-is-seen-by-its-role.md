# Look for what is on the screen by its role: right after a page is opened there may be a hidden copy of it

Date: 2027-01-02

**What happened.** A walk failed once and passed the next time. Right after opening a page again it wrote in
the field `#run-seccion` and there were two.

**Cause.** What the server sends of a page comes in a hidden block while «Loading…» is seen. React puts it in
its place a moment later, or the browser draws it first and React takes the block away, around 100 ms later. In
that time everything in the page is twice: once seen and once in a block with `hidden`, at the end of the
document. Nobody sees it, reads it or touches it, so there is nothing to put right in the page. A selector
by `id`, `getByLabel` and `getByText` find both; `getByRole` leaves out what is hidden.

**Since then.** What a walk touches right after `goto` or `reload` is looked for by its role and its name. A walk
that fails only sometimes is looked at with what the document had at that moment before it is called slow.

**Guarded by.** `apps/web/e2e/table-rows.spec.ts`, which writes in that field by its role.
