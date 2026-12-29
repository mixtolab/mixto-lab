# 0009. First startup and closed sign-up

Date: 2026-11-17. Status: accepted. Task 6 of F0.

## Decision

- **`/setup` exists only while the database has no users.** With at least one account, the
  page and its action answer 404, the same as an address that does not exist. There is no open
  sign-up: after the first startup, one only gets in by invitation (task 9).
- **Everything in one transaction.** `createFirstOwner` (`apps/web/src/server/setup.ts`) creates the
  account with its password, the space, the owner membership and the default theme. If
  something fails, nothing is left half done.
- **Two first startups at once leave one.** The transaction takes a Postgres advisory
  lock (`pg_advisory_xact_lock`) before looking whether there are users. The second waits, sees that
  there already is one and answers 404. Its number is different from the migrations' lock. (Since
  [ADR 0054](0054-migrations-take-turns.md) migrations no longer use a number; this
  lock stays, and it remains open that a query of the store can take it: see ADR 0033.
  [ADR 0067](0067-first-start-takes-turns.md) closed it: the turn is a lock on a
  table only the app names, not a number.)
- **The form asks for what the space needs and invents nothing.** Name, address
  (`slug`, which is built by itself from the name and can be changed), time zone, language, currency and
  week start. The time zone and the week start are proposed from the browser; the
  currency has no default value. None of this is written in the code, as the
  agnosticism rule asks.
- **The same rules on the screen and on the server.** `workspaceSettingsSchema`
  (`apps/web/src/lib/workspace-settings.ts`) validates with `Intl`: the time zone has to
  exist and the currency has to be in the engine's ISO list. The space's general settings
  (task 9) use the same schema.

## Proposals (not asked for in the plan)

- The currency is always chosen by hand: there is none that works for any installation.
- The space's language is one of those the app has (`es`, `en`). It is the language seen by whoever
  did not choose another.
- The root `/` leads to `/setup` without users, to sign in without a session and, with a session, to the person's
  first space. If the person has no spaces, they see a notice instead of an error.

## Adjustment in `@mixto/db`

- `ensureDefaultTheme` receives a `DatabaseExecutor`, to be able to seed the theme inside the
  first startup's transaction.
