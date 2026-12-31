# 0133. Someone without an account does not block the two sign-ins

Phase and task: F1

Date: 2026-11-24. Status: accepted, reviewed. Fix (serious finding 2 of boundary F1-5, N4), also closing
another change. It touches sensitive paths: `apps/web/src/server/auth/` (`oidc.ts`, `rate-limit.ts`,
`policy.ts`, `password-hash.ts`, `auth.ts`, `throttle.ts`, `security-log.ts`, `service.ts`,
`account.ts`, `password-reset.ts`, `users.ts`, `instance.ts`, `actions.ts`). Anything marked as a
**proposal** was not requested by the plan.

## What changes from earlier ADRs

- [ADR 0125](0125-rate-limit-for-oidc-and-connection-tests.md): the cost the team accepted on
  23-Nov-2026 (without `CLIENT_IP_HEADER`, a single source exhausts the shared key `o:g`) understated
  it: the block recurs every fifteen minutes indefinitely, and password sign-in is blocked too. This ADR
  fixes that. The callback's three keys (`o:g`, `o:a`, `o:f`) are now counted not before `identityFrom`
  but right before the first real call to the provider. Its "Left open" from another change is closed
  here.
- [ADR 0015](0015-sign-in-with-an-oidc-provider.md): flow start has a per-address cap, and a provider
  discovery failure is cached for a while.
- [ADR 0007](0007-authentication.md): the process's password queue has a maximum length.
- [ADR 0122](0122-security-log.md): `auth.sign_in_blocked` gains `by: "queue"`, and `request.rate_limited` gains
  the `scope: "oidc_start"`.

## The problem

1. **The provider callback.** `o:g` counted every callback with a valid cookie and `state`, whether or
   not it reached the provider. Anyone starting 200 flows (start is public) and returning with a made-up
   code exhausts `o:g`, blocking provider sign-in for everyone for fifteen minutes, repeatedly.
2. **The start** (`/api/auth/oidc/start`) had no cap, and if the provider failed to serve its
   configuration, every request asked again.
3. **The password queue** had two turns per process and unbounded length. 120 fake sign-ins left a real
   one waiting behind them all.
4. **In serverless** `CLIENT_IP_HEADER` was optional. Without it there is no per-address limit, only
   shared keys.

## What was decided

### 1. Everyone's key counts only what reaches the provider

openid-client allows a custom `fetch` (`config[client.customFetch]`), used by the code exchange, the
provider's keys and the person's data. The app supplies `gatedFetch`, which asks permission from the
current callback's "gate" (`AsyncLocalStorage`) before calling. The gate counts the three callback keys
once, on the first call. If the limit rejects, the call is not made and the callback ends in
`rate_limited`. If the database does not answer while counting, the call is not made and the callback
ends with that error. What the library rejects without calling (mismatched `iss`, an error in the
callback) spends no key, just as an unopenable cookie or mismatched `state` did not. Discovery bypasses
the gate: its own deadline covers it (point 2). Successful sign-ins are discounted, as before.

**The finding that changes the math.** The test provider advertises
`authorization_response_iss_parameter_supported`, and the issue's reproduction did not send `iss`: the
library rejected locally without calling the provider. With `iss=<emisor>`, readable by anyone from the
provider's public configuration, a made-up code **does** reach the exchange. Counting only what reaches
the provider is not enough against an attacker sending `iss`. The address closes it: each address gets
at most 20 failed callbacks (`o:a`) and 30 starts per fifteen minutes, so exhausting `o:g` (200) takes
at least 10 addresses. Hence point 4 makes the header mandatory in serverless. In server mode without
`CLIENT_IP_HEADER` it stays open (see "What it does not cover").

### 2. The start has a cap per address, and the discovery failure is kept

- **Key `os:a:{dirección}`**, 15-minute window, cap `OIDC_START_MAX_PER_ADDRESS`. Only with
  `CLIENT_IP_HEADER`, like `o:a`. Counted before sealing the flow cookie. Past the cap, the person
  returns to `/login?error=oidc_rate_limited` (or to their account, when reauthenticating), without a
  flow cookie and without calling the provider. If anything after counting fails (discovery, for
  example), the start is discounted.
