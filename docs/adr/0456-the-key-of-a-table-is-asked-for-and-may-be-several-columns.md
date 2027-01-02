# 0456. The key of a table is asked for, and may be several columns

Date: 2027-01-02. Status: accepted. It completes the editor of a model ([ADR 0256](0256-the-model-editor-on-screen.md)).

## Context

On saying that a table holds snapshots, the editor wrote down as its key the first column that was not its date. In a table
of what each store has of each product it wrote «one row per store», which is false, and the model showed it as a fact. It
could not be put right either: the document takes up to eight columns (ADR 0227) and the screen let one be chosen.

A key that is not one is not noticed when adding up, and it is in two places: how many keys were left out of the snapshot that
is shown, and what holds until the next time something is recorded.

## Decision

- **The screen takes as many columns as the document.** Each one is a line that can be removed, and below it another is added.
- **No key is made up.** Snapshots need one: on choosing them, the panel asks for it, and the table is still a list until a
  column is chosen. If the list already had one, that is used.
- The date of a snapshot is not offered: within a date it is the same in every row.

## Options that were left out

- Proposing every column that is not a measure. An integer without anything said of it may be the code of a product or how
  many there are, and the name of a column does not tell.
- Looking for the key in the rows. It asks for a query for each combination, over tables of millions of rows. Checking the
  one that somebody chose is a single query, and it is left for later.

## Consequences

- Nobody is told yet if the columns they chose are repeated.
