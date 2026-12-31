# 0264. A figure says how much it changed, against what and how it is coming

Phase and task: -

Date: 2026-12-27. Status: proposed. It closes what ADR 0183 left open for the widgets of a
page.

## Context

The indicators, the line chart and the table showed the figure alone. The page could already
declare `data.compare`, but the result of that comparison did not reach any widget and it could not be
chosen on adding it.

## Decision

- **Who computes it**: the server, with the same compared query of the API (ADR 0162). Each
  widget receives its comparison in `WidgetResult.comparison`: for each row of its own, the value with which each
  field is compared, or that it failed. A failure is written on the widget; a 100% or a made-up
  figure is never shown.
- **Only that value travels**: the change of each cell and the points that are only in the other period
  are not delivered, because nobody shows them. With them, 95,000 rows and 27 measures were 270 MB for the
  browser; without them, about 47 MB (without comparing, 24 MB).
- **Where it is computed**: in the shape thread (ADR 0175), not in the process thread. The entry of the
  comparison only asks for the rows and plans; the thread shapes and aligns. Measured with 95,000 rows per
  period and 27 measures, the process is left unattended 0.02 s, the same as without comparing.
- **Comparing never takes away a figure**: the rows of the current period weigh on the size cap as
  always. Those of the other period go as surplus (`WorkerPool.spare`): they get in only if they fit, they do not count
  to reject anyone, not even their owner, and they are the first to be dropped when another request needs the
  place. If the comparison kills the thread, the shape is requested again without comparing. In all cases
  the figure arrives and the widget says it could not be compared.
- **Against what**: the widget says the dates of the other period and, if the current one has not ended yet, that
  it is still running. The other period is not trimmed (ADR 0162), so without saying it a part would read as
  a fall. The label of the compared line says what it is really against (previous period, previous
  year, another measure). A loose stretch or an own calendar are named by their dates, and with the
  dates off it says "(comparación)". In lines, without the compared line there is no notice of dates:
  there would be nothing compared in view.
- **Nothing is forced**: each presentation decision of the comparison is an option of the widget,
  with an initial value. Rule of the team (27-Dec): whoever builds the page decides it.
  - `judgeOpenPeriod` (initial: no): marking "better" or "worse" even if the period has not closed.
    Off, the change goes in grey, because days are missing and an even sale would look bad.
  - `showComparedValue` (initial: yes): saying the value it is compared with.
  - `showPeriods` (initial: yes): saying the dates and whether the period is running.
  - `showCompared` (lines, initial: yes): drawing the line of the comparison.
  - `goodWhen` per indicator or column and `accent` per sparkline.
- **How it is chosen**: on adding a widget that compares, the gallery offers the previous period (initial
  value), the previous year or nothing, and below the options that the type asks to ask for (`askOnAdd` in
  its contract: `compare` and `trend`, with the path of each option). The gallery names none:
  it takes each control from the schema (yes or no, or a closed list) and their names from `optionLabels` and
  `valueLabels`. Those of a list (`lista.*.clave`) are asked once for each chosen measure.
  The document only writes what was changed. The registry rejects a type that asks to ask for something that
  cannot be (`unaskable_option`).
  - Assumption: the elements of that list go in the order of the fields of the first slot of the type,
    as in the indicators and the table. A type that does not meet it would see the setting on another element; no
    data is lost.
  - Changing an already placed widget is done today in the page's code. The panel is task 5 of F3.
- **Indicators** (version 3): the change against the other period and the sparkline of each one.
- **Lines** (version 2): soft area by default and the line of the previous period, muted and without
  points, with the color of its series.
- **Table** (version 4): a bar on the first measure without a requested shape, the change next to each
  compared figure and the total when there are groups.
- **Saved pages do not change in looks**: the conversion leaves the bar and the area off in
  what already existed. The new things start on only in what is added. The exception is the line of the
  sparkline, which goes from grey to the accent color.

## Limits

_Note of 2026-12-29:_ [ADR 0312](0312-a-comparison-is-calculated-like-the-figure.md) closes the first, the second and the fourth: a page can ask for the
same point of the period, the source calculates the comparison when the rows do not fit, and the calendar of a rule is read
through the page. The widget also says why it could not be compared.

- With the period running it is compared against the other whole period. Cutting it "to the same day", as
  an option of whoever builds the page, is another pending item.
- Comparing needs the rows of the period to fit under the installation's cap
  (`QUERY_MAX_ROWS`). If they do not fit, the figure is computed in the source as always and the widget says
  it could not be compared.
- With the metrics of a model (ADR 0246) it is not compared yet.
- With an own calendar rule, whoever only views the page does not receive the comparison: the calendar
  dataset is not among those the published version declares. The figure arrives all the same.
- The line of the previous period only has points where there is a current value, and the table does not list what
  only existed before: the engine computes it (`comparisonOnly`) and it does not reach the page.
- With many rows or many requests at once, a comparison may be left without room even if its figure
  comes out. Which one is left without it depends on the order of arrival.
- The total does not say its change: the comparison is row by row.
- The total appears only with groups. Without them there is no way of knowing which columns can be added up.
- The bar goes on a single column. The others are chosen in each column's settings.
