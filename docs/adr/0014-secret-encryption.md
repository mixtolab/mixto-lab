# 0014. Secret encryption with key rotation

Phase and task: F0 · 11

Date: 2026-11-17. Status: accepted. Task 11 of F0. Anything marked as a proposal was not requested.

Numbers 0012 and 0013 are left free for the tasks being built in parallel.

## Decision

- **What it is.** A box (`createSecretBox` in `@mixto/core`, file `secrets.ts`) that seals a secret and
  opens it again. The sealed text is saved in the database; someone who reads the database or a backup
  cannot read the secret. The app uses a single box for everything it saves (`getSecretBox` in
  `apps/web/src/server/secrets.ts`).
- **Algorithm.** AES-256-GCM, as the plan sets, with a random 96-bit number for each seal and a 128-bit
  authenticity tag. It uses the cryptography built into the runtime (Web Crypto), with no external
  library.
- **Master key in the configuration.** `MASTER_KEY` is mandatory and has the form `identificador:llave`,
  with a random 32-byte key in base64 (`openssl rand -base64 32`). The app does not start without it,
  with a key of another size, with a placeholder from the examples, or if it equals `AUTH_SECRET` or
  `TICK_SECRET`. The message names the variable, never the key.
- **The identifier travels in the sealed text.** That way it is known which key sealed each item, and
  the current and previous keys can coexist.
- **Format.** `mxs1.<llave>.<número>.<datos>`, with the number and the data in base64url. It is text: it
  fits in any column. The format is fixed; a test opens a saved sealed text and fails if someone changes
  it. A new format would carry a different prefix, and the app would have to keep opening this one.
- **A tampered text is rejected.** Changing a single bit, trimming it or lengthening it stops it from
  opening. Errors give the reason (`secretErrorReason`): `malformed`, `unknown_key` or `rejected`. No
  error or log line carries the secret, the sealed text or the key.

- **What is opened is exactly what was sealed.** A secret that begins with the byte order mark comes
  back with it. A text with a lone surrogate is not sealed, because it cannot be saved without changing
  it; nor is such a context accepted, because two different contexts could end up identical (review of
  the task).
- **The master key is compared with the other secrets however it is written** in base64: standard or
  URL-safe, with or without padding (review of the task).

## Proposals (they were not asked for)

- **Each seal is tied to a context.** The caller states what it is and whose it is (for example
  `workspace/<id>/connection/<id>/password`) and must give the same context to open it. Without this,
  someone who can write to the database could copy the sealed password of someone else's connection into
  a connection of their own, pointed at their own server, and the app would hand it to them decrypted.
  With the context, the copied text does not open.
- **A key for each use is derived from the master key** (HKDF-SHA256). The master key never encrypts
  directly, and what is sealed for one use does not open in another. Today the master key has one use:
  what is saved in the database. The intermediate data of provider sign-in (ADR 0015) use the same box
  with a different key, derived from `AUTH_SECRET`.
- **`MASTER_KEY_READ_ONLY`: keys that only open.** A comma-separated list in the same format. It makes
  it possible to rotate without stopping the app (see below).
- **`MASTER_KEY` is mandatory from F0**, even though no table stores secrets yet. That way no
  installation reaches F1 without a key, and backup and restore (tasks 14 and 19) already take it into
  account.

## How to rotate

1. Generate a new key with a new identifier (for example `k2`).
2. With a single instance: set `MASTER_KEY=k2:...` and `MASTER_KEY_READ_ONLY=k1:...`, and restart. With
   several instances, first add `k2` to `MASTER_KEY_READ_ONLY` in all of them, and only then move it to
   `MASTER_KEY`: that way no instance finds something sealed with a key it does not know.
3. From that moment everything new is sealed with `k2`, and what was sealed before still opens.
4. Reseal what is saved: for each value, `box.isCurrent(valor)` says whether it is pending and
   `box.reseal(valor, contexto)` moves it to the current key. Resealing does not repair a tampered text
   or change its context: if it does not open, it fails. Since F1 (ADR 0024) connection secrets are
   resealed automatically by each call to the task entry point, 200 at a time, and the log records
   `secrets.resealed`.
5. When nothing is left with `k1`, remove it from `MASTER_KEY_READ_ONLY`. If something was left, the
   error on opening it says which key is missing.

## What it costs

- **Losing the key means losing everything encrypted with it.** There is no way to recover it. Keep the
  key separate from the server and from the database backup (task 19, and S5 in the security line).
- **The length of the secret shows.** The sealed text is as long as the secret plus a fixed overhead. It
  is not padded.
- **Sealing and opening are asynchronous** (they return a promise), because the runtime's cryptography
  works that way. In return, the same code runs in any environment, without depending on a Node-specific
  module.
- With random 96-bit numbers, a single key should not seal more than about four billion values. For an
  installation's configuration that is more than enough.

## Left open

- **The pass that reseals everything** arrives with the first table that stores secrets (F1,
  connections). The security task that rotates without stopping the app and records it in the audit uses
  `isCurrent` and `reseal`.
- **Deployments** (tasks 14 and 15) have to generate `MASTER_KEY` at install time and say where its
  backup copy is kept.

## For the tasks that follow

From `@mixto/core`: `createSecretBox({ keyring, purpose })`, `secretKeyringFrom`,
`readSecretKeyring`, `secretErrorReason`, `isSealedSecret`. The box offers `seal`, `open`,
`keyIdOf`, `isCurrent`, `reseal` and `currentKeyId`.

In the app: `getSecretBox()` of `apps/web/src/server/secrets.ts`. The context of each secret is built
from data that never change (identifiers, never names): if it changes, the secret does not open.
