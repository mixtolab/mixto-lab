# When a column gets an order, look for every list of its values

Date: 2027-01-02

**What happened.** A model said that the collections of a library go by their shelf. The table sorted them so from its header, but the
list to filter by that column came by how much was lent, because the rows had been asked for by that figure.

**Cause.** The list took the values as they appeared in the rows. That was the only order there was when it was written, and the
change that brought the other one looked at what sorts the rows and not at what lists the values. With the rows in the order of the
model both lists are the same, so it was not seen on the page made to try it.

**Since then.** The list goes by the order of the model ([ADR 0462](../adr/0462-a-cut-may-go-by-another-column.md)), and it is tried
with the rows asked for by a figure.

**Guarded by.** `packages/widget-table/src/filter.test.ts`, and `packages/widget-table/src/component.test.tsx` for the header and the
groups.
