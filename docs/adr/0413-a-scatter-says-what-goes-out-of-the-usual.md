# 0413. A scatter says what goes out of the usual

Date: 2027-01-02. Status: accepted. It changes how a scatter is drawn and what it is configured with
(ADR 0193 and 0362). It follows the way of working of ADR 0396: nothing that is seen is decided by the
code alone.

## Context

The scatter was a cloud of dots of the same color between two lines. It did not say which dots were worth
looking at, what was usual among them nor whether one measure went with the other. A name was only to be
had by pointing at each one, which on a phone is trying them one by one. Its four quadrants counted how many
there were in each, and that was all.

## Decision

- **What is usual is a surface, and what goes out of it is told.** By default the usual is what one measure
  makes expect of the other: a band that follows the dots, with its line in the middle. What goes out is in
  the color of a warning, joined to what was expected of it, with its name and how far it is. The band goes
  on beside the drawing to its own line of the list, which says how many are in it and how wide it is.
- **Whoever builds the page chooses what the usual is**: what one measure makes expect of the other, where
  most of them are, four quadrants, or nothing. Also how much fits in it, whether it is of all of them or of
  each group, whether it is straight or follows a curve, and from how many dots it is marked.
- **It is worked out so that the far ones do not move it**: with middle ones and not with averages, and with a
  line that one of every five dots cannot bend. An average and its deviation grow with the very dots that
  they should tell apart.
- **With fewer than 30 dots nothing is marked as usual**, and it says so. With few of them any band is an
  accident. All of them have their name instead. Whoever builds the page can change from how many.
- **A list says who goes out and by how much**: over what was expected, those that are usual, and under it, in
  the same order as the drawing. All of them are to be had from it, and looked for by their name.
- **Each group has a line** with how many it has, its middle one and all of its dots on a strip, with the same
  scale for all the groups. It says which group is different without telling eight colors apart.
- **What is known of a dot says what it is compared with**: each measure with its middle one and which place it
  has, and what was expected of it. The card never covers the dot, and it leaves its name to be read.
- **The drawing is what the piece is for.** When the cell is not tall enough, the table of the groups and the
  list give way first, each one down to what still says something, and only then the drawing.
- **It is drawn on the page and not by the chart library.** Names that do not cover each other, the band that
  goes on to the list and going from dot to dot with the keyboard were not to be had from it. Thousands of
  dots are drawn as circles whose size says how many there are at the same place.
- **The two measures are never supposed to be about anything.** More is neither good nor bad: the two sides have
  the same color until somebody chooses another one for each.
- **Version 2 of the type.** One made before keeps its lines, the names of its quadrants, their counts and its
  colors by group, and nothing is added to it. What is new is turned on in its panel.

## Options that were left out

- Better colors and names on the same chart. It would still not say what is usual, which is what makes a dot
  worth a name.
- The line of least squares with its interval. A single mistaken row moves it, and that row is what one wants
  to find.
- Painting each group with its color by default. With more than four of them the colors are not told apart,
  and the color was already needed for what goes out. It is chosen in the panel, and the groups past the
  colors of the theme are gray.

## Consequences

- A dot so far away that the others would end up together is drawn at the edge, with an arrow and its figure.
  It can be turned off, and then the axis stretches. The axis also stretches on its own when the lines that those
  take would leave the others no taller than that.
- On an axis that goes by times, what is zero or less has no place: it is counted below the drawing.
- With more than 700 dots, whether the measures go together is worked out with 700 of them, and the line with
  400. They are always the same ones and never one of every so many, which would see one turn of what repeats.
- Up to 5,000 dots are drawn. Past that it says how many are not, and what is usual comes only from those
  that are.
- In the strip of each group, dots at the same place are seen as one.
- The card that follows a dot is placed by an SVG (`foreignObject`) and not by a style: a widget does not
  write styles, and the card still goes to any pixel.
