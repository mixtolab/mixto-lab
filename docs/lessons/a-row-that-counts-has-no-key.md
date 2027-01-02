# A row that counts groups has no key in it

Date: 2027-01-02

**What happened.** With a minimum of rows per group and a cut by a yes or no, the answer said that one group was left out
and there were 154. The rows were right; what was said of what is missing was not.

**Cause.** Some sources say a yes or no as 1 or 0, and its column is turned back by its place in the row. The question that counts the
groups left out was read with the places of the groups, and it brings no key: its first column is the count. 154 was read as
«yes», and «yes» as 1. It happened in every source, and only the random questions asked to MySQL and SQL Server found it.

**Since then.** What the first columns of an answer are is said once, beside what writes the query (`firstColumnsOf`), and whoever reads
them asks it. What has a test of its own in other databases is also tried in those before a change of the engine is pushed.

**Guarded by.** `packages/query/src/source-shape.test.ts` («says how many groups are left out as they are, also by a yes or no»).
