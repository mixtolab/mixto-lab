# 0027. Connection routes and screens

Phase and task: F1 · 6

Date: 2026-11-18. Status: the builder's proposal, reviewed in another session on the same day
(see "Changes from the review", at the end). Task 6 of F1. What is marked as a proposal was not
asked for.

The request: routes and screens to create, test, edit and delete a connection, with the form generated
from the connector's manifest and the step-by-step test. It is done when a connection can be created,
tested, edited and deleted with no interface code specific to any connector. It must handle
`secrets_required`, `newer_version` and `timeout` (ADR 0024).

## Decision

**The only place in the app that names a connector** is `server/connectors.ts` (`INSTALLED`). Adding one
is a line there and its package in `apps/web/package.json`. From there come the registry and the
dependencies of the connections service (`getConnectionDeps`: database, secrets box, registry, network
door and event log). Neither routes nor screens mention a connector by name; a test builds the form of
each installed connector without knowing which it is.

**Routes** (`/api/w/[slug]/...`), thin wrappers over `server/connections.ts`; none decides permissions
by itself, the service reads the person again and asks with `can`:

| Route                               | What it does                                                              |
| ----------------------------------- | ------------------------------------------------------------------------- |
| `GET connectors`                    | The installed manifests. Asks for `connection.manage`.                    |
| `GET/POST connections`              | Lists (without secrets: only which are saved) and creates.                |
| `GET/PATCH/DELETE connections/[id]` | Detail, change (name, data, `clearSecrets`) and deletion.                 |
| `POST connections/test`             | Tests data without saving; with `connectionId`, mixed with what is saved. |
| `POST connections/[id]/test`        | Tests the saved one and notes when and how it came out.                   |

The routes use the shared code in `server/api.ts`, the same set as the dataset routes (`handleApi`,
`readBody`, `respond`): who is asking and for which space (no session, 401; not a member, 404 as in the
screens), a JSON body with a 1 MB cap, validated, and errors in their public form (`toPublicError`).
Anything that is not an app error is logged and answered without detail. Every response goes through an
output schema (`lib/connection-api.ts`): anything extra the service returns does not get out. Every
response carries `cache-control: no-store`. Protection against cross-site requests is already handled by
`proxy.ts`.

**Deleting a connection that datasets use** returns 409 `conflict` with the reason `in_use` and how many
use it (or `null` if they could not be counted). The screen says so plainly, with the number, and the
connection is left as it was.

**Screens** (`/w/[slug]/connections`, `.../new`, `.../[id]`): list, new and detail with editing. The
section appears in navigation only for people with `connection.manage`; to ask that, the space context's
`allowed` also accepts that permission (which is about objects, not about the space) and
`NavSection.anyOf` supports it. Anyone without it sees the same "no permission" state as on other
screens. With a single connector installed, "new" shows its form directly; with several, a gallery.

**From manifest to form** there are two screen-less pieces, both tested:

- `server/connector-form.ts` turns the manifest into a definition already in the person's language
  (`localize`), with plain data that travels to the browser. The browser does not get the connector's
  contract: it only receives that definition.
- `lib/connector-form.ts` is the form's logic: which fields are shown (`visibleWhen`), which are
  collapsed (`advanced`), the initial values, what gets sent (an empty text counts as absent, an integer
  is sent as a number, hidden fields are not sent) and how the API's error responses are interpreted.

Each class of field has its control: text (single or multiple lines), secret (with the password hidden),
integer, yes or no and closed list. The connector's texts come from its declaration; the screen's own
come from the language keys (es, en).

**The secrets.** No route returns one, so a saved secret always starts empty and the screen says there
is a saved value and that leaving it empty keeps it. If the person changes a readable field, the server
reuses no saved secret (ADR 0024): the screen computes the same thing (`secretsToRewrite`), marks those
fields with a hint explaining why and does not allow sending if any is missing. A saved optional secret
can be removed with a checkbox (`clearSecrets`). If the server answers `secrets_required`, the screen
marks the fields it names. What was typed is cleared from the screen after saving.

**`newer_version`.** If the saved data was written by a newer version of the connector, the screen says
so, shows only the name and sends only the name (the server does not allow more either). Other problems
with the saved data (secrets that do not open, data that no longer fits) are flagged and fixed by typing
the data again.

