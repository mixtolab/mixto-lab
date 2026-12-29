# 0155. A single slash between the service address and the path

Date: 2026-11-25. Status: accepted, reviewed. Fix (N3). It touches a sensitive path:
`packages/connector-api/src/`.

## Context

`serviceUrl` built the path by gluing `base.pathname` and the written path, which always starts with `/`. It
trusted that `serviceAddress` had already removed the trailing slashes from the base. In an address without a
path that cannot be done: `URL` keeps `/` as the path even if an empty one is assigned. With
`https://servicio.example.test` and the path `/items`, `//items` was asked for, also in the connection test.

The issue also gave as an example `https://servicio.example.test/api/` with `/items`. Through a connection's
data that did not happen: `serviceAddress` did leave `/api`. It failed only when calling `serviceUrl` with an
address without that trim, which nobody did in `main`.

## Decision

- **The joining is resolved where it is joined.** `serviceUrl` removes the trailing slashes of
  `base.pathname` and adds the path to it. It holds for any `URL` it receives.
- **`serviceAddress` no longer trims.** The trim seemed to guarantee a base without a trailing slash and
  could not. `ApiSettings.base` is the address as `URL` reads it: whoever asks for a path uses `serviceUrl`.
- **The path stays as it was written.** `/` over `.../api` asks for `.../api/`, and `/items/` keeps its
  trailing slash. What is rejected does not change: a path that does not start with a single slash, with
  parameters or a fragment, a backslash, spaces or dots that go up a folder. The origin is still checked.
- **A `//` inside the path of the address is kept** (`.../api//v2`, and also
  `https://servicio.example.test//api`). Joining it would ask for another path than the written one, which is
  the defect of this fix; an empty segment is valid in a URL and some services distinguish it. Rejecting it
  would leave saved connections not working, written without that warning. It does not change the server: the
  path of a `URL` that already has its own is assigned, and a test looks that a second server named after the
  `//` receives nothing. The slashes at the **end** of the address, one or several, are removed: they are the
  joining.

## What changes in an installation

Nothing to do: no saved document or its version changes. A connection with an address without a path starts
asking for `/ruta` where it asked for `//ruta`. It is assumed that no service answers only to `//ruta`. If one
did, that connection would give the error of what that service answers to `/ruta`, and from the connection
there would be no way to ask for `//ruta` again with an address without a path. No data is lost or written in
the source: the connector only reads.

## For the tasks that follow

- Whoever builds an address from `ApiSettings.base` uses `serviceUrl`; gluing `base.pathname` by hand brings
  back the double slash.
- The simulated service (`testing/simulated-service.ts`) reads the asked path with
  `new URL(request.url, base)`, so a path that starts with `//` it takes as another server and its record
  (`log[].target`) does not show what arrived. A test that looks at the exact path with `//` at the start
  cannot use it; changing it to keep the raw path would be an improvement.

## Changes from the review

Reviewed by: Opus 5.5, high effort (2026-11-25, on `claude/arreglo-586` at `49b0fca`). No serious ones; it
does not change the code.

- **It does not leave the service.** The joining of this fix was compared with `main`'s for 30 service
  addresses (without path, with trailing slash, only slashes, `//` at the start or in the middle,
  `//otro-servidor`, `%2F`, `%2e%2e`, `..`, backslashes, port, IPv6, user and password, `https:` without
  slashes) and 11 paths (`/`, `//x`, `%2F%2F`, `%2e%2e`, `..%2F`, `\`, `%5C`). In none is the server of the
  asked address other than that of the service address. Only the addresses without a path change (or that are
  only slashes): they ask for `/ruta` where they asked for `//ruta`. With a path, everything comes out the
  same as in `main`; what validation rejected it still rejects.
- **The two decisions the issue did not ask for hold.** Removing the trim from `serviceAddress` changes
  nothing else: outside `serviceUrl`, only the origin and the server name are read from `ApiSettings.base`.
  Keeping the inner `//` is what `main` already did (it only trimmed the end); what is new is that an address
  that is only slashes ends at the root.
- **The figures reproduce.** With `main`'s `settings.ts`, 14 fail and 102 pass. The joining made with
  `new URL(<ruta de la base sin barras finales> + ruta, base)` and without the origin check gives 4 and 112,
  with the two server guards red. Written literally, `new URL(ruta, base)` is not that run: a path that
  starts with `/` is resolved against the base's server and loses the base's path. That way 89 fail and 27
  pass, and the guard of `connector.test.ts` stays green (that of `settings.test.ts` goes red because it
  changes the address). Joining the inner `//` leaves 5 red and removing a single trailing slash, 4: the
  tests catch both.
- **The gate with the PR's declaration gives green**, with the same figures as the PR: 116 in new or changed
  files, 14 fail with `main`, 16 pass too; the 16 are those of the two declarations.
- **What is saved.** A connection with an address without a path asks for `/ruta` from now on, without
  migration or notice. No built address is saved: the change is seen in the next test, preview or load. With a
  service that joins the slashes, it asks for the same as before; with one that does not, it asks for the
  first time for what was written.
- **The done condition cannot be met to the letter** in one case: "base with path without trailing slash"
  never gave red, because `main` already joined it well, and "base with trailing slash" only gives red by
  calling `serviceUrl` with the untrimmed address. It is an error of the issue's diagnosis, not of the fix;
  the PR says it and the two tests stay as declared guards.

Two minor ones. The reason of the guard (in the declaration, in the log and in «Rojo sin el arreglo» of
another change) named `new URL(ruta, base)` where the run was with the path already joined; it was corrected
in the review, with the mutation written to repeat it in the log. The other stays for an issue: since before
this fix, a path such as `/..%2Fadmin` or `/%5C..%5Cadmin` passes validation, and a service that decodes
`%2F` or `%5C` before resolving the dots takes it above the path of the address (without leaving the server).

> **Note (2026-11-25, [ADR 0156](0156-encoded-paths-in-the-api-connector.md)).** That minor one is another
> change. Since it, what is rejected does change: also a path that goes up with encoded slashes or dots.
