# 0011. Audit: a row on each change and a screen to see it

Phase and task: F0 · 10

Date: 2026-11-17. Status: accepted. Task 10 of F0.

## Decision

- **The row is written with the change, in the same transaction.** `recordAudit(tx, …)` (`@mixto/db`) is
  called inside the transaction of each service of task 9. If the change is rolled back, so is the row;
  if the change is committed, so is the row. There is no path where one happens without the other, and
  the screen cannot forget it because the screen is not what writes it.
- **It is written in the service, not in the server action.** The screen's actions are just one way in;
  the service is what changes data. A future task that calls the service from elsewhere (the agent, a
  scheduled task) writes its row just the same.
- **Closed list of actions** (`AUDIT_ACTIONS` in `@mixto/core`), with its text in both languages. Each
  task that adds a change adds its action there. Names never change, because old rows keep them.
- **Before and after, only of what changed.** Space settings record only the fields that changed.
  Changing a role to the same role, or saving settings without touching anything, leaves no row.
  Removing someone leaves the before and an empty after. Member rows carry the email of the affected
  person, so it is clear who a row is about without cross-referencing identifiers. When an invitation is
  accepted, `alreadyMember` says whether the person was already there (and their role did not change).
- **Never a secret.** `recordAudit` passes before and after through `redact` of `@mixto/core`, the same
  filter as the log. Also, invitations save email and role, never the token or its hash.
- **Who the author is.** The person who made the change. On accepting an invitation it is whoever
  accepted (their account may have been created in that same step). If that person is later deleted,
  the row remains with an empty author (migration `0003`) and the screen says so.
- **Only those with `audit.view` can see it** (owner and administrator). Others get the no-permission
  notice; the tab does not even appear.
- **Screen.** `/w/[slug]/settings/audit`: a list from newest to oldest, with filters by action and by
  person; the before and after are shown when a row is opened. Times are shown in the space's time zone.
  It is paginated 50 at a time, with a cursor.
- **Ordering and cursor by identifier.** UUID v7 values increase with time, so ordering by `id` gives
  the write order and the cursor is exact. With microsecond timestamps, rows get lost or repeated at
  page boundaries.

## Proposals (not asked for in the plan)

- **The network address (`ip`) stays empty for now.** Task 5 only records it when the installation says
  which header it comes from (`CLIENT_IP_HEADER`); otherwise anyone can fake it. Filling it requires the
  same chain of trust. It is left for task 16, or sooner if the team asks.
- **No date filter yet.** The query already supports it (`from`, `to`); still to decide is the time zone
  in which the dates typed into the filter are read.
- **Removing someone does not record the sessions it closed.** It is implicit in the action.

## Pending for other tasks

- Tasks that introduce new changes (password recovery of task 5, secrets of 11, agent, connectors) must
  call `recordAudit` inside their transaction and add their action.
- The contract for audit retention and export is not in the F0 plan.
