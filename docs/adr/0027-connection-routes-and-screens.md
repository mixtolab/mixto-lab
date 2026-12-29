# 0027. Connection routes and screens

Date: 2026-11-18. Status: the builder's proposal, reviewed in another session on the same day
(see "Changes from the review", at the end). Task 6 of F1. What is marked as a proposal was not
asked for.

What was asked: routes and screens to create, test, edit and delete a connection, with the
form generated from the connector's manifest and the step-by-step test. It is finished
when a connection is created, tested, edited and deleted without interface code of any
connector's own. It must handle `secrets_required`, `newer_version` and `timeout` (ADR 0024).

## Decision

**The only place of the app that names a connector** is `server/connectors.ts` (`INSTALLED`).
Adding one is a line there and its package in `apps/web/package.json`. From there come the registry, and
the dependencies of the connections service (`getConnectionDeps`: database, secrets box,
registry, network door and event log). Neither routes nor screens say a connector's
name; a test builds the form of each installed connector without knowing it.

**Routes** (`/api/w/[slug]/...`), thin over `server/connections.ts`; none decides
permissions on its own, the service reads the person again and asks with `can`:

| Route                               | What it does                                                              |
| ----------------------------------- | ------------------------------------------------------------------------- |
| `GET connectors`                    | The installed manifests. Asks for `connection.manage`.                    |
| `GET/POST connections`              | Lists (without secrets: only which are saved) and creates.                |
| `GET/PATCH/DELETE connections/[id]` | Detail, change (name, data, `clearSecrets`) and deletion.                 |
| `POST connections/test`             | Tests data without saving; with `connectionId`, mixed with what is saved. |
| `POST connections/[id]/test`        | Tests the saved one and notes when and how it came out.                   |

The routes use what is common in `server/api.ts`, the same set as the dataset ones (`handleApi`,
`readBody`, `respond`): who asks and to which space (without session, 401; whoever is not a member, 404
as in the screens), the body in JSON with the 1 MB cap and validated, and the error with its
public form (`toPublicError`). What is not an app error is noted and answered without
detail. Every response goes through an output schema (`lib/connection-api.ts`): whatever the
service brings extra does not go out. Every response carries `cache-control: no-store`. The care about
requests that come from another site is already done by `proxy.ts`.

**Deleting a connection datasets use** answers 409 `conflict` with the reason `in_use` and
how many use it (or `null` if they could not be counted). The screen says it plainly, with the
number, and the connection stays as it was.

**Screens** (`/w/[slug]/connections`, `.../new`, `.../[id]`): list, new and detail with
editing. The section appears in navigation only for whoever can `connection.manage`; to
ask that, `allowed` of the space's context also accepts that permission (which is about
objects, not about the space) and `NavSection.anyOf` admits it. Whoever cannot sees the same
"no permission" state as in the other screens. With a single connector installed, "new" shows
its form directly; with several, a gallery.

**From the manifest to the form** there are two pieces without screen, both with tests:

- `server/connector-form.ts` turns the manifest into a definition already in the person's language
  (`localize`), with simple data that travel to the browser. The browser does not take the
  connector's contract with it: it only receives that definition.
- `lib/connector-form.ts` is the form's logic: which fields are seen (`visibleWhen`), which
  go folded (`advanced`), the starting values, what is sent (an empty text is
  absent, an integer goes as a number, what is hidden does not go) and how the API's error
  responses are understood.

Each class of field has its control: text (one line or several), secret (with the password
covered), integer, yes or no and closed list. The connector's texts come from its declaration; those
of the screen, from the language keys (es, en).

**The secrets.** No route returns one, so a saved secret always starts empty and
the screen says there is a saved value and that it is left empty to keep it. If the person
changes a readable datum, the server does not reuse any saved secret (ADR 0024): the
screen computes the same (`secretsToRewrite`), marks those fields with a help that explains it
and does not let it be sent if any is missing. A saved optional secret can be removed with a checkbox
(`clearSecrets`). If the server answers `secrets_required`, the screen marks the fields it
names. What was written is erased from the screen after saving.

