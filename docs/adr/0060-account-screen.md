# 0060. Account screen: password, open sessions and closing by an administrator

Phase and task: F1

Date: 2026-11-20. Status: accepted, reviewed. Fix (SA-03 and SA-15 of the [control
list](../security/checklist.md)). It touches sensitive routes: `apps/web/src/server/auth/`
(`account.ts`, new; `users.ts`, `password-reset.ts`, `paths.ts`, `reset-mail.ts` and the test
`reset-mail.test.ts`) and `apps/web/src/server/members.ts`. Anything marked as a proposal was not
requested. What the review changed is at the end, in "Changes from the review". Since [ADR
0112](0112-session-lifetime-cap-and-previous-session.md), changing the password gives a new token to the
session that changes it (the token leaves `account.ts` only toward whoever sets the cookie), and the
session list does not show those past the maximum lifetime. Since its review, whether a sign-in is
recent (SA-15) is decided by the database using its own time, the same one that sets the session's
opening time, not by the app's clock. Since [ADR
0117](0117-signing-in-again-before-viewing-and-closing-sessions.md), viewing and closing one's own
sessions require re-authenticating (with the password or with the provider), signing in does not count,
there is no "recent sign-in" anymore, and the current password is tried against an attempts limit of the
session, not that of sign-in.

## What changes from earlier ADRs

- [ADR 0007](0007-authentication.md), "What remains open": the account screens (changing the
  password and closing the other sessions) are done here.
- `revokeUserSessions` (ADR 0007) still closes all of a person's sessions, and now says
  how many it closed and takes them with a lock in a fixed order (see "The order of the locks").
- Using a password link ([ADR 0020](0020-password-recovery.md)) closes the sessions with that same
  function. The rest of the link does not change.

## What was missing

The F0 plan put an `/account` screen with name, password, open sessions and personal
language (the internal log), and it was not built. A person with a session could not change their
password or see or close their sessions. An administrator could only cut someone's access
by removing them from the space. Scenario of the issue: a person has their laptop stolen and cannot close
that session from another device.

## Decision

### The screen

- **`/account`** (`ACCOUNT_PATH` in `server/auth/paths.ts`), outside the spaces: the account is
  one for the whole installation. It uses the installation's theme, like the other screens that
  are not of a space (ADR 0008). Without a session, it leads to signing in and comes back here.
- **It is reached from the account menu**, with the "Account" option (the key `shell.account` existed
  unused). The link carries `?from=` with the space you came from, and "Back" leads there. That value
  goes through `safeReturnPath`: it can only be a path of this same app.
- **Four parts:** the details (name and email, read-only), the language, the password and the open
  sessions. It also has the sign-out button: outside a space there is no account menu.
- **Dates are shown as relative time** ("3 hours ago"). Outside a space there is no time zone to take it
  from, and relative time does not need it.

### Changing the password (SA-03)

- **You type the current one, and the new one twice.** The person and their session come from the cookie
  (`getSession`), never from the form.
- **The same attempts limit as sign-in.** Checking the current password counts in
  `auth_throttle` with the same keys and the same rules as the sign-in screen:
  - the email's fingerprint, with 10 failures and 15 minutes of blocking;
  - the source address, if the installation knows it, with 30 and 15.

  Failures add up between the two screens: ten between the two block both. Otherwise, the account would
  have ten more attempts here every 15 minutes.

  As at sign-in:
  - the attempt is counted before checking, so a burst of attempts at once does not exceed ten;
  - succeeding clears the email's count and deducts the attempt from the address's count;
  - if the email is already blocked, nothing is charged to the address.

  The counting goes outside the change's transaction: inside, an error that rolled it back would also
  erase the attempt. The sign-in hooks (`throttle.ts`) did not change. A new password that does not meet
  the length does not spend an attempt, because the current one was not tried.
