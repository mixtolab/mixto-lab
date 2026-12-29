# 0120. TLS on the installation's connections

Date: 2026-11-23. Status: accepted, reviewed (boundary F1-5). Fix (N3, boundary F1-5), which
comes from the security control list (SC-07, the internal log). It touches
no path of `docs/templates/sensitive-routes.md`. What is marked as a proposal was not asked for.

**27-Dec-2026:** points 5 to 8 close what had been left open. Point 5 this ADR
had left for the team: today it goes as a **proposal chosen by the coordination, pending the team
seeing it**. The same for point 6.

## What was happening

The app protects the transport of OIDC (https, or http only towards its own machine), of email
(`starttls` or `tls`), of the Postgres connector (`verify-full` from the factory) and of the API connector
(`https://` from the factory). Three gaps remained:

1. `S3_ENDPOINT` accepted `http://` towards any server: the signatures and the result and
   upload files could travel unencrypted over an outside network.
2. `DATABASE_URL` without TLS in `RUN_MODE=serverless`, where the database is an external service: the app
   started without warning and the database user's password traveled in the clear.
3. The internal stretch of server mode: the scheduler calls `http://proxy:8080/api/internal/tick`
   with `TICK_SECRET`, and the proxy forwards to `app:3000`, all over HTTP inside the Docker network.

## Decision

### 1. A single answer to "who do I accept talking to without encryption?"

`packages/core/src/plaintext-hosts.ts` (`allowsPlaintext`) is the only one that decides. `OIDC_ISSUER`,
`S3_ENDPOINT` and the database on serverless use it; there are no three copies that could drift apart.

- **One's own machine** is `localhost`, `127.0.0.1` or `::1` (with or without brackets, in any
  case). It is the same set `OIDC_ISSUER` had, without widening it: `127.0.0.2` does not count.
- **What the installation declares**, in `PLAINTEXT_NETWORKS` (new variable, empty from the factory,
  **proposal**: the issue said "a declared network" without saying how): server names, IPs and
  ranges, separated by commas. It is configuration; nothing is fixed in the code.
- **It is decided only by the text of the address. A name is never resolved.** A resolution
  would depend on a name server and on when it is asked: today's answer would not hold
  tomorrow, and each startup would make a network query with a deadline. That is why:
  - a server written as an IP matches only entries that are IPs or ranges;
  - one written as a name matches only names: the exact entry, or a subdomain of it
    **at the edge of a label** (`bucket.minio.interno` matches `minio.interno`;
    `malminio.interno` and `minio.interno.ejemplo.test` do not). Subdomains matter because the
    store with `S3_URL_STYLE=virtual` connects to `<contenedor>.<servidor>`;
  - an IPv6 written as a mapped IPv4 (`::ffff:10.0.0.5`) is taken as that IPv4.
- **Declaring a name is asserting something.** Whoever writes `minio.interno` in `PLAINTEXT_NETWORKS` says
  that their network takes that name to a trusted place. If their DNS pointed it elsewhere, what
  travels would go out in the clear, and the app cannot know it without resolving. That is what is assumed (below).
  `0.0.0.0/0` opens everything, and that is what it says.

### 2. `S3_ENDPOINT`

With `http://` it is only accepted towards one's own machine or a server of `PLAINTEXT_NETWORKS`. With
`https://`, towards any. It is looked at inside `loadConfig` (`dependencyProblems`), because it depends
on another variable, and it holds even if `FILES_DRIVER` is not `s3`: a written address is not left
halfway.

