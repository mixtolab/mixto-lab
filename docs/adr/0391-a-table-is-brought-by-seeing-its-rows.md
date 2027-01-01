# 0391. A table is brought by seeing its rows, and joined by the ones that are found

Date: 2027-01-01. Status: accepted. Follows ADR 0091 (files as tables), ADR 0304 (sample data), ADR 0388 (the
data is always beside the page) and ADR 0389 (one place for the data).

## Context

Going from two files to one figure of the first by the names of the second took some sixty actions on six
screens, and knowing SQL: to say "use this table" one wrote `select * from it`, for each one. The model then
offered to join two tables only if their columns were called the same, so `station_id` and `id` were never
offered, and two columns called `id` were, though no row of one was in the other.

## Options for how a join is suggested

1. **By the names of the columns**, as until now. It costs nothing, and it is wrong in both directions.
2. **By the rows that are found.** It is what whoever joins two tables checks by hand. It reads the sources.
3. **Asking an assistant.** It needs a service that not every installation has, and what it says still has to
   be checked against the rows.

## Decision

Option 2. The names only settle a draw.

- **One screen brings a table**, the same from a page and from the place for data: the sources with their
  tables at the left, the rows in the middle and, over them, what it is called, with which one it joins, how
  many rows are found and where both are left. Nothing stays until the person brings it.
- **A table is used as it is.** The app writes the query that reads it whole and publishes it with the types
  of its source. One that is already here is said, and what opens is that one. Whoever needs another thing
  goes to the query by hand from the same screen.
- **A file is a table from the first moment.** It is uploaded and loaded in one go, as its connector reads
  it. It only asks when it cannot be known: there is another one with its name, or it could not be read.
- **Counting has limits.** One table is compared with up to twelve, only the likeliest six pairs of columns
  are counted, and of each one its values that repeat the most. Likely is: of the same type, with values that
  overlap and with one side where each value is once. A source that charges for reading is not counted until
  the person asks for it. A table that does not fit in a reading is compared only by its names until then, and
  the line says so: «none» is said only when it was looked for.
- **It is proposed alone only when it is clear**: most rows are found, and no other one is found as much. Codes
  from 1 to 9 are found in any table that counts from 1, so those need the name to agree. With a draw, the
  options are listed and nobody is chosen.
- **Joining never makes figures grow.** It goes from where a value repeats to where it is once. If it repeats
  in both, it says so and does not join them.
- **Where both are left**: in the model one of them is in or, without any, in a new one with a name that can
  be changed. It is one more version of the model, and a draft somebody had open is not lost nor published.
- **Tables of different sources are read together from a copy** (ADR 0272). It is said before, with which ones.
- **The map of a model offers its joins the same way.** It only asks about the tables nothing leads to, and
  while it is not known, or if it costs, it offers by name as before.
- **Over a page, the page stays open** behind, with what was not saved. What is brought is in the list when it
  closes, open.

## Consequences

- From two files to a chart that reads both: eleven actions, one screen and no query.
- The link that made a dataset over a loaded table (`/datasets/new?connection=…&table=…`) goes away. Its
  screen stays for writing a query.
- The charts that were reading a table on its own go on reading it after it is joined: a page is not changed
  behind the back of whoever made it. Passing them to the model is not offered yet.
- What is counted is what whoever asks can see: with row permissions, two people can be offered different
  joins.
- Two tables are joined by one pair of columns. A join by several is still made in the model.
- A table of more rows than a reading allows is counted by part, and what is said is of that part.
