# 0015. Sign-in with an identity provider (OIDC)

Date: 2026-11-17. Status: accepted; one point changed by
[ADR 0058](0058-security-headers-and-content-policy.md): starting the sign-in is a route
that answers a page of the app, not an action that redirects. Task 13 of F0. What is marked as
a proposal was not asked for.

## Decision

- **What it is.** Besides email and password, the person can sign in with the identity
  provider the installation configures. The OIDC standard with the code flow is used: the
  app sends the person to the provider, the provider returns them with a code and the app
  exchanges it, server to server, for a signed token that says who they are.
- **One provider, by configuration.** `OIDC_ISSUER`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET`
  go all three or none. `OIDC_NAME` is the button's name and `OIDC_SCOPES` what is asked for
  (by default `openid email profile`). The issuer goes over https; http is only accepted for a
  provider on the machine itself. Without these variables there is no button and the callback route
  answers 404. At the provider `APP_URL` + `/api/auth/oidc/callback` is registered.
- **Any provider that meets the standard works.** The app reads its published description
  (`/.well-known/openid-configuration`) and names none. The description is kept for an
  hour; if the read fails, it is not kept and the next attempt asks again.
- **Protocol library.** `openid-client`, pinned at the exact version 6.8.9. The token
  check is not written by hand. The app's authentication library (ADR
  0007) is still in charge of sessions; its routes are still not published.
- **What is checked on each sign-in.** PKCE (S256), `state` and `nonce` of each
  flow's own; the token's signature against the keys the provider publishes, even if the token comes
  directly from it; that the token is of this issuer, for this app, current and with the flow's
  `nonce`; and that the response comes from the expected issuer. If something does not add up, one does not get in.
- **Signing in does not create accounts.** Only whoever already has an account in the app gets in (created on first
  startup or by invitation). Whoever does not have one sees a notice and nothing is left saved.
- **Linking by verified email.** The first time, the account is searched by the email the
  provider delivers, and only if the provider declares it verified with a real `true`
  (a text `"true"` or a missing datum do not count). If the email does not come in the token, it is asked
  of the provider, which must answer for the same person. On linking, the email is also left
  verified in the app.
- **An email that gets confused with another does not serve to link.** On lowercasing, the K
  of the kelvin sign ends up equal to the ordinary k: for the provider it is another email, and here it would be
  compared as another person's. An email with such a letter is rejected with its notice
  (review of the task). Whoever is already linked gets in all the same, because the email is no longer looked at.
- **After linking the identity rules, not the email.** The identity is the issuer plus the
  `sub` (the person's identifier at the provider). It is saved in the `account` table that already
  existed, with `provider_id = oidc:<emisor>`; there is no migration. If the person changes email
  at the provider, they still get into their same account.

## Proposals (they were not asked for)

- **Asking for the password once before linking, in two cases.** (1) The app never verified the
  account's email, which today is the case for all because emails are not sent yet. Without
  this proof, someone could create an account with another person's email and a password
  only they know, wait for the owner of the email to sign in with the provider and end up both
  inside the same account. (2) The account already has another identity of this provider: the same
  email with another `sub` can be another person who inherited the mailbox. The password is
  checked through the usual sign-in and counts toward the same attempt limit. An account
  without a password is linked directly if nobody could use it yet, and is rejected if it already has another
  identity of the provider.
- **The provider's tokens are not saved.** They only serve to know who is signing in; afterwards they are
  discarded. The app does not act on the person's behalf at the provider, so there is nothing to
  encrypt or that can leak.
- **The issuer goes in the name the identity is saved with.** If the installation changes
  provider, a `sub` of the new one is not confused with the same `sub` of the previous one.
- **The flow's data travel in a sealed cookie, not in the database.** It lasts ten minutes, is
  only for the server and over https carries the `__Host-` prefix. It is sealed with the box of ADR
  0014 and a key derived from `AUTH_SECRET`: changing that secret invalidates the flows along
  with the sessions. What is pending confirmation with a password travels the same way, in another cookie.
- **The person is told little and the log, the reason.** Four notices on the sign-in
  screen (could not, unverified email, no account, account with another identity). The exact
  reason stays in the log (`auth.oidc.rejected`), without the email, the token or the secret.

## What it costs

- **A provider that does not declare the email as verified does not serve to link.** Some do not
  send that datum. It is on purpose: without it, anyone who controls an unverified email at
  the provider would get into another's account.
- **In F0 the first sign-in with a provider almost always asks for the password**, because the app
  does not verify emails yet. It is only once per person.
- **If the provider does not respond, one cannot sign in with it** (it waits up to 10 seconds).
  Password sign-in keeps working.
- **One more dependency.** It remains pinned at an exact version and is updated by hand.

## Left open

- **Limit on the callback route.** With a flow started, each call makes a query to the
  provider. A limit per origin belongs to it in the web baseline (S2).
  Done with ADR 0125: per flow cookie, per address and in total. The start of the flow
  has its cap per address since ADR 0133.
- **Accepting an invitation by signing in with the provider**, without creating a password. Today the invitation
  creates the account with a password and then it is linked.
- **Account screens**: seeing linked identities and removing one.
- **Providers that do not declare `email_verified`**: if a necessary one appears, it is decided case
  by case, by configuration and with its risk written down.
- **Several providers at once** and a provider per space: today it is one per installation.
- **Signing out also at the provider.** Leaving the app does not close the provider's session.
- **Audit.** Signing in and linking stay in the log; when the audit (task 10) has
  authentication actions, they are also noted there.

## For the tasks that follow

In `apps/web/src/server/auth`: `oidc.ts` (the flow and the linking rule, `createOidc`),
`oidc-http.ts` (cookies and addresses, `finishOidcCallback`), `flow-box.ts` (the box of the
step data) and `getOidc()` in `instance.ts`, which is null if there is no provider configured.
New routes: `/api/auth/oidc/callback` (the return) and `/login/link` (confirming with a password).

To test without leaving the machine: `testing/fake-oidc-provider.ts` brings up a made-up
provider that signs its tokens and can be made to misbehave (another key, another issuer, expired token).
