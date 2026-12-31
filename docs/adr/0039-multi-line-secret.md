# 0039. Multi-line secret in a connection's form

Phase and task: F1

Date: 2026-11-18. Status: the builder's proposal. Fix, level N4 (secrets). Anything marked as a proposal
was not requested.

The request: a multiline secret (a key, a service account file) is not shown while it is being entered
or afterwards, and editing a connection does not send the saved secret back to the browser. Until now it
was typed into a visible text box (ADR 0027, "What it costs"). This affected all connectors.

## Decision

**At first there is no box.** A text box cannot be masked like a password field, and masking it with CSS
(`-webkit-text-security`) leaves the text visible in a browser that does not support it. The field
(`components/connections/secret-area.tsx`) only says whether something has been entered and how many
lines it has; the value lives in the form's memory, in no page control. It is filled in two ways:

- **Load from a file.** A button opens the picker; the file is read and not shown. One longer than the
  field accepts is not loaded (if its size already shows that, it is not even read). Once the file is
  read, the control is left empty.
- **Show and type.** A button opens the box on request and the same button closes it (`aria-expanded`).
  It closes on its own when the field is disabled: on test, on save or on asking to remove the saved
  one.

"Clear what was typed" empties the input without showing it. The field's label names what is visible:
the notice (an `<output>`, which a screen reader announces when it changes) or the open box. Each button
also says, for screen readers only, which field it belongs to: a connector can ask for more than one
secret of this kind. Texts by keys (es, en) and theme colors.

**The one-line secret does not change:** it stays a password field, with no button to show it. It
already met what was asked about editing: no route returns a secret, the form starts with every secret
empty (`initialValues`) and what comes back on save contains only the readable data. The new tests check
this for the multiline one too.

**The cap reaches the screen only to avoid loading a file that is too large.** If the connector does not
declare `maxLength` for a multiline secret, the form definition carries the one the server applies
(`DEFAULT_SECRET_MAX_LENGTH`). It is used only with files: the open box does not truncate what is typed
by hand, because truncating silently would save a broken key; if it exceeds the cap, the server rejects
it and the field says so. The one-line secret stays as it was.

**The walkthrough uses a made-up connector without touching the product.** No installed connector has a
multiline secret. The walkthroughs start a third installation (port 3102) which, before starting the
app, loads `e2e/conectores-de-prueba.ts` with `--import`: it leaves the process's connector registry
prebuilt with the leaking source from `@mixto/connectors/testing`. The app uses the registry it finds
(`server/connectors.ts`), so it carries no test code or a variable to turn it on. `serve.ts` builds that
file with esbuild, because Node does not load the packages' TypeScript directly. The other two
installations keep the installed connectors.

## Proposals (not requested)

- **No secret control has a `name`.** Before the page's code loads, the browser would submit the form
  itself, via GET, with every named field in the address: the password would end up in the browser
  history and the access logs. Checked with a walkthrough that blocks the app's code: with the previous
  code, the address ended up as `password=...&apiKey=...`. Now no secret travels that way. Readable data
  keeps its name (and does travel in the address in that case).

## What it costs

- Typing a key by hand requires opening the box, and while open it is visible. That is on request, like
  the button that shows a password.
- A third server on each walkthrough run: a few more seconds.
- The walkthrough relies on the registry living in `globalThis.__mixtoConnectorRegistry`. If that name
  changes, the walkthrough fails visibly (it does not find the test source), not silently.

## For the tasks that follow

- Connectors with a credential file (warehouse, API, remote file, online spreadsheet): a `secret` field
  with `multiline: true` is already drawn this way; they need nothing of their own.
- A walkthrough that needs another made-up connector adds it to `conectores-de-prueba.ts` and runs
  against `FLOWS_WITH_TEST_CONNECTORS`.

## How it is tested

- `components/connections/connection-form.test.tsx` (5): the multiline secret is not a text box, the
  one-line one stays masked, no secret has a name, editing does not bring back what is saved (even if
  the server sent it) and the texts in both languages. With the previous code 4 of the 5 fail; the one
  that passes is the one-line secret one.
