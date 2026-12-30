# 0245. If the session cannot be deleted, the person did not sign out

Phase and task: Fix

Date: 2026-12-27. Status: built and reviewed. Fix (maintenance). Touches
sensitive paths: `apps/web/src/server/auth/` (`session-lifecycle.ts`, `service.ts`, `paths.ts`) and
`apps/web/src/app/api/auth/sign-out/route.ts`.

## The problem

The sign-in library catches the error of its deletion on signing out: it expires the cookie and answers that
they signed out. With the database unable to delete (down, read-only), the person saw the sign-in
screen and the row of their session was still alive: whoever had a copy of the cookie could use it
when the database came back. [ADR 0122](0122-security-log.md) already avoided noting that sign-out
as done, but the person did not find out.

## Decision

- **The app deletes the row before the library**, in a previous step of `/sign-out`. If the deletion
  fails, the error comes out whole: there is no answer from the library and therefore the
  cookie is not expired.
- **The person sees that they did not sign out** (proposal): the route redirects to `/sign-out-failed`, which says that
  the session is still open in this browser and lets one try again. `Clear-Site-Data` is not
  sent.
- **The cookie is kept on purpose.** Deleting it only from the browser would leave the session alive and
  with no way to close it from there.
- **The screen is drawn with the database down:** the language of that route does not read the session.
- `auth.sign_out_failed` stays in the log, without the token.

## What is assumed, and what happens if it fails

- **That a deletion that answers well deleted.** If the database answers yes and afterwards loses the
  change, the session revives: it is the same promise as any other write.
- **That the sign-in screen is not needed.** While the database is down one cannot sign out or
  use the app. On a shared machine the person has to try again, or delete the
  browser cookies, which closes that browser but not the session in the database.

## What it does not cover

Closing the other sessions from the account or from administration already deletes rows along another path, and
there an error of the database reaches the screen as an error.
