# 0236. The page editor: the gallery, the drawn page and its code

Phase and task: Task 21 F2

Date: 2026-12-26. Status: proposed, with F2 task 21.

## What was missing

Pages were saved, published and seen (ADR 0159 and 0166), but creating and changing them was only
through the API.

## What was decided

**The screens use the routes that already existed.** List, new page, saving, publishing, checking and
versions go through the same routes as any other client. There is no separate path for the app.

**It opens on the page, not on the code.** Whoever builds pages has no reason to program: on the
left the gallery and the versions, on the right the drawn page. The document stays in the
"Código" tab, for whoever wants it. The problems the check finds are also seen under
the page, and on touching one the code opens at that place.

**Adding a widget saves.** The preview draws what is saved; so that the widget is seen appearing
with its data, adding it saves a new version and the screen takes it into view. Saving does not
publish, and earlier versions remain. It saves the whole document, with what had been written by
hand without saving. If saving fails, the widget stays in the draft and it is said above. The other way out,
drawing what is not yet saved, asks for a route that gives data to any document: it is left for
another task.

**The document is the text that is edited.** The gallery has no model of its own: it adds the widget to the
JSON and the person can keep changing it. What each type asks for (slots, roles, column types,
size, mandatory options) comes from its definition (ADR 0157). No screen names a type.

**The server says what holds.** The editor asks for the check while one types (the same as on saving
and publishing) and shows each problem with its sentence. The browser does not check on its own.

**The preview draws the saved version**, not what is not yet saved. Its data is asked for through
a new route, `POST /api/w/{slug}/pages/{pageId}/versions/{versionId}/data`, with the same body and
the same answer as that of the published page. It asks for `page.edit`, and the engine still requires
`query.edit` on each dataset that the published version does not declare: the preview shows nobody
a piece of data they could not see. That is why it is not a new contract: it is the same protocol over another
version of the same page. The bindings between widgets and data always come from the saved version
the server reads, never from the browser.

**It goes inside the screen, not in a frame.** The content policy forbids frames
(`frame-ancestors 'none'`, ADR 0058). The preview grid looks at the width of its container
(`@container`) and not at that of the window. The published page decides by the window (768 and 1024), but
the gallery takes width away from the preview: with the same breakpoints it would show the phone
layout on a computer. That is why the preview moves to the desktop one from 640 and does not show the
tablet one.

**From the preview, opening another page opens another tab**: leaving the screen would lose what was
typed. The app links ask before leaving with unsaved changes.

**Without new libraries.** The editor uses the CodeMirror the query one already uses. The colors of the
JSON and the autocomplete are our own: the autocomplete comes from the document schema (ADR 0151),
from that of each type's options and from the published datasets.

**Data that does not fit says so.** When a result arrives cut by the cap of rows or of
size, or its calculations do not fit in the given memory, computing over a part would give false numbers. The
part of that widget carries `cause: "too_much_data"` and the screen says the cause and what to do, without
offering to retry. Changing the underlying cap is left for the data cube.

**A new widget does not leave gaps.** Each row of the grid adds up to the full width and its pieces have
the same height. The new one takes what is left over from the last row; if that row is split in equal
parts of similar height, it is split again with it (four figures, two charts); if not, it opens a
whole row. Splitting changes the width of those that were already there, only in that row. What was built by hand with
different widths is not touched.

**What was typed does not depend on leaving properly.** Each open editor leaves its draft in the browser, per
person and page, with a random identifier and the version it was typed on: it covers the Back
button, a reload, an ended session or any exit that does not ask. Two tabs do not step on
each other, and what is typed while saving stays as a draft of the new version. A draft is only
deleted when its text is already saved, when another editor takes it or when the person
discards it; those that do not apply themselves are offered one at a time. If another tab deletes that of an editor that
is still open with changes, this one writes it again. It is assumed that the browser lets one write;
if not, the warning on leaving remains, which is what there was. It is not a copy on the server: on another machine
it is not there.

**Publishing what was just edited says which version it goes on.** The header button sends the number of
the version that is seen (`baseNumber`, optional) and the server rejects it with `stale_page` if another
person saved afterwards, the same as on saving. Publishing a version chosen from the list goes without a number:
there exactly that one is asked for.

**A mandatory parameter asks for its value on adding the widget**, and it stays as the starting value of the
page variable. Without that the check took the page as publishable and the widget always failed.
A period (`date`, `date_range`) starts only with a relative one, and it is the only one that two
parameters with different names share. Numbers are read as the workspace format writes them (ADR
0229) and without guessing: "1.5" where thousands go with a point is rejected with an example, and a list of
numbers is separated with a semicolon when the comma is that of the decimals.

## What is left out

The screen of named comparison rules, the gallery of each widget in each state and in the
two theme modes, and renaming, moving, deleting or duplicating pages.
