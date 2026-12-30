# 0270. Formulas are computed in MariaDB

Phase and task: F3 · 23

Date: 2026-12-27. Status: approved. Task 23 of F3. Follows [ADR 0266](0266-formulas-in-mysql.md) (formulas in
MySQL) and [ADR 0267](0267-mariadb-summarizes-at-the-source.md) (MariaDB summarizes in the source). The new field of the contract
was approved by the team on 27-Dec-2026.

## Context

A formula written for the source names what it uses more than once, so as to compute it only once per row (`once`). In
the other databases it is a derived table that looks at the outer row. MariaDB does not let a derived table look at it. The only one
that can is `JSON_TABLE`, and there one has to write what type each value is. The contract did not tell the template.

## Decision

1. **A new optional field in the contract, `valueTypes`**: the column type that stores each value of a formula
   (integer, exact, approximate, boolean, text, date and date with time). The `once` template can write it with `{3}`.
   They go together: the manifest is rejected if one is there and the other is missing. No existing connector changes.
2. **A template can carry braces inside a quoted text** (`'{:.14e}'`), but not a placeholder. It is only for the
   manifest check.
3. **MariaDB declares `formulas`**, with the same operations as MySQL. Almost all are written the same and are only
   once in the code.
4. **MariaDB promises 27 integer digits and 30 decimals** (`exactNumbers`). It stores 65 digits and up to 38 decimals, and a
   column can have them all: with 38 decimals there are 27 integer digits left. What does not fit makes the
   query fail, as in MySQL.
5. **The connector asks the server whether it computes well before the first formula** (`formula-check.ts`). There are versions
   of MariaDB that give another figure without warning. In one of those the formula fails with the reason, and the rest works the same.

Whoever writes the formula does not ask which database it is: it uses the type if the connector says it. With `valueTypes`, an approximate number that is
named goes first to double precision.

## What MariaDB does differently

- **Two functions get it wrong with an empty value.** `SFORMAT` of an empty number gives zero, and `REPLACE` returns the text if it did not
  find what to change, even if the replacement is empty. The two templates look first whether there is a value. The
  random formulas found it.
- **The 15 digits of an approximate number come out in one line** with `SFORMAT`, which rounds a tie to the even digit. In MySQL
  the same calculation measures 1300 characters.
- **A very long text does not fit in the JSON.** It happens if, written there, it measures more than what the server lets be sent at
  once (`max_allowed_packet`, 16 MB from the factory). MariaDB would give empty without warning. The template makes it fail.
- **It remembers what a subquery answered and looks it up the way the outer column compares** (ADR 0267). The rule of that
  ADR was that the templates carry no subquery that looks at a text column, and `once` is one. It is met
  in another way: **a formula never looks at the raw column**. It reads it already converted to the text that compares letter
  by letter (`exactText`), and that way "ab" and "AB" are two distinct values also for what MariaDB remembers. With the raw
  column, a test gives 30 rows instead of 10; with the converted one, 10. That test stays.
- **A `FLOAT` column enters the JSON with the digits it is shown with, not with the number it is**: 0.1 instead of
  0.100000001490116. That way `IFEMPTY([a], [b]) = [a]` gave false. Passing it first to double precision fixes it. The
  review found it: the test data had none.
- **Below 1e-24 an approximate number loses digits on becoming exact**, because the decimals are 38. In MySQL it happens higher up.

## The versions that compute wrong

The review found this too. Each formula that names a value depends on `JSON_TABLE` looking at the outer row correctly:

| Tested versions                                                                    | What they do                                                |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| 10.7.8, 10.10.7, 10.11.2, 10.11.8, 11.0.6, 11.4.2                                  | Give all the rows what belongs to the first one             |
| 10.11.9, 11.1.6, 11.2.5, 11.4.3, 11.5.2                                            | Put an extra backslash before each backslash and each quote |
| 10.6.18                                                                            | Does not have `SFORMAT`                                     |
| 10.11.10, 10.11.20, 11.2.6, 11.4.4, 11.4.14, 11.6.2, 11.7.2, 11.8.10, 12.0.2, 12.3 | Fine                                                        |

That list is not kept in the code: it ages, and it says nothing about a version nobody tested. The first time a
connection receives a formula that names a value, the connector runs a query with known values (texts with backslashes,
quotes and capitals, a number of 65 digits, an approximate number, a date), with the same templates and the same session
settings. Everything has to come back the same. It takes 1 to 4 thousandths and separates the 22 versions like the table. A new connection
asks again, because the server may have changed.

The formula is recognized by the text with which the `once` template begins, which is a constant. One that names nothing does not
go through there and runs on any version.

## What it does not declare

`upper`, `lower` and `instant_clock`, for the same reason as MySQL: it leaves some letters the same (the "ß"), and the function that changes
zone returns the time unchanged if the date falls outside its range.

## How long it takes

In MariaDB 11.4, over half a million rows, adding up the formula:

| Formula                        | Time  |
| ------------------------------ | ----- |
| The column alone               | 0.2 s |
| Dividing two columns           | 0.4 s |
| Multiplying two columns        | 2.9 s |
| Two products and a subtraction | 4.8 s |
| Dividing and rounding          | 1.9 s |

A product costs about twice as much as in MySQL. It is the price of passing each value through the JSON.

## What is assumed, and what happens if it fails

- **That the server check is enough.** It covers the two failures that are known. A version with another, different failure, that does not
  touch those values, would give another figure. The conformance suite bounds it, running against the latest patch of 11.4.
- **A `FLOAT` column** reaches the calculation as the database stores it, not as the connector shows it: 1.1 is
  1.10000002384186. The same happens in MySQL and [ADR 0233](0233-mysql-and-compatible-databases.md) already said so. It has to be solved on
  connecting the widgets.

## How it was checked

- The conformance suite (`formulas`) now runs against the two servers.
- Some 65,000 random formulas in MariaDB 11.4, 7,700 in 10.11 and 7,700 in 11.8: no difference with the server.
- The edges (numbers that fill the column, 38 decimals, approximate numbers that no longer fit on rounding) give the exact
  figure or fail, on both servers.
- The grouped formulas and those with row permissions now also run in MySQL and MariaDB, over columns that do not distinguish
  capitals.
- The formula tests and the conformance suite pass whole on the versions of the last row of the table. On the others, the
  formula does not run.
- Broken on purpose, the templates make some test fail.

## What stays the same

Nobody calls these formulas in MySQL or MariaDB yet: the widgets without a model will use them. On connecting them one has to
take care of the sum, as ADR 0266 says.

## Alternatives

- **Asking for a minimum version.** Ruled out: the two failures were fixed in different patches of each line (10.11.10, 11.2.6,
  11.4.4), so it would be a list, and it would have to be maintained.
- **Forcing the database to compute the subquery on each row** (with `RAND()` inside). Ruled out: it fixes the first failure and
  not that of the backslashes.
- **Writing a `once` template per type.** Ruled out: it would be seven almost identical templates instead of one and a list.
- **Turning off what MariaDB remembers (`subquery_cache`).** Ruled out in ADR 0267: it changes how the author's query runs.
- **Computing in layers, one query for each value that is named.** Ruled out: it would also compute what a condition
  leaves out, and there a calculation that does not fit would make a row fail that did not ask for it.
