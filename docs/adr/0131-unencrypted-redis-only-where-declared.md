# 0131. Unencrypted Redis only where declared

Date: 2026-11-24. Status: in main, not reviewed. Fix (N2, of maintenance), which comes out of serious one 1 of
boundary F1-5 (the internal log, section 2) and closes point SC-07, which
[ADR 0120](0120-tls-on-the-installation-connections.md) left open for Redis. It touches no path of
`docs/templates/sensitive-routes.md`. What is marked as a proposal was not asked for.

## What was happening

ADR 0120 said that `PLAINTEXT_NETWORKS` is the only thing that decides what travels unencrypted, and applied it
to the S3 store and to the serverless database. `REDIS_URL` was left out: `config.ts` only validated its shape,
so an installation with `CACHE_DRIVER=redis` and `redis://:clave@redis.otra-maquina.ejemplo.test:6379` started
without warning, in server mode and in serverless. The Redis password and the saved query results travelled in
the clear. With `S3_ENDPOINT=http://…` in the same environment, on the other hand, the app refused to start.

## Decision

1. **`REDIS_URL` goes through the same rule as the store.** With `CACHE_DRIVER=redis`, a `redis://` address to a
   server that is not this machine (`localhost`, `127.0.0.1`, `::1`) and is not covered by `PLAINTEXT_NETWORKS`
   stops startup with a `config_invalid`:
   `REDIS_URL uses redis:// to <servidor>, which is not this machine or a server in PLAINTEXT_NETWORKS: use
   rediss://, or add the server to PLAINTEXT_NETWORKS`. It holds the same in server mode and in serverless mode.
   `rediss://` does not change. It is decided by the text of the address with `allowsPlaintext`
   (`plaintext-hosts.ts`); no name is resolved.
2. **The message names the server, never the address, the password or the user.**
3. **Only with `CACHE_DRIVER=redis`.** With another cache the address is not used and nothing travels; a startup
   is not stopped because of a variable nobody reads. (The shape of `REDIS_URL` is always validated, as before.)
4. **The compose's Redis is declared, not guessed.** The compose passes `PLAINTEXT_NETWORKS` to the app
   (`${PLAINTEXT_NETWORKS:-}`, empty by default) and the guide (`docs/deployment/server.md`) asks to write
   `PLAINTEXT_NETWORKS=redis` next to `REDIS_URL`. If somebody forgets it, the app does not start and the
   message above says what to do. Having the compose set it by itself was discarded: the declaration would stop
   belonging to whoever installs, and a `REDIS_URL` to another machine written with the name `redis` would pass
   without anybody deciding it. `install.sh` is not touched (it belongs to another change).
5. **Whoever already uses the `redis` profile and updates** adds `PLAINTEXT_NETWORKS=redis` to their `.env`
   before running `./install.sh` again. Without that the new version does not start and says so; nothing is lost
   or corrupted (it is a cache).

## What is assumed

- That `PLAINTEXT_NETWORKS` is well written: it is what is already assumed of the store. A badly written list is
  named in the general validation.
- That declaring a name (`redis`) also declares its subdomains, as in the store. If the assumption fails (a
  declared name that points to another machine of the network), the connection travels in the clear to where the
  installation said it could: it is what was declared, not an accident.
- That the cache adapter (`packages/platform/src/cache/redis.ts`) receives a configuration that already went
  through `loadConfig`. It does not repeat the rule: `core` is the only door of the configuration.

## What was tested

- `packages/core/src/config-redis-plaintext.test.ts`: the reproduction of the issue in both modes (red with the
  code from before, 8 of 17 tests); `redis://` to the machine itself, to a declared name and range; that
  declaring a network does not open another (label edge, IP against name); `rediss://` to anywhere; that the
  message does not bring the password, the user or the address; and that with another cache it does not stop.
- `apps/web/src/instrumentation-node.test.ts`: the real startup refuses, in both modes, and does not write the
  password. `apps/web/src/deploy-config.test.ts`: with what the guide says the compose's Redis starts, without
  that it stops with the message, and the guide contains the line.
- The tests that already set a `redis://` to another machine now declare it (`config.test.ts`,
  `connector-installation.test.ts`, `instrumentation-node.test.ts`, `deploy-config.test.ts`).

## For the tasks that follow

- Every new `REDIS_URL` (an example, a compose, a walk) with `redis://` to another machine carries its
  `PLAINTEXT_NETWORKS`, or uses `rediss://`.
- If the compose moves to more than one machine, Redis stops being on the internal network: it moves to
  `rediss://` and `PLAINTEXT_NETWORKS` does not cover it.
- `docs/installation.md` ([Caching in Redis](../installation.md#caching-in-redis-optional) and
  [How each connection travels](../installation.md#how-each-connection-travels)) says the same as this decision;
  its text goes in the PR because another change had it open.
