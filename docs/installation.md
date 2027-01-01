# Installation guide

There are three ways to install Mixto Lab. Choose one:

| Way                                       | What it is for                                                                                        | Guide                                                |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| **Server mode with Docker** (recommended) | A machine of your own. One command gives you HTTPS, two instances, scheduled tasks and a daily backup | [deployment/server.md](deployment/server.md)         |
| **Serverless mode**                       | A functions platform with no resident process                                                         | [deployment/serverless.md](deployment/serverless.md) |
| **By hand, from the code**                | Development, or a machine where Docker cannot be used                                                 | This page, from "What you need"                      |

There is also a preview of a desktop app to download, with everything inside, for Macs with an Apple chip:
[deployment/desktop.md](deployment/desktop.md).

To restore a backup or go back to the previous version after a failed upgrade:
[deployment/restore.md](deployment/restore.md).

The rest of this page is the installation by hand: it leaves Mixto Lab running on one machine, from
the code.

## What you need

- A machine with **Node.js 24** and **pnpm 10** (`corepack enable`).
- **Postgres 16 or later**, with an empty database and a user that can create tables in it. The
  connection used to migrate has to go straight to Postgres, not through a connection pooler: if the
  migrating process dies, the database notices and releases its turn only if the connection is
  direct (ADR 0054).
- That user also needs to be able to **create roles** (`CREATEROLE`, or be a superuser, like the
  database user in server mode). With it, for each file or spreadsheet connection, the app creates a
  role that can only read the tables that connection copied (the materialization store, ADR 0033 and
  0064). The roles are called `mixto_reader_…`, the schemas of those tables `mixto_data_…`, and the
  app maintains them on its own: do not touch them by hand. Without this permission everything else
  works, and whatever needs the store reports that it is unavailable. Those roles sign in with their
  own password at the same address as `DATABASE_URL`, so the database has to accept passwords
  (`scram-sha-256` in `pg_hba.conf`, the usual setup) for any user of that database.
- A place to keep files: a folder on disk, or storage that speaks the S3 protocol.
- Something that calls the tasks address every minute (see below).

Nothing else: no Redis, no email, no identity provider. Those pieces are optional.

## 1. Get the code and build it

```
git clone <address of this repository> mixto-lab
cd mixto-lab
pnpm install --frozen-lockfile
pnpm build
```

## 2. Write the configuration

The app reads its configuration from environment variables and **refuses to start** if one is
missing or has an invalid value: the message names every variable with a problem. These are the
required ones:

| Variable       | What it is                                                                                           |
| -------------- | ---------------------------------------------------------------------------------------------------- |
| `DATABASE_URL` | Address of the database, `postgres://user:password@server:5432/database`                             |
| `APP_URL`      | Address people use to open the app, with `http://` or `https://` and no path                         |
| `AUTH_SECRET`  | Random text of at least 32 characters. Signs the sessions                                            |
| `TICK_SECRET`  | Another random text of at least 32 characters, different from the previous one. Authorizes the tasks |
| `MASTER_KEY`   | Key that encrypts the saved secrets: `identifier:key`, with a random 32-byte key in base64           |
| `FILES_DIR`    | Files folder, if `FILES_DRIVER=disk` (the default)                                                   |

To generate the random texts:

```
openssl rand -base64 32        # AUTH_SECRET and TICK_SECRET (one each)
echo "main:$(openssl rand -base64 32)"   # MASTER_KEY
```

All three have to be different from each other. Optional ones, with their default:

