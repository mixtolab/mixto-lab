# Look for each old case in the new tests before deleting the old ones

Date: 2027-01-01

**What happened.** The heat map was written again and its old tests were deleted. Two of their cases were in no new
test, and one of them no longer held: a column whose data is only in rows that do not fit was drawn empty.

**Cause.** The new tests were written from the new drawing and not from the list of the old ones. Nothing asks for
that list until the pull request has to say why each test goes away.

**Since then.** When a part is written again, each case of the test that goes away is looked for in the new ones, by
name, before deleting it. Writing the reason of a `quita` line is the moment to do it, not to sum it up.

**Guarded by.** `packages/widget-heatmap/src/read.test.ts`, with both cases.
