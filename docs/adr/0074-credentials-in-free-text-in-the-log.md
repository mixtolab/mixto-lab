# 0074. Credentials in free text in the log

Date: 2026-11-20. Status: accepted, reviewed (see "Changes from the review", at the end). Fix (N4, secrets in the log). It touches a sensitive route
(`packages/connectors/src/redaction.ts`). What is marked as a proposal was not asked for.

## What was happening

1. **`scrub` only recognized addresses.** `scrub` (`packages/core/src/log.ts`) covered the
   password of an address (`esquema://usuario:clave@`) and parameters named like a secret
   (`?token=`). `Authorization: Bearer …`, `token=…`, `password: …` and `api_key=…` came out whole
   in the message and in the text of an error (Codex P2 finding in another change). No path in the code
   that writes those texts was found: it is defense in depth.
2. **The two address rules backtracked (found when writing the 1 MiB test).** With only
   64 KiB, `a.a.a.…` took 1.6 s; `????…`, 2.2 s; `?tokentoken…` and `private-private-…`, 0.4 s.
   The time grew with the square of the length: with 1 MiB it was minutes, with the process stopped.
   A message from the source with that shape was enough: `SourceError` passes it through `scrub` before
   cutting it to 4000 characters.

## Decision

1. **Name and value pairs, from a list.** `SECRET_TEXT_KEYS` (`log.ts`) has `password`,
   `passwd`, `secret`, `token`, `api_key` and `private_key`, with a one-word value, and
   `authorization` and `cookie`, with a header value. To add a name, a line is added; the
   way of looking for it does not change.
   - **The name.** One that ends in one of the list also counts: `access_token`,
     `refresh_token`, `client_secret`, `db_password`, `Proxy-Authorization`, `Set-Cookie`. Upper or
     lower case does not matter, and each `_` may be `-` or be missing: `api_key`, `API-KEY`, `apiKey` and
     `apikey` are the same. A name followed by a letter does not count: `tokens`, `token_type`,
     `passwordless` and `cookies` stay the same.
   - **The separator.** Behind the name may come what closes it if it is quoted (a quote, with
     whatever backslashes it brings before, a `)` or a `]`: that is how Postgres names the repeated value of a unique key,
     `Key (api_key)=(…)`). Then, `=` or `:`, with spaces of the same line around (also
     U+00A0 and tabs). Proposal:
     also `=>` and `:=`, as other languages write a dictionary (`[password] => …`,
     `"password" => "…"`, `password := "…"`); without that, the value stayed in view.
   - **The quoted value** (`"`, `'` or `` ` ``) reaches up to the quote that closes it: the same one, without
     a backslash before, and not stuck to a letter, a number, a `_` or another equal quote (in
     `'it''s'` and `"ab"cd"` the middle quote is part of the value). If it is not closed, it is covered up to
     the end of the text. What is inside is covered and the quotes stay: `{"token":"[redacted]"}`.
   - **The unquoted value** reaches up to the first space, or up to the end of the line if it is
     a header one: `Cookie: a=1; b=2` is left `Cookie: [redacted]`.
   - What the parameter rule already covered (the value starts with `[redacted]`) is not covered
     again: otherwise, it would eat what follows (`?access_token=[redacted]#f` stays so).
2. **Postgres's key-by-key connection string has no rule of its own.** `host=… password=…
   dbname=…` and `password='… \' …'` are pairs from the list.
3. **The address rules, rewritten without backtracking.** They give the same result in all the
   tests there were (`log.test.ts` and `redaction.test.ts`, without changing any). The name of a
   parameter is read as a whole run from the first `?` or `&` up to the `=`: it contains every
   name that starts further on in it, so it covers the same as before (`?pass?y=1` and
   `?a=b?token=c` included) without reading the run again from each `?`. One difference, in a
   text that is not a real address: a scheme before `://` is no longer required, so
   `1://u:clave@h` is also covered.
4. **No rule reads a stretch more than twice, even if it starts recognizing something and does not
   finish.** The value is walked with fixed expressions (`\S*`, to the end of line) or by hand
   (the quoted one), without going back. Measured: each 1 MiB case of the test, including those above,
   in less than 35 ms.
5. **The connectors' by-value hider knows what the new rules leave.** A
   `SourceError` passes through `scrub` on being built, before `secretRedactor` looks for the connection's
   secrets by their value. If `scrub` covers only the start of a secret (a password with a
   space behind `password=`, or with its own quote inside a quoted value), the hider
   no longer finds the whole value and the rest stays in view: with the new rules and the
   previous hider, 7 of the 16 forms of the crossed test left a piece. `scrubLeftovers`
   already asked `scrub` what it leaves of a secret, with two probes (address and parameter).
   Now there are seven (`SCRUB_PROBES`): the two from before, `token=`, `authorization: ` and one for each
   quote (thirteen since the review, which added the quotes with a backslash). A remainder with nothing of the secret after the mark is not looked for: `'[redacted]` is how
   any quoted value is left, and looking for it would cover others.

## What it covers

In the message, in each text of a field, and in the message and stack of an error and of its cause
(also in the source message of a `SourceError`, which passes through `scrub`):

- `Authorization: Bearer …`, `Authorization: Basic …`, `Proxy-Authorization: …`, `Cookie: …` and
  `Set-Cookie: …`, also quoted (`authorization: 'Bearer …'`).
- `token`, `password`, `passwd`, `secret`, `api_key`, `apikey`, `access_token`, `refresh_token`,
  `client_secret` and `private_key`, with `=` or `:`, with or without quotes, and inside a JSON, also
  of a JSON quoted inside another text (`{\"token\":\"…\"}`).
- Postgres's key-by-key connection string.

## What it does not cover

- **Where an unquoted value that brings a space ends.** `password: mi clave larga` covers
  `mi` and leaves `clave larga`. The same with a quoted value that brings its own quote, without a backslash,
  followed by a sign (`password="ab", cd"` leaves `, cd"`). `scrub` cannot know it. The secrets
  of a connection are also covered by the hider by their value, with the probes above; a secret
  of the app written so in a message is left half done.
- **A value on the line after the name** (`token:` and the value below): the space after the
  separator does not cross a line break, so as not to cover the following line of any text.
- **A value without a separator**, like that of an XML element (`<password>…</password>`).
- **Names outside the list**, such as `pwd`, `credential`, `auth`, `jwt`, `signature` or `key`
  alone; a `Bearer …` without `Authorization:` before it; a loose token without a name. The log still
  covers those names when they are the name of a field (`SECRET_KEY`), not in the text.
- **A secret written twice as JSON** (a JSON quoted inside another) that brings `"` or `\`:
  the connectors' hider does not look for that form. It already happened before this change; it stays
  open.

## What it covers too much

- **SQL.** `where token = {{token}}` is left `where token = [redacted]`, and
  `Invalid token: expected 3 parts` is left `Invalid token: [redacted] 3 parts`: `scrub` does not know that
  that value is not a secret. It shows in the source message whoever edits a dataset receives
  (`SourceError` passes through `scrub`), in the reason of a failed run and in the before and after of
  the audit (`redact`). The audit is only shown (`settings/audit/page.tsx`): nothing uses it
  to restore or to compare, so no datum is lost or corrupted.
- **A header covers up to the end of its line**: `Authorization: Bearer … (status 401)` loses
  the `(status 401)`.
- **A quoted value that is not closed covers up to the end of the text.**
- **A name that ends in one of the list and is not a secret**: `next_page_token=…`, `csrf_token=…`,
  `max_token: 5`.

## Assumptions and what happens if they fail

- **A secret does not start with `[redacted]`.** If it did, the pair rule would take it as already
  covered and would not cover it. Nothing produces a text like that except `scrub` itself.
- **`scrub` is not used for what is saved and used again.** It changes the text; it is for what
  is shown or logged. Today the log, `redact` (log, audit, reason of
  a run) and `SourceError` call it. If something used it on a text that is later executed (a
  saved query), it would damage it. There is no such case today; a task that needs it uses something else.
- **The probes of `scrubLeftovers` are enough.** They cover every way `scrub` cuts a value today.
  If a new rule cuts another way and nobody adds its probe, a connector's hider leaves
  in view the rest of a secret with that cut. The crossed test of
  `redaction.test.ts` catches it, if the new rule adds its form there ("For the tasks that follow").

## Why `core`'s is not used in the connectors' cleaners

`secretRedactor` (`packages/connectors/src/redaction.ts`) and the BigQuery connector's `createScrubber`
look for known secrets **by their value**: those of the connection, the access token, the
signed request. `scrub` looks for unknown credentials **by their shape**. They are different jobs and
they add up: neither repeats the other.

## For the tasks that follow

- A new secret name in a text: a line in `SECRET_TEXT_KEYS` (`log.ts`), with its case
  in `log.test.ts` ("credenciales en texto libre").
- A new rule in `scrub` that cuts a value another way: its probe in `SCRUB_PROBES`
  (`redaction.ts`) and its form in the crossed test of `redaction.test.ts` ("lo que el registro deja
  de una clave escrita como nombre y valor"). With the rule and without the probe, that test fails.
- Every new rule carries its 1 MiB case in `log.test.ts` ("scrub con un texto largo"), including
  one that starts recognizing something and does not finish.

## How it is tested

- `packages/core/src/log.test.ts`, 166 new tests:
  - each form asked for, in the message, in a field, in the message, the stack, the details and the
    cause of an error: the whole line does not bring the value (139 forms);
  - the four of the finding with the value `abc`;
  - what stays in view in 19 exact cases, including the address ones there already were;
  - 19 normal texts that stay the same, and two cases of what it covers too much;
  - passing twice leaves the same as passing once, also with a text cut at 4000 with `…`;
  - 22 cases of 1 MiB: 12 without matches (four of them are those that backtracked and took
    minutes with the previous rules), 5 with many and 5 that are a single value.
  - with the previous `scrub`, 143 of the 144 that are not 1 MiB fail (it was checked); that of
    the normal texts passes.
- `packages/connectors/src/redaction.test.ts`, 17 new tests: 12 difficult passwords (with space,
  `&`, `#`, quotes, line breaks, backslashes, signs) written in 16 ways, with `scrub` before the
  hider and after, through `SourceError` and through the whole line of a connector's log: no
  piece of 8 characters is left. With the new rules and the previous hider 7 of
  the 16 forms fail; with the previous `scrub` and the new hider all pass (it was checked). The JSON
  quoted twice with a password that brings `"` or `\` left a piece also with the previous code,
  and that test used only the passwords JSON writes the same. Since the review `scrub` covers the
  whole value and the test carries all the passwords (see "Changes from the review").

## Changes from the review (2026-11-20)

A review of its own (Fable 5.2, high effort). Two serious findings, each fixed with a
test that fails without the fix. The rest of what the PR claims was reproduced: with main's `scrub`
143 of the 144 tests that are not 1 MiB fail, with the new rules and main's hider
7 forms fail, and no rule grows faster than the length of the text (44 worst cases of its own,
from 64 KiB to 1 MiB).

### 1. A value between quotes with a backslash was cut at the first space

**What was happening.** "What it covers" said that a JSON quoted inside another text (`{\"token\":\"…\"}`)
was covered. That was only true if the value brought no spaces: `\"` did not count as a quote, the
value was read as an unquoted one and ended at the first space. Of
`{\"private_key\":\"-----BEGIN PRIVATE KEY-----\\nMIIE…` what was covered was `\"-----BEGIN` and the whole
key stayed in view; of `{\"token\":\"Bearer abc\"}`, the token. And a JSON quoted twice
(`\\\"password\\\":…`) was not recognized: behind the name a single backslash was accepted.

**What was done** (`log.ts`):

- Behind the name, the quote that closes it may bring any number of backslashes.
- A value that opens with a quote with a backslash is a quoted value. The backslashes of the opening quote
  say how many times the text was quoted: 1, 3, 7… With another count (two backslashes, for example) it is not
  an opening quote and the value still goes without quotes.
- The value ends at the quote of its same level (`closingEscapedQuote`). It is not guessed: quoting
  a text doubles its backslashes and adds one to each quote, so before the closing quote
  there are those same backslashes plus a multiple of `2 × (barras + 1)`, and before a quote that is
  part of the value, never. If it is not closed, it is covered up to the end, as with the other quotes.
- What is inside is covered and the rest stays: `{\"token\":\"[redacted]\",\"user\":\"ana\"}`. Before it
  ate the comma and what followed up to the first space.
- A badly written value, which brings inside a quote with the same backslashes as the closing one, is
  treated the same as with quotes without a backslash: stuck to a letter, a number or a `_` it is part of the
  value (`\"ab\"cd\"` is covered whole); followed by a sign, it closes it, and what follows stays
  (`\"ab\",cd\"` leaves `,cd\"`). This last is less than what the unreviewed PR covered when the
  rest brought no spaces: it covered up to the first space, by accident, and with it the neighboring
  fields. It is the same limit "What it does not cover" already says of quotes without a backslash.
- It still reads each stretch once: the new 1 MiB cases take less than 20 ms.

**In the hider** (`redaction.ts`): it is a new way of cutting a value, so it carries its
probes, as "For the tasks that follow" asks. Six more: the three quotes with one backslash and with
three. They matter when the password is written with fewer backslashes than the quotes around it (a JSON
built by hand): `scrub` cuts at the password's `\"` and the hider has to recognize the rest.
The crossed test carries four new forms and three more difficult passwords; without the probes the
four fail. Besides, the quoted JSON test is no longer limited to the passwords "JSON writes the same":
with a name before, `scrub` covers the whole value, so all go, quoted once, twice and three times.

**Assumption.** There is no probe for quotes with seven backslashes or more. If a password is written with fewer
backslashes than the quotes around it inside a JSON quoted three times, a piece stays in an
error message. It does not lose or corrupt data.

### 2. The start of a secret stayed in view if the cap cut right at the mark

**What was happening.** If a connection's secret brings its own credential (an address with its
password, a `host=… password=…`), `scrub` covers the password and leaves what comes before. The hider looks for
that already covered form and, in a message cut at 4000, also its start. With the new probes
that same form also appeared as a "remainder", with a `lead` that discounted everything up to the mark, and
that value overwrote the form's. A message cut inside the mark or right after left the
start: `https://robot:[redacted]…`, `host=db.interno.test user=lectora password=[redacted]…`.
With main's hider it did not happen (it was checked, also with the new `scrub`): it was of this
change.

**What was done.** The `lead` discounts the mark only when the remainder starts with it (there the mark
alone does not say whose it is). If the start of the secret goes before the mark, that start already
gives it away and nothing is discounted. Test: four secrets, cut at each point of their length.

### What the review checked and did not change

- **What it covers too much spoils nothing saved that is used again.** `scrub` and `redact`
  run in four places: the log, `SourceError`, the reason of a run (`job_run.error`)
  and the before and after of the audit. The last three are saved, covered forever, and are only
  shown; it is on purpose. No query, dataset version or configuration that is later
  executed goes through there. A precision: today no audit row saves SQL (it saves
  names, descriptions, notes and readable configuration), so the case of `where token =
  {{token}}` shows in the source message, not in the audit.
- **A normal text stays the same**: 50 common messages from Postgres, BigQuery and an API, in
  Spanish and English, and stacks with addresses.
- **The tests there were did not change** what they expect.

### What remains open (minor ones, they go to an issue)

- **Names the log covers as a field and not inside a text**: `secret_key`,
  `access_key`, `aws_secret_access_key`, `encryption_key`, `signing_key`, `master_key`,
  `passphrase`, besides those "What it does not cover" already names. It is one line per name.
- **The separator written with `%`** (`password%3Dabc`, `token%3Aabc`), as an address
  inside a parameter of another is left. The same an address with a password written with `%`
  (`postgres%3A%2F%2Fu%3Aclave%40h`), which already happened in main.
- **A key without quotes** behind `private_key:` or `private_key=`: `-----BEGIN` is covered and
  the rest stays. It asks for a rule by the shape of the block (`-----BEGIN … PRIVATE KEY-----`).
- **Signs of another width** (`password＝abc`, `password：abc`) and a zero-width space before the
  separator; a header split on two lines (`Authorization: Bearer` and the token below).
- **A token in the path of an address** (`/invite/<ficha>`, also inside `?next=`): no
  rule sees it. Today the app logs no addresses.
- **It covers too much with a strange shape**: `password == null` is left `password =[redacted] null`, and in a
  database query error `"token" = $1` loses the `$1`.
- **On rebuilding an error, `scrub` may eat the `…` of a cut message** inside a value
  (`token="abc…` is left `token="[redacted]`): it is no longer seen that it was cut. Nothing stays in view.
