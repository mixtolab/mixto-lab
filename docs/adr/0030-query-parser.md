# 0030. Query parser: parameters, optional blocks and context variables

Phase and task: F1 · 8

Date: 2026-11-18. Status: built and reviewed cold in another session on the same day, with the plan's
reviewer model; what the review changed is in "Changes from the review". Task 8 of F1. Anything marked
as a proposal was not requested.

The request: a parser that reads the text of a query with `{{nombre}}` parameters, optional `[[ ... ]]`
blocks and context variables set by the server (`{{user.email}}`, `{{user.groups}}`,
`{{workspace.timezone}}`, `{{now}}`), and builds the query for the source with the values kept apart
from the text. It is done when the tests with the list of malicious inputs are green.

## Decision

**A new package, `@mixto/query`** (proposal). It is the query engine: this task contributes the parser
and task 9 adds execution to it. It uses `@mixto/core` and `@mixto/connectors`, and only the app imports
it. Four steps, each with its own error:

1. `parseTemplate(texto, dialecto)`: reads the text and finds placeholders and blocks.
2. `checkTemplate(leído, declaraciones)`: each parameter the text names is declared and is used as its
   type requires.
3. `resolveParameters(declaraciones, valores, contexto)`: checks the values the requester sends and puts
   them in the single form of their common type.
4. `compileQuery(...)`: the final text, with one dialect placeholder per value, and the list of values
   in placeholder order.

`prepareQuery` runs the four in order and also returns the stable form of the values and of the context
variables used, for the cache key (task 10) and the history fingerprint (task 9).

### What is written in the query

- `{{nombre}}`: a parameter. The name is `[a-z][a-z0-9_]{0,62}`, and may have spaces inside the braces
  (`{{ nombre }}`). A date range is used through its two ends, `{{nombre.from}}` and `{{nombre.to}}`,
  both inclusive.
- `{{user.email}}`, `{{user.groups}}`, `{{workspace.timezone}}`, `{{now}}`: the context variables.
  `user`, `workspace` and `now` cannot be parameter names: `{{user}}` or `{{user.otra}}` are errors, and
  the requester cannot send them as values.
- `[[ ... ]]`: an optional block. It goes in whole only if all its parameters have a value; otherwise it
  is left out whole. It names at least one parameter (context variables do not count), and cannot be
  nested.
- None of this is looked for inside a quoted string, a quoted name or a comment. A parameter inside
  quotes (`'{{nombre}}'`) is an error, because the value is never pasted into the text.
- A source placeholder written by hand outside quotes (`?`, `$1`, `@p1`, depending on the dialect) is an
  error: the engine numbers the placeholders, and a hand-written one would take another parameter's
  value (proposal).

Each problem in the text comes out with its code, line and column (`invalid_template`), without
repeating the text: `too_long`, `too_many_references`, `invalid_text`, `invalid_placeholder`,
`parameter_in_quotes`, `placeholder_in_text`, `unknown_context_variable`, `invalid_reference`,
`nested_block`, `unclosed_block`, `unmatched_block_end`, `empty_block`, `ambiguous_quoting`,
`too_complex`, `unknown_parameter`, `range_needs_part` and `part_not_allowed`.

### The values

Each parameter declaration has the form a dataset saves (task 12's `dataset-definition` document, agreed
with that thread). While that PR had not reached `main`, `@mixto/query` carried a copy of the type.
Since the fix (2026-11-19) it uses the one from `core`, `DatasetParameter`, and also its lists of
relative dates and ranges: it has no copy left.

| Declared type | Travels as                                       |
| ------------- | ------------------------------------------------ |
| `text`        | `text`                                           |
| `number`      | `decimal`, or `integer` if declared integer      |
| `boolean`     | `boolean`                                        |
| `date`        | `date`                                           |
| `date_range`  | two `date`, through `.from` and `.to`            |
| `list`        | several `text` or `decimal`, separated by commas |
| `choice`      | `text`, only if it is one of the options         |

