# 0125. Rate limit on the OIDC callback and on connection tests

Date: 2026-11-23. Status: accepted, reviewed. Fix (ES-07 of the
[control list](../security/checklist.md)). It touches sensitive paths:
`apps/web/src/server/auth/` (`rate-limit.ts` new; `oidc.ts`, `oidc-http.ts`, `policy.ts`,
`security-log.ts`, `instance.ts`) and `apps/web/src/server/connections.ts`. What is marked as a
proposal was not asked for.

## What changes from earlier ADRs

- [ADR 0015](0015-sign-in-with-an-oidc-provider.md): its "What remains open" about the callback route is
  closed here. The start of the flow was left for later and is already closed.
- [ADR 0043](0043-invalidation-prewarming-retention-and-audit.md) and decision 2 of another change
  (the team, 22-Nov): the audit of each connection test stays as it is, and what keeps it from
  filling up is this limit. The tests that run still leave their `connection.tested` row; the
  rejected ones leave none.
- [ADR 0121](0121-installation-services.md): its sentence "another change will limit the attempts"
  said more than this fix does. What was missing was closed by
  [ADR 0244](0244-creating-or-changing-a-connection-counts-as-testing-it.md).
- [ADR 0122](0122-security-log.md): the security log gains two events,
  `request.rate_limited` and `request.rate_limited_shared`.
- [ADR 0007](0007-authentication.md): `auth_throttle` now stores two kinds of key. The usual
  ones (a streak of consecutive failures) do not change.

## The problem

Two things open the network outwards without a cap:

1. **The identity provider's callback** (`/api/auth/oidc/callback`). With a flow started, each
   callback makes a request to the provider. The flow cookie is sealed but **is not spent on the
   server**: it can be repeated for ten minutes, and whoever starts flows (`/start` is public)
   has as many cookies as they want.
2. **Testing a connection** (`testConnection` and `testConnectionDraft`). The draft opens the network towards
   whatever an administrator writes: with a compromised connection it serves to probe ports, and with
   `connectionId` plus another secret, to guess the password of an already saved database (another change leaves
   open that a database on a public IP is reached by writing its IP, but its password is needed: this
   limit is what bounds guessing it). Besides, each test that runs leaves a row in `audit_log`.

## Decision

### Where it is counted: a fixed window in `auth_throttle`

It is counted in the Postgres table `auth_throttle`, the same one as for password sign-in. It holds
the same with several instances and on serverless: nothing lives in the process's memory. **There is no
migration and no change to `schema.ts`.**

`countAttempt` does not serve for this. It counts "consecutive failures": it moves `last_attempt_at` on each attempt,
and the streak only restarts if more than `windowMs` has passed since the previous attempt. Whoever tries once
every 14 minutes with a window of 15 reaches the cap and is blocked; whoever goes slower than the window
never reaches it. For "at most N per hour" it is not a cap. `countInWindow` /
`releaseInWindow` are added in `packages/db/src/auth-throttle.ts`:

- **A fixed window anchored on the first request.** `last_attempt_at` stores the **start** of the
  window and does not move while it lasts; `failures` counts the requests. A single statement
  (`insert … on conflict do update … returning`) creates the row or takes the existing one with its lock,
  so simultaneous requests, from any instance, do not go past the maximum.
- **Rejecting does not count or extend.** Past the cap, `failures` stays at `max + 1` (the mark that
  there were rejections) and does not go up any more. The block ends when the window that the first
  request opened closes, however many rejections arrive: whoever goes too far is not locked out longer, and the
  legitimate owner always recovers their quota.
- **Database time, for everything.** All instances measure with Postgres's `now()` (to the millisecond,
  so that the start date travels to JavaScript without losing anything): when counting, when saying how much is left
  (`retryAfterMs`, which the database subtracts) and when deleting old windows. The process clock does not enter
  into any of the three ("Changes from the review", point 1). `now` is injected only in tests.
- **Discounting** (`releaseInWindow`) only touches the row if it is still in the same window (it compares the start
  that `countInWindow` returned): if the window closed in between, that request no longer counts in the
  new one. With rejections made, discounting leaves `max - 1` counted, which is what is due.
