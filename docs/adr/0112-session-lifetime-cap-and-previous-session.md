# 0112. Sessions: maximum lifetime, cap per account, and the previous one closes on signing in again

Date: 2026-11-22. Status: accepted, reviewed. Fix (N4, SA-12 and SA-13 of the
[control list](../security/checklist.md)), with the note: on changing the
password, the session that changes it gets a new token. It touches sensitive paths:
`apps/web/src/server/auth/` (`session-lifecycle.ts` and `request-cookies.ts`, new; `auth.ts`,
`start-session.ts`, `service.ts`, `account.ts`, `index.ts` and the tests `account.test.ts`,
`oidc.test.ts` and `password-storage.test.ts`; the review added `password-reset.ts`). It also touches, outside there, the hourly cleanup
(`packages/platform/src/jobs/builtin.ts`), the configuration (`packages/core/src/config.ts`) and the
account screen (`apps/web/src/app/account/`). What is marked as a proposal was not asked for.

## What was happening

1. **Endless sessions.** A session expired after 7 days without use and was renewed at most once a
   day. There was no maximum lifetime: a stolen cookie used once a week lasted forever.
2. **No cap.** An account could have as many sessions open as it wanted.
3. **The previous session stayed alive.** On signing in a new session was created and the
   cookie changed, but the session that cookie brought stayed in the table and was valid until it expired.
4. Since another change, changing the password closed the other sessions, but the one changing it kept
   the same token.

## Decision

### 1. Every session is born pending and the app makes it current

The library writes the row of the new session on its own, outside any transaction of the
app. If it were born current, between writing it and looking after the cap the account would have one too many, and a
sign-in cut at that instant would leave it that way. That is why:

- **It is born pending:** with expiry in 1970 (`SESSION_PENDING_EXPIRES_AT_MS`, in
  `packages/core/src/config.ts`). The library does not accept an expired session, so a pending one opens
  nothing.
- **Activation** (`activateSession`, in `session-lifecycle.ts`) makes it current in a
  transaction, after the library wrote it and before it answers: it sets the
  expiry the library would have set and looks after the cap (point 4). If the session is no longer there
  (something else closed it in that instant, like a password change), the sign-in does not count: the
  password one answers "wrong credentials", and the one that does not ask for it returns no cookie (point 2).
- All this is a plugin of the library (`sessionLifecycle`, hooked in `auth.ts`): so every
  path that opens or reads a session complies, without each screen having to remember.

### 2. On signing in again, the cookie's session stops being valid (SA-12)

Just before writing the new session, the one the request's cookie names is deleted, whether of the
same account or another. Only if the cookie has a good signature: an invented cookie closes nothing.
It happens when the library has already checked who is signing in: a sign-in that fails (wrong password,
attempt limit) does not touch the previous session.

It holds for all paths that open a session: signing in with the password, signing in without it
(`startSession`: the account just created on accepting an invitation or on first start, and the
return from the identity provider) and confirming the link with the provider, which signs in with the
password.

**Proposal:** if while a session without a password is being born something else closes the person's,
`startSession` returns no cookie and does not throw: it is as if it had been opened and closed on the spot. The
invitation, the first start and the provider's return go on as always and the person arrives at
the sign-in screen. Without this, those three paths would answer a 500 error in that case. The
review checked that, in the app, the library's plugin for the framework still leaves in the
browser the cookie of that session: the session no longer exists, so it opens nothing, and the following
page load removes it (minor 1).

### 3. Changing the password gives a new token to the session that changes it

In the same transaction as the change (`replacePassword`, ADR 0060), after closing the others, the
session that asked for the change receives another token, with the same shape as those of the library. Its opening
time does not change: the maximum lifetime keeps counting from when one signed in. With the change committed, the
cookie with the new token is set by the library, signed, through a route only the server can
call (`sessionCookie`, in `start-session.ts`; proposal).

