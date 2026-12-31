# 0112. Sessions: maximum lifetime, per-account cap, and signing in again closes the previous one

Phase and task: F1

Date: 2026-11-22. Status: accepted, reviewed. Fix (N4, SA-12 and SA-13 of the [control
list](../security/checklist.md)), with the note: on a password change, the session making it gets a new
token. It touches sensitive paths: `apps/web/src/server/auth/` (`session-lifecycle.ts` and
`request-cookies.ts`, new; `auth.ts`, `start-session.ts`, `service.ts`, `account.ts`, `index.ts` and the
tests `account.test.ts`, `oidc.test.ts` and `password-storage.test.ts`; the review added
`password-reset.ts`). Outside that, it also touches the hourly cleanup
(`packages/platform/src/jobs/builtin.ts`), the configuration (`packages/core/src/config.ts`) and the
account screen (`apps/web/src/app/account/`). Anything marked as a proposal was not requested.

## What was happening

1. **Endless sessions.** A session expired after 7 idle days and was renewed at most once a day. There
   was no maximum lifetime: a stolen cookie used weekly lasted forever.
2. **No cap.** An account could have as many sessions open as it wanted.
3. **The previous session stayed alive.** Signing in created a new session and replaced the cookie, but
   the session the old cookie referred to stayed in the table, valid until expiry.
4. Since another change, a password change closed the other sessions, but the one making it kept the
   same token.

## Decision

### 1. Every session is born pending and the app activates it

The library writes the new session's row on its own, outside any app transaction. If it were born
active, between writing it and enforcing the cap the account would have one too many, and a sign-in
interrupted at that instant would leave it so. Therefore:

- **It is born pending:** with expiry in 1970 (`SESSION_PENDING_EXPIRES_AT_MS`, in
  `packages/core/src/config.ts`). The library rejects expired sessions, so a pending one grants nothing.
- **Activation** (`activateSession`, in `session-lifecycle.ts`) activates it in a transaction, after the
  library writes it and before responding: it sets the expiry the library would have set and enforces
  the cap (point 4). If the session is gone (something closed it in that instant, like a password
  change), the sign-in does not count: the password path answers "wrong credentials", and the
  passwordless one returns no cookie (point 2).
- All this is a plugin of the library (`sessionLifecycle`, hooked in `auth.ts`): so every path that
  opens or reads a session complies, without each screen having to remember it.

### 2. Signing in again invalidates the cookie's session (SA-12)

Just before writing the new session, the one named by the request's cookie is deleted, whether same
account or another. Only if the cookie's signature is valid: a forged cookie closes nothing. This
happens after the library has verified who is signing in: a failed sign-in (wrong password, rate limit)
leaves the previous session alone.

It applies to every path that opens a session: signing in with the password, signing in without it
(`startSession`: the account just created by accepting an invitation or on first start, and the return
from the identity provider) and confirming the provider link, which signs in with the password.

**Proposal:** if something closes the person's sessions while a passwordless session is being created,
`startSession` returns no cookie and does not throw: as if it had been opened and closed immediately.
Invitation, first start and provider return proceed as usual and the person lands on the sign-in screen.
Without this, those three paths would return a 500 in that case. The review checked that, in the app,
the library's framework plugin still sets that session's cookie in the browser: the session no longer
exists, so it grants nothing, and the next page load removes it (minor 1).

### 3. A password change gives the changing session a new token

In the same transaction as the change (`replacePassword`, ADR 0060), after closing the others, the
session that asked for the change gets a new token, shaped like the library's. Its creation time does
not change: the maximum lifetime still counts from sign-in. Once the change commits, the library sets
the signed cookie with the new token, through a route only the server can call (`sessionCookie`, in
`start-session.ts`; proposal).

- If setting the cookie fails, the change stands and is logged (without the token); the session stays in
  the database with its new token, but nobody holds its cookie: the person must sign in again with the
  new password. The old token never becomes valid again.
- **It changes a promise of ADR 0060:** "none of this returns a session token". The new token leaves
  `account.ts`, but only to the cookie setter (`issueSessionCookie`); it never appears in the result,
  the audit or the log.
- **The screen drawn after the change reads the new cookie.** After an action, Next (16.4.6,
  `synchronizeMutableCookies`) updates `cookies()` with what the action wrote, but not the request
  header, which still carried the old cookie. `getSession` (`index.ts`) builds the `cookie` header with
  `cookies()` (`request-cookies.ts`, which re-encodes each value as when setting it). Without this, the
  person landed on the sign-in screen after changing their password.

### 4. Maximum lifetime: 720 hours since signing in, even with daily use

