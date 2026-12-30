# 0155. A single slash between the service address and the path

Phase and task: Fix

Date: 2026-11-25. Status: accepted, reviewed. Fix (N3). Touches a sensitive path:
`packages/connector-api/src/`.

## Context

`serviceUrl` built the path by concatenating `base.pathname` and the written path, which always starts
with `/`, trusting `serviceAddress` had trimmed the base's trailing slashes. Impossible for a path-less
address: `URL` keeps `/` even if assigned empty. With `https://servicio.example.test` and `/items`,
`//items` was requested, also in the connection test.

The issue also cited `https://servicio.example.test/api/` with `/items`. Via connection data that did
not happen: `serviceAddress` left `/api`. It failed only calling `serviceUrl` with an untrimmed address,
which nothing in `main` did.

## Decision

- **Joining is resolved where it happens.** `serviceUrl` strips `base.pathname`'s trailing slashes and
  appends the path, for any `URL` received.
- **`serviceAddress` no longer trims.** The trim appeared to guarantee a slash-free base but could not.
  `ApiSettings.base` is the address as `URL` reads it: callers use `serviceUrl`.
- **The path stays as written.** `/` over `.../api` requests `.../api/`, and `/items/` keeps its
  trailing slash. Rejections are unchanged: not starting with a single slash, parameters or fragment,
  backslash, spaces or dot segments going up. Origin still checked.
- **A `//` inside the path of the address is kept** (`.../api//v2`, and also
  `https://servicio.example.test//api`). Collapsing it would request a path other than written, this
  fix's very defect; empty segments are valid and some services distinguish them. Rejecting would break
  connections saved without that warning. The server is unaffected: the path of a `URL` with its own
  host is assigned, and a test checks a second server named after the `//` receives nothing. Slashes at
  the **end** of the address, one or more, are removed: that is the join.

## What changes in an installation

Nothing to do: no saved document or version changes. A path-less connection now requests `/ruta` instead
of `//ruta`. It assumes no service answers only `//ruta`. If one did, the connection would report that
service's `/ruta` error, with no way to request `//ruta` from a path-less address. No data lost or
written: the connector only reads.

## For the tasks that follow

- Build addresses from `ApiSettings.base` with `serviceUrl`; concatenating `base.pathname` by hand
  brings back the double slash.
- The simulated service (`testing/simulated-service.ts`) reads the requested path with
  `new URL(request.url, base)`, so a leading `//` is taken as another server and `log[].target` does not
  show what arrived. Tests of an exact leading `//` path cannot use it; keeping the raw path would be an
  improvement.

## Changes from the review

Reviewed by: Opus 5.5, high effort (2026-11-25, on `claude/arreglo-586` at `49b0fca`). No serious
findings; no code change.

- **It never leaves the service.** This fix's join was compared with `main`'s for 30 service addresses
  (no path, trailing slash, only slashes, leading or middle `//`, `//otro-servidor`, `%2F`, `%2e%2e`,
  `..`, backslashes, port, IPv6, user and password, `https:` without slashes) and 11 paths (`/`, `//x`,
  `%2F%2F`, `%2e%2e`, `..%2F`, `\`, `%5C`). In none does the requested server differ from the service's.
  Only path-less (or slash-only) addresses change: `/ruta` instead of `//ruta`. With a path, output
  matches `main`; validation rejects the same.
- **The two unrequested decisions hold.** Removing `serviceAddress`'s trim changes nothing else: outside
  `serviceUrl`, only origin and host are read from `ApiSettings.base`. Keeping inner `//` is what `main`
  did (it trimmed only the end); new is that a slash-only address ends at root.
- **The figures reproduce.** With `main`'s `settings.ts`, 14 fail and 102 pass. Joining with
  `new URL(<ruta de la base sin barras finales> + ruta, base)` without the origin check gives 4 and 112,
  with both server guards red. Literal `new URL(ruta, base)` is not that run: a leading `/` resolves
  against the base host and drops the base path. That gives 89 fail and 27 pass, and
  `connector.test.ts`'s guard stays green (`settings.test.ts`'s goes red because it changes the
  address). Collapsing inner `//` leaves 5 red, stripping only one trailing slash 4: tests catch both.
- **The gate with the PR's declaration is green**, matching the PR's figures: 116 in new or changed
  files, 14 fail on `main`, 16 pass there too, the 16 of the two declarations.
- **What is saved.** A path-less connection now requests `/ruta`, without migration or notice. No built
  address is stored: the change shows on the next test, preview or load. Slash-collapsing services see
  no difference; others receive for the first time what was written.
- **The done condition cannot be met literally** in one case: "base with path without trailing slash"
  never went red, since `main` joined it correctly, and "base with trailing slash" goes red only calling
  `serviceUrl` with the untrimmed address. A misdiagnosis in the issue, not the fix; the PR says so and
  both tests stay as declared guards.

Two minor findings. The guard's rationale (in the declaration, the log and another change's «Rojo sin el
arreglo») named `new URL(ruta, base)` though the run used the pre-joined path; corrected in review, with
the mutation logged for repetition. The other stays for an issue: since before this fix, paths like
`/..%2Fadmin` or `/%5C..%5Cadmin` pass validation, and a service decoding `%2F` or `%5C` before
resolving dots goes above the address path (without leaving the server).

> **Note (2026-11-25, [ADR 0156](0156-encoded-paths-in-the-api-connector.md)).** That minor finding is
> another change. Since then rejections do change: paths going up via encoded slashes or dots too.
