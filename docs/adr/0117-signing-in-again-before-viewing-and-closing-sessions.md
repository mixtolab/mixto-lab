# 0117. Reauthenticating before viewing and closing sessions

Phase and task: F1

Date: 2026-11-23. Status: accepted, reviewed; one point added by [ADR
0383](0383-google-apple-and-another-provider-set-up-from-the-app.md): with Google and Apple, which do not say
when the person identified, going there and back confirms it. Fix (SA-15 of the [control
list](../security/checklist.md)). It touches sensitive paths: `apps/web/src/server/auth/` (`account.ts`,
`oidc.ts`, `oidc-http.ts`, `policy.ts`, `throttle.ts`, `users.ts` and the test provider
`testing/fake-oidc-provider.ts`), the route `app/api/auth/oidc/start` and `packages/db/src/schema.ts` (a
new column, with its migration). Anything marked as a proposal was not requested.

## What changes from earlier ADRs

- [ADR 0060](0060-account-screen.md), "Closing asks to prove again who one is": the password is no
  longer typed on every close and a "recent sign-in" no longer counts. Viewing the list also requires
  reauthentication. Current-password attempts no longer count against the sign-in keys (email and
  address) but against a per-session key. The reason 0060 gave for rejecting a window is answered below,
  under "Why a window".
- [ADR 0015](0015-sign-in-with-an-oidc-provider.md): provider sign-in gains a second use,
  reauthentication, with `prompt=login` and `max_age=0`.
- [ADR 0112](0112-session-lifetime-cap-and-previous-session.md): besides password changes,
  reauthentication gives the session a new token. That is minor 7 of another change.

## Decision

1. **Viewing and closing one's own sessions requires the requesting session to have authenticated at
   most 10 minutes ago** (`REAUTH_WINDOW_MS`, in `policy.ts`). The mark is a new column,
   `session.identified_at` (null: never). The database sets and compares it with its own time: neither
   end comes from the app clock. The session library does not know the column and leaves it alone on
   renewal. The gate (`identifiedRecently`, in `account.ts`) requires two things at once: a recent mark
   and that the session still holds the token from the request's cookie (see "Changes from the review",
   point 1).
2. **Signing in does not count**, by any of the three paths: password, `startSession` (invitation, first
   start) and the provider return. Every session is born unmarked. Only `markIdentified` (`account.ts`)
   sets the mark, in the same statement that gives the session a new token, and only if the session
   still holds the request's token: of two concurrent reauthentications from the same cookie, one marks.
3. **With the password** (`reidentifyWithPassword`): the current one is verified, the session marked, a
   new token issued and the new cookie set. If the cookie cannot be set, the mark sits on a token nobody
   holds: the person signs in again. Logged without the token.
4. **With the provider.** The account has a button leading to the start route with `purpose=reauth`. The
   route requires a session, and the person and session are sealed in the flow cookie, which the browser
   cannot alter. The provider is asked for a fresh authentication (`prompt=login`, and `max_age=0`,
   which obliges it per the standard to send `auth_time`). On return:
   - the identity must already be linked to that person: nothing is linked and no password is asked.
     Another person or an unlinked identity is rejected;
   - the token must include `auth_time`. Age = `iat − auth_time`, two readings of the provider's clock.
     Missing `auth_time`, `auth_time` after `iat` or an age over 600 s is rejected;
   - the token's freshness does not come from any timestamp: it carries the flow's `nonce`, which lives
     10 minutes;
   - the browser cookie's session must be the flow's, and still hold that cookie's token when marking;
   - the mark is `now() − age`: an authentication from 5 minutes ago leaves a 5-minute window;
   - the return always goes to `/account`. A rejection goes to `/account?reauth=failed`, with a warning.
5. **The attempt limit** (`SESSION_PROOF_THROTTLE`): one counter per session, `r:<id de la sesión>`
   (`sessionProofKey`), for reauthentication and password change. Ten combined failures in 15 minutes
   block both for 15 minutes in that session. The key is the session id, not its token: a new token does
   not reset it. Success clears it. As at sign-in, the attempt is counted before checking so a burst
   cannot exceed the maximum. It does not count against email or address.
