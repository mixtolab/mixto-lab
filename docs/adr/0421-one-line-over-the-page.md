# 0421. One line over the page

Date: 2027-01-02. Status: accepted.

## Context

A published page opened with four rows before its first figure: the header of the app, its own title
with its actions, the filters and the tabs. On a laptop, 220 px of 900. The header already said the name
of the page, so it was read twice, and the filters of a page with tabs had a row of their own above a
row that was mostly empty. The page was also held to 1104 px by the frame, even when its author had
chosen the full width.

## Decision

- **A published page brings its own bar**, in one line: where it is, its name, whether it is a favorite,
  the period and how fresh it is, the search box, «New», and what can be done with it. The header of the
  app is not drawn over it: the page says it has a bar (`data-own-bar`) and the frame lends it its tools
  (`ShellTools`). On a phone it is the only bar, and its actions are icons that keep their name for
  whoever does not see them.
- **The controls set right over some tabs go on the line of the tabs.** It is not decided by the name of
  the widget: its type declares that what is set over it fits in its bar (`controlsBeside`), as it already
  declares when its cell goes without a card. The document does not change, and neither does the editor:
  each one is still a widget of its own, in its place, that can be chosen and moved. They only join if on
  the three screens the controls are over the tabs and nothing else is. Where they do not fit side by
  side, the controls go over the tabs.
- **The page has the width its author chose.** The frame no longer holds it.
- The menu goes from 252 to 216 px, and the bar at the bottom of a phone from 64 to 52.

## Options that were left out

- Pulling the filters up with a negative margin: they would cover the tabs as soon as either grew.
- A filters area inside the tabs widget: every page already made would have to be rebuilt by hand.
- Drawing the page's actions in the header of the app from the page (a portal): they would appear one
  step after the rest, and the header would move.

## Consequences

- A widget of ours with a bar where controls fit only has to declare it, and take them with
  `useBesideControls`.
- A screen that wants its own bar has to draw the way back: the page does it with the logo on a phone.
