# 0439. What is told apart by its name starts with a name

Date: 2027-01-02. Status: accepted. It completes starting a chart from a piece of data
([ADR 0369](0369-an-empty-page-starts-with-charts-of-its-data.md)).

## Context

Touching a figure and then «Ranking list» made a ranking of months: the first column a slot accepts is, in almost every
table, the date of each row. It had a single bar for a month that was being looked at. Touching the category that was wanted
did not replace the month, because the type has another place that takes names and was empty. The same happened with a donut,
a treemap and bars. A page proposed from nothing did not have it, because there the question of each type («by name», «over
time») already chose the column.

## Decision

- **A slot says that what goes in it is told apart by its name** (`named`, in its declaration). A new widget is proposed with a
  column that is not a date, and with a date only when there is nothing else. It is the same over a table and over a model.
- **Over a model, what describes the rows goes before what numbers them.** The tables that the measured one reaches are its
  descriptions: a shop, a brand. Its own text is often the number of each ticket, and a ranking of that asks for as many
  groups as there are rows. Without any description, its own columns are proposed as before.
- **That order is of every name that is proposed**, also in a slot that starts with a date: a heat map of sales had the date in
  its columns and the number of each ticket in its rows.
- **It only proposes.** A ranking of days is still made by choosing the date: the slot accepts the same columns.
- It is said by the ranking, the donut, the treemap and the bars. A line, a combined chart and a table start as before.

It does not go in the frozen copy of a type: the document it admits is the same.

## Options that were left out

- Using the order in which a slot lists its types. It would say two things with one list, and nobody would know on reading it.
- Replacing what was proposed when another name is touched. Nothing tells what the app proposed from what a person chose
  a moment ago, and taking away what somebody chose is worse than one more click.

## Consequences

- Bars that somebody wants by month need the date to be chosen. The line, which is offered first for a figure, starts with it.
- **A new page over a table with dates proposes the line for how it moves** (ADR 0377), and not the first type installed: the
  bars, that now start with a name, left out the date and also the parts, which would have said the same again.
