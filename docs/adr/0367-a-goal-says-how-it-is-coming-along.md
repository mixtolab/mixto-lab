# 0367. A goal says how it is coming along

Date: 2026-12-31. Status: accepted. The drawing was approved by the team before building it. It
changes how a goal is drawn by default (ADR 0173) and gives it a whole panel (ADR 0329).

## Context

The goal gauge drew a thin arc with a percentage inside. That says how much of a goal is done, and
nothing of what one asks next: how much is missing, whether it is on time, and where it will end. It
could not know: it took one figure and one goal, without dates. It called good to be over the goal,
also when the goal was a limit, like a budget or a wait. Its panel did not exist.

## Decision

- **The goal may bring its dates** (the slot `axis`). With them it is drawn along them: what is done
  adding up, an even pace beside it, and where it ends if it goes on like this. Without them, or in a
  narrow card, it goes in one bar with its parts named; and in a thick arc if asked.
- **Over it, three figures**: how much is done, how much is missing (and how much of it goes to each
  date left), and where it ends.
- **What cannot be added up is not added up.** An average or a share is looked at date by date
  against its goal, and what is said is in how many of them it was met. It has no pace and no end.
- **The end is an estimate, and it is said as one.** It goes with the average of the dates that
  arrived, or with that of the last three. It is dotted, with how much it may vary, and it is not
  said with less than three dates.
- **A goal may be a limit.** Then going over is what is bad, and the texts say so.
- **The goal of each row is of its date or of the whole period.** By default, of its date if the goal
  is added up. The goals then say how much is expected of each date, and the even pace follows them.
- **Until when it goes is chosen**: the end of the week, the month, the quarter or the year, or the
  last date that arrives. By itself, the shortest of them that begins where the dates begin.
- **If only part of the rows arrived, nothing is said**: what is done would be less than it is.
- **Everything is chosen in the panel**, and it only offers what does something in the form chosen.
- **Version 2 of the type.** One made before keeps its thin arc: the conversion writes it.

`PlotColumns` learns to say what its rows come to, after the last column.

## Consequences

- The last date may not be over yet. It counts as one more, so it lowers the average a little until
  it ends. The widget does not know what day it is where the data comes from.
- With a goal per date it goes as far as the last goal that arrives, and nothing is estimated beyond.
- An even pace shares the goal out among the dates in equal parts. Where some weigh more than others,
  like the weekends of a shop, only a goal per date says it.
- The panel does not know how wide the card is. In a narrow one, the bar has no room to name the even
  pace nor how much the end may vary, and those two controls do nothing until it is wider.
