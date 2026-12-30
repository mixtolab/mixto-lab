# 0122. Security log: sign-ins, sign-outs, failed attempts and denied permissions

Phase and task: F1

Date: 2026-11-23. Status: accepted, reviewed. Fix (SR-07 of the
[control list](../security/checklist.md)). It touches sensitive paths:
`apps/web/src/server/auth/` (`service.ts`, `throttle.ts`, `auth.ts`, `instance.ts`, `policy.ts`, and
`security-log.ts` and `denied.ts` new). Anything marked as a proposal was not requested.

## What changes from earlier ADRs

- [ADR 0003](0003-configuration-errors-and-logging.md): the technical log gains four events and a volume
  limit for security ones. The format (one JSON line, secrets masked by `redact`) is unchanged.
- [ADR 0011](0011-audit-log.md): unchanged. This ADR explains why none of these events goes to
  `audit_log`.
- [ADR 0007](0007-authentication.md): the block (`auth.sign_in_blocked`) and unresolved-address warning
  (`auth.address_unresolved`) no longer emit a line per request: they go through this ADR's limit (the
  latter since the review). The attempt limit's caps, keys and responses are unchanged.

## Decision

### The events

Four new technical log events. Existing ones (`auth.sign_in_blocked`, `auth.oidc.signed_in`,
`auth.oidc.rejected`, `request.cross_site_rejected`, `jobs.tick_unauthorized`, …) keep their names.

