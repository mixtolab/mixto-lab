# 0014. Secret encryption with key rotation

Date: 2026-11-17. Status: accepted. Task 11 of F0. What is marked as a proposal was not asked for.

Numbers 0012 and 0013 are left free for the tasks being built in parallel.

## Decision

- **What it is.** A box (`createSecretBox` in `@mixto/core`, file `secrets.ts`) that seals a
  secret and opens it again. The sealed text is saved in the database; whoever reads the database or a
  backup cannot read the secret. The app uses a single box for what is saved
  (`getSecretBox` in `apps/web/src/server/secrets.ts`).
- **Algorithm.** AES-256-GCM, the one the plan fixes, with a random 96-bit number for each
  seal and a 128-bit authenticity tag. The encryption the environment itself
  brings is used (Web Crypto), without an external library.
- **Master key in the configuration.** `MASTER_KEY` is mandatory and has the form
  `identificador:llave`, with a random 32-byte key in base64 (`openssl rand -base64 32`).
  The app does not start without it, or with a key of another size, or with an example filler, or
  if it is equal to `AUTH_SECRET` or `TICK_SECRET`. The notice names the variable, never the key.
- **The identifier travels in the sealed text.** That way it is known with which key each thing was sealed
  and today's and the previous ones can coexist.
- **Format.** `mxs1.<llave>.<número>.<datos>`, with the number and the data in base64url. It is
  text: it fits in any column. The format is fixed; a test opens a saved sealed text
  and fails if someone changes it. A new format would carry another prefix and the app
  would have to keep opening this one.
- **A tampered text is rejected.** Changing a single bit, trimming it or lengthening it makes it not
  open. Errors say the reason (`secretErrorReason`): `malformed`, `unknown_key` or
  `rejected`. No error or log line carries the secret, the sealed text or the key.

- **What is opened is exactly what was sealed.** A secret that begins with the byte
  order mark comes back with it. A text with half a loose character is not sealed, because it cannot
  be saved without changing it; nor is such a context accepted, because two different
  contexts would end up being the same (review of the task).
- **The master key is compared with the other secrets no matter how it is written** in
  base64: standard or for addresses, with or without padding (review of the task).

## Proposals (they were not asked for)

- **Each seal is tied to a context.** Whoever seals says what it is and whose it is (for example
  `workspace/<id>/connection/<id>/password`) and has to give the same on opening. Without this,
  someone who can write in the database could copy the sealed password of someone else's
  connection into a connection of theirs, pointed at a server of theirs, and the app would deliver it open to them.
  With the context, the copied text does not open.
- **From the master key a key per use is derived** (HKDF-SHA256). The master key never
  encrypts directly, and what is sealed for one use does not open in another. Today the master key has one use:
  what is saved in the database. The step data of sign-in with a provider (ADR 0015) use the
  same box with another key, which comes from `AUTH_SECRET`.
- **`MASTER_KEY_READ_ONLY`: keys that only open.** A comma-separated list, with the same
  form. With it one rotates without stopping the app (see below).
- **`MASTER_KEY` is mandatory since F0**, although no table stores secrets yet. That way
  no installation reaches F1 without a key, and backup and restore (tasks 14 and 19)
  already count on it.

## How to rotate

1. Generate a new key with a new identifier (for example `k2`).
2. With a single instance: set `MASTER_KEY=k2:...` and `MASTER_KEY_READ_ONLY=k1:...`, and
   restart. With several instances, first add `k2` to `MASTER_KEY_READ_ONLY` in all of them, and
   only then move it to `MASTER_KEY`: that way no instance finds something sealed
   by a key it does not know.
3. From that moment everything new is sealed with `k2` and the previous keeps opening.
4. Seal again what is saved: for each value, `box.isCurrent(valor)` says whether it is pending and
   `box.reseal(valor, contexto)` moves it to today's key. Sealing again does not fix a
   tampered text or change its context: if it does not open, it fails. Since F1 (ADR 0024) the
   connections' secrets are sealed again on their own by each call to the task entry point, 200
   at a time, and the log notes `secrets.resealed`.
5. When nothing is left with `k1`, remove it from `MASTER_KEY_READ_ONLY`. If something was left, the error
   on opening it says which key is missing.

## What it costs

- **Losing the key is losing what is encrypted.** There is no way to recover it. The key is kept
  apart from the server and apart from the database backup (task 19, and S5 in the security line).
- **The secret's length shows.** The sealed text measures what the secret measures, plus a
  fixed stretch. It is not padded.
- **Sealing and opening are operations that wait** (they return a promise), because that is how the
  environment's encryption is. In exchange the same code runs in any environment, without depending on
  a module of Node's own.
- With random 96-bit numbers, one same key should not seal more than some four thousand
  million values. For an installation's configuration that is more than enough.

## Left open

- **The pass that seals everything again** arrives with the first table that stores secrets (F1,
  connections). The security task that rotates without stopping the app and records it in the audit uses
  `isCurrent` and `reseal`.
- **Deployments** (tasks 14 and 15) have to generate `MASTER_KEY` on installing and
  say where its copy is kept.

## For the tasks that follow

From `@mixto/core`: `createSecretBox({ keyring, purpose })`, `secretKeyringFrom`,
`readSecretKeyring`, `secretErrorReason`, `isSealedSecret`. The box offers `seal`, `open`,
`keyIdOf`, `isCurrent`, `reseal` and `currentKeyId`.

In the app: `getSecretBox()` of `apps/web/src/server/secrets.ts`. The context of each secret is
built with data that do not change (identifiers, never names): if it changes, the secret does not open.
