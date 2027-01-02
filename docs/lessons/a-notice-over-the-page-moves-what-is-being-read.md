# A notice over the page moves what is being read

Date: 2027-01-02

**What happened.** On saving a page, «Saved.» appeared over it and pushed it 46 px down, and 104 with the way back to its values.
The bar already said that it was saved.

**Cause.** Each notice was put where it was easiest to draw, first in the column of the page, and no test looked at whether what
was under it kept its place. ADR 0311 had settled it for the published page, and the editor was left out as an exception.

**Since then.** What a screen says on its own goes at its foot (`InFoot`, ADR 0427), and what the bar already says is only heard.
An exception to a decision is written down with its reason, or it is the same failure waiting.

**Guarded by.** `apps/web/e2e/notices-do-not-move.spec.ts`: where the first chart and the map are before and after saving, failing
to save and touching a filter, on a computer and on a phone.
