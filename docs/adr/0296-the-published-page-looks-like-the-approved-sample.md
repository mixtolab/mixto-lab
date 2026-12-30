# 0296. The published page looks like the approved sample

Phase and task: The team, 28-Dec

Date: 2026-12-28. Status: proposed.

## Context

A sample of the published page was approved on 2026-12-26. ADR 0292 brought the
filters close to it. Side by side, the rest of the page still differed: tabs inside a card, no line
saying which period and how fresh, figures of one size and no goal, a green and orange line chart
starting at zero, a table with no marks, a numbered list without shares, and six places in the
phone's bottom bar.

## Decision

- **Containers have no card.** A tabs or section widget is drawn over the page, so its content is
  not a card inside a card. The selected tab is underlined in the text color.
- **Under the title, the period and the age of the data.** The period is shown only when the page
  has exactly one date range. The time is the oldest of the figures on screen, and nothing is said
  while any of them is loading or unknown. Every answer with data now carries `asOf`.
- **A change says «better» or «worse» in sight only when the arrow would mislead** (up is bad, or
  down is good). Otherwise the word stays for screen readers. This narrows ADR 0184 and 0264.
- **Sparklines are gray, with the last step in the accent.**
- **KPI row, version 4**: the first figure is larger and can carry a goal. Rows made before stay as
  they were.
- **Line chart, version 3**: a series can be solid, muted or a goal line; each line can end with its
  value; the axis no longer has to start at zero. Charts made before keep the zero axis and no
  end values.
- **Table, version 5**: a text can carry a square with its letter or initials, and column names
  carry the icon of what they hold. Tables made before keep their names without icons.
- **Ranking list, version 2**: each entry says its share and the list its total, only when adding is
  true (sums and counts, every row in hand, nothing negative). Lists made before say neither.
- **The phone's bottom bar has four places**: home, pages, data and more.
- **A filter still loading is a shape the size of its control**, with the words for screen readers.
- **Filter bar**: a new container, under «controls», that draws the filters inside it in one line, in
  the order of their positions, rows first; on a narrow screen the line slides sideways. A filter
  added from the gallery to a page that has one goes inside it. Pages made before do not change.
- **The value at the end of a line** takes the room its text measures, up to 3/10 of the chart. A
  longer one is not written: half a figure reads as another figure.

## Consequences

- Everything a page author sets (goal, line styles, marks, status colors) is page configuration.
  Nothing about a company, a sector, a language or a currency is fixed.
- The sample also shows five new functions (analyst panel, sharing, favorites, comparing with the
  previous year, asking). They are not part of this decision.
