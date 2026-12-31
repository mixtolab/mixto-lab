# 0298. Sharing a page copies its address

Phase and task: The team, 28-Dec

Date: 2026-12-28. Status: proposed. It is one of the five features of the approved sample.

## Context

The sample has «Share» next to «Edit page». The address of a published page already names every
filter, the ones at their default too (ADR 0178), and every published page is visible to every
member with `page.view`; there are no per-page permissions yet (F3, task 16).

## Decision

«Share» copies the address. Where the browser has no clipboard, it shows the address to be copied
by hand.

**Nobody sees more because of a shared address.** It carries no token, no rows and no permission.
It does carry the values of its filters, and one can be the name of a customer: whoever gets the
address reads them, with or without an account.

- Opening it asks for a session and `page.view` in that space.
- The data are asked with the permissions of whoever opens it, by row and by column. A filter in
  the address never widens them (`page-data.test.ts`: «una variable no ensancha el acceso por
  fila», «quien solo ve la página no pide con variables otra cosa que la que la página permite»,
  «una columna oculta no llega a quien no la ve»).
- A value in the address that the page does not allow is rejected and said on screen.

A relative range («this week») stays relative: the link shows the week of whoever opens it.

## Not decided

Links for people without an account, sending a page by mail or to a chat, and links that expire.
Each one gives access or sends data out, and needs its own decision.
