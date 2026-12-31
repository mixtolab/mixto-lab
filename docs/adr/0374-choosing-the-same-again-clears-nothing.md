# 0374. Choosing again what is already chosen clears nothing

Date: 2026-12-31. Status: accepted.

## What was happening

A parent control declares `clear_variables` on its child in the same event, so that the child does not
keep a value that is no longer in its list ([ADR 0195](0195-controls-events-and-navigation-with-context.md),
point 3). A control also emits its event when the option already chosen is chosen again. Then the parent
did not move, its list was the same, and the child lost its value anyway.

## Decision

When every value an event writes is what its variable already has, its `clear_variables` returns
nothing to the page value. A variable the event both writes and clears is still cleared: the document
asks for it by name.

Unchanged: an event that writes nothing (the active filters), one in which something moves (also a cell
taken out by repeating it) and one that opens a page.

The viewer and the controls now agree on when two values are the same: the order of the keys of a
value does not count, that of a list does.
