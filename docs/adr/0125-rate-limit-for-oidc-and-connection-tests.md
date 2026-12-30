# 0125. Rate limit on the OIDC callback and connection tests

Phase and task: F1

Date: 2026-11-23. Status: accepted, reviewed. Fix (ES-07 of the [control
list](../security/checklist.md)). It touches sensitive paths: `apps/web/src/server/auth/`
(`rate-limit.ts` new; `oidc.ts`, `oidc-http.ts`, `policy.ts`, `security-log.ts`, `instance.ts`) and
`apps/web/src/server/connections.ts`. Anything marked as a proposal was not requested.

## What changes from earlier ADRs

- [ADR 0015](0015-sign-in-with-an-oidc-provider.md): its "What remains open" on the callback route is
  closed here. The flow start was deferred and is already closed.
- [ADR 0043](0043-invalidation-prewarming-retention-and-audit.md) and decision 2 of another change (the
  team, 22-Nov): per-test audit stays as is, and this limit keeps it from filling up. Tests that run
  still leave a `connection.tested` row; rejected ones leave none.
- [ADR 0121](0121-installation-services.md): its sentence "another change will limit the attempts"
  promised more than this fix does. The gap was closed by [ADR
0244](0244-creating-or-changing-a-connection-counts-as-testing-it.md).
- [ADR 0122](0122-security-log.md): the security log gains two events,
  `request.rate_limited` and `request.rate_limited_shared`.
- [ADR 0007](0007-authentication.md): `auth_throttle` now stores two kinds of key. The existing ones
  (consecutive-failure streaks) are unchanged.

## The problem

Two things open outbound network access without a cap:

1. **The identity provider's callback** (`/api/auth/oidc/callback`). With a flow started, each callback
   calls the provider. The flow cookie is sealed but **not consumed server-side**: it can be replayed
   for ten minutes, and whoever starts flows (`/start` is public) gets as many cookies as they like.
2. **Testing a connection** (`testConnection` and `testConnectionDraft`). The draft opens connections to
   whatever an administrator types: with a compromised connection it can probe ports, and with
   `connectionId` plus another secret, guess a saved database's password (another change leaves a
   public-IP database reachable by typing its IP, but the password is needed: this limit bounds guessing
   it). Also, each executed test leaves an `audit_log` row.

## Decision

### Where it is counted: a fixed window in `auth_throttle`

Counted in the Postgres table `auth_throttle`, the password sign-in one. It holds across instances and
on serverless: nothing lives in process memory. **No migration and no `schema.ts` change.**

`countAttempt` does not work for this. It counts "consecutive failures": it moves `last_attempt_at` each
attempt, and the streak only resets after more than `windowMs` since the previous one. Trying every 14
minutes with a 15-minute window reaches the cap and blocks; slower than the window never reaches it. It
is not an "at most N per hour" cap. `countInWindow` / `releaseInWindow` are added in
`packages/db/src/auth-throttle.ts`:

- **A fixed window anchored at the first request.** `last_attempt_at` holds the window **start** and
  does not move during it; `failures` counts requests. A single statement
  (`insert … on conflict do update … returning`) creates the row or locks the existing one, so
  concurrent requests from any instance cannot exceed the maximum.
- **Rejections neither count nor extend.** Past the cap, `failures` stays at `max + 1` (marking
  rejections) and stops rising. The block ends when the first request's window closes, however many
  rejections arrive: overshooting does not lengthen the lockout, and the legitimate owner always regains
  quota.
