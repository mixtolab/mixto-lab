# 0131. Unencrypted Redis only where declared

Phase and task: F1

Date: 2026-11-24. Status: in main, not reviewed. Fix (N2, maintenance), arising from serious finding 1
of boundary F1-5 (the internal log, section 2); it closes point SC-07, which [ADR
0120](0120-tls-on-the-installation-connections.md) left open for Redis. It touches no path in
`docs/templates/sensitive-routes.md`. Anything marked as a proposal was not requested.

## What was happening

ADR 0120 said `PLAINTEXT_NETWORKS` alone decides what travels unencrypted, and applied it to the S3
store and the serverless database. `REDIS_URL` was left out: `config.ts` only validated its shape, so an
installation with `CACHE_DRIVER=redis` and `redis://:clave@redis.otra-maquina.ejemplo.test:6379` started
without warning, in both server and serverless modes. The Redis password and cached query results
travelled in the clear. With `S3_ENDPOINT=http://…` in the same environment, however, the app refused to
start.

## Decision

1. **`REDIS_URL` follows the store's rule.** With `CACHE_DRIVER=redis`, a `redis://` address to a server
   other than this machine (`localhost`, `127.0.0.1`, `::1`) and not covered by `PLAINTEXT_NETWORKS`
   stops startup with `config_invalid`:
   `REDIS_URL uses redis:// to <servidor>, which is not this machine or a server in PLAINTEXT_NETWORKS: use rediss://, or add the server to PLAINTEXT_NETWORKS`.
   Same in server and serverless modes. `rediss://` is unchanged. `allowsPlaintext`
   (`plaintext-hosts.ts`) decides from the address text; no name is resolved.
2. **The message names the server, never the address, the password or the user.**
3. **Only with `CACHE_DRIVER=redis`.** With another cache the address is unused and nothing travels;
   startup is not stopped over an unread variable. (`REDIS_URL`'s shape is always validated, as before.)
4. **The compose Redis is declared, not guessed.** The compose passes `PLAINTEXT_NETWORKS` to the app
   (`${PLAINTEXT_NETWORKS:-}`, empty by default) and the guide (`docs/deployment/server.md`) says to set
   `PLAINTEXT_NETWORKS=redis` next to `REDIS_URL`. If forgotten, the app does not start and the message
   above says what to do. Having the compose set it automatically was rejected: the declaration would no
   longer be the installer's, and a `REDIS_URL` to another machine named `redis` would pass with nobody
   deciding it. `install.sh` is untouched (another change owns it).
5. **Existing `redis`-profile users upgrading** add `PLAINTEXT_NETWORKS=redis` to their `.env` before
   rerunning `./install.sh`. Otherwise the new version does not start and says so; nothing is lost or
   corrupted (it is a cache).

## What is assumed

- That `PLAINTEXT_NETWORKS` is well formed, as already assumed for the store. A malformed list is
  reported by general validation.
- That declaring a name (`redis`) also declares its subdomains, as for the store. If that fails (a
  declared name pointing to another machine on the network), the connection travels in the clear where
  the installation said it could: declared, not accidental.
- That the cache adapter (`packages/platform/src/cache/redis.ts`) receives configuration already passed
  through `loadConfig`. It does not repeat the rule: `core` is the single configuration entry point.

## What was tested

- `packages/core/src/config-redis-plaintext.test.ts`: the issue's reproduction in both modes (red on the
  old code, 8 of 17 tests); `redis://` to the local machine and to a declared name and range; declaring
  one network does not open another (label edge, IP vs name); `rediss://` to anywhere; the message
  carries no password, user or address; other caches do not stop startup.
- `apps/web/src/instrumentation-node.test.ts`: real startup refuses, in both modes, and does not write
  the password. `apps/web/src/deploy-config.test.ts`: following the guide, the compose Redis starts;
  without it, it stops with the message; and the guide contains the line.
- Tests that already pointed `redis://` at another machine now declare it (`config.test.ts`,
  `connector-installation.test.ts`, `instrumentation-node.test.ts`, `deploy-config.test.ts`).

## For the tasks that follow

- Every new `REDIS_URL` (example, compose, walkthrough) using `redis://` to another machine needs its
  `PLAINTEXT_NETWORKS`, or `rediss://`.
- If the compose spans multiple machines, Redis leaves the internal network: switch to `rediss://`;
  `PLAINTEXT_NETWORKS` does not cover it.
- `docs/installation.md` ([Caching in Redis](../installation.md#caching-in-redis-optional) and [How each
connection travels](../installation.md#how-each-connection-travels)) matches this decision; its text
  goes in the PR because another change had the file open.
