# 0252. Renaming, duplicating and deleting a page

Phase and task: F2 37

Date: 27-Dec-2026. Status: in force. Proposal chosen by the coordination, not by the team.

## Context

A page could be created, edited and published, but not renamed or moved to another folder, nor
copied (task 37, proposed). The name lives in the page row and the title read
on the page, in the document of each version.

## Decision

- **Renaming** (`PATCH` of the page, permission `page.edit`) changes name and folder. The short
  address does not change: links and bookmarks keep working.
- **The title follows the name only if they were equal.** In that case a new version is saved, unpublished,
  with the same check and the same permissions as on saving. What is published does not change and the
  screen says so. A title written apart is left as it is.
- **What is changed is what was seen.** The request carries the starting name and folder; if the page already
  has others, it is rejected with `stale_page`, changes nothing and the screen shows how it was left.
- **Duplicating** creates another page with the last saved one, unpublished, through the same routes as reading
  and creating: there is no new route and the permissions are those of creating. If the address is taken, it is
  tried with `-2`, `-3` and so on up to 50.
- It is noted in the audit as `page.renamed`; the copy, as `page.created`.

- **Deleting** (`DELETE` of the page, permission `page.edit`) asks to confirm and marks the row with
  `deleted_at`: it removes nothing. From that moment the page does not open, gives no data, does not let
  whoever only saw it run its datasets and does not appear in lists, destinations or usages. A test goes through
  all its routes, also those that are added.
- **Restoring** leaves it as it was again, with versions and publication. "Deshacer" is offered on
  deleting (changed by [ADR 0322](0322-a-deleted-page-leaves-the-list-at-once.md): the row leaves at once) and it stays
  in "Borradas", under the list, for whoever edits. If the published version declares
  datasets, it asks to be able to read them, as on publishing (ADR 0183, point 3).
- **The address is unique among the non-deleted ones.** A deleted one leaves it free; if on restoring it is already
  taken, it comes back with `-2`.

## Consequences

No saved document changes. The database adds `page.deleted_at` and the unique index of the
address becomes partial. Every new read of the `page` table has to leave out the
deleted ones. The copy does not take the version history or what is published. While a page is
deleted it does not hold on to its datasets or rules: they can be deleted, and on restoring it one sees the warning of what
is missing. Links from other pages to it stop working while it is deleted. There is no
definitive deletion. Exporting and importing pages are still undecided.