- **Database time for everything.** All instances use Postgres `now()` (millisecond precision, so the
  start date reaches JavaScript intact): for counting, for reporting time left (`retryAfterMs`, computed
  by the database) and for deleting old windows. The process clock enters none of the three ("Changes
  from the review", point 1). `now` is injected only in tests.
- **Discounting** (`releaseInWindow`) only touches the row if still in the same window (comparing the
  start `countInWindow` returned): if the window closed meanwhile, that request no longer counts in the
  new one. After rejections, releasing leaves `max - 1` counted, which is correct.
- **Two key kinds in one table, with one module defining each.** Window keys carry the prefix `w:`,
  which no streak key has: they cannot be confused. Only `auth-throttle.ts` reads `last_attempt_at`, and
  its header says what it means in each.
- **Each kind is pruned by its own clock.** `pruneWindows` deletes windows using database time: one
  started longer ago than the longest window counts for no one. `pruneThrottle` (the existing cleanup,
  called by password sign-in and background tasks) still deletes failure streaks by caller time, **no
  longer touches window rows with it** and also deletes windows older than the same distance
  (`now - before`) measured in the database. Tests show it does not delete a live one with process time
  off by an hour or a day.
- **Cleanup runs when a request is admitted** (`admit`), not only on password sign-in: a provider-only
  installation would never reach the sign-in cleanup. There only windows are deleted, cutting at the
  longest window. Window lengths are **constants** (fifteen minutes for callbacks, one hour for tests,
  ten minutes for the flow); only caps are configurable. A configurable window longer than the cutoff
  would lose its count early.

A fixed window allows up to **twice the cap at once** across its boundary (end of one, start of the
next). The daily maximum is cap times windows per day regardless.

### The order and the discount (`apps/web/src/server/auth/rate-limit.ts`)

A request passes a list of rules, most personal to most shared, **all counted before doing the costly
thing** (opening a connection). If one rejects, **earlier counts are released**: the request never
happened. So a blocked person does not consume shared quota, and an exhausted shared key does not
consume personal quota. If the database fails midway, counts are released and the error propagates: the
request does not run.

**Design rule: one person's quota never covers a whole shared quota** (the shared one exceeds what one
person can spend of it). A person exhausting theirs does not shut others out. The configuration enforces
this: otherwise the app does not start and the error names the variable.

### The provider's callback

Counted **after** opening the flow cookie and comparing `state` (failures there never reach the provider
and cost nothing, so consume no quota) and **before** `identityFrom`, which does discovery and exchange.
Three keys, most shared to most bounded:

| Key                                   | Counts                                                       | Factory cap | Window | Discounts the good |
| ------------------------------------- | ------------------------------------------------------------ | ----------- | ------ | ------------------ |
| `o:g`                                 | everyone's callbacks that did not end in a sign-in           | 200         | 15 min | yes                |
| `o:a:{dirección}`                     | those from one source address (only with `CLIENT_IP_HEADER`) | 20          | 15 min | yes                |
| `o:f:{sha256 de la cookie del flujo}` | each callback with that cookie                               | 3           | 10 min | no                 |

- **Why per flow:** the cookie is not consumed server-side; without this key it replays for ten minutes,
  each replay reaching the provider. Three callbacks allow the normal one, a reload and a retry. The key
  is the cookie's hash: the cookie itself is not stored in the table or log.
- **Why per address and in total, and why only non-sign-in outcomes:** a whole office behind one address
  signing in at nine must not block itself. A successful sign-in (or one asking for the password, or a
  successful reauthentication) **releases its attempt** from these two keys, as password sign-in does
  for the address. It is counted up front so simultaneous callbacks cannot exceed the cap, and released
  once the result is known.
- **Order: global → address → flow.** New rows are bounded by the earlier keys: someone inventing flows
  to fill the table exhausts the global one and creates no more.
- **Resulting bounds:** one address, 20 failed callbacks per 15 minutes (1,920 a day). Overall, 200 per
  15 minutes (19,200 a day).
