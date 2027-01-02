# Look at how a column reads, and not only at how each of its figures does

Date: 2027-01-02

**What happened.** The coverage of some shops was read 1.1, 0.979 and 1.23 in the same column. It was seen on building a page with
data that looked like those of a company.

**Cause.** The rule to write an average short was made and tried for a figure alone. A table applied it value by value, and no test had
figures over and under one in the same column: those of the examples were amounts and whole numbers. The first fix left the shortened
figures out, and «40M» was still over «29.9M»: it was seen on looking at the whole screen, and not in its tests.

**Since then.** A column has its own decimals, for its rows and its total
([ADR 0455](../adr/0455-a-column-of-figures-has-the-same-decimals.md)). What is decided by the value is tried with values on both sides
of where it changes, drawn together.

**Guarded by.** `packages/widget-table/src/even.test.ts` and `packages/widget-table/src/component.test.tsx`.
