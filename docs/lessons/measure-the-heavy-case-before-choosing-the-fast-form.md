# Measure the heavy case before choosing the fast form

Date: 2027-01-02

**What happened.** To look for repeated keys without a window function, the joined table was read a second time. Three times as fast in the
measurement, so it was written, tested and compiled. It had to be done again the same day.

**Cause.** It was measured with a table of 169 rows and another of one million, both read as they are. What is joined is the query of a
dataset, and it can be one that adds up half a year: there the second reading cost more than the window (586 ms against 486).

**Since then.** A form is measured with a light table, with a big one and with one that is a long query, and it is only kept if it loses in
none. Grouping the table by its key won in the three, and reads it once (ADR 0482).

**Guarded by.** `apps/web/src/server/model-engine.test.ts`, "looking for repeated keys does not stop the source from sharing the query out",
which counts how many times each table is joined.