- **What the person sees:** the callback is a navigation, not an API call. A rejection redirects (303)
  to `/login?error=oidc_rate_limited` with text in es and en ("too many sign-in attempts with the
  provider from your network; wait a few minutes or sign in with your email and password"), or to the
  account with the usual notice if the flow was a reauthentication. Flow cookies are cleared. The
  rejection is a `rate_limited` internal to `oidc.complete` and **bypasses its `reject()`**, which
  writes an uncapped standalone line.
- **Without `CLIENT_IP_HEADER`** there is no trustworthy address and the address key is skipped
  (`docs/installation.md` says so next to the variable): behind a proxy without it, there is no
  per-address limit. The cookie key and the global one remain. **Cost accepted by the team
  (23-Nov-2026):** a single source can exhaust the global key and stop provider sign-in for everyone for
  up to fifteen minutes; password sign-in keeps working. The `request.rate_limited_shared` event with
  `by: "global"` says so, so operators know why sign-in fails. **Corrected on 24-Nov-2026** (boundary
  F1-5 review, serious finding 2). The accepted cost was understated. The block repeats every
  fifteen-minute window while the attack lasts, not just once. And password sign-in slows too: the hash
  queue has two slots per process and no maximum length. The team decided another change goes first in
  the maintenance pass before F2, and always before exposing an installation to the internet. **Fixed in
  [ADR 0133](0133-nobody-without-an-account-blocks-both-sign-ins.md)**.

### Connection tests

Counted **after** checking the requester administers the space (`assertManager`) and, for a saved
connection, **after** checking it belongs to that space (`findRow`): non-administrators get 403 and
consume no one's quota, and another space's connection id does not consume its quota (keys carry that
id). **Before** opening its secrets, resolving anything or calling the source.

Never cleared on success: every test counts, good or bad. If success cleared the count, interleaving a
good test would reset it.

| Key                          | Counts                                                                | Factory cap | Shared     |
| ---------------------------- | --------------------------------------------------------------------- | ----------- | ---------- |
| `ct:u:{persona}`             | **every** test of the person, saved or draft, in all their workspaces | 60 per hour | no         |
| `ct:pc:{persona}:{conexión}` | their tests of a saved connection                                     | 20 per hour | no         |
| `ct:c:{conexión}`            | everyone's tests of that connection                                   | 60 per hour | yes (> 20) |
| `cd:p:{persona}`             | their drafts, **without the workspace**                               | 30 per hour | no         |
| `cd:w:{espacio}`             | the drafts of the whole workspace                                     | 90 per hour | yes (> 30) |

- **Order for saved:** person → person-and-connection → connection. **For drafts:** person → person's
  drafts → space.
- **Why a per-person cap covering everything (`ct:u`) (team proposal):** without it, someone probing or
  guessing creates one saved connection per destination and tests each 20 times an hour: `ct:pc` does
  not bound the person and `cd:p` only counts drafts. With `ct:u` a person cannot exceed **60 tests per
  hour (1,440 a day)** across all connections and drafts, however many connections. 60 comfortably
  covers human use (setting up five connections with four attempts each is 20) and caps their probing at
  60 destinations per hour. A person with 10 saved connections cannot exceed 60 calls per hour to
  sources, not 200 (`connection-test-limit.test.ts` proves it, counting calls to a test source).
- **Why `cd:p` omits the space and is lower (30 per hour, 720 a day):** drafts are the path for probing
  and for guessing a saved database's password (`connectionId` plus another secret). Switching space
  does not evade it. A saved test, with fixed configuration, is less dangerous and gets the rest of
  the 60.
- **Who consumes whose quota:** everyone consumes `ct:c` and `cd:w`, but each person at most their own
  amount (20 and 30), so exhausting a shared key takes several people (three in a space with default
  values). If three administrators exhaust a space's draft quota, they wait up to an hour; **saving or
  editing a connection does not require testing it**, and saved-connection tests and other spaces have
  separate keys. An already blocked person does not consume shared quota (it is released).
- **A rejection does not reach the source, leaves no `connection.tested` row and changes neither
  `lastTestedAt` nor `lastTestOk`:** nothing was tested, so the last "ok" still holds. The test verifies
  it by counting calls to a test source, not by timing.
- **Response:** `rate_limited` (429) with
  `details: { reason: "connection_test_limit", retryAfterSeconds }` and the header `Retry-After`
  (`errorResponse` sets it when a `rate_limited` brings `retryAfterSeconds`). **It does not say which
  key was exhausted**: for a shared one, nothing reveals who else is testing. The screen
  (`connection-form.tsx` and `test-saved.tsx`) shows its own text with the minutes, not the existing
  `rate_limited` key's, which talks about queries.
- **What remains unbounded:** see "What remains open".

### The security log

Each rejection goes through `SecurityLog.rateLimited` (ADR 0122), with `scope` (`oidc_callback`,
`connection_test`, `connection_draft`), `by` (the exhausted key), `until`, and `userId`, `workspaceId`
and `connectionId` when present. Never the email, the flow cookie or its hash, or anyone's password (the
log-quota subject is not written).

