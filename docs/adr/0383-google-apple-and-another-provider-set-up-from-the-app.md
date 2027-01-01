# 0383. Google, Apple and another provider at once, set up from the app

Phase and task: The team, 1-Jan

Date: 2027-01-01. Status: accepted. Asked by the team: how someone signs in with Google, with Apple or with
an account of their own, as today. The drawing of each screen was approved before building it.

## Context

The installation could have one identity provider (ADR 0015), written in its variables by whoever runs it.
So Google and Apple could not live together, nobody could turn them on from the app, and in the desktop app,
where nobody writes variables, there was none. The first start asked ten things on one screen.

Google and Apple each have rules of their own that the standard does not have:

- **Google** wants https, or `localhost`, and refuses to be opened inside an app. For an app on a computer it
  gives a client whose secret is not one: it travels inside the app. It does not say when the person identified.
- **Apple** wants a domain with https, always. Its secret is a text the app signs with a key and that lasts six
  months at most. It answers with a form from its own site, says the name only the first time, and does not
  say when the person identified either.

## Decision

- **Three places, one of each: Google, Apple and another one of the standard.** They live together, next to
  the email and the password, which is always there. More than one of the same kind was not asked for.
- **The owner sets them up in Settings, «Sign-in».** Three steps in the same row: create the access there,
  paste the return address, paste here what they gave. The secret is sealed with the master key, like those
  of the connections, does not come back to the browser, and is sealed again when the key is rotated. It asks for
  the permission `workspace.own`: whoever decides who can get in to everything is not each administrator.
- **It is tried before it is turned on.** With keys the provider does not recognize nothing is saved, so the
  sign-in never shows a button that fails. What can be proven without a person is the client, its secret and its
  return address.
- **What is configured today does not change.** `OIDC_*` still works, with its return address. It takes the
  place of its kind and is read-only in Settings, which says who put it there.
- **Getting in with a provider does not create accounts.** Whoever was not invited sees which email they came
  with and what to do. **An invitation can be accepted with the provider**, and so can the first account be
  created. Neither asks for a password.
- **The account of an invitation is the one of the invited email**, also if the provider knows the person by
  another: whoever has the link is who was invited, as with a password. Apple lets people hide their email behind
  an address of its own, and asking for the same one would leave them out.
- **The same email is not enough to link.** Whoever has a password types it once to link the provider, as
  before. In «Your account» each person connects and disconnects theirs, and can create a password if they
  have none. The last way in cannot be taken away.
- **Turning off a provider says who it leaves out**: how many people only get in with it. It can be done
  anyway. Removing it, with its keys, is only for one that is already off.
- **The desktop app brings its Google client** (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and
  `DESKTOP_APP`, which its start puts there). Its window opens the person's browser, they choose their
  account there, and the window gets in by itself. What comes back to the browser opens no session in it: it is
  left waiting, tied to the cookie of the window that asked, and works once. Without the two secrets when it is built, the
  app is the same without that button. Apple is not there: it allows it only on websites and in apps of its store,
  and the screen says so.
- **Confirming who one is (ADR 0060) with Google or Apple** is done by going there and back again, since
  neither says when the person identified. It only counts for whoever has no password here: whoever has one types
  it.
- **Apple's form is the only submission from another site that is let in.** The route does not use it: it turns
  it into the address of any other return, and there the flow cookie decides, which does not travel with the form.
- **The first start is two steps:** the account, and the workspace with its name and currency. The other
  formats are those of the computer, in a line that can be changed.

### The screens with a token say which site they are

An invitation and a password link went out with `Referrer-Policy: no-referrer` (ADR 0058). With it the
browser sends their forms with `Origin: null`, and the guard takes them for another site's: accepting an
invitation with Google was always rejected. They now carry `strict-origin`: it says which site it is and never the address,
which is what has the token. It also makes those two screens work without JavaScript, which ADR 0058 had left
as a limit. The walk that accepts an invitation with Google fails with the previous one.

This changes ADR 0015 (one provider, only from the variables), ADR 0058 (that header) and ADR 0117 (what
counts as having confirmed who one is).

## What was discarded

- **Only variables, with names for Google and Apple.** It leaves out the desktop app and whoever does not run the
  server, who are most of those who asked for it.
- **Creating the account of whoever gets in with Google.** In an installation with an address anybody can
  reach, anybody would get in. By domain of the email it was not asked for; it can be added over this.
- **Linking by the same email, without the password.** Whoever controls that mailbox at a provider would take
  the account here.
- **A window of the app with Google inside.** Google blocks it, and the person would type their password where they
  cannot check whose it is.
- **Showing the buttons greyed out when they are not set up.** Whoever signs in can do nothing about it.

## Consequences

- There is a table, `sign_in_provider`, with at most three rows, and a migration.
- It is read each time someone is going to sign in, so a change holds at once in every instance. What the
  provider says of itself is kept in memory, as before.
- What the real Google and Apple do was taken from their documentation, and the tests use imitations of both. Each has to
  be tried once with a real client before announcing it.
- To rotate the master key, this table is also looked at before retiring the old one
  ([inventory](../security/key-inventory.md)).
