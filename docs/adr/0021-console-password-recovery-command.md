# 0021. Console command to recover a password

Phase and task: F0 · 21

Date: 2026-11-18. Status: accepted. Task 21 of F0, requested by the team based on what ADR 0020 left
open. Anything marked as a proposal was not requested.

The request: a command for the operator, to be used when nobody can generate the link from the screen.
It reuses the logic of task 20, generates a single-use link valid for 30 minutes, does not show or store
passwords, leaves an audit trail, works in server and serverless modes, and is included in the
installation guide.

## Decision

- **`reset-link <correo>`**. The code lives in `apps/web/src/ops/reset-link.ts` and calls
  `createResetLinkAsOperator`, a new function in `server/auth/password-reset.ts` next to those of the
  other two paths. It uses the same things they do: the same 32-byte token, the same hash in the
  `password_reset` table, the same expiry (`PASSWORD_RESET_TTL_MS`), the same replacement of the
  previous link and the same screen to use it. Using the link does not change: one transaction that
  changes the password, deletes the link and closes all sessions.
- **New origin, `operator`**, in `password_reset.origin` (migration 0008, which only changes the rule of
  allowed values). A link of this origin is valid until it expires, like one that arrived by email:
  there is no administrator whose permission to check again. Using it does not mark the email as
  verified, because nothing about the mailbox was proven. The expiry is computed with the database's
  clock (see "Review").
- **Output.** The link goes alone, on one line, to standard output: it is the only thing that carries
  the token, and it can be copied or piped to another command without any cleanup. Everything else
  (whose it is, until when it is valid, how many spaces it was audited in, or why it failed) goes as a
  JSON log to standard error, the same as migration, and never carries the token or the database
  password. It exits with 0 if it generated the link, 1 if it could not and 2 if it was called
  incorrectly.
- **It does not touch passwords.** It does not ask for one or change the existing one: it only leaves
  the link. The person chooses their own on opening it. Only the token's hash is left in the database.
- **Audit.** A new action, `password_reset.operator_link_created`, with no author (the operator is not a
  Mixto Lab account), in each of the person's spaces, like a request by email. Using the link leaves the
  usual row, `password_reset.completed`, with `origin: "operator"`.
- **It only reads `DATABASE_URL` and `APP_URL`**, with the same rules as when the app starts. It does
  not ask for the installation's secrets: in serverless mode it is run from a machine with the code,
  without copying anything but those two variables. The link is built from `APP_URL`.
- **How it ships in each mode.** In the image it is built into a single file, `ops/reset-link.mjs`, like
  migration (`apps/web/build-ops.mjs`, with esbuild, which `@mixto/db` already used). In server mode:
  `docker compose exec app node ops/reset-link.mjs <correo>`, with the variables the installation
  already passes to the app. In serverless mode and by hand:
  `pnpm -s --filter @mixto/web reset-link <correo>` from the code.

## Proposals (they were not asked for)

- **The command does not apply the administrators' rules.** It works with or without email configured,
  for any role and also for people who sign in with the identity provider. Whoever can run it already
  has the database and its variables: the command gives them nothing they did not have. Task 20's rules
  exist so that administering one space is not a way into another; here no space is involved.
- **It finds the person by their email**, ignoring case and spaces, and says if there is no account with
  that email. There is nothing to hide from the operator.
- **The audit row does not say who ran it.** The system does not know who is at the machine's console;
  the machine's or the platform's log does.
- **The link is not emailed even if there is email.** One of the cases is precisely someone who lost
  their mailbox.

## What it costs

- A small migration and a new audit action, with its text in both languages.
- `esbuild` becomes a development dependency of `@mixto/web` (the same version `@mixto/db` already
  used). The image is 1.2 MB larger.
- A person with no space leaves no audit row: rows live in a space. The standard error log remains. It
  is the same gap the request by email already had.

## For the tasks that follow

- Another operator command goes in `apps/web/src/ops/`, with its entry in `build-ops.mjs` and its `COPY`
  line in the Dockerfile. The `reset-link` test shows how to prove that the built file runs on its own,
  away from the code.
- If there is ever a setting to turn off password sign-in (ADR 0020, still open), this command has to
  respect it.

## Review (2026-11-18)

Another session reviewed the task focusing on three things: that the operator's link is valid until it
expires, that the command skips the administrators' rules, and that the token only comes out through
standard output. The proposals above are accepted. Three things changed:

- **The 30 minutes are counted with the database's clock.** The command computed the expiry with the
  clock of the machine it runs on. In server mode that is the same machine as the app, but in serverless
  mode and by hand it is the operator's: with that clock ahead, the link lived too long, and with it
  behind, the link was born expired. Now `createResetLinkAsOperator` asks the database for the time. The
  other two paths do not change: the app itself generates their links.
- **A notice when the person signs in with the identity provider** (proposed by the review, not
  requested). An administrator cannot generate a link for that person because they would not notice the
  new password (ADR 0020). The command can, and it should be able to: it is the way out if the provider
  stops responding, and refusing would only push the operator into writing to the database by hand, with
  no audit. But the risk is the same, so the command says so: if the account has a linked provider
  identity, it writes the notice `ops.reset_link.signs_in_with_provider` to standard error. It looks at
  the linked identity in the database, not at the configuration: the command still reads only
  `DATABASE_URL` and `APP_URL`.
- **Each origin has its rule written out.** Validity used to say "everything that is not from an
  administrator is valid until it expires". Now it names the three origins, and one it does not know is
  not valid. This matters when rolling back to a previous version (ADR 0019): a row left by a newer
  version does not get through on a rule nobody decided.

What was looked at and stayed as it was:

- **It is valid until it expires, without checking permissions.** That is correct: nobody with a
  permission that can be lost generated it. Using it still goes through the same transaction as the
  others.
- **Skipping the administrators' rules.** Whoever runs the command can write to the database: with that
  they could already set a password or plant a link by hand. The command gives them nothing new, and in
  exchange leaves an audit trail in each of the person's spaces and closes their sessions when used.
  With email configured, the "your password changed" notice also reaches the mailbox.
- **The token.** It only comes out through standard output. It is not in the arguments (the console
  history and the container's events keep the email, not the link), the log, the audit or database
  errors (the log strips their values). The app already replaces the token with a placeholder when it
  logs a link's route. In the image, what a command run with `exec` writes does not go to the
  container's log.

Left open:

- **Someone who lost their mailbox to another person.** The command gives them a way back in, but while
  the account keeps that email, whoever holds the mailbox can request another link from the sign-in
  screen. It needs the ability to change an account's email, which does not exist yet. Proposal, with no
  task in the plan.
- The link stays visible in the operator's console until it is used or expires. The guide asks not to
  run the command where its output is saved.