- **Default: 720 hours (30 days)**, configurable with `SESSION_MAX_AGE_HOURS` (from 1 to 8760). Why 30
  days: until F6, Mixto Lab signs in with a single factor (email and password, or the provider). For
  that level (AAL1), NIST SP 800-63B requires reauthentication at least every 30 days, regardless of
  activity. ASVS (V7.3.2) requires a decided, documented maximum lifetime; this is Mixto Lab's. The
  7-day idle expiry and daily renewal are unchanged.
- **It is checked on every session read.** Every read goes through the same route of the library
  (`/get-session`): the proxy's, which renews on each page (`refreshSession`), and the server's
  (`getSession`, used by pages, actions and routes). Before that read, the cookie's session is deleted
  if it is at least the maximum lifetime old; the library reports no session and removes the cookie. The
  account's session list also omits sessions past the maximum lifetime.
- **Who decides, and by which clock: the database, with its own, at both ends** (changed in review). The
  database sets the creation time (`created_at`) when the session is activated (`activateSession`), and
  compares it with its own time (`tooOld`): on reading, listing and counting toward the cap. SA-15's
  recent sign-in looks at the same column, so the database decides that too (`signedInRecently`, in
  `account.ts`). No app instance's clock lengthens or shortens anyone's maximum lifetime. Idle expiry (7
  days) is still written and checked by the library with the app's time, as since ADR 0007.

### 5. Per-account session cap: 10; beyond it the least recently used is closed

- **Default: 10**, configurable with `SESSION_MAX_PER_ACCOUNT` (from 1 to 1000). Why a cap: SA-13
  requires a written policy on concurrent sessions, and without a cap each sign-in adds a row that lives
  until expiry. Why 10: a person uses two to four computers or browsers; ten leaves room for several
  profiles without making the account's list unreadable.
- **Exceeding the cap does not reject the sign-in: the least recently used session is closed** (oldest
  renewal; on a tie, the oldest creation). Rejecting would lock the person out over sessions they no
  longer use, and whoever had their password could fill the cap to lock them out. Closing the oldest
  gives that person what the password already gives them: signing in and closing the others from their
  account.
- **Sign-ins for one account run one at a time, taking turns, and never exceed the cap** (changed in
  review). Activation first takes the account's turn: its person row, locked (`for no key update`). Then
  it locks all the account's sessions in identifier order, like every session closer (ADR 0060), and
  re-reads them. A session only becomes active while holding its account's turn, so the turn holder sees
  all active ones; those born meanwhile are pending and their activation waits for the turn. There is
  nothing to retry.
- **Lock order is always person, then sessions.** Other session lockers either do not touch the person
  row (closing one's own, changing the password, closing a member's) or touch it first:
  `completePasswordReset` marked the email as verified after closing the sessions, and the review moved
  it before. Writing a new session or audit row checks the person row (via foreign key) without
  conflicting with the turn.
- **Why this way.** A bare database lock (`pg_advisory_*`) cannot be used in the product (ADR 0067). A
  turn in its own table, like first start's, would queue every sign-in of every account and require a
  migration. Locking only the sessions and retrying if an unlocked active one appeared, as before the
  review, failed under many simultaneous sign-ins (see "Changes from the review").
- **Cap evictions go to the log, not the audit** (`auth.sessions_evicted`, with the person, how many
  were closed and the cap; without tokens). The audit records what someone does in a space; a cap
  eviction is a consequence of the person's own sign-in, which belongs to no space, and they see it in
  their session list. A new audit action would also touch `packages/core/src/audit.ts`. Decided with the
  orchestrator on 22-Nov-2026.

### 6. The hourly cleanup spares pending sessions that may still be used

The cleanup deleted every expired session, and a pending one is born expired: a sign-in coinciding with
cleanup ended up rejected. Now cleanup keeps pending ones for a year (`RETENTION.pendingSessionsMs`, the
longest maximum lifetime that can be configured). A leftover pending session (a sign-in interrupted
between writing the row and activating it) grants nothing while it waits.

It is assumed that no sign-in takes a year between writing its row and activating it: both happen within
one request. If it did, activation would not find its row and the sign-in would be rejected, losing
nothing. (Before the review the ADR said a pending session older than a year would grant nothing even if
activated, because the read would delete it as too old. That no longer holds: the database sets the
creation time on activation, point 4.)

### 7. Configuration

`SESSION_MAX_AGE_HOURS` and `SESSION_MAX_PER_ACCOUNT`, in `apps/web/.env.example` and in the table of
`docs/installation.md`. Lowering the maximum lifetime applies from each session's next read; lowering
the cap, from each account's next sign-in (it does not immediately close sessions over the new cap).

