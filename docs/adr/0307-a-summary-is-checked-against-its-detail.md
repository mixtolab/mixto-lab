# 0307. A summary is checked against its detail

Phase and task: The team, 29-Dec

- State: accepted
- Date: 2026-12-29
- Completes: ADR 0289 (its «Proposal»). Changes the document `saved-copy-inputs` of ADR 0275.

## Context

A model answers from a summary when its declaration says it gives the same as the detail (ADR 0289).
Nobody looked at whether that was true. On publishing only names and types were compared, so a column declared as a
sum that brings the largest value was accepted. Reproduced with invented data: the model showed 2,292.22 where the
detail gives 35,419.89, without any warning. The same happens with a date cut in another zone or with another
fiscal year, with a filter that leaves rows out, and with rows that are repeated.

## Options

1. **To read the query and prove it adds up what it declares.** A query is free text in the dialect of the source: it
   covers the simple ones and gives a false calm in the rest.
2. **To check a few groups at random.** It is cheap, and the subset left out is exactly what it does not see.
3. **To compare the whole copy with the whole detail on each refresh.** It costs about as much as computing the
   summary again.
4. **To compare on each question.** The summary exists so as not to read the detail.

## Decision

Option 3, always, inside the refresh.

- **What is compared.** The copy that has just been written, before anyone sees it, against the exact copy of the detail it
  came out of. Both are grouped by the declared columns and looked at both ways: a group only one has, or a figure
  that is not the same, is a difference. The summary is grouped too because that is how the engine reads it: it can bring
  finer rows than it declares.
- **If they do not give the same,** the refresh fails with `summary_mismatch`, like any other failure: the previous
  copy stays, the dataset shows why, and the model answers from the detail.
- **If it cannot be said** (a declaration the engine never uses, or dates in more than 40,000 periods), the copy is saved,
  because it is good for whoever reads it, and it is not offered to a model. A warning is left in the log.
- **Only a checked copy is offered.** `saved-copy-inputs` goes to version 2 with `summaryChecked`. A copy made
  before has `false`: the model answers from the detail until it is refreshed. There is no migration.
- **Dates are cut as the engine cuts them,** with its same functions and not with the zone rules of the
  database. At a midnight that repeats they do not give the same day.
- **Limits.** Each statement has the deadline of the refresh, and cancelling the refresh stops it in the server. It runs in
  a read-only transaction and without locks: whoever reads the previous copy does not wait.

### Sums of floating point columns

**They are never answered from a summary**, nor their averages. Adding the same numbers in another order gives
another figure in the last digits, so the summary and the detail would not agree even when well made. A tolerance would
have to be chosen by someone: a wide one hides a real difference, and a narrow one fails for no reason on a sum that
cancels out. Their smallest, their largest and their count are exact and are answered. Whoever wants the sum of
such a column from a summary can turn it into a decimal in the query of the detail.

## Where it lives

- `packages/query/src/model/summary-check.ts` builds the comparison; `summary.ts` shares how a declaration is read.
- `packages/platform/src/materialization`: a load accepts a `check`, which sees what was loaded before the swap.
- `apps/web/src/server/summary-check.ts` joins the two; `saved-datasets.ts` runs it and `model-query.ts` only
  offers what was checked.
- `apps/web/src/lib/dataset-client.ts`: the text of `summary_mismatch`, and of nine other failures of a dataset that
  reads from others, existed and never reached the screen. A test now asks that no text is left without its key.

## Cost

Over a detail of 2 million invented rows, three times each, on a laptop:

| Summary                                  | Groups | Computing it  | Checking it   |
| ---------------------------------------- | ------ | ------------- | ------------- |
| By day (a date) and store                | 8,761  | 165 to 168 ms | 140 to 156 ms |
| By day (an instant, in a zone) and store | 17,521 | 1.0 to 1.2 s  | 0.9 to 1.0 s  |

A refresh does, then, about twice the work of its query in the database. Questions pay nothing.

## Limits that are accepted

- After updating, a model reads the detail until each summary is refreshed.
- The failure says that they do not match, not in which column: the screen only keeps the reason. The columns are in the
  answer of the refresh.
- A summary whose detail was refreshed in the meantime is still behind, as before, and is not used.
