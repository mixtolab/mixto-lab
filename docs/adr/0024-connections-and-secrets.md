# 0024. Connections and their secrets

Date: 2026-11-18. Status: the builder's proposal, reviewed in another session on the same day
(see "Changes from the review", at the end). Task 3 of F1. What is marked as a proposal was not
asked for.

What was asked: the connection and secret tables, with encryption and redaction of secrets. It is
finished when the leaked secret test passes and no route returns a secret. Besides,
because of ADR 0022: removing from errors and logs the connection's secrets by their value, before
they go out anywhere, and that this also cover a password written as
`clave=valor` in the source's message.

## Decision

**Two tables** (migration 0009):

| Table               | What it stores                                                                                                                                                                           |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connection`        | Name (unique in the space regardless of capitals), connector, version of what is saved (`settings_version`), the readable data (`config`), the last test and who created it.             |
| `connection_secret` | One secret per field, sealed with the box of saved secrets (ADR 0014). The database only accepts the form `mxs1.<llave>.<número>.<datos>`, and `key_id` has to be the key the seal says. |

- The secret points to its connection together with its space: it cannot be left hanging from a connection
  of another space. It goes away with the connection and with the space.
- Each secret is sealed with the context `workspace/<espacio>/connection/<conexión>/<campo>`
  (`connectionSecretContext`): copied to another field, another connection or another space, it does not open.
- The readable data and the secrets are separated with `splitSecrets`, according to what the manifest
  marks as secret. What is saved is read with `readStoredConfig`, which converts it to the connector's
  version of today.

**Removing secrets by their value** (`@mixto/connectors`, `redaction.ts`). `secretRedactor`
looks for the value of each secret of the connection and its usual forms: as is, written for
an address (`%40`) or for a form (`+`), inside a JSON text (`\"`), with
single quotes doubled as in SQL and, if it has several lines (a key), each line of 16
characters or more. It replaces it with `[redacted]` in texts, objects, lists and errors, at any
depth, causes included. A password written as `password=...` or `pwd=...` is
covered because the value is looked for, not the name. The review added more forms; the complete list
is in "Changes from the review".

**The connector is always called wrapped** (`guardConnector`). Each call takes the secrets of
the data it receives and removes them from:

- the test's diagnosis (fixed message and source message of each step, version);
- everything the connector writes in the log;
- every error thrown by `test`, `open`, a method of the session or a result (also what it
  reports with `stats`), rebuilt with its same class: a `SourceError` is still of its class
  and an app error keeps its code;
- and it rejects a job receipt (`start`) that brings a secret, because it is saved readable.

Rows, columns and the catalog are not touched: they are the source's data.

**The only thing that opens secrets is `apps/web/src/server/connection-vault.ts`.** The connections
service (`connections.ts`) uses it and returns nothing that brings them: of a secret it says
only that it is saved (`storedSecrets`). A test that reads the code
(`connection-boundary.test.ts`) requires that only that module touch the secrets table, that only
the server modules of a list import it (today, the service) and that the service not
re-export what it opens. That way **no route returns a secret, because none ever
gets to have it**: task 6's routes use the service, and what the service returns is covered by the
leaked secret test.

**The service** (`connections.ts`): listing, seeing, creating, changing, deleting, testing a saved one and
testing without saving. Everything asks for `connection.manage`. Each change leaves its audit row in the
same transaction (`connection.created`, `connection.updated`, `connection.deleted`), with the
readable data and the names of the encrypted fields, never their values.

## Proposals (they were not asked for)

- **On changing a connection, a secret that is not written is kept.** That way the screen does not
  need to have it either to show it or to save it again. An optional secret is deleted
  by asking for it (`clearSecrets`); a required one cannot be deleted. The review put a
  limit on it: only while the readable data do not change (see "Changes from the review").
- **Testing without saving** (`testConnectionDraft`), also on a saved connection: its
  secrets complete what was not written, with the same limit. It records nothing. The test of a
  saved connection records when it ran and whether it passed.
- **Seeing a connection converts it to today's version.** For that it opens its secrets (the
  conversion receives them) and returns only the readable data, passed besides through the redactor
  in case a conversion left a secret in a readable field. If it cannot be read whole, it
  shows it all the same with the reason (`problem`): connector not installed, a secret that does not open (it is
  fixed by writing it again), newer version, fields that do not fit, broken conversion.
- **Changing a connection seals it whole again** with today's version: if a conversion
  renamed a secret field, the new seal carries the new name.
