# 0113. Key rotation in the audit log, and a key inventory

Phase and task: F1

Date: 2026-11-22. Status: accepted, reviewed. Fix (N3, F1-5), requirement SC-05 of the control list and
line S14 of the plan. It touches a sensitive path (`packages/platform/src/secrets/`) and has its own
review. No migration or new dependencies. It changes `packages/core/src/config.ts`: marking secrets,
without changing how anything is read. Anything marked as a proposal was not requested.

## What was happening

The rotation of `MASTER_KEY` and the batch re-encryption (ADR 0014 and 0024) worked, but:

1. Re-encryption logged `secrets.resealed` in the technical log and nothing in `audit_log`: an auditor
   could not see when the key was rotated or whether it finished.
2. There was no document listing each installation key and secret, its algorithm, where it lives and how
   to rotate it.

Also, `resealConnectionSecrets`'s batch was not atomic: it read the secrets, re-sealed each with its own
statement and counted at the end. An interruption halfway left half changed with no record.

## Decision

### The audit row

1. **One `secrets.resealed` row per space per batch** in which that space had something re-sealed. No
   author (`actor_id` empty: the task did it), timestamped by the database like every audit row. The
   detail (`after`) carries: `origin` (`tick`: the call to the task entry point authorized by
   `TICK_SECRET`, or `direct`), `resealed` (how many of that space's secrets moved to the current key in
   this batch), `failed` (how many did not open), `remaining` (how many of that space still use another
   key after the batch), `complete` (`remaining` is zero), `fromKeyIds` (from which keys) and `toKeyId`
   (to which).
2. **It is per space because `audit_log.workspace_id` is mandatory** and every secret belongs to a
   space. A space sees on its own audit screen when and how many of its secrets were rotated. A
   per-installation row would require making that column nullable, a migration on the table the whole
   audit depends on: out of scope for this fix (see "What remains open").
3. **What the row never carries:** any key value or fragment; any plaintext secret; any sealed text. It
   carries the key **identifiers** (`k1`, `k2`), which are not part of the key: they are labels chosen
   by the operator, already present in each sealed text and in the tables (`connection_secret.key_id`).
   Without them the row would not say which key was rotated to which. _(Assumption: the identifier is
   not secret. Someone deriving it from the key would break the rule in
   `docs/security/key-inventory.md`, which requires it to be arbitrary (steps of [Rotating the master
key](../security/key-inventory.md#rotating-the-master-key)). The test searches for every 12-character
   fragment of the keys, in base64, base64url and hex.)_
4. **A pass that changed nothing leaves no row.** A secret that cannot be opened is retried on every
   call; one row per attempt would flood the audit with repeats. The failure shows in the row of the
   batch that did make progress (`failed`, `remaining`, `complete: false`) and in the technical log
   (`secrets.reseal_failed`).

### So the row never lies

5. **The row goes in the same transaction as the batch justifying it.** `resealConnectionSecrets` opens
   a transaction, re-seals and updates the batch's secrets, counts what remains per space and writes the
   rows, all before committing. If the batch is interrupted (a non-crypto error, a dropped connection, a
   restart), the transaction rolls back: no secret changes and no row. If the row cannot be written,
   nothing changes either, and the next call retries. **Failure never loses a secret:** an unrotated
   secret keeps its old key, which still opens it, and the audit does not claim completion.
6. **`complete` is measured inside the transaction, while holding the turn.** `remaining` is counted per
   space after the batch's changes. With one batch at a time, a space's last row reflects the state when
   its last change committed.
7. **One batch at a time, with a non-blocking turn.** The batch takes the `secrets.reseal_turn` row of
   `app_setting` with `select … for update skip locked`. If another instance holds it, this one neither
   waits nor hangs: it reports `busy` and the next scheduler call does it. Without the turn, two
   concurrent instances could record a `remaining` above zero that was already false: each saw the
   other's changes as uncommitted. **No bare database lock is used** (`pg_advisory_*`, ADR 0067: any
   session on the same database can take it and `pnpm check:locks` watches for it). A row lock cannot be
   taken by anyone without write access to the table, and `skip locked` means that even if someone did,
   only a pass is skipped. The turn row is created outside the batch transaction
   (`insert … on conflict do nothing`), so two instances creating it at once wait at most one statement.
   The batch transaction sets its own idle session timeout, so a stalled instance does not keep the turn
   and secrets locked (review, point 2).

8. **Row time and the turn.** The audit list orders by row time, which is the transaction's start (ADR
   0077), not its commit. An instance that started earlier but took the turn after another committed
   would write a row with an older time and newer data: a space's "latest row" could say half done when
   it had already finished. So the turn row keeps the database time of the last batch that wrote rows
   (`lastBatchAt`, written with `now()` in the same transaction), and a batch whose transaction started
   before or at that time returns `busy` without writing. _(Assumption: the database clock does not go
   backwards. If it did, batches are skipped until it catches up; no secret is ever lost or overwritten,
   and the next call retries.)_

