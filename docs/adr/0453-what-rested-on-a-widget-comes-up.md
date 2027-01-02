# 0453. What rested on a widget comes up, whatever way it goes

Date: 2027-01-02. Status: accepted. It completes moving and resizing a widget
([ADR 0352](0352-a-widget-is-moved-and-resized-on-the-drawn-page.md)) and taking one out
([ADR 0436](0436-a-page-is-put-in-order-on-the-screen.md)).

## Context

A widget that was taken out of a page left its gap: what was under it stayed where it was. It was not the only way to
leave one. Moving a widget to one side, making it narrower, sending it to a tab and making it lower from the
panel with a taller one beside it left it too. Each of them worked out the rest of the grid on its own, and only
moving up or down and making it lower with the handle brought anything up. Moving one down also lost the space that somebody had left
between two groups.

## Decision

One rule, in one place (`arrange.ts`), for every way a widget leaves a place or takes less of it: with the handle, from the
panel, to another place, out of the page, and a container that goes and leaves what it held.

- **What rested on it comes up to its place**, as far as the next one over it.
- **What also rests on another stays.** A table under three charts does not move when one of the three goes.
- **The space somebody left stays.** If there was space over the one that goes, or under it, what comes up keeps the widest
  of the two with what is now over it. At the top of the page there is nothing to keep apart from, so it goes to the top.
- **A space that is only the line of a taller one beside it is not one somebody left.** Nobody put it there.
- **No size changes, and nothing goes down.**
- **It is the same on the three screens**, and it is one step to undo with the change that caused it.

## Options that were left out

- Making the ones beside it wider. It is the way back from what adding a widget does when it splits a line in equal parts. But the
  document does not say which widths somebody chose, and a chart would change its size because another one went.
- Leaving the gap when the widget under it is in line with others. Three charts in line under three figures: if the figure in
  the middle goes, its chart comes up and is not in line with the other two. It was considered to keep the line, and it
  brings the gap back in every page of two columns, which are the most.
- Closing every space of the page. It is the simplest, and it erases what somebody put in order.

## Consequences

- A chart that comes up alone is put back in line by hand, or the change is undone.
- What is in a tab or in a section comes up in it, not out of it.
