# 0352. A widget is moved and resized on the drawn page

Date: 2026-12-31. Status: accepted; one point changed by
[ADR 0454](0454-an-arrow-closes-the-space-before-it-goes-past.md): one step up closes the space first.

## Context

A page could only be rearranged by writing its document
([#58](https://github.com/mixtolab/mixto-lab/issues/58)). The document keeps one box per widget and
screen size on a grid of twelve columns, rows that hold nothing close by themselves, and two widgets
of the same grid cannot cross unless they are never seen together.

## Decision

The chosen widget has two handles: one moves it and one resizes it. Each is a button, so it is
dragged with the pointer or pushed with the arrow keys, one cell at a time.

- What the widget lands on goes below it, and what rested on it comes up. A widget that nothing
  pushes and that lost nothing under it stays where it was.
- One step up or down goes past the next widget, however tall it is or however far.
- Two widgets that already shared a box may still share it.
- The screen size on the screen is the one that changes: the computer one, or the phone one when the
  preview is narrow. The preview never shows the tablet one, so it follows the computer one while the
  two are the same in that grid, and is left alone when somebody wrote it apart.
- A drag is written on letting go, so it is one step to undo. Meanwhile the widget follows the
  pointer, and Escape lets go of it.
- A widget stays in its grid: moving it into or out of a section is not part of this.

The change goes through the history of the editor
([ADR 0329](0329-a-chart-is-configured-on-the-page.md)), so it is undone with the inverse of its
operations.

## Consequences

The arrangement is calculated in the browser over the written document; the server check stays the
one that decides. The published page does not download any of it.
