# 0273. Column classes are marked in the dataset page

Phase and task: F4 · 38

Date: 2026-12-27. Status: proposed. Task 38 of F4, which comes out of tasks 17 and 18 and is brought forward. It uses
[ADR 0032](0032-data-access-contract.md) (the data access contract, approved by the team), which does not change.

## Context

Since F1 a column can be normal, sensitive or hidden: the class is saved per dataset and the engine applies it to whoever
reads. What was missing was where to mark it. There was no route or screen: only by writing in the database. Task 13 of F2b
opens the door to external agents, and what an agent receives of a column depends on that mark. Whoever
administers an installation has to be able to mark its columns before connecting one.

## Decision

1. **One route, `/api/w/[slug]/datasets/[datasetId]/access`.** It asks for `data_access.manage` and nothing else: the class is decided
   by whoever administers access, not by whoever edits the query. `GET` returns the tab's data: the saved classes, the columns
   the published version saved, whether the connection already has some policy and which other published datasets of that
   connection still have none. It brings no value of the data. `PATCH` changes the classes.
2. **Two changes at once do not step on each other.** The data brings a fingerprint of the saved policy, and the change says which one it saw.
   If another person saved in between, it answers 409 (`stale_access`) and writes nothing. With "the last one wins", whoever
   saves with an old list would remove the mark from a column that someone else just marked, and a sensitive piece of data would be left
   in view without anyone deciding it.
3. **The row policies are not touched.** The change of classes reads them inside the same transaction, with the lock
   of the dataset, and leaves them as they are. The fingerprint includes them: a change of rows also expires old data.
4. **The screen is a tab of the dataset page, "Acceso".** Only whoever has `data_access.manage` sees it. It lists
   the columns of the published version, which is the one the pages read, and each one has its class. It adds those that are only
   in the draft of whoever looks, those that have a saved class and are no longer there, and lets one add one by its name.
5. **It warns before saving, in two cases.**
   - The first protection of a connection, as ADR 0032 asked: from then on free SQL over it and publishing,
     moving or deleting its datasets is left to whoever sees all that is protected. It says whether whoever saves will still be able
     and names the other published datasets of the connection that still have no policy. That list goes by pages and can be
     read whole.
   - A column that cannot be confirmed that the published version brings with that name. If it does not bring it, that version
     stops delivering data to everyone (ADR 0032, rule 6).
6. **The access tables still have a single door.** The query of the datasets without a policy lives in
   `server/data-access.ts`; the route file (`server/data-access-api.ts`) only builds the tab's data.
7. **No migration.** The tables are those of F1.
8. **What is chosen without saving is carried by the editor, not the tab.** The editor keeps the last data read, what was
   chosen and whether there is a save on its way. Changing tabs, or running taking one to Results, does not lose it.
   While something is pending the "Acceso" tab says so, whichever tab is being looked at, and so does the header, next
   to the state of the draft and apart from it, because the classes are saved in their tab. Leaving the page asks
   first, with the same warning the draft already uses. On going back to the tab the data is read again
   and what was chosen is shown on top. A save still on its way on leaving the tab finishes all the same, and in the
   meantime one cannot choose or save again. A read of the data that left before a save
   finished does not step on the data that save leaves: it may have left the server before the save got in.

## What is assumed, and what happens if it fails

- **The warning of the first protection is decided with the data the screen read.** If between reading and saving another
  person put or removed the only policy of the connection, the warning may be superfluous or missing. The save gets in all the same, because
  the fingerprint belongs to the dataset and not to the connection. Nothing is lost or corrupted: the data that comes back brings the real state
  of the connection and the screen always shows it, with or without a previous warning. Closing it would ask for a lock per
  connection on every policy change, which crosses with the locks of publishing and moving a dataset. It is not done for a
  warning.
- **What the screen says about a save is seen by whoever stays on the tab.** If the person left before it
  finished and the save failed, on coming back they do not find the why: they find what was chosen still unsaved, with the
  tab warning it, and on saving again the screen tells them. If the save never answers, the tab stays
  in "Guardando…" until the page is reloaded, and leaving asks first. The server writes the whole change or nothing.
- **The columns "of the published version" are those that version saved on being measured.** The engine applies the policy on
  each run over what the source delivers. If the source changed, the class may not fit: the engine delivers
  nothing, never the column unprotected.

## What remains open

- **A column that the source delivers without a name cannot be protected.** The dataset saves it with a name of its own
  (`column_3`) and the policy looks for that of the source, which is empty and cannot be named. The same happens with a name of
  more than 300 characters. The screen marks those rows and warns before saving; marking them fails closed (there is a test).
  Today it is fixed with an alias in the query. The underlying fix is for the engine to name the columns the same as the
  dataset before applying the policy: it changes contract 0032, so it is the team's.
- **Who can unmark.** `data_access.manage` is enough, as in ADR 0032 ("it is the permission to decide who sees
  what"). Today that permission and that of seeing sensitive data go together in the two roles that have them. With custom roles
  (F4, task 16) they can be separated: that task decides whether unmarking a sensitive column also asks to be able to see it.
- **What was not brought forward.** User attributes, row policies and "view as another user" (task 17); partial
  masks and the permission to export (task 18).
- **The screen does not say what an agent receives.** ADR 0271 (F2b, task 6) sets it, which is not in main yet.
  Whichever gets in second adds that sentence to the explanation of each class.

## For the tasks that follow

- **F4, task 17.** The row policies go in the same tab. `PATCH` today accepts only `columns` and rejects
  any other field; the task decides whether to widen it or use another route. `setDatasetAccess` still replaces the whole
  policy and asks for no fingerprint: if the rows screen uses it, it has to ask for it. The review of this PR left a
  proposal, undecided: today unmarking does not ask to confirm and the first protection does, and unmarking is what leaves
  data in view.
- **F4, task 16 (custom roles).** The tab lives in the dataset editor, which asks to be able to edit it. A role that
  administers access without editing queries goes through the routes, but does not reach the tab by screen: the task decides
  where it gets in. The review of this PR noted it.
- **F2b, task 13.** The screen that connects an agent can link to this tab.
- **F4, task 19 (access review).** `listOpenDatasets` already gives, per connection, the published datasets without a policy.
