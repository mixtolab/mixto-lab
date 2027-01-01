# Inventory of an installation's keys and secrets

This document lists every key and every secret that a Mixto Lab installation reads or derives, with
its algorithm, where it lives and how it is rotated. It answers requirement SC-05 of the [security
checklist](checklist.md). How it is maintained is decided in [ADR
0113](../adr/0113-rotation-in-the-audit-log-and-key-inventory.md).

**This inventory checks itself.** The test `packages/core/src/config-secrets.test.ts` reads
`packages/core/src/config.ts` and fails if a variable the configuration reads is not named here, in
one of the next two sections. `config.ts` says which ones are secret: every secret variable is
declared there with `markSecret` (or `secret`, or `optionalSecret`), and the `SECRET_VARIABLES` list
comes from that declaration, also for an address with a password inside such as `DATABASE_URL`. When
you add a configuration variable you have to decide which section it goes in: if it is a secret, it
is marked in `config.ts` and goes in the first section, with all four columns filled in; and
whatever appears in the first section has to be marked in `config.ts`. As a second safety net, a
variable whose name says it is a secret (`SECRET`, `PASSWORD`, `TOKEN`, `KEY`…) and is not marked
also fails the test.

Rules that apply to all of them:

- No secret goes in the repo, in an image or in a log. `deploy/server/install.sh` writes the `.env`
  with `umask 077` and new random secrets.
- Database backups do not contain `MASTER_KEY` (`deploy/server/backup.sh`): without it, a restored
  backup does not open the saved secrets. It is kept apart, off the machine.
- Each secret has a single job: the configuration rejects `AUTH_SECRET`, `TICK_SECRET` and
  `MASTER_KEY` being equal to each other.
- Text that contains secrets goes through the log's redactor (`redact`, `scrub`) before it reaches a
  log, the audit log or an error.

## Configuration secrets

