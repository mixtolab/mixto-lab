# 0341. The dataset editor holds what is typed in its tabs

Date: 2026-12-30. Status: accepted.

## What was happening

The tabs of the dataset editor are mounted only while they are open. Cache, Saved copy and Details
kept what was typed inside themselves, so changing tab, or running (which opens Results), threw it
away, and leaving the page did not ask. Access already did not lose it: its draft lives in the editor.

## Decision

The same for the other three. The editor holds what was typed in each form and marks its tab, and
leaving asks with the question of the query draft.

- Only the fields that were typed are kept; the rest follow what the server says.
- A tab has something unsaved when saving would send something else than what is stored. A space that
  saving drops, or a field the chosen option does not use, is nothing to lose. A value that is not
  valid yet is.
- After a save, what was sent stops being a draft; what was typed while it was on its way stays.

`apps/web/src/lib/tab-draft.ts` holds the rule and `use-tab-draft.ts` is what a form uses.

## Left out

The prewarm switch and the buttons that refresh or invalidate act at once: there is nothing to keep.
The Access tab keeps its own draft, which counts column classes and not the fields of a form.
