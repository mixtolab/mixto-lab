# Connector for MySQL and compatible databases

The decisions are in `docs/adr/0233-mysql-and-compatible-databases.md`.

## Known limits when summarizing large tables

- **An `ORDER BY` inside a view goes unseen.** MySQL does not always keep a query's order when it
  summarizes the query, and MariaDB never does. When the `ORDER BY` is written in the dataset query,
  Mixto Lab recognizes it and the widget says so. When it is inside a view, especially one that
  joins tables, the widget may show different first rows or a different group order without any
  warning. **How to avoid it:** remove the `ORDER BY` from the view and sort in the chart.
- **`FLOAT` and `DOUBLE` columns** can be listed and grouped by, but on large tables they are not
  summed, averaged or compared, and their minimum and maximum are not computed. `DECIMAL` columns
  are.
- **MariaDB, when no order is requested, returns groups in whatever order it likes.** If neither the
  query nor the chart asks for an order and there is a limit, the first groups may differ from the
  ones you get with a small table. **How to avoid it:** sort in the chart.
- **MariaDB with row-level permissions and an `ORDER BY` in the query** brings every row to the app
  to filter them there, because filtering them in the database loses the order. With large tables
  this is slow and can exceed the time limit. **How to avoid it:** remove the `ORDER BY` from the
  query and sort in the chart.

## Known limits of formulas in the source

- **A calculation that does not fit fails.** MySQL holds up to 35 integer digits and 30 decimals; on
  MariaDB the promise is 27 and 30. A formula that exceeds them gives the source's general error
  instead of a truncated figure (ADR 0266 and 0270).
- **A formula with many calculations nested inside each other is not computed in the source.** Both
  databases accept 63 nested `SELECT`s. A long sum does not use them up; more than about eight
  products inside one another does.
- **`UPPER`, `LOWER` and the dates of an instant in another time zone** are not computed in the
  source.
- **Keep MariaDB patched.** Some versions miscalculate something that formulas use. The connector
  checks the server before the first formula, and on those versions the formula fails and says why.
  10.11.10, 11.4.4 and anything newer in those two series work; the other versions tested are listed
  in ADR 0270.
