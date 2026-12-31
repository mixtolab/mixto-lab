# 0309. The datasets of a page wait their turn

Phase and task: The team, 29-Dec

- State: accepted
- Date: 2026-12-29
- Changes: 0175 (the total deadline, and what happens to a request that does not fit) and 0183 (point 5)

## Context

On a small installation, a page with several large datasets always left widgets without a figure, with `rate_limited`,
even with a single person looking. Reproduced with invented data (100,000 rows of 4 columns per dataset, the factory values
of the small size). There are three causes, and in all of them the page competes against itself:

1. **Room for the rows.** The group of threads lets in up to `SHAPE_ROWS_MB` of rows (96 MiB in the small size) and rejects at
   once what does not fit. The page asks for up to 6 datasets at a time: with 6 large ones, between 1 and 3 were rejected on
   each view; with 3 in a saved copy, one was rejected in 5 of 9 views.
2. **The thread.** A request waits 15 s for its first turn. With one thread, the third dataset of the page waited for the
   shapes of the other two and ran out of time: 24 of 36 widgets without a figure.
3. **The total deadline.** The 60 s of a request ran from its arrival, so they were also spent waiting for the others of the
   same page.

The rejection has a reason that still holds (ADR 0175, fourth round): the rows are already in the memory of the process, and
waiting with them in hand frees nothing.

## Options

1. **To raise `SHAPE_ROWS_MB`.** It moves the limit and takes memory the small machine does not have.
2. **To let the page ask for one dataset at a time.** It never competes with itself, but every page becomes slower, also those
   that fit whole.
3. **To wait with the rows in memory.** Up to 6 results of up to 90 MiB each waiting: the small size does not have that room.
4. **To pause the reading of the source until there is room.** It keeps a connection of the source open during the wait, and two
   half-read results can block each other.
5. **To release the rows, wait for room, and bring them again with that room reserved.**

## Decision

Option 5, and the page also learns what each dataset weighs so that it is rarely needed.

### Waiting for room

- The first time a request brings its rows without asking: what they weigh is not known until they are here. If they do not fit,
  it **releases them**, waits for room for that weight, and brings them again (`ShapeRunner.inTurn`). The room is reserved
  before asking for them, so the second time they fit.
- They come from the saved copy if the dataset has one. If not, the source answers once more.
- Nothing waits with rows in memory, so what the process uses does not go up. A test checks that they are released.
- Every shape goes through there: pages, comparisons, what the source calculates when the rows do not fit under the cap (ADR 0226)
  and what an agent reads.

### Who goes first

- The person with less weight in progress; if they tie, the one who has gone longest without getting in; and among those of one
  person, the one that arrived first. One person's page does not go whole before another's.
- One that fits passes ahead of one that does not, until that one has waited 5 s: from then on the room that is freed is for
  it. Whoever waits behind their own work holds nobody back.

### How long

- **Waiting behind one's own work does not run out**, neither for room nor for the thread: that work has its own deadline. Whoever
  leaves the page cuts everything.
- Behind other people, up to 60 s for room and, as before, 15 s for the thread. Then it is `rate_limited`, as before.
- The 60 s of a request count from its first turn.

### What a dataset weighs

- The group remembers what the last 500 heavy results weighed (an eighth of the room or more), by dataset and parameters. The
  page does not ask at once for those that would not fit together, and a light one goes ahead of them.
- It is a hint: if it is wrong, or on the first view after starting, it works all the same and the source answers once more.

### What does not change

- The caps, and one result that would not fit even alone: `shape_too_heavy`, and the other widgets come out.
- Saving or publishing a page (ADR 0177) is still answered at once if there is no room.
- In a comparison, the figure waits its turn and the rows of the other period make nobody wait: they still go as surplus (ADR
  0264). If they do not fit, the source summarizes both periods (ADR 0312). Where it cannot (a formula with `COMPARED` or
  `CHANGE`, a list that does not group, a source that does not group), the widget says that it could not be compared, as before.

## Measured

Page of so many datasets of 100,000 rows with a total each, small size, a single person, four views in a row, three rounds
alternating the old and the new code. The time is until the last figure, from the second view on, in the two rounds with the
machine quiet; the memory is that of the three:

| Page                   | Figures, before | Figures, now | Last figure, before | Last figure, now  | Peak memory, before | Peak memory, now |
| ---------------------- | --------------- | ------------ | ------------------- | ----------------- | ------------------- | ---------------- |
| 3 datasets, no copy    | 3 of 3          | 3 of 3       | 942 to 971 ms       | 957 to 1,005 ms   | +271 to 345 MiB     | +272 to 372 MiB  |
| 3 datasets, saved copy | 2 or 3 of 3     | 3 of 3       | 122 to 155 ms       | 134 to 161 ms     | +243 to 259 MiB     | +215 to 250 MiB  |
| 6 datasets, no copy    | 3 to 5 of 6     | 6 of 6       | 1,846 to 1,905 ms   | 1,940 to 1,971 ms | +482 to 508 MiB     | +380 to 451 MiB  |

On the first view, with 6 datasets and no copy, the source answered 8 to 10 queries instead of 6 and the page took 2.5 to
3.2 s. From the second on, 6 queries.

Three datasets with 12 heavy shapes each, on one thread: before, 12 of 36 widgets in 27 s; now, all 36 in 21 s (one
run of each).

Three totals compared with the month before, with 60,000 rows for each period, in four views in a row: before, one or two of the
three were left without their comparison from the second view on; now all of them come out, with one or two more queries in
those views (one round).

## Consequences

- A page with a lot of heavy work takes as long as that work takes, and shows each figure as soon as it is ready.
- A heavy dataset without a saved copy can ask the source twice on the first view of each instance. With a copy, it does not.
- While a request brings its rows again, its room is reserved and nobody else uses it. With a slow source, others that do not
  fit in what is left wait for it.
- What a shape uses in memory per byte does not go down here (ADR 0189, «For the tasks that follow»). That is what would let the
  small size have more at once.
- Each instance has its own group, its own line and its own memory of what each dataset weighs.
