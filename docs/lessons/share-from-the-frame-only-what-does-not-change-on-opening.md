# Share from the frame only what does not change on opening

Date: 2027-01-02

**What happened.** On a Mac, opening a page drew it twice and asked for its data twice. Nobody noticed: the
second one covers the first. The walkthroughs found it because they saw each widget two times.

**Cause.** The frame started to share what the bar of a page needs, and one of those things was whether
the keyboard is a Mac's, which is not known until the page is in the browser. What the server sends in
parts is not hydrated by then, and when a context over it changes React throws it away and draws it again.
On Linux the value does not change, so the checks of a pull request could not see it.

**Since then.** What is only known in the browser is read where it is written, with
`useSyncExternalStore`, and does not go through a context of the frame. The rest of the contexts over a
page were looked at: none of them changes on opening.

**Guarded by.** `apps/web/e2e/drawn-once.spec.ts`, that opens a page with the keys of a Mac on any system,
and fails if a widget is there twice or the data are asked for twice. With the mistake, all eleven were.
