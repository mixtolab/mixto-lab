# 0393. Using the data is not changing it, and what is missing is asked for

Date: 2027-01-01. Status: accepted. Follows ADR 0006 (one question decides all access), ADR 0183 (reading through a
published page), ADR 0388 (the data is always beside the page) and ADR 0390 (a page has measures of its own).

## Context

`query.edit` opened two things at once: seeing the tables and models to put them in a page, and changing them for
everybody. An editor had both and a viewer neither. Whoever builds pages over data that somebody else looks after had
to be given the power to change it, or be left without pages. And whoever was missing a column had no way to say it in
the app: the screens that do not open said so and that was all.

## Options for who uses without changing

1. **Hide the buttons by role.** Nobody has that role today, and the server would go on allowing what the screen hides.
2. **A permission for using, `query.use`, apart from `query.edit`**, and a built-in role that has it.
3. **Permissions table by table.** It is what a large company ends up asking for. It needs roles of its own, which are
   in the roadmap, and it does not change what is decided here: the question is asked of each table already.

## Decision

Option 2.

- **`query.use`: see the tables and models that are published, with their figures, and put them in pages.** It never
  reaches what is being written: neither drafts, nor the text of a query, nor a query of one's own, nor the long ones
  that are left running. Of the versions of a model it reads only the published one, which is what a page is built
  with; any other is not found. The limits of rows and columns hold the same.
- **Whoever can change the data can use it.** The catalog says it once (`brings`), so that no place has to ask for both.
- **A fifth built-in role, «Page editor»**: pages, the agent and using the data. The four that existed keep what they
  had, and nobody changes role.
- **The screens are the same.** A table and a model open with their rows, their map and their figures. The line over them
  says that they can be looked at and used and who changes them, and offers «Ask for a change» where the changes would
  be. A button that would be refused is not shown.
- **What a screen asks of its own goes in a question to what is published.** The map of a model counts rows and checks
  the keys of each join by trying a draft. Whoever only uses it asks the published model the same, with those columns
  as own ones of the question (ADR 0387), so trying a draft stays closed to them.
- **A request is a row with who asks, what about and what they say** (`data_request`). It is made from where the lack is
  noticed: a table, a column, a model, a measure, or none of them when what is missing is not there yet.
- **A measure of a page is proposed as it is**, with the others of the page it is made with. Who decides reads its
  formula with the names people see, which the server writes from the proposal and not from who asks, and adds it to the
  model with the same operation as always, which checks it against the published model of that moment. The page goes on
  with its own.
- **Requests are answered by whoever has `query.edit`**: done, or not, with a few words if they want. They are seen
  where all the data is. Who asks sees theirs there, with the answer, and takes back one that is open.

## Consequences

- A request opens nothing and grants nothing. Who sees a column is still decided in its table by whoever administers
  access (ADR 0032).
- A request survives what it is about: if the table is deleted, its name stays in the request.
- There are no notices by mail: who decides sees how many are open when they open the data.
- The agent of a person who only uses the data reaches what they do, with the same question.
- `query.use` is a key of the catalog: it is not renamed once there are roles saved with it.
