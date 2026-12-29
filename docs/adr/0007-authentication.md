# 0007. Authentication: email and password, sessions in the database and attempt limit

Date: 2026-11-17. Status: accepted; two points changed by
[ADR 0058](0058-security-headers-and-content-policy.md): signing out is a route and not an
action, and over https the session cookie carries `__Host-`. [ADR 0060](0060-account-screen.md)
makes the account screens that were left open here, and since then `revokeUserSessions` says
how many sessions it closed and takes them with a lock in the order of their identifier.
[ADR 0096](0096-common-passwords-and-hash-cost.md) changes how the password is saved.
[ADR 0112](0112-session-lifetime-cap-and-previous-session.md) gives sessions a maximum lifetime and
a cap per account, and closes the cookie's session on signing in again.
What is marked as a proposal was not asked for and waits for the team.

## Decision

- **Library.** Better Auth, with the fixed version, over the `user`, `session`, `account`
  and `verification` tables that already existed. It is set up in a single file (`apps/web/src/server/auth/auth.ts`)
  and the rest of the app uses what `server/auth` exports.
- **Only email and password.** Open sign-up is switched off. Accounts are born by
  invitation or at setup, with `createUserWithPassword`, which runs inside the
  caller's transaction.
- **The library's routes are not published.** One signs in and out through server actions.
  That way nothing we do not use is exposed (email change, account deletion and others).
- **The session lives in the database and is read on each request**, without a copy in the cookie. Deleting the
  row cuts access on the next request (`revokeUserSessions`).
- **Cookie.** Only for the server (`HttpOnly`), `SameSite=Lax`, and only over https when
  `APP_URL` is https. It is signed with `AUTH_SECRET`: whoever reads the database cannot build a cookie
  with the identifier they find there. That is why the identifier is saved as is.
- **Duration.** Seven days without use. With use it renews itself, at most once a day, on
  loading a page. It is renewed in `proxy.ts` because it is the only place every page load goes
  through and where the cookie can be rewritten; pages only read.
- **Attempt limit.** Ten consecutive failures with the same email block the next
  attempt, also if it brings the right password. The limit is hooked to the library's
  sign-in, not to the screen: any path that reaches it goes through it.
  - The attempt is counted before checking the password and deleted if it turned out good. With a
    lock per row, several attempts at once do not go over the maximum.
  - An email that does not exist is counted and blocked the same as one that exists, and receives the same
    response. The block does not give away who has an account.
  - The email's hash is saved, not the email.
  - It lives in the database (`auth_throttle` table), not in memory: it works with several instances and in
    serverless mode.
- **Requests from another site.** `proxy.ts` rejects every request that changes something and comes from
  an origin other than `APP_URL`. It also puts the request identifier.
- **Email in lowercase.** It is compared and saved in lowercase, and the database requires it in `user`
  and in `invitation` (migration `0005`).

## Proposals (they were not asked for)

- **Password of 12 to 128 characters**, without composition rules.
- **Block of 15 minutes**, and two failures separated by more than 15 minutes do not count as
  consecutive.
- **Limit per origin address**: 30 failures from the same address block it for 15
  minutes, for whoever tries many emails. It only runs if the installation says which header
  the address comes from (`CLIENT_IP_HEADER` and, if there is a chain of intermediaries,
  `TRUSTED_PROXIES`). Without that no header is trusted, because whoever asks can
  write it.
  - As with email, the attempt is counted before checking the password: a burst
    of attempts launched at once from one address does not go over 30. If the attempt did not end
    in "wrong email or password" (it got in, or the email was already blocked), it is
    discounted. Signing in successfully does not erase the address's failures, because several
    people share it.
  - If the header is configured and a request does not bring an address to trust
    (it is missing, or brings several and there is no `TRUSTED_PROXIES`), the limit per address does not run for
    that request and a warning remains in the log (`auth.address_unresolved`).
- **New table `auth_throttle`**: it is table number 15 of F0; the plan said 14.
- **A seven-day session that renews with use.**

## What it costs

- Anyone who knows an email can block that person's sign-in for 15 minutes by failing
  ten times. It is the cost of blocking by email, which is what the task asks. The block expires
  on its own and does not close already open sessions.
- Without an origin address configured, someone can fill `auth_throttle` by trying different
  emails. Old rows are deleted on each good sign-in.
- If more than 30 people from one same address (an office behind a single outlet) sign in
  at the same instant, one may receive "too many attempts" for a moment: while they are
  checked, their attempts count. It lifts on its own as soon as they get in; retrying is enough.
- **How the password is saved.** The library transforms it with scrypt (N=16384, r=16, p=1,
  32 MB per attempt) and a random salt per password; it is never left in clear or in the log.
  It is lighter than the minimum OWASP recommends today for scrypt (N=131072, r=8, p=1): it was
  left so because each sign-in attempt pays that cost, also those of whoever attacks. The
  parameters are not saved next to the transformed password; the day they are raised one will have to
  recognize today's format and transform again when the person signs in. (Changed by
  [ADR 0096](0096-common-passwords-and-hash-cost.md): now it is scrypt with N=131072, r=8,
  p=1, with the parameters saved next to the hash, and the previous format is redone on signing in.)

## Left open

- **Recovering the password.** No task of F0 covers it and it needs email sending. Until
  it exists, whoever forgets it has to have their account created again.
- **Sign-in with an external provider** (task 13). Done, see ADR 0015: it does not publish the library's
  routes or save the provider's tokens.
- **Periodic cleanup** of expired sessions and of `auth_throttle`: it is advisable to move it to a
  scheduled task (task 12).
- **Account screens**: changing the password and closing the other sessions.

## For the tasks that follow

From `apps/web/src/server/auth`:

- `getSession()` and `requireSession()`: who asks. The second throws `unauthenticated`.
- `createUserWithPassword(tx, { email, name, password })`: creates the person with their password.
  It throws `validation_failed` or `conflict`. It does not open a session.
- `startSession(userId)`: opens the session of someone just created. Only in a server
  action or a route, where cookies can be written.
- `revokeUserSessions(tx, userId)`: closes someone's sessions, for example on removing them.
- `normalizeEmail`, `PASSWORD_MIN_LENGTH`, `PASSWORD_MAX_LENGTH`.
- Actions `signInAction` and `signOutAction` in `server/auth/actions`.
