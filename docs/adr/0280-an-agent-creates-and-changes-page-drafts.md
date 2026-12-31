# 0280. An agent creates and changes page drafts

Phase and task: F2b t7

Date: 28-Dec-2026. Status: proposed, not reviewed.

## Context

The door for agents (ADR 0258) today only discovers and queries. Task 7 of F2b asks that an agent
create and modify pages, always as a draft. The change language already exists (ADR 0257) and left
said how this task uses it: `{ base, operations }`, saving through the same door as the versions
route and a parity test.

## Decision

Three new tools, each in its folder of `server/agent-tools/`:

- **`validate_page`** (read, `page.edit`): checks a document without saving it and says what prevents
  publishing it. With `page`, it checks it as a version of that page.
- **`create_page`** (writes draft, `page.edit`): creates the page with the document as its first
  version. Without `slug`, the address comes from the name and, if another page already uses it, one with a
  number is tried (up to 20 times): a repeated name is not an error of the agent. With `slug` given and taken,
  it is rejected with `slug_taken`.
- **`change_page`** (writes draft, `page.edit`): receives `page`, `base` (the version number that
  the agent read) and `operations`. It applies `applyPageChange` over the last version and saves with
  `savePageVersion`, the same service as the app's route, with its permissions and its check.

Rules:

1. **Drafts only.** Saving is adding an unpublished version. No tool publishes,
   deletes, renames or moves between folders.
2. **A conflict loses nothing.** If the last version is not `base`, nothing is saved and the
   answer is `conflict / stale_page` with the number of the last one. If someone saves between the
   read and the lock, the service rejects it with the same reason. Of two changes at once over the
   same base one gets in.
3. **The change goes in whole or does not go in.** An invalid change is answered as `invalid_change`, with
   each problem and the path `/operations/<n>/…` of the operation that failed.
4. **The answer carries the inverse** when it fits (up to 50,000 bytes): sending it as a change with a
   new `base` undoes. If it does not fit it goes `null`; the page can always be read again.
5. **The permissions are the person's.** The tools check nothing of their own: the service
   resolves the person's role in the database, the same as for the app.
6. **Pending from parity (ADR 0257, point 8).** A `dataset.add` of a dataset that the requester cannot
   read is rejected in the service (`query.edit`), but today no factory role has `page.edit` without
   `query.edit` and the service resolves the role in the database: the test cannot be built until
   custom roles arrive (F4). `pages.test.ts` covers it; this task does not close it.
7. **A foreign or nonexistent dataset is declared** as in the app: it is saved and the answer says it
   cannot be published, with its path.
8. **The `operations` input goes as an open value** with its description in the schema, and the
   check is made by `applyPageChange`. The frozen schema of ADR 0257 (`oneOf` with sixteen branches)
   was not tried with all the model providers; the contract is the function, not the drawing.

## What is assumed, and what happens if it fails

- **That `base` is the number of the last version.** If not, it is rejected without saving.
- **That the check by the thread group may have no room.** It is the behavior of saving: the
  version stays saved and `check` says it cannot be published (`review_incomplete`).
- **That if the write is cut halfway the agent does not know whether it got in.** It goes through the warning of
  `runTool` ("read the page before repeating"), and repeating with the same `base` is rejected as
  `stale_page` if it already got in: it is not duplicated.

## Tests

`agent-door/draft-pages.test.ts`: fixed script (check, create, change, undo), simple and
simultaneous conflict, invalid change, parity with the service and permissions. The contract suite of each
tool. Cases in `leaks.test.ts`. Its harness (`testing/world.ts`) counts as a draft the page's
record and its audit note, and keeps watching that nothing is published or deleted.