- **Deleting is deleting**, with secrets in cascade, without trash. When there are datasets that
  use a connection (task 12), that table will prevent deleting a connection in use.
- **Listing and seeing ask for `connection.manage`**, the same as changing. Whoever edits queries
  will need to choose a connection (tasks 12 and 13): that task adds a short list, without data.
- **Resealing on rotating the key** (`resealConnectionSecrets`, `@mixto/platform`). Each
  call to the task entry point, if the installation's key is the right one, seals again
  with today's up to 200 secrets sealed with a previous key the box still
  knows how to open. For that the box says which keys it knows (`SecretBox.keyIds`, new in `core`). It does not
  step on a secret someone changed meanwhile. What is sealed with a key that is no longer there is
  not touched and is counted (`remaining`); what does not open is counted as failed and is warned of in the
  log.
- **The connection test is cut at 30 seconds** (`CONNECTION_TEST_TIMEOUT_MS`), whether or not
  the connector looks at the signal.
- **A fake connector that leaks on purpose** (`createLeakyConnector` in
  `@mixto/connectors/testing`) and `leaksIn`, which looks for a secret in the whole text of a value.
  The leaked secret test uses them, and they serve any task that opens a connection.
- **The names of the encrypted fields are noted as `encrypted` and `encryptedChanged`**: the
  log hides every key whose name suggests a secret (`secrets` would come out as
  `[redacted]`).

## What it costs

