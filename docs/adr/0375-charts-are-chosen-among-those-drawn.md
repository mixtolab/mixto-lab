# 0375. A chart is chosen among those drawn with your data

Date: 2026-12-31. Status: proposed (issue #134, second part).

## What was happening

The chart chosen in the gallery was drawn before it was added (ADR 0373), but it still had to be
chosen first, by its name. Comparing two meant setting up one, going back and setting up the other.

## Decision

The gallery offers to see charts with your data. A dataset or a model is chosen once, and every type
that can be drawn over it without asking for a column is drawn, one under another. Choosing one opens
its form with that data, where it is set up and added as before.

- What is drawn is what the form starts with (`proposedChoice`): the same columns, the same
  comparison and the same date to follow. No type is named.
- A type is left out when the data does not say which column serves it (ADR 0326), when it reads no
  data, and when it is a control or content, such as a text. The screen says the others are chosen by
  name.
- A parameter the dataset requires is asked once, above the drawings, and reaches the form.
- One column, which is what the panel of the editor holds: no thumbnails and no second layout for
  each widget.

## What it costs

Each drawing is a request for the view and its data, the same two as the preview of the form. A chart
is asked for when it first comes into view, so opening the list does not run one query for each
installed type: with the eighteen offered in the walkthrough, two were asked for before scrolling.
Coming back from a form draws again what is in view.

## What was left out

Small pictures side by side: a widget is made to be read at its recommended size, and shrunk it would
say something else. Proposing other columns for a type whose first proposal draws little, such as a
goal gauge without a goal: it is what its form shows too.
