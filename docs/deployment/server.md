# Installing in server mode

One machine with Docker, one command, and you get the app with HTTPS, two instances, scheduled tasks
and a daily backup. The reasoning behind it is in [ADR
0016](../adr/0016-server-mode-deployment.md).

## What you need

- A Linux machine with **Docker** and **Docker Compose** (`docker compose version` responds). For
  the small size, 2 GB of memory is enough ([size targets](../size-targets.md)).
  State the size in `INSTALLATION_SIZE` (`small`, `medium` or `large`; without it, `small`):
  it determines how many threads compute the pages' shapes (grouping, adding up, sorting over a
  result), how much memory each one gets and how much the rows of the shape requests in progress can
  take up ([ADR 0175](../adr/0175-shapes-run-in-threads.md)). In the small size, that is 1
  thread of 256 MiB and 96 MiB of rows in progress: with the heaviest shape the document allows, the
  default limits and a full queue, what the app uses for shapes stays within the 1,152 MiB the size
  assumes for the app, with Postgres and the operating system in the other 896 (the calculation,
  which is an estimate, is in the size targets). A shape request whose rows do not fit in what is
  left immediately gets a "too many people are asking" error (`rate_limited`), without bringing
  anything down. Each thread's cap is V8's heap cap; it does not look at how much free memory the
  machine has: if you raise `SHAPE_WORKERS`, `SHAPE_WORKER_MEMORY_MB`, `SHAPE_ROWS_MB` or the query
  limits (`QUERY_MAX_ROWS`, `QUERY_MAX_RESULT_MB`) and the machine does not have the memory, the
  operating system kills the whole process (requests in flight are dropped and the container
  restarts; shapes do not write, so nothing saved is lost). If you raise the query limits without
  raising `SHAPE_ROWS_MB`, the shapes of a result that does not fit return their error without being
  computed. Measure first with `pnpm exec tsx packages/query/src/measure/shape-measure.ts <zone>
  --hilo --talla=<size> --relleno=430 --cola` (or `--hilos=<n> --memoria=<MiB> --cola=<MiB>` with
  your own values).
- **More memory to build the image than to run it**: `./install.sh` builds it on the same machine,
  and the build reaches about 2.2 GB (measured on 27 December 2026 on 4 amd64 cores). It fits with 3
  GB for Docker and does not fit with 2: on a 2 GB machine, give it more memory while you install or
  upgrade. In Docker Desktop, assign it 4 GB.
- A copy of this repository on that machine.
- A name that reaches that machine (for example `bi.example.test`) and ports 80 and 443 open, so
  that the certificate is obtained automatically. For an internal network or a trial, see
  `TLS_MODE=internal` below. The name goes without a port: another port is set in `HTTPS_PORT`.

## Install

```
cd deploy/server
./install.sh bi.example.test
```

That is all. The command:

1. Creates `deploy/server/.env` with new random secrets: the database password, `AUTH_SECRET`,
   `TICK_SECRET` and `MASTER_KEY`.
2. Builds the app image from the code.
3. Starts Postgres, applies the migrations, and starts two instances of the app, Caddy in front with
   HTTPS, the task scheduler and the daily backup.
4. Waits for everything to report healthy and prints the address.

Then open `https://bi.example.test/setup` and create the owner and the first workspace.

**Copy the `MASTER_KEY` from `.env` to a safe place off the machine.** Backups leave it out on
purpose: whoever has a backup and not the key cannot read the saved secrets. Without it, a restored
backup does not open those secrets.

Options you can give the first time (later, change them in `.env` and run `./install.sh` again). An
invalid value is rejected before anything is created, naming the variable:

| Variable           | Default | What it is for                                                          |
| ------------------ | ------- | ----------------------------------------------------------------------- |
| `TLS_MODE`         | `auto`  | `internal`: a certificate from its own authority, for internal networks |
| `HTTP_PORT`        | 80      | This machine's port for http (it only redirects to https)               |
| `HTTPS_PORT`       | 443     | This machine's port for https                                           |
| `INSTANCE_COUNT`   | 2       | Instances of the app                                                    |
| `BACKUP_TIME`      | `03:00` | Time from which the daily backup is made                                |
| `BACKUP_TIMEZONE`  | `UTC`   | Time zone of that time, as a zone name (for example, your city's)       |
| `BACKUP_KEEP_DAYS` | 14      | Days that daily backups are kept                                        |
| `MASTER_KEY`       | new     | The key of an earlier installation, to restore its backup               |

Example for a trial on your own machine: `TLS_MODE=internal HTTP_PORT=8080 HTTPS_PORT=8443 ./install.sh localhost`.
The browser will warn that it does not know the certificate authority; its root is in Caddy's volume
(`docker compose cp proxy:/data/caddy/pki/authorities/local/root.crt .`).

Google, Apple and another identity provider are set up from the app, in Settings, Sign-in
([details](../installation.md#7-sign-in-with-google-apple-or-another-provider-optional)). To fix one from the
server instead, out of reach of the app, add its variables to `.env` (`OIDC_ISSUER`,
`OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` and the optional `OIDC_NAME`, `OIDC_SCOPES`) and run
`./install.sh` again.

Email is configured the same way: `SMTP_HOST` and `MAIL_FROM`, plus `SMTP_PORT`, `SMTP_SECURITY`,
`SMTP_USER` and `SMTP_PASSWORD` if needed. Without it, the link to change a password is created by
whoever administers the workspace (see the [installation guide](../installation.md)). If nobody can
create it from the screen (for example, the only owner forgot their password), whoever operates the
machine creates it with `docker compose exec app node ops/reset-link.mjs <email>`
([details](../installation.md#when-nobody-can-create-the-link-the-console-command)).

## What is left running

| Service     | What it does                                                                                         |
| ----------- | ---------------------------------------------------------------------------------------------------- |
| `db`        | Postgres 16. Its data lives in the `db` volume                                                       |
| `migrate`   | Applies the pending migrations and exits. The app waits for it to finish successfully                |
| `app`       | Two instances with no state of their own. Files go to the `files` volume                             |
| `proxy`     | Caddy: HTTPS and load balancing between instances. It is the only one with ports open to the outside |
| `scheduler` | Calls `/api/internal/tick` every 20 seconds over the internal network                                |
| `backup`    | Daily backup to `deploy/server/backups`                                                              |
| `redis`     | Only if you ask for it (see "Caching in Redis"): the shared cache, instead of the database           |

`/api/internal/tick` is not exposed to the outside: Caddy answers 404 on that path. With two
instances, the scheduler calls one or the other, and each due task is taken by only one: the
heartbeat leaves one run per minute.

The security headers (content security policy, HSTS and the rest) are set by the app, not by Caddy
([ADR 0058](../adr/0058-security-headers-and-content-policy.md)). If you change the
`Caddyfile`, do not add another content security policy: two policies add up, and one without each
response's nonce blocks the app's scripts.

To see the status: `docker compose ps` and `https://bi.example.test/api/health`, which answers
`{"status":"ok","database":"ok","masterKey":"ok","heartbeat":{"lastSucceededAt":"…"}}`. If
`lastSucceededAt` falls behind, the scheduler is not calling (`docker compose logs scheduler`).

## Caching in Redis (optional)

By default the shared cache lives in the database (`CACHE_DRIVER=postgres`) and the compose file
starts no Redis. To use one, add this to `deploy/server/.env` and run `./install.sh` again:

```
COMPOSE_PROFILES=redis
CACHE_DRIVER=redis
REDIS_PASSWORD=<random text: openssl rand -hex 24>
REDIS_URL=redis://:<the same password>@redis:6379
PLAINTEXT_NETWORKS=redis
```

`PLAINTEXT_NETWORKS=redis` is required with this `REDIS_URL`: the connection to the compose file's
Redis travels unencrypted over Docker's internal network, and the app only accepts talking
unencrypted to its own machine or to what `PLAINTEXT_NETWORKS` declares ([ADR
0131](../adr/0131-unencrypted-redis-only-where-declared.md)). If you forget it, the app **does not
start** and says `REDIS_URL uses redis:// to redis, which is not this machine or a server in
PLAINTEXT_NETWORKS`; it never travels unencrypted unless you declared it. If you already had other
values in `PLAINTEXT_NETWORKS`, add `redis` to the list (`redis,minio.internal`).

It starts a `redis` service (an image with a pinned version, only on the internal network, with no
ports open to the outside) that **does not start without `REDIS_PASSWORD`**, stores nothing on disk
and, with `REDIS_MAXMEMORY` (256 MB by default), evicts the least used entries instead of filling
up: it is a cache, and what it loses is computed again. Without `COMPOSE_PROFILES=redis` the compose
file behaves as always, and with `CACHE_DRIVER=postgres` nothing changes even if the service exists.

If the password contains `@`, `/` or `:`, write it encoded in `REDIS_URL` (`%40`, `%2F`, `%3A`);
better still, use only letters and numbers. The client's timeouts (`REDIS_CONNECT_TIMEOUT_SECONDS`,
`REDIS_COMMAND_TIMEOUT_SECONDS`, `REDIS_KEEPALIVE_SECONDS`) can go in the same `.env`. To use a
Redis you already have, do not set `COMPOSE_PROFILES`: only `CACHE_DRIVER` and its `REDIS_URL`, with
`rediss://` if it is on another machine (or, if you want it unencrypted, its server in
`PLAINTEXT_NETWORKS`).

**If you already used the `redis` profile and are upgrading:** before running `./install.sh` again,
add `PLAINTEXT_NETWORKS=redis` to `deploy/server/.env`. Without it the new version does not start
and the message names `REDIS_URL`; nothing is lost with the cache (it is a cache), and once declared
everything carries on as before. More in the [installation
guide](../installation.md#caching-in-redis-optional).

## Backups

Every day at `BACKUP_TIME` a folder `deploy/server/backups/mixto-<UTC date>` is left with the
complete database, the installation's files, a summary (app version and last migration) and the
checksums of everything (`SHA256SUMS`). They are kept for `BACKUP_KEEP_DAYS` days.

- If the machine or the service was stopped at that time, the day's backup is made when it comes
  back. If it fails (the database was restarting, the disk filled up), no half-made folder is left
  behind, it is retried every ten minutes and it is logged: `docker compose logs backup` shows
  `backup.done` or `backup.failed`.
- **Backups are not encrypted** and contain the whole database: emails, password hashes and
  sessions. The folder and each backup are readable only by whoever administers the machine. Take
  the same care with the copy you move elsewhere. The saved secrets (the ones `MASTER_KEY` encrypts)
  are encrypted, and the key is not in the backup.
- Back up now: `docker compose run --rm backup now` (with a label:
  `docker compose run --rm backup now before-changing-x`). Labeled backups are not deleted
  automatically.
- **Copy the backups off the machine** with whatever you use for that (another machine, external
  storage). A backup that lives only on the same disk is lost with it.
- To restore: [restore.md](restore.md).

## Upgrading

Bring in the new version of the code (for example, `git pull`) and run again:

```
cd deploy/server
./install.sh
```

First it builds the new version, with the app still running, and asks it whether it would start with
your configuration. If the answer is no, it names the variable that is missing or should not be
there and changes nothing. Only then does it stop the app and the scheduler, check that no other
container can reach the database and that nothing else is still connected to it, and leave a backup
with the label `antes-de-actualizar` (also if the installation was stopped). If that backup fails,
it does not upgrade and says so. Only after that does it start the new version: it finishes building
it, migrates and starts. Meanwhile the app does not serve requests: this is on purpose, so that no
old instance saves anything in a database that has already been migrated.

**Every instance on the previous version has to be stopped.** The script stops the ones in this
installation. If you started another one by hand, or from another copy of this directory, stop it
first. In the version in which each file connection got its own tables ([ADR
0064](../adr/0064-files-each-connection-has-its-own-tables.md)) this is mandatory: an old instance
keeps loading into the workspace's previous location and can leave two copies of a table with no way
to know which one counts, or delete the row of a table the connection is still reading.

How it is checked, with the app stopped. There are two questions, and if either one does not come
out right the script stops and changes nothing:

1. **Which containers are on the database's network.** The database opens no port to the outside:
   only what is on its Docker network reaches it. That should be just this installation's database,
   proxy and backup. Any other running container counts, and the script names it: an instance
   started with `docker compose run` or with `docker run --network` shows up even if it has no open
   connection at that moment (without traffic it drops them after ten seconds, so looking only at
   the sessions could miss it). Stop each one (`docker stop <name>`) and run `./install.sh` again.
   If you added another container to that network (a monitor, for example), it also has to be
   stopped during the upgrade.
2. **Who is still connected to the database** (apart from the backups). If anyone is left, it says
   who (`pid`, user, application, since when and whether it is running a query). If every instance
   is stopped and the session is running a query, it is one that an instance left behind when it
   stopped: the database does not notice that the client is gone until the query finishes, and then
   it closes the session. Wait and run it again.

If it cannot ask either of the two, it does not continue either. It does not stop containers or cut
connections: that is up to whoever is upgrading. To look by hand:

```
docker compose exec db psql -U mixto -d mixto -c "select pid, usename, application_name, backend_start, state, query_start from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() and backend_type = 'client backend'"
```

```
docker network inspect mixto_default -f '{{range .Containers}}{{.Name}} {{end}}'
```

What the script cannot see: an instance that reaches the database some other way and has no open
connection at that moment. This happens if the app runs on the machine itself outside that network
(a standalone process, or a container with `--network host`, which on Linux can reach the database's
internal address) or if you changed `compose.yaml` to open the database's port. If one was left
running anyway, the queue says so (`materialization.legacy_reappeared` in
`docker compose logs app`); what to do is in the [installation
guide](../installation.md#if-the-queue-reports-a-leftover-old-instance).

If the new version fails: [going back to the previous
version](restore.md#going-back-to-the-previous-version).

## Stopping and uninstalling

- Stop without losing anything: `docker compose stop`. Come back: `docker compose up -d`.
- Delete everything, data included: `docker compose down -v`. The backups in `backups/` and the
  `.env` stay in the folder; delete them by hand if that is what you want.
