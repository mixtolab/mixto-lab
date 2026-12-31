# 0349. The access policy applies to the name the dataset stores

Phase and task: maintenance

Date: 2026-12-31. Status: proposed. It changes the access contract of ADR 0032, so the team decides.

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

## What it costs

`column_<position>` says a place, not a column. If a new version of the query, or the source, puts
another unnamed column in that place, the class goes to it and the one that was protected comes out
without it. Before, the whole result was refused. If there is a named column or no column in that
place, it is still refused. The screen says it on those rows, and an alias in the query removes it.

A column that was protected and has a long name shares its protection with any other that starts with
the same 300 characters.