**`newer_version`.** If what is saved was written by a newer version of the connector, the
screen warns of it, shows only the name and sends only the name (the server does not allow
more either). Other problems of what is saved (secrets that do not open, data that no longer fit) are warned
and fixed by writing the data again.

**`timeout` and the other error classes.** A test has a deadline on the server. If it expires,
the route answers 424 with the class `timeout`, and the screen says it was cut for taking more than
allowed. Each of the seven classes has its text. If the person leaves the screen,
the request is canceled and reaches the connector as a cancellation.

**The step-by-step test** shows each step (finding the server, opening the connection, presenting
the credential, checking it can read, finding out whether it can write) as done, failed or
skipped; in the one that failed, the class in plain language and, folded, the source's original
message (the screen is for whoever administers the connection). It shows the source's version, and
warns clearly when the credential can write: it is the only read-only guarantee.
There are two tests: that of the written data (without saving anything) and that of the saved one (which
notes the result). What arrives over the network is not taken for granted: if it does not have the shape of a
diagnosis, a generic error is shown.

**The screens use the API.** Creating, changing, testing and deleting go out from the browser through the
same routes the agent would use. The list and the detail are read on the server by calling the
same functions of the service as the routes (one round trip less and the same permission rule).

## Proposals (they were not asked for)

- **A "Connections" section in navigation**, not a tab of Settings: it is frequently
  used and the plan names it as a screen of its own.
- **Testing data without saving** (`POST connections/test`): whoever creates a connection sees whether
  it works before creating it. It records nothing.
- **The checkbox to remove an optional secret** and the computing on screen of which secrets
  have to be written again (the server already requires it; this way a round trip is not spent).
- **The connector's icon**, if it declares one, is shown as an image from a `data:` URI and never
  inside the page.
- **A separate branch stacked on task 5's**: task 6 needs the Postgres
  connector for its walks. The PR goes against task 5's branch; when that one goes into
  `main`, the base is changed.
- **Walks with an account that only reads**, created and deleted by the walk itself, to
  check at once that "it cannot write" and that the password never appears in a response.

## What it costs

- A multi-line secret is written in a text box that does not cover it. (Replaced by
  ADR 0039: now it stays hidden.)
- The screen computes which secrets are asked again with its own rule, equal to the
  server's; if they ever differ, the server rules and the screen marks whatever it names.
- The list does not paginate: until there are spaces with hundreds of connections it is not needed.
- There is no screen of the connection's catalog yet (task 7) or a duplicate action.
- An already existing walk (changing the theme) failed once in the full run and passed
  alone; it does not touch these screens and remains noted as intermittent.

## For the tasks that follow

- **Task 7 (catalog).** The connection's detail is where it hangs: add there the list of
  tables with its own route `GET connections/[id]/catalog`.
- **New connectors (15, 17, 18).** One line in `INSTALLED` and its package in
  `apps/web/package.json`; nothing else changes. If a connector asks for a field type that does not exist,
  it is added to `lib/connector-form.ts` and `components/connections/connection-form.tsx` once for
  all.
- **Agent.** The routes are ready to be used from it with the same permissions.

## How it is tested

- `connector-form.test.ts` (lib, 19) and `connector-form.test.ts` (server, 5): visible and
  advanced fields, starting values, what is sent, which secrets are rewritten, each form of
  API error (including `secrets_required`, `newer_version` and the deadline), a
  diagnosis's steps and that a badly formed response is not taken for good; the manifest in each language
  and that each installed connector builds its form.
- `nav.test.ts` (extended) and `ui-rules.test.ts`: the section only for whoever administers
  connections; no hand-written text or colors in the new screens; both languages
  with the same keys.
