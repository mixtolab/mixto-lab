# 0388. The data is always beside the page, and touching it is how a chart is made

Date: 2026-12-31. Status: accepted. Second stage of putting the data first in the page editor.

## Context

Whoever built a page did not see their data. To make a chart one chose its type in a gallery, then a
dataset or a model from a list of names, and then a column in each drop-down of a form. What was
there to be used (which tables, which columns, which measures, what joins them) was never on screen,
and neither was where each thing came from.

The settings of a chart mixed two questions in one long panel: which data it shows and how it looks.

## Decision

- **The list of data is part of the editor, and is always in sight**: the measures of the model
  first, and then each table with all its columns. Not only those that can be drawn: a column that
  joins two tables, one that is seen through a measure, one the model does not use yet and one that is
  protected are there too, each saying in two words why it is not drawn, and on asking, what to do.
- **Touching is the only thing to learn.** With a chart chosen, what is touched goes into it, to the
  place its type declares for that kind of data; with none, it says which charts it can start.
  Dragging does the same and also says the exact place. What a chart cannot take starts another
  one instead of failing.
- **A place that is asked for waits.** «+», «Choose» and «Change for another» do the same: the place is
  marked, and in the list only what fits it can be touched. There is no second list to choose from.
- **What the chosen chart shows goes in one line over the page**: its type and its places. It has
  always the same height, so choosing a chart moves nothing. How the chart looks opens beside the
  page, apart.
- **A chart can become another type** keeping its place, its title, its data and the settings both
  types understand the same way. A type that would lack something is offered as not available.
- **A chart names itself by what it shows until a person names it.** After that, nobody touches it.
- **Where things go is decided by what each type declares**, never by its name nor by the subject of
  the data: the roles and types of each slot, whether it can be empty, whether it is a goal and,
  since this decision, what goes field by field with another slot (`alongside`). A type that is
  installed tomorrow works the same. A goal or a projection is never filled by a guess.
- **The editor takes the whole screen.** The header of the app is not there, and the menu goes in its
  narrow shape without changing what the person had chosen. On a phone, the data takes the place of the
  bar at the bottom, and the list and the settings come up from there and leave the chart in view.

The gallery stays: it makes what does not start from a piece of data (a text, a filter, tabs), and
asks for everything at once to whoever prefers it.

## Consequences

- What the server sends to the editor grows: for each model, its tables with all their columns, what
  joins them, and from which columns each measure and cut comes. The published page receives none of
  it.
- A column of a model that the model does not declare can be seen but not drawn. Using it without
  leaving the page is the next stage.
- How many rows a table has and what its columns contain are not shown: they have to be asked to the
  source.
- With a model of 40 tables and 600 columns, choosing a chart took 120 ms and each letter of the search
  under 50 ms, in the development build. The groups that are not in use start closed.