- Rebuilding each error of the connector loses the properties that are not of the contract (for example,
  the driver's own fields of an error). Name, message, trace, cause and
  code are kept.
- A very short secret (one or two letters) covers that text in every message of that connection. That is
  preferred to letting it through.
- A loose part of a one-line secret is not looked for: only the whole value and its forms
  (and what the review added: its remainder after the log and its beginning cut by the cap).
- Seeing a connection opens its secrets on the server, although it does not return them.
- A secret tampered with a key the box knows is retried on each call.
  With more than 200 like that, the batch would fill with them; today there is no way to tamper with one without access to the
  database.

## For the tasks that follow

- **Task 6 (routes and screens).** It uses only `connections.ts`. A validation error brings
  `details.problems` with the field and the problem, never the value. The secret field is shown
  empty with the saved mark (`storedSecrets`); leaving it empty keeps the saved one
  while no readable datum changes. If any changes, saving or testing fails with
  `secrets_required` and in `problems` come the saved secrets that have to be written
  again (or deleted with `clearSecrets`): the screen asks for them there. With `problem` other than
  null the same happens with all, and with `newer_version` only the name can be changed. The
  test's diagnosis brings the source's message: it is for whoever administers the
  connection, who is who can test it. A test that goes over its deadline fails with a source
  error of class `timeout`.
- **Tasks 7 and 9 (catalog and engine).** They open a session with `openConnectionSession` of the
  secrets module, which delivers the connector and the session wrapped. Each one is added to the
  list of `connection-boundary.test.ts` and repeats the leaked secret test with
  `createLeakyConnector` for its part. Whoever wraps a connector on their own passes
  `guardConnector` the saved secrets they opened (`OpenedConfig.secrets`).
- **Connectors (5, 15, 17, 18).** The connection's destination (server, port, address) goes
  in readable fields, not in a secret one: the rule that asks to write the secrets again looks at
  the readable ones. A connector that obtains another secret with the credential (an access token)
  must not write it in errors or in the log: the wrapper does not know it.
- **Task 4 (network destinations).** The service receives the network (`ConnectorNetwork`) as a
  dependency; task 4 delivers the real one.
- **Task 12 (datasets).** Its table points to `connection` with restricted delete.

## How it is tested

- `connections.test.ts` (26 tests after the review): saving, validating, unique name,
  permissions, another space, list, changing with and without password, deleting a secret, testing with and
  without saving, deleting, what is saved with version 1, a secret that does not open and a connector not
  installed.
- **The leaked secret test**: the leaking connector goes through each function of the service
  and through a session opened as the engine will do it, with the good credential, rejected and with the
  broken connector, with badly written data and with a password change. No secret appears
  in what it returns, in what it throws, in the public form of those errors, in the log or
  in the database (connection, secrets and audit); the saved secrets open to what is expected. Without
  the wrapper, the same test fails.
- `connection-boundary.test.ts`: the rule that no route reaches the secrets.
- `redaction.test.ts` (33 tests after the review) in `packages/connectors`,
  `reseal.test.ts` (5) in `packages/platform`, and five database tests for the new
  tables.

## Changes from the review

Cold review of 2026-11-18, in another session, with the plan's reviewer model. The task
met its condition with the forms its own test knew. The review built new broken
connectors and looked for the secret in another way, and found paths by which it came out. All
were closed, with a test.

**Secrets that came out**

- **A long secret came out whole in an error.** The redactor built a single regular expression
  with all the forms. With a secret of some tens of thousands of characters (a field can
  declare up to 100,000) the expression did not fit, and the error of building it has the
  expression written in it, that is, the secret. Now it is searched text by text, without a regular expression.
- **What the log leaves half done.** On creating a source error, `scrub` of `core` covers
  the password of an address before the redactor sees it. With a password with
  an at sign and a slash or space written as is (`fuente://usuario:P@ss/w0rd@servidor`), it covered
  up to the at sign and left the rest, which no longer matched the whole secret. The same with an
  `&` in a parameter (`?api_key=ab&cd`). Now that remainder is also looked for, by asking
  `scrub` what it leaves.
- **A message cut in the middle of the secret.** The source's message is cut at 4,000
  characters; if the cut fell inside a secret, its beginning remained. Now it is covered.
- **Signs written with `%` halfway.** Only the form of `encodeURIComponent` was looked for. An
  address built another way writes some signs with `%` and leaves others, or uses lowercase.
  Now what is written with `%` is read and looked for, in any mix. (The review of ADR 0039
  added: a multi-line key written that way is covered whole, also its short line.)
- **Without the spaces at the ends**, as a secret pasted with an extra space is left
  when the connector trims it.
- **Fields outside the contract.** What a connector added to the test's report or to a step
  passed unchecked. Now the report is copied whole through the redactor.
- **`stats` of a result** threw its error without cleaning (the automatic reviewer marked it
  too).
- **A saved secret a conversion moved to a readable field** (the automatic reviewer
  marked it): today's manifest no longer marks it and the wrapper did not look for it. Now whoever
  opens what is saved passes `guardConnector` the secrets they opened.
- Besides: quoted with backslashes, and the already read key of a secret that is a JSON
  document (a service account's file).

**The test looked with the same redactor it tested.** `leaksIn` used `secretRedactor` to
decide whether something had leaked: what escaped the redactor, escaped the test too.
Now it also looks, on its own, for any run of 8 characters of the secret. The
connector that leaks on purpose adds the new forms. With the previous redactor, the leaked
secret test now fails.

**The service**

- **Proposal of the review: a saved secret is used again only if the readable data
  do not change.** Before, whoever administers connections could change the server of someone else's
  connection, without writing the password, and test it: the saved password went to the server they
  chose. With "test without saving" it was not even noted. The app never shows a
  saved secret; this delivered it by another path. Now, if any readable datum changes,
  each saved secret is written again or deleted by asking for it; if not, it fails with
  `secrets_required`. Changing the name, changing one secret leaving the others, or saving the
  same data still asks nothing. It costs convenience: changing the port asks for the password.
- **A readable datum equal to a secret was shown as `[redacted]`** (a user equal to their
  password), and deleting an optional secret saved that mark as a datum. Now what already
  was saved readable is shown as is, and only what a conversion builds goes through the
  redactor.
- **What was saved with a newer version of the connector was saved over** on changing the
  connection, against ADR 0022. Now it is rejected (`newer_version`); the name is changed.
- **If what is saved is not read whole, nothing saved is used or lost on its own.** Before, an
  optional secret that did not open was deleted on saving any change. Now each saved
  secret is written again or its deletion is asked for.
- **The test's deadline is met** even if the connector does not look at the signal, and **testing does not change
  the time of the last change** of the connection.

**Left open**

- Forms that are not looked for: the secret in base64 (the header of a basic entry), with
  HTML entities, with `\u00f1` in a JSON, written twice for an address, or as
  bytes.
- A secret the connector obtains with the credential (an access token) is not known by the
  wrapper. Giving it to it would need a change to the contract.
- Task 4's network receives addresses that may bring a secret: it must not write them
  whole in the log on its own. (Task 4 meets it: see ADR 0025.)
- A connector whose destination is a secret field is outside the readable data rule.
- The conformance suite does not check that a conversion does not leave a secret in a readable
  field.
- What is noted in "What it costs" about resealing still stands: a batch full of tampered
  secrets.
