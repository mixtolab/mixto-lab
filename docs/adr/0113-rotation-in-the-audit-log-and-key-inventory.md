# 0113. Rotation stays in the audit log, and a key inventory

Date: 2026-11-22. Status: accepted, reviewed. Fix (N3, F1-5), requirement SC-05
of the control list and line S14 of the plan. It touches a sensitive path
(`packages/platform/src/secrets/`) and carries its own review. Without a migration and without new
dependencies. It changes `packages/core/src/config.ts`: the mark of secrets, without changing how anything
is read. What is marked as a proposal was not asked for.

## What was happening

The rotation of `MASTER_KEY` and the batch re-encryption (ADR 0014 and 0024) worked, but:

1. Re-encryption left `secrets.resealed` in the technical log and nothing in `audit_log`: whoever audits
   did not see when the key was rotated or whether it finished.
2. There was no document with each key and secret of the installation, its algorithm, where it lives and how
   it is rotated.

Besides, the batch of `resealConnectionSecrets` was not a unit: it read the secrets, sealed
each one again with its own statement and counted at the end. A cut halfway left half changed and
no record of it.

## Decision

### The audit row

1. **One `secrets.resealed` row per space and per batch** in which that space had something sealed
   again. Without an author (`actor_id` empty: the task did it), with its time set by the database like every audit
   row. The detail (`after`) carries:
   `origin` (`tick`: the call to the task entry point authorized by `TICK_SECRET`, or `direct`),
   `resealed` (how many secrets of that space were left with today's key in this batch), `failed`
   (how many did not open), `remaining` (how many of that space still have another key after the batch),
   `complete` (`remaining` is zero), `fromKeyIds` (from which keys) and `toKeyId` (to which).
2. **It is per space because `audit_log.workspace_id` is mandatory** and each secret belongs to a space.
   A space sees on its own audit screen when and how many of its secrets were rotated.
   Doing it per installation required making that column nullable, a migration that changes the table on
   which the whole audit depends: it did not fit in this fix (see "What remains open").
3. **What the row never carries:** the value of any key, or a piece of it; any secret in clear; any
   sealed text. It carries the **identifier** of the keys (`k1`, `k2`), which is not part of the key:
   it is the label the operator chose, and it already travels in each sealed text and in the tables
   (`connection_secret.key_id`). Without that identifier the row would not say from which key to which it was rotated.
   _(It is an assumption: that the identifier is not secret. If someone chose it derived from the
   key, they would be breaking the rule of `docs/security/key-inventory.md`, which asks for it to be
   arbitrary (steps of [Rotating the master key](../security/key-inventory.md#rotating-the-master-key)). The test looks for every 12-character piece of the keys, in base64, base64url and hex.)_
4. **A pass that changed nothing leaves no row.** Whoever could not open a secret retries it on
   each call; one row per attempt would fill the audit with the same thing. The failure is seen in the row
   of the batch that did move forward (`failed`, `remaining`, `complete: false`) and stays in the technical log
   (`secrets.reseal_failed`).

### So that the row does not lie

5. **The row goes in the same transaction as the batch that justifies it.** `resealConnectionSecrets`
   opens a transaction, seals again and changes the batch's secrets, counts what is left per
   space and writes the rows, all before committing. If the batch is cut (an error that is not from the
   box, a connection that drops, a restart), the transaction is rolled back: not a single secret is left
   changed, nor a row. If the row cannot be written, nothing is changed either, and the next
   call retries it. **What happens if something fails is never losing a secret:** a secret that was
   not rotated keeps its previous key, which still opens it, and the audit does not claim it finished.
6. **`complete` is measured inside the transaction, with the turn taken.** `remaining` is counted per
   space after the batch's changes. With a single batch at a time, what the last row of
   a space says is what there was when the last change in it was committed.
7. **One batch at a time, with a turn that does not wait.** The batch takes the row `secrets.reseal_turn` of
   `app_setting` with `select … for update skip locked`. If another instance holds it, this one does not wait or
   hang: it says `busy` and the next call of the scheduler does it. Without the turn, two instances at once could leave in their rows a `remaining` greater than
   zero that was no longer true: each one saw uncommitted what the other changed. **A loose database
   lock is not used** (`pg_advisory_*`, ADR 0067: any session of the same database can
   take it and `pnpm check:locks` watches for it). A row lock cannot be taken by whoever cannot
   write to that table, and `skip locked` means that, even if someone took it, the only thing that happens is that a
   pass is skipped. The turn's row is created outside the batch's transaction
   (`insert … on conflict do nothing`), so two instances that create it at once do not wait for each other longer
   than one statement. The batch's transaction carries its own idle session timeout, so that an
   instance stopped halfway does not leave the turn and the secrets taken (review, point 2).

8. **The row's time and the turn.** The audit list orders by the row's time, which is that of the
   start of its transaction (ADR 0077), and not that of when it was committed. An instance that started its
   transaction earlier but took the turn after another committed would leave a row with an older time
   and newer data: "the most recent row" of a space could say it was left half done
   when it had already finished. That is why the turn's row keeps the database time of the last batch that left
   rows (`lastBatchAt`, written with `now()` in the same transaction), and a batch whose transaction
   started before or at the same time comes out as `busy` without writing. _(Assumption: the database's clock
   does not go back. If it did, batches are skipped until it passes it; a secret is never lost or
   overwritten, and the next call retries it.)_

### The inventory

9. **`docs/security/key-inventory.md`**, with two sections on the configuration and one on
   what is derived:
   - [Configuration secrets](../security/key-inventory.md#configuration-secrets): each secret variable with its algorithm, where it lives and how it
     is rotated (`MASTER_KEY`, `MASTER_KEY_READ_ONLY`, `AUTH_SECRET`, `TICK_SECRET`, `OIDC_CLIENT_SECRET`,
     `SMTP_PASSWORD`, `S3_SECRET_ACCESS_KEY`, and `DATABASE_URL` and `REDIS_URL`, which carry the password
     of the database and of Redis inside).
   - [Configuration variables that are not secret](../security/key-inventory.md#configuration-variables-that-are-not-secret): all the others, by name.
   - [Derived keys and stored secrets](../security/key-inventory.md#derived-keys-and-stored-secrets): what is not a variable but is a key or a secret
     (the usage key of `MASTER_KEY`, the connections' secrets, the key check, that
     of the sign-in flow, the passwords of the store's roles, people's passwords).
   - The step by step of rotating `MASTER_KEY`, with when to retire the old key by reading the
     audit.
10. **`config.ts` declares what is secret, in a single place.** Every secret variable is marked in the
    schema with `markSecret` (or with `secret(…)` and `optionalSecret`, which have it set): it is a
    zod mark (`.meta({ secret: true })`) and `SECRET_VARIABLES`, which is exported, comes from reading it on
    each variable of the schema. The seven keys and passwords are marked (`MASTER_KEY`,
    `MASTER_KEY_READ_ONLY`, `AUTH_SECRET`, `TICK_SECRET`, `OIDC_CLIENT_SECRET`, `SMTP_PASSWORD` and
    `S3_SECRET_ACCESS_KEY`) and the two addresses that carry a key inside (`DATABASE_URL` and
    `REDIS_URL`), which the name does not give away.
    **What else changes at run time: nothing.** The mark does not change how the variable is read or
    validated (the 47 cases of `config.test.ts` pass without being touched). `loadConfig` still says only the
    name of the variable and the message of the problem, never its value, so the mark does not change what
    comes out in errors or logs. The mark survives `.refine` and `configSchema.pick` (used by
    `apps/web/src/ops/reset-link.ts`). Zod does not keep it when chaining `.transform`, `.optional`,
    `.default` or `.partial()`; `SECRET_VARIABLES` also looks for it inside what the schema
    wraps, so it does not matter where it is put (corrected in the review, point 4: it said that it
    survived `.transform`). Nothing else reads `configSchema.shape` outside tests.
11. **The test** (`packages/core/src/config-secrets.test.ts`) **does not use a hand-copied list.** The
    variables come from the schema of `config.ts` (`configSchema.shape`) and from its text (any
    `env.NOMBRE` and any uppercase name in quotes, so as not to miss one read outside
    the schema). Which ones are secret is said by `SECRET_VARIABLES`, and only that. The name (`SECRET`,
    `PASSWORD`, `PASSPHRASE`, `TOKEN`, `CREDENTIAL`, or `KEY` as the last word) is a second net.
    It fails if:
    - a variable declared secret, or named like one, is not in the secrets section, or is
      in both;
    - a variable named like a secret is not declared in `config.ts`;
    - the inventory treats as secret a variable `config.ts` does not declare (the case of an
      address with a key whose mark is removed);
    - a variable the configuration reads is in neither of the two sections (also a non-secret
      one: it obliges deciding);
    - a secret does not have its algorithm, its place and its rotation;
    - the inventory names a variable the configuration no longer reads.
12. **Each failure of the inventory is set up on purpose in the same test**, with invented
    entries (a new secret variable, one declared secret although its name does not say so, an
    address with a key without a mark, a secret in the wrong section, an incomplete row, a
    name that no longer exists), so that the rule itself has its test and not only today's result.
    And it was tested on the real configuration by removing the mark of `REDIS_URL` and of `DATABASE_URL`, and
    adding a new variable with a secret name, another marked one and another non-secret one, without naming them:
    each one gave red.

## How one knows today that the installation's re-encryption finished

No audit row says it for the whole installation: each one describes only the batch that
wrote it, in the same transaction, and only speaks of one space. What can be checked today:

1. **In the database:** `select key_id, count(*) from connection_secret group by key_id`. It finished when
   the only key that appears is today's (`MASTER_KEY`). It is the check that does not depend on the
   audit or the log, and **the only one that serves to decide that the old key can be
   retired**, together with there being no queued queries sealed with it
   (`select count(*) from query_job where split_part(request, '.', 2) = '<llave vieja>'`). The
   inventory gives it in step 5 (review, point 3).
2. **In the audit of each space with secrets:** the most recent `secrets.resealed` row says
   `complete: true`. It is the record, not the signal: a space without a row may have had nothing
   to rotate, but it may also be that the batch has not reached it yet or that its pending ones only
   fail (corrected in the review: it said that without a row there was nothing with another key).
3. **The key check** (`secrets.key_check`, which `/api/health` reads) is sealed again on its own
   with today's key on the first task call after rotating. It says that today's key opens the
   installation, not that the re-encryption of the connections finished: it does not serve as an end signal.

## How it is tested

- `reseal.test.ts` (platform, against a real database): the row per space with its fields, that no
  row carries a piece of a key or a secret or a sealed text, the half batch and the one that finishes
  (`complete` false and true), the key that is no longer there, a failure with progress, the pass without
  progress (no row), the batch cut halfway (no changes and no row), the row that cannot be
  written (no changes), two instances at once, the turn taken by another (it does not wait, does not change),
  the time of the last batch in the turn (and that a batch that started earlier does not write: it is tested with a
  future time, without deadlines), and the call of the task entry point (`origin: tick`).
- `config-secrets.test.ts` (core): the inventory against the real configuration and each set-up failure.
- None depends on how long the machine takes (ADR 0042): the busy turn is set up with a
  transaction that takes it and waits for a signal, not a deadline.

## What it costs

- If the batch is 200 secrets, the transaction lasts as long as 200 seals take (milliseconds) and
  keeps locked the rows it changes. A change of the same secret that arrives in that time waits
  for it to finish and, on re-evaluating, is not overwritten.
- A space whose secrets were already with today's key has no row. Nor does one that
  the batch has not reached yet, or one whose pending ones only fail: "no row" does not say whether there is
  something left to rotate (corrected in the review: it said it meant "nothing to rotate"). That is looked at in
  the database.
- The audit records the re-encryption, not the moment someone changed `MASTER_KEY` in the
  environment: the app does not see that change. The closest thing is the first row, with its `fromKeyIds` and
  `toKeyId`.
- A secret variable added without a mark and whose name does not say so (an address with a key
  inside, for example) passes the test if whoever adds it puts it in the section of those that are not
  secret. What the test does do is oblige deciding, naming it, and that what the inventory
  calls secret be marked in `config.ts`. The review of the PR looks at that decision.

## For the tasks that follow

- **Adding a variable to `config.ts`** requires naming it in the inventory, in the section that
  corresponds. If it is a secret (also an address with a key inside), it is marked with
  `markSecret` and goes in the secrets section with its algorithm, where it lives and how it is rotated: the test
  goes red otherwise.
- **Adding another place where something sealed with `MASTER_KEY` is stored** requires deciding whether it goes into the
  re-encryption pass and the audit row, and adding it to the section [Derived keys and stored secrets](../security/key-inventory.md#derived-keys-and-stored-secrets)
  of the inventory and to step 5 of the rotation. Today there are three (corrected in the review: it said
  only `connection_secret`): `connection_secret`, which the pass seals again; the key
  check in `app_setting`, which is sealed again on its own; and the request of a queued query
  (`query_job.request`, `apps/web/src/server/query-jobs.ts`), which is not sealed again and is deleted when
  the query finishes.
- **The batch's idle session timeout** (`RESEAL_IDLE_TIMEOUT_MS`, 30 seconds) belongs to the batch's
  transaction and nobody else. When the app's pool has its own for every transaction, this one
  can be removed.
- **A new audit action** goes in `AUDIT_ACTIONS` and in both languages (`secrets.resealed`
  is already there). The detail fields cannot be named like a secret: the hider of `redact`
  covers those that are (`key`, `secret`, `token`…, that is why `fromKeyIds` and `toKeyId` and not `keys`).
- **The health screen** that `reseal.ts` already announces can read `remaining` and the last
  `secrets.resealed` row of each space.

## What remains open

- **An audit row per installation**, to see "it finished" at a glance without walking the
  spaces. It asks for a migration that makes `audit_log.workspace_id` optional or a separate table.

## Changes from the review

Reviewed by: Fable 5.2, high effort, on 22-Nov-2026 (review PR on `claude/arreglo-159`). Four
serious ones, each fixed with a test that fails without the fix. The minor ones go in the review
report, for an issue.

1. **The turn held for any row of `app_setting` that kept a time (of maintenance).**
   The turn's condition was built with `and(clave = turno, hora is null or hora < now())`, and
   `and` puts no parentheses: it became `(clave = turno and hora is null) or hora < now()`. The `or`
   held for the whole table. Today no other row keeps `lastBatchAt`, so it did not fail; with one
   that did, an instance took that row as the turn while another held the real one, and
   two batches ran at once (reproduced: with the turn taken, the pass sealed again instead of
   coming out `busy`). It was a turn that only held if a datum did not repeat.
   - Fix: the time condition goes in parentheses (`reseal.ts`).
   - Test: "el turno es solo su fila: otra fila de app_setting con una hora de lote no lo da".
2. **A batch stopped halfway left the turn and the secrets taken, without a deadline (of
   maintenance).** Before this fix each secret was changed with its own statement and a
   stopped process retained nothing. With the batch in a transaction, an instance left
   stopped without dying (a paused process, or a machine that goes down without the database receiving the
   close) leaves the session `idle in transaction` with the turn and the rows already changed, and the app's
   session has no idle session timeout. Measured with processes and the real database: with `kill -9`
   mid-batch everything is rolled back and the next instance finishes it; with `SIGSTOP`, the other
   instances come out `busy` endlessly and saving a connection whose secret has already changed waits (cut at
   2 and at 8 seconds by the deadline of whoever asked, and it stayed taken).
   - Fix: the batch's transaction sets `idle_in_transaction_session_timeout`
     (`RESEAL_IDLE_TIMEOUT_MS`, 30 seconds, only in that transaction), as the store already does
     (`postgres-session.ts`). For the transaction that migrates the team decided the same, which is
     not built. The database closes the stopped session, rolls back the whole batch and releases the turn and
     the rows.
   - _Assumption:_ that between two statements of a batch a healthy instance takes no more than 30
     seconds (it only seals a secret again, which takes milliseconds). If it took longer, it loses that
     batch: it is rolled back entirely, `secrets.reseal_error` is left in the log and the next
     call retries it. A secret is never lost or overwritten.
   - _What this timeout does not cover:_ a batch waiting for a lock held by another transaction (someone
     saving that same connection). That session is not idle, it is waiting; the statement
     timeout of the app's pool cuts it, like any other. It goes among the minor ones, with the deadlock
     between the batch and saving a connection.
   - Tests: "la transacción del lote lleva su plazo de sesión ociosa, y no lo deja puesto en la
     conexión" (the database itself notes the timeout of the session that changes the secret) and "un lote que se
     queda detenido a la mitad lo corta la base". The second uses no deadlines of its own: it waits for the
     secret to be released, and it holds the same if the database cut the batch before it got to stop.
   - The general case, every transaction of the app, stays in another change.
3. **The inventory told to retire the old key looking at something that does not say it (of the phase: following
   the step one can leave secrets unable to open).** Step 5 said the old key is retired
   when the most recent row of each space says `complete: true`, and that "a space in which there was
   nothing to change has no row". But a space the batch has not reached yet also has no row
   (they go in groups of 200, in the order of the connections), nor does one whose pending ones only fail.
   Reproduced with two spaces and a batch that only reaches the first: the first is left with its
   row and the second without a row and with all its secrets in the old key. Whoever retired the key
   there left them unable to open. Besides, the inventory and this ADR said that what is sealed with `MASTER_KEY`
   lives only in `connection_secret` and `app_setting`: so does the request of each queued
   query (`query_job.request`), which the pass does not touch; with the old key retired, those queries
   fail ("The stored request cannot be read").
   - Fix: step 5 of the inventory tells to look at the database (the two queries) and says what the
     absence of a row means and does not mean; the inventory names `query_job` among what is stored; and this
     ADR was corrected in "How one knows today…", "What it costs" and "For the tasks that follow".
   - Tests: "la fila de un espacio solo cuenta lo suyo, y un espacio al que el lote no llegó no
     tiene fila aunque le falte" (`reseal.test.ts`), and in `config-secrets.test.ts` "se decide mirando
     la base, no la falta de una fila de auditoría" and "el inventario nombra cada lugar donde vive
     algo sellado con la llave maestra".
   - The first test also closes a gap: nothing checked that a space's row did not carry
     another's counts. Putting in the row the whole installation's `remaining` or `failed`, or
     all the previous keys in `fromKeyIds`, the PR's 19 tests passed. Now they go red.
4. **The secret mark was lost when chaining, and the ADR said it was not (of maintenance).** Point
   10 stated that the mark survives `.transform`, "checked with a test". The test only
   covered `.pick`, and measured it is the other way round: `markSecret(x).transform(…)`, `.optional()`, `.default(…)`
   and `configSchema.partial()` return a schema without the mark. Today all marks go on the outside
   and `SECRET_VARIABLES` came out right; but `optionalSecret.transform(…)`, which is the way this
   file already writes `OIDC_NAME` or `MAIL_FROM`, would have taken the variable out of the list without warning.
   - Fix: `secretVariablesOf` also looks for the mark inside what the schema wraps.
     `markSecret` and `secretVariablesOf` are exported for their test.
   - Test: "se lee aunque después de marcar se encadene transform, optional, default o partial".

### What the review checked and was left as it was

- **Main's tests against the PR's code.** Test files the PR changed:
  `reseal.test.ts` (existed) and `config-secrets.test.ts` (new, without a version in main). Main's
  version of `reseal.test.ts` on the PR's code: 5 of 5.
- **The cut and the row.** With processes: `kill -9` mid-batch leaves not a single change, nor a row,
  nor the turn taken. The row written outside the transaction, and the change written outside it,
  give red.
- **Two instances.** With two processes, the second comes out `busy` without writing anything. Taking the turn's
  row does not slow down anyone else: in `app_setting` only this pass and the key
  check write, each in its own row.
- **A secret that comes out.** Run: `loadConfig` with 17 values that do not validate, among them a
  `DATABASE_URL` and a `REDIS_URL` with the key inside (neither the message nor the details nor the log
  line repeats it); the hider with the key of an address in its forms with user and
  key, key only, and as a parameter; the migrate command and `reset-link`, as processes, with ten
  addresses with a key that fail (server that does not answer, that does not exist, wrong key against
  a real Postgres, port that is not a number, text that is not an address, address that does not
  validate); and the Redis client with four addresses with a key against a server that does not
  answer. In none did the key come out. Read and not run: the app's startup
  (`instrumentation-node.ts`, which writes the same as `loadConfig`), and the pages and routes, which
  of the configuration only read `APP_URL`, `LOG_LEVEL`, `QUERY_RUN_RETENTION_DAYS` and `TICK_SECRET`
  (the latter, to compare); `/setup` reads none. A real Redis with the wrong key was not run:
  this thread has none. Nothing dumps the whole configuration. The mark, in
  practice, changes nothing at run time: it only feeds `SECRET_VARIABLES` and the inventory
  test.
- **The clock.** If the database's clock goes back, or a batch ran with the clock ahead, batches
  come out `busy` until the database's time passes the saved one. Nothing is lost or repeated: what is
  new is already sealed with today's key and the old keeps opening. What is missing is that it be noticed (it goes
  among the minor ones).
- **Codex** did not review the tip of the PR (it failed, no threads).
