# 0228. Contract of the formula language

Phase and task: F3 · 23

Date: 2026-12-26. Status: **approved by the team** (26-Dec-2026), under construction. It is the one-time
contract of F3 task 23. What is marked as **proposal** was not asked for. The team approved the
four recommendations of its summary: an empty value does not count as zero and is warned of; it is written the same in
all countries; `TOTAL` respects filters and permissions; and the optional field of the connector. What was already
decided (a single language, spreadsheet style, function names in English, it is saved as
structure, dividing by zero stays empty) is in the internal record, "Formulas".

## Context

The metrics of the data model (ADR 0225), the calculated columns, the fields of a widget, the
format conditions, the alerts and the validations use the same language. If two paths
compute differently, the same metric gives two figures. That is why the first thing this contract fixes is
**what is computed where**, and then how it is written.

## Decision

### 1. What is written and what is saved

The person writes `(SUM([venta]) - SUM([costo])) / SUM([venta])`. The structure is saved; the
text is built again from it. The text is never saved or executed.

| Node      | Structure                                                    | Written as                                                   |
| --------- | ------------------------------------------------------------ | ------------------------------------------------------------ |
| Value     | `{ "kind": "value", "type": "decimal", "value": "1.19" }`    | `1.19`, `"web"`, `TRUE`                                      |
| Column    | `{ "kind": "column", "table": "ventas", "name": "importe" }` | `[ventas].[importe]`; without a table in a dataset or widget |
| Measure   | `{ "kind": "measure", "name": "venta" }`                     | `[venta]`                                                    |
| Table     | `{ "kind": "table", "name": "ventas" }`                      | `[ventas]`, only inside `COUNTROWS`                          |
| Variable  | `{ "kind": "variable", "name": "meta" }`                     | `@meta`; only in widgets and conditions of a page            |
| Operation | `{ "kind": "call", "fn": "divide", "args": [ … ] }`          | `a / b`, `ROUND(a, 2)`                                       |

- Reading what is written returns the same structure, always. A `]` in a name is written `]]`,
  and a quote in a text, `""`.
- **The text is written the same in all countries** (proposal): decimal point and comma between
  arguments. What is saved does not depend on that; another way of writing can be added later.
- In a model, a column always carries its table and a name alone is a measure. In a dataset or a
  widget, a name alone is a **column inside an aggregation** (and in the breakdowns of `TOTAL`); outside, it is
  the measure so called and, if there is none, the column. That way `SUM([venta]) / [venta]` is read in a single
  way even if the measure `venta` exists. Where the formula is **per row** (calculated column, validation,
  `where` and `columns` of point 8) there are no measures and a name is always a column. Two columns with the same name: `ambiguous_field`.
- Operators, from lowest to highest: comparing (`=`, `<>`, `<`, `<=`, `>`, `>=`), joining text (`&`), `+ -`,
  `* /`, the sign. `1 < 2 < 3` is rejected. `AND`, `OR` and `NOT` are functions.
- Caps (proposal): 4,000 characters, 500 nodes, 100 levels (a sum of 80 parts already has 80).
  A measure can use others, and a calculated column too, up to 10 levels, without cycles and up to
  2,000 nodes once expanded: without that cap, ten short measures that name each other several times would leave the
  server unable to serve. The caps are looked at in the **structure**, whether it arrives through the editor or through the API: the character one, in what
  that structure writes, and the level one, in its height (an extra parenthesis is not a level).
- A question asks for at most 100 distinct aggregations and 10 more groupings for `TOTAL`, because each one
  is another query (`too_large`, proposal).

### 2. Four levels

Each part of a formula has a type and a level. They are checked on saving, with the exact path of
what fails.

| Level    | What it is                              | Example                       | Where it is computed                  |
| -------- | --------------------------------------- | ----------------------------- | ------------------------------------- |
| `value`  | The same always                         | `1.19`                        | Wherever needed                       |
| `row`    | One value per row                       | `[venta] - [costo]`           | In the source, the copy or the engine |
| `total`  | One value per group                     | `SUM([venta]) / SUM([costo])` | See point 3                           |
| `result` | Depends on the other rows of the answer | `RUNNING([venta])`            | On the server                         |

