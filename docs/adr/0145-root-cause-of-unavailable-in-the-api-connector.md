# 0145. The API connector logs the root failure of an `unavailable`

Phase and task: Fix

- Status: accepted, reviewed
- Date: 2026-11-25
- Issue: another change (**still open**: the cause is not proven)

## Context

Another change's local check went red on the unannounced-cap test: `/sin-anunciar` gave `unavailable`,
not `limit_exceeded`. Its log (`~/.mixto/encargos/ci-555-rojo-connector-api.log`) carries only the
class. `readBody` turned any read failure into "The service cut the answer short", saving neither cause
nor code.

Not reproduced (attempts are in the F2 logbook). This does not fix that change: it makes the next red,
or installation failure, say what happened.

## Decision

1. Every `unavailable` on request or read logs a `warn` line in the context log, "The service was
   unavailable", with the stage (`request`, `redirect`, `status`, `body`) and **only** the root code or
   HTTP status.
2. The code comes from `underlyingCode`: the deepest cause's (up to five), only if code-shaped
   (`^[A-Z][A-Z0-9_]{1,63}$`). The full error is not saved even as a cause: the HTTP reader's carries
   server bytes.
3. For cut bodies and redirects, code or status also go in `sourceMessage`. For request failures, the
   gateway error passes unchanged.
4. When the gateway keeps no cause (`HPE_*`) or there is none (impossible status), code or number come
   from the start of its `sourceMessage` (`CÓDIGO servidor`, `status N from ...`). That format lives in
   `packages/connectors`; two tests with the real gateway compare it. If it changes, the line has no
   code: no data lost or corrupted.

`Service` gains `log` (the context's). Error classes and fixed messages are unchanged.

## For the tasks that follow

- A malformed chunk **mid-body** logs `ECONNRESET`: the network gateway does not pass the HTTP reader's
  error to the body (the test "un trozo mal formado a mitad del cuerpo se ve como un corte" pins it
  down). `ECONNRESET` at the `body` stage cannot distinguish it from a cut. Distinguishing needs a
  gateway change (`packages/connectors/src/network/`).
- `packages/source-kit/src/http.ts` and `packages/connector-online-spreadsheet/src/http.ts` have reads
  with the same message; untouched here.
- To follow up that change: in a trace of `open`, `/anuncia` and `/sin-anunciar`, `/anuncia` used a new
  connection that its discard destroyed, and `/sin-anunciar` reused the `open` test's, returned to the
  pool, and finished fine. Whether that reuse relates to the failure is unknown.

## Changes from the review

The review (25-Nov-2026) found no serious findings and changed no code. Checked with temporary tests not
committed:

- No `unavailable` path (request, redirect, status, body) puts server bytes, a header, an address or the
  full error in the log or `sourceMessage`. The code read from the start of `sourceMessage` is written
  by the network gateway, not the server.
- A raw gateway error (no `SourceError`) is nobody's `unavailable`: the session gives it no class, so no
  line is missing.
- **A deadline expiring mid-body also looks like a cut.** With a server sending one chunk then going
  silent, the connection deadline (gateway `timeoutMs`; 5 s on the test bench) cuts the read and the
  line says `body` with `ECONNRESET`, like a server cut or malformed chunk. The line records neither
  bytes read nor time since the last chunk, which would separate the cases. Remains a minor finding of
  the review.
- A CPU-starved process past the deadline, with data already arrived, does **not** trigger it: with 64
  MB and a 600 ms busy wait over a 300 ms deadline, the read completed. It does not reproduce that
  change.
