# Draw no style attribute in what the server sends

Date: 2026-12-31

**What happened.** The map of a model set the widths of its columns with `style={{ "--map-columns": … }}`.
It looked right in development. In the built app the browser blocked it until React took over, and
the first walk of the screen went red with a content policy violation.

**Cause.** The content policy of the built app admits no `style` attribute written in the page. React sets
styles through the document, which is allowed, but what comes drawn from the server is an attribute.
`next dev` opens inline styles for the framework, so trying the screen there does not show it.

**Since then.** What is known when drawing goes in a class, with one class for each case. A `style` is only
for what is measured in the browser, such as the place of a line, and is not drawn before measuring it.

It happened again on 2027-01-02 with the fields of a calculated column, as wide as what is written in them.
They open with a click, where a `style` is allowed, so the walk was green. But the address of a column opens
them too, and there the server draws them. So what an address can open is walked by its address, and a field
says how many letters it has room for with `size`.

**Guarded by.** `apps/web/src/components/models/model-map.test.tsx`, that fails with the old map,
`apps/web/src/components/datasets/calculated/making-strip.test.tsx`, that fails with the old fields, and
`apps/web/e2e/fixtures.ts`, that fails any walk where the policy blocks something.
