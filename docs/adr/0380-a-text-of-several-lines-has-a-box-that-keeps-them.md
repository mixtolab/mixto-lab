# 0380. A text of several lines has a box that keeps them

Date: 2027-01-01. Status: accepted. It does what [ADR
0362](0362-the-gauge-the-100-percent-bars-and-the-scatter-are-configured-on-the-page.md) left for
later: the highlighted number has a panel.

## Context

The highlighted number and the findings had no panel: on screen only their title could be changed
([#133](https://github.com/mixtolab/mixto-lab/issues/133)). The text of the number may have several
lines and the only box of the panel had one, which would join them on the first key.

## Decision

- A panel declares in `multiline` the texts that may have several lines. Those get a box of several
  lines; every other text keeps its single one. It is only for a text of the first level.
- It is declared and not deduced from the schema: a long text of one line and a short one of several
  have the same schema.
- The highlighted number and the findings declare their panel, with every option in it. No type gets
  a new version and no saved page changes.
- The findings offer how many lines and how each name looks only for the list, and abbreviating only
  for the sentence: the other one does not use them.

## Consequences

- Enter in that box adds a line. Undoing inside it undoes what was typed, as in any other text box.
- The text widget is still written in the code: it is a list of blocks, which no control draws.