6. **A limit triggered by someone else, and the owner's way out.**
   - Sign-in screen failures, which anyone can trigger with the person's email, no longer touch this
     counter. Before (0060), ten sign-in failures also blocked password change and session closing. Now
     the owner, with her session, can reauthenticate, view and close.
   - Anyone holding a copy of the cookie shares the session and its counter: they can block it for 15
     minutes, repeatedly. The way out is **to sign out and sign in again**: signing out closes the
     session, and with it the copy; the new session has its own counter. **The provider** also works,
     since it tries no password and ignores the counter. So does another session of hers, in another
     browser, with its own counter.
   - If whoever copied the cookie also blocks email sign-in (already possible before this), the owner
     still has the provider, the email link if the installation has email, an administrator who can
     close her sessions, and the console.
7. **Someone who forgot the password and signs in via the provider has a way out in the app.** The
   provider button shows for anyone with a linked provider identity, with or without a password. Setting
   a new password this way remains open.
8. **Someone with neither password nor provider identity** is told they cannot confirm from there and
   that an administrator can close their sessions.
9. **Closing checks the mark inside the transaction**, with the person's sessions locked (ADR 0060/0112
   order) and the current time (`clock_timestamp()`), not the transaction start: time spent waiting for
   locks counts toward the window. `markIdentified` is a single-row `UPDATE`: it can form no lock cycle.
10. **The account page asks the provider nothing to render.** The button comes from the person's account
    rows (`identificationOptions`). A down or hung provider does not delay the screen. The return
    verifies who authenticated, against the issuer the provider publishes (which may be written
    differently from the configured one, e.g. without the trailing slash).

## Why a window

ADR 0060 rejected "a recent sign-in window also for whoever has a password: asking for it at the moment
is stronger, and a freshly copied session does not get through". This window is different: it is opened
not by signing in but by a reauthentication from the session, and that reauthentication gives the
session a new token. A cookie copied earlier, even right after sign-in, becomes useless. The stated
cost: whoever copies the new cookie within the next 10 minutes can view and close sessions until the
mark expires. That requires holding the browser at that moment.

## What is assumed

- **A provider ignoring `prompt=login`** may return the person's existing session there, with its real
  `auth_time`. It passes if that sign-in is at most 600 s old, and the window shrinks accordingly
  (`identified_at = now() − (iat − auth_time)`). This pairs with "signing in does not count": an old
  sign-in's `auth_time` cannot pose as a fresh authentication. If it fails, someone at the person's
  computer with the provider session open can authenticate as them, the same case ADR 0060 already left
  open.
- **A provider that does not send `auth_time`.** Those who only sign in with it lose today's way out
  (0060's "recent sign-in" of up to 10 minutes). They still have an administrator, the email link if
  email exists, and the console. Nothing is lost: they just cannot view or close sessions from the app.
- **Between the issue of the token and the return.** Age is measured up to `iat`. Time between `iat` and
  the return to the app is not subtracted from the mark; the flow's lifetime bounds it (10 minutes, on
  the app clock). With a provider that issues the token at code exchange, as the standard does, it is
  milliseconds. With one that sets `iat` to when it issued the code, the window could start up to 10
  minutes after the actual authentication.
- **Clocks.** Age is the difference of two provider times. Both ends of the window are database times.
  Two durations still use the app clock: the flow cookie's lifetime (10 minutes, as for any provider
  sign-in) and the attempt-limit window (as at sign-in). Also, the library rejects tokens expired per
  the app clock: a provider lagging more than its token lifetime lets nobody sign in or reauthenticate.
  It fails closed.