- **Two kinds of key in one table, one function that says what each stores.** Window keys
  are stored with the prefix `w:`, which no streak key carries: they cannot be mixed by mistake.
  Only `auth-throttle.ts` reads `last_attempt_at`, and its header says what it means in each kind.
- **Each kind is cleaned with its clock.** Windows are deleted with `pruneWindows`, which cuts with the
  database time: a window that started longer ago than the longest window no longer counts for anyone.
  `pruneThrottle` (the usual cleanup, called by password sign-in and the background
  tasks) still deletes failure streaks with the time of whoever calls it, **no longer touches a
  window row with that time** and, along the way, deletes windows with the same distance (`now - before`) measured
  in the database. There are tests that it does not delete a live one with the process time shifted by an hour or a
  day.
- **Cleanup runs when a request is let through** (`admit`), not only when someone signs in with a
  password: an installation that signs in only with the provider would never reach the sign-in
  cleanup. There only windows are deleted, cutting at the longest window. The windows are
  **constants** (fifteen minutes for callbacks, one hour for tests, ten minutes for the flow); only the
  caps are configured. A configurable window longer than the cut would lose its count before
  closing.

A fixed window allows up to **twice the cap in an instant** across its edge (the end of one
and the start of the next). The maximum per day is the cap times the windows in the day, regardless of the
edge.

### The order and the discount (`apps/web/src/server/auth/rate-limit.ts`)

A request goes through a list of rules, from the most personal to the most shared, and they are **all counted
before doing what costs** (opening the network). If one rejects, **what was counted before is discounted**: the
request did not get to be made. So a person already blocked does not spend the shared quota, and an exhausted
shared key does not spend the person's quota. If the database fails in the middle, what was counted is discounted and
the error comes out: the request does not run.

**Design rule: no shared quota fits within that of a single person** (the shared one is larger than
what one person can spend of it). A person who uses up their own does not leave the others without a way out.
The configuration requires it: if it is not met, the app does not start and the error names the variable.

### The provider's callback

It is counted **after** opening the flow cookie and comparing `state` (what fails there does not reach the
provider and costs nothing, so it spends no quota) and **before** `identityFrom`, which discovers and exchanges.
Three keys, from the most shared to the most bounded:

| Key                                   | Counts                                                       | Factory cap | Window | Discounts the good |
| ------------------------------------- | ------------------------------------------------------------ | ----------- | ------ | ------------------ |
| `o:g`                                 | everyone's callbacks that did not end in a sign-in           | 200         | 15 min | yes                |
| `o:a:{dirección}`                     | those from one source address (only with `CLIENT_IP_HEADER`) | 20          | 15 min | yes                |
| `o:f:{sha256 de la cookie del flujo}` | each callback with that cookie                               | 3           | 10 min | no                 |

- **Why per flow:** the cookie is not spent on the server; without this key it is repeated for ten minutes and
  each repetition reaches the provider. Three callbacks allow the normal one, a reload and a retry. The
  key is the cookie's fingerprint: the cookie is not left in the table or in the log.
- **Why per address and in total, and why only what did not end in a sign-in:** a whole office
  behind a single address signing in at nine must not block itself. A good sign-in
  (or one that asks for the password, or one that identifies again successfully) **discounts its attempt** from
  these two keys, the same as the address of password sign-in. It is counted before so that
  callbacks fired at once do not go past the cap, and it is discounted on seeing the result.
- **Order: global → address → flow.** The new rows are bounded by what comes before: whoever invents
  flows to fill the table exhausts the global one and creates no more.
- **How much it leaves:** one address, 20 failed callbacks every 15 minutes (1,920 a day). All together,
  200 every 15 minutes (19,200 a day).