The context variables: `user.email` and `workspace.timezone` as `text`, `user.groups` as
a list of `text` and `now` as `datetime` in UTC.

Rules:

- A value that is not sent takes its default. One sent as `null` is left without a value even if it has
  a default, so that a page can remove a filter (proposal).
- A required parameter without a value, or a value of another type or outside its validation, stops the
  query. So does a value that was not declared (proposal). All problems come out together
  (`invalid_parameters`), each with the parameter's name and its code, never the value.
- An empty list counts as no value (proposal).
- Relative dates (today, yesterday, last N days, current week, month and year, and the preceding period
  of equal length) are resolved from today's date in the workspace's time zone; from there on it is all
  day arithmetic, without hours.
- Values travel in a plain object. A name like `__proto__` or `constructor` is just another name: if it
  is not declared, the query stops.

### The building

- One placeholder per value, in the dialect's style, with names `p1`, `p2`... In a source without
  parameters (`inline`), the value is written by `literal`, the connector's escape function, and what it
  returns is checked (not empty, no null character, no broken Unicode).
- A parameter without a value outside a block goes as a null of its type (proposal). A list goes as
  several comma-separated values, meant for `in ({{ids}})`. `{{user.groups}}` with no groups goes as a
  text null (proposal).
- **What the engine adds or removes does not stick to the neighboring text** (proposal). Each value,
  each `[[`, each `]]` and each omitted block is separated by a space from what is next to it, except
  next to a space, a comma or a parenthesis. Without this, removing `[[ ... ]]` from `-[[ ... ]]-`
  leaves `--` and comments out the rest of the line, as does a `-5` after a `-`, and an `E` before a
  value changes how the source reads the backslashes that follow.
- A cap of 10,000 values per query, counting each list element (`too_many_values`).

### Sources without parameters: all readings have to agree

With the source's own parameters, the value is never in the text: if the parser misread a quote, at
worst the placeholder ends up where the source does not expect it and the query fails.

It is not so in an `inline` source. If the parser thinks a `{{a}}` is outside quotes and the source
reads it inside a string, the value written with `literal` closes that string and carries on as query.
Sources do not agree on how quotes and comments are read, and the connector's dialect does not say it
all. So, with `inline`, the text is also read with each combination of these variants, and if any of
them finds the placeholders elsewhere, the query is rejected with `ambiguous_quoting` and the line and
column where the readings start to differ:

- the backslash escapes inside every quote, or only in `E'...'`;
- `#` opens a line comment;
- `//` opens a line comment;
- `--` opens a comment only if followed by a space or a control character;
- a lone `\r` ends or does not end a line comment;
- block comments nest;
- what goes in `/*! ... */` is read as query;
- `$$...$$` and `$etiqueta$...$etiqueta$` are texts;
- `'''...'''` and `"""..."""` are texts;
- `q'[...]'` is a text with the chosen closing;
- backticks and brackets quote even if the dialect does not use them.

Only the variants the text can affect are tried (with no backslash, the first one changes nothing), so
an ordinary query is read once or a few times. The work is capped: readings times characters up to 10
million; beyond that it is `too_complex` (proposal). The worst case that stays within the cap (some
2,300 characters that trigger every variant, with no differences) takes under a second; a query without
those marks, of any length, is read only once more.

**A value does not go next to a quoted string** (proposal of the review). Some sources read two
consecutive strings, separated only by spaces or line breaks, as one, and read the second with the first
one's rules. If the first uses backslash escapes and the second is a value written by `literal` without
them, a backslash in the value closes the quotes and what follows is read as query. So, with `inline`, a
placeholder that ends up right after or before a quoted string, with nothing but spaces and comments in
between, is rejected with `ambiguous_quoting`. This is checked in each reading, with each optional block
both included and excluded.

### Caps

Query text: 100,000 characters and 1,000 placeholders. A text value: 100,000 characters, or fewer if the
declaration says so. A list: 100 elements, or fewer. "Last N days": up to 36,600. All are proposals.

## Proposals (they were not asked for)

