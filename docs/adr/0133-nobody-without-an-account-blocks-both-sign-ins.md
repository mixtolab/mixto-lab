# 0133. Someone without an account does not block the two sign-ins

Date: 2026-11-24. Status: accepted, reviewed. Fix (serious one 2 of boundary F1-5, N4), which also closes
another change. It touches sensitive paths: `apps/web/src/server/auth/` (`oidc.ts`, `rate-limit.ts`,
`policy.ts`, `password-hash.ts`, `auth.ts`, `throttle.ts`, `security-log.ts`, `service.ts`, `account.ts`,
`password-reset.ts`, `users.ts`, `instance.ts`, `actions.ts`). What is marked as a **proposal** was not asked
for by the plan.

## What changes from earlier ADRs

- [ADR 0125](0125-rate-limit-for-oidc-and-connection-tests.md): the cost the team accepted on 23-Nov-2026
  (without `CLIENT_IP_HEADER`, a single source uses up everyone's key `o:g`) fell short: the block repeats every
  fifteen minutes without end, and password sign-in is blocked too. This ADR fixes it. The three keys of the
  callback (`o:g`, `o:a`, `o:f`) are no longer counted before `identityFrom`, but right before the first real
  call to the provider. Its "Left open" of another change is closed here.
- [ADR 0015](0015-sign-in-with-an-oidc-provider.md): the start of the flow has a cap per address, and a failure
  of the provider's discovery is kept for a while.
- [ADR 0007](0007-authentication.md): the process's password queue has a maximum length.
- [ADR 0122](0122-security-log.md): `auth.sign_in_blocked` gains `by: "queue"`, and `request.rate_limited` gains
  the `scope: "oidc_start"`.

## The problem

1. **The callback from the provider.** `o:g` counted every callback with a good cookie and `state`, whether it
   reached the provider or not. Whoever starts 200 flows (the start is public) and comes back with an invented
   code uses up `o:g`, and sign-in with the provider is blocked for everyone for fifteen minutes, over and over.
2. **The start** (`/api/auth/oidc/start`) had no cap, and if the provider did not deliver its configuration,
   each request asked it again.
3. **The password queue** had two turns per process and endless length. 120 invented sign-ins left a good one
   waiting behind all of them.
4. **In serverless** `CLIENT_IP_HEADER` was optional. Without it there is no per-address limit, and only
   everyone's keys remain.

## What was decided

### 1. Everyone's key counts only what reaches the provider

openid-client lets one put one's own `fetch` (`config[client.customFetch]`). The code exchange, the provider's
keys and the person's data use it. The app puts `gatedFetch`, which before calling asks permission from the
"gate" of the callback under way (`AsyncLocalStorage`). The gate counts the three callback keys a single time,
on the first call. If the limit rejects, the call does not go out and the callback ends in `rate_limited`. If the
database does not answer on counting, the call does not go out and the callback ends with that error. What the
library rejects without calling (an `iss` that does not match, an error the callback brings) spends no key, as a
cookie that does not open or a `state` that does not match did not spend one. Discovery does not go through the
gate: its own deadline looks after it (point 2). What ends in a sign-in is discounted, as before.

**The finding that changes the calculation.** The test provider announces
`authorization_response_iss_parameter_supported`, and the reproduction of the issue did not send `iss`: the
library rejected locally and did not call the provider. With `iss=<emisor>`, which anyone reads from the
provider's public configuration, an invented code **does** reach the exchange. Counting only what reaches the
provider is not enough against whoever sends `iss`. What closes it is the address: each address spends at most 20
failed callbacks (`o:a`) and 30 starts in fifteen minutes, so using up `o:g` (200) asks for at least 10
addresses. That is why point 4 makes the header mandatory in serverless. In server mode without
`CLIENT_IP_HEADER` it stays open (see "What it does not cover").

### 2. The start has a cap per address, and the discovery failure is kept

- **Key `os:a:{dirección}`**, window of 15 minutes, cap `OIDC_START_MAX_PER_ADDRESS`. It only runs with
  `CLIENT_IP_HEADER`, like `o:a`. It is counted before sealing the flow cookie. Past the cap, the person goes back
  to `/login?error=oidc_rate_limited` (or to the account, if they came to identify themselves again), without a
  flow cookie and without the app calling the provider. If something after the count fails (for example,
  discovery), the start is discounted.
- **A start that ends in a sign-in is discounted**, so that an office behind a single address can sign in at
  once. The address and the window of the start go sealed in the flow cookie (`FlowState.start`). On signing in,
  the app discounts in that window. The discount happens only once per flow, thanks to a single-use key
  `os:r:{sha256 de la cookie}` (cap 1, window of 10 minutes, what the cookie lives). Without it, a cookie that
  signs in three times (`OIDC_CALLBACK_MAX_PER_FLOW`) would discount three starts.
- **Without an address.** With `CLIENT_IP_HEADER` set and a request that does not bring it, the start and the
  callback use a single shared key, `sin-direccion`, as if all came from the same address, and leave
  `auth.address_unresolved`. Before, such a request did not run the per-address limit.
- **A broken discovery is kept `OIDC_DISCOVERY_RETRY_SECONDS`** from when it was known. In that while sign-ins
  with the provider fail without asking it, and starts that fail that way spend no quota.
- **(A proposal of the orchestrator) Both values go in the configuration**, in `packages/core/src/config.ts`.
  - `OIDC_START_MAX_PER_ADDRESS`, by default **30** (between 1 and 10,000). What is good is discounted, so what
    is spent are the starts that do not finish: a person who changes their mind, reloads or goes back. 30 in
    fifteen minutes leaves an office plenty of room, and is the same number as the password address one
    (`ADDRESS_THROTTLE`). With 3 callbacks per cookie, it leaves one address 90 possible callbacks, which `o:a`
    caps at 20 anyway.
  - `OIDC_DISCOVERY_RETRY_SECONDS`, by default **30** (between 1 and 3,600). A fallen provider is asked again at
    most twice per minute and per process. When it comes back, sign-in takes at most half a minute to notice.

### 3. The password queue has a maximum length

- `createTurns(limit, maxWaiting)`. The process's turns are `createTurns(2, PASSWORD_QUEUE_MAX)` with
  **`PASSWORD_QUEUE_MAX = 32`**. With the queue full, sign-in throws `PasswordQueueFull` **before queueing and
  without doing the hash**. better-auth receives it as a 429 with code `PASSWORD_BUSY`, the service answers
  `reason: "rate_limited"` and the screen says «hay muchas entradas a la vez, prueba en unos segundos» (keys
  `auth.signIn.busy` and `auth.link.busy`, es and en). An existing email and a nonexistent one receive the same.
- **Why 32.** A single address cannot fill the queue: its attempt cap is counted before comparing
  (`ADDRESS_THROTTLE`, 30), and 30 < 2 + 32. A test demands it. **The maximum wait** of whoever enters the queue,
  with today's cost (some 270 ms per comparison) and 2 turns: 32 ahead, in 16 rounds, plus their own, some
  17 × 270 ms ≈ **4.6 s**.
- **(A proposal of the orchestrator) A rejection for a full queue does not count as a failed attempt.** No
  password was tried. The after hook discounts the attempt of the email (the address was already discounted in
  everything that is not 401) and notes `auth.sign_in_blocked` with `by: "queue"`.
- **The paths of whoever has already proven who they are wait their turn** (`whenFull: "wait"`): changing or
  setting a password from the account, using a recovery link, creating an account with a password, and, after a
  good sign-in, redoing an old hash or checking the password again if another sign-in redid it at the same time.
  All go behind a session, a single-use link, whoever administers or a sign-in that already came out well: someone
  without an account does not reach them, and rejecting them would lose the work of a person who already
  identified themselves. The confirmation of a link with the provider asks for the password through the same
  sign-in as the form, so with the queue full it also answers «hay muchas entradas a la vez».

### 4. Serverless does not start without `CLIENT_IP_HEADER`

`dependencyProblems` demands the variable with `RUN_MODE=serverless`. Without it, startup gives
`config_invalid`, names it and says what to set (the header in which the platform puts the requester's address,
see `docs/deployment/serverless.md`). The serverless guide carries the note for whoever already has an
installation and updates. Server mode does not change: the compose already sets the header, and an installation
of one's own without it still starts (it is said in `docs/installation.md`, "Rate limits").

## What is assumed, and what happens if it fails

- **That the serverless platform sets the header and nobody from outside can write it.** If the requester writes
  it, they invent addresses and evade `o:a` and `os:a`. `o:f` remains (a sealed cookie is not invented) and
  `o:g`, which only counts what reaches the provider. No data is lost or corrupted: the worst is the block of
  provider sign-in that was there before.
- **That libuv has at least 2 threads** (by default it has 4) **and the machine at least 2 free cores.** With
  fewer, the two comparisons do not really run in parallel and the maximum wait grows (with one core, some 9 s);
  the queue keeps its length, so nothing waits without end.
- **That the database time moves forward** (ADR 0125). The cookie carries the beginning of the start window as
  the database gave it. If the window has already closed when the person signs in, the discount does not find the
  row and discounts nothing: the safe side.
- **That the database answers.** If it fails on counting, the call does not go out. If it fails on discounting
  the start, one count too many remains and a warning is given (`auth.rate_limit_release_failed`).
- **That the gate is seen from `gatedFetch`.** `AsyncLocalStorage` follows the callback through the library's
  promises. If a new version of openid-client called outside that context, the call would go out without
  counting. The reproduction tests count real exchanges, so such an update goes red.

## What it does not cover (left open)

- **Server mode without `CLIENT_IP_HEADER`.** A single source that sends `iss` still uses up `o:g` and blocks
  provider sign-in for everyone, and can fill the password queue, which then answers «hay muchas entradas a la
  vez» also to whoever signs in well (instantly, without leaving them waiting). It is not only an oversight:
  leaving the variable empty is what the guide indicates when the app receives requests directly, without an
  intermediary (the server mode compose does set it, with its proxy). The test `oidc-start-limit.test.ts` leaves
  it written, and `docs/installation.md` says it next to the variable.
- **Whoever has accounts and several addresses** can fill the queue with good passwords: each good sign-in is
  discounted from their email and their address. At least 2 addresses (30 each) and 4 accounts (10 per email) are
  needed to have 34 comparisons at once in a process.

## Tests of main that change by design

- `packages/core/src/config.test.ts`, `config-redis-plaintext.test.ts`,
  `packages/platform/src/cache/redis.test.ts`, `apps/web/src/instrumentation-node.test.ts`,
  `apps/web/src/deploy-config.test.ts` and `apps/web/e2e/env.ts`: the serverless configurations add
  `CLIENT_IP_HEADER`, because without it they no longer start. There are new tests that without it it does not
  start.
- `apps/web/src/server/auth/oidc.test.ts`: "si el proveedor no responde, empezar la entrada falla y el intento
  siguiente vuelve a preguntar" becomes "…falla, también en el intento siguiente". Asking again right away was
  the defect. That it is not asked while the kept failure lasts is counted by `oidc-start-limit.test.ts`.
  Mechanical: the builders add `startPerAddress`, `trackAddress` and `discoveryRetryMs`.
- `apps/web/src/server/auth/password-hash.test.ts`: `createTurns(1)` becomes
  `createTurns(1, PASSWORD_QUEUE_MAX)`, without a change in what it checks.
- `apps/web/src/app/api/auth/oidc/start/route.test.ts`: two assertions of what the route passes to `begin` add
  `request`. There are new tests of the rejection.

## For the tasks that follow

- **A device cookie** (a recent good sign-in from this browser) would let through whoever already signed in even
  if the queue or `o:g` are used up. It is what closes what is left in server mode without a header, and what is
  left with accounts.
- **Demanding `CLIENT_IP_HEADER` also in server mode** when the app is behind an intermediary, or warning on
  startup if it is not there. Today it is not known from inside whether there is an intermediary.
- **The shared key `sin-direccion` also on the password.** Today, with the header set and a request that does not
  bring it, password sign-in does not run the per-address limit (it only warns).
- **A new path that compares passwords** decides whether it rejects with the queue full (by default) or waits
  (`whenFull: "wait"`). It waits only if it goes behind an already proven identity.
- **A new call to the provider** inside the callback goes through `gatedFetch` without doing anything: the first
  one counts and the others pass. One outside the callback has no gate and does not count.
- **A new error that crosses from an object of the process to whoever catches it** (the queue, the provider flow,
  the sign-in) carries its mark, like `AppError`: the app loads these modules more than once and `instanceof`
  against one's own class fails between copies ("Changes from the review", point 1).

## Changes from the review

Reviewed by: Fable 5.2, high effort, on 24-Nov-2026 (review PR over `claude/arreglo-467`). It did not pass
without serious ones: one, of the phase, fixed with a test that fails without the fix. The yardstick was the
four promises of the PR. Codex did not review the tip (it failed on the account's usage limit). The gate gave
green with the twelve declarations of the PR, and their reasons hold up.

1. **With the queue full, the built app did not answer «hay muchas entradas a la vez»: it answered a 500 error
   and counted the attempt (serious, of the phase: it leaves promise 3 unfulfilled).** The app loads
   `password-hash.ts` three times in the same process: the previous step (`proxy.ts`), the screens and the routes
   each bring their own copy (it is seen in the output of `next build`, and it is what `AppError` in
   `@mixto/core` already explains). The queue is a single one, of the copy that loads first, which is that of the
   previous step. The sign-in is built by the copy that first asks for it: that of the screens, if the first page
   load of the process arrives without a session (it is the order that was measured; that with a first load with
   a session the two copies coincide is read in the code). `entryTurn` asked `instanceof PasswordQueueFull`
   against the class of its copy and the rejection was of the other one: it did not recognize it. The error came
   out uncaught, and since it was not an error of the library, the step that discounts the attempt did not run.
   - **Measured against the standalone output, over HTTP:** a first startup and, from browsers without a session,
     80 invented sign-ins at once and the owner's behind. Before: 46 of the 80 and the owner's answered 500, and
     the 81 attempts stayed counted (34 were compared). With the fix, in another equal run: 44 and the owner's
     receive the notice, none answers 500, and only the 36 that were compared stay counted.
   - **The fix.** `PasswordQueueFull` is recognized by its mark (`Symbol.for`), like `AppError`, so `instanceof`
     holds between copies. Test: `password-queue-copies.test.ts`, with two copies of the module and the real
     queue of the process.
   - **The same in the start with the provider.** The flow is one per process and is built by the copy of the
     sign-in screen; the start route asked `instanceof OidcRateLimitedError` with its own. Past the cap, the
     person saw «no se pudo entrar con el proveedor» and the log said `auth.oidc.unavailable`, as if the provider
     were down. The cap did block. Measured the same way: the second start went back to
     `/login?error=oidc_failed`; with the fix, to `/login?error=oidc_rate_limited`. Test in
     `start/route.test.ts`.
   - **Why no test saw it.** The queue tests build their own queue, and the route ones, their own flow: a single
     copy of each module. The walks do not fill the queue.

2. **What was attempted and holds.** Measured: the flow cookie written another way (with padding, with the
   ordinary alphabet, with the leftover bits changed) does not open, so its hash is not dodged; ten callbacks at
   once with the same cookie reach the provider three times; a used-up address and another good one at once are
   not confused; the start asked from another site answers 403 and spends no quota (over HTTP); IPv6 addresses
   are counted by their /64 prefix. Read in the code, without running it: a repeated invitation does a single
   transformation, because the invitation row is taken first.

3. **Minor ones, not fixed here** (they go to an issue):
   - **Using up `o:g` asks for 6 addresses, not 10.** The windows are not aligned: an address puts in 19 callbacks
     at the close of its own and 20 on opening the next one, 39 in a single window of everyone's key (measured).
     The "at least 10" of this ADR and of 0125 is 200 / 39.
   - **The hole without an address is wider than "whoever sends `iss`".** With a provider that does not announce
     `authorization_response_iss_parameter_supported`, the invented code reaches the exchange without sending
     `iss`: the reproduction of the issue, as it is, uses up `o:g` the same as in main (measured with a provider
     that does not announce it). The test "la reproducción del issue" passes because the test provider does
     announce it.
   - **With the header set, the password has no cap for whoever arrives without an address**, and a single source
     arrives that way whenever it wants if the header is a list and there is no `TRUSTED_PROXIES` (it sends its
     own header and the platform adds the real one: two values, no address). Measured: 120 sign-ins from one
     source, 34 compared, and the good one from another address receives «muchas entradas a la vez». The
     assumption of this ADR says that in that case "the block of provider sign-in remains"; it is the other way
     round: `sin-direccion` covers the provider and what remains is the password. It is in "For the tasks that
     follow", not in "What it does not cover".
   - **A single recovery link fills the queue without a cap.** Sent 100 times at once, all 100 pass the link check
     and wait a turn (`whenFull: "wait"`): 100 transformations, only one changes the password, and meanwhile
     everyone else's sign-ins receive «muchas entradas a la vez». "What it does not cover" says 2 addresses and 4
     accounts are needed.
   - **More than 30 people of one address in the middle of the flow at once:** the 31st receives the limit notice
     until one of the 30 signs in (measured: as soon as one signs in, the next one starts). The guide says a
     whole office signs in at once.
   - **Two instances with different clocks discount the start of a flow twice.** The cookie expires with the
     process clock and `os:r` with that of the database: if whoever sealed is 6 minutes ahead, the cookie still
     works when `os:r` has already closed (measured: 2, 1, 0). Only whoever has an account takes advantage of it,
     and gains one start.