- If setting the cookie fails, the change is made and it is noted (without the token); the session stays in the
  database with its new token, but nobody has its cookie: one has to sign in again, now with the
  new password. The previous token does not become valid again in any case.
- **It changes a promise of ADR 0060:** "none of this returns a session's token". The new
  token leaves `account.ts`, but only towards whoever sets the cookie (`issueSessionCookie`); it never goes
  in the result, in the audit or in the log.
- **The screen drawn after the change reads the new cookie.** After an action, Next
  (16.4.6, `synchronizeMutableCookies`) brings `cookies()` up to date with what the action wrote, but
  not the request header, which still brought the previous cookie. `getSession` (`index.ts`)
  builds the `cookie` header with `cookies()` (`request-cookies.ts`, which re-encodes each
  value as when setting it). Without this, after changing the password the person landed on the sign-in
  screen.

### 4. Maximum lifetime: 720 hours since signing in, even with daily use

- **Factory value: 720 hours (30 days)**, configurable with `SESSION_MAX_AGE_HOURS` (from 1 to
  8760). Why 30 days: until F6, Mixto Lab signs in with a single factor (email and password, or the
  provider). For that level (AAL1), NIST SP 800-63B asks to authenticate again at least once every
  30 days, whether used or not. The ASVS (V7.3.2) asks for a decided and written maximum lifetime; this is Mixto
  Lab's. The 7 days without use and the daily renewal stay as they were.
- **It is checked on each read of the session.** Every read goes through the same route of the library
  (`/get-session`): the proxy's, which renews on each page (`refreshSession`), and the server's
  (`getSession`, used by pages, actions and routes). Before that read the cookie's session is deleted
  if it was opened the maximum lifetime ago or more; the library answers that there is no session
  and removes the cookie. The account's list of sessions does not show those past the maximum
  lifetime either.
- **Who decides and with which time: the database, with its own, at both ends** (it changed in the
  review). The opening time (`created_at`) is set by the database when the session becomes current
  (`activateSession`), and the database compares it with its own time (`tooOld`): on reading, on listing and on
  counting for the cap. The recent sign-in of SA-15 looks at the same column, so the database also
  decides it (`signedInRecently`, in `account.ts`). The clock of an app instance lengthens or
  shortens nobody's maximum lifetime. Expiry for lack of use (the 7 days) is still
  written and checked by the library with the app's time, as since ADR 0007.

### 5. Cap of sessions per account: 10, and past it the one used longest ago is closed

- **Factory value: 10**, configurable with `SESSION_MAX_PER_ACCOUNT` (from 1 to 1000). Why a
  cap: SA-13 asks for a written policy of simultaneous sessions, and without a cap each sign-in adds a
  row that lives until it expires. Why 10: a person uses two to four computers or browsers; ten
  leaves room for several profiles without the account's list becoming unreadable.
- **On passing the cap the sign-in is not rejected: the one used longest ago is closed** (that of
  oldest renewal; with equal renewal, the one opened longest ago). Rejecting would leave the
  person out because of sessions they no longer use, and whoever had their password could fill the cap to
  leave them out. Closing the oldest gives that person the same they already have with the password:
  to sign in and, from their account, close the others.
- **Sign-ins of the same account go one at a time, by turn, and do not exceed the cap** (changed in the
  review). Activation first takes the account's turn: its person row, with a lock
  (`for no key update`). Then it takes all the account's sessions, in the order of their
  identifier, like everyone who closes sessions (ADR 0060), and reads them again. A session
  only becomes current with its account's turn in hand, so whoever holds the turn sees all
  the current ones; those born meanwhile are pending and their activation waits for the turn. There
  is nothing to retry.
- **The order of the locks is always the person and then their sessions.** The others that take
  sessions do not touch the person's row (closing one's own, changing the password, closing those
  of a member) or touch it before: `completePasswordReset` marked the email as verified
  after closing the sessions, and the review moved it before. Writing a new session or
  an audit row looks at the person's row (through the foreign key) without colliding with the turn.
