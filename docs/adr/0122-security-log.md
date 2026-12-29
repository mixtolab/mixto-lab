# 0122. Security log: sign-ins, sign-outs, failed attempts and denied permissions

Date: 2026-11-23. Status: accepted, reviewed. Fix (SR-07 of the
[control list](../security/checklist.md)). It touches sensitive paths:
`apps/web/src/server/auth/` (`service.ts`, `throttle.ts`, `auth.ts`, `instance.ts`, `policy.ts`, and
`security-log.ts` and `denied.ts` new). What is marked as a proposal was not asked for.

## What changes from earlier ADRs

- [ADR 0003](0003-configuration-errors-and-logging.md): the technical log gains four events and a
  volume limit for the security ones. The format (one JSON line, secrets covered by
  `redact`) does not change.
- [ADR 0011](0011-audit-log.md): does not change. Here it is said why none of these events goes to
  `audit_log`.
- [ADR 0007](0007-authentication.md): the block (`auth.sign_in_blocked`) and the unresolved address
  warning (`auth.address_unresolved`) no longer leave one line per request: they go through the limit
  of this ADR (the second, since the review). Caps, keys and answers of the attempt limit do not
  change.

## Decision

### The events

Four new events in the technical log. The earlier ones (`auth.sign_in_blocked`,
`auth.oidc.signed_in`, `auth.oidc.rejected`, `request.cross_site_rejected`,
`jobs.tick_unauthorized`, …) keep their names.