Two events, each with its cap (`SECURITY_LOG_LIMITS`, 1 line per subject and 100 global per window):
**`request.rate_limited`** for person, address or flow keys, and **`request.rate_limited_shared`** for
shared ones (`global`, `connection`, `workspace`). Separate, so a flood of personal keys does not hide
the line saying a shared key was exhausted, the one explaining to operators why sign-in fails.

### The configuration

Only caps (windows are constants, see above). No variable disables the limit: the minimum is 1. With
several caps on one thing, the lower rules.

| Variable                                        | Factory | Range                                    |
| ----------------------------------------------- | ------- | ---------------------------------------- |
| `OIDC_CALLBACK_MAX_PER_FLOW`                    | 3       | 1–20                                     |
| `OIDC_CALLBACK_MAX_FAILURES_PER_ADDRESS`        | 20      | 1–10 000                                 |
| `OIDC_CALLBACK_MAX_FAILURES`                    | 200     | 1–100 000, greater than the previous one |
| `CONNECTION_TEST_MAX_PER_PERSON`                | 60      | 1–10 000                                 |
| `CONNECTION_TEST_MAX_PER_PERSON_AND_CONNECTION` | 20      | 1–10 000                                 |
| `CONNECTION_TEST_MAX_PER_CONNECTION`            | 60      | 1–10 000, greater than the previous one  |
| `CONNECTION_DRAFT_MAX_PER_PERSON`               | 30      | 1–10 000                                 |
| `CONNECTION_DRAFT_MAX_PER_WORKSPACE`            | 90      | 1–10 000, greater than the previous one  |

