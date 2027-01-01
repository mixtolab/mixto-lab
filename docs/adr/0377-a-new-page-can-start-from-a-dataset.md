# 0377. A new page can start from a dataset

Date: 2026-12-31. Status: proposed (issue #135).

## What was happening

A new page started empty. Whoever did not know which chart suits their data had to add it piece by
piece, choosing each type by its name.

## Decision

The form of a new page offers to start from a published dataset. It shows up to four pieces, each
ticked, and the page is created with the ticked ones, as the gallery would have added them:

| Piece                | Category of the type | What it needs from the dataset (ADR 0326) |
| -------------------- | -------------------- | ----------------------------------------- |
| Figures              | `indicators`         | a declared measure                        |
| Trend and comparison | `series`             | a measure, and a date or else a category  |
| Breakdown            | `composition`        | a measure and a category                  |
| Detail               | `tables`             | columns                                   |

- No type is named. A type takes part by the category and the slots it declares, with the columns the
  gallery would start with. For figures and detail, the type that takes several columns goes first;
  otherwise the first of the registry. The person can change it for another of the same category.
- The series is drawn by a date if there is one. The breakdown is left out when it would split by the
  same column as the series.
- Nothing is invented: a piece whose columns the dataset does not give is not shown, and without any
  the page is created blank.
- A parameter the dataset requires is asked once, in the form.
- The page is created as a draft. Nothing is published.

## What was left out

- Drawing the proposal before the page exists: the routes that draw a document belong to a page. It is
  seen in the editor, as soon as it is created.
- Starting from a data model.
- Filters, such as a date range: they are added from the gallery.
