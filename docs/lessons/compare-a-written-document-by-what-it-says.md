# Compare a written document by what it says, not by the text of its JSON

Date: 2026-12-31

**What happened.** In the page editor, after undoing a change the settings of a widget written in an
earlier version of its type closed by themselves.

**Cause.** The editor compared the widget with the one the server had converted by the text of both.
Undoing writes the page again with the same content and its keys in another order.

**Since then.** It compares them with `sameJson`, and leaves the place on the grid out, which the
conversion does not read: moving a widget closed its settings the same way. The other comparisons by
text in the editor (`live-view.ts`) compare answers of the server, whose order does not change.

**Guarded by.** `apps/web/e2e/editor-arrange.spec.ts`, which undoes and then uses the handles.