- **The change is a transaction, in this order**, the same as when a password link is used (ADR 0020
  requires it for the sign-in's care to hold, and the review added the first step):
  1. It locks the person's pending password link, if they have one.
  2. It locks the account's row and checks that the saved password is the same as the one checked. If it
     changed in between, by another change or a link, it does not overwrite it and says "it changed
     meanwhile".
  3. It locks the person's sessions and checks that the requesting one is still open. If another session
     closed it in between, it changes nothing and leads to signing in.
  4. It changes the password, closes all other sessions, keeps the requesting one and deletes the link
     it locked in step 1.

  A sign-in with the previous password running at the same time does not get in: the `signIn` check
  voids it (ADR 0020).
- **Whoever signs in only with the identity provider sees why it does not apply**, instead of the form:
  their account has no password here, and it is changed at the provider. We chose to explain it rather
  than hide the section: without an explanation, the person would look for the form. The server action
  also refuses (`no_password`); a password is not created from here, because there is no current one to
  check. Email recovery can create one (ADR 0020), and that does not change.
- The server action is in `app/account/actions.ts` and the rule in `changeOwnPassword`
  (`server/auth/account.ts`).

### Seeing and closing one's own sessions (SA-15)

- **The list shows only the person's live sessions.** For each:
  - when it started;
  - the last renewal;
  - the address and the browser, if the session saved them on opening.

  This request's session is listed first and marked. The browser is text the browser itself sends: it is
  shortened to 200 characters and wrapped where needed, so it does not widen the page.
- **"Last recorded use", not "last use".** The `session` table does not save each use: its
  `updated_at` moves only when the session is renewed, at most once a day (ADR 0007). The
  screen says it as is: the last use falls between that time and a day later. Noting each use
  would be a database write per request, and a migration. It was not done.
- **The number that names each session cannot be used to get in.** It is the row's identifier. The
  cookie carries the token, signed with `AUTH_SECRET`, and the session is looked up by the token. A test
  puts the identifier as a cookie, alone and signed with the key, and opens nothing. Neither the token
  nor the saved password ever leave `server/auth/account.ts`.
- **Closing requires proving your identity again** (SA-15, "after reauthentication"; the review added
  it). Having the session is not enough: someone who had stolen it could close the owner's sessions each
  time they signed in again.
  - **With a password in the installation, you type it.** A single field serves all the close buttons of
    the list. It is checked with the same piece as the password change (`checkCurrentPassword`, in
    `account.ts`): it counts in `auth_throttle` with the keys and the rules of sign-in. Failures of
    closing sessions, of changing the password and of sign-in add up: ten among the three block all
    three.
  - **Without a password here (whoever signs in only with the provider), a recent sign-in counts.** The
    asking session has to have been opened at most 10 minutes ago (`RECENT_SIGN_IN_MS`, in `policy.ts`).
    If not, nothing is closed, and the screen says you have to sign in again and offers the button to do
    it with the provider, which comes back to the account. Whoever copied an old session cannot open a
    new one; the owner can. What it covers and what not, in "What is assumed".
  - Seeing the list requires nothing beyond the session.
- **You close one, or all the others.** Your own is not closed from the list: that is what signing out
  is for. If asked to close a session that does not exist, or that belongs to another person, nothing is
  closed and the response is the same as if it were already closed. Everything happens with the person's
  sessions locked, and only if the requesting session is still open.
- **Closing a session leaves it invalid on its following request**: the session is read from the database on
  each request (ADR 0007).

### An administrator closes a member's sessions (SA-15)

- **Who can: whoever could remove them.** It is decided with the permissions contract as
  approved (ADR 0006): `decideMemberChange` with the change `remove`, in `decideCloseMemberSessions`
  (`server/members.ts`). The screen and the action ask there, and only there.
  `packages/core/src/permissions.ts` was not touched. Why this rule:
  - Removing someone already closes all their sessions, so closing them without removing gives
    nobody a power they did not have.
  - `member.manage` is needed, and nobody acts on whoever has more permissions than them: an
    administrator does not close an owner's sessions, and another owner does.
  - `resetAccess` was not used. That change is for handing out a new password, came in later as a
    proposal of ADR 0020 and also carries a rule of all spaces that does not apply here.
- **Not on yourself** (`self_target`). Your own are closed from the account, which keeps the requesting
  session alive. That refusal goes before the removal rule. That is why the refusal of the last owner
  does not reach this decision: the only one who could act on the last owner is themselves.
- **It closes all the person's sessions, not only "those of this space".** Sessions belong to the
  account: the person is signed out of all their spaces until they sign in again, just as today when
  they are removed from one. Unlike the password link (ADR 0020), power over them in all their spaces is
  not required: closing sessions gives nobody access, it only takes it away.
- **The member stays in the space, with their role.** It runs with the space's member rows locked and
  the actor read again, like changing a role or removing.
- **It is recorded in the audit log of the space** it was requested from (`member.sessions_closed`):
  - who did it (author) and to whom (email and role, before and after);
  - how many sessions were closed;
  - the address, if known.

  A row remains even if there was no open session: it still shows who tried.
- **In Members**, the "Close sessions" button asks for a second confirmation, like removing. When done
  it says how many were closed and that the person is still a member.

### The personal language

It already existed: the account menu, which saves the language in this browser's cookie
(`setLocaleAction`). The account shows it with a selector that uses that same action and that same
cookie: there is no second place where it is saved. The column `user.locale` is not written. It wins over
the cookie (`pickLocale`), so writing it would leave the menu selector without effect.

### The order of the locks

Everything that closes several sessions of a person uses `closeSessions` (`server/auth/users.ts`). That
function first locks them with `lockSessionsOf`, in identifier order. These all use it:

- removing a member (through `revokeUserSessions`);
- using a password link;
- changing the password;
- closing one's own sessions;
- an administrator's close.

Two closes on the same person queue up instead of deadlocking by taking rows in different orders. The
second sees what the first left. Two sessions that close each other at the same instant end with a
single open one, and the other request answers that it no longer has a session. There is a test that
repeats it five times.

## What is assumed

- **The recent sign-in of whoever has no password is a sign-in, not a new authentication with the
  provider.** The app does not ask the provider to identify the person again (`max_age` or
  `prompt=login`, and checking `auth_time`): if the browser still has the provider's session open,
  signing in again asks nothing. So:
  - against a copied session cookie, it works: whoever copied it does not have the provider's session,
    cannot open a new session, and theirs stops being recent after 10 minutes;
  - against a stolen device with the provider's session open, it does not work: whoever has it signs in
    as the owner. That is cut at the provider, or an administrator cuts it by closing the
    member's sessions. No check of the app distinguishes it without asking the provider for a
    new identification; it remains open.
  - a session copied within its first 10 minutes can still close the others. The owner signs
    in again and closes it.

  If it fails, the result is that sessions their owner can open again get closed. Nothing is lost or
  corrupted. Today no screen creates an account without a password (accounts are born at setup or with
  an invitation, with a password): this path is for those that arrive without one.
- **The shared attempts limit also holds back the owner.** Ten failures with their email
  block for 15 minutes sign-in, password change and session closing, also
  with the good password. Anyone can provoke them from the sign-in screen, without a
  session, and repeat them. While it lasts, the owner cannot kick out a stolen session from the account.
  They do not lose theirs either: whoever stole the session can no longer close them. It is the cost of the per-email
  blocking sign-in already had (ADR 0007), and the task asks that this limit be the same and
  shared. The ways out do not go through that limit:
  - the email link, which closes all sessions and clears the failures count (ADR 0020);
  - an administrator, who closes the member's sessions or generates the link for them;
  - the console of whoever operates the installation.
- **The hourly cleanup deletes expired sessions in the order it finds them**, not by identifier. For it
  to collide with a close, three things have to happen at once:
  - the same person has two or more expired sessions the cleanup has not yet deleted;
  - both run at the same instant;
  - the rows ended up in different orders.

  If it happens, Postgres detects the deadlock and aborts one of the two. That request answers an
  error and changes nothing; repeating it is enough, and the cleanup runs again the following hour. Nothing
  is lost or corrupted. Signing in, signing out and renewing touch a single session row at a time, and
  cannot form that cycle.

  It is not new. Before this change, removing a member and using a password link also deleted several
  sessions with a loose `delete`, without order, and could deadlock with the cleanup or with each other
  that way. Now only the cleanup remains: `packages/platform/src/jobs/builtin.ts` is outside this task,
  and having it delete in the same order remains open.

## Proposals (not requested)

- **Changing the password and closing one's own sessions stay in the audit** of each space of the person
  (`account.password_changed`, `account.sessions_closed`). Whoever acts is the person themselves. They
  carry their email, how many sessions were closed and the address; never a token, a session identifier
  or a password. It lets you find out, after a theft, who closed what and from where.
- **Changing the password deletes the pending password link.** With it someone
  could change it again after this change.
- **With email configured, a notice is sent to the account's mailbox** that the password changed from
  the account and that the other sessions were closed, the same as with a link (ADR 0020). The text is
  different: the link's says all were closed.
- **Going back to the space you came from** (`?from=`).
- **The three new audit actions** are added to the closed list (`packages/core/src/audit.ts`)
  with their text in both languages. Their names do not change afterwards.

## What it costs

- Closing a member's sessions locks their space's member rows for an instant, like changing a role or
  removing.
- Each password change and each own close leaves a row in each space of the person.
- No migration and no new dependencies.

## What remains open

- **Asking the provider for a new identification before closing sessions.** Whoever signs in only with
  the provider proves who they are with a recent sign-in, and the app does not require that the provider
  have identified them again (`max_age` and `auth_time`). It requires touching the sign-in with the
  provider (ADR 0015) and marking the session created by a new authentication, which is a column and a
  migration. Until then SA-15 is met for accounts with a password, and for the others with the limit
  "What is assumed" says.
- **Giving the session that changes the password a new token.** It is already done ([ADR
0112](0112-session-lifetime-cap-and-previous-session.md), point 3): whoever copied the previous cookie
  can no longer get in once the password is changed.
- **Changing the name from the account.** The plan put it in `/account`; the screen shows it
  without changing it.
- **Letting an administrator close all members' sessions at once.** The security walk names it ("or of
  all").
- **The exact last use of each session.** Today it is known with a day's margin.
- **Having the hourly cleanup delete expired sessions in identifier order**, like everything else (see
  "What is assumed").

## For the tasks that follow

- Whoever closes several sessions of a person uses `closeSessions` (with `keep` to leave one), or first
  locks their rows with `lockSessionsOf`. Never a bare `delete` over several rows.
- **Session maximum lifetime and cap per account:** it is built on `closeSessions` and
  `listOwnSessions`. If the session adds a maximum lifetime, the list can show it.
- **Security log:** sign-ins, sign-outs, failed attempts and 403s go there. Session
  closes and password change already stay in the audit.
- **The account's language:** if a task starts writing `user.locale`, the menu selector and the
  account's have to write it too. Otherwise the cookie stops taking precedence.
- **Custom roles (F4):** `decideCloseMemberSessions` has to pass `decideMemberChange`
  the space's roles, like the rest of member changes.
- **Second factor and email (F6):** anything that asks you to prove your identity again goes through
  `checkCurrentPassword` or through the recent sign-in, like closing sessions. A new account change (the
  email, the second factor) does not skip that proof.
- **Closing the previous session on signing in again:** whoever signs in again with the provider to
  close sessions is left with a new session; another change will close the one the cookie carried.

## Changes from the review

A review of its own before going into main (Fable 5.2, high effort). Two serious findings,
fixed here, each with a test that fails without the fix. The minor ones stay for an
issue.

### Serious: a password link used at the same time as the change deadlocked both

- **What was happening.** Using a link locks the link's row and then the account's
  (`completePasswordReset`). The change from the account locked the account and deleted the pending link
  at the end: the reverse order. With both at once, each waited for the row the other had and Postgres
  aborted one (40P01). That person got an error.
- **Why it is serious.** It only worked if the two things did not happen at once, and the PR did not say
  so in "What is assumed": it only listed the hourly cleanup. A robust solution was possible, and the
  rest of the change already looked after the order of the session locks.
- **How it is reproduced.** `account.test.ts`, "un enlace de contraseña usado a la vez que el cambio:
  van en fila, sin trabarse". Another transaction holds a session, the change stays halfway with the
  account locked, and then the link is used. Against the previous code, the link ends with
  `deadlock detected`.
- **The fix.** The change locks the pending link first, in the same order as whoever uses it, and at the
  end deletes the one it took, by its identifier. A link used at once waits for the change and then is
  no longer valid. One created during the change is not touched: it is the same as one asked for an
  instant later.

### Serious: a stolen session could close its owner's, without proving anything (SA-15)

- **What was happening.** Closing sessions only required having one. Whoever copied a session could
  close the others each time the owner signed in again. To the owner, who does know the password, the
  password change and the close answered "your session no longer exists". The screen made to kick out
  whoever stole a session gave that very person the tool to kick out the owner. The PR noted it in "What
  remains open".
- **Why it is serious.** SA-15 asks for reauthentication and the issue names SA-15. And it could be done
  without a migration: for accounts with a password the check already existed, with its attempts limit.
  The owner was left with ways out without a session (the email link, an administrator, the console),
  but none on the account screen.
- **How it is reproduced.** Against the previous code: the owner signs in, the copied session calls
  `closeOwnSessions` with nothing more, and the owner's `changeOwnPassword` answers `session_closed`.
  Repeated three times, the three the same; with an account without a password, the same. Now it is the
  test "una sesión robada, sin la contraseña, no cierra nada; la dueña sí la cierra a ella".
- **What it does not cover.** What "What is assumed" says: a stolen device with the provider's session
  open, and the 15-minute block anyone can provoke with ten failures. In both
  cases the owner keeps their sessions and is left with the email link, an administrator and the
  console.
- **The fix.** The section "Seeing and closing one's own sessions": the current password or, without
  a password here, a recent sign-in. The password check moved from
  `changeOwnPassword` to `checkCurrentPassword`, and both use it. The two close actions
  became one (`closeSessionsAction`), with a single form. The walk with the fake
  provider (`e2e/entrar-con-proveedor.spec.ts`) tests the path of whoever has no password:
  old sign-in, button to sign in again, back to the account and close.
- **Discarded:**
  - a "recent sign-in" window also for whoever has a password: asking for it at the moment
    is stronger, and a newly copied session does not pass;
  - taking the close away from whoever signs in only with the provider: it breaches the issue's condition;
  - asking the provider for a new identification: it does not fit here (see "What remains open").

### Minor ones, for an issue

- Changing the password leaves the same session open, with the same token (it goes with another change).
- An administrator's close leaves no row in the person's other spaces or warns them, and a space's
  administrator can repeat it on someone who is an owner in another. Removing already allows the same,
  but only once; closing can be repeated.
- The number of closed sessions also counts the expired ones the cleanup did not delete, which the
  list does not show.
- The account's audit reads the person's spaces without a lock: if one is deleted at that
  instant, the change fails with an error and has to be repeated.
- `closeSessions` deletes by person after taking the rows: a session created between the two steps is
  deleted without having been locked in order.