- **Why this way and not another.** A loose database lock (`pg_advisory_*`) cannot be
  used in the product (ADR 0067). A turn on a table of its own, like that of the first start,
  would queue all sign-ins of all accounts and would ask for a migration. Taking only the
  sessions and starting over if a current one not taken appeared, which is what there was before the
  review, failed with many sign-ins at once (see "Changes from the review").
- **Closings by cap go to the log and not to the audit** (`auth.sessions_evicted`, with the
  person, how many were closed and the cap; without tokens). The audit keeps what someone does in a
  space; closing a session by cap is a consequence of the person's own sign-in, which belongs to
  no space, and the person sees it in their list of sessions. A new audit action,
  besides, touches `packages/core/src/audit.ts`. It was decided with the orchestrator on 22-Nov-2026.

### 6. The hourly cleanup does not delete a pending one that can be of use

The cleanup deleted every expired session, and a pending one is expired from birth: a sign-in that
coincided with the cleanup ended up rejected. Now the cleanup leaves pending ones for a year
(`RETENTION.pendingSessionsMs`, the longest maximum lifetime that can be configured). A pending one
left over (a sign-in cut between writing the row and activating it) opens nothing while it waits.

It is assumed that no sign-in takes a year between writing its row and activating it: both things happen
within the same request. If it happened, activation does not find its row and the sign-in is rejected,
without losing anything. (Before the review the ADR said that a pending one of more than a year would open
nothing even if activated, because the read would delete it as old. That no longer holds: the opening time
is set by the database on activating, point 4.)

### 7. What is configured

`SESSION_MAX_AGE_HOURS` and `SESSION_MAX_PER_ACCOUNT`, in `apps/web/.env.example` and in the table of
`docs/installation.md`. Lowering the maximum lifetime applies from the next read of each session; lowering the
cap, from the next sign-in of each account (it does not immediately close those already past the new one).

## What is assumed and what happens if it fails

- **The database's time is a single one.** The maximum lifetime and the recent sign-in compare it only with
  itself, so they do not depend on the clock of the app's instances. If the database server's clock
  jumped backwards, the sessions opened before the jump would live that much longer.
- **Expiry for lack of use does depend on the app's clock** (the library decides it, ADR
  0007): an instance with a lagging clock accepts an unused session as much longer as it lags,
  and never beyond the maximum lifetime. Nothing is lost or corrupted.
- **Next brings `cookies()` up to date after an action.** Verified in 16.4.6. If a future
  version stopped doing it, the account walk goes red (the person would land on the sign-in
  screen after changing the password; the change is still made).
- **A request in flight with the previous cookie, while the password is being changed** (another tab
  loading a page), receives from the library a "remove the cookie" that can arrive after the
  new cookie and overwrite it. The person signs in again.
- **"Used longest ago" is measured by day:** renewal, which is what is looked at, happens at most
  once a day.

## How it is tested

- `session-lifecycle.test.ts`: the maximum lifetime on reading and on renewing (even if it was used yesterday), one
  day earlier it goes on, it is configured, the account's list; the cookie's session on signing in with the
  same account, with another, without a password, with a failed sign-in and with a bad signature; the cap
  (closes the one used longest ago, does not count expired or old ones, the factory one, it is per account);
  a pending one opens nothing; the session closed before becoming current, with and without a password; the
  sign-in that arrives while another is activating (lock taking is done in two steps with the other
  sign-in in between: it waits its turn); four sign-ins at once; the password link used
  while the account signs in; a current one that activation does not have taken; the app's clock
  lagging and ahead; the opening time set by the database; and the cleanup with pending ones.
- `session-cap-processes.test.ts`: two Node processes, each an app with its pool, sign in at
  once with the same account. The test holds one of the account's sessions and releases it when the
  database shows both waiting: they always coincide, not by clock luck.
