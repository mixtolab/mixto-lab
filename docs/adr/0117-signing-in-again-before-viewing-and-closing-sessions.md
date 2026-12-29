# 0117. Identifying again before seeing and closing sessions

Date: 2026-11-23. Status: accepted, reviewed. Fix (SA-15 of the
[control list](../security/checklist.md)). It touches sensitive paths:
`apps/web/src/server/auth/` (`account.ts`, `oidc.ts`, `oidc-http.ts`, `policy.ts`, `throttle.ts`,
`users.ts` and the test provider `testing/fake-oidc-provider.ts`), the route
`app/api/auth/oidc/start` and `packages/db/src/schema.ts` (a new column, with its migration). What
is marked as a proposal was not asked for.

## What changes from earlier ADRs

- [ADR 0060](0060-account-screen.md), "Closing asks to prove again
  who one is": the password is no longer typed on each closing and a "recent sign-in" no longer counts. Seeing the
  list also asks to identify oneself. The attempt limit of the current password no longer counts in
  the sign-in's keys (email and address): it counts in a key of the session. The reason with which
  0060 discarded a window is answered below, in "Why a window".
- [ADR 0015](0015-sign-in-with-an-oidc-provider.md): signing in with the provider has a second use,
  identifying again, with `prompt=login` and `max_age=0`.
- [ADR 0112](0112-session-lifetime-cap-and-previous-session.md): besides changing the password,
  identifying again gives the session a new token. It is minor 7 of another change.

## Decision

1. **Seeing and closing one's own sessions asks that the requesting session has identified itself at
   most 10 minutes ago** (`REAUTH_WINDOW_MS`, in `policy.ts`). The mark is a new column,
   `session.identified_at` (null: never). The database sets it with its time and compares it with its time:
   neither end comes from the app's clock. The session library does not know the column and does not touch it
   when renewing the session. The gate (`identifiedRecently`, in `account.ts`) asks two things at
   once: the recent mark and that the session still has the token the request's cookie brought
   (see "Changes from the review", point 1).
2. **Signing in does not count**, by any of the three paths: the password, `startSession` (invitation,
   first start) and the return from the provider. Every session is born without a mark. The only one that sets it is
   `markIdentified` (`account.ts`), which in the same instruction gives the session a new token, and
   only if the session still has the token the request brought: of two identifications at once
   from the same cookie, one marks.
3. **With the password** (`reidentifyWithPassword`): the current one is checked, the session is marked, a new
   token is issued and the new cookie is set. If the cookie cannot be set, the mark stays with a
   token nobody has: the person signs in again. It is noted, without the token.
4. **With the provider.** The account has a button that leads to the start route with
   `purpose=reauth`. The route asks for the session, and the person and the session go sealed in the flow's
   cookie, which the browser cannot change. The provider is asked for a new identification
   (`prompt=login`, and `max_age=0`, with which the standard obliges it to send `auth_time`). On the
   return:
   - the identity has to be already linked to that person: nothing is linked and the password is not
     asked for. Another person or an unlinked identity is rejected;
   - the token has to bring `auth_time`. Age = `iat − auth_time`, two times of the same clock, the
     provider's. Without `auth_time`, with `auth_time` later than `iat` or with an age of more than 600 s,
     it is rejected;
   - that the token is from now does not come from any time: it carries the flow's `nonce`, which lives 10
     minutes;
   - the session the browser's cookie brings has to be that of the flow, and still have the token
     of that cookie when marking;
   - the mark is `now() − age`: an identification from 5 minutes ago leaves a 5-minute window;
   - the return always goes to `/account`. A rejection returns to `/account?reauth=failed`, with a warning.
5. **The attempt limit** (`SESSION_PROOF_THROTTLE`): a single counter per session,
   `r:<id de la sesión>` (`sessionProofKey`), to identify again and to change the
   password. Ten failures between the two in 15 minutes block both for 15 minutes in that session. The
   key is the session's number, not its token: issuing a new token does not reset it. Getting it right deletes it.
   As at sign-in, the attempt is counted before checking, so that a burst does not exceed the
   maximum. It does not count in the email or the address.
6. **The limit another person provokes, and the owner's way out.**
   - The failures of the sign-in screen, which anyone provokes with the person's email, no longer
     touch this counter. Before (0060) ten failures at sign-in also blocked the password
     change and the closing of sessions. Now the owner, with her session, identifies herself, sees and closes.
   - Whoever has a copy of the cookie shares the session and its counter: they can leave it blocked 15
     minutes and repeat it. The way out is **to sign out and sign in again**: signing out closes the session, and with it
     the copy; the new session has its own counter. **The provider** also works for them, which tries
     no password and does not look at the counter. And another session of theirs, from another browser, has
     its own counter.
   - If whoever copied the cookie also blocks sign-in with the email (it could already be done before this),
     the owner still has the provider, the email link if the installation has email, an
     administrator who closes their sessions and the console.
