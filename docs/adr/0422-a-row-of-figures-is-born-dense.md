# 0422. A row of figures is born dense, and each one says its change beside it

Date: 2027-01-02. Status: accepted.

## Context

A row took six indicators and was born with figures of 22 px. Each one used three lines: the figure, an
arrow with its change and «better» or «worse» written beside it, and «vs» the other value; a fourth line
under the row said which dates those were. Four figures took 144 px of a page, and someone who needs
twelve had to make two rows and read the dates twice. The compact look (ADR 0311) had to be asked for,
put the change on a line of its own and dropped the mini trend, without saying so.

## Decision

- **Version 7 takes up to twelve indicators**, and a row is born as a strip. A row made before keeps how
  it looked: the conversion writes `look: "row"` if it was not chosen.
- **The change goes beside its figure, in its tone.** Under it, in gray, what it is against and when:
  «29,593 in 2025». The words of the period come from the two dates that were compared and not from the
  name of the comparison: a whole year by its number, whole months by their names and the rest from day
  to day, always with the year (`periodText`). Without dates it says «previous year», and against another
  measure, «vs» its value.
- **While the period is open** the change has no tone, as in the large look, and if the other one is whole
  the line says so: they are not the same stretch.
- **The mini trend is drawn at the right of its cell if it fits there**, and nothing is drawn if it does
  not. It never makes the cell taller.
- The cells break by the width of their cell of the page. The names of a line share their height, so a
  name of two lines does not move its figure from that of the others. Each cell brings the line after it
  and the one under it: a last line that is not full ends where its cells do.
- **The chosen figure is its whole cell**, tinted. Touching any part of it chooses it.

## Options that were left out

- A new type of widget: whoever has a row would have to make it again to get this.
- Changing the look of the rows already made: a page that somebody arranged does not change on its own.
- Cutting a long name with «…»: it is the only thing that says what the figure is.

## Consequences

- Twelve figures with their change take 155 px at 1184 px wide; four of the large look took 144.
- The cells of a page have three breakpoints more (`cell-2xl`, `cell-3xl`, `cell-4xl`): until now none was
  wider than 576 px.
