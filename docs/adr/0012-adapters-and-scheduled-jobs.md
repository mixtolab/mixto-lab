# 0012. Cache, files and scheduled tasks

Phase and task: F0 · 12

Date: 2026-11-17. Status: accepted. Task 12 of F0.

## Decision

- **Everything in `@mixto/platform`.** Each adapter has its contract (`Cache`, `FileStore`), its
  implementations and a conformance suite in `@mixto/platform/testing`. Adding a new service (the Redis
  cache of F1, another store) means writing the implementation and passing that suite.
  `createCacheFromConfig` and `createFileStoreFromConfig` are the only places that choose an
  implementation based on the configuration.
- **Cache: `get`, `set` with expiry in milliseconds, `delete` and `prune`.** It stores JSON values and
  returns copies. Two implementations: memory (one instance, with a cap of 10,000 entries) and Postgres
  (`cache_entry` table). In Postgres the value is stored as JSON text, exactly as saved, so that both
  return exactly the same thing. Expiry is checked against the database's clock, not each instance's.
- **`cache_entry` belongs to the installation, without `workspace_id`** (like `app_setting`). Anyone
  storing something that belongs to a space includes the space in the key. It is table number 16 of F0
  (proposal).
- **Redis is declared but disabled.** `CACHE_DRIVER=redis` stays in the configuration so that its shape
  does not change, but the app does not start with it until F1 brings its adapter.
- **Files: `put`, `get`, `delete` and `list` by folder, with the whole content in memory.** Two
  implementations: disk (writes to a temporary file and renames it, so nobody reads a half-written file)
  and storage with the S3 protocol. When a phase needs files of hundreds of megabytes (backups, large
  exports), multipart methods are added with their own tests, without changing these.
- **File keys form a tree with rules that hold everywhere:** lowercase, digits, `_` and `-`; the last
  segment has an extension and folders have no dots, so a key is never both a file and a folder; nothing
  starts with a dot or `/`; up to 512 characters, 16 segments and 128 per segment. That way the disk
  never confuses keys that S3 would keep apart (capitals), and no key escapes the root folder.
- **S3 is accessed with `fetch` and our own request signing** (`files/signature.ts`), without a vendor's
  client. The installation provides the address (`S3_ENDPOINT`, now mandatory with `FILES_DRIVER=s3`),
  the region, the bucket, the keys and the address style (`S3_URL_STYLE`: `path` by default, or
  `virtual`). The product assumes no provider. If the configured bucket does not exist, every operation
  fails with that reason: it is not confused with a missing file. The signature's fixed names
  (`AWS4-HMAC-SHA256`, `x-amz-*`) are part of the protocol, which many services speak.
- **Scheduled tasks without a resident process.** The installation's scheduler calls
  `POST /api/internal/tick` with `Authorization: Bearer <TICK_SECRET>`; the secret is compared in
  constant time. Each call creates any missing installation tasks and runs the ones that are due.
- **One run per turn, even if several instances call.** The call takes the due tasks with
  `FOR UPDATE SKIP LOCKED` and, in the same transaction, records the run and advances the next turn. A
  task with an open run is not taken again: once it holds the row, the call checks again for an open
  run, and a unique index in the database prevents a task from having two at once. Another unique index
  allows only one row per type of installation task. Missed runs are not made up: after an hour without
  calls, the task runs once.
- **A failure never counts as success.** An error, exceeding the maximum time (five minutes by default)
  or a crashed process leaves the run as `failed` with its reason. The reason goes through the same
  scrubbing as the log: without the values of a query or secrets in addresses. An instance only takes
  the task types it knows, so that during an upgrade an old version does not fail a new task.
- **Scheduling `every Nm` or `every Nh`**, with turns at exact multiples of the interval. Calendar
  schedules, in the space's time zone, arrive in F4 as another form of the same text. A schedule that
  cannot be parsed leaves a failed run and switches the task off.
- **Two installation tasks.** `heartbeat` runs every minute and only checks the database; its runs are
  its trace. `housekeeping` (cleanup) runs every hour and deletes expired sessions, unaccepted
  invitations that expired more than 30 days ago, successful runs more than 7 days old, failed ones more
  than 30, and expired cache.

## Proposals that were not asked for

Defaults chosen while building, for the team to decide: the `cache_entry` table; Redis disabled until
F1; the rules for file keys; our own signing instead of a client; `S3_ENDPOINT` mandatory and
`S3_URL_STYLE`; the cleanup retention periods; the cap of five minutes per run; not making up overdue
runs.

## How it is tested

- The conformance suites run against memory and Postgres (cache) and against disk, a test S3 server that
  pages two at a time and checks the signature, and a real S3 service that the automatic check brings up
  in the "Tests" job.
- The signature is tested with the protocol's published example and with a signature computed separately
  with `openssl`.
- Tasks are tested against real Postgres with their own clock: ten minutes of calls every 15 seconds
  produce ten runs; ten instances at once produce one; failures, maximum time, crashed processes and
  invalid schedules are recorded as failed.