| Variable                                                                              | Default                                                    | What it is for                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_POOL_MAX`                                                                   | 10                                                         | Connections to the database per instance with the app's user, and at most as many again to read the materialization store: double in total                                                                                                                                                                                                                                               |
| `DATABASE_CONNECT_TIMEOUT_SECONDS`                                                    | 10                                                         | Seconds to wait for a database connection, idle or new. After that, whatever asked for it fails with a visible error                                                                                                                                                                                                                                                                     |
| `DATABASE_QUERY_TIMEOUT_SECONDS`, `DATABASE_LONG_QUERY_TIMEOUT_SECONDS`               | 30, 900                                                    | Seconds per database statement: short work (requests) and long work (tasks and store loads). One that runs out fails, and the database is asked to cancel it; if that request does not arrive, a standalone statement may end up applied. The long one cannot be lower than the short one. Migrations have no time limit                                                                 |
| `DATABASE_KEEPALIVE_SECONDS`                                                          | 30                                                         | Seconds without traffic before each database connection sends its first keepalive, to notice a broken network                                                                                                                                                                                                                                                                            |
| `RUN_MODE`                                                                            | `server`                                                   | `serverless` if there is no resident process                                                                                                                                                                                                                                                                                                                                             |
| `INSTANCE_COUNT`                                                                      | 1                                                          | How many instances run. With more than one, the cache cannot be `memory`                                                                                                                                                                                                                                                                                                                 |
| `CACHE_DRIVER`                                                                        | `postgres`                                                 | `memory`, `postgres` or `redis`. With `redis`, it requires `REDIS_URL` (see "Caching in Redis" below)                                                                                                                                                                                                                                                                                    |
| `REDIS_URL`                                                                           | empty                                                      | Address of Redis if `CACHE_DRIVER=redis`: `redis://[user:password@]server[:port][/database]`, or `rediss://` if it is encrypted. It contains the password: the app never writes it to the log or to an error                                                                                                                                                                             |
| `REDIS_CONNECT_TIMEOUT_SECONDS`, `REDIS_COMMAND_TIMEOUT_SECONDS`                      | 10, 3                                                      | Seconds to wait for the connection to Redis and for each command's answer. Past that limit, the operation fails with a visible error and that connection is closed                                                                                                                                                                                                                       |
| `REDIS_KEEPALIVE_SECONDS`                                                             | 30                                                         | Seconds without traffic before each Redis connection sends its first keepalive, to notice a broken network                                                                                                                                                                                                                                                                               |
| `FILES_DRIVER`                                                                        | `disk`                                                     | `s3` for storage that speaks the S3 protocol; it requires `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`                                                                                                                                                                                                                                         |
| `PLAINTEXT_NETWORKS`                                                                  | empty                                                      | Who you accept talking to unencrypted, besides this machine; see "How each connection travels"                                                                                                                                                                                                                                                                                           |
| `S3_URL_STYLE`                                                                        | `path`                                                     | `virtual` if the service puts the bucket in the server name                                                                                                                                                                                                                                                                                                                              |
| `LOG_LEVEL`                                                                           | `info`                                                     | Level of the log, which comes out as JSON with one identifier per request                                                                                                                                                                                                                                                                                                                |
| `CLIENT_IP_HEADER` and `TRUSTED_PROXIES`                                              | empty                                                      | The header in which the proxy puts the requester's address, and whom to trust if it chains addresses. Required in serverless. Without it, there is no per-address limit (password sign-in, recovery, provider start and callback). See "Rate limits" below                                                                                                                               |
| `SESSION_MAX_AGE_HOURS`                                                               | 720                                                        | Maximum hours a session lives from sign-in, even if it is used daily. After that you have to sign in again (ADR 0112)                                                                                                                                                                                                                                                                    |
| `SESSION_MAX_PER_ACCOUNT`                                                             | 10                                                         | Sessions open at once per account. Signing in one more time closes the least recently used one                                                                                                                                                                                                                                                                                           |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`                                 | empty                                                      | Sign in with an identity provider. All three or none; see below                                                                                                                                                                                                                                                                                                                          |
| `OIDC_NAME`, `OIDC_SCOPES`                                                            | generic, `openid email profile`                            | Text on the button and scopes requested from the provider                                                                                                                                                                                                                                                                                                                                |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`                                            | empty                                                      | A Google client that comes with the installation. Both or neither; see "Sign in with Google, Apple or another provider"                                                                                                                                                                                                                                                                  |
| `DESKTOP_APP`                                                                         | empty                                                      | The desktop app sets it to `1` when it starts. Not for a server                                                                                                                                                                                                                                                                                                                          |
| `OIDC_CALLBACK_MAX_PER_FLOW`                                                          | 3                                                          | Times the same flow cookie can be used on the identity provider's callback (it lives ten minutes). Past the limit, the callback does not reach the provider (ADR 0125). Between 1 and 20                                                                                                                                                                                                 |
| `OIDC_CALLBACK_MAX_FAILURES_PER_ADDRESS`, `OIDC_CALLBACK_MAX_FAILURES`                | 20, 200                                                    | Provider callbacks that did not end in a sign-in that are accepted in 15 minutes per source address (only with `CLIENT_IP_HEADER`) and in total. A successful sign-in does not use up quota. The second has to be higher than the first, or the app does not start. See "Rate limits" below                                                                                              |
| `OIDC_START_MAX_PER_ADDRESS`                                                          | 30                                                         | Provider sign-ins that one address can start in 15 minutes (only with `CLIENT_IP_HEADER`). A start that ends in a sign-in does not use up quota (ADR 0133). Between 1 and 10000                                                                                                                                                                                                          |
| `OIDC_DISCOVERY_RETRY_SECONDS`                                                        | 30                                                         | Seconds the app remembers that the provider did not deliver its configuration before asking again (ADR 0133). Between 1 and 3600                                                                                                                                                                                                                                                         |
| `CONNECTION_TEST_MAX_PER_PERSON`                                                      | 60                                                         | Connection tests per hour by one person, saved ones and drafts together, across all their workspaces. Creating a connection and changing its destination or password also count                                                                                                                                                                                                          |
| `CONNECTION_TEST_MAX_PER_PERSON_AND_CONNECTION`, `CONNECTION_TEST_MAX_PER_CONNECTION` | 20, 60                                                     | Tests per hour by one person on the same saved connection, and by everyone on that connection. The second has to be higher than the first                                                                                                                                                                                                                                                |
| `CONNECTION_DRAFT_MAX_PER_PERSON`, `CONNECTION_DRAFT_MAX_PER_WORKSPACE`               | 30, 90                                                     | Draft tests (of details not saved yet) per hour by one person, across all their workspaces, and by a whole workspace. The second has to be higher than the first                                                                                                                                                                                                                         |
| `SMTP_HOST`, `MAIL_FROM`                                                              | empty                                                      | Sending email. Both or neither; see below                                                                                                                                                                                                                                                                                                                                                |
| `SMTP_PORT`, `SMTP_SECURITY`                                                          | 587, `starttls`                                            | Port and encryption of the mail server: `starttls`, `tls` or `none`                                                                                                                                                                                                                                                                                                                      |
| `SMTP_USER`, `SMTP_PASSWORD`                                                          | empty                                                      | User and password of the mail server, if it asks for them. They go together                                                                                                                                                                                                                                                                                                              |
| `MASTER_KEY_READ_ONLY`                                                                | empty                                                      | Earlier keys that only open, while the master key is being rotated                                                                                                                                                                                                                                                                                                                       |
| `CONNECTOR_PRIVATE_NETWORKS`                                                          | `allow`                                                    | Whether connectors can reach private networks and this machine: `allow`, `deny` or a list of ranges that they can. See below                                                                                                                                                                                                                                                             |
| `CONNECTOR_BLOCKED_NETWORKS`                                                          | empty                                                      | Ranges that connectors additionally cannot reach, public or private                                                                                                                                                                                                                                                                                                                      |
| `CONNECTOR_INSTALLATION_SERVICES`                                                     | empty (the compose file sets `app,proxy`)                  | Services of this installation that connections never reach, besides those taken automatically from the configuration: name or IP, with or without a port. See below                                                                                                                                                                                                                      |
| `CONNECTOR_INSTALLATION_ALLOW`                                                        | empty                                                      | Services of the installation that connections can reach, on purpose: `database`, `files`, `cache` or `app`. See below                                                                                                                                                                                                                                                                    |
| `ENABLE_TEST_WIDGETS`                                                                 | `0`                                                        | Only for testing the app: `1` registers the test widgets of a build made with `MIXTO_BUILD_TEST_WIDGETS=1`. A real installation does not set it. See "Test widgets"                                                                                                                                                                                                                      |
| `PORT`                                                                                | 3000                                                       | Port the app listens on (read by the Next server). Connections cannot reach the app through it                                                                                                                                                                                                                                                                                           |
| `QUERY_MAX_ROWS`, `QUERY_TIMEOUT_SECONDS`                                             | 100000, 60                                                 | Rows and seconds of each query, at most. What reaches the row limit comes out truncated; what exceeds the time is cut off                                                                                                                                                                                                                                                                |
| `QUERY_MAX_RESULT_MB`, `QUERY_MAX_READ_GB`                                            | 50, 10                                                     | Megabytes of the result and gigabytes the source may read in one query. A connection or a dataset can lower these four, never raise them                                                                                                                                                                                                                                                 |
| `QUERY_CACHE_DEFAULT_SECONDS`                                                         | 0 (no cache)                                               | Seconds a saved result is valid when neither the dataset nor its connection chooses a cache policy. With 0 (the default) everything is queried at the source, as before there was a cache                                                                                                                                                                                                |
| `QUERY_CACHE_MAX_AGE_HOURS`, `QUERY_CACHE_INLINE_MAX_KB`                              | 720, 256                                                   | Maximum hours a saved result lives, also under the manual policy; and kilobytes (already compressed) from which a result goes to file storage and only its reference stays in the cache                                                                                                                                                                                                  |
| `AGENT_DATA_OUTPUT_DEFAULT`                                                           | `rows`                                                     | What an agent receives of the data of a connection that has not chosen its level. `rows`: rows, with the sensitive columns empty. `aggregates`: only figures that combine rows. `structure`: no data. Each connection chooses its own on its screen                                                                                                                                      |
| `QUERY_RUN_RETENTION_DAYS`                                                            | 90                                                         | Days the run history is kept; the hourly cleanup deletes anything older                                                                                                                                                                                                                                                                                                                  |
| `UPLOAD_MAX_MB`, `MATERIALIZATION_MAX_ROWS`                                           | 200, 5000000                                               | Megabytes of each file a person uploads and rows a table loaded from a file can have. Files are uploaded in 4 MB chunks                                                                                                                                                                                                                                                                  |
| `SAVED_DATASET_MAX_ROWS`, `SAVED_DATASET_MAX_MB`                                      | 5000000, 2048                                              | Rows and megabytes the copy of a saved dataset can have. This is the ceiling: each dataset can ask for less. Going over makes the refresh fail, and the previous copy is still read                                                                                                                                                                                                      |
| `SAVED_DATASETS_WORKSPACE_MAX_MB`                                                     | 10240                                                      | Megabytes that a workspace's copies in use can take up together. While one is being refreshed, the new and the previous one take up disk at the same time, so leave free at least as much as the largest copy weighs                                                                                                                                                                     |
| `QUERY_MAX_CONCURRENT`                                                                | 4                                                          | Queries that run at once against the same connection, across all instances. Each connection can lower it (on the connection's screen), never raise it                                                                                                                                                                                                                                    |
| `QUERY_QUEUE_MAX`, `QUERY_QUEUE_WAIT_SECONDS`                                         | 16, 30                                                     | Queries that do not fit wait their turn: at most this many waiting per connection, and this many seconds each. Past that they answer "too many requests" (429)                                                                                                                                                                                                                           |
| `QUERY_MAX_PER_PERSON`                                                                | 6                                                          | Foreground queries one person can have running, across all their connections and all instances. On a connection with a limit of 3 or more, one person takes up at most the limit minus 1: there is always a slot left for someone else. A value higher than the connection's limit is not an error: the lower one wins                                                                   |
| `QUERY_QUEUE_PER_PERSON`                                                              | 8                                                          | How many of one person's queries can wait in a connection's queue. One person never takes the whole queue; past this, only that person is told "you have too many queries" (429)                                                                                                                                                                                                         |
| `QUERY_JOBS_PER_PERSON`                                                               | 20                                                         | Foreground long queries one person can have pending or running. Refreshes of expired results and prewarming do not count. Past this, asking for another answers 429                                                                                                                                                                                                                      |
| `MATERIALIZATION_POOL_MAX`                                                            | `DATABASE_POOL_MAX`                                        | Connections to read the materialization store per instance, across all workspaces. Without a value, the database pool's                                                                                                                                                                                                                                                                  |
| `MATERIALIZATION_POOL_MAX_PER_SPACE`                                                  | half of the previous one, rounded up (minimum 1)           | How many of those connections a single workspace can have: no workspace takes all of an instance's. Higher than the total is not an error: the total wins                                                                                                                                                                                                                                |
| `QUERY_JOB_TIMEOUT_SECONDS`                                                           | 900                                                        | Maximum time of a long query, the kind requested through `queries/jobs` and run by the queue. Separate from the limit for queries that wait for an answer                                                                                                                                                                                                                                |
| `QUERY_JOB_RESULT_HOURS`                                                              | 24                                                         | How many hours the result of a long query is kept before it is deleted                                                                                                                                                                                                                                                                                                                   |
| `INSTALLATION_SIZE`                                                                   | `small`                                                    | The installation's size: `small`, `medium` or `large` ([size targets](size-targets.md)). It determines the default values of the three below                                                                                                                                                                                                                                             |
| `SHAPE_WORKERS`, `SHAPE_WORKER_MEMORY_MB`                                             | the size's: 1 and 256 for small, 2 and 1024 for the others | Threads that compute the pages' shapes at the same time, in each instance, and the memory cap of each one in MiB (minimum 128). More threads, or more memory per thread, need more memory on the machine: with the size's values, the heaviest shape fits in what the size leaves for the app ([ADR 0175](adr/0175-shapes-run-in-threads.md))                                            |
| `SHAPE_ROWS_MB`                                                                       | the size's: 96 for small, 768 for the others               | What the rows of the shape requests that are waiting or running can take up, added together, in MiB. A request that does not fit queues until it fits (ADR 0309); one that would not fit even on its own returns its shapes as `shape_too_heavy`. If you raise `QUERY_MAX_ROWS` or `QUERY_MAX_RESULT_MB`, raise this one too and measure ([ADR 0175](adr/0175-shapes-run-in-threads.md)) |

**In the small size, not every result within the default limits can have shapes.** The query limits
(`QUERY_MAX_ROWS` 100,000, `QUERY_MAX_RESULT_MB` 50) let through results whose rows take up more of
the process's memory than the small size's 96 MiB of `SHAPE_ROWS_MB`. What counts is not the bytes
of the result but what its values take up in memory (`resultMemoryBytes`): each number weighs as
much as its box even if it is short in the result. For example, 100,000 rows of 50 numbers take up
37 MiB of JSON and weigh 151 MiB: their shapes come back as `shape_too_heavy` (`limit: "rows"`)
without being computed, and the page shows that error in those widgets. In the small size, about
63,000 rows of that width fit; 100,000 rows of about 8 mixed columns, even if they reach 50 MiB, do
fit (they weigh 90). For all of them to fit, use the medium size or raise `SHAPE_ROWS_MB`, measuring
first (ADR 0175 and [ADR 0189](adr/0189-the-shape-engine-works-by-columns.md)).

**A page with several large datasets shows its figures in turns.** Those that do not fit together in
`SHAPE_ROWS_MB` go one after another ([ADR 0309](adr/0309-the-datasets-of-a-page-wait-their-turn.md)).
The one that has to wait is read again from the source when its turn comes.

**On an installation of the small size, save a copy of the large datasets.** The copy calculates each figure
where it is stored and only the results reach the app
([ADR 0315](adr/0315-a-saved-copy-calculates-the-shapes.md)): the rows do not take up room in
`SHAPE_ROWS_MB`, they do not wait for their turn and `QUERY_MAX_ROWS` does not cut them. There are two
exceptions, which still need the rows to fit: a widget that shows them one by one, without a limit, and what
the copy cannot calculate the same, such as the smallest of a text.

**All instances with the same concurrency configuration.** Each instance applies the limits above
(`QUERY_MAX_CONCURRENT`, `QUERY_MAX_PER_PERSON` and the queue) with the values it has. If two
instances have different ones, the strictest among the slots in use applies (each slot stores the
limit it was taken under), and the instance that sees it notes it in the log
(`query.slots.policy_mismatch`, at most once per minute per connection). But if the strictest
instance has no slot taken at that moment, the looser one does not know it exists: the source may
see up to the looser limit. Nothing is lost or corrupted; "never more than N" simply stops holding.
Give them all the same value.

**Long queries when a connection is full (ADR 0118).** Across the whole installation, at most one
whole long query (and one from a source with jobs) holds a slot back from its connection's direct
queue: the one that will run at the next opportunity. In server mode that opportunity is a runner
inside the process itself, which starts when a slot is released (milliseconds; if all 8 are busy,
when the first one finishes). In serverless it is the next tasks call: one minute with the
platform's scheduler, 20 seconds with the one in `deploy/`. If no call runs for 2 minutes, nothing
is held back and the direct queue waits for nobody. On a connection with a single slot, that slot
can stay empty, waiting for the long query, until a call comes. With the platform's scheduler (60 s,
more than the 30 of `QUERY_QUEUE_WAIT_SECONDS`), someone waiting in the direct queue can get "too
many requests" with the connection empty. With the 20-second one the wait is shorter, but it adds to
what they had already waited.