- **What the person sees:** the callback is a navigation, not an API. A rejection redirects (303) to
  `/login?error=oidc_rate_limited` with its text in es and in en ("too many sign-in attempts with the
  provider from your network; wait a few minutes or sign in with your email and password"), or to the account with
  the usual notice if the flow was to identify again. The flow cookies are deleted. The
  rejection is a `rate_limited` internal to `oidc.complete` and **does not go through its `reject()`**, which writes
  a loose line without a cap.
- **Without `CLIENT_IP_HEADER`** there is no address to trust and the address key does not run
  (`docs/installation.md` says so, next to that variable): behind a proxy, without that variable, the
  limit per address does not exist. The cookie one and everyone's remain. **The cost, accepted by the team
  (23-Nov-2026):** a single source can exhaust the global one and stop sign-in with the provider for up to
  fifteen minutes for everyone; password sign-in keeps working. The event
  `request.rate_limited_shared` with `by: "global"` says so, so that whoever operates knows why
  sign-in fails.
  **Corrected on 24-Nov-2026** (review of boundary F1-5, serious one 2). What was accepted fell
  short. The brake repeats in each fifteen-minute window while the attack lasts, not a single
  time. And password sign-in is also slowed: the hash queue has two turns per process and
  has no maximum length. The team decided that another change is the first thing of the maintenance pass before
  F2, and that it always goes before exposing an installation to the internet.
  **Fixed in [ADR 0133](0133-nobody-without-an-account-blocks-both-sign-ins.md)**.

### Connection tests

It is counted **after** checking that whoever asks administers the workspace (`assertManager`) and, for a
saved connection, **after** checking that the connection belongs to that workspace (`findRow`): whoever does not
administer receives 403 and spends nobody's quota, and the number of a connection of another workspace does not spend
its quota (the keys carry that number). **Before** opening its secrets, resolving anything or calling the
source.

It is never cleared on success: everything is counted, whether it goes well or badly. If a success cleared the count, it would be enough
to interleave a good test to reset it.

| Key                          | Counts                                                                | Factory cap | Shared     |
| ---------------------------- | --------------------------------------------------------------------- | ----------- | ---------- |
| `ct:u:{persona}`             | **every** test of the person, saved or draft, in all their workspaces | 60 per hour | no         |
| `ct:pc:{persona}:{conexión}` | their tests of a saved connection                                     | 20 per hour | no         |
| `ct:c:{conexión}`            | everyone's tests of that connection                                   | 60 per hour | yes (> 20) |
| `cd:p:{persona}`             | their drafts, **without the workspace**                               | 30 per hour | no         |
| `cd:w:{espacio}`             | the drafts of the whole workspace                                     | 90 per hour | yes (> 30) |

- **Order in a saved one:** person → person and connection → connection. **In a draft:** person →
  the person's drafts → workspace.
- **Why there is a per-person cap that covers everything (`ct:u`) (proposal of the team):** without it, whoever
  wants to probe or guess creates a saved connection per destination and tests each one 20 times per hour:
  `ct:pc` does not bound the person and `cd:p` only counts drafts. With `ct:u` a person does not go past
  **60 tests per hour (1,440 a day)** across all their connections and drafts, whatever the
  number of connections. 60 is chosen because it covers human use with room to spare (setting up five connections
  with four attempts each is 20) and leaves that person with a maximum probing of 60 destinations per
  hour. A person with 10 saved connections does not go past 60 calls per hour to the sources, not 200
  (`connection-test-limit.test.ts` proves it, counting calls to a test source).
- **Why `cd:p` goes without the workspace and lower (30 per hour, 720 a day):** the draft is the path
  for probing and for guessing the password of an already saved database (`connectionId` plus another secret). Changing
  workspace does not evade it. A saved test with its fixed configuration is less dangerous and has the
  rest of the 60.
- **Who spends whose quota:** `ct:c` and `cd:w` are spent by all people, but each
  person spends of them at most their own (20 and 30), so it takes more than one person to exhaust
  what is shared (three for a workspace with factory values). If a workspace exhausts the draft
  quota among three administrators, they wait up to an hour; **saving or editing a connection does not
  require testing it**, and the tests of saved connections and those of another workspace have separate
  keys. A person already blocked does not spend the shared quota (it is discounted).
- **A rejection does not reach the source, leaves no `connection.tested` row and does not change `lastTestedAt` or
  `lastTestOk`:** nothing was tested, so the last "ok" is still true. The test counts it in
  calls to a test source, not in time.
- **Answer:** `rate_limited` (429) with `details: { reason: "connection_test_limit",
  retryAfterSeconds }` and the header `Retry-After` (`errorResponse` sets it when a `rate_limited`
  brings `retryAfterSeconds`). **It does not say which key was exhausted**: if it was everyone's, they do not learn who
  else is testing. The screen (`connection-form.tsx` and `test-saved.tsx`) shows its own text with the
  minutes, not that of the key `rate_limited` that already exists, which talks about queries.
- **What is left unbounded:** see "What remains open".

### The security log

Each rejection goes through `SecurityLog.rateLimited` (ADR 0122), with `scope` (`oidc_callback`,
`connection_test`, `connection_draft`), `by` (the key that was exhausted), `until`, and `userId`, `workspaceId`
and `connectionId` if there are any. Never the email, the flow cookie or its fingerprint, or anyone's password
(the subject that shares out the log's quota is not written).

Two events, each with its cap (`SECURITY_LOG_LIMITS`, 1 line per subject and 100 global per
window): **`request.rate_limited`** for the keys of a person, an address or a flow, and
**`request.rate_limited_shared`** for the shared ones (`global`, `connection`, `workspace`). They go
separately so that a spray of personal keys does not cover the line that says everyone's was exhausted,
which is the one that explains to whoever operates why sign-in fails.

### The configuration

Only the caps (the windows are constants, see above). No variable turns the limit off: the minimum
is 1. With several caps on the same thing the lower one rules.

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

They are in `apps/web/.env.example` and in `docs/installation.md` ([Rate limits](../installation.md#rate-limits)). The caps are
a **mandatory** field of `OidcDeps` (`createOidc`) and of `ConnectionTestDeps` (`testGuard`):
forgetting them would mean having no limit, and the compiler prevents it.

## What is assumed, and what happens if it fails

- **About the process clock, nothing.** The limit is measured entirely with the database time: a process
  with its time shifted, by whatever amount, counts, rejects, says how much is left and cleans the same as the others
  ("Changes from the review", point 1). What is assumed is that the database time moves forward: if the
  database turns its clock back, open windows last that much longer (the safe side).
- **That the address can only be trusted with `CLIENT_IP_HEADER` and an intermediary of one's own** (its
  documentation already requires it). Without one's own intermediary, whoever writes the header invents addresses and evades
  the address key: the flow one remains (it carries the fingerprint of a sealed cookie, it cannot be
  invented) and the global one.
- **That the database answers.** If it fails while counting, the request **does not run** (it is rejected with the error) and what
  was counted before is discounted. If it fails while discounting, the extra count remains: the safe side (it is
  rejected before time, never too much) and it is reported in the log (`auth.rate_limit_release_failed`).
- **That a flow cookie identifies a flow:** it carries a random `state` sealed with the app's
  key; an altered cookie does not open and spends no quota.
- **Two instances with different caps** share the count and each compares with its own: in fact
  the lower one rules. Nothing is lost.
- **A fixed window allows twice the cap across its edge.** Said above; the daily maximum does not
  change.

## What it does not cover (stays open)

- **Changing the secret of a saved connection and opening its catalog or querying with it.**
  Closed on 27-Dec-2026 by [ADR 0244](0244-creating-or-changing-a-connection-counts-as-testing-it.md):
  creating a connection and changing its destination or its password count in this same limit.
- **The start of the flow** (closed in [ADR 0133](0133-nobody-without-an-account-blocks-both-sign-ins.md)) (`/api/auth/oidc/start`) minted flow cookies without a cap and, when
  the provider discovery fails, it goes to the provider on each request (the failure is not stored).
  Each cookie is good for three callbacks, and all of them go through the address and the global one.
- **Uploads**: the cap on announced uploads per person or connection is still that task's.
- **The audit of the tests that do run** keeps growing up to the maximum (60 per hour per
  connection, 1,440 a day), as the team decided in another change.

## Main's tests that change by design

- `oidc.test.ts`: the test of "whoever has a password and forgot it…" checked that `auth_throttle`
  was left empty ("no password was tried"). Now the table also stores the windows of this
  limit, and the assertion looks only at the rows that are not windows (`w:`): it still checks that there are no
  password attempts counted.
- Mechanical, without a change to what they check: the inputs of `complete` and `finishOidcCallback` add
  their `request` and their `address`; `createOidc` adds `limits` and `securityLog`; the builders of
  `ConnectionDeps` of four files add `testGuard` (with caps that none of those tests touches);
  the lists of caps of `security-log.test.ts` add the two new events.

## For the tasks that follow

- **A new key of this limit** is added with its rule in `rate-limit.ts` (its own prefix, its
  window in `policy.ts` and added to `LONGEST_THROTTLE_WINDOW_MS`, which is where the three
  cleanups cut) and its cap in the configuration. A
  shared one is added to the list `RATE_LIMIT_PAIRS` of `config.ts` with the personal one it has to
  exceed. The window is not made configurable: the cleanup cuts at the longest.
- **A new connection test, query or load** that opens the network towards what whoever
  administers writes goes through a guard like `ConnectionTestGuard`, after the permission and before the network. Another
  change was closed another way: by charging when the destination or the password is written (ADR 0244).
- **Another change** limits the start of the flow with the same address and global keys, or with its own.
- **Another change** (cap on uploads and queries per person) can use `countInWindow` instead of building
  another counter.
- **Window keys are not read outside `auth-throttle.ts`.** Whoever needs to know whether a key
  is exhausted calls `countInWindow`, which counts; not `throttleState`, which looks at another kind of key.
- **Nothing in this limit compares a database time with the process's.** Whoever needs how much
  is left uses `retryAfterMs`; whoever needs to clean, `pruneWindows`. Subtracting `until` from `new Date()`
  brings the process clock back in.

## Changes from the review

Reviewed by: Fable 5.2, high effort, on 23-Nov-2026 (review PR on `claude/arreglo-161`). It did not
pass without serious ones: three, all three of maintenance. Two were fixed, each with a test that
fails without the fix; the third is of design and stays open with its proposal. The yardstick was the
promise of the assignment (five sentences and the four changes of the proposal); another pending item has no
comments with another. Codex did not review the tip (it failed because of the account's usage limit).

1. **A process with its clock ahead left the limit without effect, for the whole installation (of
   maintenance: a patch where the robust thing fit).** Windows were counted with the database
   time, but the three cleanups deleted them by comparing with the process time: that of `admit`
   (with a five-minute margin), that of password sign-in (`throttle.ts`, without a margin) and
   that of the background tasks. The PR stated it as an assumption ("it does not drift more than five minutes") and
   said that, if it failed, "the limit loosens for that key". Measured, it was more than that: with the
   clock of one instance 70 minutes ahead (a wrongly set time on the server is enough),
   **each request that instance let through deleted all the windows of the table**, its own
   just counted and those of the other instances. No key ever reached its cap: the third
   test with cap 2 passed, and the fourth, and all of them. With ten minutes ahead, by the same
   subtraction, a one-hour window was deleted at 55 (this comes from the arithmetic, it was not measured). Besides,
   `retryAfterSeconds` subtracted `until` (database time) from the process time: measured, with the
   clock 70 minutes ahead it told you to wait one second, and 70 behind, more than two hours. The
   assumption was not needed. Now:
   - `pruneWindows(db, olderThanMs)` deletes windows with the database time, and is the only thing that
     deletes them. `admit` calls it when letting a request through; the five-minute margin
     (`THROTTLE_PRUNE_MARGIN_MS`) is gone, because there are no longer two clocks to reconcile.
   - `pruneThrottle` does not touch a `w:` row with the time of whoever calls it. It still deletes streaks
     as in main and, along the way, calls `pruneWindows` with the distance `now - before`. So
     `throttle.ts` and the background tasks stay as in main and still clean the whole table.
   - `countInWindow` returns `retryAfterMs`, subtracted in the database in the same statement that
     counts; `admit` uses it for `retryAfterSeconds` and for `Retry-After`.
   - Tests: `apps/web/src/server/auth/rate-limit-clock.test.ts` runs `admit` as in the app (without
     injecting the time) with the process clock ten minutes, seventy and one day ahead, and seventy
     behind: the cap is met, the wait is what is left, and neither `admit` nor `pruneThrottle` delete
     a live window. With the PR's code 10 of its 17 fail. In
     `packages/db/src/auth-throttle.test.ts`, the same on `pruneThrottle` and `pruneWindows`.
   - One test of the PR changed by design: "una ventana que cerró hace un momento no se borra por un
     reloj corrido unos minutos" (`rate-limit.test.ts`) tested the margin. Now it checks the
     opposite, which is right without a margin: the one that closed two minutes ago is deleted and the one still
     open is not. Two assertions of `auth-throttle.test.ts` add `retryAfterMs`, and the test of the
     window cleanup calls `pruneWindows`.

2. **A free text from whoever asks reached the security log (of maintenance: it breaks the
   closed list of fields of ADR 0122).** The `connectionId` of a draft is any text
   (`apps/web/src/lib/connection-api.ts:82`, `z.string()` without shape or cap), and the guard passed it
   as it was to the rejection event (`connection-test-limit.ts`). Reproduced: with the cap exhausted,
   a draft with 5,000 letters in that field left a `request.rate_limited` line of 5,330
   characters with the whole text. ADR 0122 says that `action` and `reason` pass only with the shape
   of a code, so that a free text does not reach the log; this field went in without that rule.
   Now `SecurityLog.rateLimited` (the only point that writes the event) notes `connectionId` only
   if it has the shape of an identifier, and the guard takes field by field from the draft instead of copying it
   whole (it brought the configuration with its secrets, though it was not written). Test:
   `connection-test-limit.test.ts`, "el número de conexión que escribe quien pide un borrador no
   llega al registro si es texto libre" (it fails without the fix); the number of a real connection
   is still noted.

3. **Whoever spends a workspace's draft quota leaves no trace (of maintenance; of design,
   not fixed here).** The promise says nobody spends another person's quota without leaving a
   trace. It holds in saved tests (each leaves its `connection.tested` row) and in the
   callback (each failure leaves `auth.oidc.rejected`). Not in drafts: `testConnectionDraft` does not
   note anything (`connections.ts:936`) and the security log notes only whoever was rejected.
   Reproduced with the test's caps (4 per person, 7 per workspace): Ana spends 4, Beto 3 and
   Carla is rejected; in the whole log and in the workspace's audit there is a single line left,
   `request.rate_limited_shared` with Carla's `userId`. Nothing names Ana or Beto. With the
   factory caps it takes three people with 30 drafts each, and the fourth waits up to an
   hour (they can save and test the saved one, which has another key). **Proposal:** an
   audit row `connection.draft_tested` for each draft that runs, with who and with which connector, and
   with the connection if it is a saved one with other data; without the configuration. The limit already bounds it
   (90 per hour per workspace). It is a new audit action, with its text in both languages
   (the language keys are today another task's), and it changes what another change left decided about what is
   audited: the team decides.

**Of maintenance, of another change's class, which its text does not cover** (closed on 27-Dec-2026 by
[ADR 0244](0244-creating-or-changing-a-connection-counts-as-testing-it.md), which counts creating each connection). Creating a connection per destination and
opening its catalog (`refreshCatalog`, `apps/web/src/server/catalog.ts:451`), its preview or a
query opens the network towards what whoever administers wrote without going through this limit. Reproduced:
with a cap of 6 tests per person, 25 new connections with 25 different destinations and one
`refreshCatalog` on each give 25 calls to `open` of the test source, without a rejection. Another
change speaks only of "changing the secret of a saved connection"; and this ADR says (line 165) that
a person is left "with a maximum probing of 60 destinations per hour", which by that path is not true.
It is not fixed here: it asks for a guard in the catalog, the loading of resources and the queries (the
latter are today another task's). Let another change cover it with the same per-person cap.

**Note of 27-Dec-2026:** it is already closed, by charging when the destination or the password is written
([ADR 0244](0244-creating-or-changing-a-connection-counts-as-testing-it.md)).

**What was checked and holds.** With two pools at once on the last quota only one passes,
also crossing counting with discounting and with cleaning (two real connections to the database; not two
Node processes, because the lock is the row's in Postgres). The order of the guard: broken on
purpose before the permission, before checking that the connection belongs to the workspace and without a guard in the
draft, it goes red in `connection-test-limit.test.ts`; the OIDC callback with the limit without effect, in
`oidc.test.ts`. There is no path to `connector.test` other than the two routes. Streak keys start
with `e:`, `a:`, `r:` and `pr:`: none with `w:`, so the assertion of `oidc.test.ts`
that looks only at what is not `w:` cannot hide a password attempt. An empty variable or one with
spaces falls to the factory value before the rule "shared greater than personal", which then does
compare. The flow cookie does not admit another way of being written (the box requires a single one), so
its fingerprint is not dodged by rewriting it. `throttle.ts` does not change, and `LONGEST_THROTTLE_WINDOW_MS`
was already one hour in main.

**Sign-in with a provider can be stopped from outside while the attack lasts, not "up to fifteen
minutes".** It is not a serious one of the phase because nobody is left without access: every account is born with a password
(`createUserWithPassword` is the only thing that creates accounts, from first startup and the invitation),
so password sign-in and recovery go on. But the cost that the team accepted is
written smaller than it is, and they decide it: everyone's key fills again as soon as each
window opens, with 200 false callbacks every 15 minutes (one every 4.5 seconds), from a single source
without `CLIENT_IP_HEADER` and from ten addresses with it. It comes from the arithmetic of the fixed window and from
the PR's test "el tope de todos se agota entre varias direcciones" (`oidc.test.ts`), where a
new address is rejected without having spent anything. It is minor one 1.

**Minor ones, for an issue** (not fixed in this review). Where it says "read" no
reproduction was run: it comes from reading the code.

1. **"Up to fifteen minutes".** This ADR ("The provider's callback", last point) and
   `docs/installation.md:281` say that exhausting everyone's key stops sign-in with the provider
   "for up to fifteen minutes". It is per window and repeats while the attack lasts (above). And with
   `CLIENT_IP_HEADER` "each address spends only its own" (`installation.md:283`) is not enough:
   ten addresses exhaust it. What would solve it at the root is for a browser that already signed in with
   the provider not to depend on everyone's key (a signed device cookie), or whatever
   another change decides.
2. **The line of each failed callback does not say where it came from.** `auth.oidc.rejected`
   (`apps/web/src/server/auth/oidc.ts:594`) does not carry the address or the request number,
   although `complete` already receives them: it is known that there were failures that spent everyone's key, not
   whose. Read.
3. **The events of connection tests do not carry the route or the address.** `getConnectionDeps`
   (`apps/web/src/server/connectors.ts:96`) builds the log only with the request number.
   Read; it is seen in the lines of `connection-test-limit.test.ts`.
4. **With `CLIENT_IP_HEADER` set, a callback that arrives without an address skips that key without
   warning** (`apps/web/src/server/auth/rate-limit.ts:199`). Password sign-in warns with
   `auth.address_unresolved` (`throttle.ts:111`). Read.
5. **A burst from what is already blocked takes up everyone's quota for a moment.** The callback counts
   first everyone's key (`rate-limit.ts:185-218`) and discounts it if the
   address or the flow rejects afterwards. With 200 simultaneous requests from an address or a cookie already
   blocked, a legitimate callback can be rejected "by the global one" without there being 200 failures
   counted. It takes a sustained burst; the order was chosen to bound the new rows.
   Read.
6. **Two instances with different caps lose count when discounting.** "The lower one rules, nothing
   is lost" does not hold in `releaseInWindow` (`packages/db/src/auth-throttle.ts:249`): the one with the lower
   cap sees the other's count as "past the cap" and leaves it at `max - 1`. Only during a
   deployment with changed caps. Read.
7. **The notice says "from your network" also when everyone's key was exhausted**
   (`apps/web/messages/es.json:506` and its pair in `en.json`). Read.
8. **The draft spends quota before validating the connector and its fields**
   (`apps/web/src/server/connections.ts:946`): a badly filled form counts the same as a test
   that went out to the network. Read.
9. **`OIDC_CALLBACK_MAX_PER_FLOW` can end up above `OIDC_CALLBACK_MAX_FAILURES`**
   (`packages/core/src/config.ts:232` and `:419`): the rule "no shared one fits in one's own" does not
   look at that pair. Read.
10. **The SR-07 row of the security walk** (the internal log) was changed by this PR. It is said in the PR, but it is not from its issue.
