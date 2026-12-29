# 0039. Multi-line secret in a connection's form

Date: 2026-11-18. Status: the builder's proposal. Fix, level N4 (secrets).
What is marked as a proposal was not asked for.

What was asked: a multi-line secret (a key, the file of a service account) is not
shown while it is typed or afterwards, and on editing a connection the saved secret does not come back to the
browser. Until now it was written in a visible text box (ADR 0027, "What it costs").
It affected all connectors.

## Decision

**At first there is no box.** A text box is not covered like a password, and covering it with
CSS (`-webkit-text-security`) leaves the text in view in a browser that does not understand it. The
field (`components/connections/secret-area.tsx`) says only whether something is written and how many lines
it has; the value lives in the form's memory, in no control of the page. It is filled in
two ways:

- **Load from a file.** A button opens the picker; the file is read and not shown. One
  longer than the field accepts is not loaded (if its weight already says so, it is not even read). Once the
  file is read, the control is left empty.
- **Show and type.** A button opens the box on request and the same button closes it
  (`aria-expanded`). It closes on its own when the field is disabled: on testing, on saving or
  on asking to remove what is saved.

"Clear what was typed" empties what was typed without seeing it. The field's label names what is in
view: the notice (an `<output>`, which a screen reader announces on change) or the open box.
Each button also says, only for a screen reader, which field it belongs to: a connector can ask for
more than one secret like this. Texts by keys (es, en) and theme colors.

**The one-line secret does not change:** it stays as a password, without a button to show it. It already
met what was asked on editing: no route returns a secret, the form starts with each
secret empty (`initialValues`) and what comes back on saving brings only the readable data. The
new tests check it for the multi-line one too.

**The cap reaches the screen only to avoid loading too large a file.** If the connector does not declare
`maxLength` for a multi-line secret, the form's definition carries the one the
server applies (`DEFAULT_SECRET_MAX_LENGTH`). It is used only with the file: the open box does not cut what is
typed by hand, because cutting it silently would save a broken key; if it passes the cap, the server
rejects it and the field says so. The one-line secret stays as it was.

**The walk uses a made-up connector without touching the product.** No installed connector has
a multi-line secret. The walks bring up a third installation (port 3102) that,
before starting the app, loads `e2e/conectores-de-prueba.ts` with `--import`: it leaves built the
process's connector registry with the source that leaks from `@mixto/connectors/testing`. The
app uses the registry it finds (`server/connectors.ts`), so it carries no test code or
a variable to turn it on. `serve.ts` builds that file with esbuild, because Node does not load
the packages' TypeScript directly. The other two installations keep the installed
connectors.

## Proposals (they were not asked for)

- **No control of a secret carries a name (`name`).** Before the page's code
  loads, the browser would send the form itself, by GET, with each field that has a name
  in the address: the password would be left in the browser's history and in the access
  logs. Checked with a walk that blocks the app's code: with the previous code, the
  address was left with `password=...&apiKey=...`. Now no secret travels that way. Readable
  data keeps its name (and does travel in the address in that case).

## What it costs

- Typing a key by hand requires opening the box, and open it is seen. It is on request, like the button to
  show a password.
- A third server in each run of the walks: a few seconds more.
- The walk counts on the registry living in `globalThis.__mixtoConnectorRegistry`. If that
  name changes, the walk fails in view (it does not find the test source), not silently.

## For the tasks that follow

- Connectors with a credential file (warehouse, API, remote file, online spreadsheet): a
  `secret` field with `multiline: true` is already drawn this way; they need nothing of their own.
- A walk that needs another made-up connector adds it to `conectores-de-prueba.ts` and runs
  against `FLOWS_WITH_TEST_CONNECTORS`.

## How it is tested

- `components/connections/connection-form.test.tsx` (5): the multi-line secret is not a
  text box, the one-line one stays covered, no secret carries a name, on editing what is
  saved does not come back (even if the server sent it) and the texts in both languages. With the
  previous code 4 of the 5 fail; the one that passes is that of the one-line secret.
- `components/connections/secret-area.test.tsx` (6): with a written value no line
  appears, only how many there are; empty; the file button; each button says its field; disabled;
  the line count. And one in `server/connector-form.test.ts`: the server's cap only for
  the multi-line secret.
