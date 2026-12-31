# 0020. Password recovery and minimal email sending

Phase and task: F0 · 20

Date: 2026-11-18. Status: accepted. Task 20 of F0. Anything marked as a proposal was not requested.
Since [ADR 0060](0060-account-screen.md), using the link closes the sessions with `closeSessions`, which
takes them with a lock in the order of their identifier. Since [ADR
0096](0096-common-passwords-and-hash-cost.md), the new password also cannot be a common one or consist
almost entirely of the person's email or name. The rest does not change.

The team approved two things: the link is single-use and valid for 30 minutes, and there is a path
without email, in which an administrator generates the link.

## Decision

- **Two paths, the same link.** With email configured, the person requests it on the sign-in screen and
  it arrives by email. Without email, a space administrator generates it in Settings, Members, and
  delivers it by their own means. In both cases the link opens the same screen.
- **The link.** It carries a random 32-byte token. Only its hash (SHA-256) is saved in the database, in
  the new table `password_reset` (migration 0007). It expires after 30 minutes. Each person has at most
  one link: requesting another replaces the previous one. Expired ones are deleted by the hourly
  cleanup.
- **Opening the link does not use it up.** Email filters and previews open links before the person does.
  The link is used up when the password is changed, not when it is looked at.
- **Using it is a single transaction** that locks the link's row: it changes the password, deletes the
  link, closes **all** the person's sessions and clears their failed sign-in attempts. Used from two
  tabs at once, it works only once. Afterwards nobody is left signed in: the person signs in with the
  new password.
- **The response does not say whether the account exists.** The screen gives the same answer for any
  well-formed email. And it takes the same time: the cap is counted before checking whether there is an
  account, and looking it up, creating the link and sending the email happen after responding. If the
  email does not go out, the operator finds out (it is logged), not the requester.
- **Request cap**, using the same `auth_throttle` table as sign-in with separate keys: 3 requests per
  email and 20 per network address, per hour. Past the cap, requests are rejected for an hour. The
  network address only counts if the installation said which header carries it (`CLIENT_IP_HEADER`), as
  in sign-in.
- **The link is built from `APP_URL`**, never from the address the request arrived on: that way a
  request with a different server name cannot get an email with a link to another site.
- **Audit.** Three new actions: `password_reset.requested` (request by email, with no author because it
  is not known who asked), `password_reset.link_created` (an administrator generated it, under their
  name) and `password_reset.completed` (the person changed their password; it says which path the link
  came by, who generated it and how many sessions were closed). The request and the change are recorded
  in each of the person's spaces; a generated link, in the space it was generated from. Rows never carry
  the token or its hash. A request for an email with no account leaves no row: there is no space to
  record it in.
- **The token is not written anywhere.** It does not go to the log or the audit, the page asks the
  browser not to send its address to other sites, and the log of rejected requests replaces the route's
  token with a placeholder (also the invitation one).
- **Minimal email sending.** An SMTP adapter in `@mixto/platform`, which F4 reuses. It is configured
  with `SMTP_HOST` and `MAIL_FROM` (both or neither), and optionally `SMTP_PORT` (587), `SMTP_SECURITY`
  (`starttls`, `tls` or `none`), `SMTP_USER` and `SMTP_PASSWORD`. With `starttls` and `tls`, encryption
  is mandatory and the certificate is verified: if the server does not offer encryption, the email is
  not sent. `none` sends in plain text and does not allow a user or password. Emails are plain text, and
  their wording comes from the language keys, in the person's language.
- **Protocol library.** `nodemailer`, pinned to the exact version 10.6.0. SMTP with its encryption modes
  and encodings is not written by hand. Its access to files and URLs is disabled, and every call has a
  15-second cap.

## Proposals (they were not asked for)

- **An administrator only generates someone's link if they could do it in all of that person's spaces.**
  There is a single account for the whole installation: whoever chooses its password gets into all of
  its spaces. Without this rule, administering one space would be a way into another. If the person is
  also in a space the requester does not administer, there is no button and the action is rejected.
- **Nobody generates a link for themselves.** Someone with another person's session open could keep the
  account. Nor for someone with a higher role than their own (the same rule that already applies to
  changing a member).
- **An administrator's link is valid only while they could still generate it.** It is checked again when
  it is opened and when it is used: if its author was removed or demoted, or the person joined another
  space, the link no longer works.
- **No link is generated for anyone who can sign in with the identity provider** (review of the task).
  This applies to anyone who already has a linked identity and to anyone with a verified email, because
  the provider links that person without asking for the password (ADR 0015). They do not need the link:
  they sign in with the provider. And if an administrator changed their password, they would keep
  signing in as usual without noticing, while the administrator would keep a password to their account
  for when it gains more permissions or joins another space. That would break the all-spaces rule over
  time. It only applies if the installation has a provider configured, and it is checked again when the
  link is opened and used.
