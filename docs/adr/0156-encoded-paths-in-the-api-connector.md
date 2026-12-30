# 0156. A path does not go up a folder, not even encoded

Phase and task: Fix

Date: 2026-11-25. Status: accepted, reviewed. Fix (N3). It touches a sensitive path:
`packages/connector-api/src/`. It makes the rule of ADR 0036 precise; it relies on 0155.

## Context

ADR 0036 promises a path "does not go up a folder". The check split the path as written by `/` and
looked for `.` or `..` segments (also `%2e`). With the address `https://s.example.test/api`, the paths
`/..%2Fadmin` and `/%5C..%5Cadmin` passed: to the connector they were single segments. A service
decoding before resolving dots serves `/admin`: same server, above the address path. Cause: the
connector read the path one way, the service may read it another.

## Decision

**The path is judged as a service would read it, decoded and stripped of blanks, and requested as
written.** `serviceUrl`:

1. decodes each `%XX` and removes each blank until none remain, so `%252F`, `%25252E`, `%%32F` and
   `%2%20e` count too. Single pass, byte by byte, no valid UTF-8 required: it fails on no text, needs no
   pass cap and is linear in path length;
2. does so two ways: null byte as a segment terminator, and null byte removed;
3. splits the results by `/` and `\`;
4. rejects the path if in either reading a segment can read as `.` or `..`.

A blank is a space or control (except the null byte), `+` (some services read it as a space) or a
Unicode blank: NBSP, BOM, ideographic space, NEL and others `\s` knows, UTF-8 encoded (`%C2%A0`,
`%EF%BB%BF`) or as a single Latin-1 byte (`%A0`).

Checking only the end covers any number of decodings and trims in any order: dots, slashes and
terminators (`;`, `?`, `#`) are neither `%`, hex digits nor blanks, so what is visible midway remains at
the end; and neither `%` nor hex digits are blanks, so removing a blank never breaks a `%XX` and
decoding never breaks a blank. Whatever a service removes between decodings (`/%2%20e%2%20e/` reads
`/../` if decoded, blanks removed, decoded again) is already removed here.

**An encoded slash that cannot go up is accepted** and sent as written. Some services ask for it inside
an identifier (`/archivos/a%2Fb`, or `/proyectos/equipo%2Fherramienta`). Two alternatives were rejected:

- rejecting every `%2F`, `%5C` and `%2E`: it would make those services unreadable and break saved
  connections and uploads that go up nowhere;
- accepting an encoded `..` when the net ascent stays within the address path (`a%2F..%2Fb`): it forces
  assuming how each service counts empty segments. The rule stays that paths carry no dot segments,
  encoded or not.

**Proposal (not requested by the issue).** A segment is examined up to the first `;`, `?`, `#` or null
byte, after removing blanks. So `/..;/admin` (some servers drop what follows `;` as segment parameters),
`/.%09./`, `/..%20/`, `/..+/` and `/..%C2%A0/` are rejected (some readers drop tabs and some servers
trim blanks), as are `/..%00` and `/..%3F`. Same promise, removing no sensible path: only segments that,
so trimmed, are `.` or `..` fail. `/cosas;color=rojo`, `/...`, `/.well-known`, `/a+b`, `/a%20b` and
`/.%20a` are still requested; segments such as `+.` or `.%20` no longer are.

The rule lives in `serviceUrl`, used by the test path and every resource path. Addresses the service
supplies (redirects, next-page links) are unaffected: ADR 0036 (same origin) governs them.

## What is assumed

It covers a service that decodes `%XX` one or more times and that, before, between or after, removes
blanks (those above), reads `+` as space, removes or truncates at null bytes, or truncates the segment
at `;`, `?` or `#`, in any order. Each reading was tried against 200,000 random paths: no accepted path
goes up.

Not covered, all with the same consequence:

- a service accepting overlong UTF-8 (`%C0%AE` as dot, `%C0%AF` as slash; `%C0%A0` as blank does not
  count either);
- one converting Unicode lookalikes into dots or slashes (`%EF%BC%8E`, full-width dot, or `‥`, two dots
  in one character);
- one reading `%u002e`;
- one removing other non-blank characters (`;`, `?` or `#` deleted rather than truncating).

With such a service, a deliberately crafted path could go up a folder. The request still goes to the
same origin with the connection's credential, and the connector only issues `GET` and `OPTIONS` (ADR
0036): nothing is written or lost through it. At worst something on the same server outside the address
path is read.

## What the person sees, and its limits

No saved document or version changes: connections and loaded-table options stay and can be corrected. If
a connection has a secret, correcting its test path requires re-entering it, like any change to its
readable data.

1. **Saving does not warn today**, for `/../admin` or `/..%2Fadmin`. Preexisting: create/edit validates
   only what manifest fields declare, without calling the connector. The bad path is saved, but no
   request ever goes out.
2. **The error appears on test or open** (test path) and on preview, load or refresh (resource path).
   The app only receives the error class (`configuration`), so that class's es and en text now names the
   path as a possible cause (`connections.errorClass.configuration` and
   `resources.errors.source.configuration`). It neither asserts it is the cause nor says why: the most
   precise today's contract allows. The connector's message does give the reason («The path cannot go up
   a folder, not even with encoded slashes or dots»), but the UI does not show it.
3. **Marking the path field on save and giving the reason in es and en** are one gap: the connector
   cannot tell the app which datum is wrong or why. It needs a connector contract change, approved by
   the team. Left for another change.

## For the tasks that follow

