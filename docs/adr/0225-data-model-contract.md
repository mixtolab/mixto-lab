# 0225. Contract of the data model

Phase and task: F5a · 1

Date: 2026-12-26. Status: **approved by the team** (26-Dec-2026), not built. It is a one-time
contract (F5a task 1). What is marked as **proposal** was not asked for. The computation rules
asked for are in the internal record, "Computation rules of the model".

The team approved the five recommendations of its summary: grouping where the data is; the permission
follows the joins and what cannot be limited is not shown; one same snapshot date for all;
earlier rate up to 7 days; and joins with validity periods in version 1. The change to the connector
contract that point 5 names does not go into this approval.

A cold review (26-Dec-2026) added rules that were missing and closed two leak paths. It changes
none of the five recommendations.

## Context

A model says once how the tables relate and what each measure means. With it, a
person, the visual editor and an agent ask for the same thing ("sales and budget by chain and month") and
receive the same figure, with the permissions of whoever asks. Nothing comes fixed: not line of business, or currency,
or language, or time zone, or calendar. The engine can suggest; only what a person
saves in the model holds.

## Decision

### 1. The model document (`data-model`, version 1)

It is a saved document, with a schema version and a tested conversion (ADR 0005). It has published
and immutable versions, like a dataset (ADR 0028).