- **With email configured, the administrator path is closed.** The person requests their own link, and a
  link passed from hand to hand is weaker than one that goes to the mailbox.
- **A "your password changed" notice** to the account's mailbox, when there is email. If it was not the
  owner, they find out.
- **Changing the password with a link that arrived by email leaves the email verified.** Whoever opened
  it proved the mailbox is theirs. This affects sign-in with a provider (ADR 0015): an account with a
  verified email is no longer asked for the password to link it.
- **An account with no password** (only ever signed in with the provider) gets one by using the link.
- **The cap figures**: 3 per email and 20 per network address, per hour.
- **The permissions contract (ADR 0006) adds a member change**, `resetAccess`, and a rejection reason,
  `self_target`. The existing rules do not change.
- **`password_reset` is table 17 of F0.**

## What it costs

- A new dependency (`nodemailer`) and six optional environment variables.
- The end-to-end walkthroughs bring up a second installation, with email, besides the usual one: whether
  an installation sends email is decided at startup. It adds 2 walkthroughs (9 tests in total) and a few
  more seconds of startup.
- In serverless mode, sending the email after responding depends on the platform letting that work
  finish. The guide lists it as a requirement when email is configured.

## Left open

- **The only owner of an installation without email has nobody to generate their link**, and the same
  goes for someone in spaces with no common administrator. Solved in task 21 (ADR 0021): a console
  command for the operator, which generates the link with its audit row. It also helps anyone who lost
  their mailbox in an installation with email, where administrators no longer generate links.
- With both email and an identity provider, someone who only signs in with the provider can create a
  password by requesting the link. An installation that wants sign-in through the provider only needs a
  setting that turns off password sign-in; it does not exist today.
- Without `CLIENT_IP_HEADER` there is no cap per network address, only per email: someone can request
  links for many different emails. At most 3 per hour reach each mailbox. The general per-origin limit
  belongs to the web baseline (S2).
- A person with no space can recover their password by email, but no audit row is left: rows live in a
  space.
- The new password is not checked against known leaks. The same length rule as when creating the account
  applies. (Since [ADR 0096](0096-common-passwords-and-hash-cost.md), common passwords from a list
  shipped with the app are also rejected; checking leaks online is still open.)

## Review (2026-11-18)

Another session reviewed the task with a focus on security. The proposals above are accepted: each one
closes a concrete way of keeping someone else's account or finding out whether it exists. Three things
changed:

- **Signing in with the old password just as it is being changed no longer leaves a live session.**
  Checking a password takes a fraction of a second. A sign-in that started before the change and
  finished after it left a session open with the old password, because the session was born after the
  change had already deleted the others. Someone who knew the old password and kept trying to sign in
  could survive the change. Now sign-in looks at the saved password before and after checking it,
  waiting for any change in progress, and if it changed it cancels its own session. This applies to
  every password sign-in (`signIn` in `server/auth/service`). Anything that changes a password has to
  touch the account row before deleting the sessions.
- **No link is generated for anyone who can sign in with the identity provider** (see the proposals).
- **The hourly cleanup deletes unused attempt counters** (`auth_throttle`). Before, they were only
  deleted after a successful sign-in, and the public recovery screen leaves a row for every different
  email someone types: the table could grow without limit. Rows with no active block and no attempts in
  the last 2 hours, twice the longest window, are deleted; a test ensures that period never becomes
  shorter than a window.

What was examined and left as it was: the link cannot be reused or guessed; the response and its delay
do not reveal whether the account exists; the link is built from `APP_URL`; the token does not reach the
log or the audit; an administrator gains nothing through the link that they did not already have at that
moment; and the email is only marked as verified with a link that reached the mailbox, after closing the
sessions and changing the password of whoever was inside.

Remaining risk, noted: whoever generates a link can use it themselves. On an account that only signs in
with a password this shows, because its owner can no longer sign in and has to request another link,
which closes everything again. It is recorded in the audit of each of the person's spaces. An in-app
notice on sign-in ("your password was changed with a link generated by such a person") would make it
visible sooner; that is a proposal for the account screens.

## For the tasks that follow

- **Custom roles.** The all-spaces rule currently decides with the factory roles. When a space has
  custom roles, `decideResetAccess` has to receive each space's roles: without them, a role it does not
  know counts as a role with no permissions.
- **Changing an account's email** (account screens) has to delete its pending recovery link and mark the
  email as unverified.
- **Any other password change** first touches the account row and then deletes the sessions, inside a
  transaction, so that the sign-in safeguard holds.

- **F4 (alerts and sends)** uses `createMailerFromConfig` and `Mailer` from `@mixto/platform`, and the
  same variables. The text of each email goes in the language keys, under `mail`.
- The test email server (`@mixto/platform/testing/smtp`) can be used to test any send without leaving
  the machine.
- Whoever adds another route with a token in the URL adds it to `pathForLog`.