## What is assumed and what happens if it fails

- **The database has a single clock.** Maximum lifetime and recent sign-in compare it only with itself,
  so they do not depend on app instance clocks. If the database server's clock jumped backwards,
  sessions opened before the jump would live that much longer.
- **Idle expiry does depend on the app clock** (the library decides it, ADR 0007): an instance with a
  lagging clock accepts an idle session that much longer, never beyond the maximum lifetime. Nothing is
  lost or corrupted.
- **Next updates `cookies()` after an action.** Verified in 16.4.6. If a future version stopped, the
  account walkthrough goes red (the person would land on the sign-in screen after changing the password;
  the change still happens).
- **A request in flight with the old cookie during a password change** (another tab loading a page) gets
  a "remove the cookie" from the library that can arrive after the new cookie and overwrite it. The
  person signs in again.
- **"Least recently used" is measured by day:** renewal, which is what it looks at, happens at most once
  a day.

## How it is tested

- `session-lifecycle.test.ts`: the maximum lifetime on read and on renewal (even if used yesterday),
  still alive one day earlier, configurable, the account list; the cookie's session when signing in with
  the same account, another, passwordless, with a failed sign-in and with a bad signature; the cap
  (closes the least recently used, ignores expired or old ones, the default, per account); a pending one
  grants nothing; the session closed before activation, with and without a password; a sign-in arriving
  while another is activating (locking takes two steps with the other sign-in in between: it waits its
  turn); four simultaneous sign-ins; the password link used while the account signs in; an active
  session activation did not lock; the app clock lagging and ahead; the creation time set by the
  database; and cleanup with pending ones.
- `session-cap-processes.test.ts`: two Node processes, each an app with its own pool, sign in
  simultaneously with the same account. The test holds one of the account's sessions and releases it
  when the database shows both waiting: they always coincide, not by timing luck.
- `oidc.test.ts`: the provider return and link confirmation close the cookie's session.
  `account.test.ts`: the new token on password change, and what happens if the cookie cannot be set.
  `request-cookies.test.ts`: the header built with `cookies()`. The account walkthrough
  (`e2e/cuenta.ts`): after the change the person stays signed in, and the cookie copied before the
  change no longer works. The maximum-lifetime one (`e2e/vida-maxima.spec.ts`): a 31-day-old session
  used yesterday opens neither an API route nor a page.
- A session's age is altered by writing its times into the row, with margins of hours or days ([ADR
0092](0092-tests-that-do-not-depend-on-machine-speed.md), point 1): the creation time with the
  database's clock and the expiry with the app's. An instance's skewed clock is tested by changing the
  test process's time. No test depends on machine speed. Each rule was broken on purpose; the PR says
  which test each one turned red.

## What changes from earlier ADRs

- [ADR 0007](0007-authentication.md): sessions have a maximum lifetime and a per-account cap, are born
  pending, and signing in again closes the cookie's session.
- [ADR 0060](0060-account-screen.md): a password change gives the changing session a new token, which
  leaves `account.ts` for the cookie setter. The session list omits those past the maximum lifetime.

## For the tasks that follow

- **Every new session must be created through the library** (`internalAdapter.createSession` or its
  routes): that way it is born pending, closes the cookie's session and enforces the cap. A hand-written
  row gets none of that.
- **Every session read must go through `/get-session`** (`auth.api.getSession`, or the service's
  `getSession` and `refreshSession`): that is where the maximum lifetime is checked. A library route
  that requires a session itself (`sessionMiddleware`) reads it by calling that route as a function,
  without the hooks, and would skip the check: the app uses none today.
- **Lock order is person, then sessions.** Anyone locking sessions who also has to write the person row
  writes it first. The reverse order deadlocks with that person's sign-in.
- **A session's creation time (`created_at`) is the database's.** Compare it with a time in the database
  (`now()`), not with the app's clock.
- **Never open a session (`startSession`, `signIn`) inside a transaction holding the person row.**
  Activation uses another connection and would wait on that row until the pool timeout cuts it; the
  database does not see it as a deadlock. Today all five places that open a session do so outside any
  transaction (first start, invitation, provider return, sign-in and link confirmation).
- **Anything counting or listing sessions must exclude pending ones.** Filtering by expiry (as the
  account list does) already excludes them.
- **Every reauthentication should issue a new token**, like a password change (`newSessionToken` inside
  the transaction and `issueSessionCookie` afterwards): closing sessions with the password (SA-15) does
  not yet, and F6's second factor will not do it on its own either.
- **With the second factor (F6), revisit the 720 hours:** with two factors, NIST prescribes a different
  reauthentication cadence.