- **A start ending in sign-in is discounted**, so an office behind one address can all sign in at once.
  The start's address and window are sealed in the flow cookie (`FlowState.start`). On sign-in the app
  discounts in that window, only once per flow, via a single-use key `os:r:{sha256 de la cookie}` (cap
  1, 10-minute window, the cookie's lifetime). Without it, a cookie signing in three times
  (`OIDC_CALLBACK_MAX_PER_FLOW`) would discount three starts.
- **Without an address.** With `CLIENT_IP_HEADER` set and a request lacking it, start and callback share
  one key, `sin-direccion`, as if all came from one address, and log `auth.address_unresolved`. Before,
  such requests skipped the per-address limit.
- **A failed discovery is cached for `OIDC_DISCOVERY_RETRY_SECONDS`** from when it was known. Meanwhile
  provider sign-ins fail without asking it, and starts failing that way spend no quota.
- **(Orchestrator proposal) Both values are configuration**, in `packages/core/src/config.ts`.
  - `OIDC_START_MAX_PER_ADDRESS`, default **30** (1 to 10,000). Successes are discounted, so only
    unfinished starts count: someone changing their mind, reloading or going back. 30 per fifteen
    minutes leaves an office ample room, matching the password-per-address cap (`ADDRESS_THROTTLE`).
    With 3 callbacks per cookie, one address gets up to 90 callbacks, which `o:a` caps at 20 anyway.
  - `OIDC_DISCOVERY_RETRY_SECONDS`, default **30** (1 to 3,600). A downed provider is retried at most
    twice a minute per process. Once it returns, sign-in notices within half a minute.

### 3. The password queue has a maximum length

- `createTurns(limit, maxWaiting)`. The process's turns are `createTurns(2, PASSWORD_QUEUE_MAX)` with
  **`PASSWORD_QUEUE_MAX = 32`**. With a full queue, sign-in throws `PasswordQueueFull` **before queueing
  and without hashing**. better-auth receives a 429 with code `PASSWORD_BUSY`, the service returns
  `reason: "rate_limited"` and the screen says «hay muchas entradas a la vez, prueba en unos segundos»
  (keys `auth.signIn.busy` and `auth.link.busy`, es and en). Existing and nonexistent emails get the
  same.
- **Why 32.** One address cannot fill the queue: its attempt cap is counted before comparing
  (`ADDRESS_THROTTLE`, 30), and 30 < 2 + 32. A test enforces it. **The maximum wait** for a queued
  request, at today's cost (about 270 ms per comparison) and 2 turns: 32 ahead in 16 rounds, plus its
  own, about 17 × 270 ms ≈ **4.6 s**.
- **(Orchestrator proposal) A full-queue rejection does not count as a failed attempt.** No password was
  tried. The after hook discounts the email's attempt (the address is already discounted for everything
  but 401) and records `auth.sign_in_blocked` with `by: "queue"`.
- **Paths for already-authenticated people wait their turn** (`whenFull: "wait"`): changing or setting a
  password from the account, using a recovery link, creating a password account, and, after a successful
  sign-in, rehashing an old hash or rechecking the password if another sign-in rehashed it concurrently.
  All sit behind a session, a single-use link, an administrator or a successful sign-in: someone without
  an account cannot reach them, and rejecting them would discard the work of an authenticated person.
  Confirming a provider link asks for the password through the same sign-in as the form, so with a full
  queue it also says «hay muchas entradas a la vez».

### 4. Serverless does not start without `CLIENT_IP_HEADER`

`dependencyProblems` requires the variable with `RUN_MODE=serverless`. Without it, startup fails with
`config_invalid`, naming it and saying what to set (the header where the platform puts the requester's
address; see `docs/deployment/serverless.md`). The serverless guide has a note for existing
installations upgrading. Server mode is unchanged: the compose already sets the header, and a custom
installation without it still starts (documented in `docs/installation.md`, "Rate limits").

## What is assumed, and what happens if it fails

- **That the serverless platform sets the header and outsiders cannot.** If a requester writes it, they
  forge addresses and evade `o:a` and `os:a`. `o:f` remains (a sealed cookie cannot be forged) and
  `o:g`, which counts only what reaches the provider. No data is lost or corrupted: at worst the earlier
  provider sign-in block returns.
- **That libuv has at least 2 threads** (4 by default) **and the machine at least 2 free cores.** With
  fewer, the two comparisons do not truly run in parallel and the maximum wait grows (about 9 s with one
  core); the queue stays bounded, so nothing waits forever.