**Keep the master key apart from the database.** Whoever has the database and not the key cannot
read the secrets; whoever loses the key loses the saved secrets, and there is no way to recover
them. Keep it in a secrets manager or somewhere other than where the database backup lives.

**Which networks connectors can reach.** A connection to a data source goes out from the Mixto Lab
server, so it could point at places only that server can reach. For that reason:

- Cloud metadata addresses (where a cloud machine hands out its credentials), link-local ones and
  non-routable ones are always blocked. No setting opens them, and the check is made on the already
  resolved address, also after every redirect.
- Private networks, this machine and the carrier-grade shared address space are allowed by default
  (`CONNECTOR_PRIVATE_NETWORKS=allow`), because people who install for themselves usually have their
  databases on their own network. If the installation is used by people who should not see the
  internal network, set `deny`, or a list with only the ranges where the databases are
  (`CONNECTOR_PRIVATE_NETWORKS=10.20.0.0/16, fd12::/16`).
- **The installation's own services are never reachable**, whatever `CONNECTOR_PRIVATE_NETWORKS`
  says ([ADR 0121](adr/0121-installation-services.md)). They are taken automatically from
  the configuration: the database in `DATABASE_URL` (the server and port the driver connects to),
  the store in `S3_ENDPOINT`, the Redis in `REDIS_URL`, the address in `APP_URL` and the `PORT` the
  app listens on. The ones no variable names are declared in `CONNECTOR_INSTALLATION_SERVICES`: name
  or IP, with or without a port (`proxy`, `proxy:8080`, `10.0.0.5:5432`, `[fd00::5]:8080`); without
  a port, the whole server. The server-mode compose file already declares `app,proxy`.
  - If the service is on a private network or on this machine, it is compared by its already
    resolved address and its port, also behind a redirect or another name that leads there. What
    comes from the configuration is blocked only on its own port: this machine, or a database's
    server, may hold other databases of yours.
  - If it is at a public address, it is compared by name (ignoring case and the trailing dot) and by
    the IP written in the configuration: many sites can share a public address, and blocking it
    entirely would shut out the ones that are not yours.
  - To compare, Mixto Lab looks up those names on every attempt to connect to a private network.
    **If a name does not resolve, the connection does not go through**, and the message says which
    variable it comes from; which name it is appears in the log
    (`connector.installation_unresolved`), not in the message, because the person using the
    connection reads it. This happens, for example, if `APP_URL` uses a name that only people's
    computers know and the server does not: make the server resolve it too, or open `app` in
    `CONNECTOR_INSTALLATION_ALLOW` (the port the app listens on stays closed).
