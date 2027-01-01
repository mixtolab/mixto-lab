# 0389. The data has one place

Date: 2026-12-31. Status: accepted. Fifth stage of putting the data first.

## Context

The menu had three entries for the data: connections, datasets and models. Each was a list with names
and dates, and none said what the others had: which tables came from a source, which model used a
table, or which page showed a measure. To follow one figure to its source, a person opened three lists
and joined them in their head. What was wrong was only seen by opening each thing.

## Decision

- **One entry in the menu, «Data»** (`/w/[slug]/data`), which shows sources, tables and models
  together. The three lists are gone; their addresses lead here with what they were asked for, and
  each source, table and model keeps its own screen and address.
- **What is seen is the work, not the files.** Each model shows its measures with their figures and its
  tables with what hangs from what, their columns, how many rows they have and when they were read. The
  tables that no model uses go last, apart.
- **The sources are at the left and leave only what comes from them.** So do the folders. A source is
  not one more list to visit: it is where the data comes from.
- **One search for everything**: a table, a column, a measure or a model by its name. It also finds a
  table by its description or by the text of its query, and says that it was found there, because that
  is not in sight.
- **One line says how it stands.** The first thing that is wrong, with the button that leads to it, and
  how many more there are; pressing that leaves only what has something wrong. If nothing is wrong, it
  says how much there is.
- **Nothing charges on its own**, as in a table (ADR 0359) and in a model (ADR 0360). A model asks for
  its figures when it comes into sight, only for those it draws.
- **Each person sees what they could already see.** Each list keeps its permission. Whoever writes
  queries sees the name of a source and not whether it answers; the draft of a model is only for
  whoever writes it; the rows counted are the ones that person received.
- **Emptying what is kept moves to the general settings**, with the other things that are of the whole
  workspace.

## Consequences

- The app says «table» and «measure» everywhere, where it said «dataset» and «metric»: with both in one
  list, two names for the same thing could not stay. The code, the routes and the tools of the agents
  keep `dataset`, which is a contract and not a text.
- The menu has four entries, and on a phone they are the same.
- What is chosen is in the address, so it can be sent and gone back to. Following the link of the menu
  shows everything again.
- The place reads whole lists of a workspace at once. With thousands of tables it would need to ask for
  them in parts; today it stops at the maximum of each list.
- A table made from others that is not published yet says no source: which ones it reads is only known
  once it is published.
- A person who only connects sources and does not write queries sees the list of sources. No built-in
  role is like that; a role made by the workspace can be.