- The separate `@mixto/query` package, and the four-step form.
- The explicit `null` that removes the default; stopping on an undeclared value; an empty list as no
  value; the typed null outside a block; `{{user.groups}}` sorted, without duplicates and null if there
  are no groups; `{{now}}` to the second.
- Rejecting source placeholders written by hand.
- Reading with all variants in sources without parameters, with its work cap.
- Separating with spaces what the engine adds or removes.
- Decimals without trailing zeros (`12.50` is `12.5`), so that the same value gives the same cache key.
- The caps and the code for each problem.

## Changes from the review (2026-11-18)

Another session reviewed the parser from scratch, against ADRs 0022 and 0023 and with randomly built
texts. The 199 tests passed and the repository's two automatic reviewers flagged nothing. What follows
was found by attacking it; everything got a test. What is marked as a proposal comes from the review and
was not requested.

- **A query text could keep the server busy for about ten seconds.** The line and column of each problem
  were computed by rereading the text from the start. A text of 100,000 characters with a problem in
  each one (only `?` signs, or only `{{`) took between 9 and 10 seconds, and meanwhile the server serves
  nobody else. Anyone who can run a query can send it. Now the start of each line is recorded once: the
  same texts take under 200 milliseconds. With too many placeholders (`too_many_references`) it stops
  before building the parts.
- **`//` was not among the line comments.** Some sources read it as one. In a source without parameters,
  someone who drops a filter with `// and region = {{region}}` would have had the value written inside
  that comment, and a line break inside the value ends it: what follows is read as query. Now it is one
  more variant and is rejected as ambiguous.
- **`$etiqueta$` was only recognized with ASCII letters.** The tag follows the rules of an unquoted
  name, which allows other letters: `$año$ ... {{a}} ... $año$` passed as though the parameter were
  outside the string, in every reading.
- **A value next to a quoted string** (proposal). The case above: in a source without parameters it is
  rejected. The building step already separated a value stuck to a quote with a space, but a source that
  joins two consecutive strings is not stopped by a space.
- **Two hyphens stuck to a placeholder** (proposal). In a dialect that reads `--` as a comment only when
  followed by a space, `--{{a}}` was not a comment when read, and the space the engine puts before each
  value turned it into one when built: the rest of the line fell outside the query, placeholder
  included. With separate parameters the source rejected it for receiving more values than placeholders,
  but the query was no longer the one written. Now it is `ambiguous_quoting` in any source with that
  dialect, also if what is stuck is `[[` or `]]`.
- **`@P1` passed as text.** Some sources ignore case in a placeholder's name: written by hand, it would
  have taken the value of `@p1`. Now it is rejected like `@p1`.
- **The undeclared-values error grew with whatever the requester sent**: one name per key of the object,
  without limit. Now it names the first 20, like the text one.
- Two forced type conversions in the reading of a relative range were replaced with checks.
- **A test with randomly built texts** (proposal), with a fixed seed: 12,000 texts made of quotes,
  comments, placeholders and blocks. What the parser accepts is built with and without each value and
  read again with every possible reading: each value has to end up outside quotes and comments in all of
  them. Removing any of the fixes above makes it fail.

Reviewed and without changes:

- Context variables cannot be overwritten: a value named `user`, `user.email` or `now` stops the query
  as undeclared; a parameter declared with those names cannot be written in the text (`{{now}}` is
  always the server's); and values are read only from a plain object's own keys.
- `{{x.from}}` and `{{x.to}}` are only valid on a range, which only accepts two existing dates.
- `literal` receives only values that passed `isCommonValue` with their type, and what it returns is
  checked. The parser writes no names: when task 9 writes one, it goes through `quoteIdentifier`. Quoted
  names are read with the dialect's `identifierEscape`.
- `core` imports nothing, and `@mixto/query` declares the two packages it uses.

Noted, without change:

- **The dialect does not say how single-quoted strings are read.** The parser infers it: it reads a
  backslash as an escape if `identifierEscape` is `backslash`. Some sources escape names by doubling the
  quote and strings with a backslash. With separate parameters there is no risk of a value changing the
  query, but there a correct query with `'O\'Brien'` before a placeholder is rejected with
  `parameter_in_quotes`. Proposal for when such a connector arrives: have the dialect declare how
  strings are escaped. It changes the connector contract (ADR 0022), so the team decides.
- With separate parameters, only the dialect's reading applies. If that reading is wrong and the query's
  author puts a source placeholder by hand inside what the parser takes to be a string, that placeholder
  takes a parameter's value. Only the query's author can build this, and they already decide what is
  queried; whoever sends the values cannot.

## What it costs

- **Reading with variants rejects queries the source would understand fine.** A backslash inside a
  string, or a `#` or `$$` in a source without parameters, can be enough. The error says where, and it
  is almost always fixed by writing that part differently. That is the price of writing values into the
  text; with native parameters it does not happen.
- In a source without parameters, a long query with many of those marks exceeds the work cap and is
  rejected (`too_complex`), even if it is not ambiguous.
- **The list of variants is not complete.** It covers the known differences between sources. The first
  defense is still `literal`, which the conformance suite tests on every connector.
- In a dialect that quotes names with brackets, a name starting with `[` (`[[x]`) cannot be written: the
  parser reads it as a block.
- In any dialect, two consecutive brackets outside quotes are a block: a list inside another
  (`[[1, 2], [3, 4]]`) or an index inside another (`a[b[1]]`) are written with a space in between
  (`[ [1, 2], [3, 4] ]`, `a[b[1] ]`).
- In a source without parameters, a value cannot go next to a quoted string, even if the source would
  join them correctly: it is written with the string concatenation operator.
- In a dialect with named placeholders, `@p1` and its siblings are reserved for the engine.
- The spaces the engine adds change the final text slightly. If the source reports an error with a
  position, the position is in the final text, not in what the person wrote.
- `{{now}}` changes every second: a query that uses it is almost never found in the cache.

## For the tasks that follow

- **Task 9 (engine).** It uses `prepareQuery`. The server builds the context for each query: the
  requester's email, the names of their groups in the space, the space's time zone and first day of the
  week, and the instant. The history fingerprint comes from `normalized`, never from the values. An
  `inline` source provides `literal` in its connector.
- **Task 10 (cache).** The key combines the query, `normalized` and `context` (the variables used, with
  their values). With `{{user.email}}` the key is per person.
- **Tasks 12 and 13 (datasets and editor).** The declaration is the one in `dataset-definition`;
  `@mixto/query` uses that type, without a copy. Whatever a plain schema does not check in the
  declaration (repeated names, minimum greater than maximum) is checked on save. A declared parameter
  the text does not use is not an error.
- **Each connector without parameters.** `literal` returns a single complete value: nothing that could
  be read as two things, or that depends on what is next to it.

## How it is tested

- `malicious.test.ts` (146 tests), the list of malicious inputs: 32 hostile texts (quotes, backslashes,
  comments, placeholder and block marks, Unicode line separators, full-width quotes, long texts) run
  against the two fake sources, the one that receives values separately and the one that receives them
  written into the text, and return only rows with exactly that name. Also: texts with a null character
  or broken Unicode, numbers and dates that are not, huge lists, context variables sent as values,
  object names (`__proto__`, `constructor`), 21 queries a source without parameters could read
  differently, the work cap, that what the engine adds or removes does not form something else with the
  neighboring text in any reading, and the randomly built texts.
- `template.test.ts` (15), `compile.test.ts` (20), `parameters.test.ts` (20), `dates.test.ts` (14) and
  `context.test.ts` (5): reading, building in each dialect, each type of value, relative dates with time
  zones and clock changes, and the context.

## Change of task 26 (ADR 0066, 2026-11-20)

What "Noted, without change" left for the team was closed: the dialect declares how single-quoted
strings are escaped (`stringEscape`), separately from names. The parser reads strings with that and
quoted names with `identifierEscape`. Nothing changes for dialects that escape strings and names the
same way. Details in [ADR 0066](0066-second-round-of-the-connector-contract.md).