- `e2e/conexiones.spec.ts` (5 walks, against the walks' Postgres): creating, testing,
  editing (with the secret that has to be rewritten) and deleting without the password coming back in any
  response; an account that can write is warned; a failing test says the step and
  why; whoever only reads does not see the section or use the API (403, and without session 401); `secrets_required`
  and `newer_version` through the API and through the screen.

## Changes from the review

Cold review of 2026-11-18, in another session, with the plan's reviewer model. The task
met its condition with the Postgres connector, which is the only one installed and has a
simple form: without conditions, without optional secrets and without yes-or-no fields. The review
installed for a while an invented connector with all classes of field and chained
conditions, and used the app in the order a person uses it (first the screen, then the
API). What appeared was closed and tested. The automatic reviewer left no findings: it does not
review a draft PR.

**An error crossed from the screens to the API and came out as an internal failure.** Next builds
screens and API routes separately, and each part brings its own copy of `core` and of
`connectors`. The connector registry and the network door live in the process and are used by
both. If the first to create them was a screen (the normal case: the screen is opened and then
tested), an error thrown by them arrived at the route as an object of "another" class:
`instanceof` said it was not an app error. Two checked effects:

- Asking for a connector that is not installed answered 500 instead of 404, and was noted as
  a failure of ours.
- A destination the network door does not allow, or a server whose name does not exist, lost the
  step-by-step diagnosis: the test answered a loose error instead of "the step of
  finding the server failed", depending on which part had created the door.

Decision (proposal of the review): **an app error is recognized by a mark and not by the
identity of its class.** `AppError` and `SourceError` carry a mark made with `Symbol.for`, which
is the same for every copy of the module, and both `isAppError` and `instanceof` look at that mark.
Nothing changes for whoever writes a connector: `instanceof SourceError` still works, now
also between copies. It holds for everything that comes (catalog, engine, datasets), which will also
share objects between screens and routes. The other objects that live in the process (database,
cache, files, mail) do not throw errors of their own that anyone distinguishes by class.

**The generic form**

- **Chained conditions.** A field that depends on another that in turn was hidden remained
  in view and, if it was required, did not let one test or create. The screen looked at each condition
  against what was written; the server looks at it against the fields that do apply. Now the screen
  walks the fields the same as the server (`visibleFields`).
- **After saving, the form still compared with what was there when the screen opened.**
  After changing a readable datum and saving, any following save (changing only the name)
  asked for the secrets again and did not let it be sent. Now what was just saved, as the API answers
  it, becomes the starting point.
- **Emptying a field with a default value counted as a change** and asked for the secrets, although
  the server saves the default value and asks nothing. The screen now compares the data
  as the server would save it (`legibleConfig`).
- **Removing an optional secret and testing.** The test without saving ignored the checkbox: it used the
  secret the person asked to remove or, if they also changed a datum, required it in a field that
  the screen has switched off. `POST connections/test` now accepts `clearSecrets` (proposal of
  the review), with the same rule as on saving: only an optional secret. It deletes nothing.
- **What is saved and cannot be read.** The screen asks from the start for each saved secret (the
  server already required it), says what the problem is and does not offer to test the saved connection, which
  cannot work.
- Minor ones: a list with a default value no longer offers "not chosen"; the name's length is the
  one the server requires; a diagnosis with an unknown state is not taken for good; three texts
  nobody used went away.

A test compares screen and server in 384 combinations of values of an invented connector
with chained conditions: in all of them the same fields apply and the same readable data
remain. With that, "the screen computes with its own rule" stops being an unwatched risk.

**The routes**

- **The body cap was not met with a body sent in parts**: it was read whole and only
  then measured, and it was measured in letters, not bytes. Now it is counted while it arrives and cut
  on passing the cap. On joining with task 13, the cap and that reading are those of `server/api.ts`
  of `main` (1 MB: 256 KB is not enough for a dataset draft).
- **Leaving the screen in the middle of a test was noted as an error of ours.** Now it is noted
  as a minor warning (`api.cancelled`, response 499). This was added to `handleApi`, which the dataset
  routes now use too.

**Left open**

- Nothing limits how many connection tests run at once. Each one lasts up to 30 seconds and
  can be launched by whoever administers connections.
- In a serverless deployment, the platform's deadline can cut the test before the 30
  seconds; the person would see a generic error and not the deadline one.
- A connector's icon is drawn with its own colors: a dark one is hardly seen with the
  dark theme. It is advisable to ask connectors for an icon that uses `currentColor` or to give it a
  background.
- The confirmation notice on deleting does not move the keyboard focus.
- The walks only exercise the Postgres connector. The field classes it does not use
  (conditions, yes or no, optional secret, several lines) are covered by the logic with its tests,
  not by a browser. When a connector that uses them comes in, a walk with it is advisable.