- **Contract change (the team's) for all configuration errors:** a translatable reason in `SourceError`
  with es and en keys, and a way for connectors to mark a field on save (a validation hook returning
  per-field problems, or a field-declared format, plus its code in `FIELD_PROBLEMS`). The app must not
  learn connector rules.
- Connector paths built from user input go through `serviceUrl`.
- A new HTTP-path connector shares the check rather than copying it.

## Changes from the review

Reviewed by: Opus 5.5, high effort (2026-11-25, on `claude/arreglo-592` at `2ef161e`). No serious
findings. Minor item 1 below was fixed in a second round by the coordinator's decision: the same gap
another change closes, in the same rule, and it falsified "looking only at the end is enough".

- **The issue's rule holds.** With `main`'s `settings.ts`, `settings.test` and `connector.test` give 16
  failures and 135 passes; with the fix all pass. The log's four mutations and the guard one give the
  stated figures (1, 2, 7, 3 and 9 of 151). Fully decoding `%XX` is a non-overlapping rewrite (`%` is
  not a hex digit), so it terminates with a single result: a million-character path (repeated `%25` or
  lone `%2`) is judged in about 100 ms, and the field is length-capped. A probe of 200,000 random paths
  against services decoding one to three times (also `querystring.unescape` then `new URL`) found no
  accepted path going up, besides those below. What `new URL` changes on assigning the path only
  encodes: no new dot or slash.
- **Legitimate paths still work.** `%20`, `%2C`, `%3A`, `v1.2`, `.github`, `..b`, `b..` and `%3B` are
  requested. Only segments that decode and trim to `.` or `..` fail.
- **What is saved.** Confirmed in code: saving validates only the manifest (`connections.ts`,
  `assertFieldValues`), correcting the test path of a connection with a secret asks for it again
  (`mergeConfig`), a failed refresh keeps the previous table (`dropEmptyFailure` only removes an empty
  first load) and options are corrected by reloading onto the same table (`replaces`). Nothing is lost.
- **Fixed in review: blank removal was not closed under decoding.** Blanks were removed after full
  decoding and the result not decoded again: `/%2%20e%2%20e/admin` and `/%2%09e%2%09e/admin` were
  requested, and a service that decodes, removes blanks (as `new URL` does with tab) and reads `%2e`
  again serves `/admin`. Nor did `+` count as space (`/..+/admin`, `/.%2B./admin`), nor non-ASCII blanks
  (`/..%C2%A0/admin`, `/..%EF%BB%BF/admin`), which JavaScript's `trim()` and Python's `strip()` remove.
  Now one pass decodes and removes blanks (`readAsService`), with a second reading removing null bytes
  (`/%2%00e%2%00e/admin`). `servedBy`, in the test, also composes "remove blanks, decode, remove
  blanks", and `%2` split by a blank joins the ways of writing a dot. With `e972ad9`'s rule,
  `settings.test` and `connector.test` give 8 failures and 153 passes; `main`'s, 23 and 138; with the
  fix the package's 186 pass. `settings.ts` mutations, `vitest run settings.test` with the log's flags
  (71 tests):
  - check one step per character: `for (;;) {` in `readAsService` becomes
    `for (let step = 0; step < 1; step += 1) {`. 10 fail;
  - don't remove blanks: `if (blank > 0) {` becomes `if (blank < 0) {`. 11 fail;
  - no UTF-8 blanks: in `blankAtEnd`, `return 3;` and `return 2;` become `return 0;`. 3 fail;
  - without the null-removing reading: `[false, true].some` becomes `[false].some`. 1 fails;
  - split only by `/`: 2 fail; don't truncate segments (`const end = -1;`): 7 fail;
  - the guard mutation (reject every `%2F`, `%5C` or `%2E`), with `settings.test connector.test`: 9 fail
    and 152 pass.

  The 200,000-path probe, now with UTF-8 and Latin-1 blanks in the alphabet and services that decode one
  to three times and remove blanks, nulls or `trim()` in between: 182,652 accepted, none goes up, and
  nothing `e972ad9`'s rule rejected is accepted now. Of 30 legitimate paths only `/x/+.` fails, a
  segment that without `+` is `.`. A million-character path is judged in under half a second; the field
  allows 1000.
- **Minor, fixed later** (see the final note; not fixed here, it is another change):
  `connector-remote-file`, folder link: the name `..%2Fsecreto.csv` passes `nameParts` (`paths.ts:33`
  checks dots as written) and `link.ts:139` requests `…/..%252Fsecreto.csv`. A server decoding twice
  serves a file above the folder. Read, not run. Same class as another change.
- **Remains a written assumption** (not a new failure): what "What is assumed" lists.
- **The gate**, run by the review on `2ef161e` against `main` `ee59fda` with the PR's declaration:
  green, matching the PR (6927 tests, 0 fail; 151 in new or changed files, 16 fail on `main`, 19 pass
  there too, all declared). Both declarations hold: the 19 are 18 legitimate paths of `settings.test.ts`
  and `connector.test.ts`'s guard, and the guard mutation turns them red.
- **The gate of the second round**, on `b0a3f8a` (the blanks fix, `main` `81a486e` merged in) with the
  same declaration: green. The two touched files' figures rise: 161 tests, 23 fail on `main` and 22 pass
  there too (21 legitimate paths and the guard), all declared.

## Note of 27-Dec-2026: also the names of the remote file

The [remote file connector](0108-a-remote-file-is-read-like-an-uploaded-one.md) checked names as
written: `..%2Fsecreto.csv` was requested as `..%252Fsecreto.csv`, and a server decoding twice could
serve a file outside the folder. This ADR's rule moves to `packages/source-kit/src/climbs.ts`, used by
the two connectors that build addresses from user input toward a user-chosen server. Hostile names live
in one list (`source-kit/src/testing/climbing-names.ts`) that both test suites walk.

The change: a file actually named, say, `..%2Fventas.csv` is no longer read; rename it. Names with `%2F`
but no ascending dots (`a%2Fb.csv`) are still read.
