# Say the size of the page, not only of its texts

Date: 2027-01-02

**What happened.** The app was made dense, with body text of 13 px, and some texts stayed at 16: the names of the
connectors, what a person asked for, the tables of the map of a model, the question over the measures it proposes. In
the same panel a text was bigger than the title over it.

**Cause.** The page said its color and its font, and not its size. A text that names no size took that of the browser,
16 px. It was so since the first version, with body text of 14, and making that one smaller left it more in sight.
Looking for a size that is written wrong does not find it: nothing was written.

**Since then.** `globals.css` gives the page the size and the line of body text, and a text says its size only when it
is another one. It was looked for in the running app, and not in the code: the walks went through its screens with a
mark on the page that told which texts inherit from it.

**Guarded by.** `apps/web/src/lib/theme-tailwind.test.ts`, that reads the size in the compiled styles, and
`apps/web/e2e/data-requests.spec.ts`, that measures it on a text that does not say its own.