- **That database time moves forward** (ADR 0125). The cookie carries the start window's beginning as
  given by the database. If the window has closed when the person signs in, the discount finds no row
  and discounts nothing: the safe side.
- **That the database responds.** If counting fails, the call is not made. If discounting the start
  fails, one extra count remains and a warning is logged (`auth.rate_limit_release_failed`).
- **That `gatedFetch` sees the gate.** `AsyncLocalStorage` follows the callback through the library's
  promises. If a new openid-client version called outside that context, the call would go uncounted. The
  reproduction tests count real exchanges, so such an upgrade goes red.

## What it does not cover (left open)

- **Server mode without `CLIENT_IP_HEADER`.** One source sending `iss` still exhausts `o:g`, blocking
  provider sign-in for everyone, and can fill the password queue, which then says «hay muchas entradas a
  la vez» even to valid sign-ins (instantly, without making them wait). It is not just an oversight: the
  guide says to leave the variable empty when the app receives requests directly, without an
  intermediary (the server-mode compose does set it, with its proxy). `oidc-start-limit.test.ts` records
  this, and `docs/installation.md` says it next to the variable.
- **Someone with accounts and several addresses** can fill the queue with correct passwords: each
  successful sign-in is discounted from their email and address. At least 2 addresses (30 each) and 4
  accounts (10 per email) are needed for 34 concurrent comparisons in one process.

## Tests of main that change by design

- `packages/core/src/config.test.ts`, `config-redis-plaintext.test.ts`,
  `packages/platform/src/cache/redis.test.ts`, `apps/web/src/instrumentation-node.test.ts`,
  `apps/web/src/deploy-config.test.ts` and `apps/web/e2e/env.ts`: serverless configurations add
  `CLIENT_IP_HEADER`, without which they no longer start. New tests cover that.
- `apps/web/src/server/auth/oidc.test.ts`: "si el proveedor no responde, empezar la entrada falla y el
  intento siguiente vuelve a preguntar" becomes "…falla, también en el intento siguiente". Asking again
  immediately was the defect. `oidc-start-limit.test.ts` checks nothing is asked while the cached
  failure lasts. Mechanical: the builders add `startPerAddress`, `trackAddress` and `discoveryRetryMs`.
- `apps/web/src/server/auth/password-hash.test.ts`: `createTurns(1)` becomes
  `createTurns(1, PASSWORD_QUEUE_MAX)`, with no change in what it checks.
- `apps/web/src/app/api/auth/oidc/start/route.test.ts`: two assertions on what the route passes to
  `begin` add `request`. New tests cover the rejection.

## For the tasks that follow

- **A device cookie** (a recent successful sign-in from this browser) would let returning users through
  even with the queue or `o:g` exhausted. It would close what remains in server mode without a header,
  and with accounts.
- **Requiring `CLIENT_IP_HEADER` in server mode too** behind an intermediary, or warning at startup when
  missing. Today the app cannot tell whether there is one.
- **The shared `sin-direccion` key for passwords too.** Today, with the header set and a request lacking
  it, password sign-in skips the per-address limit (it only warns).
- **A new password-comparing path** decides whether to reject on a full queue (default) or wait
  (`whenFull: "wait"`). It waits only behind an already proven identity.
- **A new provider call** inside the callback goes through `gatedFetch` automatically: the first counts,
  the rest pass. Outside the callback there is no gate and nothing counts.
- **A new error crossing from a process-wide object to its catcher** (the queue, provider flow, sign-in)
  carries its marker, like `AppError`: the app loads these modules more than once, and `instanceof`
  against one's own class fails across copies ("Changes from the review", point 1).

## Changes from the review

Reviewed by: Fable 5.2, high effort, on 24-Nov-2026 (review PR on `claude/arreglo-467`). It did not pass
clean: one serious phase-level finding, fixed with a test that fails without the fix. The yardstick was
the PR's four promises. Codex did not review the head (account usage limit). The gate passed with the
PR's twelve declarations, whose reasons hold.