| Variable               | Algorithm and use                                                                                                                                                                                                                                                                                       | Where it lives                                                                                                                                                                                                                                                                 | How it is rotated                                                                                                                                                                                                                                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MASTER_KEY`           | Master key, `identifier:base64` of 32 random bytes. One key per use is derived from it with HKDF-SHA256 (today `stored-secrets`); encryption is AES-256-GCM with a random 96-bit nonce per seal (`packages/core/src/secrets.ts`).                                                                       | The installation's `.env` (server mode) or the environment variable (serverless mode). One copy off the machine and outside the backups. What it encrypts lives in the database: `connection_secret`, `app_setting` and, while a long query is queued or running, `query_job`. | A new key with a new identifier; the old one moves to `MASTER_KEY_READ_ONLY`; each tasks call reseals a batch of up to 200 secrets and leaves its `secrets.resealed` row in the audit log; when nothing is left under the old one, it is retired. Step by step below, in "Rotating the master key".                     |
| `MASTER_KEY_READ_ONLY` | Earlier keys, in the same form as `MASTER_KEY`, separated by commas. They only open what is already sealed; they never seal.                                                                                                                                                                            | Same as `MASTER_KEY`.                                                                                                                                                                                                                                                          | The old key is added when rotating and removed when re-encryption finishes. With several instances, the new key first goes in here on all of them, and only then moves to `MASTER_KEY`.                                                                                                                                 |
| `AUTH_SECRET`          | Secret of at least 32 characters. Signs the session cookie (Better Auth, ADR 0007). Other keys are derived from it (see "Derived keys"), among them the one for the in-transit data of identity provider sign-in, the one for the store's roles and the one for the fingerprint of what an agent sends. | `.env` or environment variable. Only in the app's memory: it is not saved in the database.                                                                                                                                                                                     | Change the value and restart all instances at once. It closes every session and any half-finished provider sign-in, and changes the passwords of the store's roles: the store sets them again in the database the first time it uses each connection's location. It does not touch what is encrypted with `MASTER_KEY`. |
| `TICK_SECRET`          | Secret of at least 32 characters. Authorizes each call from the scheduler to `POST /api/internal/tick` (`Authorization: Bearer`); each side's SHA-256 hash is compared in constant time.                                                                                                                | `.env` or environment variable of the app, and the configuration of the scheduler that calls (the platform's or an external one).                                                                                                                                              | Change it in the app and in the scheduler. While they do not match, calls get 401 and tasks do not run. Nothing saved has to be converted.                                                                                                                                                                              |
| `OIDC_CLIENT_SECRET`   | Client secret the identity provider gives the installation; Mixto Lab sends it to the provider, over https, when it exchanges the sign-in code.                                                                                                                                                         | `.env` or environment variable. Not saved in the database.                                                                                                                                                                                                                     | Create a new one at the provider, change the variable and restart. Anyone already signed in keeps their session.                                                                                                                                                                                                        |
| `GOOGLE_CLIENT_SECRET` | Secret of the Google client the installation comes with (ADR 0383); Mixto Lab sends it to Google, over https, when it exchanges the sign-in code. That of the desktop app travels inside it: Google does not treat as confidential the secret of an app on a computer.                                  | `.env` or environment variable; in the desktop app, its own folder. Not saved in the database.                                                                                                                                                                                 | Create a new one in Google Cloud, change the variable and restart. Anyone already signed in keeps their session. That of the desktop app changes with a new version of it.                                                                                                                                              |
| `SMTP_PASSWORD`        | Password of the mail server. It only travels encrypted: the configuration rejects `SMTP_SECURITY=none` if there is a user.                                                                                                                                                                              | `.env` or environment variable. Not saved in the database.                                                                                                                                                                                                                     | Change it on the mail server, then in the variable, and restart. Meanwhile no emails go out and password recovery goes through an administrator.                                                                                                                                                                        |
| `S3_SECRET_ACCESS_KEY` | Secret key of the S3-protocol file service (request signing, whichever the service sets). Goes with `S3_ACCESS_KEY_ID`.                                                                                                                                                                                 | `.env` or environment variable. Not saved in the database.                                                                                                                                                                                                                     | Create a new pair in the service, change both variables and restart, and only then delete the old pair. Files already saved do not change.                                                                                                                                                                              |
| `DATABASE_URL`         | Address of the database, with the app user's password inside. The server installation creates it at random (24 bytes in hex, `POSTGRES_PASSWORD`). The database server sets the password's algorithm.                                                                                                   | `.env` or environment variable. Only its verifier lives in the database.                                                                                                                                                                                                       | Change the user's password in the database, then the variable, and restart. With several instances, switch them one at a time only if the database accepts both passwords; otherwise, restart them all at once.                                                                                                         |
| `REDIS_URL`            | Address of Redis, with its password if it has one. Only with `CACHE_DRIVER=redis`.                                                                                                                                                                                                                      | `.env` or environment variable.                                                                                                                                                                                                                                                | Change the password in Redis, then the variable, and restart. The cache is lost if the service changes, with no further effect: it fills up again.                                                                                                                                                                      |

## Configuration variables that are not secret

They are named here so that every variable `config.ts` reads is in one section or the other. A
service's user name and the identifier of an access key are not secrets, but they are not printed in
the logs more than necessary either.

- `DATABASE_POOL_MAX`, `DATABASE_CONNECT_TIMEOUT_SECONDS`, `DATABASE_QUERY_TIMEOUT_SECONDS`,
  `DATABASE_LONG_QUERY_TIMEOUT_SECONDS`, `DATABASE_KEEPALIVE_SECONDS`
- `APP_URL`, `PORT`
- `CLIENT_IP_HEADER`, `TRUSTED_PROXIES`
- `SESSION_MAX_AGE_HOURS`, `SESSION_MAX_PER_ACCOUNT`
- `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_NAME`, `OIDC_SCOPES`
- `GOOGLE_CLIENT_ID`, `DESKTOP_APP`
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURITY`, `SMTP_USER`, `MAIL_FROM`
- `RUN_MODE`, `INSTANCE_COUNT`
- `CACHE_DRIVER`, `REDIS_CONNECT_TIMEOUT_SECONDS`, `REDIS_COMMAND_TIMEOUT_SECONDS`,
  `REDIS_KEEPALIVE_SECONDS`
- `FILES_DRIVER`, `FILES_DIR`
- `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_URL_STYLE`, `S3_ACCESS_KEY_ID`
- `CONNECTOR_PRIVATE_NETWORKS`, `CONNECTOR_BLOCKED_NETWORKS`, `CONNECTOR_INSTALLATION_SERVICES`,
  `CONNECTOR_INSTALLATION_ALLOW`
- `PLAINTEXT_NETWORKS`
- `NODE_TLS_REJECT_UNAUTHORIZED` (it belongs to Node; the app only reads it so as not to start with
  `0`)
