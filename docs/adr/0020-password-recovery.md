# 0020. Password recovery and minimal email sending

Date: 2026-11-18. Status: accepted. Task 20 of F0. What is marked as a proposal was not asked for.
Since [ADR 0060](0060-account-screen.md), using the link closes the sessions with
`closeSessions`, which takes them with a lock in the order of their identifier. Since
[ADR 0096](0096-common-passwords-and-hash-cost.md), the new password also cannot be
common or be made almost only of the person's email or name. The rest does not change.

The team approved two things: the link is single-use and valid for 30 minutes, and there is a path without
email, in which an administrator generates the link.

## Decision

- **Two paths, one same link.** With email configured, the person asks for it on the sign-in
  screen and it arrives by email. Without email, whoever administers the space generates it in Settings,
  Members, and delivers it on their own. In both cases the link opens the same screen.
- **The link.** It carries a random 32-byte token. Only its hash
  (SHA-256) is saved in the database, in the new table `password_reset` (migration 0007). It expires in 30 minutes. Each
  person has at most one link: asking for another replaces the previous one. Expired ones are deleted by the
  hourly cleanup.
- **Opening the link does not spend it.** Email filters and previews open links
  before the person does. The link is spent on changing the password, not on looking at it.
- **Using it is a single transaction** that takes the link's row with a lock: it changes the
  password, deletes the link, closes **all** the person's sessions and forgets their failed
  sign-in attempts. Used from two tabs at once, it serves only once. Afterwards nobody
  is left inside: the person signs in with the new password.
- **The response does not say whether the account exists.** The screen answers the same for any
  well-written email. And it takes the same time: the cap is counted before looking whether there is an account, and
  searching for it, creating the link and sending the email happens after answering. If the email does not
  go out, whoever operates knows (it stays in the log), not whoever asked.
- **Request cap**, with the same `auth_throttle` table as sign-in and separate keys: 3
  requests per email and 20 per network address, per hour. Past the cap, the request is rejected
  for an hour. The network address only counts if the installation said which header it
  comes in (`CLIENT_IP_HEADER`), the same as in sign-in.
- **The link comes from `APP_URL`**, never from the address the request arrived with: that way a
  request with another server name does not get an email with a link to another site.
- **Audit.** Three new actions: `password_reset.requested` (request by email, without
  author because it is not known who asked), `password_reset.link_created` (an
  administrator generated it, with their name) and `password_reset.completed` (the person changed their password;
  it says by which path the link arrived, who generated it and how many sessions were closed). The
  request and the change are recorded in each of the person's spaces; the generated link, in the space
  it was generated from. Rows never carry the token or its hash. A request for an email
  without an account leaves no row: there is no space to note it in.
- **The token is not written anywhere.** It does not go to the log or to the audit, the page asks the
  browser not to send its address to other sites, and the log of rejected requests
  replaces the route's token with a mark (also that of invitations).
- **Minimal email sending.** An SMTP adapter in `@mixto/platform`, which F4 reuses. It is
  configured with `SMTP_HOST` and `MAIL_FROM` (both or neither), and optional `SMTP_PORT` (587),
  `SMTP_SECURITY` (`starttls`, `tls` or `none`), `SMTP_USER` and `SMTP_PASSWORD`. With `starttls` and
  `tls` encryption is mandatory and the certificate is checked: if the server does not offer
  encryption, the email does not go out. `none` sends in clear and does not admit user or password. The
  emails go in plain text and their text comes from the language keys, in the person's
  language.
- **Protocol library.** `nodemailer`, pinned at the exact version 10.6.0. Speaking SMTP with
  its encryptions and encodings is not written by hand. Its access to files and
  addresses is closed, and every call has a cap of 15 seconds.

## Proposals (they were not asked for)

- **An administrator only generates someone's link if they could do it in all the spaces
  of that person.** The account is a single one for the whole installation: whoever chooses their password
  gets into all their spaces. Without this rule, administering a space would serve to get into
  another. If the person is also in a space the asker does not administer, there is no button and
  the action is rejected.
- **Nobody generates a link for themselves.** Whoever had another person's session open
  could keep the account. Nor for someone with a role higher than their own (the same
  rule that already applies to changing a member).
- **An administrator's link holds while they can still generate it.** It is checked again
  on opening and on using it: if whoever generated it was removed or had their role lowered, or the
  person joined another space, the link already made no longer serves.
- **For whoever can sign in with the identity provider no link is generated** (review of the
  task). It holds for whoever already has a linked identity and for whoever has a verified
  email, because the provider links that person without asking for the password (ADR 0015).
  They do not need the link: they sign in with the provider. And if an administrator changed their
  password, they would keep signing in as always without noticing, while the administrator keeps a
  password of their account for when they have more permissions or join another space. With that
  the all-spaces rule would stop holding over time. It only applies if the installation
  has a provider configured, and it is checked again on opening and using the link.
