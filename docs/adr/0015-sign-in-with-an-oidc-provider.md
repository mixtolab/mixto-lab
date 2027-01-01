# 0015. Sign-in with an identity provider (OIDC)

Phase and task: F0 · 13

Date: 2026-11-17. Status: accepted; one point changed by [ADR
0058](0058-security-headers-and-content-policy.md): starting the sign-in is a route that returns a page
of the app, not an action that redirects. And another by [ADR
0383](0383-google-apple-and-another-provider-set-up-from-the-app.md): there can be several providers, also
set up from the app. Task 13 of F0. Anything marked as a proposal was not
requested.

## Decision

- **What it is.** Besides email and password, the person can sign in with the identity provider the
  installation configures. It uses the OIDC standard with the authorization code flow: the app sends the
  person to the provider, the provider sends them back with a code and the app exchanges it, server to
  server, for a signed token that says who they are.
- **One provider, set by configuration.** `OIDC_ISSUER`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` are
  set all together or not at all. `OIDC_NAME` is the button's name and `OIDC_SCOPES` the requested
  scopes (by default `openid email profile`). The issuer must use https; http is accepted only for a
  provider on the same machine. Without these variables there is no button and the callback route
  returns 404. Register `APP_URL` + `/api/auth/oidc/callback` with the provider.
- **Any provider that meets the standard works.** The app reads its published description
  (`/.well-known/openid-configuration`) and hard-codes none. The description is cached for an hour; a
  failed read is not cached, and the next attempt asks again.
- **Protocol library.** `openid-client`, pinned to the exact version 6.8.9. Token verification is not
  written by hand. The app's authentication library (ADR 0007) is still in charge of sessions; its
  routes are still not published.
- **What is checked on each sign-in.** PKCE (S256), and a `state` and `nonce` unique to each flow; the
  token's signature against the keys the provider publishes, even if the token comes directly from it;
  that the token is from this issuer, for this app, unexpired and carrying the flow's `nonce`; and that
  the response comes from the expected issuer. If anything does not check out, the person does not get
  in.
- **Signing in does not create accounts.** Only people who already have an account in the app (created
  on first startup or by invitation) get in. Anyone without one sees a notice, and nothing is saved.
- **Linking by verified email.** The first time, the account is looked up by the email the provider
  returns, and only if the provider declares it verified with a real `true` (the string `"true"` or a
  missing value does not count). If the token has no email, the provider is asked for it, and it must
  answer about the same person. Linking also marks the email as verified in the app.
- **An email that could be mistaken for another cannot be used to link.** When lowercased, the K of the
  kelvin sign becomes an ordinary k: the provider treats it as a different email, but here it would be
  compared as another person's. An email with such a letter is rejected with its own notice (review of
  the task). People who are already linked still get in, because the email is no longer checked.
- **Once linked, the identity counts, not the email.** The identity is the issuer plus the `sub` (the
  person's identifier at the provider). It is saved in the `account` table that already existed, with
  `provider_id = oidc:<emisor>`; there is no migration. If the person changes email at the provider,
  they still reach the same account.

## Proposals (they were not asked for)

- **Asking for the password once before linking, in two cases.** (1) The app has never verified the
  account's email, which is currently true of every account because emails are not sent yet. Without
  this check, someone could create an account with another person's email and a password only they know,
  wait for the email's owner to sign in with the provider, and both would end up in the same account.
  (2) The account already has another identity from this provider: the same email with a different `sub`
  may be another person who inherited the mailbox. The password is checked through the usual sign-in and
  counts toward the same attempt limit. An account without a password is linked directly if nobody could
  use it yet, and is rejected if it already has another identity from the provider.
- **The provider's tokens are not saved.** They are only used to find out who is signing in, and then
  discarded. The app does not act on the person's behalf at the provider, so there is nothing to encrypt
  and nothing that can leak.
- **The issuer is part of the name the identity is saved under.** If the installation changes provider,
  a `sub` from the new one is not confused with the same `sub` from the previous one.
- **The flow's data travel in a sealed cookie, not in the database.** It lasts ten minutes, is
  server-only and over https carries the `__Host-` prefix. It is sealed with the box of ADR 0014 and a
  key derived from `AUTH_SECRET`: changing that secret invalidates pending flows along with the
  sessions. Links awaiting password confirmation travel the same way, in another cookie.
- **The person is told little; the log gets the reason.** Four notices on the sign-in screen (it failed,
  unverified email, no account, account with another identity). The exact reason goes to the log
  (`auth.oidc.rejected`), without the email, the token or the secret.

## What it costs

- **A provider that does not declare the email as verified cannot be used to link.** Some do not send
  that field. This is deliberate: without it, anyone controlling an unverified email at the provider
  could get into someone else's account.
- **In F0 the first sign-in with a provider almost always asks for the password**, because the app does
  not verify emails yet. This happens only once per person.
- **If the provider does not respond, you cannot sign in with it** (the app waits up to 10 seconds).
  Password sign-in keeps working.
- **One more dependency.** It stays pinned to an exact version and is updated by hand.

## Left open

- **Limit on the callback route.** Once a flow has started, every call queries the provider. It should
  get a per-origin limit in the web baseline (S2). Done with ADR 0125: per flow cookie, per address and
  in total. The start of the flow has had its per-address cap since ADR 0133.
- **Accepting an invitation by signing in with the provider**, without creating a password. Today the
  invitation creates the account with a password and it is linked afterwards.
- **Account screens**: seeing linked identities and removing one.
- **Providers that do not declare `email_verified`**: if a necessary one turns up, it is decided case by
  case, through configuration and with the risk written down.
- **Several providers at once** and a provider per space: today there is one per installation.
- **Also signing out at the provider.** Leaving the app does not close the provider's session.
- **Audit.** Signing in and linking are recorded in the log; once the audit (task 10) has authentication
  actions, they are recorded there too.

## For the tasks that follow

In `apps/web/src/server/auth`: `oidc.ts` (the flow and the linking rule, `createOidc`),
`oidc-http.ts` (cookies and addresses, `finishOidcCallback`), `flow-box.ts` (the box of the
step data) and `getOidc()` in `instance.ts`, which is null if there is no provider configured.
New routes: `/api/auth/oidc/callback` (the return) and `/login/link` (confirming with a password).

To test without leaving the machine, `testing/fake-oidc-provider.ts` brings up a fake provider that
signs its tokens and can be made to misbehave (another key, another issuer, expired token).
