# A shared piece is walked wherever it is drawn

Date: 2027-01-02

**What happened.** The charts an empty page proposes stayed at «Loading data…» for good, all of them. Their data had arrived
in less than a second. It was so for hours, until every walk of the app was run.

**Cause.** What draws a widget began to ask, before downloading its code, whether something else goes in its place. «Nothing»
was looked for as a value that was not given, and the charts of an empty page give `null`, which is also nothing. Two lines
below, the same question was asked well. The change was for the tabs of a published page, and only the walks of
published pages were run: the same piece also draws in the editor, in the gallery and in an empty page.

**Since then.** The answer is worked out once and used in both places. And before a change to something that is drawn in several
places is called finished, the walks of each one of those places are run, not only those of the one it was for.

**Guarded by.** `apps/web/e2e/page-data.spec.ts` («an empty page starts with charts of its data, and one click leaves one in
it») and `apps/web/e2e/starting-table.spec.ts`, that fail with the old mistake.
