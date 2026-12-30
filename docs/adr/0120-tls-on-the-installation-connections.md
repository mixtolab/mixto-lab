# 0120. TLS on the installation's connections

Phase and task: F1

Date: 2026-11-23. Status: accepted, reviewed (boundary F1-5). Fix (N3, boundary F1-5), which comes from
the security control list (SC-07, the internal log). It touches no path in
`docs/templates/sensitive-routes.md`. Anything marked as a proposal was not requested.

**27-Dec-2026:** points 5 to 8 close what had been left open. This ADR had left point 5 to the team: it
now stands as a **proposal chosen by the coordination, pending team review**. Likewise point 6.

## What was happening

The app protects the transport of OIDC (https, or http only towards its own machine), of email
(`starttls` or `tls`), of the Postgres connector (`verify-full` from the factory) and API connector
(`https://` by default). Three gaps remained:

1. `S3_ENDPOINT` accepted `http://` to any server: signatures and result and upload files could travel
   unencrypted over an external network.
2. `DATABASE_URL` without TLS under `RUN_MODE=serverless`, where the database is an external service:
   the app started without warning and the database password traveled in cleartext.
3. Server mode's internal leg: the scheduler calls `http://proxy:8080/api/internal/tick` with
   `TICK_SECRET`, and the proxy forwards to `app:3000`, all over HTTP inside the Docker network.

## Decision

### 1. A single answer to "whom do I accept talking to without encryption?"

`packages/core/src/plaintext-hosts.ts` (`allowsPlaintext`) alone decides. `OIDC_ISSUER`, `S3_ENDPOINT`
and the serverless database use it; no three copies that could drift.

- **One's own machine** is `localhost`, `127.0.0.1` or `::1` (with or without brackets, in any case). It
  is the set `OIDC_ISSUER` already had, not widened: `127.0.0.2` does not count.
- **What the installation declares** in `PLAINTEXT_NETWORKS` (new variable, empty by default,
  **proposal**: the issue said "a declared network" without saying how): comma-separated server names,
  IPs and ranges. Configuration; nothing hard-coded.
- **Decided only by the address text. Names are never resolved.** Resolution would depend on a name
  server and timing: today's answer might not hold tomorrow, and every startup would make a network
  lookup with a timeout. Therefore:
  - a server written as an IP matches only IP or range entries;
  - one written as a name matches only names: the exact entry, or a subdomain of it **at the edge of a
    label** (`bucket.minio.interno` matches `minio.interno`; `malminio.interno` and
    `minio.interno.ejemplo.test` do not). Subdomains matter because a store with `S3_URL_STYLE=virtual`
    connects to `<contenedor>.<servidor>`;
  - an IPv6 written as a mapped IPv4 (`::ffff:10.0.0.5`) is treated as that IPv4.
- **Declaring a name is a claim.** Writing `minio.interno` in `PLAINTEXT_NETWORKS` asserts that the
  network routes that name somewhere trusted. If DNS pointed it elsewhere, traffic would leave in
  cleartext, and the app cannot know without resolving. That is the assumption (below). `0.0.0.0/0`
  opens everything, as it says.

### 2. `S3_ENDPOINT`

`http://` is only accepted to one's own machine or a `PLAINTEXT_NETWORKS` server; `https://` to any. It
is checked in `loadConfig` (`dependencyProblems`), since it depends on another variable, and applies
even when `FILES_DRIVER` is not `s3`: a written address is not left half-checked.