- `e2e/secreto-multilinea.spec.ts`: load the key from a file, open and close it on request,
  test (the test source tries to repeat its secrets in the report), create, change only the
  name, change one datum and type the key by hand, reload and remove the saved one. At each step,
  no line of the key is on the screen (text, HTML or value of a control that is not a
  password), in the list or in the API's detail, or in any response the
  page received. So that this does not pass falsely: with the box open, the same check does find the
  key; the responses of testing, creating and the three saving ones are there and carry a body; and the
  test's report carries the mark of what was covered (the source did try to leak). With the previous code
  it fails: the key is a visible text box.
- In the same file, with the app's code blocked: Enter in the form sends it through the
  address, and neither the password nor the API key go in it. With the previous code it fails.

## Review

Cold review of 2026-11-18, in another session, with the plan's reviewer model (N4). Each path
by which a secret reaches the screen, the address, the history, a
response or the log was looked for, and each defense was removed one by one to see whether some test failed.

**Fixed, with the test written before**

- **A file loaded with the box open was left in view.** "Show and type" and
  then "Load from a file" left the file's key in the box. Now loading a
  file closes the box.
- **A key written with `%` left its short line in view.** It belongs to the hider of
  `packages/connectors` (ADR 0024) and was already there before this change. It first covered what was written
  as is and then looked for what was written with `%`: of a key repeated by the source with `%` in
  lowercase or halfway, the first step covered the long lines one by one, the whole secret
  was no longer recognized and the short line (the last of a key usually is) passed to the report, to the
  error and to the log. Now everything is looked for in the text as it arrived and covered at once.

**Defenses no test looked after**

The walk and the form tests, as they came, passed the same with the field without these
five things (checked by removing them together, with both): closing on its own on testing, on saving and
on asking to remove what is saved; closing on loading a file; the open box without a name; without
autocomplete and without the browser's spell checker; and the file's cap. The form tests
look only at the server's HTML, where the box is never open, and the walk hid the
box by hand before each step. Now the walk tests each one, and fails if it is removed.

**What the walk adds**

- The report of a test the source rejects, with its message in view: it repeats the secrets
  whole and cut in half, and they are left covered.
- A server validation error (a key longer than the cap): the field says so, the
  response does not repeat the key and what was typed is cleared without seeing it.
- Going back after creating does not bring what was typed. No secret travels in an address. The
  page does not keep the file. Opening and closing the box with the keyboard.
- "No response the page received" held only for those that arrive whole, and those the
  app asks for while browsing without reloading are almost always cut. Now it is required that the screen of
  the connection with its server data has arrived whole at least once.

The other defenses already failed on being removed, with the walk as it came: the field as a
visible box, a name on a secret, the secrets that remain after saving, a
secret in the data the page sends to the screen, in the API's detail, and the test's
report without covering. A saved secret that comes back to the form is caught by the form
tests (that one was not run against the walk).

**Checked, without changes**

- The test access opens nothing in production. `globalThis.__mixtoConnectorRegistry` was already
  in main (the change only adds a comment to it); no route or action writes it or registers
  connectors; the test source does not remain in what is built; and leaving another registry requires
  deciding with which options Node starts, that is, already owning the process.
- The server log, with the level at `debug`: the lines where the test source
  tries to write its secrets are there, and no secret.
- The other forms with a password use server actions: before the code loads
  they are sent by POST, not through the address. Looked at in the HTML of the first startup with the code
  blocked; those of signing in, accepting an invitation and changing the password use the same (read).
- Phone (360 px): the buttons go down a line and the box fits the width.

**Left open**

- A one-line secret, while it is typed, stays in the HTML `value` attribute: React copies it
  there in every control it manages. It is not seen on screen or travel, but whoever
  saves the page or an extension that sends the HTML elsewhere reads it. Avoiding it requires that the
  common form (ADR 0027) not manage that control's value. It was already so before this change.
- A line of less than 16 characters of a key is not looked for on its own (ADR 0024). If the source
  repeats the key with other line breaks or split, that line is left in view.
