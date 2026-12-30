# 0313. The speed of a page is measured on a reference page

Phase and task: The team, 30-Dec

- State: accepted
- Date: 2026-12-30
- Changes: nothing. It uses the way of measuring of 0124 and the weight of 0166.

## Context

A page has three speed targets: opening in under 1.5 s with its data in a copy or in the cache, changing a filter in under
300 ms, and an initial load of the viewer under 200 kB compressed. Only the third one had a check. The other two had been
measured in parts: the engine alone, the cached response alone, a page with five made-up widgets
([#27](https://github.com/mixtolab/mixto-lab/issues/27)).

## Decision

### One page, for checking and for measuring

`apps/web/e2e/reference-page.ts` publishes a page of **twelve widgets of eleven types** over three datasets of the
reference data ([test data](../test-data.md)): 89,120 lines of sales, 10,213 of visits by store and day and 684 months of budget. The
rows of the first one are close to the 100,000 per query of the small size. A picker changes the chain, and eleven of the
twelve widgets depend on it.

The same page is used twice, so what is measured is what is checked:

- **The walk** `reference-page.spec.ts` checks the figures. It compares each group of each widget, whole and with each of the
  three chains, read from the source and from a saved copy, with the same grouping done by Postgres over the generated
  tables. The totals are also compared with the ones the generator announces.
- **The script** `measure:page` says how long it takes. It stops if the page shows a failure, if a figure is not that of the
  source, or if the rows do not come from where they should: a fast wrong page is not a fast page. It checks nothing about the
  clock (0124). To repeat it: `pnpm build && pnpm --filter @mixto/web measure:page`, with `FLOWS_ADMIN_DATABASE_URL`.

### What each figure counts

- **Opening**: from asking for the address until the last of the twelve widgets is drawn, in the browser. On a first visit,
  with nothing kept in the browser, and on coming back.
- **Filtering**: from the click on an option until the last of the eleven widgets that change is drawn.
- The entrance animation (0305) is not counted: the figure is already there, and it can be read.
- The window is tall enough for the twelve to be in sight, because the viewer only draws what is near. On a normal screen
  there is less to draw, so it is the hard case.
- One instance with the factory values of the small size, its Postgres on the same machine, one person.
- The figure is the median of the 95th percentiles of three rounds. Each round goes through the three ways of getting the rows
  (a copy, the cache, the source), so a busy moment of the machine does not fall on only one.

## What was measured

M4 Pro with 24 GB, built app, 3 rounds of 10 repetitions, load under half the cores all the time. In milliseconds: the figure that
counts is the median of the p95 of the rounds, with the usual one (the median) beside it.

| Rows from                | Opening, first visit | Opening, coming back | Filter, a chain | Filter, back to all |
| ------------------------ | -------------------- | -------------------- | --------------- | ------------------- |
| **Target**               | **1,500**            | **1,500**            | **300**         | **300**             |
| A saved copy             | 962 (937)            | 935 (915)            | **600** (526)   | **640** (606)       |
| The cache                | 691 (669)            | 690 (670)            | 277 (256)       | **355** (333)       |
| Straight from the source | 1,493 (1,464)        | 1,485 (1,454)        | 1,122 (586)     | 1,203 (1,155)       |

- **Opening meets the target**, with a copy and with the cache.
- **The filter does not.** With a copy it takes twice the target; with the cache it meets it on choosing a chain and misses it on going
  back to all of them. The source has no target: it depends on the database of each one.
- **The initial load meets it by 1.3 kB**: 198.7 kB of 200, as the walk of the weight printed it in the review of this same code. It was
  169.3 kB when the check was written (0166). The reference page downloads 618.8 kB in all, with the code of its twelve widgets and the
  chart library.
- **The figures are those of the source**: the whole page in the three ways, and each chain from the source and from a copy.

## Where the time of a filter goes

Measured with temporary marks inside the app, over the same page, on choosing a chain. The browser puts some 30 ms: from the click to
the request, and drawing. The rest is the server, almost all of it for the 89,120 lines of sales:

| Stage, in milliseconds                                         | A copy | The cache |
| -------------------------------------------------------------- | ------ | --------- |
| Checking who asks, and preparing the query                     | 11     | 8         |
| Reading the rows                                               | 336    | 53        |
| Weighing them, to know whether they fit in memory              | 20     | 26        |
| Turning them into the table by columns that goes to the thread | 58     | 58        |
| Grouping the nine widgets of sales                             | 69     | 73        |
| **Grouping them without a filter**                             | 157    | 154       |

Of the 336 ms of reading: 140 are Postgres and its driver, 65 turning text into values, 30 checking each row and 90 weighing each
row as JSON.

**The cause: each change of a filter reads the same 89,120 rows again.** They have not changed; only the chain has. With a copy, reading
and preparing them takes six times what grouping them takes, to end in a few groups per widget.

### What would meet it

It is not decided here. [ADR 0315](0315-a-saved-copy-calculates-the-shapes.md) chose the first way, and says what it measured. Two ways, with what was measured outside the app:

1. **The copy groups, and only the groups travel.** The nine groupings, one after another in Postgres, take 79 ms with a chain and 88 ms
   without it. The app already knows how to do it with the same figures (0226), but it only does it when the rows do not fit. The rows
   would stop entering the app, 57.6 MiB of them, which is what is missing in
   [#15](https://github.com/mixtolab/mixto-lab/issues/15). What each query of the app adds to those times is not measured.
2. **The table by columns is kept between requests.** It weighs 5.4 MiB. It would leave only the grouping, and it also holds for the
   cache. The first opening would be the same as today.

Speeding up the stages one by one is not enough: without weighing the rows at all, some 400 ms would be left.

## Limits

- One person. Ten at once, the target of the small size, were not measured with this page.
- The browser, the app and Postgres run on the same machine: the network is not in the figures.
- The medium size (1,000,000 rows per query) was not measured.
- The memory of the app reached 1,041 MiB in the last run, and 1,295 in another one. It was not run with the 1,152 MiB of the small size
  as a cap: with 24 GB free to use, Node cleans when it wants.
- Opening waits some 340 ms before asking for the data, and sometimes 60. It looks like the 300 ms that React keeps a waiting shape on
  screen, but it was not proved.
- It has to be repeated when drill down, maps and the other new widgets arrive, as the issue asks.
