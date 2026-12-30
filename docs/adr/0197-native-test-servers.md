# 0197. The test servers on the Mac are native, not containers

Phase and task: -

Date: 2026-11-29. Status: accepted. The team approved the change of environment "on the two Macs" on
28-Nov-2026, on the condition of validating it first. It does not touch product code: it changes how
the tests run on the Mac where orchestration happens (`~/.mixto`, outside the repo).

## What was happening

Tests with a database failed with the machine loaded. The measured cause (ADR 0196) is
the port proxy of Docker Desktop: under load, a `select 1` over `localhost` went from 0.21 to
6.2 ms, and tests that make hundreds of queries in a row went past their 5 s deadline. Inside the
container the same query was still fast. The problem was the path, not Postgres.

## What is decided

- The copies and the local control use native Postgres 16 and 17 and Redis, compiled from their
  sources in `~/.mixto/nativo`, with their checksum verified and without brew (so as not to touch libraries of
  other work of the machine). `~/.mixto/servicios.sh` brings them up and down by copy name, with the
  same configuration as the containers: test user and password, scram-sha-256, UTF8,
  zone Etc/UTC, `max_connections` 100. The versions are those of the test images (Postgres
  16.16 and 17.12) and that of production (Redis 7.4.12).
- Postgres is compiled with the image options that change the SQL: libxml, libxslt, ICU,
  openssl, lz4, zstd and uuid. Left out, with their reason in `construir.sh`, are the Linux ones, the
  authentication ones, the languages the repo does not use, JIT (it only changes the time), the translated
  messages (the image answers in English all the same) and dtrace.
- The local control decides with native (`SERVICIOS_DEFECTO=nativo` in `ci-local.sh`).
  `MIXTO_SERVICIOS=docker` runs a separate comparison: it leaves its record with a suffix and does not touch what
  `fusionar.sh` pushes to main.
- The low priority of the threads becomes `nice 10` on bringing up their servers (`servicios.sh subir
  --baja`). The 2 CPU cap of `ceder.sh` remains only for the containers that still exist.
- The copies that today use containers move to native at their next relay. `entorno-base.sh`
  accepts both, never at once in one copy.

## How it was validated

- **First comparison (28-Nov):** Docker green, native red on a security test:
  `table_to_xml` cut with «unsupported XML feature» before checking the permission. The first
  native had been compiled without libxml. It was recompiled with the options above and the test passed
  76 of 76.
- **Second comparison (29-Nov), same commit over the same main:** both green and with
  the same: 9053 tests in vitest, 178 walks, none skipped.
- **With load (ADR 0196):** with the new native, 0 failures in 344 tests, 10 rounds of 10
  with 8 processes burning CPU.
- A run with native at load 31 lost one test to a deadline (encodings); against a native
  without load it passed 3 of 3 in less than half a second. It is load, not the server.

## What is not the same

- The order of texts with signs comes from the macOS library: Docker ignores `_` and `-` when
  ordering and macOS puts them first. Production, on alpine, orders differently from both.
- The time zones are those Postgres brings, not those of Debian; the tests fix UTC.
- ICU, lz4 and zstd are not the Debian versions. ICU may order differently in rare cases: it was not
  measured.
- `~/.mixto/nativo/deps/openssl-*` cannot be deleted: the two Postgres load their `libssl` from there.

## What happens if it fails

If a test fails only with native, the same one is run with `MIXTO_SERVICIOS=docker` and compared
before blaming the PR. Going back to Docker is changing one line of `ci-local.sh`; no test of the
repo depends on the server being native.
