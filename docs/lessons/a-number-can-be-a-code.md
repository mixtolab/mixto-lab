# A number can be a code, and the first table does not take every place

Date: 2027-01-02

**What happened.** With nine real tables in a model, the measures it proposed started with «Sum of store code» and
«Average of SKU». The sales, the budget and the stock were further down or were not there.

**Cause.** Every column of numbers was proposed to be added up, in the order of its table, and the list was cut at twelve:
the first table with many columns took all of them. The tests had one table with two numbers.

**Since then.** What has decimals goes first. A whole number with the same name in several tables is the code of something
and goes last. The tables take turns. It is only an order: whoever wants to add up a whole number still can, and a
column declared as one that separates is not proposed.

**Guarded by.** `apps/web/src/lib/model-map/changes.test.ts`.
