# 0291. Formulas are computed in SQL Server

Phase and task: F1b · 3

Date: 2026-12-28. Status: the two new contract operations are approved; how they are used is proposed.
Follows [ADR 0228](0228-formula-language-contract.md) (the formula language), [ADR
0266](0266-formulas-in-mysql.md) (what does not fit fails) and [ADR
0288](0288-sql-server-summarizes-in-the-source.md) (summarizing in SQL Server).

## Context

A formula has to give the same figure in the source and in the app. Measured on SQL Server 2022:

1. **A condition is not a value.** You cannot deliver `a > b` as a column, or put a logical column in a
   `WHEN`.
2. **An exact number has 38 digits in total**, and when adding or multiplying the server drops decimals from
   the result without warning: two numbers with 18 decimals, multiplied, keep 6.
3. **It copies what you ask it to compute once.** When a part is named with a subquery (`once`), the server
   writes it again in every place that uses it. With eight parts inside one another it runs out of memory.
4. **It accepts 10 `CASE`s inside one another**, and about 100 subqueries.
5. Two texts that differ only in their trailing spaces are equal when compared.

## Decision

1. **Two more optional operations in `dialect.formulas`**: `flag` turns a condition into a value (and requires
   `condition`, which does the opposite), and `trim` removes the spaces at both ends. With `flag`, the engine
   knows for each part whether it wrote a condition or a value, and converts only where needed. A connector
   that does not declare them writes the same as before.
2. **Every exact number always has 20 integer digits and 18 decimals** (`decimal(38,18)`), and 19 integer digits
   are promised. A short product is multiplied directly; a longer one, in parts. If the result needs more than
   18 decimals, the query fails.
3. **A named part goes inside a `MAX`**, and so does each step of the 15 digits (below). It is the maximum of a
   single value, so it changes nothing, but the server computes it once. Twelve parts inside one another go
   from running out of memory to 0.2 seconds. A formula that compares an approximate number 16 times goes from
   failing after 25 seconds to 0.4.
4. **A condition decided by a number is named before it is turned into a value**, so as not to write it twice.
   Comparing an approximate number takes half the space.
5. **An `IF` in the "else" of another one becomes more cases of the same `CASE`**, in every source. How many
   fit is in the next section.
6. **60 subqueries inside one another are declared** (`nestedSelects`), with room to spare: the server also counts
   parentheses. A formula or a summary that needs more says it cannot be done in the source.
7. **A query bigger than the server accepts is reported as a limit of the source**, not as badly written.

## How many `IF`s fit one inside another

Measured through a widget, with the chain in the "then" or in the "else" of each `IF`:

| Where the chain goes                       | Exact numbers or texts | Approximate numbers | `AND` and `OR` in each condition |
| ------------------------------------------ | ---------------------- | ------------------- | -------------------------------- |
| Inside a sum or a maximum of each group    | 5                      | 3                   | 2                                |
| Sorting rows by the formula, in the "then" | 10                     | 5                   | 5                                |
| Sorting rows by the formula, in the "else" | at least 60            | at least 60         | at least 32                      |

In the first two rows, with one more the answer is a notice, never another figure. Which notice depends on the
length: the query is bigger than the source accepts, it has too many values, or it cannot be done in the
source. The second one is confusing, because whoever wrote eight `IF`s did not write 2,098 values. In the last
row those are the longest chains measured, and all of them gave the figure of the app.

Inside a summary few fit because a condition kept as a value is written twice, and the supporting columns of
the summary double with each level: two levels carry 28 values, six carry 576, and eight go past 2,098. In
Postgres they are 13, 45 and 61. Naming each condition once would raise the limit; it is not done here.

## The 15 digits of an approximate number

They are compared and rounded by their 15 digits, as in the app. The server delivers 17 (`CONVERT` with style 3),
and that tells which 15-digit number to round to, unless the two extra digits are exactly 50: then the number may
be right at the midpoint or slightly to one side. That is decided by multiplying without losing anything (the
product and its error, Dekker's method).

It works from 1e-29, and up to 1e19 to turn it into an exact number or 1e36 to compare two approximate ones.
Outside that range it fails.

## What it does not declare

`upper` and `lower`, because it leaves letters such as "ß" unchanged, and `instant_clock`, because its time zones
have other names. A formula that needs them says it cannot be done in the source.

## What was checked

- The formulas of the conformance suite, with four time zones: no difference from the app.
- 504 rows with numbers at the edge of what fits, through 11 calculations and 7 comparisons: the exact figure or a
  failure, never another figure.
- Each operation has a broken but plausible version, and the test finds it. `text`, `once` and `barrier` do not
  change the result of a formula: the barrier has its own test, and the deeply nested formula protects `once`.

## What is assumed, and what happens if it is wrong

- **That the server does not open up a `MAX` of a single value.** Measured on 2022. If another version did, a deeply
  nested formula would again need too much memory and be reported as a limit of the source. The figure does not
  change.
- **That `TOP` with the largest number lets nothing from outside in** (the barrier for row-level permissions). If it
  failed, a calculation on a hidden row could make the query fail; it would not show the row. One test fails
  without the barrier.
- **That the limits above are enough for most formulas.** Whoever goes past them gets a notice. Counting the nested
  `CASE`s before sending the query needs another contract field: that stays as a proposal.
