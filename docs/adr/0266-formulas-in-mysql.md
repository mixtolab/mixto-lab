# 0266. Formulas are computed in MySQL, and a calculation that does not fit fails

Phase and task: F3 · 23

Date: 2026-12-27. Status: the contract was approved by the team on 27-Dec-2026. Task 23 of F3. Follows
[ADR 0228](0228-formula-language-contract.md) (the formula language) and
[ADR 0233](0233-mysql-and-compatible-databases.md) (the MySQL connector).

## Context

A formula has to give the same figure in the source and on the server. The contract assumed that the source keeps the
digits that are needed. Postgres meets it and MySQL does not: an exact number has there at most 65 digits, 30 of them
decimals. Tested against MySQL 8.4, what does not fit does not always give an error:

1. **A product loses decimals without warning.** Four numbers of nine decimals multiplied give zero.
2. **One that would fit loses them too.** MySQL multiplies in nine groups of nine digits. If the two numbers take up
   more, it removes decimals from each one before multiplying.
3. **A number of more than 35 integer digits is changed for the largest that fits** on passing through a derived table, and
   a query with subqueries uses them wherever it likes.

And a fourth thing, which does give an error: MySQL admits 63 `SELECT`s one inside another. Each of the precautions below writes one or
two, and a long formula can use them up.

## Decision

1. **A calculation that does not fit makes the query fail. It never gives another figure.** Rounding or trimming would be showing a wrong
   number that looks like a good one.
2. **The dialect says how far it is exact** (`exactNumbers`: how many integer digits and how many decimals). It is optional: without
   it, the source keeps what is needed, like Postgres, and nothing changes. MySQL declares 35 and 30.
3. **Whoever declares that limit writes three more operations**: `fits` (the number if it fits, or it fails), `multiply` (the product, or
   it fails) and `short_float` (an approximate number, which is written with its 15 digits). The manifest is rejected if one is missing.
4. **`condition` is another optional operation**: a boolean column written the same as a comparison. In MySQL one is a
   set of bits and the other a number, and mixed they give an error or an odd text.
5. **A template can measure 2000 characters**, not 1200. That of the 15 digits in MySQL measures 1300.

6. **The dialect says how many `SELECT`s it admits one inside another** (`nestedSelects`, optional). A formula that asks for more is not
   sent: it answers `formula_not_in_source`, because of size. What goes around the formula is counted with the
   finished query ([ADR 0267](0267-mariadb-summarizes-at-the-source.md), which replaces the fixed 13 that were set aside here).

Points 2 to 6 change the connector contract ([ADR 0228](0228-formula-language-contract.md)). Everything that
is added is optional: no existing connector has to change.

## How it ended up in MySQL

- **A short product is multiplied directly**: with up to 15 decimals in each number, what MySQL removes are zeros. A
  longer one is done by parts, integer and decimal, and if between the two they pass 30 decimals, it fails.
- **A sum is looked at once, at the end**, whether it has two parts or hundreds: each part fits, so what it goes over halfway is
  little and MySQL still stores it. A sum of 240 columns works. What does get used up are products inside
  products: `((x + a) * b - c)` can be repeated 8 times.
- **An approximate number is compared first by its 15 digits written as approximate**, and only if they tie, by the exact one. The
  exact of a very small one does not fit in 30 decimals, and two different ones would look equal.
- **The 15 digits are taken with exact integers**. Neither `POW` nor `LOG10` are exact there.
- An approximate number greater than 0 and smaller than 1e-29, or of 1e35 upward, fails on being made exact.
- **It does not declare three operations.** `upper` and `lower`: MySQL leaves some letters the same (the "ß"). `instant_clock`:
  the function that changes zone returns the time unchanged, silently, if the date is outside its range or if the
  server does not have the zones loaded. A formula that asks for them answers `formula_not_in_source`, like any operation
  that a source does not declare.

## What the person sees

If a calculation does not fit, the general error of the source. It does not say that it is because of the length of the number, because the only way of
making a row fail in MySQL inside a `SELECT` is to provoke a range error, and that message is the same for everything.

## MariaDB

It computes them since [ADR 0270](0270-formulas-in-mariadb.md), with its own templates where needed.

## How long it takes

In MySQL 8.4, over half a million rows, adding up the formula:

| Formula                        | Time  |
| ------------------------------ | ----- |
| The column alone               | 0.2 s |
| Dividing two columns           | 0.3 s |
| Multiplying two columns        | 1.5 s |
| Two products and a subtraction | 2.4 s |
| Dividing and rounding          | 2.9 s |

Each product costs about 2.5 seconds per million rows; without the precautions, the sum takes 0.2 s. It is the price of the
figure being the same. It is left as a proposal that the connector say the length of each column: with two columns that fit with room to spare,
the product would be written directly.

## How it was checked

- The conformance suite (`formulas`) runs against the real server, and now also tests what does not fit: it has to fail.
- Some 100,000 random formulas give the same in MySQL and on the server.
- Apart, products, sums, roundings and comparisons at the edge of what fits: each row gives the exact figure or fails.
  That test found point 2 of the context, which the random formulas had not seen.
- Broken on purpose, the templates and the protections make some test fail.
- **Aurora and Cloud SQL with MySQL were not tested.**

## What whoever follows inherits

- Today **nobody calls these formulas in MySQL**: the model engine does not accept a source whose text rounds
  approximate numbers (`textRoundsFloats`), and the widgets without a model do not have formulas yet.
- **On connecting them one has to take care of the sum.** These protections look at each row. A sum of more than 35 integer digits that
  passes through a derived table is also trimmed silently: the total has to go through `fits` before leaving the
  aggregation.
