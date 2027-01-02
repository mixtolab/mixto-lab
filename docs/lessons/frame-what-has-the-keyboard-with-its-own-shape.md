# Frame what has the keyboard with its own shape

Date: 2027-01-02

**What happened.** The parts of a donut became buttons for the keyboard, and the one that had the focus was
framed by the browser: a rectangle around a curved piece, of which only some bits were seen under the
parts beside it. The treemap and the 100 % bar had the same frame, covered by their neighbours.

**Cause.** Inside an `<svg>` there is no order but that of the document: what comes after a piece is
painted over its frame. The walk checked that the part was chosen with Enter, and that is true with the
frame broken. It was seen in the screenshot.

**Since then.** A piece of a drawing that takes the focus goes with `outline-none`, and its own outline is
drawn last, with the color of the focus (`useFocused` and `Outline` of `@mixto/widgets-kit/parts/ink`).
When it is seen is left to `:focus-visible` and not asked once as the focus comes: a part chosen by hand
gets its frame with the first key.
What is new for the keyboard is looked at in a screenshot with the focus on it.

**Guarded by.** "the parts of a total and a crossing are configured on the page" in
`apps/web/e2e/composition-panel.spec.ts` for the donut, and the walk of the five widgets in
`apps/web/e2e/composicion.ts` for the treemap.
