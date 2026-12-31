# 0349. The access policy applies to the name the dataset stores

Phase and task: maintenance

Date: 2026-12-31. Status: accepted. It adds to the access contract of ADR 0032.

## What was happening

A dataset stores a column that the source delivers without a name as `column_<position>`, and cuts a
name of more than 300 characters (ADR 0038). The engine looked for the policy's names among the
source's. A class or a row policy on such a column matched nothing: nothing was delivered to anyone,
and the column could not be protected (left open by ADR 0273).

## Decision

The door looks up a column by its exact name in the source and by the name its dataset stores it
under (`storedColumnName`, the same function that names the columns on measuring). If more than one
column answers to a name, the rule applies to all of them, as with repeated names. So a policy that
applied before keeps protecting the same columns.

A column without a name that comes out after a hidden one takes its stored name. Without it, whoever
reads the result would number it by its new place, and the schema warning would report a change that
did not happen.

`column_<position>` says a place, not a column. If a new version of the query puts another column
there, the class would go to it and the one that was protected would come out without its rule. So a
rule on such a name is **confirmed**: it keeps the version whoever set it was looking at
(`confirmed_version_id`). It holds while the published version has the same query and brings the same
columns, and while the result brings them too. If not, the dataset delivers nothing, to anyone, until
whoever administers access says on the screen that it is still the same column, or changes its class.

- A new rule is born confirmed with the version that was on screen. Changing the class of another
  column does not confirm this one on the way: that is asked for apart, and is left in the audit.
- What decides is the query text and the names in order, not the number of the version: publishing
  the same thing again asks for nothing, and going back to the confirmed query does not either.
- A version that did not measure its columns cannot be confirmed: nobody could know which one it is.
- Files and sheets without a header row name their columns the same way (`column_<position>`), so
  they had this risk before this decision. The same rule covers them.

What was already marked is taken as confirmed with the last version there was when it was saved.

## What was discarded

- **Letting the class follow the place, with a warning on the screen.** The one who publishes a query
  is not always the one who administers access, and the data would be out before anyone read it.
- **Refusing to publish.** The source can change without anyone publishing.

## What it costs

Whoever edits the query of a dataset with such a column stops it until someone confirms. An alias in
the query, or a header row in the file, gives the column a name of its own and there is nothing left
to confirm.

If what changed is the source and not the query, the dataset has to be published again, so that the
version measures the new columns, and then confirmed. The error says so.

When the source does the grouping, the result does not bring the original columns: a change of the
source, without a change of the query, is only noticed in the reads that do bring them.

A column that was protected and has a long name shares its protection with any other that starts with
the same 300 characters.
