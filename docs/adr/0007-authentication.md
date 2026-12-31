# 0007. Authentication: email and password, sessions in the database and attempt limit

Phase and task: F0 · 5

Date: 2026-11-17. Status: accepted; two points changed by [ADR
0058](0058-security-headers-and-content-policy.md): signing out is a route and not an action, and over
https the session cookie carries `__Host-`. [ADR 0060](0060-account-screen.md) adds the account screens
that were left open here, and since then `revokeUserSessions` says how many sessions it closed and takes
them with a lock in the order of their identifier. [ADR 0096](0096-common-passwords-and-hash-cost.md)
changes how the password is saved. [ADR 0112](0112-session-lifetime-cap-and-previous-session.md) gives
sessions a maximum lifetime and a cap per account, and closes the cookie's session on signing in again.
Anything marked as a proposal was not requested and awaits the team.

## Decision

- **Library.** Better Auth, pinned to a fixed version, on top of the `user`, `session`, `account` and
  `verification` tables that already existed. It is set up in a single file
  (`apps/web/src/server/auth/auth.ts`) and the rest of the app uses what `server/auth` exports.
- **Only email and password.** Open sign-up is switched off. Accounts are created by invitation or at
  setup, with `createUserWithPassword`, which runs inside the caller's transaction.
- **The library's routes are not published.** Signing in and out goes through server actions. That way
  nothing we do not use is exposed (changing email, deleting accounts and so on).
- **The session lives in the database and is read on each request**, without a copy in the cookie.
  Deleting the row cuts off access on the next request (`revokeUserSessions`).
- **Cookie.** Server-only (`HttpOnly`), `SameSite=Lax`, and https-only when `APP_URL` is https. It is
  signed with `AUTH_SECRET`: someone who reads the database cannot forge a cookie from the identifier
  they find there. That is why the identifier is saved as is.
- **Duration.** A session expires after seven days without use. With use it is renewed, at most once a
  day, when a page loads. Renewal happens in `proxy.ts` because it is the only place every page load
  goes through where the cookie can be rewritten; pages only read it.
- **Attempt limit.** Ten consecutive failures with the same email block the next attempt, even if it has
  the right password. The limit is hooked into the library's sign-in, not the screen: any path that
  reaches the sign-in goes through it.
  - The attempt is counted before the password is checked and removed if it succeeds. With a row lock,
    simultaneous attempts cannot exceed the maximum.
  - An email that does not exist is counted and blocked just like one that does, and gets the same
    response. Blocking does not reveal who has an account.
  - A hash of the email is saved, not the email itself.
  - It lives in the database (`auth_throttle` table), not in memory: it works with several instances and
    in serverless mode.
- **Requests from another site.** `proxy.ts` rejects every request that changes something and comes from
  an origin other than `APP_URL`. It also assigns the request identifier.
- **Lowercase email.** Emails are compared and saved in lowercase, and the database enforces this in
  `user` and in `invitation` (migration `0005`).

## Proposals (they were not asked for)

- **Password of 12 to 128 characters**, without composition rules.
- **Block of 15 minutes**, and two failures separated by more than 15 minutes do not count as
  consecutive.
- **Limit per origin address**: 30 failures from the same address block it for 15 minutes, to stop
  someone trying many emails. It only applies if the installation says which header carries the address
  (`CLIENT_IP_HEADER` and, if there is a chain of intermediaries, `TRUSTED_PROXIES`). Otherwise no
  header is trusted, because the client can write whatever it likes.
  - As with email, the attempt is counted before the password is checked: a burst of simultaneous
    attempts from one address cannot exceed 30. If the attempt does not end in "wrong email or password"
    (it succeeded, or the email was already blocked), it is subtracted. A successful sign-in does not
    clear the address's failures, because several people share it.
  - If the header is configured and a request does not carry a trustworthy address (the header is
    missing, or lists several and there is no `TRUSTED_PROXIES`), the per-address limit does not apply
    to that request and a warning is logged (`auth.address_unresolved`).
- **New table `auth_throttle`**: it is table number 15 of F0; the plan said 14.
- **A seven-day session that renews with use.**

## What it costs

- Anyone who knows an email can block that person's sign-in for 15 minutes by failing ten times. This is
  the cost of blocking by email, which is what the task asks for. The block expires on its own and does
  not close sessions that are already open.
- Without an origin address configured, someone can fill `auth_throttle` by trying different emails. Old
  rows are deleted on every successful sign-in.
- If more than 30 people from the same address (an office behind a single connection) sign in at the
  same instant, one of them may get "too many attempts" for a moment: while their passwords are being
  checked, their attempts count. It clears itself as soon as they are in; retrying is enough.
- **How the password is saved.** The library hashes it with scrypt (N=16384, r=16, p=1, 32 MB per
  attempt) and a random salt per password; it is never stored or logged in plain text. This is lighter
  than the minimum OWASP currently recommends for scrypt (N=131072, r=8, p=1): it was left that way
  because every sign-in attempt pays that cost, including an attacker's. The parameters are not stored
  next to the hash; when they are raised, the app will have to recognize today's format and hash again
  when the person signs in. (Changed by [ADR 0096](0096-common-passwords-and-hash-cost.md): now it is
  scrypt with N=131072, r=8, p=1, with the parameters saved next to the hash, and the previous format is
  redone on sign-in.)

## Left open

- **Recovering the password.** No F0 task covers it, and it requires sending email. Until it exists,
  anyone who forgets their password has to have their account created again.
- **Sign-in with an external provider** (task 13). Done, see ADR 0015: it does not publish the library's
  routes or store the provider's tokens.
- **Periodic cleanup** of expired sessions and of `auth_throttle`: it should move to a scheduled task
  (task 12).
- **Account screens**: changing the password and closing the other sessions.

## For the tasks that follow

From `apps/web/src/server/auth`:

- `getSession()` and `requireSession()`: who is asking. The second throws `unauthenticated`.
- `createUserWithPassword(tx, { email, name, password })`: creates the person with their password.
  It throws `validation_failed` or `conflict`. It does not open a session.
- `startSession(userId)`: opens a session for someone who was just created. Only in a server action or a
  route, where cookies can be written.
- `revokeUserSessions(tx, userId)`: closes someone's sessions, for example on removing them.
- `normalizeEmail`, `PASSWORD_MIN_LENGTH`, `PASSWORD_MAX_LENGTH`.
- Actions `signInAction` and `signOutAction` in `server/auth/actions`.