## Changes from the review

Reviewed by: Fable 5.2, high effort, on 22-Nov-2026 (review PR on `claude/arreglo-157`). Two serious
findings, both fixed with a test that fails without the fix.

1. **With many simultaneous sign-ins to one account, some failed (maintenance-level).** Activation
   locked the sessions and, if an unlocked active one appeared, started over; on the third time it
   threw. The ADR said the second attempt could not run into that: true for two sign-ins, not more.
   Measured with processes and the real database, 16 processes each doing 3 simultaneous passwordless
   sign-ins (48 at once), cap 2, 15 rounds: in two runs, 2 and 17 of 720 sign-ins failed, each with a
   500 and its pending row kept a year. The cap was always met (2 active) and no active session was left
   without its cookie delivered.
   - Fix: the account's turn (point 5). No more starting over. With the fix, same load: 720 of 720 in
     each of three runs, 2 active, no pending ones.
   - So the turn does not deadlock with someone using a password link, `completePasswordReset` marks the
     email verified before closing sessions. With the old order plus the turn, the database aborted one
     of the two (`deadlock detected`): there is a test.
2. **An instance with a lagging clock kept accepting sessions past the maximum lifetime (phase-level).**
   Each instance computed the cutoff with its own clock. Measured: with the clock three hours behind, a
   session opened 721 hours ago (maximum 720) still worked, and would have for three more hours; the
   same session read by an accurate instance did not. With the clock ahead, the opposite: it closed
   still-valid sessions.
   - Fix: database time at both ends (point 4). The database sets the creation time when activating the
     session, and reads, the account list, cap counting and SA-15's recent sign-in (`closeOwnSessions`),
     which looks at the same column, all compare against database time: leaving it on the app clock
     would have mixed two clocks.
   - The SA-15 test of `account.test.ts` wrote the creation time against the test's clock, to the
     millisecond. Now it writes it against database time, with a minute's margin each side, and checks
     that the app clock does not decide.

Deliberate breakages on the fixes, all red: no turn; the link with the old order (`deadlock detected`);
activation not setting the creation time; maximum lifetime by the app clock; the list unfiltered; recent
sign-in always true; and an unlocked active session counted blindly. On the PR's rules, with fixes in
place, 14 were broken: 13 went red and one survived (minor 2).

Not exercised: a process stalled while holding the turn (others' wait is cut by the pool timeout,
another change; making that cut reach the server is yet another), a process dying between writing and
activating the row (leaves a pending session that grants nothing: covered by the PR's tests) and odd
configuration values beyond those in `config.test.ts`.

Main's tests on the PR's code: 2 of `account.test.ts` (31) fail, both due to the intended change (the
session changing the password gets a new token); `oidc.test.ts` (55), `password-storage.test.ts` (14)
and `config.test.ts` (46) pass completely.

## Minor findings

Sent to an issue; not fixed here.

1. **The cookie of a session closed before activation does reach the browser.** The ADR and PR say it
   leaves no cookie, and the test only checks the headers the service returns. In the app, cookies are
   set by the library's framework plugin (`nextCookies`), which runs after the rejection and reads
   headers that already carried the cookie. Checked with that plugin in the test, for `startSession` and
   password sign-in. The session it names does not exist, so it grants nothing, and the next page load
   removes it.
2. **`sessionCookie` has no test that it rejects an expired or pending session** (`start-session.ts`):
   removing that check turns nothing red. Nor does it check the maximum lifetime; today it is only
   called after a read that does.
3. **More than ten simultaneous sign-ins with the correct password lock the account for 15 minutes.**
   The attempt limiter counts each sign-in before verifying it and discounts it on success
   (`throttle.ts`; pre-existing in main, not part of this issue). Measured: 32 at once, 132 of 192
   blocked.
4. **A correct sign-in can answer "wrong credentials"** if it coincides with a rehash of the stored
   password at a new cost and the cap closes its session before `signIn` rechecks it (`service.ts`,
   `stillValid`). Seen under the same load (15 of 192, cap 2); this is the most likely cause, not
   isolated.
5. **The account screen uses the app clock to decide whether the sign-in is recent** (`page.tsx`,
   display only). The action decides with database time: with a skewed clock the screen may offer what
   the action rejects.
6. **The hourly cleanup deletes a person's sessions without identifier order.** If it coincides with a
   sign-in or session close of that person, the database may abort one. This already applied to closes
   (ADR 0060); now every sign-in takes those locks. Not reproduced.
7. **Closing sessions with the password (SA-15) does not issue a new token** (left open by the PR). It
   goes with another change.
8. The internal log still marks SA-12 and SA-13 as "No cumple".