1. **With a full queue, the built app did not answer «hay muchas entradas a la vez»: it returned a 500
   and counted the attempt (serious, phase-level: breaks promise 3).** The app loads `password-hash.ts`
   three times in one process: the proxy step (`proxy.ts`), screens and routes each bundle their own
   copy (visible in `next build` output; `AppError` in `@mixto/core` already explains it). There is one
   queue, from the first copy loaded, the proxy's. Sign-in is built by whichever copy first requests it:
   the screens', if the process's first page load has no session (the measured order; that both coincide
   when the first load has a session was read in the code). `entryTurn` checked
   `instanceof PasswordQueueFull` against its copy's class, while the rejection came from the other: not
   recognized. The error escaped uncaught, and not being a library error, the attempt discount step
   never ran.
   - **Measured over HTTP against the standalone build:** a fresh start and, from sessionless browsers,
     80 fake sign-ins at once with the owner's after them. Before: 46 of the 80 and the owner's answered
     500, and all 81 attempts stayed counted (34 were compared). With the fix, in an identical run: 44
     and the owner get the notice, none answers 500, and only the 36 compared stay counted.
   - **The fix.** `PasswordQueueFull` is recognized by a marker (`Symbol.for`), like `AppError`, so
     `instanceof` works across copies. Test: `password-queue-copies.test.ts`, with two module copies and
     the real process queue.
   - **Same for the provider start.** The flow is one per process, built by the sign-in screen's copy;
     the start route checked `instanceof OidcRateLimitedError` with its own. Past the cap, the person
     saw «no se pudo entrar con el proveedor» and the log said `auth.oidc.unavailable`, as if the
     provider were down. The cap did block. Measured likewise: the second start returned to
     `/login?error=oidc_failed`; with the fix, to `/login?error=oidc_rate_limited`. Test in
     `start/route.test.ts`.
   - **Why no test caught it.** Queue tests build their own queue, route tests their own flow: one copy
     of each module. Walkthroughs do not fill the queue.

2. **Attacks that did not work.** Measured: a differently encoded flow cookie (with padding, with the
   standard alphabet, with altered trailing bits) does not open, so its hash cannot be dodged; ten
   concurrent callbacks with one cookie reach the provider three times; an exhausted address and a fresh
   one concurrently are not confused; a start requested cross-site answers 403 and spends no quota (over
   HTTP); IPv6 addresses are counted by /64 prefix. Read in code, not run: a repeated invitation does
   one transformation, since the invitation row is claimed first.

3. **Minor findings, not fixed here** (go to an issue):
   - **Exhausting `o:g` takes 6 addresses, not 10.** Windows are not aligned: an address lands 19
     callbacks at the end of its window and 20 at the start of the next, 39 within one window of the
     shared key (measured). The "at least 10" here and in 0125 is 200 / 39.
   - **The no-address gap is wider than "whoever sends `iss`".** With a provider not advertising
     `authorization_response_iss_parameter_supported`, a made-up code reaches the exchange without
     `iss`: the issue's reproduction, unchanged, exhausts `o:g` as on main (measured against such a
     provider). The test "la reproducción del issue" passes because the test provider does advertise it.
   - **With the header set, password sign-in has no cap for requests without an address**, and one
     source can arrive that way at will if the header is a list and `TRUSTED_PROXIES` is unset (it sends
     its own header and the platform appends the real one: two values, no address). Measured: 120
     sign-ins from one source, 34 compared, and a valid one from another address gets «muchas entradas a
     la vez». This ADR's assumption says that in that case the worst is the provider sign-in block; it
     is the other way round: `sin-direccion` covers the provider, and the password is what remains. It
     is under "For the tasks that follow", not "What it does not cover".
   - **One recovery link can fill the queue without limit.** Sent 100 times at once, all 100 pass the
     link check and wait a turn (`whenFull: "wait"`): 100 transformations, only one changes the
     password, while everyone else's sign-ins get «muchas entradas a la vez». "What it does not cover"
     says 2 addresses and 4 accounts are needed.
   - **More than 30 people behind one address mid-flow at once:** the 31st gets the limit notice until
     one of the 30 signs in (measured: as soon as one does, the next starts). The guide says a whole
     office signs in at once.
   - **Instances with skewed clocks can discount one flow's start twice.** The cookie expires by the
     process clock and `os:r` by the database's: if the sealer is 6 minutes ahead, the cookie still
     works after `os:r` closes (measured: 2, 1, 0). Only an account holder can exploit it, gaining one
     start.
