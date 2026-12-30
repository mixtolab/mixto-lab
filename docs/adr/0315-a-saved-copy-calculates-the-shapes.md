# 0315. A saved copy calculates the shapes, and its rows do not travel

Phase and task: The team, 30-Dec

- State: accepted
- Date: 2026-12-30
- Changes: 0226 (its point 1, only for saved copies), 0269 (its point 5 and what the history counts), 0309 and 0312 (a dataset
  read from a copy no longer waits for room for its rows). It answers the open question of 0313.

## Context

Changing a filter took twice its target ([0313](0313-the-speed-of-a-page-is-measured-on-a-reference-page.md)): each change
read the same 89,120 rows of the copy again, brought them into the app and grouped them there, to end in a few groups for each
widget. With ten people filtering at once, each filter took more than seven seconds.

The app already knew how to have the source group with the same figures (0226), but only did it when the rows did not fit under
the cap. And it did it with one query for each widget, each one on its own: with its permission, its choice of copy and its row
in the history. Over a source that is what there is. Over a copy it leaves a hole: if the dataset is refreshed between two
widgets, half of the page shows the old copy and the other half the new one.

## Options

1. **The copy groups and only the groups travel.**
2. **To keep the table by columns in memory between requests.** It also helps the cache, but each instance keeps its own, the first
   opening does not improve and the memory of the small size is what is scarce
   ([#15](https://github.com/mixtolab/mixto-lab/issues/15)).
3. **To speed up each stage of the reading.** Not enough: without weighing the rows at all, some 400 ms were left.

## Decision

Option 1, whatever the copy weighs. There is no threshold: grouping a small copy there was as fast as bringing it, or faster.

### One run for each dataset

`withSavedCopy` opens the copy once and lends it to whoever calculates the shapes. In that run there is one permission, one access
decision, one copy and one row in the history. So:

- **All the widgets of a dataset show the same copy**, also the figure and its comparison. If a refresh removes the copy halfway,
  everything starts again with the new one. Nothing from the previous one is delivered.
- **The history has one row for each dataset**, with the sum of what traveled. Before, it said how many rows the dataset had; now it
  says how many groups came out. If a widget was left without its figure because of a failure, the row says it failed and why.
- The access rules are those of always (0032): the rows someone is not entitled to do not enter any group, and a hidden column
  cannot be named.
- Up to four statements at a time for each dataset (`COPY_LANES`).
- If the dataset keeps its results in the cache, each grouping is kept on its own, under the key of the copy and of the permission.

### What the copy cannot calculate the same

Some things the source does not do the same as the shape engine: the smallest of a text, a range over text (the table of causes of
0226). Over a source that does not fit, the widget says so. Over a copy that does fit, **those widgets come from its rows**, read
once and in the same run. The figure is the same as before; it only takes what it took before.

If a widget shows the rows one by one, without grouping, filtering or limiting, they have to travel anyway: then all the widgets of
that dataset come from that single read.

### The first ones of a list

For "the ten that sell most", the source is asked first for all the groups, and only for the first ones if they do not fit. A copy is
asked for the first ones from the start (`cutsFirst`), when it orders them the same as the engine. Ordered by a text, all the groups
still come, and the engine decides.

## What does not change

- A dataset without a saved copy, or read from its source or its cache.
- A dataset that reads from others and is not saved itself (0275): grouping would repeat its query for each widget.
- What an agent asks for: each request opens its own run, with the output level of 0271.

## How it was checked

- The hard cases of 0226 (nulls, `NaN`, infinities, ties, the rest, formulas, row and column permissions, a minimum of rows) are now
  calculated three ways: over all the rows, in the source and in the copy. The three have to give the same, and the test fails if the
  rows of the copy traveled.
- A refresh before the first, the second or the third statement: all the widgets show the new copy.
- The figures of the reference page are those of Postgres over the generated tables, whole and with each chain.

## What was measured

The page and the way of measuring of 0313: M4 Pro with 24 GB, built app, everything from a saved copy, three rounds. In
milliseconds, the median of the p95 of the rounds.

| Page                               | Opening, first visit | Opening, coming back | Filter, a chain | Filter, back to all |
| ---------------------------------- | -------------------- | -------------------- | --------------- | ------------------- |
| **Target**                         | **1,500**            | **1,500**            | **300**         | **300**             |
| 89,120 lines, before (0313)        | 962                  | 935                  | 600             | 640                 |
| 89,120 lines, now                  | **549**              | **483**              | **145**         | **162**             |
| 980,320 lines, medium size, before | 2,619                | 2,632                | 2,356           | 2,359               |
| 980,320 lines, medium size, now    | **1,029**            | **975**              | 651             | 828                 |

- **The filter of the small size meets its target**, with half of the time to spare.
- **With almost a million rows the filter does not**: it goes down to a third. All that is left is the store adding up the rows.
  The row of before is a single round of six.
- **Ten people filtering at once**, 60 filters asked of the server without a browser: from a median of 7.4 s to 0.35 s, with a p95
  between 0.39 and 0.51 s. No widget was left without its figure.
- **Memory of the app**, the most after a round reading only copies: from 1,152 MiB, all that the small size has, to 193.
- With one statement at a time instead of four, a filter took twice as long (270 and 296 ms against 132 and 144, in the trial before
  this decision).

## Limits

- **The cache alone does not improve.** Without a saved copy, going back to all the chains still takes 355 ms, against 300.
- **A filter over a million rows misses the target.** Asking for all the groupings of a dataset in a single statement would read the
  rows once instead of nine times. It was not tried.
- A list grouped by something almost as fine as the row (each ticket) brings almost all the rows, once for each widget.
- What the copy cannot calculate the same takes what it took before.
- The browser, the app and the store run on the same machine. With the store on another one, each statement adds its trip, and four go
  at a time.
- A workspace shares the read connections of the store: half of `DATABASE_POOL_MAX`, five from the factory. More than ten people at once
  were not measured.