| Event                 | Level | When                                                                                                                                                                                                             |
| --------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth.signed_in`      | info  | A person signed in: with a password (`method: password`) or with a session opened without a password (`method: session_start`: first startup, invitation, the provider's callback).                              |
| `auth.signed_out`     | info  | A person with a session signed out. Signing out without a session is not a sign-out.                                                                                                                             |
| `auth.sign_in_failed` | warn  | An attempt with a password that did not get in (`invalid_credentials`), or a sign-in the library took as good but that stopped being valid because the password changed at the same time (`session_superseded`). |
| `authz.denied`        | warn  | A denied permission: a `403` of a route (`via: api`), of a server action (`via: action`) or the "no permission" screen (`via: page`).                                                                            |

Fields: `userId` (the account's id; never the email), `workspaceId` and `slug` (only in
`authz.denied`: a sign-in or a failure do not belong to a workspace), `action` and `reason` (the permission and the
reason of the decision), `httpMethod` (that of the request), `route`, `requestId` and `address`. The address comes out only if the
installation said which header it comes from (`CLIENT_IP_HEADER`), the same as in the audit and the attempt
limit: without that anyone invents it. In `auth.sign_in_failed`, `known` says whether the email
typed had an account; if it does, its `userId` goes.

**To count all sign-ins look at `auth.signed_in`.** `auth.oidc.signed_in` still exists
and carries something that one does not (`linked`), but each sign-in with the provider leaves both: one for the
provider's callback, another because the session was opened. It is not a mistake to count them separately.

### Never a secret (the rule and its test)

- **A closed list of fields.** Each event is built with the fields above and nothing more. The request, the body, the headers or `error.message` are not dumped.
  `action` and `reason` pass only if
  they have the shape of a code (letters, numbers and `._:-`, up to 80): a free text in the details of an
  error does not reach the log.
- **The email typed by whoever fails is not noted, nor its fingerprint.** An unsalted fingerprint of a secret
  pasted by mistake in that field is guessed offline. Instead the account is looked up by email
  (always, whether it exists or not) and only its `userId` is noted if it exists. A failure with an email that does not exist
  says `known: false` and nothing more.
- **The route**: without address parameters; the single-use routes (`/invite/…`,
  `/reset-password/…`) with their token covered (`pathForLog`); and a segment that does not have the shape of
  an identifier or a name (long or with symbols) is replaced by `[x]`. The rest keeps going through
  `redact`. What remains: a short segment of letters and numbers that someone types in an address
  is noted. It is noted only if the person is a member of the workspace (if not, it is a `404` and there is no event).
- **Tests**: in `security-events.test.ts` a password pasted in the email field, the
  password, the session token and the email never appear in the log, nor their `sha256`; in
  `security-denied.test.ts` the body, the cookie, the authorization header and the address
  parameters neither; in `security-log.test.ts` an error with free-text details.

### Where they are born: a single point per event

- `auth.signed_in`, `auth.sign_in_failed`, `auth.signed_out`: in `service.ts`, not in the library's
  hook. The library sees a good sign-in that `stillValid` can invalidate afterwards; the service
  sees the final result. The library is not published (there is no `/api/auth`), so every sign-in and every
  sign-out goes through the service. Signing in with the provider asks for the password through the same
  `signIn` (`confirmLink`) or opens a session through `startSession`: without duplicating.
- `auth.sign_in_blocked`: it is still born in the attempt limit (`throttle.ts`), but now it goes
  through the same log and its cap.
- `authz.denied`: where the `403` **becomes an answer or a notice**, not where it is thrown (`core` throws
  `forbidden` from ten places, and some are caught by the service itself, which handles them: they would be
  false `403`s). Three boundaries, one function: `SecurityLog.registerDenied` marks the error and, if the
  same error goes through two boundaries, a single line remains.
  - The API routes: `handleApi`, in `api.ts`.
  - The server actions: `registerActionDenied` (`denied.ts`), called from the error mapping
    of the settings actions and from the action of accepting an invitation.
  - The screens: the `Forbidden` component is the only place where "no permission" is drawn and
    it notes before drawing. Each page passes it `ctx` and the `permission` that was missing. It is not noted in
    `ctx.allowed`, because the menu also uses it to hide entries, and that is not a denied
    permission. A page drawn twice in the same request notes once.
> **Note of 2026-11-26 (ADR 0162).** There is a fourth boundary: `runComparedQuery`
> (`query-compare.ts`) returns a `403` as a notice of a shape inside an answer that does arrive,
> and that does not go through `handleApi`. It notes it there, with the problem's reason, one line per reason and per
> request, and with `via: api`.

- **The guard test** (`security-log.guard.test.ts`) fails if: an event name is written outside
  `security-log.ts` and `policy.ts`; a file handles a `"forbidden"` without calling `registerDenied`;
  an API route of a workspace does not use `handleApi`; `errorResponse` is called from another file;
  a route outside a workspace's API returns a `403` on its own; the language key of
  "no permission" is written outside `Forbidden`; or a page uses `<Forbidden />` without `ctx` and
  `permission`.

### The volume

Whoever tries thousands of passwords or gropes thousands of routes would generate thousands of lines. The limit is
**per process and in memory**, without a table or writes to the database on the attacker's hot path
(`SECURITY_LOG_LIMITS` in `policy.ts`, constants, not configuration):

- Per event, in windows of 60 s: each subject (the `userId`; if there is none, the address; if not, a
  common subject) has a quota of lines with detail (10; for `auth.sign_in_blocked`, 1), and the
  event has a global cap (200; 1000 for sign-ins and sign-outs; 100 for blocks).
- Each event has its own: a spray of one does not spend the quota of the others.
- What goes past the cap is not written: it is counted. The first suppressed line of the window leaves a
  `security_log.limited` line (which event, by which quota and how much it is worth); on closing the window
  **one** `security_log.summary` line comes out with how many were written and how many suppressed, by
  subject and by global cap. The summary comes out with the next event of that name or, if none
  arrives, with a clock that does not keep the process alive.
- Memory does not grow with whoever probes: up to 10,000 subjects are remembered per window; the others
  share a common bucket with its own quota.

**What this does not give, said clearly:**

- **A spray that fills the global cap of an event covers the detail of the other subjects of that
  event in that window.** They are counted (the summary says how many), not detailed. So as not to lose
  the trace of a specific account, the attempt block (`auth.sign_in_blocked`) and the sign-ins
  have their own cap, and the sign-in limit per email and per address (10 and 30 in 15 minutes)
  bounds the failures per account: the five attempts below an account's block fall within
  the quota of its subject. But with a spray of thousands of emails from different addresses, another
  person's attempt in that window is counted and not detailed. That is the choice: bounding the
  disk above detailing everything.
- **The cap is per process.** With several processes, the maximum of lines per window is the cap times the
  number of processes. It is a bound, not an exactness.
- **The summary of the last window may not be written** if the process dies before it closes.
  The `security_log.limited` line already said that limiting had started.

### `audit_log`: none

- `audit_log` is one row per **change**, written in the same transaction as the change, with a closed
  list of actions, per workspace, and whoever has `audit.view` sees it (ADR 0011). A sign-in, a
  sign-out or a `403` change nothing.
- A sign-in and a failure with an unknown email belong to no workspace.
- The table is append-only (triggers prevent deleting and pruning). Thousands of rows from whoever
  tries passwords would fill a table that cannot be cleaned and that the administrator sees.
- The security alerts of F4 (S8) will read from the technical log or decide on their own table, with its
  retention.

### What does not go in

- **The `404`s** of whoever is not a member of a workspace: its existence is not confirmed, and it is not noted either.
- **The proofs of who one is** from an open session (the password when identifying again or
  when changing it) and the attempts to recover the password are not sign-ins: they stay as they are.
- **`auth.address_unresolved`** (the installation asked to limit by address and the request does not
  bring it) was left once per request, without a cap. The review passed it through the same limit (see
  "Changes from the review", point 3).

## Main's tests that change by design

None. The block (`auth.sign_in_blocked`) no longer writes one line for each blocked request,
but one per account and window plus the summary; main's test that looks for that line still passes
(the first one comes out). Main's tests that build `createAuthService(auth, db)` or
`createAuth({...})` without the log are unchanged: they create one of their own. The 1838 tests of the
`web` package, with main's untouched, pass.

## For the tasks that follow

- **Another change** (attempt limit on the provider's callback and on connection tests) touches
  `auth/` and probably `throttle.ts`: a new block is noted with
  `securityLog.signInBlocked` (not with `logger.warn`), with its subject, and adds its cap to
  `SECURITY_LOG_LIMITS` if it is a new event. A new sign-in failure is noted with
  `signInFailed`.
- **A new 403** needs nothing if it goes through `handleApi`, through the error mapping of an action
  that calls `registerActionDenied` or through `<Forbidden ctx permission>`. The guard test warns if
  a `403` is handled in a file without going through there.
- **The security alerts of F4 (S8)** start from `auth.signed_in`, `auth.sign_in_failed`,
  `auth.sign_in_blocked` and `authz.denied`, and from `security_log.summary` to know how much was not
  detailed.
- **A new security event** is added to `SECURITY_LOG_LIMITS` and to `SecurityLog`; nothing is
  written with a loose `logger.warn`.

## Changes from the review

Reviewed by: Fable 5.2, high effort, on 23-Nov-2026 (review PR on `claude/arreglo-162`). It did not
pass without serious ones: three, all three fixed, each with a test that fails without the fix. The
yardstick was the promise of the assignment (six sentences); another pending item has no comments with another.

1. **A sign-out that did not close the session was noted as a sign-out (of maintenance).** `signOut`
   read the session, called the library and noted `auth.signed_out` if the reading had
   found someone. The library catches the error of its delete and goes on as if it had gone
   well, so with a database that reads but does not delete, the sign-out line remained and the session
   stayed alive. Reproduced with a trigger that rejects the delete on `session`. Now, after the
   library, the service looks in the database whether the row of that token is still there: it is noted only if it is
   no longer there, and if it cannot be known (the database does not answer) it is not noted. **What does not change here:** the
   answer to the person (they still receive the 303 and the deleted cookie) and its texts belong to another change.
   (Closed afterwards by [ADR 0245](0245-without-deleting-the-session-there-is-no-sign-out.md): if the delete
   fails, there is no deleted cookie or sign-out, and the person sees it.)
   Meanwhile, of a sign-out that did not close what remains is the `auth.library` line with the error of the
   delete, not an event of its own. Two sign-outs at once with the same cookie can leave two lines:
   both asked to sign out with a valid session and both ended with the session closed.
2. **Repeating the `x-request-id` served to hide (of the phase: a 403 that leaves no event).**
   So as not to note twice a screen drawn twice in the same request, `denied`
   remembered `requestId|ruta|permiso` and discarded what was repeated **without counting it**. But `proxy.ts`
   keeps the `x-request-id` sent by whoever asks. With a fixed identifier, whoever probes a
   screen 25 times left one line and no summary; and the key did not carry the person: another
   person with the same identifier, route and permission left no line at all. Now the discard
   lives in `registerPageDenied` (`denied.ts`) and its key is the headers object that the framework
   delivers, a single one per request and that nobody outside chooses (it is kept in a `WeakMap`: it goes
   with the request, without memory to bound). `SecurityLog.denied` no longer discards anything: what is not
   written went past the quota and is counted. **Assumption, in both directions:** the framework
   delivers one headers object per request, the same throughout it and different between requests
   (Next 16.4.6: `createRequestStore` builds it once per request and `headers()` always resolves to
   that one; read in its code). If it stopped being the same within one request, a screen
   drawn twice would be noted twice, which go through the quota: nothing is lost. If two
   requests got to share it, the second equal denial of the same person would be discarded
   without counting, which is the fault of this point: on upgrading the framework's version it has to be
   looked at again. In the walks, against the real server, the visit of whoever cannot see
   members left a single line.
3. **Whoever tries thousands of passwords still left a line per attempt (of maintenance).**
   The cap of `auth.sign_in_failed` did not bound the log: for each failed attempt the library
   writes its own line (`auth.library`, "User not found" or "Invalid password", level `warn`),
   without a cap, and with `CLIENT_IP_HEADER` set and without the header in the request
   `auth.address_unresolved` also came out. Measured: 305 attempts, 626 lines. Both now go through
   `SecurityLog`, with their row in `SECURITY_LOG_LIMITS`: `auth.library` with a quota per message
   (10 per window; 100 in total; the key is the start of the message, up to 120 characters) and
   `auth.address_unresolved` with a single common quota (10). What is suppressed comes out in
   `security_log.summary`, like the rest. The same 305 attempts leave 43 lines. `throttle.ts`
   no longer receives the `logger`: everything it writes goes through `SecurityLog`. Caps, keys and answers
   of the attempt limit do not change. **Main's test:** none changes. The one of `auth.test.ts` that
   counts ten address warnings in ten requests still passes because the quota is ten; if
   someone lowers that quota, that test changes by design and it has to be declared.

Checked without a finding: looking up the account on failure makes the same query whether the
email exists or not, and the answer is the same; the address header goes through the library's rule, which
only lets well-formed addresses through (a built text does not reach the `address` field or the key of the
quota); `throttle.ts` keeps caps, keys and answers; the connections and datasets pages
ask again for the same permission they already looked at, so they only reach a `forbidden` if the permission
changes between two readings; and the queue checks on accepting the same as on running.

What remains open (minor ones and what is not from this task; the orchestrator turns them into issues):

- Closed afterwards: `request.cross_site_rejected` (the `403` of `proxy.ts`) goes through `SecurityLog`,
  with a single quota of 20 lines per window for all origins, and the `Origin` header is cut
  at 200 characters.
- With `LOG_LEVEL=warn` sign-ins and sign-outs (level `info`) are not written, and the limit
  counts them as written all the same.
- The summary is closed by a clock that looks at the machine's time: if that time goes back within the
  window, the clock does not close it and the summary waits for the next security event.
- A correct sign-in whose session was closed before becoming current is noted as
  `invalid_credentials`, not as `session_superseded`.
- If re-reading the password fails after the library opened the session, the sign-in
  throws and no `auth.signed_in` remains (not reproduced).
- `auth.previous_session_closed`, `auth.sessions_evicted` and `auth.password_rehashed` come out one per
  sign-in, without a cap: only whoever has a valid password reaches them.
- The route of an `authz.denied` of an action is the address the submission was sent to, chosen by
  whoever calls (within what `routeForLog` allows); what identifies what was denied is `action`.
- The guard test is dodged with a `"use server"` that is not at the start of the file (after a
  comment or inside a function), with a `status === 403` written by hand or from
  `components/` and `lib/`. Today nothing escapes that way.
- Of the new tests, four of the guard also pass with main's code (the
  gate says so: 50 new, 46 fail with main): they look after something that was already met.
- What the PR already left open is still the same: the queue job that fails with `forbidden` when
  running (`query-jobs.ts`), a `403` thrown by a page without going through `<Forbidden>` and the `404`s
  of whoever is not a member.