- **An installation currently starting with `http://` to another machine stops starting**
  (`config_invalid`). The message names `S3_ENDPOINT`, the server and the two ways out: use `https://`
  or declare it. Upgraders learn from that message, the upgrade note in `docs/installation.md` ([How
each connection travels](../installation.md#how-each-connection-travels)) and from this ADR. There is
  no real client installation (internal log), and the server-mode compose sets `FILES_DRIVER=disk`: it
  passes no `S3_*`.
- **The message names the server, not the address.** An address may carry a user and password.

### 3. `DATABASE_URL` in serverless mode

The app does not start unless the database connection is **encrypted and verified**, except when the
database is on one's own machine (Unix socket included) or a `PLAINTEXT_NETWORKS` server.

- **Where it lives.** It cannot live in `config.ts`: `core` imports nothing (no `pg`) and `loadConfig`
  receives an object, while the driver also reads `process.env` (`PGSSLMODE`, `PGHOST`). It lives in
  `packages/db/src/transport.ts` (`assertDatabaseTransport`), and `instrumentation-node.ts` calls it on
  serverless right after `loadConfig`, before comparing migrations. It throws the same `config_invalid`
  (`configInvalidError`, also used by `loadConfig`): startup reports it identically wherever it comes
  from.
- **It inspects what the driver uses, not a copy of its logic.** `client.ts` extracts `poolConfig`, what
  the pool hands the driver. The rule builds a `pg` `Client` with that configuration, **without
  connecting**, and reads the resolved `ssl` and `host` (`connectionParameters`): there `pg` has already
  merged `sslmode`, `ssl=true`, `PGSSLMODE`, `?host=`, `PGHOST` and `uselibpqcompat`. There is no
  keyword list of our own. `connectionParameters` is not in `@types/pg`; it is read with `Reflect.get`
  and narrowed, without `any`.
- **It judges the effect, not the keyword.** Three classes:
  - **without TLS** (`ssl` off): rejected;
  - **encrypted without verifying** (`rejectUnauthorized: false`: `sslmode=no-verify`, or `require` and
    `prefer` with `uselibpqcompat=true`): rejected, since a man in the middle can pose as the database
    and capture the password. Likewise `verify-ca` with `uselibpqcompat=true`: it checks the chain but
    not the server name;
  - **verified**: passes.
- **What is enough, with `pg` 8.23.1:** `require`, `prefer`, `verify-ca`, `verify-full`, `ssl=true` and
  `PGSSLMODE=...` leave `ssl` on and Node checks chain and name. And `pg` never falls back to plaintext:
  if it requests TLS and the server lacks it, the connection fails (it is checked in
  `transport.test.ts`).
- **The guides recommend `sslmode=verify-full`, not `require`.** `pg-connection-string` warns that its
  next major version (pg 9) moves `prefer`, `require` and `verify-ca` to libpq semantics, which encrypt
  without verifying. Since the rule judges effect, after that change it would reject installations using
  `require`; `verify-full` ones keep working. The examples (`deploy/serverless/serverless.env.example`),
  `docs/deployment/serverless.md` and `docs/installation.md` say so, and a test requires it. **When the
  driver changes, `transport.test.ts`'s table of forms goes red** and each form's meaning must be
  re-examined.
- **Rejected, not warned.** Nobody reads a warning in the log of a function born per request, and the
  app already refuses to start for SMTP `none` with a user and for OIDC over `http://`. Rejecting
  strands nobody: a local or declared database stays exempt. That exemption also lets the serverless
  walkthroughs run (Postgres on `localhost` without TLS).
- **The host is the driver's.** A `?host=` or `PGHOST` overrides the URL's; what counts is where the
  connection actually goes. A URL saying `localhost` with `?host=otra.maquina` is rejected.
- **No message contains the URL**, which carries the password. Messages name the variable, the server
  and what is missing. A URL the driver cannot read (a nonexistent `sslmode`, a missing certificate) is
  rejected without copying the driver error, which names paths. There is a test with a password in the
  URL.

### 4. Server mode's internal leg: stays on HTTP, and why that suffices

The scheduler calls `proxy:8080` and the proxy balances across the `app:3000` instances over the compose
internal network. **It stays on HTTP.**

- **The attacker that matters** is a compromised container on that network. With `TICK_SECRET` it can
  call the task entry point (run scheduled tasks); it reads no data, opens no sessions and changes
  nothing the app could not already change. The call does not leave either: the public site answers 404
  to `/api/internal/*`, and `:8080` is not published.
- **Encrypting only that leg closes nothing.** The same network already carries proxy→app (all users'
  traffic, after Caddy terminates TLS), app→database and app→Redis, all in cleartext. Real encryption
  would need TLS in the app, which Next's `standalone` output cannot serve without another proxy in
  front. A Caddy-issued CA would cover one half of the leg and leave the other.
- **What does close the real gap.** Docker grants each container `NET_RAW`, with which a compromised one
  can sniff or impersonate others on the bridge (ARP). The compose drops `NET_RAW` from **every**
  service (`cap_drop: [NET_RAW]`): none uses raw sockets. `deploy/network.test.mjs` requires every
  service to declare it, only the proxy to publish ports, 8080 not among them, and no `overlay` network
  or `network_mode`. Checked by bringing up the compose with its healthchecks (F1 log).
- **Why it suffices.** On a single machine, traffic crosses a local kernel bridge and never leaves;
  without `NET_RAW` no container can read or forge it. Anyone controlling the machine or a container
  holding `TICK_SECRET` (app, scheduler) has the secret without sniffing anything.
- **When it stops sufficing.** If app, database or scheduler move to separate machines or a network
  shared with third parties: traffic then crosses a network not the installation's, and needs TLS. Not a
  supported path today (the compose is single-machine), and the test rejects an `overlay` network so
  anyone trying has to change it deliberately.

### 5. The app's database asks for TLS in both modes

**Proposal chosen by the coordination, pending team review.**

Point 3's rule no longer looks at `RUN_MODE`: if `DATABASE_URL` points to another machine not in
`PLAINTEXT_NETWORKS`, the connection is encrypted and verified or the app does not start.

- **The compose database** is named `db` and goes unencrypted over the internal network (point 4). The
  compose declares it itself, in `app` and in `migrate`:
  `PLAINTEXT_NETWORKS: db,${PLAINTEXT_NETWORKS:-}`. The installation's `.env` entries are appended and
  cannot remove it. `install.sh` users notice no change.
- **Who is affected:** those running the image in server mode on their own against a database on another
  machine without TLS. No client installations exist (internal log). The startup warning states what
  happens and the two ways out: `?sslmode=verify-full`, or declare the server if the network is yours.
- **Discarded:** leaving it (the password travels in cleartext unnoticed), or only warning in the log
  (same reason as point 3).

### 6. No startup with certificate checks disabled

**Proposal chosen by the coordination, pending team review.**

`NODE_TLS_REJECT_UNAUTHORIZED=0` makes Node accept any certificate on **every** connection in the
process: the database rule read `verified` (`pg` asks to verify) and the password reached a man in the
middle. Now `loadConfig` rejects it (`disabledTlsProblems`), and so do the commands connecting to the
database.

- **It cannot be judged per connection:** the variable also disables checks for the file store, Redis,
  email, identity provider and connectors. So it is rejected outright, in both modes, even with a local
  database.
- **The way out** with a private CA is `NODE_EXTRA_CA_CERTS`, pointing to the certificate file. The
  warning says so.
- **Installations setting it today stop starting.** No deployment file in the repo sets it.

### 7. The commands that connect check the same

`db:migrate` (`ops/migrate.mjs`) and `reset-link` read `readDatabaseCommandConfig`
(`packages/db/src/transport.ts`) before opening the connection: address, encryption and certificates.
`db:migrate` matters most: it uses the schema-changing password, and on serverless runs from the
publisher's machine, with the direct URL. The guide requires `?sslmode=verify-full` there too. The
repo's other connecting scripts (tests, seeding) are not part of an installation and do not change.

### 8. `install.sh` consults the new version before stopping the old one

Before, upgrading stopped the app and only then did the new version report invalid configuration: a new
startup rule (like those above) left the installation down.

- `install.sh` builds the new version with another tag (`mixto:check`) and runs in it
  `node ops/check-config.mjs`, with the variables the compose gives `app`. On failure it touches
  nothing: the app keeps running on the old image.
- The startup rules live in a single place, `apps/web/src/server/startup-config.ts`
  (`checkStartupConfig`), used by both startup and the command. **A new configuration-dependent startup
  rule goes there**, or the installer will not see it.
- **What it does not check:** anything requiring a connection (database responding, migrations matching,
  Redis or store present). Those still fail after stopping the app, with the backup already taken
  (`docs/deployment/restore.md`).
- The version built for checking and the one started come from the same code, and the second reuses the
  build.

## What is assumed, and what happens if it fails

- **That a `PLAINTEXT_NETWORKS` name leads somewhere trusted.** If DNS points it outside, traffic there
  goes out in cleartext. No data is lost or corrupted: it is exposure of data in transit, which the
  installation accepted by declaring it. The app cannot check without resolving, which it deliberately
  does not do (above).
- **That `pg` reads `ssl` and `host` the same when connecting as when constructing the client.** Built
  with the same `poolConfig` and environment. If `pg` changed a form's meaning, `transport.test.ts`'s
  table goes red and, meanwhile, it fails safe: unrecognized forms are treated as encrypted without
  verification and rejected.
- **That one check, at function start, is enough.** A `PGSSLMODE` changing in a live function is not
  rechecked; a function's environment does not change during its life.
- **That the rule reads the connecting process's environment.** It does: it runs in
  `instrumentation-node.ts`, the process that opens the pool.
- **That `db`, inside the compose, is the compose database.** Docker's internal network resolves the
  name and the compose builds the URL. Declaring `db` also applies to other addresses checked against
  `PLAINTEXT_NETWORKS` (store, Redis, OIDC): it only reaches a server named `db` or ending in `.db`, not
  a public domain.

## Costs

Constructing a `Client` without connecting and reading two fields, once per instance. No network. When
upgrading in server mode, `install.sh` builds the new version before stopping the app (taking as long as
the build, with the app running) and leaves the `mixto:check` image on disk.

## How it is tested

- `packages/core/src/plaintext-hosts.test.ts`: one's own machine, IPv4 and IPv6 ranges, the label
  boundary (`bucket.minio.interno` yes, `malminio.interno` no), names not matching ranges nor IPs
  matching names.
- `packages/core/src/config-plaintext.test.ts`: `S3_ENDPOINT` with `http://` to one's own machine,
  another machine, a declared name, an IP or a range; that the message carries neither the URL's user
  nor password; that `OIDC_ISSUER` behaves as before.
- `packages/db/src/transport.test.ts`: the **table of forms** (each `sslmode`, `ssl=true`, `ssl=0`,
  `uselibpqcompat`, `PGSSLMODE`, `?host=`, `PGHOST`, socket) against the expected class; that no message
  carries the password, user, URL or certificate path; that `createDatabase` and the rule use the same
  configuration; and, against a real database without TLS, that `pg` does not fall back to plaintext.
- `apps/web/src/instrumentation-node.test.ts`: serverless startup with an external database without TLS,
  unverified, encrypted and verified, local and declared; with the store over `http://`; the same in
  server mode; and with `NODE_TLS_REJECT_UNAUTHORIZED=0`.
- `apps/web/src/deploy-config.test.ts`: the serverless example requests `verify-full` and passes the
  rule, and the compose declares `db` in `app` and `migrate`.
- `apps/web/src/ops/check-config.test.ts` and `deploy/install.test.mjs`: the command reports what is
  invalid without repeating the password, and on failure `install.sh` neither stops nor changes
  anything.
- `deploy/network.test.mjs`: `cap_drop: [NET_RAW]` on every service, and the compose's ports.

## For the tasks that follow

- Anyone adding an outbound connection to an installation-configured address (`REDIS_URL`, an email
  service, another file store) asks `allowsPlaintext` about the server, rather than writing their own
  "local hosts" list.
- A variable declaring networks or servers is listed in `docs/security/key-inventory.md` (section
  [Configuration variables that are not
secret](../security/key-inventory.md#configuration-variables-that-are-not-secret)), or
  `config-secrets.test.ts` goes red.
- A new command connecting to the database reads `readDatabaseCommandConfig` (point 7).
- If a compose service needs `NET_RAW`, `cap_drop` is removed from that service only and
  `deploy/network.test.mjs` lists it as an exception, with its reason.
- If the compose spans more than one machine, the internal leg needs TLS between them (point 4): this
  ADR no longer holds there.

## Note of 24-Nov-2026

`REDIS_URL` was left uncovered here (only its format was validated): a `redis://` URL to another machine
started. [ADR 0131](0131-unencrypted-redis-only-where-declared.md) fixes it: it goes through
`allowsPlaintext` and `PLAINTEXT_NETWORKS`, like the file store. Where this ADR advises that Redis "uses
`rediss://` if it is on another machine", it is now a startup rule.
