# 0465. A query is run before it is saved as a version

Date: 2027-01-02. Status: accepted. It completes the editor of a dataset
([ADR 0029](0029-dataset-editor.md)) and the columns of its versions
([ADR 0028](0028-datasets-and-versions.md)).

## Context

A version says its query and the columns that query brings. The columns are known by running it, and «Publish» did not ask for
that: writing a new column in the SQL and publishing left a version with the new text and the columns of the one before. The
model did not offer the new column. Worse, taking one out said that nothing would stop working, since what would break is looked
up with the columns of the version.

## Decision

- **Saving a version whose query nobody has run since it was written runs it first**, and goes on by itself with the columns that
  arrive. It asks for what running it always asks for: the values that are missing and, in a source that charges, to confirm what
  it will read.
- **If it cannot be read, it is not saved as a version.** The screen says why, and the draft keeps the text.
- Changing anything else (a name, a parameter's text, a description) runs nothing: the columns are still those of that query.
- An installation that cannot run queries keeps saving its versions as before.

## Options that were left out

- Asking the source only for the columns, without reading rows. Not every source can, and in some it costs the same. The rows
  also show whoever publishes what they are about to publish.
- Saying that the columns are out of date and publishing anyway. Whoever uses the table would find out.
- Checking it on the server. It is the server that runs it, but it does not know the values of its parameters nor can it ask
  whether to read what costs.

## Consequences

- A query with an error cannot be published from the screen.
