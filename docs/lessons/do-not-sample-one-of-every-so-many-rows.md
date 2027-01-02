# Do not sample one of every so many rows

Date: 2027-01-02

**What happened.** With 4,000 made-up rows, a new scatter said that its two measures always went together, and
in 12 of every 100 pairs they did not. It was seen in a screenshot, before it was published. With fewer rows,
which are all compared, it said it right.

**Cause.** With many rows it compares some of them, and it took one of every six. Those rows repeated every so
many, as those of a day of the week or of one store after another do, so it saw the same one of each turn. The
line of what is expected was taken from a sample made the same way. It was proven with rows that repeat every 2 to
12: the part of the pairs that go together was off by up to 19 points of every 100.

**Since then.** The sample goes by the golden ratio: it is spread over all the rows, never falls in step with
them, and is always the same. What rounds to ten of every ten is «almost always», and only all of them is
«always». No other widget takes a sample of its rows.

**Guarded by.** `packages/widget-scatter/src/usual.test.ts`, that compares it with all the pairs and fails with the
old sample.
