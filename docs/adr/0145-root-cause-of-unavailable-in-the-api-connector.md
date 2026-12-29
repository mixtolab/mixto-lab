# ADR 0145: the API connector logs the root failure of an `unavailable`

- Status: accepted, reviewed
- Date: 2026-11-25
- Issue: another change (**still open**: the cause is not proven)

## Context

The local check of another change went red on the unannounced-cap test: `/sin-anunciar` gave `unavailable` and
not `limit_exceeded`. Its log (`~/.mixto/encargos/ci-555-rojo-connector-api.log`) only brings the class.
`readBody` turned any read failure into "The service cut the answer short" without saving either the cause or
its code.

It was not reproduced (what was tried is in the F2 logbook). This does not fix another change: it makes the next
red, or the next failure in an installation, say what happened.

## Decision

1. Each `unavailable` on requesting or on reading leaves a `warn` line in the context's log,
   "The service was unavailable", with the stage (`request`, `redirect`, `status`, `body`) and **only** the root
   code or the HTTP status.
2. The code comes from `underlyingCode`: that of the deepest cause (up to five), and only if it is shaped like a
   code (`^[A-Z][A-Z0-9_]{1,63}$`). The whole error is not saved even as a cause: that of the HTTP reader brings
   the server's bytes stuck to it.
3. In the cut body and in redirects, the code or the status also go in `sourceMessage`. In the failure on
   requesting, the error of the gateway passes without changes.
4. When the gateway does not save the cause (`HPE_*`) or there is none (an impossible status), the code or the
   number are taken from the start of its `sourceMessage` (`CÓDIGO servidor`, `status N from ...`). It is a
   format that lives in `packages/connectors`; two tests with the real gateway compare it. If it changes, the
   line comes out without a code: no data is lost or corrupted.

`Service` adds `log` (that of the context). The class and the fixed message of each error do not change.

## For the tasks that follow

- A malformed chunk **in the middle** of the body is logged as `ECONNRESET`: the gateway to the network does not
  deliver to the body the error of the HTTP reader (the test "un trozo mal formado a mitad del cuerpo se ve
  como un corte" pins it down). An `ECONNRESET` in the `body` stage does not tell that case apart from a cut.
  Telling them apart asks to change the gateway (`packages/connectors/src/network/`).
- `packages/source-kit/src/http.ts` and `packages/connector-online-spreadsheet/src/http.ts` have reads with the
  same message; they were not touched here.
- To follow up another change: in a trace of `open`, `/anuncia` and `/sin-anunciar`, `/anuncia` went out on a
  new connection that its discard destroyed, and `/sin-anunciar` reused that of the `open` test, returned to the
  pool, and ended well. It is not known whether that reuse has to do with the failure.

## Changes from the review

The review (25-Nov-2026) found no serious ones and changed no code. What it checked, with temporary tests that
did not stay in the repo:

- No `unavailable` path (request, redirect, status, body) leaves server bytes, a header, an address or the whole
  error in the log or in `sourceMessage`. The code that is taken from the start of `sourceMessage` is written by
  the gateway to the network, not by the server.
- A raw error of the gateway (without `SourceError`) is not `unavailable` for anyone: the session gives it no
  class, so it is not missing a line.
- **A deadline that expires in the middle of the body also looks like a cut.** With a server that sends a chunk
  and goes silent, the connection's deadline (`timeoutMs` of the gateway; 5 s in the test bench) cuts the read
  and the line says `body` with `ECONNRESET`, the same as a cut by the server or a malformed chunk. The line
  does not save the bytes read or the time since the last chunk, which would separate those cases. It stays as a
  minor one of the review.
- A process without CPU for longer than the deadline, with data already arrived, does **not** expire the
  deadline: with 64 MB and a busy wait of 600 ms over a deadline of 300 ms the read ended whole. It does not
  reproduce another change.
