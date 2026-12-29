# 0156. A path does not go up a folder, not even encoded

Date: 2026-11-25. Status: accepted, reviewed. Fix (N3). It touches a sensitive path:
`packages/connector-api/src/`. It makes the rule of ADR 0036 precise; it relies on 0155.

## Context

ADR 0036 promises that a path "does not go up a folder". The check split the path by `/` as it was written
and looked for `.` or `..` segments (also `%2e`). With the address `https://s.example.test/api`, the paths
`/..%2Fadmin` and `/%5C..%5Cadmin` passed: for the connector they were a single segment. A service that
decodes before resolving the dots serves `/admin`, on the same server but above the path of the address. The
cause is that the connector read the path in only one way and the service may read it in another.

## Decision

**The path is judged as the service would read it, decoded and without blanks altogether, and the written
path is asked for.** `serviceUrl`:

1. decodes each `%XX` and removes each blank until none of the two remains, so `%252F`, `%25252E`, `%%32F`
   and `%2%20e` also count. It does it in a single pass over the text, byte by byte and without requiring
   valid UTF-8: it does not fail with any text or need a cap of passes, and it is linear in the length of the
   path;
2. it does it in two ways: with the null byte as a cut of the segment, and with the null byte removed;
3. splits what comes out by `/` and by `\`;
4. rejects the path if, in either of the two readings, a segment can be read as `.` or `..`.

A blank is a space or control (except the null byte), `+` (some services read it as a space) or a Unicode
blank: NBSP, BOM, the ideographic space, NEL and the others `\s` knows, written in UTF-8 (`%C2%A0`,
`%EF%BB%BF`) or in a single byte as in Latin-1 (`%A0`).

Looking only at the end is enough for any number of decodings and trims, in any order: the dots, slashes and
cuts (`;`, `?`, `#`) are not `%`, or hexadecimal digits, or blanks, so what is already seen halfway is still
there at the end; and neither `%` nor a hexadecimal digit are blanks, so removing a blank never breaks a
`%XX` and decoding never breaks a blank. What a service removes between one decoding and another
(`/%2%20e%2%20e/` is read `/../` if it is decoded, the blanks are removed and it is decoded again) is already
removed here.

**An encoded slash that cannot go up is accepted**, and travels as it was written. Some services ask for it
inside an identifier (`/archivos/a%2Fb`, or `/proyectos/equipo%2Fherramienta`). The other two ways out were
ruled out:

- rejecting every `%2F`, `%5C` and `%2E`: it would leave those services unreadable and break saved
  connections and uploads that go up nowhere;
- accepting an encoded `..` when the count of ascents stays inside the path of the address (`a%2F..%2Fb`): it
  forces assuming how each service counts empty segments. The usual rule is that a path brings no dot
  segments, and so it stays: not encoded either.

**Proposal (the issue did not ask for it).** A segment is looked at up to the first `;`, `?`, `#` or null
byte, already without blanks. So `/..;/admin` (some servers remove what follows `;` as segment parameters),
`/.%09./`, `/..%20/`, `/..+/` and `/..%C2%A0/` are rejected (some readers remove tabs and some servers trim
blanks), as are `/..%00` and `/..%3F`. It is the same promise and it removes no path that makes sense: only a
segment that, trimmed this way, is `.` or `..` falls. `/cosas;color=rojo`, `/...`, `/.well-known`, `/a+b`,
`/a%20b` and `/.%20a` are still asked for; a segment such as `+.` or `.%20` no longer is.

The rule is in `serviceUrl`, which the test path and that of each resource go through. It does not change the
addresses the service gives (redirects and next-page link): there ADR 0036 rules (same origin).

## What is assumed

It covers a service that decodes `%XX` one or more times and that, before, between one time and another or
after, removes blanks (those above), reads `+` as a space, removes or cuts at the null byte, or cuts the
segment at `;`, `?` or `#`, in any order. Each of those readings was tried against 200,000 random paths: no
accepted one goes up.

Left out, each with the same consequence:

- a service that accepts overlong UTF-8 (`%C0%AE` as a dot, `%C0%AF` as a slash; `%C0%A0` as a blank does
  not count either);
- one that converts Unicode lookalike letters into dots or slashes (`%EF%BC%8E`, the full-width dot, or `‥`,
  two dots in one character);
- one that reads `%u002e`;
- one that removes other characters that are not blanks (`;`, `?` or `#` removed instead of cutting).

With one like that, a path written on purpose could go up a folder. The request still goes to the same
origin, with the connection's credential, and the connector only asks for `GET` and `OPTIONS` (ADR 0036):
nothing is written or lost through the connector. What could happen is that something of the same server
outside the path of the address is read.

## What the person sees, and its limits

No saved document or its version changes: the connection and the options of a loaded table stay as they were,
and they can be corrected. If the connection has a secret, correcting its test path asks to write it again,
like any change of its readable data.

1. **Saving today does not warn**, neither with `/../admin` nor with `/..%2Fadmin`. It comes from before: on
   creating or editing only what the manifest's fields declare is validated, and the connector is not called.
   The bad path is saved, but the request never goes out.
2. **The error comes out on testing or opening** (the test path) and on previewing, loading or refreshing
   (the path of a resource). The app only receives the class of the error (`configuration`), so the text of
   that class, in es and en, now names the path among the possible causes
   (`connections.errorClass.configuration` and `resources.errors.source.configuration`). It does not assert
   that it is the cause or say why: it is the most exact thing today's contract lets be said. The connector's
   message does say the reason («The path cannot go up a folder, not even with encoded slashes or dots»), but
   the interface does not show it.
3. **Marking the path in its field on saving and saying the reason in es and en** are the same gap: the
   connector cannot tell the app which piece of data is wrong or why. It asks to change the connector
   contract, which the team approved. It stays for another change.

## For the tasks that follow

- **Contract change, the team's, for all configuration errors:** a translatable reason in `SourceError`, with
  its es and en key, and a way for the connector to mark a field on saving (a validation hook that returns
  problems per field, or a format declared on the field, plus its code in `FIELD_PROBLEMS`). The app must not
  learn the rules of a connector.
- Whoever builds a connector path from something written goes through `serviceUrl`.
- If a new connector asks for paths over HTTP, the check is shared instead of copied.

## Changes from the review

Reviewed by: Opus 5.5, high effort (2026-11-25, on `claude/arreglo-592` at `2ef161e`). No serious ones. Minor
item 1 below was fixed in a second round, by the coordinator's decision: it is the same gap another change
closes, in the same rule, and it made false the sentence "looking only at the end is enough".

- **The issue's rule holds.** With `main`'s `settings.ts`, `settings.test` and `connector.test` give 16
  failures and 135 pass; with the fix all pass. The four mutations of the log and that of the guards give the
  written figures (1, 2, 7, 3 and 9 of 151). Decoding `%XX` to the end is a rewrite without overlaps (`%` is
  not a hexadecimal digit), so it has a single result and ends: a path of a million characters (`%25`
  repeated or `%2` alone) is judged in about 100 ms, and the field has a length cap. A probe of 200,000
  random paths against services that decode one to three times (also `querystring.unescape` followed by
  `new URL`) found no accepted one that goes up, besides those below. What `new URL` changes on assigning the
  path only encodes: it leaves no new dot or slash.
- **The legitimate still works.** `%20`, `%2C`, `%3A`, `v1.2`, `.github`, `..b`, `b..` and `%3B` are asked
  for. Only a segment that, decoded and trimmed, is `.` or `..` falls.
- **What is saved.** Confirmed in the code: saving validates only the manifest (`connections.ts`,
  `assertFieldValues`), correcting the test path of a connection with a secret asks for it again
  (`mergeConfig`), a refresh that fails leaves the previous table whole (`dropEmptyFailure` only removes an
  empty first load) and the options are corrected by loading again over the same table (`replaces`). Nothing
  is lost.