- `ENABLE_TEST_WIDGETS` (only for testing the app, ADR 0166)
- `QUERY_MAX_ROWS`, `QUERY_TIMEOUT_SECONDS`, `QUERY_MAX_RESULT_MB`, `QUERY_MAX_READ_GB`
- `UPLOAD_MAX_MB`, `MATERIALIZATION_MAX_ROWS`
- `SAVED_DATASET_MAX_ROWS`, `SAVED_DATASET_MAX_MB`, `SAVED_DATASETS_WORKSPACE_MAX_MB`
- `QUERY_MAX_CONCURRENT`, `QUERY_QUEUE_MAX`, `QUERY_QUEUE_WAIT_SECONDS`
- `QUERY_MAX_PER_PERSON`, `QUERY_QUEUE_PER_PERSON`, `QUERY_JOBS_PER_PERSON`
- `MATERIALIZATION_POOL_MAX`, `MATERIALIZATION_POOL_MAX_PER_SPACE`
- `QUERY_JOB_TIMEOUT_SECONDS`, `QUERY_JOB_RESULT_HOURS`
- `INSTALLATION_SIZE`, `SHAPE_WORKERS`, `SHAPE_WORKER_MEMORY_MB`, `SHAPE_ROWS_MB`
- `QUERY_CACHE_DEFAULT_SECONDS`, `QUERY_CACHE_MAX_AGE_HOURS`, `QUERY_CACHE_INLINE_MAX_KB`
- `AGENT_DATA_OUTPUT_DEFAULT`
- `QUERY_RUN_RETENTION_DAYS`
- `OIDC_CALLBACK_MAX_PER_FLOW`, `OIDC_CALLBACK_MAX_FAILURES_PER_ADDRESS`,
  `OIDC_CALLBACK_MAX_FAILURES`
- `OIDC_START_MAX_PER_ADDRESS`, `OIDC_DISCOVERY_RETRY_SECONDS`
- `CONNECTION_TEST_MAX_PER_PERSON`, `CONNECTION_TEST_MAX_PER_PERSON_AND_CONNECTION`,
  `CONNECTION_TEST_MAX_PER_CONNECTION`, `CONNECTION_DRAFT_MAX_PER_PERSON`,
  `CONNECTION_DRAFT_MAX_PER_WORKSPACE`
- `LOG_LEVEL`

## Derived keys and stored secrets

These are not configuration variables: the app itself derives them or stores them. They are rotated
with the variable they come from.

| What                                           | Algorithm                                                                                                                                                                                                                                                                          | Where it lives                                                                                                        | How it is rotated                                                                                                                                                                                                                                                            |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Usage key of the saved secrets                 | HKDF-SHA256 of `MASTER_KEY`, with the label `mixto/secret-box/v1:stored-secrets`. Each use has its own: what is sealed for one use does not open in another.                                                                                                                       | Only in memory, not exportable (`packages/core/src/secrets.ts`).                                                      | With `MASTER_KEY`.                                                                                                                                                                                                                                                           |
| Connection secrets (passwords, keys)           | AES-256-GCM, format `mxs1.<key>.<nonce>.<data>`. Each seal is tied to its workspace, connection and field: copied to another row, it does not open.                                                                                                                                | Database, table `connection_secret` (ADR 0024).                                                                       | With `MASTER_KEY`: the re-encryption pass reseals them with today's key and leaves its row in the audit log.                                                                                                                                                                 |
| Secrets of the sign-in providers               | AES-256-GCM, format `mxs1`, tied to its provider. For Google and the other provider it is their client secret; for Apple, the private key (ES256) the app signs its short-lived secrets with (ADR 0383).                                                                           | Database, table `sign_in_provider`, column `secret_sealed`.                                                           | With `MASTER_KEY`, like those of the connections. To change the secret itself: a new one at the provider and then in Settings, Sign-in.                                                                                                                                      |
| Master key check                               | A known text sealed with today's key (AES-256-GCM, format `mxs1`).                                                                                                                                                                                                                 | Database, `app_setting`, key `secrets.key_check`.                                                                     | With `MASTER_KEY`: it is resealed by itself on the first tasks call with the new key.                                                                                                                                                                                        |
| Request of a queued query                      | AES-256-GCM, format `mxs1`, tied to its workspace and its query. It carries the parameter values, which are not saved unencrypted.                                                                                                                                                 | Database, `query_job`, column `request`, from when the query enters the queue until it finishes; then it is deleted.  | With `MASTER_KEY`. The re-encryption pass does not touch it and leaves no row: new ones are sealed with today's key and earlier ones go away by themselves when their query finishes. If the old key is retired before that, that query fails and has to be requested again. |
| Key for the in-transit sign-in data            | SHA-256 of `mixto/auth-flow/v1:<AUTH_SECRET>` as an AES-256-GCM key, with identifier `auth` and use `auth-flow`.                                                                                                                                                                   | Only in memory. The data it protects travels in short-lived cookies.                                                  | With `AUTH_SECRET`: it invalidates any half-finished provider sign-in.                                                                                                                                                                                                       |
| Passwords of the store's read roles            | Role secret: SHA-256 of `mixto/materialization-role/v1:<AUTH_SECRET>`. Each role's password: HMAC-SHA256 of that secret over `password`, a separator and the role name, in base64url. The database stores its SCRAM-SHA-256 verifier (4096 iterations, salt derived the same way). | The app does not store them: it derives them every time. The database stores each role's verifier (`mixto_reader_*`). | With `AUTH_SECRET`: the store sets each role's password again (`alter role … password`) when it prepares the connection's location, the first time it uses it after restarting.                                                                                              |
| People's passwords                             | scrypt with the cost OWASP recommends (N = 2^17, r = 8, p = 1), in PHC format with the parameters visible. A weaker hash still signs in and is redone at sign-in.                                                                                                                  | Database, in each person's account.                                                                                   | Each person changes theirs from their account, or an administrator does with a recovery link. Raising the hash cost redoes each password at sign-in.                                                                                                                         |
| Key for the fingerprint of what an agent sends | SHA-256 of `mixto/agent-input/v1:<AUTH_SECRET>`. It signs the input of each tool call with HMAC-SHA256, to recognize repeats without storing it (ADR 0262).                                                                                                                        | Only in memory. The fingerprint goes to the technical log.                                                            | With `AUTH_SECRET`: the fingerprints from before and after can no longer be compared. Nothing else is lost.                                                                                                                                                                  |
| Agent keys                                     | `mixto_key_` plus 32 random bytes in base64url. Their SHA-256 hash and last four characters are stored (ADR 0259).                                                                                                                                                                 | Database, `agent_grant`. Only whoever created it has the whole key.                                                   | The person creates another one and revokes the previous one. They expire by themselves, in a year at most. Changing or recovering the password does not revoke them. An administrator can revoke all of a workspace's.                                                       |