- **If your data is on the same Postgres server as the app**, its connections give "That destination
  is not allowed", with "leads to this installation's database" in the source's message. The best
  option is to keep the data on another server or another port. Otherwise, set
  `CONNECTOR_INSTALLATION_ALLOW=database`: it opens only the app's database, and then whoever
  manages connections can try to sign in with the app's user (they need its password). The same goes
  for `files`, `cache` and `app`. The port the app listens on and anything declared are never
  opened: if you do not want something blocked, do not declare it.
- Mixto Lab knows the commonly used metadata addresses. If your provider serves the machine's
  metadata at another address on its private network, add it to `CONNECTOR_BLOCKED_NETWORKS`.
- Connectors go out directly from the Mixto Lab server to the address that was checked. They do not
  use an outbound proxy even if the environment has one configured: if the network only lets traffic
  out through a proxy, external sources cannot be reached.

### How each connection travels

What the app sends to a service is encrypted, except to this same machine or to what you declare
([ADR 0120](adr/0120-tls-on-the-installation-connections.md)). The app does not start if this is
not met, and the message names the variable.

- **The S3 store.** `S3_ENDPOINT` with `https://` goes to any server. With `http://` it is only
  accepted towards `localhost`, `127.0.0.1` or `::1`, or towards a server you put in
  `PLAINTEXT_NETWORKS`. The decision is made on the text of the address: Mixto Lab never resolves a
  name to see which network it falls in.
- **`PLAINTEXT_NETWORKS`.** Server names, IPs or ranges, separated by commas. A name covers that
  server and its subdomains (`minio.internal` covers `bucket.minio.internal`, not
  `badminio.internal`); an IP or a range covers only addresses written as an IP, and a name does not
  cover an IP. Declaring a name asserts that your network takes it to a trusted place: if its DNS
  pointed outside, what travels would go out unencrypted. `0.0.0.0/0` opens everything, exactly as
  it says.
- **The database, in both modes.** The database user's password travels in every connection. If the
  database is on another machine, `DATABASE_URL` has to ask for TLS and verify the server's
  certificate: **write `?sslmode=verify-full`**. The rule looks at what the database driver will
  actually do, so the driver's PGSSLMODE variable and `ssl=true` also work; `no-verify` and
  `uselibpqcompat=true` with `require` do not, because they encrypt without checking who they are
  talking to. A database on the same machine (also through a Unix socket) or on a server in
  `PLAINTEXT_NETWORKS` does not need it; the compose file's database (`db`) is already declared.
  `verify-full` is preferred over `require` because in the driver's next major version `require`
  starts encrypting without verifying, and the rule would reject it. `db:migrate` and `reset-link`
  check the same thing before connecting.
