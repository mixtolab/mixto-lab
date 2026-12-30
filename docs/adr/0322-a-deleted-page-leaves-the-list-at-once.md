# 0322. A deleted page leaves the list at once

Date: 2026-12-30. Status: proposed, not reviewed. It changes one point of
[ADR 0252](0252-renaming-and-duplicating-pages.md).

## Context

After deleting a page, the notice stayed open to offer "Deshacer", and the list was only read again on closing it. Behind
the notice the row was still there, as if nothing had been deleted: whoever used it thought that the button did not work.

## Decision

- **The notice and the row leave together**, once the page is deleted. Nothing else has to be pressed.
- **Undoing is restoring.** The page is right there under the list, in "Borradas", with its button. There is no longer a
  "Deshacer" inside the notice: it was a second way of doing the same thing, and the one that kept the row in sight.

The question before deleting does not change.