- `oidc.test.ts`: the provider's return and the link confirmation close the cookie's
  session. `account.test.ts`: the new token on changing the password, and what happens if the cookie
  cannot be set. `request-cookies.test.ts`: the header built with `cookies()`. The account
  walk (`e2e/cuenta.ts`): after the change the person stays inside, and the cookie copied before
  the change no longer gets in. That of the maximum lifetime (`e2e/vida-maxima.spec.ts`): a 31-day session
  used yesterday opens neither an API route nor a page.
- A session's age is changed by writing its times in the row, with margins of hours or days
  ([ADR 0092](0092-tests-that-do-not-depend-on-machine-speed.md), point 1): the opening
  time with the database's time and the expiry with the app's. The skewed clock of an
  instance is tested by changing the test process's time. No test depends on how long the
  machine takes. Each rule was broken on purpose; the PR says which test went
  red with each one.

## What changes from earlier ADRs

- [ADR 0007](0007-authentication.md): sessions have a maximum lifetime and a cap per account, are born
  pending and the cookie's session is closed on signing in again.
- [ADR 0060](0060-account-screen.md): changing the password gives a new token to the session
  that changes it, and the new token leaves `account.ts` towards whoever sets the cookie. The list of
  sessions does not show those past the maximum lifetime.

## For the tasks that follow

- **Every new session has to be born through the library** (`internalAdapter.createSession` or its
  routes): that way it is born pending, closes the cookie's one and looks after the cap. A row written by hand goes
  through none of that.
- **Every read of the session has to go through `/get-session`** (`auth.api.getSession`, or
  `getSession` and `refreshSession` of the service): that is where the maximum lifetime is checked. A library
  route that asks for a session on its own (`sessionMiddleware`) reads it by calling that route as a
  function, without the hooks, and would not check the maximum lifetime: today the app uses none.
- **The order of the locks is the person and then their sessions.** Whoever takes sessions with a
  lock and also has to write in the person's row writes it before. The other way round it
  deadlocks with a sign-in of that person.
- **A session's opening time (`created_at`) is the database's.** Whoever compares it with a
  time should do it in the database (`now()`), not with the app's clock.
- **Nobody opens a session (`startSession`, `signIn`) inside a transaction that holds the
  person's row.** Activation goes through another connection and would wait for that row until the
  pool's timeout cuts it; the database does not see it as two waiting for each other. Today the five places that open a
  session do so outside any transaction (the first start, the invitation, the provider's
  return, sign-in and the link confirmation).
