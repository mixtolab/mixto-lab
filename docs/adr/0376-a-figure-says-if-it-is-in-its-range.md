# 0376. A figure says if it is in its range, since when and how much to get back

Date: 2026-12-31. Status: accepted. The drawing was approved by the team before building it. It changes
how a bullet chart is drawn by default (ADR 0209) and gives it a whole panel (ADR 0329).

## Context

The bullet chart drew a bar over three shades of one color. The shades meant bad, fair and good, and
nothing said so: whoever looked had to know it. They went always from the worst to the best, so what is
good in the middle, like a temperature or a blood test, could not be drawn. It took one figure, without
dates, and it could not say since when it was wrong. Its panel did not exist.

## Decision

- **Whoever builds the page writes the zones**: from where each one goes, what it is called and what it
  means to be in it (it is fine, it has to be watched, it is wrong). Any of them may be the good one, one
  or several, at the sides or in the middle. The widget never guesses it from what the data is about.
- **Three questions are answered over the drawing**: in which zone it is, how much it takes to get back
  and since when it is out, and how many dates it was out of all of them.
- **The drawing follows the data.** With dates (the slot `axis`), the figure goes along them over its
  zones, and what goes out is filled from the limit. With a name per row (`label`), each one goes on its
  line. Alone, or in a narrow card, on one scale; with dates, a strip under it says where each one was.
- **Several things with a range of their own share one lane.** Each one is placed by how much of its range
  it takes, so all that is fine falls in the same column and what is out is seen on its own.
- **The limits may come with the data** (the slot `ranges`), one per column. They rule over those written
  by hand, which still say what each zone is called. One that a row does not bring leaves its side open:
  «up to 200». What is exactly at one of these limits is still on its good side. A zone written by hand
  says «from», so what is exactly there is already in it.
- **A goal alone is a limit**, on the side that was said to be good. Beside zones it is only a mark.
- **Nothing is added up.** Each date is looked at against the limits of its own date. A day of the week on
  which nothing is ever measured is not missing; any other that did not come is said, and is not counted.
- **Red is only for what is out**, and all of it goes away with one control.
- **Everything is chosen in the panel**, and it only offers what does something in the form chosen.
- **Version 2 of the type.** One made before keeps its bullet: the conversion writes it, and turns the
  ranges it had by hand into zones, so that they are changed on the page like any other.

The drawing pieces that the goal had for itself (its canvas, how it is measured, its outlines and its even
dates) go to `widgets-kit`, where both take them.

## Consequences

- With one end open, a range has no size of its own: it takes what its limit is worth. How far something
  is «of its range» is then less exact, and it only decides which one goes first and where it is drawn.
- In its lane, something that is fine beyond the open end of its range is kept inside it: its figure
  says how much it is, not its place.
- The panel does not know what the data brings nor how wide the card is: the options of several names
  are offered also with one figure, and those of the dates also in a card where they go in a strip.
- The hours are only called hours when they come one after another with none missing. Otherwise they are
  called measurements.