### The inventory

9. **`docs/security/key-inventory.md`**, with two sections on configuration and one on derived material:
   - [Configuration secrets](../security/key-inventory.md#configuration-secrets): each secret variable
     with its algorithm, where it lives and how to rotate it (`MASTER_KEY`, `MASTER_KEY_READ_ONLY`,
     `AUTH_SECRET`, `TICK_SECRET`, `OIDC_CLIENT_SECRET`, `SMTP_PASSWORD`, `S3_SECRET_ACCESS_KEY`, and
     `DATABASE_URL` and `REDIS_URL`, which embed the database and Redis passwords).
   - [Configuration variables that are not secret](../security/key-inventory.md#configuration-variables-that-are-not-secret): all the others, by name.
   - [Derived keys and stored secrets](../security/key-inventory.md#derived-keys-and-stored-secrets):
     keys or secrets that are not variables (`MASTER_KEY`'s usage key, connection secrets, the key
     check, the sign-in flow's, the store roles' passwords, people's passwords).
   - Step-by-step `MASTER_KEY` rotation, with when to retire the old key based on the audit.
10. **`config.ts` declares what is secret, in a single place.** Every secret variable is marked in the
    schema with `markSecret` (or `secret(…)` and `optionalSecret`, which apply it): a zod mark
    (`.meta({ secret: true })`), and the exported `SECRET_VARIABLES` is built by reading it on each
    schema variable. The seven keys and passwords are marked (`MASTER_KEY`, `MASTER_KEY_READ_ONLY`,
    `AUTH_SECRET`, `TICK_SECRET`, `OIDC_CLIENT_SECRET`, `SMTP_PASSWORD` and `S3_SECRET_ACCESS_KEY`) and
    the two URLs embedding a password (`DATABASE_URL` and `REDIS_URL`), which their names do not reveal.
    **Nothing else changes at runtime.** The mark does not affect how a variable is read or validated
    (the 47 cases in `config.test.ts` pass untouched). `loadConfig` still reports only the variable name
    and problem message, never its value, so the mark changes nothing in errors or logs. The mark
    survives `.refine` and `configSchema.pick` (used by `apps/web/src/ops/reset-link.ts`). Zod drops it
    when chaining `.transform`, `.optional`, `.default` or `.partial()`; `SECRET_VARIABLES` also looks
    inside wrapped schemas, so placement does not matter (corrected in review, point 4: it said the mark
    survived `.transform`). Nothing outside tests reads `configSchema.shape`.
11. **The test** (`packages/core/src/config-secrets.test.ts`) **does not use a hand-copied list.**
    Variables come from `config.ts`'s schema (`configSchema.shape`) and its source text (any
    `env.NOMBRE` and any quoted uppercase name, so none read outside the schema is missed).
    `SECRET_VARIABLES`, and only it, says which are secret. The name (`SECRET`, `PASSWORD`,
    `PASSPHRASE`, `TOKEN`, `CREDENTIAL`, or `KEY` as the last word) is a second net. It fails if:
    - a variable declared or named as secret is missing from the secrets section, or is in both;
    - a secret-named variable is not declared in `config.ts`;
    - the inventory treats as secret a variable `config.ts` does not declare (e.g. a URL with a password
      whose mark was removed);
    - a variable the configuration reads is in neither section (non-secret ones too: it forces a
      decision);
    - a secret lacks its algorithm, location or rotation;
    - the inventory names a variable the configuration no longer reads.
12. **Each inventory failure is deliberately reproduced in the same test**, with invented entries (a new
    secret variable, one declared secret despite its name, an unmarked URL with a password, a secret in
    the wrong section, an incomplete row, a name that no longer exists), so the rule itself is tested,
    not just today's result. It was also tried on the real configuration by removing the `REDIS_URL` and
    `DATABASE_URL` marks and adding an unlisted secret-named variable, a marked one and a non-secret
    one: each went red.

## How to tell today that the installation's re-encryption finished

No audit row states it for the whole installation: each describes only the batch that wrote it, in the
same transaction, and one space. What can be checked today:

1. **In the database:** `select key_id, count(*) from connection_secret group by key_id`. It is done
   when the only key listed is the current one (`MASTER_KEY`). This check depends on neither the audit
   nor the log and is **the only valid basis for retiring the old key**, together with no queued queries
   being sealed with it
   (`select count(*) from query_job where split_part(request, '.', 2) = '<llave vieja>'`). The inventory
   gives it in step 5 (review, point 3).
2. **In the audit of each space with secrets:** the most recent `secrets.resealed` row says
   `complete: true`. It is a record, not a signal: a space with no row may have had nothing to rotate,
   or the batch may not have reached it yet, or its pending ones only fail (corrected in review: it said
   no row meant nothing used another key).
3. **The key check** (`secrets.key_check`, which `/api/health` reads) is re-sealed with the current key
   on the first task call after rotating. It shows the current key opens the installation, not that
   connection re-encryption finished: it is not a completion signal.

## How it is tested

- `reseal.test.ts` (platform, against a real database): the per-space row and its fields, no row
  containing a key or secret fragment or sealed text, a partial batch and a final one (`complete` false
  and true), a missing key, a failure with progress, a pass without progress (no row), a batch
  interrupted halfway (no changes, no row), an unwritable row (no changes), two instances at once, the
  turn held by another (no wait, no change), the last batch time in the turn (and an earlier-started
  batch not writing: tested with a future time, no timeouts), and the task entry point call
  (`origin: tick`).
- `config-secrets.test.ts` (core): the inventory against the real configuration and each reproduced
  failure.
- None depends on how long the machine takes (ADR 0042): the busy turn is set up with a transaction that
  takes it and waits for a signal, not a timeout.

## Costs

- With a batch of 200 secrets, the transaction lasts as long as 200 seals (milliseconds) and holds locks
  on the rows it changes. A concurrent change to one of those secrets waits for it and, on
  re-evaluation, is not overwritten.
- A space already on the current key has no row. Neither does one the batch has not reached, or one
  whose pending secrets only fail: "no row" does not say whether anything remains to rotate (corrected
  in review: it said "nothing to rotate"). Check the database.
- The audit records the re-encryption, not when someone changed `MASTER_KEY` in the environment: the app
  does not see that change. The closest thing is the first row, with its `fromKeyIds` and `toKeyId`.
- An unmarked secret variable whose name does not reveal it (a URL with a password, say) passes the test
  if its author lists it as non-secret. What the test does force is a decision, naming it, and marking
  in `config.ts` whatever the inventory calls secret. PR review checks that decision.

## For the tasks that follow

- **Adding a variable to `config.ts`** requires listing it in the appropriate inventory section. A
  secret (including a URL with a password) is marked with `markSecret` and goes in the secrets section
  with its algorithm, location and rotation: otherwise the test goes red.
- **Adding another place storing data sealed with `MASTER_KEY`** requires deciding whether it joins the
  re-encryption pass and audit row, and adding it to the section [Derived keys and stored
secrets](../security/key-inventory.md#derived-keys-and-stored-secrets) of the inventory and to step 5
  of rotation. Today there are three (corrected in review: it said only `connection_secret`):
  `connection_secret`, re-sealed by the pass; the key check in `app_setting`, re-sealed on its own; and
  a queued query's request (`query_job.request`, `apps/web/src/server/query-jobs.ts`), which is not
  re-sealed and is deleted when the query finishes.
- **The batch's idle session timeout** (`RESEAL_IDLE_TIMEOUT_MS`, 30 seconds) applies only to the batch
  transaction. Once the app pool sets one for every transaction, this can be removed.
- **A new audit action** goes in `AUDIT_ACTIONS` and in both languages (`secrets.resealed` is already
  there). Detail fields must not be named like secrets: `redact` masks such names (`key`, `secret`,
  `token`…, that is why `fromKeyIds` and `toKeyId` and not `keys`).
- **The health screen** that `reseal.ts` already anticipates can read `remaining` and each space's
  latest `secrets.resealed` row.

## What remains open

- **A per-installation audit row**, to see "done" at a glance without walking the spaces. It requires a
  migration making `audit_log.workspace_id` optional, or a separate table.

## Changes from the review

Reviewed by: Fable 5.2, high effort, on 22-Nov-2026 (review PR on `claude/arreglo-159`). Four serious
findings, each fixed with a test that fails without the fix. Minor findings are in the review report,
for an issue.

1. **The turn matched any `app_setting` row holding a time (maintenance-level).** The turn condition was
   built as `and(clave = turno, hora is null or hora < now())`, and `and` adds no parentheses: it became
   `(clave = turno and hora is null) or hora < now()`. The `or` applied to the whole table. No other row
   holds `lastBatchAt` today, so it did not fail; with one, an instance took that row as the turn while
   another held the real one, and two batches ran at once (reproduced: with the turn taken, the pass
   re-sealed instead of returning `busy`). The turn only worked as long as no data repeated.
   - Fix: parenthesize the time condition (`reseal.ts`).
   - Test: "el turno es solo su fila: otra fila de app_setting con una hora de lote no lo da".
2. **A stalled batch held the turn and secrets indefinitely (maintenance-level).** Before this fix each
   secret changed with its own statement and a stalled process held nothing. With the batch in a
   transaction, an instance stalled without dying (a paused process, or a machine going down without the
   database seeing the close) leaves the session `idle in transaction` holding the turn and changed
   rows, and app sessions have no idle timeout. Measured with processes and the real database: with
   `kill -9` mid-batch everything rolls back and the next instance finishes; with `SIGSTOP`, other
   instances return `busy` endlessly and saving a connection whose secret already changed waits (cut at
   2 and 8 seconds by the caller's deadline, and the lock remained).
   - Fix: the batch transaction sets `idle_in_transaction_session_timeout` (`RESEAL_IDLE_TIMEOUT_MS`, 30
     seconds, only in that transaction), as the store already does (`postgres-session.ts`). The team
     decided the same for the migration transaction, not yet built. The database closes the stalled
     session, rolls back the batch and releases the turn and rows.
   - _Assumption:_ a healthy instance takes at most 30 seconds between two statements of a batch (it
     just re-seals a secret, in milliseconds). If longer, it loses that batch: full rollback,
     `secrets.reseal_error` in the log and the next call retries. No secret is ever lost or overwritten.
   - _Not covered by this timeout:_ a batch waiting on another transaction's lock (someone saving that
     connection). That session is waiting, not idle; the app pool's statement timeout cuts it, like any
     other. Listed among the minor findings, with the batch/save-connection deadlock.
   - Tests: "la transacción del lote lleva su plazo de sesión ociosa, y no lo deja puesto en la
     conexión" (the database itself records the timeout of the session changing the secret) and "un lote
     que se queda detenido a la mitad lo corta la base". The second uses no timeouts of its own: it
     waits for the secret to be released, and passes even if the database cut the batch before it could
     stall.
   - The general case, every app transaction, is in another change.
3. **The inventory told operators to retire the old key based on something that does not prove it
   (phase-level: following the step could leave secrets unopenable).** Step 5 said to retire the old key
   when each space's latest row says `complete: true`, and that "a space with nothing to change has no
   row". But a space the batch has not reached yet also has no row (they go in groups of 200, in
   connection order), nor does one whose pending ones only fail. Reproduced with two spaces and a batch
   reaching only the first: the first has its row, the second none and all its secrets under the old
   key. Retiring the key then left them unopenable. Also, the inventory and this ADR said data sealed
   with `MASTER_KEY` lived only in `connection_secret` and `app_setting`: each queued query's request
   (`query_job.request`) is too, and the pass does not touch it; with the old key retired, those queries
   fail ("The stored request cannot be read").
   - Fix: inventory step 5 says to check the database (the two queries) and what a missing row does and
     does not mean; the inventory lists `query_job` among stored data; and this ADR was corrected in
     "How one knows today…", "What it costs" and "For the tasks that follow".
   - Tests: "la fila de un espacio solo cuenta lo suyo, y un espacio al que el lote no llegó no
     tiene fila aunque le falte" (`reseal.test.ts`), and in `config-secrets.test.ts` "se decide mirando
     la base, no la falta de una fila de auditoría" and "el inventario nombra cada lugar donde vive
     algo sellado con la llave maestra".
   - The first test also closes a gap: nothing checked that a space's row did not carry another's
     counts. With the whole installation's `remaining` or `failed`, or all previous keys in
     `fromKeyIds`, the PR's 19 tests still passed. Now they go red.
4. **The secret mark was lost when chaining, and the ADR said otherwise (maintenance-level).** Point 10
   claimed the mark survives `.transform`, "checked with a test". The test only covered `.pick`, and
   measurement shows the opposite: `markSecret(x).transform(…)`, `.optional()`, `.default(…)` and
   `configSchema.partial()` return a schema without the mark. Today all marks are outermost and
   `SECRET_VARIABLES` was correct; but `optionalSecret.transform(…)`, the way this file already writes
   `OIDC_NAME` or `MAIL_FROM`, would have silently dropped the variable from the list.
   - Fix: `secretVariablesOf` also looks inside wrapped schemas. `markSecret` and `secretVariablesOf`
     are exported for their test.
   - Test: "se lee aunque después de marcar se encadene transform, optional, default o partial".

### What the review checked and left unchanged

- **Main's tests against the PR's code.** Test files the PR changed: `reseal.test.ts` (existing) and
  `config-secrets.test.ts` (new, no main version). Main's `reseal.test.ts` on the PR's code: 5 of 5.
- **Interruption and the row.** With processes: `kill -9` mid-batch leaves no change, no row and the
  turn free. Writing the row, or the change, outside the transaction goes red.
- **Two instances.** With two processes, the second returns `busy` without writing. Locking the turn row
  slows nobody else: only this pass and the key check write to `app_setting`, each its own row.
- **Secret leakage.** Run: `loadConfig` with 17 invalid values, including a `DATABASE_URL` and a
  `REDIS_URL` with embedded passwords (neither the message, details nor log line repeats them); the
  redactor with URL passwords in user-and-password, password-only and query-parameter forms; the migrate
  command and `reset-link`, as processes, with ten failing URLs with passwords (unresponsive server,
  nonexistent one, wrong password against real Postgres, non-numeric port, non-URL text, invalid
  address); and the Redis client with four password URLs against an unresponsive server. None leaked the
  password. Read but not run: app startup (`instrumentation-node.ts`, which logs the same as
  `loadConfig`), and pages and routes, which read only `APP_URL`, `LOG_LEVEL`,
  `QUERY_RUN_RETENTION_DAYS` and `TICK_SECRET` (the latter for comparison); `/setup` reads none. A real
  Redis with a wrong password was not run: this thread has none. Nothing dumps the whole configuration.
  In practice the mark changes nothing at runtime: it only feeds `SECRET_VARIABLES` and the inventory
  test.
- **Clock.** If the database clock goes backwards, or a batch ran with it ahead, batches return `busy`
  until database time passes the stored one. Nothing is lost or repeated: new data is already sealed
  with the current key and old data still opens. Only visibility is missing (listed among the minor
  findings).
- **Codex** did not review the PR's head (it failed, no threads).
