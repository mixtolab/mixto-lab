# Write in the query editor as a person does, never with `fill`

Date: 2027-01-02

**What happened.** The walk of a table whose query loses a column went red with a content policy violation:
an inline style with the color and the weight of a SQL keyword. Nothing of the app writes that style.

**Cause.** Playwright's `fill` replaces what an editable element has with an editing command of the browser.
When the text it replaces is already colored, Chrome puts the new one inside an element with that color written
as a style, and the policy blocks it. It only shows once the colors of the editor have loaded, so the same walk
is green when the machine is fast. Typed, pasted, inserted at once, or erased and typed again, each measured with
the colors loaded, there is no violation: nobody who uses the app meets it.

**Since then.** The query is chosen with the keyboard (`ControlOrMeta+a`) and written with
`page.keyboard.insertText`, as the other walks already did. The rest of the walks were looked at: none fills it.

**Guarded by.** `apps/web/e2e/fixtures.ts`, that fails any walk where the policy blocks something.
