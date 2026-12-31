# 0009. First startup and closed sign-up

Phase and task: F0 · 6

Date: 2026-11-17. Status: accepted. Task 6 of F0.

## Decision

- **`/setup` exists only while the database has no users.** Once there is at least one account, the page
  and its action return 404, like any address that does not exist. There is no open sign-up: after the
  first startup, the only way in is by invitation (task 9).
- **Everything in one transaction.** `createFirstOwner` (`apps/web/src/server/setup.ts`) creates the
  account with its password, the space, the owner membership and the default theme. If something fails,
  nothing is left half done.
- **Two first startups at once leave one.** The transaction takes a Postgres advisory lock
  (`pg_advisory_xact_lock`) before checking for users. The second one waits, sees that there is already
  one and returns 404. Its lock number differs from the migrations'. (Since [ADR
0054](0054-migrations-take-turns.md) migrations no longer use a number; this lock stays, and the
  possibility that a store query could take it remains open: see ADR 0033. [ADR
0067](0067-first-start-takes-turns.md) closed it: the turn is a lock on a table only the app names,
  not a number.)
- **The form asks for what the space needs and invents nothing.** Name, address (`slug`, which is
  generated from the name and can be changed), time zone, language, currency and week start. The time
  zone and the week start are suggested from the browser; the currency has no default value. None of
  this is hard-coded, as the agnosticism rule requires.
- **The same rules on the screen and on the server.** `workspaceSettingsSchema`
  (`apps/web/src/lib/workspace-settings.ts`) validates with `Intl`: the time zone has to
  exist and the currency has to be in the engine's ISO list. The space's general settings
  (task 9) use the same schema.

## Proposals (not asked for in the plan)

- The currency is always chosen by hand: no single one works for every installation.
- The space's language is one of the app's languages (`es`, `en`). It is what people see if they have
  not chosen another.
- The root `/` leads to `/setup` when there are no users, to sign-in when there is no session and, with
  a session, to the person's first space. If the person has no spaces, they see a notice instead of an
  error.

## Adjustment in `@mixto/db`

- `ensureDefaultTheme` takes a `DatabaseExecutor`, so that it can seed the theme inside the first
  startup's transaction.
