# 0289. The model picks the summary table by itself, and reads datasets that read from others

Phase and task: F5a · 7

Date: 2026-12-28. Status: proposed. Rest of task 7 of F5a. Follows ADR
[0272](0272-models-read-the-saved-copies.md) (the model reads copies) and
[0275](0275-datasets-that-read-from-others.md) (chained datasets and `summaryOf`). The choices here were made by
Claude with the recommended value; none is an approval by the team.

## Context

Task 4 of F4 let one declare that a dataset summarizes another: by which columns it groups (a date, besides, cut by
day, week, month, quarter, year or hour) and which count each column carries (sum, smallest, largest, count). What was missing was for the
model to use it without anyone asking, and for a model to be able to have as a table a dataset that reads from others.

The condition of the plan: "it uses the summary only if it answers the query and is up to date; the answer says which one it used". What
cannot happen: a figure different from the one the detail gives, a stale summary passing for current, or someone
seeing through the summary or through a chain rows they would not see in the detail.

## Decision

**1. A chained dataset is one more table, and is read only from its copy.** Its query runs in the store with its own
credential (ADR 0275, point 3), and the engine does not have it: it reads its copy, like the others in the place of the copies. Without
a valid copy, it answers `needs_saved_copy` and names it. Whoever sees all its sources whole sees it whole
(`sourcesSight`); for whoever does not, the table arrives **closed**: it counts as a policy that lets no row through, and
the measure comes out as `restricted`. The chained dataset's own policy applies besides, as always.

**2. The server offers a summary only if it is up to date by construction,** with no time windows. It is offered when:

- it is a chained dataset that reads only from the detail, and its `summaryOf` names that detail;
- it has a valid copy, and that copy came out of the copy of the detail that the model is going to read now
  (`dataset_copy.inputs` is exactly that copy). If the detail is refreshed, the summary falls behind and stops being
  offered until it is refreshed;
- whoever asks sees the detail whole, and the summary's own policy takes nothing away from them;
- it has fewer rows than the copy of the detail.

**3. The engine uses it per statement group, only if it gives the same.** For each group of measures over a table:

- the table is of the rows kind and there is no comparison with another period;
- each measure is computed with these calculations: the sum of sums, the sum of counts, the smallest of the smallest, the average as sum
  over count. A distinct count only over a column by which the summary groups as is, or from another table. No
  currency conversion or formulas. An exact sum comes out of an exact sum;
- each breakdown and each filter over a column of the detail fits: a column grouped as is serves for everything; a cut date
  serves for levels that are built from its periods (the month builds quarters and years if the year splits the same) in the
  same zone, and for filters that fall on period edges. The keys of the relationships, validity and the calendar
  need the column as is;
- among those that fit, the one with fewer rows; on a tie, by its identifier.

If something does not fit halfway through building the statement, it is built with the detail before running anything.

**4. The answer says which one it used:** `summaries: [{ id, name, tables }]`. Whoever cannot open the summary gets
the figure and the table, with the name and the identifier empty.

**5. Using it asks for no permission on the summary.** It only brings data of the detail that whoever asks already sees whole, and the
database enforces it with the summary's credential (ADR 0275).

## Where it lives

- `packages/query/src/model/summary.ts` decides whether a summary answers; `source.ts` reads it in place of the detail;
  `fact-query.ts` builds the calculations and goes back to the detail if it does not fit.
- `packages/query/src/model/fact.ts`: a closed table limits like a policy with no rows.
- `apps/web/src/server/model-query.ts` builds the places of the chained ones and the summaries that are offered;
  `data-models.ts` and `model-datasets.ts` accept datasets without a connection.
- There is no migration. The model's contract does not change; the route's answer adds `summaries`.

## Assumptions, and what happens if they fail

- **The `summaryOf` declaration tells the truth.** If someone declares a sum that is not one, the model gives that figure wrong.
  Nothing is lost or corrupted: the figure comes out of the query written by whoever declared. **Proposal:** checking it
  on refresh, adding up the detail by the same groups, is left for another task. (Done in ADR 0307.)
- **The summary and the detail are computed in the same store.** If one day the summary is somewhere else, it is not offered:
  the engine requires it to be where the question goes.

## Limits that are accepted

- Distinct counts and what does not add up come out of the detail (the plan asks for it).
- With a date and time of the detail cut by day, the check of whether the column brings instants or local dates
  is made just the same on the detail, so that the message is the same with a summary and without it.
- A summary over another summary is not used: it has to read directly from the detail.

## Alternatives ruled out

- **Up to date by time window** (the summary is valid if it is newer than the detail by less than N minutes): it depends on a window
  and on two refreshes not crossing.
- **Asking for permission on the summary:** it would leave without the fast figure whoever sees all the detail and has no reason to see the
  summary; it protects nothing that the detail does not already protect.