- **Fixed in the review: the blanks did not close with the decoding.** They were removed after decoding
  altogether, and what was left was not decoded again: `/%2%20e%2%20e/admin` and `/%2%09e%2%09e/admin` were
  asked for, and a service that decodes, removes blanks (as `new URL` does with the tab) and reads `%2e`
  again serves `/admin`. Nor did `+` count as a space (`/..+/admin`, `/.%2B./admin`) or the blanks outside
  ASCII (`/..%C2%A0/admin`, `/..%EF%BB%BF/admin`), which JavaScript's `trim()` and Python's `strip()` remove.
  Now the same walk decodes and removes blanks (`readAsService`), and it is also read with the null byte
  removed (`/%2%00e%2%00e/admin`). `servedBy`, in the test, also composes "remove blanks, decode, remove
  blanks", and `%2` split by a blank goes into the ways of writing the dot. With the rule of `e972ad9`,
  `settings.test` and `connector.test` give 8 failures and 153 pass; with `main`'s, 23 and 138; with the fix
  the package's 186 pass. Mutations of `settings.ts`, with `vitest run settings.test` and the log's flags
  (71 tests):
  - check a single step per character: `for (;;) {` in `readAsService` becomes
    `for (let step = 0; step < 1; step += 1) {`. 10 fail;
  - not remove blanks: `if (blank > 0) {` becomes `if (blank < 0) {`. 11 fail;
  - without UTF-8 blanks: in `blankAtEnd`, `return 3;` and `return 2;` become `return 0;`. 3 fail;
  - without the reading that removes the null: `[false, true].some` becomes `[false].some`. 1 fails;
  - split only by `/`: 2 fail; not cut the segment (`const end = -1;`): 7 fail;
  - that of the guards (reject every `%2F`, `%5C` or `%2E`), with `settings.test connector.test`: 9 fail and
    152 pass.

  The probe of 200,000 random paths, now with UTF-8 and Latin-1 blanks in the alphabet and with services that
  decode one to three times and remove blanks, the null or trim with `trim()` in between: 182,652 accepted,
  none goes up, and none that the rule of `e972ad9` rejected is accepted now. Of 30 legitimate paths only
  `/x/+.` falls, a segment that without the `+` is `.`. A path of a million characters is judged in less than
  half a second; the field admits 1000.
- **Minor, fixed later** (see the note at the end; it was not fixed here, it is another change):
  `connector-remote-file`, link to a folder: the name `..%2Fsecreto.csv` passes `nameParts` (`paths.ts:33`
  looks at the dots as they were written) and `link.ts:139` asks for `…/..%252Fsecreto.csv`. A server that
  decodes twice serves a file above the folder. Read, not run. It is the same class as another change.
- **It stays as a written assumption** (it is not a new failure): what "What is assumed" lists.
- **The gate**, run by the review on `2ef161e` against `main` `ee59fda` with the PR's declaration: green,
  with the same figures as the PR (6927 tests, 0 fail; 151 in new or changed files, 16 fail with `main`, 19
  pass too, all declared). Both declarations hold: the 19 are the 18 legitimate paths of `settings.test.ts`
  and the guard of `connector.test.ts`, and the mutation of the guards turns them red.
- **The gate of the second round**, on `b0a3f8a` (the fix of the blanks, with `main` `81a486e` merged in) and
  the same declaration: green. The figures of the two files touched go up: 161 tests, 23 fail with `main` and
  22 pass too (the 21 legitimate paths and the guard), all declared.

## Note of 27-Dec-2026: also the names of the remote file

The [remote file connector](0108-a-remote-file-is-read-like-an-uploaded-one.md) checked the names as they
were written: `..%2Fsecreto.csv` was asked for as `..%252Fsecreto.csv`, and a server that decoded twice could
serve a file from outside the folder. The rule of this ADR moves to `packages/source-kit/src/climbs.ts` and
the two connectors that build an address with what a person wrote towards a server they choose use it. The
hostile names live in a single list (`source-kit/src/testing/climbing-names.ts`) that the tests of both walk.

What changes: a file that was really called, for example, `..%2Fventas.csv` is no longer read; it has to be
renamed. A name with `%2F` without dots that go up (`a%2Fb.csv`) is still read.
