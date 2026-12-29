# 0012. Cache, files and scheduled tasks

Date: 2026-11-17. Status: accepted. Task 12 of F0.

## Decision

- **Everything in `@mixto/platform`.** Each adapter has its contract (`Cache`, `FileStore`), its
  implementations and a conformance suite in `@mixto/platform/testing`. Adding a new
  service (the Redis cache of F1, another store) is writing the implementation and passing that
  suite. `createCacheFromConfig` and `createFileStoreFromConfig` are the only place that chooses
  an implementation according to the configuration.
- **Cache: `get`, `set` with expiry in milliseconds, `delete` and `prune`.** It stores JSON
  values and returns copies. Two implementations: memory (one instance, with a cap of 10,000
  entries) and Postgres (`cache_entry` table). In Postgres the value goes as JSON text, exactly as
  it was saved, so that both return exactly the same. Expiry is compared with the
  database's time, not each instance's.
- **`cache_entry` belongs to the installation, without `workspace_id`** (like `app_setting`). Whoever stores
  something of a space puts the space in the key. It is table number 16 of F0 (proposal).
- **Redis remains declared and switched off.** `CACHE_DRIVER=redis` stays in the configuration so that
  it does not change shape, but the app does not start with it until F1 brings its adapter.
- **Files: `put`, `get`, `delete` and `list` by folder, with the whole content in
  memory.** Two implementations: disk (writes to a temporary file and renames, so nobody reads a
  half-done file) and storage with the S3 protocol. When a phase needs files of
  hundreds of megabytes (backups, large exports), methods by parts are added with their
  own tests, without changing these.
- **File keys form a tree with rules that hold anywhere:** lowercase,
  digits, `_` and `-`; the last segment carries an extension and folders carry no dots, so a
  key is never a file and a folder at once; nothing starts with a dot or `/`; up to 512
  characters, 16 segments and 128 per segment. That way the disk does not fail to tell apart keys S3 would
  tell apart (capitals) and no key escapes the root folder.
- **The S3 protocol is spoken with `fetch` and a signature of its own** (`files/signature.ts`), without a
  provider's client. The installation gives the address (`S3_ENDPOINT`, now mandatory
  with `FILES_DRIVER=s3`), the region, the bucket, the keys and the address style
  (`S3_URL_STYLE`: `path` by default, or `virtual`). The product assumes no provider.
  If the configured bucket does not exist, every operation fails with that reason: it is not confused
  with a missing file.
  The signature's fixed names (`AWS4-HMAC-SHA256`, `x-amz-*`) are part of the protocol, which
  many services speak.
- **Scheduled tasks without a resident process.** The installation's scheduler calls
  `POST /api/internal/tick` with `Authorization: Bearer <TICK_SECRET>`; the secret is compared in
  constant time. Each call creates the installation tasks that are missing and runs the
  due ones.
- **One run per turn, even if several instances call.** The call takes the due
  tasks with `FOR UPDATE SKIP LOCKED` and, in the same transaction, notes the run and moves the
  next turn. A task with an open run is not taken again: with the row already taken,
  the call looks again whether there is an open run, and a unique index in the database prevents
  a task from having two at once. Another unique index leaves a single row per type of installation
  task. It does not catch up: after an hour without calls, the task runs once.
- **Never a failure as success.** An error, exceeding the maximum time (five minutes by default)
  or a process that crashed leave the run as `failed` with its reason. The reason goes through the
  same cleaning as the log: without the values of a query or secrets in addresses. An
  instance only takes the task types it knows, so that during an update an
  old version does not fail a new task.
- **Scheduling `every Nm` or `every Nh`**, with turns at exact multiples of the interval.
  Calendar schedules, with the space's time zone, arrive in F4 as another form
  of the same text. A schedule that is not understood leaves a failed run and switches the
  task off.
- **Two installation tasks.** `heartbeat` every minute, which only checks the
  database; its trace is its runs. `housekeeping` (cleanup) every hour, which deletes expired
  sessions, unaccepted invitations expired more than 30 days ago, successful runs more than
  7 days old, failed ones more than 30, and expired cache.

## Proposals that were not asked for

Default values taken while building, for the team to decide: the `cache_entry` table; Redis
switched off until F1; the rules of file keys; a signature of its own instead of a client;
`S3_ENDPOINT` mandatory and `S3_URL_STYLE`; the cleanup's deadlines; the cap of five minutes
per run; that overdue tasks do not catch up.

## How it is tested

- The conformance suites run against memory and Postgres (cache) and against disk, a
  test S3 server that pages two at a time and checks the signature, and a real S3 service that the
  automatic check brings up in the "Tests" job.
- The signature is tested with the protocol's published example and with a signature computed apart
  with `openssl`.
- Tasks are tested against real Postgres with a clock of their own: ten minutes of calls every
  15 seconds leave ten runs; ten instances at once leave one; failures, maximum time,
  crashed processes and invalid schedules remain as failed.