- **Counting before checking** (another change's minor 3, here on the session counter): more than ten
  concurrent correct reauthentications from one session block it for 15 minutes. A person does not do
  that; if it happens, the way out is point 6.
- **A flow cookie without the `reauth` field** (created before this change) is always an ordinary
  sign-in. An expired reauthentication flow cannot be read, so it returns like a rejected sign-in: to
  the sign-in screen with its warning, not to the account.
- **The provider button** shows for anyone with an identity from any issuer. If the installation
  switched providers and the person only has an identity from the old one, the return says the provider
  did not confirm. It authenticates nobody.

In no case is data lost or corrupted: at worst one cannot view or close sessions from the app for a
while, or can view and close one's own.

## Discarded

- Asking for the password on each closing (0060): users without a password were left with a sign-in that
  proves nothing to the provider, and viewing the list required nothing.
- Counting sign-in: a cookie copied right after sign-in could view and close sessions.
- Passing `maxAge` to the library or comparing `auth_time` with app or database time: the outcome would
  depend on clocks agreeing.
- Keeping failures counted against email and address: anyone with the email could shut the owner's way
  out.
- Reading the provider's metadata to decide the button: a hung provider delayed the account page up to
  10 s per load.

## Tests

- `server/auth/account.test.ts`, against the database: viewing and closing without reauthentication do
  nothing; password sign-in or `startSession` does not mark; after the window the list is hidden,
  measured by the database even with the app clock an hour off either way; reauthentication issues a new
  token and the old cookie is rejected; another session's mark is useless; a closed or someone else's
  session is not marked; if the cookie fails the mark stays; the shared counter (six plus four block
  both); a new token does not reset it; ten sign-in failures do not stop the owner from
  reauthenticating, viewing, closing and changing the password; a cookie copy exhausting the counter,
  and the way out (sign out, sign in again); one session does not block another; a burst does not exceed
  the maximum; success clears the count.
- `server/auth/oidc.test.ts`, with the test provider: what the provider is asked (and that ordinary
  sign-in does not ask it); the return marks the same session, issues a new token and opens no other;
  provider sign-in does not count; the mark subtracts the age; an authentication older than 10 minutes,
  without `auth_time`, with a later or non-numeric `auth_time` does not mark; another person or an
  unlinked identity neither authenticates nor links; a different session in the browser does not mark;
  canceling at the provider; a flow cookie without the request is an ordinary sign-in; skewed provider
  and app clocks; a forgotten password reauthenticates via provider and closes; the exhausted counter
  does not block the provider; a differently written issuer.
- From the review, in those two files: an in-flight request with the old cookie neither views nor
  closes; two concurrent reauthentications mark only one; lock wait counts toward the window; window and
  age cut off at exactly ten minutes; the same `sub` from another issuer does not authenticate; the
  return does not mark if the session got a new token meanwhile or marking fails.
- `server/auth/session-lifecycle.test.ts`: session renewal does not touch the mark.
- `app/api/auth/oidc/start/route.test.ts`: `purpose=reauth` seals the session; without a session it
  redirects to sign-in; a down provider returns to the account.
- Walkthroughs: `e2e/cuenta.ts` (desktop and phone) and `e2e/entrar-con-proveedor.spec.ts`.

## For the tasks that follow

- A new screen showing or changing something sensitive on the account requires the same gate:
  `identifiedRecently(db, sesión)`, in `account.ts`, with the person, the session and the request
  cookie's token (`getPresentedSession()`). Never the mark read by session id alone: a request that read
  its session with the old cookie would pass as soon as the owner reauthenticates. If it changes
  something, it calls it inside its transaction with the session row already locked.
- The cookie token is not part of `CurrentSession`, which travels through the whole app: only
  `getPresentedSession()` (`service.readSession`) returns it, for comparison, never to store, log or
  send to a screen.
- Every password check made from a session counts against `sessionProofKey` with
  `SESSION_PROOF_THROTTLE`, not the sign-in keys.
- Only `markIdentified` sets the mark; it always issues a new token and only marks a session still
  holding the request's token. No sign-in sets it.
- A provider flow that must reauthenticate uses `begin(next, { reauth })`.
- The test provider can mimic an old provider: `authenticatedAt` on the person, `tamper.ignoreReauth`,
  `tamper.clockSkewSeconds`, and it records what it is asked in `authorizations`.

## Changes from the review

Reviewed by: Fable 5.2, high effort, on 23-Nov-2026 (review PR on `claude/arreglo-234`). It did not pass
clean: two serious findings, both fixed, each with a test that fails without the fix.

1. **A request with the old cookie could view and close as soon as the owner reauthenticated
   (phase-level: it opens access).** The mark and new token are set together on the same session id, and
   viewing, closing and marking looked only at that id. A request from whoever copied the cookie that
   had already read its (then valid) session and was still in flight found the session marked and
   passed. Reproduced against the database: the owner reauthenticates and, behind her, waiting on the
   same row, the close requested with the old cookie answers `{ ok: true, closed: 1 }` and closes her
   other session. main did not allow this: closing required the password. The copier need not hit the
   exact moment: sending closes in a row, queued on the session locks, until the owner reauthenticates
   is enough. It broke the sentence "the previous cookie opens nothing".
   - Fix: the request carries its cookie token (`getPresentedSession()`, `SessionRef`) and the gate
     compares it in the same statement that reads the mark (`standingOf`): for the list, outside a
     transaction; for the close, inside its own with rows locked. `markIdentified` marks only if the
     session still holds that token. The token does not enter `CurrentSession`.
   - Same cause, without opening access: two concurrent reauthentications from the same cookie both
     issued a new token. Measured: both succeeded, only one emitted a cookie and the other logged
     `auth.rotated_session_cookie_failed`. A browser left with a dead cookie was not reproduced, but
     that depended on response arrival order. Now only one marks; the other answers `session_closed` and
     emits nothing.
   - On the return from the provider, if the database fails while marking, the log records it (without
     the query's values) and the person returns to their account with the warning, instead of the error
     going uncaught.
   - Tests (`account.test.ts`): "una petición en curso con la cookie de antes no ve ni cierra cuando la
     dueña se identifica", "dos identificaciones a la vez desde la misma cookie: marca una sola, y su
     cookie es la que vale", and "quien vuelve a identificarse con la contraseña estrena token…", which
     used to close with the old reference and now requires that it does not. In `oidc.test.ts`: "si la
     sesión estrenó token mientras la vuelta estaba en curso, la vuelta no marca ni estrena otro" and
     "si marcar falla, la vuelta no marca…".
2. **Lock waits stretched the close window (phase-level by the letter: it breaks "at most 10 minutes";
   small in reach).** The comparison used `now()`, which inside a transaction is its start time. The
   close first waits for the session locks. Measured: with the mark 2 s from expiry and the close
   waiting 4 s on a row, it closed with the mark at 602 s. The stretch equals the wait.
   - Fix: `clock_timestamp()`, read after the locks are held.
   - Test: "lo que el cierre espera por un candado cuenta para el plazo: si vence esperando, no cierra".

**Missing tests for promise sentences** (the code was right; breaking it turned no test red). Added:

- the same `sub` on another issuer does not identify ("el mismo sub en otro emisor no es la identidad de
  la persona…");
- the age cutoff at exactly 600 s ("la edad se corta en diez minutos justos: 600 s sirve y 601 s no");
  the previous tests accepted any cutoff between 300 and 605 s;
- the size of the window ("el plazo es de diez minutos justos…"); the previous ones accepted a window
  between 9 and 11 minutes.

**Checked, no findings:** the 17 of 32 main tests in `account.test.ts` that the PR says fail, one by
one, for the stated reason; sign-in keeps its email and address limits (`throttle.ts` only adds a key
and `auth.test.ts` did not change); no other route, action or API lists or closes one's own sessions
(library routes are not exposed, and an administrator cannot close their own via the members screen);
the flow cookie cannot be altered or mixed with a sign-in; the log records no tokens; the
sensitive-routes command outputs 11 lines.

**Minor findings**, for an issue:

1. `markIdentified` does not check that the session is active: it marks and re-tokens an expired or
   pending row. Unreachable today (both paths read the session first), but the function is public.
2. `changeOwnPassword` (ADR 0112) re-tokens by session id, without comparing the request's token. A
   concurrent password change and reauthentication from one cookie can emit two cookies with only one
   valid; which one the browser keeps depends on arrival order.
3. An uncaught query error in a page or route is printed by the framework, not the log: the app has no
   `onRequestError`, and the message carries the query values. Those include the cookie token in the
   library's session read (pre-existing) and, since this review, in `/account`'s mark read. Not checked
   with the app running: from reading the code.
4. Up to the flow's lifetime (10 minutes) can pass between the provider issuing the token (`iat`) and
   the return without being subtracted from the mark. Declared under "What is assumed"; not fixed.
5. `listOwnSessions` reads the mark and list in two statements: if the mark expires between them, the
   list is still returned. Milliseconds.
6. The migration test plays the "old instance" with hand-written SQL, not old code. Enough for what it
   asserts (it neither sets nor clears the mark). While an old instance is alive, its screens list and
   close under the old rule: the deployment guide already asks to stop them first.

## What remains open

- Setting a new password after reauthenticating via the provider (for those who forgot it).
- Accepting, by configuration, a provider that does not send `auth_time`.
- An expired reauthentication flow returns to the sign-in screen, not the account.

## Migration and dependencies

One migration, `0036_session_identified_at`: nullable `session.identified_at`, no default or index.
Sessions opened before have no mark: they still work, but need reauthentication to view and close
sessions. An old instance writing sessions during deployment does not know the column: its sessions are
born unmarked, and renewing one does not erase an existing mark.
`packages/db/src/migration-0036.test.ts` tests it; without the "no default", its three tests go red. No
new dependencies.
