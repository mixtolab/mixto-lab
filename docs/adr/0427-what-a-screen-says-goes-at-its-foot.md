# 0427. What a screen says on its own goes at its foot

Date: 2027-01-02. Status: accepted.

## Context

The editor of a page put its notices over the page. On saving, a box of 46 px said «Saved.», which the
bar already said with the number of the version. If a filter had been touched, another line offered
the way back to the values of the page. Between the two, the page went down 104 px while it was being
looked at. The same happened with what was written while it lacked something, with a filter that no
longer filters anything and, in the editor of a model, with every notice over its map.

They were also badly heard: a box that arrives with its text already in it is not announced by every
screen reader.

## Decision

- **What the bar already says is only heard.** Saved, published, added: the state of the bar changes,
  and a place that is always there tells it to a screen reader (`said` in `WorkbenchBar`).
- **Everything else goes at the foot of what is being looked at**, one line each: what failed, what was
  recovered, a version that was opened, what is missing, a filter without effect, the way back to the
  values of the page, a read that asks for permission. It takes its room from below: what scrolls gets
  shorter and nothing in it moves (`InFoot`, `FootNotice`).
- **What failed goes first** and stays until it is closed or tried again. It is read whole. With many
  lines the foot scrolls, and takes at most 40 % of the height.
- **On a phone it stays over the bar below**, or over the half sheet if one is open, and the page is
  scrolled under it up to its end.
- **The published page does the same** with what it says of its filters. Its way back to the values of
  the page was already in the bar (ADR 0421), and any page with something to change keeps that line from
  the first paint.
- **What a person opens with a button is not a notice**: the list of what publishing would change is
  still over the page.

## Options that were left out

- **A message floating over the page** that goes away on its own: it covers what is being edited, and
  a failure that leaves by itself is not read.
- **A place kept over the page**: 46 px lost all the time in a screen that lacks them.
- **Everything in the bar**: at 1100 px it has room for the name and the state, and a failure is two
  lines long.

## Consequences

- With the page scrolled to its end, closing a line gives its room back and what is seen goes down by
  that line.
- The editor of data still puts its notices over the table: they hold whole forms (going back to a
  version, confirming a date) and have to be looked at one by one.