## Rotating the master key

1. Generate a new key with a new identifier: `openssl rand -base64 32`, written `k2:<key>`. The
   identifier is a label you choose (1 to 32 lowercase letters, digits, `-` or `_`): **never derive
   it from the key**. It travels in every sealed text and in the audit log.
2. With a single instance, set `MASTER_KEY=k2:…` and `MASTER_KEY_READ_ONLY=k1:…` and restart. With
   several, first add `k2` to `MASTER_KEY_READ_ONLY` on all of them, and then move it to
   `MASTER_KEY`.
3. From then on everything new is sealed with `k2`. Each call to the tasks endpoint reseals up to
   200 secrets with `k2`. If two instances call at the same time, one does the batch and the other
   leaves it for the next call.
4. **Each batch that changed something leaves a `secrets.resealed` row in the workspace's audit
   log** (Settings, Audit log): the database sets the time; the author is empty because the task did
   it; the detail says how many secrets were resealed, how many did not open (`failed`), how many
   are still under another key (`remaining`), from which keys to which one (by their identifier,
   never the key) and `complete`, which is true only if nothing in that workspace was left under
   another key. The row is written in the same transaction as the batch's changes: if the batch is
   cut short, neither the row nor the changes remain. If the instance running it hangs halfway
   through, the database closes its session after 30 seconds and undoes the whole batch; the next
   call does it.
5. **When to retire the old key: when nothing in the database is left sealed with it.** Look in the
   database, with the old key's identifier (`k1` in this example):

   ```sql
   select key_id, count(*) from connection_secret group by key_id;
   select count(*) from query_job where split_part(request, '.', 2) = 'k1';
   select kind from sign_in_provider where split_part(secret_sealed, '.', 2) = 'k1';
   ```

   The first one has to return only today's key. The second has to give zero: it counts the queries
   that were queued or running when you rotated, which go away by themselves when they finish. The
   third has to return nothing: the secrets of the sign-in providers are resealed in the same pass.

   **The audit log is the record of what was rotated, not the signal to retire the key.** A
   workspace without a `secrets.resealed` row may have secrets under the old key: because the batch
   has not reached it yet (200 per call, in the order of the connections) or because its secrets do
   not open. It is not enough either that a workspace's last row says `complete: true`: it speaks
   only for that workspace.

   If the first query still returns the old key and the number does not go down with the following
   calls, something is left that does not open (`secrets.reseal_failed` in the log, and `failed` in
   the workspace's row if it has one) or that was sealed with a key the installation no longer has:
   write that secret again from the connections screen. Removing `k1` before that leaves that secret
   impossible to open.
6. Remove `k1` from `MASTER_KEY_READ_ONLY` and restart.

Losing the master key means losing what it encrypted: there is no way to recover it. See
[restore.md](../deployment/restore.md).