7. **Whoever forgot the password and signs in with the provider has a way out from the app.** The provider
   button appears to whoever has a linked provider identity, whether or not they have a password.
   Choosing a new password this way remains open.
8. **Whoever has neither password nor provider identity** sees that from there they cannot confirm and
   that an administrator can close their sessions.
9. **Closing looks at the mark inside the transaction**, with the person's sessions taken with a
   lock (order of ADR 0060/0112) and with the time of that moment (`clock_timestamp()`), not that of the
   start of the transaction: what the closing waited for the locks counts towards the deadline.
   `markIdentified` is an `UPDATE` of a single row: it forms no cycle with anyone.
10. **The account asks the provider nothing to draw itself.** The button comes from the rows of
    the person's accounts (`identificationOptions`). A provider that is down or hung does not delay the
    screen. Who identifies is checked by the return, with the issuer the provider publishes
    (it can be written differently from the configured one, for example without the trailing slash).

## Why a window

ADR 0060 discarded "a recent sign-in window also for whoever has a password: asking for it
at the moment is stronger, and a freshly copied session does not get through". The window here is another
thing: it is not opened by signing in, but by an identification made from the session, and that identification
gives the session a new token. A cookie copied before, also one copied right after
signing in, becomes useless. The cost is the one declared: whoever copies the new cookie within the following 10
minutes sees and closes sessions until the mark expires. For that they have to hold the
browser at that moment.

## What is assumed

- **A provider that does not respect `prompt=login`** can return the session the person already had
  open there, with its true `auth_time`. It passes if that sign-in is at most 600 s old, and the window
  shortens by the same amount (`identified_at = now() − (iat − auth_time)`). It goes together with "signing in does not
  count": an `auth_time` of an old sign-in cannot pass itself off as a new identification. If it
  fails, whoever has the person's computer with the provider's session open identifies themselves as
  them, which is the same case ADR 0060 already left open.
- **A provider that does not send `auth_time`.** Whoever signs in only with it loses today's way out (the
  "recent sign-in" of up to 10 minutes of 0060). They are left with an administrator, the email link
  if there is email, and the console. Nothing is lost: they just do not see or close their sessions from the app.