**`timeout` and the other error classes.** A test has a deadline on the server. If it expires, the route
answers 424 with class `timeout`, and the screen says it was cut off for taking longer than allowed.
Each of the seven classes has its own text. If the person leaves the screen, the request is canceled and
reaches the connector as a cancellation.

**The step-by-step test** shows each step (finding the server, opening the connection, presenting the
credential, checking that it can read, finding out whether it can write) as done, failed or skipped; for
the failed one, the class in plain language and, collapsed, the source's original message (the screen is
for whoever administers the connection). It shows the source's version, and warns clearly when the
credential can write: it is the only read-only guarantee. There are two tests: one on the typed data
(saving nothing) and one on the saved connection (which records the result). What arrives over the
network is not taken on trust: if it does not have the shape of a diagnosis, a generic error is shown.

**The screens use the API.** Creating, changing, testing and deleting go from the browser through the
same routes the agent would use. The list and the detail are read on the server by calling the same
service functions as the routes (one fewer round trip and the same permission rule).

## Proposals (they were not asked for)

- **A "Connections" section in navigation**, not a tab of Settings: it is used often and the plan names
  it as a screen of its own.
- **Testing data without saving** (`POST connections/test`): someone creating a connection sees whether
  it works before creating it. It records nothing.
- **The checkbox for removing an optional secret** and computing on screen which secrets have to be
  typed again (the server already requires it; this saves a round trip).
- **The connector's icon**, if it declares one, is shown as an image from a `data:` URI, never inside
  the page.
- **A separate branch stacked on task 5's**: task 6 needs the Postgres connector for its walkthroughs.
  The PR targets task 5's branch; when that goes into `main`, the base is changed.
- **Walkthroughs with a read-only account**, created and dropped by the walkthrough itself, to check at
  once that "it cannot write" and that the password never appears in a response.

## What it costs

- A multi-line secret is typed into a text box that does not hide it. (Replaced by ADR 0039: now it
  stays hidden.)
- The screen computes which secrets are asked for again with its own rule, the same as the server's; if
  they ever differ, the server's rule wins and the screen marks whatever it names.
- The list is not paginated: that is not needed until there are spaces with hundreds of connections.
- There is no screen for the connection's catalog yet (task 7) and no duplicate action.
- An existing walkthrough (changing the theme) failed once in the full run and passed on its own; it
  does not touch these screens and is noted as intermittent.

## For the tasks that follow

- **Task 7 (catalog).** It hangs off the connection's detail: add the table list there with its own
  route `GET connections/[id]/catalog`.
- **New connectors (15, 17, 18).** One line in `INSTALLED` and its package in `apps/web/package.json`;
  nothing else changes. If a connector asks for a field type that does not exist, it is added once, for
  all, to `lib/connector-form.ts` and `components/connections/connection-form.tsx`.
- **Agent.** The routes are ready for it to use, with the same permissions.

## How it is tested

- `connector-form.test.ts` (lib, 19) and `connector-form.test.ts` (server, 5): visible and advanced
  fields, initial values, what gets sent, which secrets are retyped, each form of API error (including
  `secrets_required`, `newer_version` and the deadline), the steps of a diagnosis and that a malformed
  response is not taken as valid; the manifest in each language and that each installed connector builds
  its form.
- `nav.test.ts` (extended) and `ui-rules.test.ts`: the section only for people who administer
  connections; no hand-written text or colors in the new screens; both languages with the same keys.
