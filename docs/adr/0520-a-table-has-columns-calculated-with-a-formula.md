# 0520. A table has columns calculated with a formula

Date: 2027-01-02. Status: accepted. It uses the formula language ([ADR 0228](0228-formula-language.md)) and it is what
[issue 229](https://github.com/mixtolab/mixto-lab/issues/229) asks for.

## Context

Whoever looked at a table and needed one more column (the visits that did not come in, the margin of each row, the day of the
week) had to write it in the SQL of its query, or repeat it in each widget. The language to write it already existed: a widget
and a measure calculate with it, and both the sources and the server give the same result.

What was missing is where it lives. A formula of a widget belongs to that widget. A column belongs to its table: the models, the
filters, the other tables and the agents have to find it as one more.

## Decision

- **A calculated column is a column of the table with a `formula`** (version 7 of `dataset-definition`). It goes after those the
  query brings, it has its own name, label, format and role, and nobody that reads the columns of a table has to know that it was
  calculated. What is saved is the structure of the formula, never its text.
- **A formula names columns of its own table**, also calculated ones, up to ten levels. A cycle, a summary, a variable or a name
  that two columns share is rejected on saving. Its type is the one the check of the formula gives; a whole number is saved as a
  decimal, because that is what the sources calculate.
- **There are two places that calculate it and they give the same.** Rows are calculated by the app as they arrive, before the
  access gate looks at them. What is grouped, filtered in the source or joined by a model is calculated by the source, with
  `sourceWithFormulas` around the query of the table. Conformance already demands that both agree in each source. A source
  that cannot calculate (today, the warehouse) is read by rows, as before.
- **The source receives only the columns that the question uses.** One whose inputs the source no longer brings does not take
  down the others: it is missing, as the column it came from is, and the notice of the schema says it.
- **Its access is the strictest of what it uses.** With a hidden column inside, it is hidden; with a sensitive one, it arrives
  empty to whoever does not see it. It is worked out from the formula each time it is decided, with the definition that is going to
  run, and not saved: marking a column as sensitive also closes what comes out of it.
- **A row policy is applied outside**, over the rows with their calculated columns. It is not the case of ADR 0228, point 10.3,
  where whoever asks writes the formula: this one is written by whoever writes the query of the table, which also
  runs over every row. Without the barrier, the source uses its indexes.

## Options that were left out

- Writing the formula inside the SQL of the query. It would lose the structure: neither its access nor the editor could be
  worked out from a text, and a query that a person wrote would change under their hands.
- Saving the class of the calculated column when it is created. It would stop being true as soon as someone marked
  another column.
- Calculating it always in the source, also to list rows. A query that is not accepted inside another one (two columns with the
  same name, a `show`) would stop working, and the line an error names would be another.
