# 0311. A page that answers before it is read

Phase and task: The team, 29-Dec

Date: 2026-12-29. Status: proposed. Asked by the team: the sample page was large, plain and said
nothing.

## Context

The sample page (ADR 0304) is the first thing a new workspace sees. It had large figures, five charts
and a table with a search box, filters and checkboxes. It showed the data and left the question to
whoever looked. Making a better one with the options there were gave the same page in another order,
because the pieces could not:

- say in words what the figures mean;
- show a goal and what went past it;
- mark a store or a category the same way everywhere;
- be a table to read and not one to work on;
- change the rest of the page when a row is chosen.

## Decision

**The page asks one question, «how are the goals of this quarter», and answers it in its first line:**
who is short, by how much, and how the others are. Below it, a strip of four figures, the stores, what
the chosen store is missing by product, what falls short, the weeks and what happened in the last one.
There is one chart.

What it needed is in the widgets, for any page:

- **A name has a look:** a drawing and a palette color that whoever builds the page gives it. A store
  is recognized before it is read, and is the same in every widget. Nothing comes from what the name
  says: one without a look keeps its initials and the color its text gets.
- **A new widget, «what happened».** One line for each thing that did something out of the ordinary, or
  one sentence about all of them. **It is counted, never guessed or written by a model:** each line is
  the first that holds of a short list, from the rarest to the most common. With fewer than three
  moments it does not speak of a record.
- **Indicators in a strip** (`kpi-row` 5): small equal cells, each with one line under its figure. Two
  of them count: how many reached their goal, and how many times in a row.
- **A quiet table** (`table` 6): only lines between rows, a state in words, a bar that goes past the
  mark of its goal, a row over time against zero, and views, which are some of the rows under a name.
  On a phone each row takes two lines. **Touching a row chooses it,** with the interactions there
  already were; its name is a button, so it works with the keyboard.
- **A compact ranking** (`ranking-list` 3): the color of the group of each one, a second figure and
  what is left, added up.
- **Bars by their sign** (`bar-chart` 2): over zero and under it, each in its color of the theme, and
  the axis of the values can go.
- **The line of the title lends its two ends** to the widget: whom the list is about, a control, a
  date. A widget drawn as a sentence has no card around it.
- **One more width of a cell,** `xl` (576 px, `cellBreakpointScale`): under it a quiet table leaves out
  its row over time, instead of scrolling sideways.
- **Nothing moves under the pointer.** The way back to the page's values goes at the end of the line
  that says its period, which is already there, and a sentence holds its line while its data load.

Every new option comes turned off. A page made before looks the same, and its widgets go up a version
without changing.

## Consequences

- The figures of the page are whole. The cents are in the file, and the editor can bring them back.
  From a million they are abbreviated, all those of a list at once, so that a currency with long
  amounts fits where a short one does.
- The page lost its filters. Choosing a store changes what it is missing; the rest is always about
  all of them.
- The colors for more and for less are always beside a sign or a word.

## Not decided

- A look for a name lives in each widget. If several pages use the same ones, it will belong to the
  dataset.
- The editor shows the new options with its general form: choosing a drawing is a list of names,
  without a picture.
