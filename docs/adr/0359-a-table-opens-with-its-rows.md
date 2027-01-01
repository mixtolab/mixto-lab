# 0359. A table opens with its rows, and everything else is reached from them

Date: 2026-12-31. Status: accepted. Third stage of putting the data first.

## Context

The screen of a table was a query with ten tabs under it. It opened empty: to see one row a person
had to know that a button ran the query. What a column is, how it is written and who sees it were in
three different tabs, none of them beside the rows they talked about, and how old the rows were was in
a fourth. Nothing said which pages used the table.

## Decision

- **A table opens with its rows.** What is read on opening says so in the request (`unasked`), and the
  server answers it only with what does not cost: a kept result, or a source that does not bill for
  each reading (`async_jobs` is the mark). If reading costs and nothing is kept, the screen says so and
  offers to read. A question about the date or the threshold is not asked for something nobody asked.
- **Opening writes nothing.** Not the draft, not its revision, not its state. The columns that were
  seen are kept with the next thing a person saves on purpose, so publishing without running leaves no
  version without its columns. Reading again what is saved, or comparing versions, writes nothing
  either.
- **The rows are the screen, and one line over them says what they are**: where they come from, how
  they are read, how old they are, what values they were asked with and who uses them. Each part of the
  line opens what changes it, beside the rows. Choosing a column turns the line into what can be
  changed of that column. It has always the same height.
- **Each column says what it brings under its name**: from where to where it goes, or its most common
  value and its share, out of the rows on screen. How much of it is empty is a mark at its edge.
- **The query is one of two ways to look at the table**, «SQL», over the same rows. It is the one that
  opens only when the table says nothing yet.
- **One vocabulary for saving**: «Save» keeps the draft, «Publish» makes it what readers see. A version
  without publishing is an option inside «Publish». What a panel has unsaved is said beside the title
  by the name of the panel, and touching it opens it.
- **Tables are kept at the left**, with the models that use them, as in the page editor: both screens
  are the same workbench (`components/workbench`), so what is learned in one holds in the other.
- **The height of a row is a value of the theme** (`dataRowHeight`), not a number of the grid.

## Consequences

- Each opening of a table over a source that does not bill leaves one more reading in its history.
- What the columns say is about the rows on screen, not about the whole table: it says «first rows»
  when there are more.
- Changing the filters or the columns of the query without writing SQL, and ordering the rows, are not
  here yet.
- The word «dataset» is still in the list and in the menu. It changes to «table» when both become one
  place.
