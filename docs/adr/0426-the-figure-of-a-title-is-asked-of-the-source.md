# 0426. The figure of a title is asked of the source

Date: 2027-01-02. Status: accepted. It completes [ADR 0403](0403-the-whole-of-some-parts-is-asked-of-the-source.md)
and changes what the large figure of a line ([ADR 0339](0339-a-line-says-its-figures-over-its-points.md)), of some
bars ([ADR 0336](0336-a-bar-is-painted-where-it-goes-over-or-falls-short.md)) and of both together
([ADR 0361](0361-bars-and-lines-each-have-their-drawing.md)) says of what is not added up.

## Context

The title of a curve says one figure of all it draws. When its rows could not be added up (a rate, an average, a distinct
count), it said the last one. Over a month compared with 52 weeks before, the last day was a 31st of December and went
against a 1st of January: the title said that a rate had gone up eight points, and that month it had gone down. Beside it went
the dates of all the other period, so it read as the figure of all of it.

The donut already had the way: the source is asked for the whole, with the same calculation and fewer cuts.

## Decision

- **The title says what its source says of everything, against what it says of all of the other period.** It is the same
  figure a card says with the same filters.
- **It is asked for only when the rows do not give it, and only while the title says it.** A sum, a count, a lowest and a
  highest are read from the rows, compared or not. The type of a widget says which of its wholes its title needs, with the
  options and the fields it has (`says`): with the figure turned off, or with several lines at once, nothing is asked.
- **If the source could not say it, no figure goes in its place.** The chart is drawn all the same.
- **The last one is said when somebody chose it**, or when nobody can be asked, because the rows come from a dataset as they
  are or are only some of all. It goes with its date, and against its own day of the other period: 52 weeks before the 31st
  of December is the 1st of January, and it says so.
- **Over names, a rate says what it is in all.** It was left out. With a goal the bars go on saying how many get there, which
  is what was asked of them.
- **Over dates, the line of a two-measure chart says its figure of all the period, like its bars.** It said its last day.

## Options that were left out

- Leaving the last value with its date in sight. It is true, and nobody reads a title that way: a day against a holiday is not
  what a month was.
- Averaging the days. A day with ten visits would weigh as much as one with a thousand.
- Asking for the whole always, as for the parts of something (ADR 0404). A page of sums would ask one thing more for each chart.

## Consequences

- A curve of a rate over a model asks its source one thing more, two if it is compared; the saved copies answer it. Over a
  dataset it goes in the same read.
- A page published before shows another figure in that title. What it showed was not what the month was.
- A sum is still compared row by row: a day that sold before and has no row now is not in the figure of before. A card says it
  whole. It is the case ADR 0404 left open for the ranking.
- An agent is not given the wholes, as before.