- `components/connections/secret-area.test.tsx` (6): with a value entered no line of it appears, only
  how many there are; empty; the file button; each button names its field; disabled; the line count. And
  one in `server/connector-form.test.ts`: the server's cap only for the multiline secret.
- `e2e/secreto-multilinea.spec.ts`: load the key from a file, open and close it on request, test (the
  test source tries to repeat its secrets in the report), create, change only the name, change one
  setting and type the key by hand, reload and remove the saved one. At each step, no line of the key is
  on screen (text, HTML or value of a non-password control), in the list or the API detail, or in any
  response the page received. So that this cannot pass falsely: with the box open, the same check does
  find the key; the test, create and three save responses are there and have a body; and the test report
  carries the redaction mark (the source did try to leak). With the previous code it fails: the key is a
  visible text box.
- In the same file, with the app's code blocked: pressing Enter in the form submits it through the
  address, and neither the password nor the API key is in it. With the previous code it fails.

## Review

Cold review of 2026-11-18, in another session, with the plan's reviewer model (N4). Every path by which
a secret might reach the screen, the address, the history, a response or the log was searched, and each
defense was removed one at a time to see whether some test failed.

**Fixed, with the test written before**

- **A file loaded with the box open was left visible.** "Show and type" followed by "Load from a file"
  left the file's key in the box. Now loading a file closes the box.
- **A key written with `%` left its short line visible.** This belongs to the redactor in
  `packages/connectors` (ADR 0024) and predated this change. It first redacted what was written as is
  and then looked for what was written with `%`: with a key repeated by the source with `%` in lowercase
  or partway, the first step redacted the long lines one by one, the whole secret was no longer
  recognized and the short line (the last line of a key usually is) got through to the report, the error
  and the log. Now everything is searched in the text as it arrived and redacted at once.

**Defenses no test looked after**

The walkthrough and the form tests, as they arrived, passed just the same with the field lacking these
five things (checked by removing them together, against both): closing on its own on test, save and
request to remove the saved one; closing when a file is loaded; the open box having no name; no
autocomplete and no browser spellcheck; and the file cap. The form tests only look at the server HTML,
where the box is never open, and the walkthrough hid the box by hand before each step. Now the
walkthrough tests each one, and fails if it is removed.

**What the walk adds**

- The report of a test the source rejects, with its message visible: it repeats the secrets whole and
  cut in half, and they come out redacted.
- A server validation error (a key longer than the cap): the field says so, the response does not repeat
  the key and the input can be cleared without showing it.
- Going back after creating does not bring back what was typed. No secret travels in an address. The
  page does not keep the file. Opening and closing the box with the keyboard.
- "No response the page received" held only for responses that arrive whole, and those the app requests
  while navigating without reloading are almost always cut short. Now it is required that the connection
  screen with its server data has arrived whole at least once.

The other defenses already failed when removed, with the walkthrough as it arrived: the field as a
visible box, a name on a secret, secrets remaining after save, a secret in the data the page sends to
the screen, in the API detail, and an unredacted test report. A saved secret coming back to the form is
caught by the form tests (that one was not run against the walkthrough).

**Checked, without changes**

- The test access opens nothing in production. `globalThis.__mixtoConnectorRegistry` was already in main
  (the change only adds a comment to it); no route or action writes it or registers connectors; the test
  source is not left in the build; and leaving a different registry requires controlling the options
  Node starts with, that is, already owning the process.
- The server log, with the level at `debug`: the lines where the test source tries to write its secrets
  are there, and no secret is.
- The other password forms use server actions: before the code loads they are submitted by POST, not
  through the address. Checked in the first-start HTML with the code blocked; sign-in, invitation
  acceptance and password change use the same (read).
- Phone (360 px): the buttons wrap to a new line and the box fits the width.

**Left open**

- A one-line secret, while being typed, stays in the HTML `value` attribute: React copies it there on
  every control it manages. It is not seen on screen or transmitted, but someone who saves the page, or
  an extension that sends the HTML elsewhere, can read it. Avoiding that requires the shared form
  (ADR 0027) not to manage that control's value. This predates the change.
- A line of a key shorter than 16 characters is not searched for on its own (ADR 0024). If the source
  repeats the key with different line breaks or split up, that line is left visible.
