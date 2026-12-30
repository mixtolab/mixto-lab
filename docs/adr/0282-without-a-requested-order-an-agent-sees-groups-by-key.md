# 0282. Without a requested order, an agent sees groups by key

Phase and task: -

Date: 2026-12-28. Status: proposed, not reviewed. Changes an assumption of
[ADR 0271](0271-what-an-agent-receives-from-the-data.md).

## Context

With "Solo cifras resumidas", an agent receives groups and figures, never rows. If it asked for no order, the groups
came out as the dataset query delivered them. If whoever wrote it ordered by a value, that order was
visible: grouping by zone without asking for any figure of the amount, the zones came out ordered by their amount, and that way one
knew between which ones the only amount of a zone fell, which as a figure is not delivered. ADR 0271 left it
accepted, save for a half fix: the group with a null figure went at the end.

## Decision

- **With a minimum of rows (`ShapeMinimum`) and without `sort`, the shape engine orders the groups by their keys,
  from smallest to largest**, the same as when it breaks a tie in a requested order: null at the end and text with the language of the
  workspace. It is the same as asking for that order. The cap cuts over that order.
- **The source does the same** when the groups do not fit (ADR 0226): it does not ask for the arrival order and orders by
  the keys that it orders the same as the engine. From the first text key on, it delivers all the tied ones and
  the engine finishes. If the first key is text and the groups do not fit, it answers that it cannot
  (`order_not_in_source`), as with a requested order by text.
- **The half fix is removed.** Ordered by the keys, the group with a null figure no longer says anything by
  its place, so there is no need to take it to the end. The source query stops marking it (`w`), and the source
  engine does not accept a minimum with arrival order: it would be a mistake of the caller.
- Without a minimum nothing changes: a page, or an agent that receives rows, still sees the groups as the
  query delivers them.

## What is assumed, and what happens if it fails

- **The keys can be seen**: they are the ones that come out in the answer. Ordering them says nothing new.
- **An agent that wanted the order of the query** has to ask for it with `sort`. What it loses is just what
  could give away the value.
- **Grouping by a text, without order and with more groups than fit**, stops being answered in the source.
  Before, the first to arrive came out. It is answered by asking for an order by a figure or by filtering. It fails closed.

## Tests

- Shape engine: three workspaces that are equal except for where the only value of a group falls give the same answer, and
  the cap takes those with the smallest key even if the rows arrive the other way round.
- Postgres, with the dataset query ordered by the value: three twins give the same, with a cap and without it,
  grouping by number and text or only by text, whether the engine summarizes or the source does.
- MySQL and MariaDB: the random shapes with a minimum still give the same as the engine, or say they cannot.

## Alternatives ruled out

- **Leaving it accepted**, as ADR 0271 said. It is a leak that is closed at no cost to whoever asks well.
- **Ordering by a number that does not depend on the data**, like a fixed random order. It would change between
  installations and does not serve whoever reads the answer.
- **Continuing to take to the end the group with a null figure, besides ordering by the keys.** It hides nothing
  more and forces the source to repeat the mark.
