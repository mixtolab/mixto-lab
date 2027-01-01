# 0368. A chart uses any column of its model

Date: 2026-12-31. Status: accepted. Second stage of putting the data first. It changes the page document
(version 8) and the question to a model (ADR 0225, 0246).

## Context

A chart that asks a model could only name what the model declares: its measures and its cuts. A model
just made declares none, so its charts had an empty axis and most of its columns were shown in grey,
with a button to go somewhere else and prepare them. The way around was to read the table on its own,
which loses everything the model knows: what joins with what, the dates, the currency.

## Options

1. **Declare every column in the model when it is made.** It fills the model with hundreds of measures
   nobody chose, and a new column is still not there.
2. **Let the editor write in the model when a column is used.** Building a page would change what every
   other page reads, and would ask for the permission to do so.
3. **The widget says which column it uses and how it is calculated**, and the engine answers as if the
   model had declared it.

## Decision

Option 3.

```json
"modelData": {
  "model": "network",
  "columns": {
    "_rain_avg": { "kind": "measure", "table": "readings", "column": "rain", "agg": "avg" },
    "_zone": { "kind": "dimension", "table": "stations", "column": "zone" },
    "_stations": { "kind": "rows", "table": "stations", "label": "Stations" }
  },
  "measures": ["_rain_avg"],
  "by": [{ "dimension": "_zone" }],
  "slots": { "category": ["_zone"], "value": ["_rain_avg"] }
}
```

- **One calculation, not two.** On asking, each of these columns becomes a measure or a cut of that model,
  only for that question. From there on it is the same engine: the same paths between tables without
  counting twice, the same days and weeks, the same currency and unit of the column.
- **The name starts with `_`.** The names of a model never do, so publishing the model can never take the
  name of a column a page uses, nor change what it means.
- **The access rules are the same.** A protected column is refused or left empty exactly as if the model
  had declared it (ADR 0032, 0273). Whoever opens a published page asks what the page says, never another
  column: the question is read from the saved page.
- **`rows` counts how many there are**, which is no column: «stations by zone».
- **A date says how it is read by itself.** Whether its time is the one of the business or a moment is
  what the model declares and, if it does not, what the values bring: with a zone, they are moments. The
  engine already refused a declaration that its values contradict (ADR 0237), so there is nothing to ask
  the person. Without a zone in the model, the days are those of the workspace.
- **A snapshot says how it is joined over time**, like in a measure: without `overTime` it is refused, not
  added up day after day.
- **Publishing checks it.** A column that is no longer there is named before publishing the page, the table
  or the model (ADR 0358).

In the editor every column can be touched, unless it is protected. The calculation starts with the one a
measure of the model already gives that column and, without any, with the one a table on its own proposes
(ADR 0326); it is changed in the same place. A column that joins two tables says so, and can be used too.

## Consequences

- The version of the page goes up to 8. What was saved before opens the same: 8 only adds an optional
  field and names that start with `_`.
- The same figure can be written in several pages. When it matters to more than one, it is made a measure
  of the model, which has a name, a description and someone who answers for it.
- A question can also carry `columns` through the API.
- A model is published as soon as it has a table: before, the button waited for a measure, because without
  one no page could use it.
- It does not calculate between columns: that is a formula, and goes in the model.