- **Certificates are always checked.** With `NODE_TLS_REJECT_UNAUTHORIZED=0` the app does not start:
  that variable makes every connection accept any certificate. If a server uses your own certificate
  authority, put its certificate file in `NODE_EXTRA_CA_CERTS`.
- **Redis.** `REDIS_URL` with `redis://` is only accepted towards this machine or a server in
  `PLAINTEXT_NETWORKS`; towards another machine the app does not start (ADR 0131): use `rediss://`
  or declare the server. With the compose file's Redis, declare `redis`
  (`PLAINTEXT_NETWORKS=redis`).
- **If you are upgrading** and your `.env` has an `S3_ENDPOINT` with `http://` towards another
  machine, the new version does not start and says why. Before upgrading, change it to `https://` or
  declare the server in `PLAINTEXT_NETWORKS`. If your database is on another machine, add
  `?sslmode=verify-full` to `DATABASE_URL` (in serverless, before publishing), and remove
  `NODE_TLS_REJECT_UNAUTHORIZED` if you had it. In server mode, `./install.sh` asks the new version
  whether it would start before stopping the running one. If you use the compose file's `redis`
  profile, add `PLAINTEXT_NETWORKS=redis` to `.env` before upgrading.
- **The internal leg of server mode** (scheduler, proxy and app, inside Docker's network) uses HTTP.
  That is enough while everything runs on a single machine; see ADR 0120 for when it stops being so.

### Caching in Redis (optional)

With more than one instance, the cache is shared. By default it lives in the app's database
(`CACHE_DRIVER=postgres`); if you would rather not load the database with it, set
`CACHE_DRIVER=redis` and `REDIS_URL` (ADR 0097). It works the same in server mode and in serverless
mode. Without `REDIS_URL`, or with a malformed address, the app refuses to start and names the
variable; it never repeats the address, because it contains the password.

- **What it stores.** Query results, the claims that avoid computing the same thing twice, and the
  generations used for invalidation (`qepoch/…`). Nothing needs to persist (`--save ""` and no
  `appendonly`) or be backed up, and no particular memory policy is needed: if Redis restarts, loses
  keys or evicts them for lack of memory, all that happens is one extra query. A lost generation is
  created anew, so a result someone invalidated is never served again (ADR 0097).
- **One Redis database per installation.** Each installation uses its own Redis, or its own Redis
  database (the `/<number>` in `REDIS_URL`). Cache keys always carry the same prefix, and those of
  two unrelated installations do not collide because their identifiers are different. But **a copy
  restored from another installation's backup** (a test one made from the real one's backup, for
  example) **has the same identifiers**: if both point to the same Redis they share saved results,
  invalidation generations and claims, and one can serve what the other computed. That copy must not
  share the original's Redis: give it another one, or another database (`/1`, `/2`…), before
  starting it.
- **Which Redis.** A single server (not Redis Cluster), tested with Redis 7. The clock that decides
  what has expired is Redis's, not that of the app's instances.