| Event                 | Level | When                                                                                                                                                                                                             |
| --------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth.signed_in`      | info  | A person signed in: with a password (`method: password`) or with a session opened without a password (`method: session_start`: first startup, invitation, the provider's callback).                              |
| `auth.signed_out`     | info  | A person with a session signed out. Signing out without a session is not a sign-out.                                                                                                                             |
| `auth.sign_in_failed` | warn  | An attempt with a password that did not get in (`invalid_credentials`), or a sign-in the library took as good but that stopped being valid because the password changed at the same time (`session_superseded`). |
| `authz.denied`        | warn  | A denied permission: a `403` of a route (`via: api`), of a server action (`via: action`) or the "no permission" screen (`via: page`).                                                                            |

Fields: `userId` (the account id; never the email), `workspaceId` and `slug` (only in `authz.denied`:
sign-ins and failures belong to no space), `action` and `reason` (the permission and the decision's
reason), `httpMethod` (the request's), `route`, `requestId` and `address`. The address is only logged if
the installation declared which header carries it (`CLIENT_IP_HEADER`), as in audit and attempt
limiting: otherwise anyone can forge it. In `auth.sign_in_failed`, `known` says whether the typed email
had an account; if so, its `userId` is included.

**To count all sign-ins use `auth.signed_in`.** `auth.oidc.signed_in` remains, carrying something the
former lacks (`linked`), but each provider sign-in emits both: one for the callback, one because a
session opened. Counting them separately is not an error.

### Never a secret (rule and test)

- **A closed field list.** Each event is built from the fields above only. Request, body, headers and
  `error.message` are never dumped. `action` and `reason` pass only if code-shaped (letters, numbers and
  `._:-`, up to 80): free text in error details never reaches the log.
- **Neither the failed attempt's typed email nor its hash is logged.** An unsalted hash of a secret
  mistakenly pasted into that field can be guessed offline. Instead the account is looked up by email
  (always, existing or not) and only its `userId` is logged if it exists. A failure with an unknown
  email says just `known: false`.
- **Route**: no URL parameters; single-use routes (`/invite/…`, `/reset-password/…`) with tokens masked
  (`pathForLog`); and segments not shaped like an identifier or name (long or with symbols) replaced by
  `[x]`. The rest still passes through `redact`. Residual: a short alphanumeric segment typed into a URL
  is logged, only if the person is a space member (otherwise `404`, no event).
- **Tests**: in `security-events.test.ts`, neither a password pasted into the email field, the password,
  the session token nor the email (or their `sha256`) appear in the log; in `security-denied.test.ts`,
  nor the body, cookie, authorization header or URL parameters; `security-log.test.ts` covers an error
  with free-text details.

### Where events originate: one point per event

- `auth.signed_in`, `auth.sign_in_failed`, `auth.signed_out`: in `service.ts`, not in the library's
  hook. The library sees a successful sign-in that `stillValid` may later invalidate; the service sees
  the final result. The library is not exposed (no `/api/auth`), so every sign-in and sign-out goes
  through the service. Provider sign-in asks for the password via the same `signIn` (`confirmLink`) or
  opens a session via `startSession`: no duplication.
- `auth.sign_in_blocked`: still originates in the attempt limit (`throttle.ts`), but now passes through
  the same log and cap.
- `authz.denied`: where the `403` **becomes a response or notice**, not where thrown (`core` throws
  `forbidden` from ten places, some caught and handled by the service itself: they would be false
  `403`s). Three boundaries, one function: `SecurityLog.registerDenied` marks the error, so one crossing
  two boundaries leaves a single line.
  - The API routes: `handleApi`, in `api.ts`.
  - The server actions: `registerActionDenied` (`denied.ts`), called from the settings actions' error
    mapping and from the accept-invitation action.
  - The screens: the `Forbidden` component is the only place "no permission" renders, and it logs before
    rendering. Each page passes it `ctx` and the missing `permission`. `ctx.allowed` does not log, since the
    menu also uses it to hide entries, which is not a denial. A page rendered twice in one request logs
    once.
> **Note of 2026-11-26 (ADR 0162).** There is a fourth boundary: `runComparedQuery` (`query-compare.ts`)
> returns a `403` as a per-shape notice inside a response that does arrive, bypassing `handleApi`. It
> logs there, with the problem's reason, one line per reason per request, `via: api`.

- **The guard test** (`security-log.guard.test.ts`) fails if: an event name appears outside
  `security-log.ts` and `policy.ts`; a file handles `"forbidden"` without calling `registerDenied`; a
  space API route does not use `handleApi`; `errorResponse` is called from another file; a route outside
  a space's API returns its own `403`; the "no permission" translation key appears outside `Forbidden`; or a
  page uses `<Forbidden />` without `ctx` and `permission`.

### The volume

Trying thousands of passwords or probing thousands of routes would generate thousands of lines. The
limit is **per process, in memory**, with no table or database writes on the attacker's hot path
(`SECURITY_LOG_LIMITS` in `policy.ts`, constants, not configuration):

- Per event, in 60 s windows: each subject (the `userId`, else the address, else a shared subject) gets
  a quota of detailed lines (10; 1 for `auth.sign_in_blocked`), and the event a global cap (200; 1000
  for sign-ins and sign-outs; 100 for blocks).
- Each event has its own: a flood of one does not consume others' quota.
- Over the cap, lines are counted, not written. The first suppressed one in a window emits
  `security_log.limited` (event, which quota and value); when the window closes, **one**
  `security_log.summary` line reports how many were written and suppressed, per subject and global cap.
  The summary is emitted with the next event of that name or, failing that, by a timer that does not
  keep the process alive.
- Memory does not grow with probing: up to 10,000 subjects per window; the rest share one bucket with
  its own quota.

**What this does not provide, plainly:**

- **A flood filling an event's global cap hides detail for other subjects of that event in that
  window.** They are counted (the summary says how many), not detailed. So a specific account's trace is
  not lost, the attempt block (`auth.sign_in_blocked`) and sign-ins have their own caps, and the
  per-email and per-address sign-in limit (10 and 30 in 15 minutes) bounds failures per account: the
  five attempts before an account block fit its subject quota. But under a spray of thousands of emails
  from different addresses, another person's attempt in that window is counted, not detailed. The
  choice: bounding disk over detailing everything.
- **The cap is per process.** With several processes, the maximum per window is cap times process count.
  A bound, not an exact figure.
- **The last window's summary may be lost** if the process dies before it closes. The
  `security_log.limited` line already flagged that limiting started.

### `audit_log`: none

- `audit_log` holds one row per **change**, written in the change's transaction, from a closed action
  list, per space, visible to `audit.view` holders (ADR 0011). A sign-in, sign-out or `403` changes
  nothing.
- A sign-in, or a failure with an unknown email, belongs to no space.
- The table is append-only (triggers block deletion and pruning). Thousands of rows from password
  guessing would fill an uncleanable table administrators see.
- F4's security alerts (S8) will read the technical log or decide on their own table and retention.

### Out of scope

- **`404`s** for non-members of a space: its existence is not confirmed, nor logged.
- **Identity checks** within an open session (password for reauthentication or change) and password
  recovery attempts are not sign-ins: unchanged.
- **`auth.address_unresolved`** (the installation asked to limit by address and the request lacks it)
  was left once per request, uncapped. The review routed it through the same limit (see "Changes from
  the review", point 3).

## Main tests changing by design

None. The block (`auth.sign_in_blocked`) now writes one line per account and window plus the summary
rather than one per blocked request; main's test looking for that line still passes (the first one is
emitted). Main tests building `createAuthService(auth, db)` or `createAuth({...})` without a log are
unchanged: they create their own. The `web` package's 1838 tests, with main's untouched, pass.

## For the tasks that follow

- **Another change** (attempt limit on the provider callback and connection tests) touches `auth/` and
  probably `throttle.ts`: log a new block with `securityLog.signInBlocked` (not `logger.warn`), with its
  subject, and add its cap to `SECURITY_LOG_LIMITS` if a new event. Log a new sign-in failure with
  `signInFailed`.
- **A new 403** needs nothing if it goes through `handleApi`, an action's error mapping calling
  `registerActionDenied`, or `<Forbidden ctx permission>`. The guard test flags a `403` handled
  elsewhere.
- **F4's security alerts (S8)** start from `auth.signed_in`, `auth.sign_in_failed`,
  `auth.sign_in_blocked` and `authz.denied`, and from `security_log.summary` to know how much was not
  detailed.
- **A new security event** goes into `SECURITY_LOG_LIMITS` and `SecurityLog`; nothing is written with an
  ad hoc `logger.warn`.

## Changes from the review

Reviewed by: Fable 5.2, high effort, on 23-Nov-2026 (review PR on `claude/arreglo-162`). It did not pass
clean: three serious findings, all fixed, each with a test that fails without the fix. The benchmark was
the assignment's promise (six sentences); another pending item has no comments.

1. **A sign-out that did not close the session was logged as one (maintenance-level).** `signOut` read
   the session, called the library and logged `auth.signed_out` if the read found someone. The library
   swallows its delete error and proceeds as if it succeeded, so with a database that reads but cannot
   delete, a sign-out line remained while the session stayed alive. Reproduced with a trigger rejecting
   deletes on `session`. Now, after the library call, the service checks whether that token's row still
   exists: it logs only if gone, and logs nothing if it cannot tell (database not responding).
   **Unchanged here:** the response to the person (still a 303 and cleared cookie) and its texts belong
   to another change. (Closed afterwards by [ADR
0245](0245-without-deleting-the-session-there-is-no-sign-out.md): if the delete fails, the cookie is
   not cleared, there is no sign-out, and the person sees it.) Meanwhile a failed sign-out leaves only
   the `auth.library` line with the delete error, not its own event. Two concurrent sign-outs with one
   cookie can leave two lines: both requested with a valid session and both ended with it closed.
2. **Repeating `x-request-id` allowed hiding (phase-level: a 403 leaving no event).** To avoid logging a
   screen rendered twice in one request, `denied` remembered `requestId|ruta|permiso` and discarded
   repeats **without counting**. But `proxy.ts` keeps the client's `x-request-id`. With a fixed id,
   probing a screen 25 times left one line and no summary; and the key lacked the person: another person
   with the same id, route and permission left nothing. Now deduplication lives in `registerPageDenied`
   (`denied.ts`), keyed on the framework's headers object, one per request and not client-chosen (held
   in a `WeakMap`: freed with the request, no memory to bound). `SecurityLog.denied` no longer discards
   anything: unwritten lines exceeded quota and are counted. **Assumption, both ways:** the framework
   provides one headers object per request, stable within it and distinct across requests (Next 16.4.6:
   `createRequestStore` builds it once per request and `headers()` always resolves to that one; read in
   its code). If it stopped being stable within a request, a doubly rendered screen would be logged
   twice, both under quota: nothing lost. If two requests shared it, the second identical denial for the
   same person would be dropped uncounted, which is this very flaw: recheck on framework upgrades. In
   the walkthroughs, against the real server, a visit by someone unable to see members left a single
   line.
3. **Guessing thousands of passwords still left a line per attempt (maintenance-level).** The
   `auth.sign_in_failed` cap did not bound the log: for each failure the library writes its own line
   (`auth.library`, "User not found" or "Invalid password", level `warn`), uncapped, and with
   `CLIENT_IP_HEADER` set but the header absent `auth.address_unresolved` also appeared. Measured: 305
   attempts, 626 lines. Both now go through `SecurityLog`, with rows in `SECURITY_LOG_LIMITS`:
   `auth.library` with a per-message quota (10 per window; 100 total; keyed on the message's first 120
   characters) and `auth.address_unresolved` with one shared quota (10). Suppressed lines appear in
   `security_log.summary` like the rest. The same 305 attempts leave 43 lines. `throttle.ts` no longer
   receives `logger`: all it writes goes through `SecurityLog`. The attempt limit's caps, keys and
   responses are unchanged. **Main tests:** none change. The `auth.test.ts` one counting ten address
   warnings in ten requests still passes since the quota is ten; lowering it changes that test by design
   and must be declared.

Checked, no findings: the account lookup on failure runs the same query whether or not the email exists,
and the response is the same; the address header goes through the library's rule, passing only
well-formed addresses (crafted text reaches neither `address` nor the quota key); `throttle.ts` keeps
caps, keys and responses; the connections and datasets pages recheck the same permission, reaching
`forbidden` only if it changes between reads; and the queue checks on accept what it checks on run.

What remains open (minor findings and out-of-task items; the orchestrator files issues):

- Closed afterwards: `request.cross_site_rejected` (the `403` of `proxy.ts`) goes through `SecurityLog`,
  with one quota of 20 lines per window across origins, and the `Origin` header truncated at 200
  characters.
- With `LOG_LEVEL=warn` sign-ins and sign-outs (level `info`) are not written, yet the limit still
  counts them as written.
- The summary timer uses wall-clock time: if it goes backwards within the window, the timer does not
  close it and the summary waits for the next security event.
- A correct sign-in whose session was closed before becoming active is logged as `invalid_credentials`,
  not `session_superseded`.
- If rereading the password fails after the library opened the session, sign-in throws and no
  `auth.signed_in` remains (not reproduced).
- `auth.previous_session_closed`, `auth.sessions_evicted` and `auth.password_rehashed` emit one per
  sign-in, uncapped: only someone with a valid password reaches them.
- An action's `authz.denied` route is the URL the submission targeted, chosen by the caller (within what
  `routeForLog` allows); `action` identifies what was denied.
- The guard test is evaded by a `"use server"` not at the file start (after a comment or inside a
  function), a handwritten `status === 403`, or code in `components/` and `lib/`. Nothing escapes that
  way today.
- Four of the new guard tests also pass on main (per the gate: 50 new, 46 fail on main): they guard
  something already met.
- The PR's open items are unchanged: a queue job failing with `forbidden` at run time (`query-jobs.ts`),
  a page throwing `403` without `<Forbidden>`, and non-members' `404`s.
