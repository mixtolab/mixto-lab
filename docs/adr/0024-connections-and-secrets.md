# 0024. Connections and their secrets

Phase and task: F1 · 3

Date: 2026-11-18. Status: the builder's proposal, reviewed in another session on the same day
(see "Changes from the review", at the end). Task 3 of F1. What is marked as a proposal was not
asked for.

The request: the connection and secret tables, with encryption and redaction of secrets. It is done when
the leaked-secret test passes and no route returns a secret. Also, because of ADR 0022: stripping the
connection's secrets from errors and logs by their value, before they go anywhere, and having this also
cover a password written as `clave=valor` in the source's message.

## Decision

**Two tables** (migration 0009):

| Table               | What it stores                                                                                                                                                                           |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connection`        | Name (unique in the space regardless of capitals), connector, version of what is saved (`settings_version`), the readable data (`config`), the last test and who created it.             |
| `connection_secret` | One secret per field, sealed with the box of saved secrets (ADR 0014). The database only accepts the form `mxs1.<llave>.<número>.<datos>`, and `key_id` has to be the key the seal says. |

- The secret points to its connection together with its space: it cannot be left hanging off a
  connection of another space. It goes away with the connection and with the space.
- Each secret is sealed with the context `workspace/<espacio>/connection/<conexión>/<campo>`
  (`connectionSecretContext`): copied to another field, another connection or another space, it does not open.
- The readable data and the secrets are separated with `splitSecrets`, according to what the manifest
  marks as secret. What is saved is read with `readStoredConfig`, which converts it to the connector's
  version of today.

**Removing secrets by their value** (`@mixto/connectors`, `redaction.ts`). `secretRedactor` looks for
the value of each of the connection's secrets and its usual forms: as is, URL-encoded (`%40`) or
form-encoded (`+`), inside a JSON string (`\"`), with single quotes doubled as in SQL and, if it spans
several lines (a key), each line of 16 characters or more. It replaces it with `[redacted]` in texts,
objects, lists and errors, at any depth, causes included. A password written as `password=...` or
`pwd=...` is covered because the value is searched for, not the name. The review added more forms; the
full list is in "Changes from the review".

**The connector is always called through a wrapper** (`guardConnector`). Each call takes the secrets
from the data it receives and strips them from:

- the test's diagnosis (fixed message and source message of each step, version);
- everything the connector writes to the log;
- every error thrown by `test`, `open`, a session method or a result (including what it reports through
  `stats`), rebuilt with the same class: a `SourceError` stays of its class and an app error keeps its
  code;
- and it rejects a job receipt (`start`) that contains a secret, because the receipt is saved in
  readable form.

Rows, columns and the catalog are not touched: they are the source's data.

**The only thing that opens secrets is `apps/web/src/server/connection-vault.ts`.** The connections
service (`connections.ts`) uses it and returns nothing containing them: about a secret it only says that
it is saved (`storedSecrets`). A test that reads the code (`connection-boundary.test.ts`) requires that
only that module touch the secrets table, that only the server modules on a list import it (today, the
service) and that the service not re-export what it opens. That way **no route returns a secret, because
none ever gets to hold one**: task 6's routes use the service, and what the service returns is covered
by the leaked-secret test.

**The service** (`connections.ts`): list, view, create, change, delete, test a saved one and test
without saving. All of them require `connection.manage`. Each change leaves its audit row in the same
transaction (`connection.created`, `connection.updated`, `connection.deleted`), with the readable data
and the names of the encrypted fields, never their values.

## Proposals (they were not asked for)

- **When a connection is changed, a secret that is not typed again is kept.** That way the screen does
  not need to have it, either to show it or to save it again. An optional secret is deleted by asking
  for it (`clearSecrets`); a required one cannot be deleted. The review put a limit on this: only while
  the readable data do not change (see "Changes from the review").
- **Testing without saving** (`testConnectionDraft`), also on a saved connection: its secrets fill in
  what was not typed, with the same limit. It records nothing. Testing a saved connection records when
  it ran and whether it passed.
- **Viewing a connection converts it to the current version.** To do so it opens its secrets (the
  conversion receives them) and returns only the readable data, which also goes through the redactor in
  case a conversion left a secret in a readable field. If it cannot be read in full, it is shown anyway
  with the reason (`problem`): connector not installed, a secret that does not open (fixed by typing it
  again), newer version, fields that do not fit, broken conversion.
- **Changing a connection reseals all of it** with the current version: if a conversion renamed a secret
  field, the new seal carries the new name.