- **Always with a password.** By default connectors can reach internal networks (see "Which networks
  connectors can reach"), and a Redis without a password on that network is the thing most worth
  protecting. Set a password, and leave its range out with `CONNECTOR_BLOCKED_NETWORKS` if you do
  not need otherwise. If the password has special characters (`@`, `/`, `:`), write it encoded in
  the address (`%40`, `%2F`, `%3A`).
- **In server mode with Docker**, the compose file includes an optional Redis, off by default: see
  [Installing in server mode](deployment/server.md#caching-in-redis-optional).
- **A separate Redis** (yours, or a managed one, also in serverless mode): only `REDIS_URL`, with
  `rediss://` if it is on another machine (its certificate is checked); with `redis://`, the server
  has to be in `PLAINTEXT_NETWORKS`.
- **If Redis does not answer.** Each operation waits at most `REDIS_COMMAND_TIMEOUT_SECONDS` and
  fails with a visible error; that connection is closed and the app opens another one by itself when
  Redis comes back. Whoever is computing a query is not left waiting for the cache. A command
  already sent to a Redis that was not answering may run when it wakes up: for a claim, that means a
  claim nobody is computing, and it expires by itself in seconds. The app remembers for 5 seconds
  that Redis did not answer: meanwhile every cache operation fails at once, so queries go to the
  source without waiting, and then a single operation tries again. Right after Redis comes back, a
  query may still run without cache, and clearing the cache by hand may fail for those seconds. The
  hourly cleanup trims the run history before it touches the cache, and then reports its failure.
- **Switching from one cache to another.** What was stored in the previous one does not move to the
  new one: it is computed again. No data is lost.

### Rate limits

Four things that open the network to the outside have a limit per time window, and they cannot be
turned off (ADR 0125 and 0133): starting a sign-in with an identity provider, the callback from that
provider, tests of a saved connection and tests of details not saved yet (drafts). The count is kept
in the app's database, so it holds across several instances and in serverless. Two instances with
different limits share the count: each one compares it with its own limit, so in practice the lower
one wins.

- **Connection tests (one hour).** Each person has a limit for all their tests
  (`CONNECTION_TEST_MAX_PER_PERSON`), one per saved connection
  (`CONNECTION_TEST_MAX_PER_PERSON_AND_CONNECTION`) and one for their drafts
  (`CONNECTION_DRAFT_MAX_PER_PERSON`, whatever the workspace). In addition, each connection
  (`CONNECTION_TEST_MAX_PER_CONNECTION`) and each workspace (`CONNECTION_DRAFT_MAX_PER_WORKSPACE`)
  has its own, which everyone's tests add up to. Each shared limit is higher than what a single
  person can use up of it; if you write one that is lower or equal, the app does not start. With the
  default values, one person can run at most 60 tests per hour (1,440 a day) and 30 drafts per hour
  (720 a day). Each test that runs still leaves its `connection.tested` row in the audit log; a
  rejected one leaves none. Saving or editing a connection does not require testing it: someone who
  reaches the limit can keep saving.
- **Starting a provider sign-in (15 minutes).** Each source address can start
  `OIDC_START_MAX_PER_ADDRESS` provider sign-ins. A start that ends in a sign-in is discounted, only
  once, so an entire office behind one address can sign in at the same time; what gets used up are
  the starts that do not finish. Past the limit, the person goes back to the sign-in screen with a
  notice, without a flow cookie and without the app calling the provider.
- **The provider's callback (15 minutes).** The same flow cookie works `OIDC_CALLBACK_MAX_PER_FLOW`
  times. Callbacks that did **not** end in a sign-in are also counted, per source address
  (`OIDC_CALLBACK_MAX_FAILURES_PER_ADDRESS`) and in total (`OIDC_CALLBACK_MAX_FAILURES`). The total
  only counts callbacks that got as far as talking to the provider: a callback the app discards
  earlier (a cookie that is no good, a state that does not match, a provider that does not deliver
  its configuration) does not use it up. A successful sign-in does not use up quota. Past the limit,
  the person goes back to the sign-in screen with a notice and the app does not call the provider;
  signing in with email and password keeps working.
- **A provider that does not answer.** If the provider does not deliver its configuration, the app
  remembers that failure for `OIDC_DISCOVERY_RETRY_SECONDS` seconds: during that time provider
  sign-ins fail without asking it again, and do not use up the start quota. After that it asks
  again.
- **The password queue.** Comparing a password is expensive, and each process compares at most two
  at a time. Those that arrive meanwhile wait in a queue of 32. If the queue is full, sign-in
  immediately answers "there are many sign-ins at once, try again in a few seconds", without
  comparing anything and without counting it as a failed attempt. With `CLIENT_IP_HEADER`, a single
  address cannot fill it: its attempt limit (30) is lower than what fits. The log says so:
  `auth.sign_in_blocked` with `by: "queue"`.
- **Without `CLIENT_IP_HEADER`, there is no per-address limit.** In serverless it is required (the
  app does not start without it). The server-mode compose file sets it. In server mode without it
  (the app receives requests directly, without a proxy, or there is a proxy of your own and the app
  was not told which header carries the address), the app does not know where each request comes
  from: neither the start limit nor the callback's per-address limit applies, and what remains is
  the flow cookie's and the overall one. The cost: a single source can use up the overall one
  (`OIDC_CALLBACK_MAX_FAILURES`) with callbacks that do reach the provider and block provider
  sign-in for everyone for fifteen minutes, again and again; and it can fill the password queue,
  which then also rejects people signing in legitimately. The log says so:
  `request.rate_limited_shared` with `by: "global"`, or `auth.sign_in_blocked` with `by: "queue"`.
  Setting `CLIENT_IP_HEADER` (and `TRUSTED_PROXIES` if the proxy chains addresses) makes each
  address use up only its own quota.
- **With `CLIENT_IP_HEADER` and a request that does not carry it.** All requests without an address
  share a single key for the start and the callback, as if they came from the same address, and each
  one leaves `auth.address_unresolved` in the log. If it shows up, the proxy is not setting the
  header.
- **Where to see it.** Each rejected request leaves a `request.rate_limited` line (the key of one
  person, address or flow) or a `request.rate_limited_shared` one (a key shared by everyone: the
  overall one, a connection's or a workspace's), with `scope` and `by`, and with a cap on lines per
  window (ADR 0122). A rejected start has `scope: "oidc_start"`. It never contains anyone's email,
  cookie or password.
- **Creating and changing connections.** Creating a connection, or changing where or with which
  password it connects, counts against the same `CONNECTION_TEST_MAX_*` quotas as testing it:
  opening its catalog or querying it afterwards would try that password just the same. Without quota
  nothing is saved, and the screen says how long to wait. Changing the name, or saving without
  typing a password, does not count.
- **The agents' door (`/api/mcp`).** Agents get in with an agent key in the `Authorization` header,
  which the proxy has to let through. With `CLIENT_IP_HEADER`, attempts with invalid keys are
  limited per address (`scope: "agent_key"`; a valid key still gets in); calls to each tool are
  counted per key and per minute (`scope: "agent_call"`). Today the app does not let anyone create
  keys yet, so nobody can get in.

### Test widgets

The repo includes two test widgets (`x-mixto-prueba-valor`, which draws the rows it receives, and
`x-mixto-prueba-rota`, which fails on purpose). They are used by the end-to-end tests and when
checking the app by hand (ADR 0166). They need two variables:

- `MIXTO_BUILD_TEST_WIDGETS=1` **at build time** (`MIXTO_BUILD_TEST_WIDGETS=1 pnpm build`). Without
  it their code does not go into the build. The server-mode image is built without them and checks
  that it is so, and a serverless deployment has no need to set it.
- `ENABLE_TEST_WIDGETS=1` **at run time**. Without it they do not exist even if the build includes
  them: no page with them can be published or drawn. With a build that does not include them,
  setting it makes nothing appear.

A real installation sets neither.

## 3. Create the tables

```
DATABASE_URL=postgres://… pnpm --filter @mixto/db db:migrate
```

If the database is on another machine, the address carries `?sslmode=verify-full` (["How each
connection travels"](#how-each-connection-travels)).

It is safe to run it more than once, and also from several instances at the same time. Migrations
only go forward: to upgrade, run it again with the new code, **with every previous instance
stopped** (see [Upgrading](#upgrading)).

## 4. Start the app

The build leaves a `standalone` output that runs on its own with Node. It lacks the static files:
copy them once after each build, then start it.

```
cp -r apps/web/.next/static apps/web/.next/standalone/apps/web/.next/static
node apps/web/.next/standalone/apps/web/server.js
```

With the variables above set in the environment. It listens on port 3000 (`PORT` changes it;
`HOSTNAME` chooses the interface, all of them by default). `pnpm --filter @mixto/web start`
(`next start`) works, but Next warns that this is not the intended way with this output: do not use
it for an installation. Put a server that provides HTTPS in front; without HTTPS, `APP_URL` has to
be `http://` and the session cookies do not carry the browser's security flag.

## 5. First run

Open `APP_URL`: with no users, it takes you to `/setup`. There you create the owner and the first
workspace (name, address, time zone, language, currency and first day of the week). Once that is
done, `/setup` answers 404 and sign-up is closed: from then on people join only by invitation, from
Settings, Members.

## 6. Keep scheduled tasks running

The app has no separate process for tasks: something wakes them up by calling an address. Schedule a
call **every minute** with the installation's secret:

```
curl -fsS -X POST -H "Authorization: Bearer $TICK_SECRET" "$APP_URL/api/internal/tick"
```

Use `cron`, the scheduler of the platform where it runs, or
[`deploy/scheduler.mjs`](../deploy/scheduler.mjs), a minimal scheduler that only needs Node 24
(`TICK_URL=… TICK_SECRET=… node deploy/scheduler.mjs`). If you copy it out of the repo, take
[`direct-call.mjs`](../deploy/direct-call.mjs) along with it: without that file it does not
start. With two or more instances it does not matter which one receives the call: only one takes
each task. Each call answers when the tasks it took finish; the hourly cleanup can take a few
minutes.

The `heartbeat` task leaves one run per minute: if the scheduler stops, the lack of recent runs
shows it.

## 7. Sign in with Google, Apple or another provider (optional)

Email and password always work. The owner of a workspace can add Google, Apple and another provider that
uses OpenID Connect, all at once, in **Settings, Sign-in**. There is nothing to write in a file and nothing
to restart.

Each one asks for the same three steps, which the screen gives with its links:

1. **Create the access at the provider.** For Google, a client of the type "Web application" in
   [Google Cloud](https://console.cloud.google.com/auth/clients). For Apple, a Services ID and a key for
   Sign in with Apple in its
   [developer site](https://developer.apple.com/account/resources/identifiers/list/serviceId); it needs a
   paid membership.
2. **Paste there the return address** the screen shows: `APP_URL/api/auth/oidc/callback/google`, `/apple` or `/other`.
3. **Paste here what they gave you** and choose "Try it and turn on". If the provider does not recognize it, nothing is
   saved. The secret is stored encrypted with the master key.

What each one needs:

| Provider | Address of the installation                                                     |
| -------- | ------------------------------------------------------------------------------- |
| Google   | A domain with https, or `localhost`. Not a bare IP address                      |
| Apple    | A domain with https. Not `localhost`, not an IP address, not in the desktop app |
| Another  | Whatever it accepts. Its own address goes with https                            |

The app reaches another provider through the same rules as the connections ("Which networks connectors can
reach"): one on your own network needs `CONNECTOR_PRIVATE_NETWORKS` to let it, and the name of `APP_URL` has to
resolve from the server.

**Signing in with a provider does not create accounts.** Who can get in is still whoever was invited, and the
invitation can be accepted with any of them: whoever opens the link is who was invited, as with a password. Someone who
already has an account with a password types it once to link the provider. Each person connects and disconnects theirs in Settings, Your
account.

**From the variables.** With `OIDC_ISSUER`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` the provider is fixed
by whoever runs the installation, and the app shows it as read-only. Its callback address is
`APP_URL/api/auth/oidc/callback`, without anything after it. An installation that already had it does not
have to change anything.

## 8. Email and password recovery (optional)

Mixto Lab works without sending email. The only thing that changes is how a forgotten password is
recovered:

- **Without email** (the default). Whoever administers the workspace opens Settings, Members, and
  creates a link for that person. They copy it and hand it over however they prefer. Nobody can
  create a link for themselves, or for someone with a higher role than their own, or for someone who
  can sign in with the identity provider (that person signs in there), or for someone who also
  belongs to a workspace that the person creating the link does not administer.
- **With email**. With `SMTP_HOST` and `MAIL_FROM` set, the sign-in screen offers "Forgot your
  password?" and the person receives the link by email. In this mode administrators no longer create
  links by hand.

In both cases the link works only once and expires after 30 minutes, and changing the password
closes every open session of that account.

`SMTP_SECURITY` says how email travels to the server: `starttls` (the default, port 587) and `tls`
(port 465) require encryption and a valid certificate; `none` sends unencrypted, does not accept a
user or password, and is only for a server on the same machine or network. `MAIL_FROM` is the
address that signs the emails, on its own (`notices@example.test`); the mail server has to accept
mail sent with it.

`APP_URL` has to be the installation's real address: the links in the emails come from there, not
from the request. And for the limit on requests per network address to work behind a proxy, the app
has to be told which header carries the address (`CLIENT_IP_HEADER`).

### When nobody can create the link: the console command

Sometimes nobody can create the link from the screen: the only owner of an installation without
email forgot their password, the person belongs to workspaces with no administrator in common, or
they lost their mailbox in an installation with email. For that, whoever operates the installation
has a command that creates a person's link from their email:

```
reset-link <email>
```

- It writes **only the link**, on one line, to standard output. Hand it to the person through a safe
  channel: whoever has it can choose that account's password.
- The link is the same as always: it works once, expires after 30 minutes and replaces the person's
  previous link, if they had one. Using it closes all their sessions. The 30 minutes are counted
  with the database's clock, not that of the machine where you run the command.
- The link stays visible in your console. Do not run the command where its output is stored (an
  automated job, a shared console), and do not send it to a file.
- **It does not ask for, show or store passwords.** The person chooses theirs when they open the
  link. Only the link's hash is kept in the database, never the link.
- It leaves an audit row in each of the person's workspaces ("Password link created from the
  installation console"), with no author: whoever operates the installation is not a Mixto Lab
  account. When the person changes the password another row is left, saying that the link came from
  the console.
- A JSON log line goes to standard error saying whose link it is and until when it is valid, without
  the link. If there is no account with that email, it exits with code 1 and creates nothing.
- It works with or without email configured, and also for someone who signs in with the identity
  provider. In that case it creates the link anyway and leaves a warning on standard error
  (`ops.reset_link.signs_in_with_provider`): that person signs in without a password and would not
  notice that someone gave them one. Confirm who is asking for the link before you hand it over.
- It only uses `DATABASE_URL` and `APP_URL`: the link is built from `APP_URL`.

How to run it, depending on how you installed:

| Way             | Command                                                                                                                        |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Server mode     | From `deploy/server`: `docker compose exec app node ops/reset-link.mjs ana@example.test`. It uses the installation's variables |
| Serverless mode | From a machine with the code: `DATABASE_URL=… APP_URL=… pnpm -s --filter @mixto/web reset-link ana@example.test`               |
| By hand         | With the installation's variables in the environment: `pnpm -s --filter @mixto/web reset-link ana@example.test`                |

In serverless either of the two database addresses works, the pooler's or the direct one. Whoever
can run this command already has the installation's database: that is why it does not go through the
administrators' rules. Be careful about who has access to the machine and to those variables.

If the person lost their mailbox and it ended up in someone else's hands, the command is not enough:
as long as the account has that email, whoever has the mailbox can ask for another link from the
sign-in screen. Changing an account's email does not exist in Mixto Lab yet.

## 9. Check the installation

- `/login` loads, and `/setup` answers 404 once the owner has been created.
- Settings, Audit log, shows the row for the workspace being created.
- Settings, Members: you invite someone, open the link in another browser, and they get in.
- The heartbeat's runs in the database grow by one per minute (`select count(*) from job_run` with
  whatever filter you prefer).

If you have the code at hand, the end-to-end tests do all this by themselves against a test
database: `pnpm --filter @mixto/web exec playwright install chromium` and then
`pnpm --filter @mixto/web test:e2e`, with the app built and Postgres in `FLOWS_ADMIN_DATABASE_URL`
(by default `postgres://postgres:postgres@localhost:5432/postgres`). They create their own databases
(`mixto_flows` and the ones starting with that name) and recreate them on every run: they do not
touch yours. In the database `FLOWS_ADMIN_DATABASE_URL` points to they also create the schemas of
their test sources and, on the server, read-only accounts.

The end-to-end tests use no fixed ports: each run takes free ports when it starts (ADR 0235). Two
copies of the code can run them at the same time, each with its own Postgres (and its own Redis and
bucket, if they are given any). If they share a Postgres, the second one does not start and says so:
the tests' databases have the same names.

The `FLOWS_ADMIN_DATABASE_URL` user does not have to be a superuser, but it needs five things (ADR
0071):

- **to create databases** (`CREATEDB`): each installation in the tests creates its own;
- **to create roles** (`CREATEROLE`): the test sources and the app's store create read-only
  accounts;
- **to own the database it points to**: the sources' schemas go there, and one test uses it as the
  account that can write;
- **to see other accounts' queries** (be a member of `pg_read_all_stats`): the cancellation tests
  look at the source to see that the query was cut off;
- **to grant `pg_read_server_files` to another account** (hold it `with admin option`): one test
  checks that nothing is queried with an account like that.

The simplest approach is to give it a database of its own. A superuser sets it up once, with
whatever name and password you want:

```
create role recorridos login createdb createrole password 'a-made-up-password';
grant pg_read_all_stats to recorridos;
grant pg_read_server_files to recorridos with admin option;
create database recorridos owner recorridos;
```

And `FLOWS_ADMIN_DATABASE_URL=postgres://recorridos:a-made-up-password@localhost:5432/recorridos`.
If the user is missing anything on the list, the tests do not start and say what is missing.

## Upgrading

1. **Stop every instance running the previous version**, on every machine, and the scheduled tasks
   call. Do not upgrade one instance at a time: while you upgrade, the app does not serve requests.
2. Check that none is left (below).
3. Back up the database: it is what lets you go back
   ([deployment/restore.md](deployment/restore.md)).
4. Get the new code and build it (step 1), migrate (step 3) and start (step 4).

**Why all of them first.** An old instance does not understand what the new version migrated and can
save something the new one does not expect. In the version in which each file connection got its own
tables ([ADR 0064](adr/0064-files-each-connection-has-its-own-tables.md)) this is mandatory: an old
instance keeps loading into the workspace's previous location, which the new version has already
left behind, and can leave two copies of a table with no way to know which one counts, or delete the
row of a table the connection is still reading.

**The version that blocks the installation's services (ADR 0121)** stops connections from reaching
the app's database, its store, its Redis and the app itself. If you had a connection to a database
on the same Postgres server as the app, its test and its queries fail with "leads to this
installation's database": the connection and its datasets are not lost, and they work again with
`CONNECTOR_INSTALLATION_ALLOW=database` (see "Which networks connectors can reach"). The app also
does not start if the database driver cannot read `DATABASE_URL`, or if
`CONNECTOR_INSTALLATION_SERVICES`, `CONNECTOR_INSTALLATION_ALLOW` or `PORT` are malformed: the error
names the variable.

**The version with per-person limits (ADR 0114)** empties the connection's slots (they are leases
that expire) and removes the note kept by the long queries that were running. With the old instances
stopped, nothing is lost: open long queries ask for their slot again when they are claimed. The
migration locks the whole slots table while it runs, so an old instance that inserted at that moment
waits and does not make it fail. An old instance that was **still alive after** the upgrade knows
nothing about people and cannot take slots: its direct queries fail with an internal error (500),
not a clear one, and the long queries it takes are left interrupted. Nothing is lost or corrupted,
but there is no way for that instance to work either: stop them all first.

**How to check that none is left.** With the instances stopped, in the database, with the app's
credential:

```sql
select pid, usename, application_name, backend_start, state, query_start
  from pg_stat_activity
 where datname = current_database() and pid <> pg_backend_pid()
   and backend_type = 'client backend';
```

If it returns nothing, none is left. The instances sign in with the user in `DATABASE_URL`, and the
file store with `mixto_reader_…` users (application `mixto-materialization-reader`). A session that
is running a query (`state` = `active`) may belong to an instance that has already stopped: the
database does not notice that the client is gone until the query finishes, and then it closes the
session. A session of the app that is not running anything (`idle` or `idle in transaction`) and
whose instance disappeared without closing it is closed by the database itself in about a minute
(ADR 0134). That holds with a direct connection to the database or with a connection pooler in
session mode. With one in transaction mode, the session settings the app sets do not reach every
connection from the pooler to the database: there, the time limit goes in the pooler (its limit for
an idle transaction) or in the database role, with `alter role <the app's user> set
idle_in_transaction_session_timeout = '60s'`. What you see is what is connected at that moment: an
instance with no open connection does not appear, which is why the first step is to stop all the
ones you know of. If the database is behind a connection pooler, the database sees the pooler and
not each instance: check on each machine that the app is not running.

### If the queue reports a leftover old instance

If an instance with the previous code kept running after the upgrade and writes again in a workspace
whose previous location has already been retired, the `materialization.convert_shared` task ends
with an error on every pass (every hour), and the log has `materialization.legacy_reappeared` with
the workspace (`workspaceId`) and what was seen: `role`, if the workspace's read role exists again,
and `tables`, how many new tables there are in its previous schema. The app touches neither of the
two copies: each connection keeps reading its own.

1. **Stop that instance**, and check that none is left (above).
2. **Look at both copies.** The one the connection reads is in the schema
   `mixto_data_c_<connection without hyphens>`; the one the previous instance left, in
   `mixto_data_<workspace without hyphens>`. There, whatever remained at retirement has the note
   `mixto/materialization-retired/v1` in its comment; whatever does not have it belongs to the
   previous instance. The schema `mixto_data_d_<workspace without hyphens>` is not part of this: it
   holds the copies of the saved datasets.
3. **Decide, and delete the retirement mark:**

   ```sql
   delete from mixto_data_load.mixto_retired where workspace_id = '<workspace>';
   ```

   On the next pass the queue goes back to the rules from before the retirement. If that table's row
   says that the last load to finish was the previous instance's, **that copy goes to the connection
   and replaces the one it was reading**. If it says it was the connection's, the workspace's copy
   is left without an owner. If there is no way to know (another load started afterwards), both stay
   and the queue reports `materialization.legacy_unsettled` until that table is loaded again or
   removed from the app. To keep the previous instance's copy from taking over, load that table
   again from the app before deleting the mark: the row then describes the connection's copy.

After that the queue retires the workspace's location again, and once more reports the datasets that
name tables of another connection (`materialization.dataset_split`).

What the queue cannot see is what a previous instance **removed**: it deletes the row and leaves the
table in the connection's location, and the connection keeps reading it even though the screen does
not show it, until another one with that name is loaded or the connection is removed. That is why
the first step is to stop them all.

## Which machine to choose

The sizes and their minimum machines are in [size-targets.md](size-targets.md): one 2 GB instance
with Postgres on the same machine for the small size, two 4 GB instances with a separate Postgres
for the medium one. They are estimates, not yet confirmed by measurement.