- `e2e/conexiones.spec.ts` (5 walkthroughs, against the walkthroughs' Postgres): creating, testing,
  editing (with the secret that has to be retyped) and deleting without the password coming back in any
  response; an account that can write gets a warning; a failing test says which step and why; a
  read-only member does not see the section or use the API (403, and 401 without a session);
  `secrets_required` and `newer_version` through the API and through the screen.

## Changes from the review

Cold review on 2026-11-18, in another session, with the plan's reviewer model. The task met its
condition with the Postgres connector, the only one installed, which has a simple form: no conditions,
no optional secrets and no yes-or-no fields. The review temporarily installed an invented connector with
every class of field and chained conditions, and used the app in the order a person uses it (first the
screen, then the API). What turned up was closed and tested. The automatic reviewer left no findings: it
does not review draft PRs.

**An error crossed from the screens to the API and came out as an internal failure.** Next builds
screens and API routes separately, and each part brings its own copy of `core` and of `connectors`. The
connector registry and the network door live in the process and are used by both. If a screen created
them first (the normal case: you open the screen and then test), an error they threw reached the route
as an object of "another" class: `instanceof` said it was not an app error. Two verified effects:

- Asking for a connector that is not installed returned 500 instead of 404, and was logged as a failure
  of ours.
- A destination the network door does not allow, or a server whose name does not exist, lost the
  step-by-step diagnosis: the test returned a bare error instead of "the server lookup step failed",
  depending on which part had created the door.

Decision (proposal of the review): **an app error is recognized by a mark, not by the identity of its
class.** `AppError` and `SourceError` carry a mark made with `Symbol.for`, which is the same for every
copy of the module, and both `isAppError` and `instanceof` check that mark. Nothing changes for
connector authors: `instanceof SourceError` still works, now also across copies. It applies to
everything still to come (catalog, engine, datasets), which will also share objects between screens and
routes. The other objects that live in the process (database, cache, files, mail) throw no errors of
their own that anyone distinguishes by class.

**The generic form**

- **Chained conditions.** A field that depended on another field that was itself hidden stayed visible
  and, if required, blocked testing or creating. The screen evaluated each condition against what was
  typed; the server evaluates it against the fields that actually apply. Now the screen walks the fields
  the same way the server does (`visibleFields`).
- **After saving, the form still compared against what was there when the screen opened.** After
  changing a readable field and saving, any later save (changing just the name) asked for the secrets
  again and would not let you send. Now what was just saved, as the API returns it, becomes the
  baseline.
- **Emptying a field with a default value counted as a change** and asked for the secrets, although the
  server saves the default and asks for nothing. The screen now compares the data as the server would
  save it (`legibleConfig`).
- **Removing an optional secret and testing.** Testing without saving ignored the checkbox: it used the
  secret the person had asked to remove or, if they had also changed a field, required it in a field the
  screen had disabled. `POST connections/test` now accepts `clearSecrets` (proposal of the review), with
  the same rule as saving: only an optional secret. It deletes nothing.
- **Saved data that cannot be read.** The screen asks for every saved secret from the start (the server
  already required it), says what the problem is and does not offer to test the saved connection, which
  cannot work.
- Minor ones: a list with a default value no longer offers "not chosen"; the name length limit is the
  one the server requires; a diagnosis with an unknown state is not taken as valid; three texts nobody
  used are gone.

A test compares screen and server across 384 value combinations of an invented connector with chained
conditions: in all of them the same fields apply and the same readable data remain. With that, "the
screen computes with its own rule" is no longer an unwatched risk.

**The routes**

- **The body cap was not enforced for a body sent in chunks**: it was read whole and only then measured,
  and it was measured in characters, not bytes. Now it is counted as it arrives and cut off once over
  the cap. On merging with task 13, the cap and the reading are those of `server/api.ts` from `main` (1
  MB: 256 KB is not enough for a dataset draft).
- **Leaving the screen in the middle of a test was logged as our error.** Now it is logged as a minor
  warning (`api.cancelled`, response 499). This was added to `handleApi`, which the dataset routes now
  use too.

**Left open**

- Nothing limits how many connection tests run at once. Each lasts up to 30 seconds and can be launched
  by anyone who administers connections.
- In a serverless deployment, the platform's deadline may cut the test off before the 30 seconds; the
  person would see a generic error, not the deadline one.
- A connector's icon is drawn in its own colors: a dark one is barely visible on the dark theme. It
  would be worth asking connectors for an icon that uses `currentColor`, or giving it a background.
- The confirmation dialog on delete does not move keyboard focus.
- The walkthroughs only exercise the Postgres connector. The field classes it does not use (conditions,
  yes or no, optional secret, multiple lines) are covered by the logic and its tests, not by a browser.
  When a connector that uses them arrives, a walkthrough with it is advisable.