- **Deleting is deleting**, with secrets cascading, no trash. Once there are datasets that use a
  connection (task 12), that table will prevent deleting a connection in use.
- **Listing and viewing require `connection.manage`**, like changing. People who edit queries will need
  to choose a connection (tasks 12 and 13): that task adds a short list, without data.
- **Resealing on key rotation** (`resealConnectionSecrets`, `@mixto/platform`). Each call to the task
  entry point, if the installation's key is the right one, reseals with the current key up to 200
  secrets sealed with a previous key that the box can still open. For that, the box says which keys it
  knows (`SecretBox.keyIds`, new in `core`). It does not overwrite a secret that someone changed in the
  meantime. What is sealed with a key that is no longer there is left alone and counted (`remaining`);
  what does not open is counted as failed and a warning is logged.
- **The connection test is cut off at 30 seconds** (`CONNECTION_TEST_TIMEOUT_MS`), whether or not the
  connector heeds the signal.
- **A fake connector that leaks on purpose** (`createLeakyConnector` in `@mixto/connectors/testing`) and
  `leaksIn`, which looks for a secret in the whole text of a value. The leaked-secret test uses them,
  and they are available to any task that opens a connection.
- **The names of the encrypted fields are recorded as `encrypted` and `encryptedChanged`**: the log
  hides every key whose name suggests a secret (`secrets` would come out as `[redacted]`).

## What it costs

- Rebuilding each connector error loses the properties outside the contract (for example, the driver's
  own fields on an error). Name, message, stack, cause and code are kept.
- A very short secret (one or two letters) masks that text in every message of that connection. That is
  preferable to letting it through.
- A loose fragment of a single-line secret is not searched for: only the whole value and its forms (and
  what the review added: what the log leaves of it and its beginning cut off by the cap).
- Viewing a connection opens its secrets on the server, although it does not return them.
- A tampered secret with a key the box knows is retried on every call. With more than 200 like that,
  they would fill the batch; today there is no way to tamper with one without access to the database.

## For the tasks that follow

- **Task 6 (routes and screens).** It uses only `connections.ts`. A validation error carries
  `details.problems` with the field and the problem, never the value. A secret field is shown empty with
  the saved mark (`storedSecrets`); leaving it empty keeps the saved one as long as no readable field
  changes. If any changes, saving or testing fails with `secrets_required`, and `problems` lists the
  saved secrets that have to be typed again (or deleted with `clearSecrets`): the screen asks for them
  there. With a `problem` other than null the same applies to all of them, and with `newer_version` only
  the name can be changed. The test's diagnosis includes the source's message: it is for whoever
  administers the connection, who is the one able to test it. A test that exceeds its deadline fails
  with a source error of class `timeout`.
- **Tasks 7 and 9 (catalog and engine).** They open a session with `openConnectionSession` from the
  secrets module, which returns the connector and the session already wrapped. Each one is added to the
  list in `connection-boundary.test.ts` and repeats the leaked-secret test with `createLeakyConnector`
  for its part. Whoever wraps a connector themselves passes `guardConnector` the saved secrets they
  opened (`OpenedConfig.secrets`).
- **Connectors (5, 15, 17, 18).** The connection's destination (server, port, address) goes in readable
  fields, not in a secret one: the rule that asks for secrets to be typed again looks at the readable
  ones. A connector that obtains another secret with the credential (an access token) must not write it
  in errors or in the log: the wrapper does not know it.
- **Task 4 (network destinations).** The service receives the network (`ConnectorNetwork`) as a
  dependency; task 4 supplies the real one.
- **Task 12 (datasets).** Its table references `connection` with restricted delete.

## How it is tested

- `connections.test.ts` (26 tests after the review): saving, validating, unique name, permissions,
  another space, listing, changing with and without the password, deleting a secret, testing with and
  without saving, deleting, data saved with version 1, a secret that does not open and a connector that
  is not installed.
- **The leaked-secret test**: the leaking connector goes through every function of the service and
  through a session opened as the engine will open it, with a good credential, a rejected one and the
  broken connector, with malformed data and with a password change. No secret appears in what is
  returned, in what is thrown, in the public form of those errors, in the log or in the database
  (connection, secrets and audit); the saved secrets open to the expected values. Without the wrapper,
  the same test fails.
- `connection-boundary.test.ts`: the rule that no route reaches the secrets.
- `redaction.test.ts` (33 tests after the review) in `packages/connectors`, `reseal.test.ts` (5) in
  `packages/platform`, and five database tests for the new tables.

