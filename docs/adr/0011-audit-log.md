# 0011. Audit: a row on each change and a screen to see it

Date: 2026-11-17. Status: accepted. Task 10 of F0.

## Decision

- **The row is written with the change, in the same transaction.** `recordAudit(tx, …)`
  (`@mixto/db`) is called inside the transaction of each service of task 9. If the change
  is undone, so is the row; if the change stays, the row stays. There is no path where one happens
  without the other, and the screen cannot forget it because it is not the one that writes it.
- **It is written in the service, not in the server action.** The screen's actions are
  one more door; the service is what changes data. A future task that calls the service
  from elsewhere (the agent, a scheduled task) leaves its row all the same.
- **Closed list of actions** (`AUDIT_ACTIONS` in `@mixto/core`), with its text in both
  languages. Each task that adds a change adds its action there. The names are not changed: the
  old rows keep them.
- **Before and after, only of what changed.** The space's settings save only the
  fields that changed. Changing a role to the same role, or saving settings without touching anything, leaves no
  row. Removing someone leaves the before and an empty after. Member rows carry the
  email of the affected person, so it can be read who it is about without crossing identifiers. On
  accepting an invitation, `alreadyMember` says whether the person was already there (and their role did not change).
- **Never a secret.** `recordAudit` passes before and after through `redact` of `@mixto/core`, the
  same filter as the log. Besides, invitations save email and role, never the token or its
  hash.
- **Who the author is.** The person who made the change. On accepting an invitation it is whoever
  accepted (their account may have been created in that same step). If that person is later deleted,
  the row remains with an empty author (migration `0003`) and the screen says so.
- **Only whoever has `audit.view` sees it** (owner and administrator). The others get the
  no-permission notice; the tab does not even appear.
- **Screen.** `/w/[slug]/settings/audit`: a list from newest to oldest, with filters
  by action and by person, and the before and after in view on opening each row. Times are
  shown in the space's time zone. It pages 50 at a time with a cursor.
- **Order and cursor by the identifier.** UUID v7 grow with time, so ordering
  by `id` gives the write order and the cursor is exact. With microsecond dates rows are
  lost or repeated at the page's edge.

## Proposals (not asked for in the plan)

- **The network address (`ip`) stays empty for now.** Task 5 only notes it when the
  installation says which header it comes from (`CLIENT_IP_HEADER`); without that anyone can
  make it up. To fill it one has to go through the same path of trust. It is left for
  task 16 or earlier if the team asks.
- **No filter by dates yet.** The query already admits it (`from`, `to`); it remains to decide in
  which zone the dates written in the filter are read.
- **Removing someone does not note the sessions it closed.** It is implicit in the action.

## Pending for other tasks

- The tasks that add changes (password recovery of task 5, secrets of 11,
  agent, connectors) must call `recordAudit` inside their transaction and add their action.
- The contract of retention and export of the audit is not in F0's plan.
