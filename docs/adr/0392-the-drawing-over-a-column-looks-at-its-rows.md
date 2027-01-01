# 0392. The drawing over a column looks at its rows, and can leave only them

Date: 2027-01-01. Status: accepted. Follows ADR 0160 (the shape is asked of the source), ADR 0359 (a table opens
with its rows) and ADR 0371 (what each column brings).

## Context

Over each column there was a drawing of what it brings, and nothing could be done with it. To see the rows
behind a bar one wrote a condition in SQL, and to know how many there were, another query. Its bars were also
cut in equal parts between the lowest and the highest value: «from 3.17 to 6.92» is not something anybody
asks for.

## Options for how some rows are chosen

1. **A form of conditions**: column, operator, value. It is complete, and whoever does not know what a column
   has does not know what to write in it.
2. **The drawing itself.** What there is to choose is in sight, with how much there is of each.
3. **Only in the query.** It is what there was.

## Decision

Option 2. The query is still there for what is not a stretch or a few values.

- **A bar is something that can be said.** Numbers are cut in round steps, and dates in whole days, weeks,
  months, quarters or years of the workspace: its zone and the day its week starts. Each bar goes from where
  it starts up to where the next one does.
- **Touching a bar looks at its rows**, and the other columns answer: of each of their bars, the part that is
  being looked at, on the same scale. Several are swept with the mouse or reached with the arrows, one more is
  added with Ctrl or Shift, and the same one again is left out. One thing is said of each column, and all of
  them have to be met.
- **The line over the rows says it**: which ones, how many of how many, and what can be done with them. It
  takes the place of the line of the table, and the column is still chosen by its name.
- **It is only looking.** Nothing is saved, and it goes away with the rows it was said over.
- **When not all the rows were read, it says so**, «of the first 100,000», and they are looked for in all of
  the table when the person asks. The source does it, with what was chosen apart from the text, and counts
  them if they do not fit. It is offered where the source declares how it compares a text exactly
  (`grouping`): in the others the same words could bring other rows.
- **«Keep only these» writes the condition in the query** as a person would: at the end of a table that is read
  whole, and around any other query. It is a change of the draft like any other, with its way back beside it,
  and publishing it is still for the person. If it cannot be written so that it says the same, the app says so
  and writes nothing.
- **Access does not change.** The rows that are looked for go through the same gate as any other run. A column
  that reaches a person empty, or does not reach them, cannot be used to choose rows, nor to count them: how
  many say a name would say who has it.
- **A source says how a text is written in its queries** (`writtenText`): whether a plain `=` is exact in it, and
  what goes before the quotes. Without it, the condition is written with its exact comparison.

## Consequences

- In the page for bringing a table it is the same, without «Keep only these»: what is brought is the whole
  table, and the button says so while only some of its rows are being looked at.
- BigQuery does not declare `grouping`: there, the rows are found among those that were read, and keeping them
  works over a table that is read whole.
- The rows without a value are in no bar, so they cannot be looked at this way.
- A number of more than fifteen digits, as some codes have, is compared with an edge by its digits and not as
  the screen rounds it: the screen, the source and the query keep the same rows.
- Ordering the rows and choosing which columns stay are not done from here yet.