- **With email configured, the administrator's path is closed.** The person asks for their link
  on their own, and a link passed from hand to hand is weaker than one that reaches the mailbox.
- **A "your password changed" notice** to the account's mailbox, when there is email. If it was not
  its owner, they find out.
- **Changing the password with a link that arrived by email leaves the email as verified.**
  Whoever opened it proved the mailbox is theirs. That affects sign-in with a provider (ADR
  0015): an account with a verified email is no longer asked for the password to link it.
- **An account without a password** (signed in only with the provider) gets one on using the link.
- **The cap's numbers**: 3 per email and 20 per network address, per hour.
- **The permissions contract (ADR 0006) adds a member change**, `resetAccess`, and a
  rejection reason, `self_target`. The rules that were already there do not change.
- **`password_reset` is table 17 of F0.**

## What it costs

- A new dependency (`nodemailer`) and six optional environment variables.
- The end-to-end walks bring up a second installation, with email, besides the
  usual one: whether an installation sends emails is decided on starting. It is 2 more walks
  (9 tests in total) and a few more seconds of startup.
- In serverless mode, sending the email after answering depends on the platform letting
  that work finish. The guide asks for it as a requirement when email is configured.

## Left open

- **The only owner of an installation without email has nobody to generate the
  link**, and the same for whoever is in spaces without a common administrator. Solved in
  task 21 (ADR 0021): a console command for whoever operates the installation, which generates the
  link with its audit row. It also serves whoever lost their mailbox in an
  installation with email, where administrators no longer generate links.
- With email and with an identity provider at once, whoever signs in only with the provider can
  create a password by asking for the link. If an installation wants sign-in only with
  the provider, a setting that switches off password sign-in is needed; today it does not exist.
- Without `CLIENT_IP_HEADER` there is no cap per network address, only per email: someone can ask for
  links for many different emails. At most 3 per hour reach each mailbox. The
  general limit per origin belongs to the web baseline (S2).
- A person without any space can recover their password by email, but no audit
  row remains: rows live in a space.
- It is not checked whether the new password appears in known leaks. The same length
  rule as on creating the account applies. (Since [ADR 0096](0096-common-passwords-and-hash-cost.md)
  common ones from a list that travels with the app are also rejected; checking leaks online
  is still open.)

## Review (2026-11-18)

Another session reviewed the task with a focus on security. The proposals above are accepted: each
one closes a concrete path to keeping someone else's account or to knowing whether it exists. Three
things changed:

- **Signing in with the previous password just while it changes no longer leaves a live session.**
  Checking a password takes a fraction of a second. A sign-in that started before the
  change and finished after left a session open with the old password, because it was born
  when the change had already deleted the others. Whoever knew the old password and kept trying
  to sign in could survive the change. Now sign-in looks at the saved password
  before and after checking it, waiting for a change in progress, and if it changed it annuls
  its own session. It holds for every password sign-in (`signIn` in `server/auth/service`).
  Whoever changes a password has to touch the account's row before deleting the sessions.
- **For whoever can sign in with the identity provider no link is generated** (see the
  proposals).
- **The hourly cleanup deletes unused attempt counts** (`auth_throttle`). Before
  they were only deleted after a good sign-in, and the public recovery screen leaves a
  row for each different email someone writes: the table could grow without cap. Rows
  without an active block and without attempts in the last 2 hours, double the longest window,
  are deleted; a test makes sure that deadline is never left shorter than a window.

What was looked at and stayed as it was: the link cannot be reused or guessed; the response and
its delay do not say whether the account exists; the link comes from `APP_URL`; the token does not reach the
log or the audit; an administrator gains with the link nothing they did not already have at
that moment; and marking the email as verified only happens with a link that reached the
mailbox, after closing the sessions and changing the password of whoever was inside.

Remaining risk, noted: whoever generates a link can use it themselves. In an account that
only signs in with a password that shows, because its owner can no longer sign in and has to ask for
another link, which closes everything again. It is recorded in the audit of each of the person's spaces.
A notice inside the app on signing in ("your password changed with a link such
person generated") would make it visible earlier; it is a proposal for the account screens.

## For the tasks that follow

- **Custom roles.** The all-spaces rule decides today with the factory roles. When
  a space has custom roles, `decideResetAccess` has to receive those of each space:
  without them, a role it does not know counts as a role without permissions.
- **Changing an account's email** (account screens) has to delete its pending recovery
  link and leave the email as not verified.
- **Any other password change** first touches the account's row and then deletes the
  sessions, inside a transaction, so that the care of sign-in holds.

- **F4 (alerts and sends)** uses `createMailerFromConfig` and `Mailer` of `@mixto/platform`, and the
  same variables. The text of each email goes in the language keys, under `mail`.
- The test email server (`@mixto/platform/testing/smtp`) serves to test any
  send without leaving the machine.
- Whoever adds another route with a token in the address adds it to `pathForLog`.