| Piece                          | What it declares                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tables`                       | Which datasets go in. Of each one: its key (`key`; in a snapshot it is mandatory and goes without the date), whether it is of movements or of snapshots (`kind: rows \| snapshot`), its default date (`date`) and other named ones (`otherDates`), each with its column, its type (`local` or `instant`) and its grain (day, month or other), the fixed values of its parameters (`params`) and, in a snapshot, `gaps: none \| carry` |
| `relations`                    | Many-to-one or one-to-one (`cardinality`): pairs of columns (`on`), name, whether it is the default one (point 3) and validity period (`desde` and `hasta` against a date of the origin)                                                                                                                                                                                                                                              |
| `dimensions` and `hierarchies` | Columns by which one can break down, and their levels in order                                                                                                                                                                                                                                                                                                                                                                        |
| `measures`                     | What is computed (below), format, currency or unit and, in snapshot tables, how it is put together over time (`overTime: last \| first \| average`, mandatory; the editor proposes `last`)                                                                                                                                                                                                                                            |
| `time`                         | Zone, first day of the week, month in which the year starts and, if the business has it, its calendar table                                                                                                                                                                                                                                                                                                                           |
| `rates`                        | Rate table (date, currency, value in the base currency), base currency and how many days back a rate can be looked for                                                                                                                                                                                                                                                                                                                |
| `openTables`                   | Tables that whoever administers access declared without restriction for an attribute (point 4)                                                                                                                                                                                                                                                                                                                                        |

Columns are named as in the dataset (ADR 0038). If a column the model uses
disappears or changes type, what depends on it is not delivered. A dataset of a table of the
model cannot use variables of the person or ask for parameters without a fixed value.

A table with several dates (sale and dispatch) uses the default one; another is asked for by its name in
`relations`, whether or not there is a calendar, and shares the names with the relationships. A calendar is a
table of the model with its day column and its levels in order; it is reached through the date of each
table, never through a relationship. Equivalences («quorva » is Quorva) are not written inside
the model: they are one more dataset, which a person writes, with two relationships (from the text to the
equivalence and from there to the chain).

A measure is written with the formula language of F3 task 23, which does not exist yet. That is why in
version 1 of the document a measure is an aggregation from the list of ADR 0151 over a column;
the formula comes in with version 2, with its conversion tested.

### 2. The question and the answer

The same shape for the screen, the API and an agent's tools:

```json
{
  "model": "…",
  "measures": ["venta", "presupuesto"],
  "by": [{ "dimension": "cadena" }, { "dimension": "fecha", "level": "month" }],
  "filters": [{ "field": "region", "op": "in", "values": ["…"] }],
  "relations": [],
  "currency": null,
  "compare": null,
  "sort": [],
  "limit": null
}
```

Filters, order, limit and aggregations use the same names and rules as the shape of a widget
(ADR 0151 and 0160). `compare` names a comparison rule that already exists (ADR 0162).

The answer brings columns (type, currency, unit), rows and **warnings** with a stable code:
`photo_date` (which day the snapshot is of), `photo_missing` (keys without a snapshot that day), `unmatched_rows`
(how much was left "without data"), `rate_fallback`, `rate_missing` (how many rows and how much, per currency of
origin), `currency_missing` (rows without a currency), `measure_not_available` (and why), `restricted`,
`truncated`, `source_freshness`. The warnings are computed **after** the permissions: none names
keys or amounts the person cannot see.

Errors, also with a code: `unknown_name`, `ambiguous_path` (names the paths),
`many_to_many`, `relation_key_not_unique`, `grain_not_available`, `not_additive_over_time`,
`date_type_mismatch`, `mixed_units`, `needs_saved_copy`, `access_policy_not_applicable`.

### 3. Compiler rules

1. **Each fact table is aggregated alone**, with its filters and permissions, and afterwards the
   results are joined by the breakdown columns. Two fact tables are never joined row by row.
2. **What does not find a match** goes to a null group ("without data"). The total with a breakdown is the total.
3. **Relationships.** If between two tables there is a single path, it holds, with or without a mark. If there are
   several, the default one holds; another is asked for by name. If none is the default, it is rejected
   naming them. Many-to-many is rejected.
4. **Without repeats.** The target key of a relationship is unique and validity periods do not overlap.
   Nor is (date, currency) repeated in `rates`, the date in the calendar or (key, date) in a
   snapshot. It is checked on publishing, on each refresh and on each execution (inside the same
   statement or the same snapshot of the database, not in a previous query); if it is not met, what
   depends on it is not delivered. A single repeated product row in the trial inflated the total
   sales by 180,381.74.
5. **Grain and filters.** A table is not broken down finer than its date, or by a period that does not
   contain whole periods of its own (a weekly one is not broken down by month), or by a dimension it does
   not reach. The same happens with filters: if one does not reach it (by region, and it has no region; or
   of dates that split its month), its measure comes out empty, not whole. In both cases it goes with its warning;
   if it was the only measure, it is an error. Nothing is apportioned.
6. **What does not add up** (distinct counts, ratios, percentages) is computed from the detail on each
   breakdown, in the total and in the rest row, never by adding already aggregated rows. The result of the
   model is not grouped again.
7. **Snapshots by date.** The snapshot date is, for everyone, the last one of the period in which the table
   has some row; filters and permissions are applied after choosing it. Each date is always computed first:
   `last` takes that one, `first` the first one of the period that has rows and `average` averages
   the dates that have rows. With `gaps: carry` (balances that are noted only when they change) what holds,
   per key, is the last known one up to the end of the period, even if it is earlier than the requested range.
   Over a snapshot there is no running total or share over time, because they would add days
   (`not_additive_over_time`).
8. **Dates.** A date column is `local` (a day, or date and time without a zone: it is used as is,
   ADR 0160) or `instant` (it is converted with the model's zone). A person declares it, because the
   dataset type may be the same for both; if the values do not fit (they bring a zone or do not
   bring it), what uses that date is not delivered (`date_type_mismatch`). "Today", "this month" and the
   comparisons use the model's zone. A validity period includes its two ends. A different zone
   per row is left out of version 1.
9. **Currencies and units.** The currency of a column is fixed, comes from another column (with a fallback
   the user declares, for example that of the branch) or is that of the workspace. Different
   currencies are not added: without a chosen currency the figures come out separated, with totals, shares and order
   per currency; rows without a currency are not added even among themselves (`currency_missing`), and a formula does not
   join different currencies. With a chosen currency it is converted row by row with the rate of its date or
   the earlier one within the term of the model. What is already in that currency needs no rate; what
   is in another that is not the base needs its own and that of the requested one. What has no rate is left
   out of the total **and it is reported**. Different units are not added; there is no unit conversion.
10. **Texts.** In joins, groups, distinct counts and unique keys a text is equal letter by letter,
    as in permissions, along both paths of point 5.
11. **Order and cuts.** They are applied where one groups. If something was cut, the warning `truncated` goes, and there are no
    totals or first N computed over a cut result.

### 4. Permissions

It rests on ADR 0032; it creates no new row permissions.

1. The row policies of each dataset hold inside the model **and follow the relationships**: the
   policy on stores limits also the sales of those stores, whether or not it is broken down by store.
2. **Closed by default.** For each attribute some policy of the model uses, every table of the
   question that delivers figures or values (also counting customers or stores from their own table)
   has to be limited, by its own policy or by a table it reaches. If it cannot,
   its measure is not delivered to whoever does not have the wildcard of that attribute, unless it is in
   `openTables`.
3. The policy travels through the default relationship. If the question uses another towards a table
   with a policy, **both at once** are required: choosing another relationship never shows more. For
   permissions all relationships count, with or without a mark: without a default one, all are required.
   That way no policy is lost and `openTables` does not open a table that does have a path.
4. A row without a match does not pass a permission filter.
5. **`openTables`** is declared by whoever administers access (`data_access.manage`) and stays in the
   audit. It never removes a policy the table has or reaches: it only covers the case without a
   path. A formula that mixes a limited table with an open one says so in `restricted`.
6. A hidden column does not serve as a measure, breakdown or filter. A sensitive one, only with the permission. The
   columns of a relationship take, on breaking down or filtering, the strictest class of its two ends
   (using them only for joining is still allowed).
7. **Who can ask** (**proposal**, the same as today): whoever has `query.edit` on each
   dataset that takes part, or whoever reads a published page that asks that question, which does not open to them
   the rest of the model. Free exploration is F3 task 33.
8. The model path complies with ADR 0032 entirely: without a decision per dataset it does not run, it stays in
   the history and, if there is a policy, the source's message does not go out and is not saved.
9. The cache key carries the model version, the question, what is taken from the workspace (zone,
   currency, language), what ADR 0041 asks of each dataset that takes part (connection and its state,
   version or copy, limits and generations) and the `accessKey` of **all the datasets of the model**,
   whether they take part or not: rule 2 denies according to the policies of the whole model.
10. Publishing a model that touches datasets with a policy asks for full access to their connections, the same
    as publishing a dataset. **Running or previewing a draft** of that model, and asking for
    suggestions that look at rows, too: a false relationship would show other people's rows.
11. A dataset without a policy stays open outside the model (a limit ADR 0032 already has). The
    editor warns of it.

### 5. Where it is computed

**Always grouping where the data is. Loose rows are never brought to the app to be grouped.**

| Case                                                          | Where                                                                                                                                          |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| All the tables of the question are of one same SQL connection | At the source: a single statement in its dialect, with the query of each dataset as a subquery. Without a copy and without a cap of input rows |
| It crosses connections, or some is a file or API              | In the Mixto Lab store, over saved copies (F4 tasks 3 and 4). Without a copy: `needs_saved_copy`                                               |

- It is **the same path** as the grouping of widgets over large tables (ADR 0226, under
  construction in a separate task). That work proposes that the connector declare
  `SqlDialect.grouping = { exactText }` (how to compare a text letter by letter); a dialect that
  does not declare it does not group at the source. It changes the connector contract (ADR 0022) and the team does not
  approve it yet. The emitter receives the source query as a parameter, without assuming a single
  table; the joins and the sum per fact table belong to the model.
- Shape tested in Postgres: `select … from (\n<query without the final ;>\n) as datos group by …`,
  with bound parameters. The line break before the parenthesis prevents a final `--` comment from
  swallowing it. Not every dialect admits `order by` or `with` inside a subquery (**assumption**, not
  tested): where not, the copy is used.
- With a row policy, the filter goes inside the statement. The comparison has to be that of
  ADR 0032 (exact text, number by value, null does not pass). A collation that ignores
  capitals would open too much: until a dialect passes the exact comparison test, its
  datasets with a policy are computed over the copy, or are refused.
- The copy is written in batches. It has a configurable cap (today `MATERIALIZATION_MAX_ROWS`,
  5 million by default for files); going over it makes the refresh fail, it never leaves half a copy.
- The store is Postgres today. Another engine behind the same contract is task 60 (**proposal**):
  it has to pass the same battery.

- A copy holds only if it came from the published version in force of the dataset and from the current state of
  its connection; if not, `needs_saved_copy`. In the store the text of a dataset never goes as a subquery,
  and the role only reads copies of its workspace.
- Grouping by week or month at the source asks besides that the dialect know how to cut dates by period
  and zone. While it does not declare it, that question uses the copy.
- There is only one SQL emitter (F3 task 23 and ADR 0226): it is what task 2 of the plan calls
  translating to the F3 query definition. A summary table (F5a task 7) is only used if it gives
  the same with the permissions in place.

Comparing results between the two paths is part of the compiler's battery.

## How it is tested when built

- Each row of "Computation rules of the model" (F5a), with two different configurations.
- Random questions against a computation done apart, with and without permissions, along both paths.
- The bench has to fail on breaking each rule on purpose.
- Leaks: two people, policies on a dimension, tables without a path, alternative relationships, a
  new policy on a table the question does not use (with cache) and a draft with a false
  relationship.

## What was measured (26-Dec-2026, throwaway trial)

Invented data from the generator, local Postgres 16, 4 cores. The trial is a
toy compiler in Python; the separate computation uses pandas over the CSVs. The
same session wrote them, so it does not replace the battery of the real compiler.

| Test                                                                                                            | Result                                                                                                                                                   |
| --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 300 random questions (sales, units, receipts, customers, budget, stock), 104 with a permission                  | 20,167 figures, 0 differences                                                                                                                            |
| Adding snapshots across days / discarding rows without a match / ignoring the permission where there is no path | 95, 225 and 15 of 300 questions fail                                                                                                                     |
| Two paths from sales to brand                                                                                   | Rejected, naming both                                                                                                                                    |
| Sales seen by someone of a single region                                                                        | 1,596,754.87 of 22,278,692.49. The budget (without a region) is refused: it was 14,920,007.97                                                            |
| Snapshot of April 2025: same date / last of each store / adding days                                            | 573 / 638 / 18,559 (the second drags a closed store along)                                                                                               |
| Snapshot of June 2024, the same three                                                                           | 498 / 573 / 18,550 (a store stopped reporting on the 22nd)                                                                                               |
| Orders from abroad without a rate on the exact day                                                              | 6,791 of 22,936. Only an exact rate adds up 6,915,626.64; with the earlier one, 9,942,059.24 (30% more). 79 orders have no currency, not even a fallback |
| Adding without converting                                                                                       | 543,191,688.11 (a meaningless figure)                                                                                                                    |
| Orders from abroad: local day against UTC day                                                                   | 5,261 change day and 184 month                                                                                                                           |
| Own stores: model zone against business date                                                                    | The 65,568 match                                                                                                                                         |
| Budget joined by the text of the name (written differently)                                                     | 100% is left "without data"; with a table of equivalences written by hand, it fits                                                                       |
| Grouped sales over 117,791 rows, through the real connector                                                     | Today: they are cut at 100,000 and the shape fails (`truncated_input`). Grouping at the source: 5 rows, equal to the separate computation                |
| The same with 4.1 million                                                                                       | 7.9 s with the author's `order by` and a distinct count; 0.4 s a sum without them                                                                        |
| Model questions over copies, 4.1 million lines                                                                  | Between 0.2 and 2.1 s, without summary tables                                                                                                            |

## Assumptions and what was not tested

- Only Postgres was tested. The other dialects, not.
- Bringing the data of a source to the copy through a connector was not measured, nor memory or
  concurrency, nor the `completo` size.
- The formulas are those of F3 task 23, which do not exist yet (they come in with version 2 of the
  document); the trial used sums and counts.
- The relationship with a validity period was tested only with the chain of a store.
- The rules the cold review added were not tested in the trial.

## Outside version 1

Many-to-many, a different zone per row, unit conversion, models that read from other
models, relationships that are applied by themselves.

## Contracts it touches

ADR 0005 (documents), 0022 (connector: capability of grouping at the source), 0032 (access: the
inheritance through relationships and the filter inside the statement are added), 0033 and 0064 (store: the
model queries read copies of several connections with a role of their own that only runs SQL built
by Mixto Lab, never text of a person), 0041 (cache), 0151 and 0160 (shape), 0162 (comparison)
and the ADR of currency and
unit per column, which is not in main yet.
