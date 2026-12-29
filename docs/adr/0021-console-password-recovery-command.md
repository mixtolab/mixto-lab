# 0021. Console command to recover a password

Date: 2026-11-18. Status: accepted. Task 21 of F0, asked for by the team starting from what
ADR 0020 left open. What is marked as a proposal was not asked for.

What was asked: a command for whoever operates the installation, to be used when nobody can generate the
link from the screen. It reuses the logic of task 20, generates a single-use link
valid for 30 minutes, does not show or store passwords, leaves an audit, works in server
and serverless modes, and goes into the installation guide.

## Decision

- **`reset-link <correo>`**. The code lives in `apps/web/src/ops/reset-link.ts` and calls
  `createResetLinkAsOperator`, a new function of `server/auth/password-reset.ts` next to
  those of the other two paths. It uses the same as they do: the same 32-byte token, the same
  hash in the `password_reset` table, the same expiry (`PASSWORD_RESET_TTL_MS`), the same
  replacement of the previous link and the same screen to use it. Using the link does not change: one
  transaction that changes the password, deletes the link and closes all sessions.
- **New origin, `operator`**, in `password_reset.origin` (migration 0008, which only changes the
  rule of allowed values). A link of this origin holds until it expires, like one that
  arrived by email: there is no administrator whose permission to check again. Using it does not count the email
  as verified, because nothing about the mailbox was proven. The expiry is counted with the
  database's clock (see "Review").
- **Output.** The link goes alone, on one line, to standard output: it is the only thing that carries the
  token, and it can be copied or passed to another command without cleaning anything. Everything else (whose it is,
  until when it holds, in how many spaces it was audited, or why it failed) goes as a JSON
  log to the error output, the same as migration, and never carries the token or the database's
  password. It ends with 0 if it generated the link, 1 if it could not and 2 if it was called wrong.
- **It does not touch passwords.** It does not ask for any or change the one there is: it only leaves the link. The
  person chooses theirs on opening it. In the database only the token's hash remains.
- **Audit.** New action, `password_reset.operator_link_created`, without author (whoever operates
  is not a Mixto Lab account), in each of the person's spaces, like the request by email. On using
  the link the usual row remains, `password_reset.completed`, with `origin: "operator"`.
- **It only reads `DATABASE_URL` and `APP_URL`**, with the same rules as on starting the app. It does not ask
  for the installation's secrets: in serverless it is run from a machine with the code without
  copying more than those two variables. The link comes from `APP_URL`.
- **How it is delivered in each mode.** In the image it goes built into a single file,
  `ops/reset-link.mjs`, like migration (`apps/web/build-ops.mjs`, with esbuild, which `@mixto/db` already
  used). In server mode: `docker compose exec app node ops/reset-link.mjs <correo>`, with
  the variables the installation already passes to the app. In serverless and by hand:
  `pnpm -s --filter @mixto/web reset-link <correo>` from the code.

## Proposals (they were not asked for)

- **The command does not go through the administrators' rules.** It serves with or without email
  configured, for any role and also for whoever signs in with the identity provider.
  Whoever can run it already has the database and its variables: the command gives them nothing they did not
  have. Task 20's rules exist so that administering a space does not serve to
  get into another; here there is no space involved.
- **It searches for the person by their email**, without distinguishing capitals or spaces, and says if there is no
  account with that email. There is nothing to hide from whoever operates.
- **The audit row does not say who operated.** The system does not know who is at the machine's
  console; the machine's or the platform's log knows it.
- **The link is not sent by email even if there is email.** One of the cases is precisely whoever
  lost their mailbox.

## What it costs

- A small migration and a new audit action, with its text in both languages.
- `esbuild` becomes a development dependency of `@mixto/web` (the same version `@mixto/db`
  already used). The image weighs 1.2 MB more.
- A person without any space leaves no audit row: rows live in a space. The
  error output log remains. It is the same hole the request by email already had.

## For the tasks that follow

- Another command for whoever operates goes in `apps/web/src/ops/`, with its entry in `build-ops.mjs` and
  its `COPY` line in the Dockerfile. The `reset-link` test shows how to prove that the built
  file runs on its own, far from the code.
- If some day there is a setting to switch off password sign-in (ADR 0020, remains
  open), this command has to respect it.

## Review (2026-11-18)

Another session reviewed the task focusing on three things: that the operator's link hold until
it expires, that the command skip the administrators' rules, and that the token come out
only through standard output. The proposals above are accepted. Three things changed:

- **The 30 minutes are counted with the database's clock.** The command computed the expiry
  with the clock of the machine where it runs. In server mode it is the same machine as the app,
  but in serverless and by hand it is the operator's: with that clock ahead the link lived too
  long, and with the clock behind it was born expired. Now `createResetLinkAsOperator` asks the
  database the time. The other two paths do not change: the app itself generates them.
- **Notice when the person signs in with the identity provider** (proposal of the review,
  was not asked for). An administrator cannot generate a link for that person because they would not notice
  the new password (ADR 0020). The command can, and it is good that it can: it is the way out if
  the provider stops responding, and denying it would only push whoever operates to write in the database
  by hand, without audit. But the risk is the same, so the command says it: if the account
  has a linked identity of the provider, it leaves in the error output the notice
  `ops.reset_link.signs_in_with_provider`. It looks at the linked identity in the database, not the
  configuration: the command still reads only `DATABASE_URL` and `APP_URL`.
- **Each origin has its written rule.** Validity said "everything that is not from an
  administrator holds until it expires". Now it names the three origins, and one it does not know does not
  hold. It matters on rolling back to a previous version (ADR 0019): a row a newer
  version left does not pass by a rule nobody decided.

What was looked at and stayed as it was:

- **It holds until it expires, without checking permissions.** It is correct: nobody with a
  permission that can be lost generated it. Using it still goes through the same transaction as the others.
- **Skipping the administrators' rules.** Whoever runs the command can write in the
  database: with that they could already set a password or leave a link by hand. The command gives them
  nothing new, and in exchange leaves an audit in each of the person's spaces and closes their sessions on
  being used. With email configured, besides, the "your password changed" notice reaches the mailbox.
- **The token.** It comes out only through standard output. It does not go in the arguments (the email remains, not
  the link, in the console history and in the container's events), or in the log,
  or in the audit, or in the database errors (the log removes their values). The app
  already replaces the token with a mark when it logs the route of a link. In the image, what an
  order run with `exec` writes does not go to the container's log.

Left open:

- **Whoever lost their mailbox to another person.** The command gives them back the way in, but
  while the account has that email, whoever has the mailbox can ask for another link from the
  sign-in screen. Being able to change an account's email is needed, which does not exist yet.
  Proposal, without a task in the plan.
- The link stays visible in the operator's console until it is used or expires. The guide
  asks not to run the command where what comes out is kept saved.