They are in `apps/web/.env.example` and in `docs/installation.md` ([Rate
limits](../installation.md#rate-limits)). The caps are a **mandatory** field of `OidcDeps`
(`createOidc`) and `ConnectionTestDeps` (`testGuard`): forgetting them would mean no limit, and the
compiler prevents it.

## What is assumed, and what happens if it fails

- **Nothing about the process clock.** The limit runs entirely on database time: a process with its
  clock off by any amount counts, rejects, reports time left and cleans like the others ("Changes from
  the review", point 1). Assumed: database time moves forward; if the database clock goes back, open
  windows last that much longer (the safe side).
- **That the address is trustworthy only with `CLIENT_IP_HEADER` and your own intermediary** (its
  documentation already requires it). Without one, clients forge the header and evade the address key:
  the flow key (hash of a sealed cookie, not forgeable) and the global one remain.
- **That the database responds.** If it fails while counting, the request **does not run** (rejected
  with the error) and earlier counts are released. If it fails while releasing, the extra count stays:
  the safe side (rejects early, never admits extra), reported in the log
  (`auth.rate_limit_release_failed`).
- **That a flow cookie identifies a flow:** it carries a random `state` sealed with the app key; an
  altered cookie does not open and consumes no quota.
- **Two instances with different caps** share the count and each compares with its own: effectively the
  lower rules. Nothing is lost.
- **A fixed window allows twice the cap across its boundary.** As above; the daily maximum is unchanged.

## Not covered (stays open)

- **Changing a saved connection's secret and opening its catalog or querying with it.** Closed on
  27-Dec-2026 by [ADR 0244](0244-creating-or-changing-a-connection-counts-as-testing-it.md): creating a
  connection and changing its destination or password count toward this limit.
- **The start of the flow** (closed in [ADR
0133](0133-nobody-without-an-account-blocks-both-sign-ins.md)) (`/api/auth/oidc/start`) minted flow
  cookies without a cap and, when provider discovery fails, hits the provider on every request (failure
  is not cached). Each cookie is good for three callbacks, all passing the address and global keys.
- **Uploads**: the cap on announced uploads per person or connection remains that task's.
- **Audit of executed tests** keeps growing up to the maximum (60 per hour per connection, 1,440 a day),
  as the team decided in another change.

## Main tests changing by design

- `oidc.test.ts`: the "whoever has a password and forgot it…" test checked `auth_throttle` stayed empty
  ("no password was tried"). The table now also stores this limit's windows, so the assertion looks only
  at non-window rows (not `w:`): it still checks no password attempts are counted.
- Mechanical, checking the same: `complete` and `finishOidcCallback` inputs gain `request` and
  `address`; `createOidc` gains `limits` and `securityLog`; `ConnectionDeps` builders in four files gain
  `testGuard` (with caps none of those tests reach); `security-log.test.ts` cap lists gain the two new
  events.

## For the tasks that follow

- **A new key for this limit** needs its rule in `rate-limit.ts` (its own prefix, its window in
  `policy.ts`, included in `LONGEST_THROTTLE_WINDOW_MS`, where the three cleanups cut) and its cap in
  configuration. A shared one goes into `RATE_LIMIT_PAIRS` in `config.ts` with the personal one it must
  exceed. Windows are not configurable: cleanup cuts at the longest.
- **A new connection test, query or load** opening connections to administrator-typed targets goes
  through a guard like `ConnectionTestGuard`, after the permission check and before the network. Another
  change closed it differently: charging when destination or password is written (ADR 0244).
- **Another change** limits flow start with the same address and global keys, or its own.
- **Another change** (cap on uploads and queries per person) can use `countInWindow` rather than build
  another counter.
- **Window keys are only read inside `auth-throttle.ts`.** To know whether a key is exhausted, call
  `countInWindow`, which counts; not `throttleState`, which reads a different key kind.
- **Nothing here compares database time with process time.** For time left use `retryAfterMs`; for
  cleanup, `pruneWindows`. Subtracting `until` from `new Date()` reintroduces the process clock.

## Changes from the review

Reviewed by: Fable 5.2, high effort, on 23-Nov-2026 (review PR on `claude/arreglo-161`). It did not pass
clean: three serious findings, all maintenance-level. Two were fixed, each with a test failing without
the fix; the third is design and stays open with its proposal. The benchmark was the assignment's
promise (five sentences and the proposal's four changes); another pending item has no comments. Codex
did not review this head (failed on the account usage limit).

1. **A process with its clock ahead disabled the limit for the whole installation (maintenance-level: a
   patch where the robust fix fit).** Windows were counted in database time, but the three cleanups
   deleted them comparing process time: `admit`'s (five-minute margin), password sign-in's
   (`throttle.ts`, no margin) and background tasks'. The PR stated an assumption ("it does not drift
   more than five minutes") and that otherwise "the limit loosens for that key". Measured, it was worse:
   with one instance 70 minutes ahead (a misconfigured server clock suffices), **every request that
   instance admitted deleted all windows in the table**, its own just-counted one and other instances'.
   No key ever reached its cap: with cap 2 the third test passed, and the fourth, and all. Ten minutes
   ahead would, by the same subtraction, delete a one-hour window at 55 (from arithmetic, not measured).
   Also, `retryAfterSeconds` subtracted `until` (database time) from process time: measured, 70 minutes
   ahead it said wait one second, 70 behind, over two hours. The assumption was unnecessary. Now:
   - `pruneWindows(db, olderThanMs)` deletes windows by database time and is the only thing deleting
     them. `admit` calls it on admitting a request; the five-minute margin (`THROTTLE_PRUNE_MARGIN_MS`)
     is gone, with no two clocks to reconcile.
   - `pruneThrottle` does not touch `w:` rows by caller time. It still deletes streaks as in main and
     also calls `pruneWindows` with distance `now - before`. So `throttle.ts` and background tasks stay
     as in main and still clean the whole table.
   - `countInWindow` returns `retryAfterMs`, computed in the database in the counting statement; `admit`
     uses it for `retryAfterSeconds` and `Retry-After`.
   - Tests: `apps/web/src/server/auth/rate-limit-clock.test.ts` runs `admit` as the app does (no
     injected time) with the process clock ten minutes, seventy minutes and one day ahead, and seventy
     behind: the cap holds, the wait is the time left, and neither `admit` nor `pruneThrottle` delete a
     live window. 10 of its 17 fail on the PR's code. `packages/db/src/auth-throttle.test.ts` does the
     same for `pruneThrottle` and `pruneWindows`.
   - One test of the PR changed by design: "una ventana que cerró hace un momento no se borra por un
     reloj corrido unos minutos" (`rate-limit.test.ts`) tested the margin. Now it checks the opposite,
     correct without a margin: the window closed two minutes ago is deleted and the open one is not. Two
     `auth-throttle.test.ts` assertions add `retryAfterMs`, and the window cleanup test calls
     `pruneWindows`.

2. **Requester free text reached the security log (maintenance-level: it breaks ADR 0122's closed field
   list).** A draft's `connectionId` is any text (`apps/web/src/lib/connection-api.ts:82`, `z.string()`
   with no shape or cap), and the guard passed it verbatim to the rejection event
   (`connection-test-limit.ts`). Reproduced: with the cap exhausted, a draft with 5,000 letters there
   left a 5,330-character `request.rate_limited` line with all of it. ADR 0122 says `action` and
   `reason` pass only when code-shaped, so free text never reaches the log; this field entered without
   that rule. Now `SecurityLog.rateLimited` (the only writer of the event) records `connectionId` only
   if identifier-shaped, and the guard picks draft fields one by one instead of copying the whole draft
   (which carried the configuration and secrets, though unwritten). Test:
   `connection-test-limit.test.ts`, "el número de conexión que escribe quien pide un borrador no llega
   al registro si es texto libre" (fails without the fix); a real connection's id is still recorded.

3. **Consuming a space's draft quota leaves no trace (maintenance-level; design, not fixed here).** The
   promise: nobody spends another's quota without a trace. It holds for saved tests (each leaves a
   `connection.tested` row) and the callback (each failure leaves `auth.oidc.rejected`). Not for drafts:
   `testConnectionDraft` records nothing (`connections.ts:936`) and the security log records only the
   rejected person. Reproduced with test caps (4 per person, 7 per space): Ana spends 4, Beto 3 and
   Carla is rejected; the whole log and the space's audit hold a single line,
   `request.rate_limited_shared` with Carla's `userId`. Nothing names Ana or Beto. With default caps it
   takes three people with 30 drafts each, and the fourth waits up to an hour (they can save and test
   the saved one, under another key). **Proposal:** a `connection.draft_tested` audit row per executed
   draft, with who, which connector, and the connection when it is a saved one with other data; no
   configuration. The limit already bounds it (90 per hour per space). It is a new audit action, with
   texts in both languages (the translation keys belong to another task today), and changes what another change
   decided about auditing: the team decides.

**Maintenance-level, of another change's kind, not covered by its text** (closed on 27-Dec-2026 by [ADR
0244](0244-creating-or-changing-a-connection-counts-as-testing-it.md), which counts creating each
connection). Creating one connection per destination and opening its catalog (`refreshCatalog`,
`apps/web/src/server/catalog.ts:451`), preview or a query reaches administrator-typed targets without
this limit. Reproduced: with a cap of 6 tests per person, 25 new connections to 25 destinations and one
`refreshCatalog` each give 25 calls to the test source's `open`, with no rejection. Another change
speaks only of "changing a saved connection's secret"; and this ADR says (line 165) a person is left
"with a maximum probing of 60 destinations per hour", untrue by that path. Not fixed here: it needs a
guard in catalog, resource loading and queries (the last belong to another task today). Another change
should cover it with the same per-person cap.