- **Whoever counts or lists sessions has to leave pending ones out.** Looking at the expiry
  (as the account's list does) already leaves them out.
- **Every reauthentication should issue a new token**, like the password change (`newSessionToken`
  inside the transaction and `issueSessionCookie` afterwards): closing sessions with the password
  (SA-15) does not do it yet, and F6's second factor will not do it by itself either.
- **With the second factor (F6), revisit the 720 hours:** with two factors, NIST asks for another rhythm of
  reauthentication.

## Changes from the review

Reviewed by: Fable 5.2, high effort, on 22-Nov-2026 (review PR on `claude/arreglo-157`). Two
serious ones, both fixed with a test that fails without the fix.

1. **With many sign-ins of one account at once, some failed (of maintenance).** Activation
   took the sessions and, if a current one not taken appeared, started again; on the
   third time it threw. The ADR said the second attempt could no longer run into that: it holds
   for two sign-ins, not for more. Measured with processes and the real database, 16 processes with 3
   passwordless sign-ins at once each (48 at once), cap 2, 15 rounds: in two runs
   2 and 17 of 720 sign-ins failed, each with a 500 error and its pending row kept a year.
   The cap was always met (2 current) and no current one was left without its cookie delivered.
   - Fix: the account's turn (point 5). There is no more starting over. With the fix, the same
     load: 720 of 720 in each of three runs, 2 current, no pending one.
   - So that the turn does not deadlock with whoever uses a password link, `completePasswordReset`
     marks the email as verified before closing the sessions. With the previous order and the
     turn, the database cut one of the two (`deadlock detected`): there is a test.
2. **An instance with a lagging clock kept accepting a session past the maximum lifetime (of
   the phase).** Each instance computed the cut with its clock. Measured: with the clock three hours
   behind, a session opened 721 hours ago (maximum lifetime 720) still got in, and would have
   gone on for three hours; the same session, read by an instance on time, did not get in. With the clock
   ahead the opposite happened: it closed sessions that were still valid.
   - Fix: the database's time at both ends (point 4). The database sets the opening time
     when making the session current, and the read, the account's list, the count for the cap and SA-15's recent sign-in (`closeOwnSessions`), which
     looks at the same column, compare it with the database's time: leaving it with the app's clock would have mixed two clocks.
   - The SA-15 test of `account.test.ts` wrote the opening time against the test's
     clock, to the millisecond. Now it writes it against the database's time, with a minute of margin on
     each side, and checks that the app's clock does not decide.

What was broken on purpose on the fixes, all with red: without the turn; the link with the previous
order (`deadlock detected`); activation without setting the opening time; the maximum lifetime with the
app's clock; the list without filtering; the recent sign-in always true; and a current one not
taken counted blindly. On the PR's rules, already with the fixes in place, 14 were broken: 13
gave red and one survived (minor 2).

Not exercised: a process stopped with the turn taken (the others' wait is cut by the pool's
timeout, another change; that the cut reaches the server is another change), a process that dies between writing the
row and activating it (the pending one is left, which opens nothing: the PR's tests cover it) and strange
configuration values beyond those of `config.test.ts`.

Main's tests on the PR's code: 2 of `account.test.ts` (31) fail, both because of the
intended change (the session that changes the password gets a new token); `oidc.test.ts` (55),
`password-storage.test.ts` (14) and `config.test.ts` (46) pass entirely.

## Minor ones

They go to an issue; they were not fixed here.

1. **The cookie of a session closed before becoming current does reach the browser.** The ADR and the
   PR say it leaves no cookie, and the test looks only at the headers the service returns. In the
   app, cookies are set by the library's plugin for the framework (`nextCookies`), which runs
   after the rejection and reads the headers that already carried the cookie. Checked with that plugin
   inside the test, for `startSession` and for the password sign-in. The session it names
   does not exist, so it opens nothing, and the following page load removes it.
2. **`sessionCookie` has no test that it rejects an expired or pending session**
   (`start-session.ts`): removing that check turns nothing red. Nor does it check the maximum lifetime;
   today it is only called after a read that does.
3. **More than ten sign-ins at once with the correct password block the account for 15 minutes.** The
   attempt limit counts each sign-in before checking it and discounts it when it ends well
   (`throttle.ts`; it was already in main, it is not of this issue). Measured: 32 at once, 132 of 192
   blocked.
4. **A correct sign-in can answer "wrong credentials"** if it coincides with the change
   of cost of the stored password and, at the same time, the cap closes its session before `signIn`
   looks at it again (`service.ts`, `stillValid`). Seen in the same load (15 of 192, with cap 2);
   the cause is the most likely one, it was not isolated.
5. **The account screen computes with the app's clock whether the sign-in is recent** (`page.tsx`,
   only what it shows). The action decides it with the database's time: with the skewed clock, the
   screen can offer what the action rejects.
6. **The hourly cleanup deletes several sessions of a person without identifier order.** If it
   coincides with a sign-in or a closing of that person, the database can cut one of the two. It already
   happened with closings (ADR 0060); now every sign-in takes those locks. It was not reproduced.
7. **Closing sessions with the password (SA-15) does not issue a new token** (the PR left it open). It goes with
   another change.
8. The internal log still marks SA-12 and SA-13 as "No cumple".