- **An installation that today starts with `http://` towards another machine stops starting**
  (`config_invalid`). The message names `S3_ENDPOINT`, the server and the two ways out: use
  `https://` or declare it. Whoever upgrades learns it from that message, from the note on upgrading of
  `docs/installation.md` ([How each connection travels](../installation.md#how-each-connection-travels)) and from this ADR. There is no real installation
  at a client (the internal log), and the server mode compose fixes `FILES_DRIVER=disk`: it passes no
  `S3_*`.
- **The message names the server, not the address.** An address can bring a user and a password.

### 3. `DATABASE_URL` in serverless mode

The app does not start if the connection to the database is not **encrypted and verified**, unless the database is
on one's own machine (a Unix socket too) or on a server of `PLAINTEXT_NETWORKS`.

- **Where it lives.** It does not fit in `config.ts`: `core` imports nobody (it has no `pg`) and `loadConfig`
  receives an object, while the driver also reads `process.env` (`PGSSLMODE`, `PGHOST`). It goes in
  `packages/db/src/transport.ts` (`assertDatabaseTransport`), and `instrumentation-node.ts` calls it
  on serverless right after `loadConfig`, before comparing the migrations. It throws the same
  `config_invalid` (`configInvalidError`, which `loadConfig` also uses): startup writes it
  the same wherever it comes from.
- **It looks at the same thing the driver uses, not at a copy of its logic.** `client.ts` extracts
  `poolConfig`, what the pool hands to the driver. The rule builds a `pg` `Client` with that
  same configuration, **without connecting**, and reads from it the `ssl` and `host` already resolved
  (`connectionParameters`): there `pg` has already joined `sslmode`, `ssl=true`, `PGSSLMODE`, `?host=`,
  `PGHOST` and `uselibpqcompat`. There is no word list of one's own. `connectionParameters` is not
  in the types of `@types/pg`; it is read with `Reflect.get` and narrowed, without `any`.
- **It judges the effect, not the word.** Three classes:
  - **without TLS** (`ssl` off): rejected;
  - **encrypted without verifying** (`rejectUnauthorized: false`: `sslmode=no-verify`, or `require` and
    `prefer` with `uselibpqcompat=true`): rejected, because anyone in the middle can pose
    as the database and keep the password. Also `verify-ca` with `uselibpqcompat=true`: it checks the
    chain, but not the server's name;
  - **verified**: passes.
- **What is enough, with `pg` 8.23.1:** `require`, `prefer`, `verify-ca`, `verify-full`, `ssl=true` and
  `PGSSLMODE=...` leave `ssl` on and Node checks the chain and the name. And `pg` does not fall back to
  plain text: if it asks for TLS and the server does not have it, the connection fails (it is checked in
  `transport.test.ts`).
- **The guides recommend `sslmode=verify-full`, not `require`.** `pg-connection-string` warns that in
  its next major version (pg 9) `prefer`, `require` and `verify-ca` move to libpq semantics,
  which encrypts without verifying. Since the rule looks at the effect, with that change it would reject installations
  that use `require`; with `verify-full` they do not break. The examples
  (`deploy/serverless/serverless.env.example`), `docs/deployment/serverless.md` and
  `docs/installation.md` say so, and a test requires it. **The day the driver changes, the table
  of forms of `transport.test.ts` goes red** and one has to look at what each one means.
- **It is rejected, not warned.** A warning in the log of a function that is born per request is read
  by nobody, and it is what the app already does with SMTP `none` plus a user and with OIDC over `http://`: not
  starting. Rejecting leaves nobody without a way out: the database on one's own machine or declared stays
  exempt. That exemption is also what lets the serverless walks run (Postgres on
  `localhost` without TLS).
- **The host is the driver's.** A `?host=` or a `PGHOST` override the address's; what
  counts is where the connection will go. An address that says `localhost` but carries
  `?host=otra.maquina` is rejected.
- **No message carries the address.** It carries the password. It names the variable, the server and what is missing.
  An address the driver cannot read (a nonexistent `sslmode`, a certificate that is not
  there) is rejected without copying the driver's error, which names paths. There is a test with a password in
  the address.

### 4. The internal stretch of server mode: it stays on HTTP, and why that is enough

The scheduler calls `proxy:8080` and the proxy shares out among the instances of `app:3000`, over the
compose's internal network. **It stays on HTTP.**

- **The attacker that matters** is a compromised container on that network. With `TICK_SECRET` they can
  call the task entry point (run the scheduled tasks); they read no data, open no
  sessions and change nothing the app itself could not already change. That call does not go out to
  the outside either: the public site answers 404 to `/api/internal/*`, and `:8080` is not published.
- **Encrypting only that stretch closes nothing.** Over the same network proxy→app (all people's
  traffic, after Caddy ends TLS), app→database and app→Redis already travel, all in the clear. Encrypting
  for real would require TLS in the app, which Next's `standalone` output does not serve without another proxy
  in front. A Caddy authority of its own would cover one half of the stretch and leave the other.
- **What does close the real gap.** Docker leaves each container the `NET_RAW` capability, and with
  it a compromised one can listen to or impersonate the others on the bridge (ARP). The compose
  takes `NET_RAW` away from **every** service (`cap_drop: [NET_RAW]`): none uses raw sockets.
  `deploy/network.test.mjs` requires each service to declare it, only the proxy to publish ports,
  8080 not to be one of them and no `overlay` network or `network_mode`. It was checked by
  bringing up the compose with its healthchecks (F1 log).
- **Why it is enough.** While everything runs on a single machine, the traffic goes over a local bridge of the
  kernel and does not leave it; and without `NET_RAW`, no container can read it or forge it. Whoever
  already has control of the machine or of a container that holds `TICK_SECRET` (the app, the
  scheduler) has the secret without listening to anything.
- **When it stops being enough.** If the app, the database or the scheduler move to different machines, or to a
  network shared with third parties: there the traffic crosses a network that is not the installation's and
  TLS between them is needed. Today it is not a supported path (the compose is of one machine), and the test
  rejects an `overlay` network so that whoever tries changes it on purpose.

### 5. The app's database asks for TLS in both modes

**Proposal chosen by the coordination, pending the team seeing it.**

The rule of point 3 no longer looks at `RUN_MODE`: if `DATABASE_URL` goes to a machine that is not this one and
is not in `PLAINTEXT_NETWORKS`, the connection goes encrypted and verified or the app does not start.

- **The compose's database** is called `db` and goes unencrypted over the internal network (point 4). The compose
  declares it itself, in `app` and in `migrate`: `PLAINTEXT_NETWORKS: db,${PLAINTEXT_NETWORKS:-}`. What
  the installation puts in `.env` is added and cannot remove it. Whoever installs with `install.sh`
  does not notice the change.
- **For whom it does change:** whoever runs the image in server mode, on their own, against a database
  on another machine without TLS. There is no installation at clients (the internal log). The startup
  warning says what is happening and the two ways out: `?sslmode=verify-full`, or declare the server if that
  network is one's own.
- **What was discarded:** leaving it as it was (the password travels in the clear without anyone knowing), or
  only warning in the log (the same reason as point 3).

### 6. With certificates turned off, it does not start

**Proposal chosen by the coordination, pending the team seeing it.**

`NODE_TLS_REJECT_UNAUTHORIZED=0` makes Node accept any certificate on **every** connection
of the process: the database rule read `verified` (`pg` asks to verify) and the password reached whoever
put themselves in the middle. Now `loadConfig` rejects it (`disabledTlsProblems`), and with it the commands
that connect to the database.

- **It cannot be judged per connection:** the variable also turns off the file store, Redis, email, the
  identity provider and the connectors. That is why it is rejected entirely, in both modes, also with
  the database on one's own machine.
- **The way out** for whoever has an authority of their own is `NODE_EXTRA_CA_CERTS`, with the certificate
  file. The warning says so.
- **Whoever has it set today stops starting.** No deployment file of the repo sets it.

### 7. The commands that connect check the same

`db:migrate` (`ops/migrate.mjs`) and `reset-link` read `readDatabaseCommandConfig`
(`packages/db/src/transport.ts`) before opening the connection: address, encryption and certificates.
`db:migrate` is the one that matters most: it uses the password that can change the schema, and on serverless it is
run from the machine of whoever publishes, with the direct address. The guide asks there too for
`?sslmode=verify-full`. The other scripts of the repo that connect (tests and seeding) are not part
of an installation and do not change.

### 8. `install.sh` asks the new version before stopping the previous one

Before, on upgrading, the app was stopped and only then did the new version say that its configuration was not
valid: a new startup rule (like those above) left the installation down.

- `install.sh` builds the new version with another tag (`mixto:check`) and runs in it
  `node ops/check-config.mjs`, with the variables the compose gives `app`. If it goes wrong, it touches
  nothing: the app keeps running with the previous image.
- The startup rules live in a single place, `apps/web/src/server/startup-config.ts`
  (`checkStartupConfig`), used by startup and by the command. **A new startup rule that
  depends on the configuration is added there**, or the installer does not see it.
- **What it does not look at:** nothing that asks to connect (that the database answers, that the migrations fit,
  that Redis or the store are there). That still fails after stopping the app, with the backup already
  made (`docs/deployment/restore.md`).
- The version built to ask and the one started come from the same code, and the second one
  reuses what was already built.

## What is assumed, and what happens if it fails

- **That a name declared in `PLAINTEXT_NETWORKS` leads to a trusted place.** If its DNS
  points it outside, what travels through that address goes out in the clear. No data is lost or
  corrupted: it is an exposure of what travels, which the installation accepted when declaring it. The app cannot
  check it without resolving, and resolving is precisely what it does not do (above).
- **That `pg` reads `ssl` and `host` the same when connecting as when building the client.** It is built with
  the same `poolConfig` and the same environment. If `pg` changed the meaning of a form, the table
  of `transport.test.ts` goes red and, meanwhile, it fails on the safe side: what is not recognized is
  treated as encrypted without verifying and rejected.
- **That it is checked once, when the function is born.** A `PGSSLMODE` that changes in a live function
  is not looked at again; a function's environment does not change while it lives.
- **That the environment the rule reads is that of the process that will connect.** It is: it runs in
  `instrumentation-node.ts`, the same process that opens the pool.
- **That `db`, inside the compose, is the compose's database.** The name is resolved by Docker's internal
  network and the compose builds the address. Declaring `db` also counts for the other addresses that
  look at `PLAINTEXT_NETWORKS` (store, Redis, OIDC): it only reaches a server called `db` or
  ending in `.db`, which is not a public domain.

## What it costs

Building a `Client` without connecting and reading two fields, once per instance. It opens no network. On
upgrading in server mode, `install.sh` builds the new version before stopping the app (it takes what
building it takes, with the app running) and the `mixto:check` image is left on disk.

## How it is tested

- `packages/core/src/plaintext-hosts.test.ts`: one's own machine, IPv4 and IPv6 ranges, the edge
  of the label (`bucket.minio.interno` yes, `malminio.interno` no), that a name does not match a
  range nor an IP a name.
- `packages/core/src/config-plaintext.test.ts`: `S3_ENDPOINT` with `http://` towards one's own machine,
  another machine, a declared name, an IP or a range; that the message does not carry the user or the
  password of the address; that `OIDC_ISSUER` stays the same.
- `packages/db/src/transport.test.ts`: the **table of forms** (each `sslmode`, `ssl=true`, `ssl=0`,
  `uselibpqcompat`, `PGSSLMODE`, `?host=`, `PGHOST`, socket) against the expected class; that no
  message carries the password, the user, the address or the path of a certificate; that `createDatabase`
  and the rule look at the same configuration; and, against a real database without TLS, that `pg` does not fall back to
  plain text.
- `apps/web/src/instrumentation-node.test.ts`: serverless startup with the outside database without TLS,
  without verifying, encrypted and verified, local and declared; with the store over `http://`; in
  server mode the same; and with `NODE_TLS_REJECT_UNAUTHORIZED=0`.
- `apps/web/src/deploy-config.test.ts`: the serverless example asks for `verify-full` and passes the rule, and
  the compose declares `db` in `app` and in `migrate`.
- `apps/web/src/ops/check-config.test.ts` and `deploy/install.test.mjs`: the command says what is not
  valid without repeating the password, and if it fails, `install.sh` does not stop or change anything.
- `deploy/network.test.mjs`: `cap_drop: [NET_RAW]` on each service and the compose's ports.

## For the tasks that follow

- Whoever adds a new outgoing connection with an address that the installation sets
  (`REDIS_URL`, an email service, another file store) asks `allowsPlaintext` with the server, does not
  write their own list of "local hosts".
- A variable that declares networks or servers is named in `docs/security/key-inventory.md`
  (section [Configuration variables that are not secret](../security/key-inventory.md#configuration-variables-that-are-not-secret)), or `config-secrets.test.ts` goes red.
- A new command that connects to the database reads `readDatabaseCommandConfig` (point 7).
- If a service of the compose needs `NET_RAW`, the `cap_drop` is removed from that
  service only and the test of `deploy/network.test.mjs` names it as an exception, with its reason.
- If the compose moves to more than one machine, the internal stretch needs TLS between them (point 4):
  this ADR stops holding in that part.

## Note of 24-Nov-2026

`REDIS_URL` was left uncovered here (only its form was validated): a `redis://` address towards another
machine started. [ADR 0131](0131-unencrypted-redis-only-where-declared.md) fixes it:
it goes through `allowsPlaintext` and `PLAINTEXT_NETWORKS`, like the file store. Where this ADR says that Redis
"uses `rediss://` if it is on another machine" as advice, it is now a startup rule.