**Note of 27-Dec-2026:** now closed, by charging when the destination or password is written ([ADR
0244](0244-creating-or-changing-a-connection-counts-as-testing-it.md)).

**What was checked and holds.** With two pools racing for the last slot only one passes, also when
interleaving counting with releasing and cleanup (two real database connections; not two Node processes,
since the lock is the Postgres row's). Guard order: deliberately moved before the permission check,
before the ownership check, or removed from drafts, it goes red in `connection-test-limit.test.ts`; the
OIDC callback with an ineffective limit goes red in `oidc.test.ts`. There is no path to `connector.test`
besides the two routes. Streak keys start with `e:`, `a:`, `r:` and `pr:`, none with `w:`, so the
`oidc.test.ts` assertion looking only at non-`w:` rows cannot hide a password attempt. An empty or blank
variable falls back to the default before the "shared greater than personal" rule, which then compares.
The flow cookie admits only one encoding (the seal requires it), so its hash cannot be dodged by
rewriting it. `throttle.ts` is unchanged, and `LONGEST_THROTTLE_WINDOW_MS` was already one hour in main.

**Provider sign-in can be stopped from outside for as long as the attack lasts, not "up to fifteen
minutes".** Not a phase-level serious finding because nobody loses access: every account is born with a
password (`createUserWithPassword` is the only thing that creates accounts, from first startup and the
invitation), so password sign-in and recovery keep working. But the cost the team accepted is
understated, and the decision is theirs: the global key refills the moment each window opens, with 200
fake callbacks per 15 minutes (one every 4.5 seconds), from a single source without `CLIENT_IP_HEADER`
and ten addresses with it. This follows from fixed-window arithmetic and the PR's test "el tope de todos
se agota entre varias direcciones" (`oidc.test.ts`), where a new address is rejected having spent
nothing. Minor finding 1.

**Minor findings, for an issue** (not fixed in this review). "Read" means not reproduced: from reading
the code.

1. **"Up to fifteen minutes".** This ADR ("The provider's callback", last point) and
   `docs/installation.md:281` say exhausting the global key stops provider sign-in "for up to fifteen
   minutes". It is per window and repeats while the attack lasts (above). And with `CLIENT_IP_HEADER`,
   "each address spends only its own" (`installation.md:283`) is not enough: ten addresses exhaust it.
   The root fix would be browsers that already signed in with the provider not depending on the global
   key (a signed device cookie), or whatever another change decides.
2. **Failed-callback lines do not say where they came from.** `auth.oidc.rejected`
   (`apps/web/src/server/auth/oidc.ts:594`) carries neither address nor request id, though `complete`
   already receives them: you know failures consumed the global key, not whose. Read.
3. **Connection-test events carry neither route nor address.** `getConnectionDeps`
   (`apps/web/src/server/connectors.ts:96`) builds the log with the request id only. Read; visible in
   `connection-test-limit.test.ts` lines.
4. **With `CLIENT_IP_HEADER` set, a callback without an address skips that key silently**
   (`apps/web/src/server/auth/rate-limit.ts:199`). Password sign-in warns `auth.address_unresolved`
   (`throttle.ts:111`). Read.
5. **A burst from an already blocked source briefly occupies global quota.** The callback counts the
   global key first (`rate-limit.ts:185-218`) and releases it if the address or flow key then rejects.
   With 200 simultaneous requests from a blocked address or cookie, a legitimate callback can be
   rejected "by global" without 200 counted failures. Requires a sustained burst; the order was chosen
   to bound new rows. Read.
6. **Instances with different caps lose counts on release.** "The lower rules, nothing is lost" fails in
   `releaseInWindow` (`packages/db/src/auth-throttle.ts:249`): the lower-cap instance sees the other's
   count as past the cap and sets `max - 1`. Only during a deployment changing caps. Read.
7. **The notice says "from your network" even when the global key was exhausted**
   (`apps/web/messages/es.json:506` and its pair in `en.json`). Read.
8. **Drafts consume quota before validating connector and fields**
   (`apps/web/src/server/connections.ts:946`): an invalid form counts like a test that reached the
   network. Read.
9. **`OIDC_CALLBACK_MAX_PER_FLOW` can end up above `OIDC_CALLBACK_MAX_FAILURES`**
   (`packages/core/src/config.ts:232` and `:419`): the "shared greater than personal" rule does not
   check that pair. Read.
10. **The SR-07 row of the security walkthrough** (internal log) was changed by this PR. The PR says so,
    but it is not from its issue.