- **Between the issue of the token and the return.** The age is measured up to `iat`. What passes between `iat`
  and the return to the app is not discounted from the mark; the life of the flow bounds it (10 minutes, with the
  app's clock). With a provider that issues the token when exchanging the code, as the standard does,
  they are milliseconds. With one that put in `iat` the time it handed out the code, the window
  could start up to 10 minutes after the real identification.
- **Clocks.** The age is a subtraction of two times of the provider. The two ends of the window are the
  database's. Two times still come from the app's clock: the life of the flow cookie (10
  minutes, as in every sign-in with the provider) and the window of the attempt limit (as at
  sign-in). Besides, the library rejects a token expired according to the app's clock: a provider
  lagging more than the life of its tokens lets nobody sign in or identify. It fails closed.
- **Counting before checking** (minor 3 of another change, here in the session's counter): more than ten
  correct identifications at once from the same session block that session for 15 minutes. A
  person does not do that; if it happens, the way out is that of point 6.
- **A flow cookie without the `reauth` field** (those from before this) is always a normal
  sign-in. An identification flow that expires cannot be read, so it returns like a rejected
  sign-in: to the sign-in screen with its warning, not to the account.
- **The provider button** appears to whoever has an identity of any issuer. If the
  installation changed provider and the person only has an identity of the previous one, the return
  tells them that the provider did not confirm. It identifies nobody.

In no case is a datum lost or corrupted: the worst is not being able to see or close sessions from
the app for a while, or seeing and closing one's own.

## Discarded

- Asking for the password on each closing (0060): whoever has no password was left with a sign-in that
  proves nothing to the provider, and seeing the list asked for nothing.
- That signing in counts: a cookie copied right after signing in would see and close sessions.
- Passing `maxAge` to the library or comparing `auth_time` with the app's or the database's time: the
  answer would depend on the clocks agreeing.
- Keeping counting failures in the email and the address: anyone with the email closed the
  owner's way out.
- Reading the provider's description to decide the button: a hung provider delayed the account
  up to 10 s on each load.

## Tests

- `server/auth/account.test.ts`, against the database: seeing and closing without identifying do nothing;
  signing in with the password or with `startSession` does not mark; past the deadline it stops being seen, and the
  database measures it even if the app's clock is off by an hour either way; identifying issues
  a new token and the previous cookie does not get in; the mark of another session is no good; a closed or someone else's session
  is not marked; if the cookie fails the mark stays; the shared counter (six and four block
  both); issuing a new token does not reset it; ten failures at sign-in do not prevent the owner from
  identifying, seeing, closing and changing the password; a copy of the cookie that exhausts the counter,
  and the way out (signing out and signing in again); one session does not block another; a burst does not exceed the
  maximum; getting it right deletes the count.
- `server/auth/oidc.test.ts`, with the test provider: what the provider is asked (and that a
  normal sign-in does not ask it); the return marks the same session, issues a new token and opens no other; signing in
  with the provider does not count; the mark discounts the age; an identification of more than 10 minutes,
  without `auth_time`, with a later `auth_time` or one that is not a number does not mark; another person or an
  unlinked identity neither identifies nor links; another session in the browser does not mark; canceling at
  the provider; a flow cookie without the request is a normal sign-in; the provider's and the
  app's clocks skewed; whoever forgot the password identifies with the provider and closes; the exhausted
  counter does not slow down the provider; the issuer written differently.
- From the review, in those two files: a request in flight with the previous cookie neither sees nor
  closes; two identifications at once mark only one; the wait for a lock counts towards the
  deadline; the deadline and the age are cut at exactly ten minutes; the same `sub` of another issuer does not
  identify; the return does not mark if the session got a new token on the way or if marking fails.
- `server/auth/session-lifecycle.test.ts`: renewing the session does not touch the mark.
- `app/api/auth/oidc/start/route.test.ts`: `purpose=reauth` seals the session; without a session it sends to
  sign in; a provider that is down returns to the account.
- Walks: `e2e/cuenta.ts` (desktop and phone) and `e2e/entrar-con-proveedor.spec.ts`.

## For the tasks that follow

- A new screen that shows or changes something sensitive of the account asks for the same gate:
  `identifiedRecently(db, sesión)`, in `account.ts`, with the person, the session and the token of the
  request's cookie (`getPresentedSession()`). Never the mark read by the session's number
  alone: a request that read its session with the previous cookie would get through as soon as the owner
  identifies herself. If it changes something, it calls it inside its transaction and with the session row already taken
  with a lock.
- The cookie's token does not go in `CurrentSession`, which travels through the whole app: only
  `getPresentedSession()` (`service.readSession`) brings it, and it is for comparing it, not for storing it, noting it
  or sending it to a screen.
- Every password test done from a session counts in `sessionProofKey` with
  `SESSION_PROOF_THROTTLE`, not in the sign-in's keys.
- Nothing but `markIdentified` sets the mark, it always issues a new token and only marks the session that
  still has the request's token. No sign-in sets it.
- A provider flow that has to identify again uses `begin(next, { reauth })`.
- The test provider can act as an old provider: `authenticatedAt` on the person,
  `tamper.ignoreReauth`, `tamper.clockSkewSeconds`, and it notes what it is asked in `authorizations`.

## Changes from the review

Reviewed by: Fable 5.2, high effort, on 23-Nov-2026 (review PR on `claude/arreglo-234`). It did not
pass without serious ones: two, both fixed, each with a test that fails without the fix.

1. **A request with the previous cookie saw and closed as soon as the owner identified herself (of the
   phase: it opens an access).** The mark and the new token are set together on the same session
   number, and seeing, closing and marking looked only at that number. A request from whoever copied the cookie that
   had already read its session (still valid) and was still in progress found the session marked and
   got through. Reproduced against the database: the owner identifies herself and, behind her, waiting for the same
   row, the closing asked with the previous cookie answers `{ ok: true, closed: 1 }` and closes her
   other session. In main that did not happen: closing asked for the password. Whoever copied the cookie does not need to
   hit the moment: it is enough to send closings in a row, which queue on the sessions'
   locks, until the owner identifies herself. It broke the sentence "the previous cookie opens nothing".
   - Fix: the request carries its cookie's token (`getPresentedSession()`, `SessionRef`) and the
     gate compares it in the same instruction that reads the mark (`standingOf`): the list, outside a
     transaction; the closing, inside its own and with the rows taken. `markIdentified` marks only
     if the session still has that token. The token does not go into `CurrentSession`.
   - The same cause, without opening anything: two identifications at once from the same cookie
     both issued a new token. Measured: both answered well, only one emitted a cookie and the other
     noted `auth.rotated_session_cookie_failed`. It was not reproduced that the browser was left with a
     dead cookie, but it depended on the order of arrival of the responses. Now only one marks; the
     other answers `session_closed` and emits nothing.
   - On the return from the provider, if the database fails when marking, it is noted by the log (which does not
     write the query's values) and the person returns to their account with the warning, instead of
     leaving the error uncaught.
   - Tests (`account.test.ts`): "una petición en curso con la cookie de antes no ve ni cierra
     cuando la dueña se identifica", "dos identificaciones a la vez desde la misma cookie: marca una
     sola, y su cookie es la que vale", and "quien vuelve a identificarse con la contraseña estrena
     token…", which before closed with the previous reference and now requires that it does not. In `oidc.test.ts`:
     "si la sesión estrenó token mientras la vuelta estaba en curso, la vuelta no marca ni estrena
     otro" and "si marcar falla, la vuelta no marca…".
2. **The wait for a lock lengthened the closing's deadline (of the phase by the letter: it breaks "at
   most 10 minutes"; its reach is small).** The comparison used `now()`, which inside a
   transaction is the time it started. The closing first waits for the sessions' locks.
   Measured: with the mark 2 s from expiring and the closing waiting 4 s for a row, it closed with the mark at
   602 s. The lengthening is whatever the wait lasts.
   - Fix: `clock_timestamp()`, read with the locks already taken.
   - Test: "lo que el cierre espera por un candado cuenta para el plazo: si vence esperando, no
     cierra".

**Tests that were missing for sentences of the promise** (the code was right; breaking it, no
test went red). They were added:

- the same `sub` on another issuer does not identify ("el mismo sub en otro emisor no es la identidad de
  la persona…");
- the age cut at exactly 600 s ("la edad se corta en diez minutos justos: 600 s sirve y
  601 s no"); the previous tests accepted any cut between 300 and 605 s;
- the size of the window ("el plazo es de diez minutos justos…"); the previous ones accepted a
  window of between 9 and 11 minutes.

**Checked without findings:** the 17 of 32 of main's tests of `account.test.ts` that the PR says
fail, one by one, and for the reason it says; sign-in keeps its limit by email and by
address (`throttle.ts` only adds a key and `auth.test.ts` did not change); there is no other route, action
or API that lists or closes one's own sessions (the library's routes are not published, and an
administrator cannot close theirs through the members screen); the flow cookie cannot
be changed or mixed with a sign-in; the log writes no tokens; the sensitive routes
command gives 11 lines.

**Minor ones**, for an issue:

1. `markIdentified` does not look at whether the session is current: it marks and issues a new token on an expired or
   pending row. Today it is not reached (both paths read the session first), but the function is public.
2. `changeOwnPassword` (ADR 0112) issues a new token by the session's number, without comparing the request's
   token. A password change and an identification at once from the same cookie
   can leave two cookies emitted and only one valid; which one stays in the browser depends on the
   order of arrival.
3. An uncaught query error in a page or a route is printed by the framework, not the
   log: the app has no `onRequestError`, and the error message carries the values of the
   query. Among those values is the cookie's token in the read of the session the
   library does (from before) and, since this review, in the read of the mark of `/account`. It was not
   checked with the app running: it comes from reading the code.
4. Between the issue of the provider's token (`iat`) and the return up to the life of the flow
   (10 minutes) can pass without being discounted from the mark. It is declared in "What is assumed"; it was not fixed.
5. `listOwnSessions` reads the mark and the list in two instructions: if the mark expires between the two,
   the list comes out all the same. They are milliseconds.
6. The migration test plays "old instance" with hand-written SQL, not with the old
   code. It is enough for what it asserts (it neither sets nor deletes the mark). As long as an old instance is still
   alive, its screens list and close with the previous rule: the deployment guide already asks to
   stop them first.

## What remains open

- Choosing a new password after identifying with the provider (whoever forgot it).
- Accepting, by configuration, a provider that does not send `auth_time`.
- An expired identification flow returns to the sign-in screen, not to the account.

## Migration and dependencies

One migration, `0036_session_identified_at`: the column `session.identified_at`, null, without a default
value or index. Sessions opened before are left without a mark: they still work to sign in,
but have to identify again to see and close sessions. An old instance that writes
sessions during the deployment does not know the column: its sessions are born without a mark, and renewing one does not
delete the one it had. `packages/db/src/migration-0036.test.ts` tests it; without the "no default
value", its three tests go red. No new dependencies.
