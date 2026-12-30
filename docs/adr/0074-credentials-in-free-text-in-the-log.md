# 0074. Credentials in free text in the log

Phase and task: F1

Date: 2026-11-20. Status: accepted, reviewed (see "Changes from the review", at the end). Fix (N4, secrets in the log). It touches a sensitive route
(`packages/connectors/src/redaction.ts`). Anything marked as a proposal was not requested.

## What was happening

1. **`scrub` only recognized URLs.** `scrub` (`packages/core/src/log.ts`) covered the password in a URL
   (`esquema://usuario:clave@`) and parameters named like a secret (`?token=`).
   `Authorization: Bearer …`, `token=…`, `password: …` and `api_key=…` came out whole in the message and
   in the text of an error (Codex P2 finding in another change). No code path that writes such texts was
   found: this is defense in depth.
2. **The two URL rules backtracked (found while writing the 1 MiB test).** With only 64 KiB, `a.a.a.…`
   took 1.6 s; `????…`, 2.2 s; `?tokentoken…` and `private-private-…`, 0.4 s. The time grew with the
   square of the length: with 1 MiB it took minutes, with the process frozen. A source message of that
   shape was enough: `SourceError` passes it through `scrub` before cutting it to 4000 characters.

## Decision

1. **Name and value pairs, from a list.** `SECRET_TEXT_KEYS` (`log.ts`) has `password`, `passwd`,
   `secret`, `token`, `api_key` and `private_key`, with a one-word value, and `authorization` and
   `cookie`, with a header value. Adding a name takes one line; the way it is searched for does not
   change.
   - **The name.** A name that ends in one from the list also counts: `access_token`, `refresh_token`,
     `client_secret`, `db_password`, `Proxy-Authorization`, `Set-Cookie`. Case does not matter, and each
     `_` may be `-` or be missing: `api_key`, `API-KEY`, `apiKey` and `apikey` are the same. A name
     followed by a letter does not count: `tokens`, `token_type`, `passwordless` and `cookies` are left
     unchanged.
   - **The separator.** After the name may come whatever closes it if it is quoted (a quote, with any
     backslashes before it, a `)` or a `]`: that is how Postgres reports the duplicated value of a
     unique key, `Key (api_key)=(…)`). Then, `=` or `:`, with spaces of the same line around (also
     U+00A0 and tabs). Proposal: also `=>` and `:=`, as other languages write a dictionary
     (`[password] => …`, `"password" => "…"`, `password := "…"`); without that, the value stayed
     visible.
   - **The quoted value** (`"`, `'` or `` ` ``) extends to the matching closing quote: the same
     character, with no backslash before it, and not attached to a letter, a number, a `_` or another
     identical quote (in `'it''s'` and `"ab"cd"` the middle quote is part of the value). If it is never
     closed, it is masked to the end of the text. The contents are masked and the quotes stay:
     `{"token":"[redacted]"}`.
   - **The unquoted value** extends to the first space, or to the end of the line for a header value:
     `Cookie: a=1; b=2` is left `Cookie: [redacted]`.
   - What the parameter rule already masked (the value starts with `[redacted]`) is not masked again:
     otherwise, it would swallow what follows (`?access_token=[redacted]#f` stays so).
2. **Postgres's key-by-key connection string has no rule of its own.** `host=… password=…
   dbname=…` and `password='… \' …'` are pairs from the list.
3. **The URL rules, rewritten without backtracking.** They give the same result in all the existing
   tests (`log.test.ts` and `redaction.test.ts`, without changing any). A parameter name is read as one
   whole run from the first `?` or `&` up to the `=`: it contains every name that starts further along
   in it, so it masks the same as before (`?pass?y=1` and `?a=b?token=c` included) without rereading the
   run from each `?`. One difference, in text that is not a real URL: a scheme before `://` is no longer
   required, so `1://u:clave@h` is also masked.
4. **No rule reads a stretch more than twice, even if it starts recognizing something and never
   finishes.** The value is scanned with fixed expressions (`\S*`, to end of line) or by hand (the
   quoted one), without backtracking. Measured: each 1 MiB case of the test, including those above, in
   less than 35 ms.
5. **The connectors' by-value redactor accounts for what the new rules leave behind.** A `SourceError`
   passes through `scrub` when it is built, before `secretRedactor` looks for the connection's secrets
   by their value. If `scrub` masks only the start of a secret (a password with a space after
   `password=`, or with its own quote inside a quoted value), the redactor no longer finds the whole
   value and the rest stays visible: with the new rules and the previous redactor, 7 of the 16 forms in
   the cross test left a fragment. `scrubLeftovers` already asked `scrub` what it leaves of a secret,
   using two probes (URL and parameter). Now there are seven (`SCRUB_PROBES`): the two from before,
   `token=`, `authorization: ` and one for each quote (thirteen since the review, which added the quotes
   with a backslash). A leftover with nothing of the secret after the mark is not searched for:
   `'[redacted]` is what any quoted value looks like, and searching for it would mask others.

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

- **Where an unquoted value containing a space ends.** `password: mi clave larga` masks `mi` and leaves
  `clave larga`. The same goes for a quoted value containing its own quote, without a backslash,
  followed by punctuation (`password="ab", cd"` leaves `, cd"`). `scrub` cannot know it. A connection's
  secrets are also masked by value by the redactor, using the probes above; an app secret written that
  way in a message is only half masked.
- **A value on the line after the name** (`token:` with the value below): the space after the separator
  does not cross a line break, so as not to mask the following line of arbitrary text.
- **A value without a separator**, like that of an XML element (`<password>…</password>`).
- **Names outside the list**, such as `pwd`, `credential`, `auth`, `jwt`, `signature` or `key` alone; a
  `Bearer …` without `Authorization:` before it; a bare token without a name. The log still masks those
  names when they are a field name (`SECRET_KEY`), not in the text.
- **A secret JSON-encoded twice** (JSON quoted inside another) that contains `"` or `\`: the connectors'
  redactor does not look for that form. This already happened before this change; it stays open.

## What it over-masks

- **SQL.** `where token = {{token}}` becomes `where token = [redacted]`, and
  `Invalid token: expected 3 parts` becomes `Invalid token: [redacted] 3 parts`: `scrub` does not know
  that the value is not a secret. It shows in the source message that a dataset editor receives
  (`SourceError` passes through `scrub`), in the reason of a failed run and in the before and after of
  the audit (`redact`). The audit is only shown (`settings/audit/page.tsx`): nothing uses it to restore
  or to compare, so no datum is lost or corrupted.
- **A header masks to the end of its line**: `Authorization: Bearer … (status 401)` loses the
  `(status 401)`.
- **An unclosed quoted value masks to the end of the text.**
- **A name that ends in one from the list but is not a secret**: `next_page_token=…`, `csrf_token=…`,
  `max_token: 5`.

## Assumptions and what happens if they fail

- **A secret does not start with `[redacted]`.** If it did, the pair rule would treat it as already
  masked and leave it. Nothing produces text like that except `scrub` itself.
- **`scrub` is not used on anything that is saved and reused.** It changes the text; it is for what is
  displayed or logged. Today the log, `redact` (log, audit, reason of a run) and `SourceError` call it.
  If something used it on a text that is later executed (a saved query), it would damage it. There is no
  such case today; a task that needs it uses something else.
- **The probes in `scrubLeftovers` are enough.** They cover every way `scrub` cuts a value today. If a
  new rule cuts another way and nobody adds its probe, a connector's redactor leaves visible the rest of
  a secret cut that way. The cross test in `redaction.test.ts` catches it, if the new rule adds its form
  there ("For the tasks that follow").

## Why `core`'s function is not used in the connectors' redactors

`secretRedactor` (`packages/connectors/src/redaction.ts`) and the BigQuery connector's `createScrubber`
look for known secrets **by their value**: those of the connection, the access token, the signed
request. `scrub` looks for unknown credentials **by their shape**. They are different jobs and
complement each other: neither duplicates the other.

## For the tasks that follow

- A new secret name in a text: a line in `SECRET_TEXT_KEYS` (`log.ts`), with its case
  in `log.test.ts` ("credenciales en texto libre").
- A new rule in `scrub` that cuts a value another way: add its probe to `SCRUB_PROBES` (`redaction.ts`)
  and its form to the cross test in `redaction.test.ts` ("lo que el registro deja de una clave escrita
  como nombre y valor"). With the rule and without the probe, that test fails.
- Every new rule carries its 1 MiB case in `log.test.ts` ("scrub con un texto largo"), including one
  that starts recognizing something and never finishes.

## How it is tested

- `packages/core/src/log.test.ts`, 166 new tests:
  - each requested form, in the message, in a field, and in the message, stack, details and cause of an
    error: the whole line does not contain the value (139 forms);
  - the four of the finding with the value `abc`;
  - what stays visible in 19 exact cases, including the existing URL ones;
  - 19 normal texts that stay unchanged, and two cases of over-masking;
  - running it twice gives the same result as running it once, also with a text truncated at 4000 with
    `…`;
  - 22 cases of 1 MiB: 12 without matches (four of them are those that backtracked and took
    minutes with the previous rules), 5 with many and 5 that are a single value.
  - with the previous `scrub`, 143 of the 144 non-1 MiB tests fail (checked); the normal-texts one
    passes.
- `packages/connectors/src/redaction.test.ts`, 17 new tests: 12 difficult passwords (with space, `&`,
  `#`, quotes, line breaks, backslashes, signs) written in 16 ways, with `scrub` before and after the
  redactor, through `SourceError` and through a connector's full log line: no 8-character fragment is
  left. With the new rules and the previous redactor 7 of the 16 forms fail; with the previous `scrub`
  and the new redactor all pass (checked). Twice-quoted JSON with a password containing `"` or `\` left
  a fragment with the previous code too, and that test used only the passwords JSON writes unchanged.
  Since the review `scrub` masks the whole value and the test uses all the passwords (see "Changes from
  the review").

## Changes from the review (2026-11-20)

A review of its own (Fable 5.2, high effort). Two serious findings, each fixed with a test that fails
without the fix. The rest of what the PR claims was reproduced: with main's `scrub` 143 of the 144 non-1
MiB tests fail, with the new rules and main's redactor 7 forms fail, and no rule grows faster than the
length of the text (44 worst cases of its own, from 64 KiB to 1 MiB).

### 1. A value in backslash-escaped quotes was cut at the first space

**What was happening.** "What it covers" said that a JSON quoted inside another text
(`{\"token\":\"…\"}`) was covered. That was only true if the value had no spaces: `\"` did not count as
a quote, the value was read as unquoted and ended at the first space. In
`{\"private_key\":\"-----BEGIN PRIVATE KEY-----\\nMIIE…` only `\"-----BEGIN` was masked and the whole
key stayed visible; in `{\"token\":\"Bearer abc\"}`, the token stayed visible. And twice-quoted JSON
(`\\\"password\\\":…`) was not recognized: only a single backslash was accepted after the name.

**What was done** (`log.ts`):

- After the name, its closing quote may carry any number of backslashes.
- A value that opens with a backslash-escaped quote is a quoted value. The backslashes of the opening
  quote say how many times the text was quoted: 1, 3, 7… With any other count (two backslashes, for
  example) it is not an opening quote and the value is treated as unquoted.
- The value ends at the quote of the same level (`closingEscapedQuote`). There is no guessing: quoting a
  text doubles its backslashes and adds one to each quote, so before the closing quote there are those
  same backslashes plus a multiple of `2 × (barras + 1)`, and before a quote that is part of the value,
  never. If it is not closed, it is masked to the end, as with the other quotes.
- The contents are masked and the rest stays: `{\"token\":\"[redacted]\",\"user\":\"ana\"}`. Previously
  it swallowed the comma and whatever followed up to the first space.
- A malformed value, containing a quote with the same backslashes as the closing one, is treated like
  unescaped quotes: attached to a letter, a number or a `_` it is part of the value (`\"ab\"cd\"` is
  masked whole); followed by punctuation, it closes the value, and what follows stays (`\"ab\",cd\"`
  leaves `,cd\"`). The latter masks less than the unreviewed PR did when the rest had no spaces: it
  masked up to the first space, by accident, and the neighboring fields with it. It is the same limit
  "What it does not cover" already states for unescaped quotes.
- It still reads each stretch once: the new 1 MiB cases take less than 20 ms.

**In the redactor** (`redaction.ts`): this is a new way of cutting a value, so it gets its probes, as
"For the tasks that follow" requires. Six more: the three quotes with one backslash and with three. They
matter when the password is written with fewer backslashes than the quotes around it (hand-built JSON):
`scrub` cuts at the password's `\"` and the redactor has to recognize the rest. The cross test adds four
new forms and three more difficult passwords; without the probes the four fail. Also, the quoted JSON
test is no longer limited to the passwords "JSON writes unchanged": with a name before it, `scrub` masks
the whole value, so all of them are used, quoted once, twice and three times.

**Assumption.** There is no probe for quotes with seven backslashes or more. If a password is written
with fewer backslashes than the quotes around it inside a triple-quoted JSON, a fragment stays in an
error message. No data is lost or corrupted.

### 2. The start of a secret stayed visible if the cap cut right at the mark

**What was happening.** If a connection's secret contains its own credential (a URL with its password, a
`host=… password=…`), `scrub` masks the password and leaves what comes before. The redactor looks for
that already-masked form and, in a message truncated at 4000, also for its start. With the new probes
that same form also showed up as a "leftover", with a `lead` that discounted everything up to the mark,
and that value overwrote the form's own. A message cut inside the mark or right after it left the start
visible: `https://robot:[redacted]…`, `host=db.interno.test user=lectora password=[redacted]…`. With
main's redactor it did not happen (checked, also with the new `scrub`): this change introduced it.

**What was done.** The `lead` discounts the mark only when the leftover starts with it (there the mark
alone does not say whose it is). If the start of the secret comes before the mark, that start already
identifies it and nothing is discounted. Test: four secrets, cut at each point of their length.

### What the review checked and did not change

- **Over-masking damages nothing that is saved and reused.** `scrub` and `redact` run in four places:
  the log, `SourceError`, the reason of a run (`job_run.error`) and the before and after of the audit.
  The last three are saved, masked permanently, and are only displayed; that is intentional. No query,
  dataset version or configuration that is later executed goes through there. One clarification: today
  no audit row saves SQL (it saves names, descriptions, notes and readable configuration), so the case
  of `where token = {{token}}` shows in the source message, not in the audit.
- **A normal text stays unchanged**: 50 common messages from Postgres, BigQuery and an API, in Spanish
  and English, and stacks with addresses.
- **The existing tests did not change** their expectations.

### What remains open (minor ones, left for an issue)

- **Names the log masks as a field but not inside text**: `secret_key`, `access_key`,
  `aws_secret_access_key`, `encryption_key`, `signing_key`, `master_key`, `passphrase`, besides those
  "What it does not cover" already names. It is one line per name.
- **The separator written with `%`** (`password%3Dabc`, `token%3Aabc`), as a URL inside another's
  parameter is written. The same for a URL with its password written with `%`
  (`postgres%3A%2F%2Fu%3Aclave%40h`), which already happened in main.
- **A key without quotes** behind `private_key:` or `private_key=`: `-----BEGIN` is masked and the rest
  stays. It needs a rule based on the shape of the block (`-----BEGIN … PRIVATE KEY-----`).
- **Full-width characters** (`password＝abc`, `password：abc`) and a zero-width space before the
  separator; a header split across two lines (`Authorization: Bearer` and the token below).
- **A token in a URL path** (`/invite/<ficha>`, also inside `?next=`): no rule sees it. The app logs no
  URLs today.
- **It over-masks some odd shapes**: `password == null` becomes `password =[redacted] null`, and in a
  database query error `"token" = $1` loses the `$1`.
- **When rebuilding an error, `scrub` may swallow the `…` of a truncated message** inside a value
  (`token="abc…` becomes `token="[redacted]`): you can no longer tell it was truncated. Nothing is left
  visible.