- `row` and `total` do not mix (`[venta] / SUM([venta])` is rejected and suggests `TOTAL`). One aggregation does not
  go inside another.
- A measure and the model metric are `total` or `result`. A calculated column and a per-row validation
  are `row`. A condition is of yes/no type.
- Nothing converts by itself between text, number and date. Integer and decimal do mix.
- `TOTAL`, `COMPARED` and `CHANGE` ask for a `total`. `RUNNING` also accepts a `result` (proposal of the
  construction): a saved page may today have the running total of a share or of another
  running total, and without that it would not move to a formula by itself (task 27).

### 3. What is computed where

**The source only does the per-row calculations and the aggregations (adding, counting, minimum, maximum). Everything
that comes afterwards, between totals, is always done by the Mixto Lab server, with a single code.**

`(SUM(a) - SUM(b)) / SUM(a)` asks the source for two sums per group; the subtraction and the division belong to the
server. `AVERAGE` asks for a sum and a count. A repeated aggregation is asked for once. That way the divisions, the
roundings and the conditions between totals do not depend on each engine, and the connector translates little.

- It is the path of ADR 0226 (grouped at the source), which delivers those aggregations per group.
- Ordering or limiting by an aggregation can only be done at the source. By a composite measure it
  is done on the server, with all the groups in view. If the groups go over the cap, it is rejected
  (`too_many_groups`): "the first 10" of a part are never delivered.
- The server computation is pure and also runs in the browser, as the validation of F4b
  task 3 asks. The server rules.

### 4. The numbers

1. **Adding, subtracting and multiplying integers and decimals is exact.** If it does not fit, the source fails and it is
   reported: never a trimmed number.
2. **Dividing per row gives an approximate number** (`float`, 15 digits), in all engines alike.
   `1 / 2` is 0.5 even if both columns are integers. **Between totals, the whole calculation goes exact and
   is rounded once at the end**, like `ratio` today (ADR 0160).
   An `AVERAGE` alone is delivered as today (`decimal`, same ADR).
3. **`ROUND` goes back to exact**: half moves away from zero, and an approximate one is taken by its 15 digits.
   `ROUND(5.35 / 2, 2)` gives 2.68. **The 15 digits hold also for `FLOOR`, `CEILING`, the
   comparisons, `IN`, `COUNTUNIQUE` and every quantity a function receives (`LEFT`, `RIGHT`, `MID`, `DATEADD`, `DATE`)**: without that, per row `FLOOR(0.3 / 0.1)` gives 2 and between totals 3.
4. Dividing by zero stays empty. Zero is only one (`0` and `-0`).
5. **Same result** means: equal in the exact; in the approximate, a difference of at most
   1e-9 of what was added. Adding approximate numbers depends on the order of the rows in any engine, and
   rounding that sum can move its last digit: `ROUND(SUM([venta] / 1.19), 0)` can differ by 1.
   `SUM(ROUND([venta] / 1.19, 2))` and `SUM([venta]) / 1.19` do not depend on the order; the help says so.