## Changes from the review

Cold review on 2026-11-18, in another session, with the plan's reviewer model. The task met its
condition with the forms its own test knew. The review built new broken connectors and looked for the
secret in other ways, and found paths by which it got out. All were closed, with a test.

**Secrets that came out**

- **A long secret came out whole in an error.** The redactor built a single regular expression with all
  the forms. With a secret of tens of thousands of characters (a field can declare up to 100,000) the
  expression was too large, and the error from building it has the expression written in it, that is,
  the secret. Now it searches text by text, without a regular expression.
- **What the log leaves half done.** When a source error is created, `scrub` from `core` masks the
  password in a URL before the redactor sees it. With a password containing an at sign and a slash or
  space written literally (`fuente://usuario:P@ss/w0rd@servidor`), it masked up to the at sign and left
  the rest, which no longer matched the whole secret. Likewise with an `&` in a parameter
  (`?api_key=ab&cd`). Now that remainder is also searched for, by asking `scrub` what it leaves.
- **A message cut in the middle of the secret.** The source's message is cut at 4,000 characters; if the
  cut fell inside a secret, its beginning remained. Now it is masked.
- **Characters partially `%`-encoded.** Only the `encodeURIComponent` form was searched for. A URL built
  another way encodes some characters with `%` and leaves others, or uses lowercase. Now `%`-encoded
  text is decoded and searched, in any mix. (The review of ADR 0039 added: a multi-line key written that
  way is covered whole, including its short line.)
- **Without the surrounding spaces**, which is what remains of a secret pasted with an extra space once
  the connector trims it.
- **Fields outside the contract.** Anything a connector added to the test report or to a step went
  through unchecked. Now the whole report is copied through the redactor.
- **`stats` on a result** threw its error uncleaned (the automatic reviewer flagged it too).
- **A saved secret that a conversion moved to a readable field** (flagged by the automatic reviewer):
  the current manifest no longer marks it, so the wrapper did not look for it. Now whoever opens the
  saved data passes `guardConnector` the secrets they opened.
- Also: backslash-quoted text, and the already-read key of a secret that is a JSON document (a service
  account file).

**The test searched with the same redactor it was testing.** `leaksIn` used `secretRedactor` to decide
whether something had leaked: whatever escaped the redactor also escaped the test. Now it also looks, on
its own, for any run of 8 characters of the secret. The connector that leaks on purpose adds the new
forms. With the previous redactor, the leaked-secret test now fails.

**The service**

- **Proposal of the review: a saved secret is reused only if the readable data do not change.** Before,
  someone administering connections could change the server of another person's connection, without
  typing the password, and test it: the saved password was sent to the server they chose. With "test
  without saving" it was not even recorded. The app never shows a saved secret; this handed it over by
  another route. Now, if any readable field changes, every saved secret is typed again or explicitly
  deleted; otherwise it fails with `secrets_required`. Changing the name, changing one secret and
  leaving the others, or saving the same data still asks for nothing. It costs convenience: changing the
  port asks for the password.
- **A readable value equal to a secret was shown as `[redacted]`** (a user equal to their password), and
  deleting an optional secret saved that mask as data. Now what was already saved in readable form is
  shown as is, and only what a conversion builds goes through the redactor.
- **Data saved by a newer connector version was overwritten** when the connection was changed, against
  ADR 0022. Now it is rejected (`newer_version`); the name can be changed.
- **If the saved data cannot be read in full, nothing saved is used or lost silently.** Before, an
  optional secret that did not open was deleted when any change was saved. Now every saved secret is
  typed again or its deletion is requested.
- **The test deadline is enforced** even if the connector ignores the signal, and **testing does not
  change the connection's last-modified time**.

**Left open**

- Forms that are not searched for: the secret in base64 (the header of a basic auth request), with HTML
  entities, with `\u00f1` in JSON, URL-encoded twice, or as bytes.
- A secret the connector obtains with the credential (an access token) is unknown to the wrapper.
  Telling it would require a change to the contract.
- Task 4's network receives URLs that may contain a secret: it must not write them whole to the log by
  itself. (Task 4 meets this: see ADR 0025.)
- A connector whose destination is a secret field falls outside the readable-data rule.
- The conformance suite does not check that a conversion does not leave a secret in a readable field.
- What is noted in "What it costs" about resealing still stands: a batch full of tampered secrets.
