# 0520. A table has columns calculated with a formula

Date: 2027-01-02. Status: accepted. It uses the formula language ([ADR 0228](0228-formula-language-contract.md)) and it is what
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
- **What a formula gives is not looked at again.** Its inputs were already looked at ([ADR 0479](0479-each-value-is-looked-at-once.md)),
  and from finite numbers and exact texts a formula gives the same or nothing. The query says which columns it delivers clean, and
  whoever groups, filters or joins them names them as they are. Measured in a model over
  1.2 million rows, a sum went from 1,053 to 543 ms and an average of one that comes from another from 6,936 to 1,453 ms: what
  the same calculation takes written in the query, or less.
- **The source receives only the columns that the question uses.** One whose inputs the source no longer brings does not take
  down the others: it is missing, as the column it came from is, and the notice of the schema says it.
- **Its access is the strictest of what it uses.** With a hidden column inside, it is hidden; with a sensitive one, it arrives
  empty to whoever does not see it. It is worked out from the formula each time it is decided, with the definition that is going to
  run, and not saved: marking a column as sensitive also closes what comes out of it.
- **A row policy is applied outside**, over the rows with their calculated columns. It is not the case of ADR 0228, point 10.3,
  where whoever asks writes the formula: this one is written by whoever writes the query of the table, which also
  runs over every row. Without the barrier, the source uses its indexes.

- **A whole chain is as closed as its most closed link.** What a formula names decides it, not what is left once the others are
  written inside it: a column made from a protected one that nothing else shows is protected too. The panel that closes columns
  says which one it comes from and does not offer to leave it more open.
- **What is missing closes only what uses it.** If the query stops bringing a column, brings two with its name or changes its
  type, the calculated ones that use it are not delivered and the rest of the table is. The editor does not save them like that:
  it says which ones they are and goes to them. If the query brings one with the same name, the calculated one is the one that counts.
- **The saved copy of a table keeps only what its query brought.** Its calculated columns are worked out on reading it, so
  changing a formula does not ask for another copy. When another table or a summary is made from it, what it uses is calculated and
  kept with the rest. The fingerprint of those takes in the time zone and the first day of the week, but only if something is calculated. A
  formula with `TODAY()` stays with the day of the copy there, and a summary made with one is not offered to a model.

### On screen

- **The editor works the rows out on its own side**, when each one is looked at, over what it had already read. A formula gives its
  values while it is written, without asking the source, and with the same function the server uses
  (`columnCalculations`, in the core). The answer of a query says which columns are calculated, so they are not taken for its own.
- **Looking for rows in the whole table by a calculated column is done by the source**, with the draft saved first. Keeping only
  the rows that are looked at writes their condition in the query, so it is not offered by a calculated one: the query does not know it.
- **A column is a sentence before it is a formula**: two columns and an operation, bands, a part of a date, two texts, what goes in the
  empty ones. Each sentence writes a formula and is read back from it; what does not fit in one is opened as text. What someone chose of how
  it is seen stays when the formula changes, and what nobody chose follows it.
- **A new column starts as a calculation with its two places in sight**, each with the list of the columns. The first column that is
  chosen decides how it is made: a date gives its year, a text is joined to another one. Asking first how it is made hid
  where the columns were chosen, and touching them in the table is still there for whoever prefers it.
- **Enter goes on**: it adds the column if nothing is missing, and if something is, it goes to that place and opens its list.
- **A ratio of each row is not added up.** Instead, the editor offers the measure that gives the right total and takes it to the
  model, with its formula already written over the columns of the query.
- **Whether figures come from a division is said by the engine** (`divided`), also through a model, so that a widget writes them
  with the same decimals without reading the formula.

## Options that were left out

- Writing the formula inside the SQL of the query. It would lose the structure: neither its access nor the editor could be
  worked out from a text, and a query that a person wrote would change under their hands.
- Saving the class of the calculated column when it is created. It would stop being true as soon as someone marked
  another column.
- Calculating it always in the source, also to list rows. A query that is not accepted inside another one (two columns with the
  same name, a `show`) would stop working, and the line an error names would be another.
- Keeping the calculated columns in the saved copy. Every change of a formula would ask for reading the source again.
- Steps one after another, as other tools do to clean a table, and columns brought from another table. The query does the first
  and a model the second; they would be two more ways of saying the same.