6. **Cap of digits** (proposal): an exact number reaches up to 1,000 digits on the server
   (`number_too_large`). The source may have a lower cap, but it fails: it never trims. A connector
   declares an operation only if it gives the exact value or fails. There are engines that on multiplying lower the
   decimals without warning ([SQL Server](https://learn.microsoft.com/en-us/sql/t-sql/data-types/precision-scale-and-length-transact-sql)):
   those do not declare it, or their template detects it. Conformance tests large scales and sizes.

### 5. Empty values

1. A calculation with an empty value gives empty. Aggregations skip empty values; the sum of nothing is empty and the
   count of nothing is zero (ADR 0160).
2. Comparing with an empty value gives **empty**, neither yes nor no. `AND`, `OR` and `NOT` respect it: `NOT` of empty is
   empty, `OR` with a true part is true and `AND` with a false one is false. An empty condition is not
   met: `IF` takes the other path and an aggregation skips that row.
3. **It is warned of** (proposal): if a per-row calculation came out empty because one of its parts was missing and
   another not, the answer brings `empty_operands` with how many rows and which column. It also counts the row
   whose **condition** was left unknown, in `IF` and `CASE` or at the end of an aggregation. Between totals, it says in
   how many groups. What `IFEMPTY` or `ISEMPTY` already handle is not warned of. It is one more warning of those of
   ADR 0225.
4. Counting the empty value as zero is written: `IFEMPTY([devuelto], 0)`. The editor offers it next to the warning.
5. A page variable not chosen is an empty value, and the answer says so with `empty_variable` and its
   name. In a filter (ADR 0160) it does not filter; in a formula, "all" is written:
   `OR(ISEMPTY(@region), [region] = @region)`. Only single-value variables are used; list and
   range ones still belong to filters.

In the trial example, `SUM([venta] - [devuelto])` gives 650 and `SUM([venta]) - SUM([devuelto])`, 1,150: the
first leaves out the sales without a return. Without the warning, nobody notices.

### 6. The catalog, version 1

It is a registry. Each function declares name, arguments with type and level, what it delivers, its computation
on the server, its test cases and the keys of its help (es and en). Adding a function does not touch the
editor or the compiler. **The meaning of a published function does not change**: if another is needed,
it goes under another name.

| Family      | Functions                                                                                                   |
| ----------- | ----------------------------------------------------------------------------------------------------------- |
| Condition   | `IF`, `CASE`, `IFEMPTY`, `ISEMPTY`, `IN`, `AND`, `OR`, `NOT`                                                |
| Number      | `ABS`, `ROUND`, `FLOOR`, `CEILING`                                                                          |
| Text        | `&`, `LEN`, `LEFT`, `RIGHT`, `MID`, `TRIM`, `UPPER`, `LOWER`, `CONTAINS`, `STARTSWITH`, `REPLACE`           |
| Date        | `DATE`, `YEAR`, `QUARTER`, `MONTH`, `DAY`, `WEEKDAY`, `HOUR`, `PERIODSTART`, `DATEADD`, `DATEDIFF`, `TODAY` |
| Aggregation | `SUM`, `AVERAGE`, `COUNT`, `COUNTUNIQUE`, `COUNTROWS`, `MIN`, `MAX`                                         |
| Context     | `TOTAL`, `RUNNING`, `COMPARED`, `CHANGE`                                                                    |

- **Every aggregation accepts a condition** as a second argument (proposal):
  `SUM([venta], [canal] = "web")`. It replaces a family of functions with "IF" in the name.
- `TOTAL([venta])` is the measure without breakdowns; `TOTAL([venta], [region])` keeps that breakdown. It is computed
  again from the detail, not by adding rows, and **always respects the filters and the permissions** of whoever
  asks.
- `COMPARED` is the value of the comparison period of the question (ADR 0162), and `CHANGE`, its
  change **with the computation of that ADR**: `(value - comparison) / |comparison|`, empty with a zero base.
  `RUNNING` is the running sum of ADR 0160. Ranking, moving average and year accumulations are task 31.
- **Text.** It is compared letter by letter. Length and cuts count characters (code points): an emoji
  measures 1. `TRIM` removes only the common space of the edges. In `LEFT`, `RIGHT` and `MID` a zero
  or negative quantity gives a text without letters, one with decimals is cut, and `MID` starts at 1. Searching for a
  text without letters: `REPLACE` changes nothing; `CONTAINS` and `STARTSWITH` are met.
- **Text has no order in a formula**: `<`, `>`, `MIN` and `MAX` over text are rejected
  (`wrong_type`). The order depends on the workspace language (ADR 0160) and each source orders in its own way.
  The `min` and `max` measures over text that already exist (ADR 0151, 0225) stay as they are: they do not move to a
  formula.
- **Cap of text** (proposal): 100,000 characters. The length that is going to result is computed **before**
  building it, on the server and in the source; there the row that goes over it is counted in the same query and,
  if there is any, nothing is delivered (`text_too_long`). There are engines that return empty with a warning.
- **Dates.** A fixed date is written `DATE(2026, 1, 31)`; one that does not exist is empty. `YEAR`,
  `QUARTER`, `MONTH` and `PERIODSTART` are **calendar** ones; those of the fiscal year go under another name
  (task 31). `WEEKDAY` is 1 on the first day of the configured week. `DATEDIFF` counts the period
  starts crossed: from 31 January to 1 February there is one month. `DATEADD` trims to the end of the month: 31
  January plus one month is the last of February. Of a date with a time its day in the configured zone is taken
  (`HOUR` takes the hour there), and those that deliver a date give it without a time. A local time and an instant are not compared
  (`date_type_mismatch`, ADR 0225 point 3.8).
- The zone and the first day of the week come out of the model or the workspace, never
  of the formula. `TODAY` is resolved once per question in that zone and goes into the cache key.

### 7. Inside the data model

1. **The columns of an aggregation** have to be seen from a single table, through many-to-one
   relationships: `SUM([ventas].[unidades] * [productos].[costo])` is computed per sales row. If no
   table reaches the others, `many_to_many`. If there are several paths ADR 0225, point 3.3 rules: the
   default one holds, another is asked for in the question, and only if none is the default is it rejected (`ambiguous_path`).
2. **Two fact tables** are joined between totals: `[venta] / [presupuesto]`. Each one is aggregated
   alone and its detail rules apply; if one is not available in that breakdown, neither is the metric.
3. **Snapshots.** How it is put together over time is declared by the measure in the model, not by the formula. It holds for
   the aggregations that formula does over the snapshot table. A measure that uses another inherits what
   the other declared: `[venta] / [stock promedio]`. What adds up snapshots of several days is rejected the same as in
   ADR 0225, point 3.7 (`not_additive_over_time`): `RUNNING([stock])` by date, and
   `[stock] / TOTAL([stock])` when the breakdown that `TOTAL` removes is the date.
4. **Currency and unit are checked as one more type.** Adding, subtracting and comparing ask for the same one; two
   different ones give `mixed_units`. One not declared does not block. Amount times number is still an amount;
   amount over amount of the same currency is a number; amount times amount is rejected.
5. **Conversion.** The result of each row is converted before aggregating it. If the currency changes
   per row, two columns in different currencies are not subtracted inside the aggregation, but between totals.
   Joining that amount with a fixed number is rejected on comparing, adding, subtracting and in the branches of `IF`,
   `CASE` and `IFEMPTY`, because it is not known what currency the number is in. **Zero is allowed**: it is zero in
   every currency (`[monto] > 0`, `IFEMPTY([devuelto], 0)`). Without a chosen currency, `TOTAL` and `RUNNING` go per
   currency.
6. **Permissions.** Point 10 rules, and besides the permissions that follow the relationships (ADR 0225, point 4).
7. A model metric does not use page variables: it has the same value everywhere.
8. Renaming a measure changes the formulas that use it in the same version. Deleting one in use is
   rejected and says where.

### 8. The query without SQL

The other half of task 23 uses the same formulas. The query builder (F3 tasks 24 and
25) writes it, the model compiler generates it and the emitter receives it:

```json
{
  "from": { "table": { "connection": "…", "path": ["…"] } },
  "joins": [{ "to": { "…": "…" }, "on": [{ "left": "…", "right": "…" }], "as": "productos" }],
  "columns": [{ "name": "margen", "formula": { "…": "…" } }],
  "where": { "…": "…" },
  "groupBy": ["…"],
  "measures": [{ "name": "venta", "formula": { "…": "…" } }],
  "sort": [],
  "limit": null
}
```

`from` is a catalog table or a published dataset. In its source, the dataset query goes as a
subquery; in the store its copy is read, never its text (ADR 0225, point 5). `where` and
`columns` are per-row formulas; `measures`, total ones. A filter can be a parameter of the dataset.
Names are checked against the catalog and written by the dialect; values travel as
parameters. It is the minimal shape: the screen detail (warning of a join that multiplies rows, seeing SQL,
converting to SQL) belongs to tasks 24 and 25 and does not change this structure.

**What is derived inherits the access.** On reading a dataset, in `from` or in `joins`, its row policies and
its column classes are applied inside, before joining, with the decision of **whoever asks** at that
moment, and its `accessKey` goes into the cache key. A new column takes the class of those it
uses. The comparison is the exact one of ADR 0032, as ADR 0225, point 5 asks: a source that does not have it
does not apply the policy there. If it cannot be applied, it does not run (`access_policy_not_applicable`). **A
dataset that inherits policies is not saved as a copy**: on refreshing nobody asks, and the grouped
result no longer brings the column that filters. It is computed on asking, over the copies of its sources. Reading a table directly is like
free SQL: writing it, testing it and publishing it ask for full access to the connection (ADR 0032).
Converting to SQL something that inherits policies asks for the same, because the text no longer carries them.

### 9. What a connector declares

One more optional field in `SqlDialect` (ADR 0022), next to `grouping` of ADR 0226: **`formulas`**, a
map from operation to text template, with numbered gaps: `"divide": "({0} / nullif({1}, 0))"`.

- They are data, not code, and the connector writes them, never a person. The formula values always go
  as bound parameters.
- The catalog rests on few basic operations (counts, comparing, choosing, converting, rounding,
  parts of date and text). The connector translates those, not each function.
- What a connector does not declare is not computed at its source: it goes through the copy or through the server, and if
  it cannot, it is said (`needs_saved_copy`). A connector without the field keeps working as today.
- It also declares its barrier for the row policy (point 10.3).
- **The conformance suite runs random formulas** against the server in each connector that
  declares it, and it is not optional: in the trial, templates that looked fine failed.

### 10. Permissions and security

**It holds on every surface**: model, dataset, widget, query without SQL, condition and alert.

1. **A formula shows nothing its columns do not show.** It takes the strictest class of all the
   columns it names, also those of its conditions and those that reach it through other measures or calculated
   columns. It is decided on the **structure**, before compiling, not by the name of the result:
   if not, `[sueldo] * 1` would come out under another name and without a class.
2. With a hidden column, for whoever asks that column does not exist (`unknown_name`). With a sensitive one
   without permission, the result arrives empty and with `masked`, **without computing it**: `IFEMPTY(SUM([sueldo]), 0)`
   does not give 0 nor does `ISEMPTY([sueldo])` count rows. A filter that names it is rejected (`field_masked`, ADR 0160).
3. **The row policy goes first.** No formula, filter or aggregation of the person is computed over
   a row the policy hides. Writing them in nested queries is not enough: the engine may
   join them and evaluate the person's filter first, and an error ("the number does not fit") gives away
   someone else's row. The dialect declares its barrier and conformance tests it with a hidden row
   that makes the calculation fail. Both things are needed, the barrier and the exact comparison of ADR 0032:
   with only the barrier, a source that ignores capitals opens rows too many. Without either, a dataset with a
   policy goes through the copy or is refused.
4. The source's message is treated as in ADR 0032. Mixto Lab's errors carry path and code,
   never a value of the data.
5. There is no code, loops, network or reading of another dataset. Only the catalog functions and the
   schema columns exist. The server calculation runs in the threads with a memory and time cap
   of ADR 0175.

Codes: `syntax`, `unknown_name`, `ambiguous_field`, `unknown_function`, `wrong_arguments`, `wrong_type`,
`not_constant`, `not_allowed`, `mixed_levels`, `wrong_level`, `nested_summary`, `cycle`, `too_large`,
`number_too_large`, `text_too_long`, `too_many_groups`, `mixed_units`, `not_additive_over_time`,
`date_type_mismatch`, `access_policy_not_applicable`.

## Where the code goes

- `packages/core`: structure with its schema, reading and writing text, check of types and levels,
  catalog and computation, with an entry point of its own like `./format`. The exact arithmetic of
  `packages/query/src/shape-values.ts` moves there; the shape engine uses it from `core`.
- `packages/query`: separating a formula into aggregations and final count, and writing the SQL.
- Each connector: its templates.
- What is saved moves by itself (task 27): `ratio` to `[a] / [b]`, `share` to `[a] / TOTAL([a])` and `cumulative` to
  `RUNNING([a])`, with the same figures.

## What was tested (26-Dec-2026, throwaway trial)

Random formulas over invented rows with empty values, zeros, accents, capitals and trailing spaces,
in Postgres 16, DuckDB 2.0 and MariaDB 10.11, against the server computation. The same
session wrote it: it does not replace the product's battery. It is in the project folder,
`cubo/ensayo-formulas`.

| Test                                                                   | Result                                                                                                                |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 1,000 per-row formulas in the three engines (2.4 million cells)        | Equal. In one, DuckDB warned that the number did not fit                                                              |
| 963 measures, with and without breakdown, in the three (20,223 groups) | Their aggregations equal. The final calculation is a single code: it was checked by hand in a small example           |
| Writing and reading back                                               | Equal in the 1,000 per-row ones and in all the measures                                                               |
| First run, with the templates written in good faith                    | 8 differences: decimals lost without warning in an `IF` (DuckDB); `0` and `-0` as two values and a rounding (MariaDB) |
| On purpose: using MariaDB's own division                               | 45 differences: `1/3` gives 0.3333                                                                                    |
| On purpose: comparing text as it comes in MariaDB                      | 177 differences: it joins "Web" with "web"                                                                            |
| On purpose: dividing integers as it comes in Postgres                  | 6 differences: `1/2` gives 0                                                                                          |
| On purpose: not taking care of the zero divisor in Postgres            | 54 queries fail                                                                                                       |

## Assumptions and what was not tested

- The trial covers the calculations, `IF`, `IFEMPTY`, `ISEMPTY`, `ROUND`, `ABS`, `&`, `LEN`, year, month, day,
  start of month and the aggregations with a condition. It does **not** cover the rest of the catalog, `TOTAL`, `RUNNING`,
  `COMPARED`, time zones, currencies or relationships. The rules of point 7 are reasoned, not measured.
- The cloud analytics connector and the API one were not tested. It is assumed that they admit the same
  operations; the one that does not is not declared and goes through the copy. It never gives another figure.
- `UPPER` and `LOWER` may vary between engines in uncommon letters. The connector that does not pass the cases
  does not declare them.
- Speed was not measured.
- The rules the cold review added (policy barrier, 15 digits on comparing, caps of digits
  and of text, inheritance of permissions) are not in the trial. Each one carries its test when built.

## Outside version 1

Own functions, loops, conversion of text to number or date, medians and percentiles, aggregating an
aggregation, and removing a page filter from a formula. Choosing another relationship inside a measure
would be a property of the measure in the model, not of the language.

## Changes from the cold review (26-Dec-2026)

Seventeen observations, all accepted; none changes what the team approved. The serious ones: permissions
held only inside a model (now point 10), an error of the source gave away hidden rows
(10.3), what was derived from a dataset lost its policies (8), the paths between tables contradicted
ADR 0225 (7.1), and there were calculations that gave another figure per row than between totals (4.3). The rest
defines cases that were not written: texts, dates, `CHANGE`, empty values in conditions, currencies and caps.
One answer differs from the proposal: text is not ordered in any way, instead of choosing one.

## Contracts it touches

ADR 0022 (optional field in the dialect), 0223 (currency and unit of each column), 0032 (the class of a formula and the inheritance in what is derived), 0151 (the calculated ones move to a formula, task 27), 0160
(shared arithmetic), 0225 (it fills `measures` and adds the warning `empty_operands`), 0226 (it receives the
aggregations a formula asks for).

## Construction note: the `core` part

`packages/core/src/formula`, with its own entry point `@mixto/core/formula`. What this ADR did not say:

- **The warning of empty values is another formula.** `emptyOperands` builds, from the person's formula, a
  yes-or-no one that is never empty. Counting where it is met is one more `COUNTROWS`: the source and the server
  compute it through the same path as the rest and there are not two codes that can disagree. A part that
  came out empty by dividing by zero also warns.
- **Expanded, a formula keeps the cap of 100 levels**, besides that of 2,000 nodes. Both are looked at
  while it is expanded, not at the end.
- **What the server computes does not know where the data comes from.** The caller says how each
  column or aggregation is read, and whether the division is per row (approximate) or between totals (exact).
- `random-formulas.ts` makes the seeded random formulas that the conformance of each connector will use.
- Each catalog function has to bring its cases: a test fails if one is added without them.
- **The warning looks at the data of a long calculation at once**, not at each sign: that way it grows with the formula
  and not with its square. It warns of the same, and in one more case: if a part divided
  by zero and the others were also empty. A fixed value of the formula that gives empty (`DATE(2026, 2, 30)`) is not a piece of data that
  is missing and does not warn. Where there are conditions one inside another it does repeat parts; the server computes each
  repeated part once per row, and on writing the SQL it will have to be named only once.
- **The schema accepts only what can be written and read back the same.** That is why it also checks that a
  sign carries its two sides and that what is written fits in the cap.
- **A `TOTAL` breakdown by a calculated column is not expanded**: it names the column by which the answer
  is broken down. `expandFormula` delivers apart everything the formula uses, with the columns of that
  definition included, and from there comes its access class.
- **Computing asks for the check to be done**, because the type decides: an instant and a clock time travel as
  text, and comparing them is rejected also with `=`, `<>` and `IN`.
- **A tie at digit 15 goes to the even digit**, as every source writes it: `12345678901234.25` is
  taken as `12345678901234.2`. The first version moved it away from zero, and each source would have had to
  correct it by hand. `ROUND` does not change: there half moves away from zero.
- Measured in the development container (Node 24): `([a] - [b]) / [a]` over 100,000 groups, 0.2 s; an `IF`
  with `ROUND` over 1,000,000 rows, 1.9 s; `MONTH` of an instant over 100,000 rows, 0.8 s. A sum of
  99 columns over 100,000 rows, 3.3 s, and its warning, 2.1 s.

## Construction note: the SQL and the final calculation

- **Where it ended up.** What writes the SQL is in `packages/connectors` (`formula-sql.ts`) and not in
  `packages/query`: the conformance suite lives there and has to test the same that is used. Separating
  the aggregations from the final calculation is in `core` (`plan.ts`), because it writes no SQL. `packages/query`
  builds the query (`formula-source.ts`) and delivers it to `compilePushdown` (ADR 0226). Both have
  an entry point of their own (`@mixto/connectors/formula` and `@mixto/query/formula`): that way a thread that builds a chart
  does not also load the formula catalog (1.2 MiB per thread).
- **The row policy goes inside and then a barrier.** The source filters the allowed rows before
  computing anything: a hidden row that would make a calculation fail does not make it fail. A
  masked column is not written in the query, and a hidden one answers as if it did not exist, also when a
  calculated column has the same name. Before writing anything it is checked, with the usual door
  (`openAccessGate`), that the policy can be applied to the columns the source of truth delivers: if
  not, there is no query, for anyone. Comparing a text with a number would fail showing the value of a
  hidden row. The barrier is one more operation of the dialect (`barrier`), and conformance checks that
  it really stops.
- **The operations are 43 templates with numbered gaps** (`FORMULA_OPERATIONS`). Seven are
  mandatory; what uses a missing operation answers `formula_not_in_source`. Declaring them asks for
  declaring `grouping` too.
- **A repeated part is named once** (`once`). Even so there is a cap: what goes past five times the
  nodes of the largest formula answers `formula_not_in_source` and does not reach the source.
- **A zone written as an offset (`+05:30`) is not sent to the source**: Postgres reads it the other way round.
- **An instant that falls outside the years 0001 to 9999 in its zone is left empty** in the date
  functions, in the source and in the server.
- **`CHANGE` warns of the empty values of both groups**, its own and the comparison one.
- **Different currencies and units are not joined** (point 7.4, with what each column says according to ADR
  0223). The check follows them as one more type: adding, subtracting, comparing, the branches of a condition and
  `IFEMPTY` ask for the same one, or it answers `mixed_units` with the place. An amount times another is rejected, and between
  amounts one only divides if they are of the same currency. Price times quantity and amount over quantity stay in their
  currency. **Both sides of a division are followed**: something per dollar is not added to or compared with something per
  euro, nor with an amount, even if nobody has said what the one above is in. What is above and below
  cancels on multiplying or dividing. What is below is not shown as if it were the figure. Between two units one does
  multiply and divide (kilos per box), and the result is not shown in any (proposal); dollars per
  kilo and dollars per box are not joined, but a price declared only in dollars is compared with dollars
  per kilo. What does not say what it is in contradicts nobody. Whoever checks a formula is forced by the
  type to say what each column is in, and of a measure, that of its whole formula with its two sides. The currency that changes per row (point 7.5) goes with the model.
- **A single arithmetic**: that of `shape-values.ts` moved to `@mixto/core/exact` and the charts and the
  formulas use it.
- **Conformance adds `formulas`** (with it there are 28): the cases of each operation and random formulas,
  compared with the server. It is skipped if the connector does not declare them. The harness says with `formulasPath`
  where its test table ended up. The time zones it tests in are looked for by what they do (time
  change, half hours, a skipped day) among those a person can choose: none is written.
- Postgres and the copy store declare them. **BigQuery not yet**: here there is no database of its own
  against which to test them, and an untested template is exactly what this ADR forbids. MySQL
  declares them since [ADR 0266](0266-formulas-in-mysql.md), which adds to the contract up to where a
  source keeps an exact number. MariaDB too, since [ADR 0270](0270-formulas-in-mariadb.md).

Two differences between the source and the server, which give not another figure but an error:

- A text that goes over the cap makes the query fail in the source, and the person sees the general error of the
  source; on the server the error says `text_too_long`.
- An approximate calculation that goes outside what fits in an approximate number is left empty on the server and makes
  the query fail in Postgres.

Tested against Postgres 16: more than 60,000 random formulas in four time zones, without any
difference; and on breaking each template on purpose, the suite notices.

Missing, so that it is not lost:

- The templates of the other reference connectors and the shape of the query without SQL (point 8).
- A widget that reads a model already uses them. Those that read a dataset without a model, in
  [ADR 0274](0274-formulas-in-a-widget.md).
- Measured over five million rows, and sped up, in
  [ADR 0265](0265-large-tables-use-the-date-index.md). It remains proposed that an aggregation not be read with a cursor.
- The computation of `COMPARED` and `CHANGE` in widgets. In the model it is already done
  ([ADR 0255](0255-comparing-periods-in-the-model.md)).
- With the data model a formula measure is already saved and checked
  ([ADR 0250](0250-the-data-model-version-2.md)), and the engine computes it with the conversion and the snapshots
  ([ADR 0251](0251-the-engine-computes-formula-measures.md)). `RUNNING` is in
  [ADR 0254](0254-running-totals-inside-a-formula.md).
- The help of each function (es and en), with the editor that shows it (task 27).
