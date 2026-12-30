# 0254. The running total inside a formula

Phase and task: F3 · 23

Date: 2026-12-27. Status: built, not reviewed. F3 task 23. It applies `RUNNING` of
[ADR 0228](0228-formula-language-contract.md) (points 6 and 7) in the engine of
[ADR 0251](0251-the-engine-computes-formula-measures.md), with the running total rule of the charts
([ADR 0160](0160-shape-engine.md)). What is marked as **proposal** was not asked for.

## Decisions

- **It adds up the rows of the answer as they ended up**: ordered, cut to the first N and with the rest row at the
  end. That is why it is computed on the server and last. With two breakdowns it does not start over in each store: it goes on.
- **An empty value does not add.** Before the first value the running total is empty; afterwards, a row without data shows what there was so far.
- **What goes inside can be a calculation**: `RUNNING([venta] / [boletas])` adds up those ratios, and `RUNNING(RUNNING([venta]))`
  adds up the running total. `RUNNING([venta]) / TOTAL([venta])` is the curve that ends at one.
- **Without a requested currency it goes per currency.** Where a currency had no rows, its running total carries on.
- **One does not order by it** or by a measure that uses it: it depends on the order. It is rejected on reading the question
  (`sort_by_running`), like `sort_by_cumulative` in a chart.
- **Snapshots.** It does not accumulate stock of different dates (`not_additive_over_time`). Across stores of one same snapshot, it does.
- **The sum is exact**, and that of approximate numbers is compensated. Adding up quotients with different divisors enlarges the fraction on
  each row: from a divisor of 200 digits it is rounded, with 40 more decimals than those written. **Proposal.**

## Tests

In `model-engine.test.ts`, against Postgres: eight questions with eight formulas, each running total against its addends in the
same answer; currencies, empty values and snapshots. In `running.test.ts`, five thousand quotients without going over the cap of digits.
