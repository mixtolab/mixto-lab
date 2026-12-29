# 0030. Query parser: parameters, optional blocks and context variables

Date: 2026-11-18. Status: built and reviewed cold in another session on the same day, with the
plan's reviewer model; what the review changed is in "Changes from the review". Task 8 of
F1. What is marked as a proposal was not asked for.

What was asked: a parser that reads the text of a query with `{{nombre}}` parameters, optional
blocks `[[ ... ]]` and context variables the server sets (`{{user.email}}`,
`{{user.groups}}`, `{{workspace.timezone}}`, `{{now}}`), and builds the query for the source with
the values apart from the text. It is finished when the tests with the list of malicious
inputs are green.

## Decision

**A new package, `@mixto/query`** (proposal). It is the query engine: this task puts in the
parser and task 9 adds execution to it. It uses `@mixto/core` and `@mixto/connectors`, and nobody
imports it but the app. Four steps, each with its error:

1. `parseTemplate(texto, dialecto)`: reads the text and finds marks and blocks.
2. `checkTemplate(leído, declaraciones)`: each parameter the text names is declared and
   is used as its type calls for.
3. `resolveParameters(declaraciones, valores, contexto)`: checks the values whoever
   asks sends and leaves them in the single form of their common type.
4. `compileQuery(...)`: the final text, with one mark of the dialect per value, and the list of
   values in the order of their marks.

`prepareQuery` runs the four in order and also returns the stable form of the values and
of the context variables used, for the cache key (task 10) and the history's
fingerprint (task 9).

### What is written in the query

- `{{nombre}}`: a parameter. The name is `[a-z][a-z0-9_]{0,62}`, and can carry spaces
  inside the braces (`{{ nombre }}`). A date range is used by its two ends,
  `{{nombre.from}}` and `{{nombre.to}}`, both included.
- `{{user.email}}`, `{{user.groups}}`, `{{workspace.timezone}}`, `{{now}}`: the context
  variables. `user`, `workspace` and `now` cannot be a parameter's name: `{{user}}` or
  `{{user.otra}}` are an error, and whoever asks cannot send them as a value.
- `[[ ... ]]`: an optional block. It goes in whole only if all its parameters have a value; if
  not, it is left out whole. It names at least one parameter (context variables do not count),
  and does not go inside another.
- None of this is searched inside a quoted text, a quoted name or a
  comment. A parameter between quotes (`'{{nombre}}'`) is an error, because the value is never
  pasted into the text.
- A mark of the source written by hand outside quotes (`?`, `$1`, `@p1`, according to the
  dialect) is an error: the engine numbers the marks and one written by hand would take the value of
  another parameter (proposal).

Each problem of the text comes out with its code, line and column (`invalid_template`), without repeating
the text: `too_long`, `too_many_references`, `invalid_text`, `invalid_placeholder`,
`parameter_in_quotes`, `placeholder_in_text`, `unknown_context_variable`, `invalid_reference`,
`nested_block`, `unclosed_block`, `unmatched_block_end`, `empty_block`, `ambiguous_quoting`,
`too_complex`, `unknown_parameter`, `range_needs_part` and `part_not_allowed`.

### The values

Each parameter's declaration has the form a dataset saves (document
`dataset-definition` of task 12, agreed with that thread). While that PR had not reached `main`,
`@mixto/query` carried a copy of the type. Since the fix (2026-11-19) it uses that of
`core`, `DatasetParameter`, and also its lists of relative dates and ranges: it has no copy left.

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

- What does not come takes its default value. What comes as `null` is left without value even if
  it has a default one, so that a page can remove a filter (proposal).
- A required one without value, a value of another type or outside its validation cut the query.
  A value that was not declared also cuts (proposal). All problems come out together
  (`invalid_parameters`), each with the parameter's name and its code, never with the value.
- An empty list is the same as without value (proposal).
- Relative dates (today, yesterday, last N days, current week, month and year, and the
  previous period of equal length) are resolved with today's day in the workspace's time
  zone; from there on everything is day arithmetic, without hours.
- The values go in a plain object. A name like `__proto__` or `constructor` is just another
  name: if it is not declared, it cuts.

### The building

- One mark per value, in the dialect's style, with names `p1`, `p2`... In a source without
  parameters (`inline`), the value is written by `literal`, the connector's escape function, and
  what it returns is checked (not empty, without null character, without broken Unicode).
- A parameter without value outside a block goes as a null of its type (proposal). A list,
  as several values separated by commas, meant for `in ({{ids}})`. `{{user.groups}}` without
  groups goes as a text null (proposal).
- **What the engine puts or removes is not glued to the neighboring text** (proposal). Each value, each
  `[[`, each `]]` and each block that does not go in is separated by a space from what it has
  beside it, except next to a space, a comma or a parenthesis. Without this, removing `[[ ... ]]` from
  `-[[ ... ]]-` leaves `--` and comments out the rest of the line, a `-5` after a `-` too, and
  an `E` before a value changes how the source reads the backslashes that come.
- Cap of 10,000 values per query, counting each element of a list (`too_many_values`).

### Sources without parameters: all readings have to agree

With the source's own parameters, the value is never in the text: if the parser read a quote
wrong, at most the mark is left where the source does not expect it and the query fails.

In an `inline` source it is not so. If the parser believes a `{{a}}` is outside quotes and
the source reads it inside a text, the value written with `literal` closes that text and goes on as
query. Sources do not agree on how quotes and comments are read, and the
connector's dialect does not say it all. That is why, with `inline`, the text is also read with each
combination of these variants, and if any finds the marks in another place, the query is
rejected with `ambiguous_quoting` and the line and column where they start to differ:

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

Only the variants the text can change are tried (without a backslash, the first one
changes nothing), so a common query is read once or a few times. The work has a cap:
readings times characters up to 10 million; more than that is `too_complex` (proposal). The worst
case that passes the cap (some 2,300 characters that wake all the variants, without
differences) takes less than a second; a query without those marks, of any
length, is read only once more.

**A value does not go next to a quoted text** (proposal of the review). There are sources that
read two consecutive texts, separated only by spaces or line breaks, as one, and read
the second with the rules of the first. If the first carries backslash escapes and the
second is a value written by `literal` without them, a backslash of the value closes the
quotes and what follows is read as query. That is why, with `inline`, a mark that is left
after or before a quoted text, with nothing but spaces and comments in between,
is rejected with `ambiguous_quoting`. It is looked at in each reading, and with each optional block
put in and taken out.

### Caps

Query text: 100,000 characters and 1,000 marks. A text value: 100,000
characters, or less if the declaration says so. A list: 100 elements, or less. "Last N
days": up to 36,600. All are proposals.

## Proposals (they were not asked for)

- The own package `@mixto/query`, and the form in four steps.
- The explicit `null` that removes the default value; cutting at an undeclared value; the
  empty list as without value; the typed null outside a block; `{{user.groups}}` sorted,
  without repetition and as null if there are no groups; `{{now}}` to the second.
- Rejecting the source's marks written by hand.
- The reading with all variants in sources without parameters, with its work cap.
- The separation with spaces of what the engine puts or removes.
- Decimals without extra zeros on the right (`12.50` is `12.5`), so that the same value gives
  the same cache key.
- The caps and the codes of each problem.

## Changes from the review (2026-11-18)

Another session reviewed the parser from scratch, against ADRs 0022 and 0023 and with texts built at
random. The 199 tests passed and the repository's two automatic reviewers marked nothing.
What follows was found by attacking it; all was left with its test. What is marked as a proposal is from
the review and was not asked for.

- **A query text could keep the server busy for some ten seconds.** The line and
  column of each problem were computed by rereading the text from the start. A text of
  100,000 characters with a problem in each one (only `?` signs, or only `{{`) took between 9
  and 10 seconds, and meanwhile the server attends nobody else. Anyone
  who can run a query can send it. Now where each line starts is noted once: the same
  texts take less than 200 milliseconds. With too many marks (`too_many_references`) it cuts
  before building the parts.
- **`//` was not among the line comments.** There are sources that read it so. In a source
  without parameters, whoever leaves out a filter with `// and region = {{region}}` would have received the
  value written inside that comment, and a line break inside the value ends it: what
  follows is read as query. Now it is one more variant and is rejected as ambiguous.
- **`$etiqueta$` was only recognized with ASCII letters.** The tag follows the rules of a
  name without quotes, which admits other letters: `$año$ ... {{a}} ... $año$` passed as if the
  parameter were outside the text, in any reading.
- **A value next to a quoted text** (proposal). The above: in a source without
  parameters it is rejected. The building already separated with a space a value stuck to a quote,
  but a source that joins two consecutive texts is not stopped by the space.
- **Two hyphens stuck to a mark** (proposal). In a dialect that reads `--` as a comment
  only if followed by a space, `--{{a}}` was not a comment on reading, and the space the
  engine puts before each value turned it into a comment on building: the rest of the line was left outside
  the query, with the mark inside. With parameters apart the source rejected it for
  receiving more values than marks, but the query was no longer the one that was written. Now it is
  `ambiguous_quoting` in any source with that dialect, also if what is stuck is `[[` or `]]`.
- **`@P1` passed as text.** There are sources that do not distinguish capitals in the name of a
  mark: written by hand, it would have taken the value of `@p1`. Now it is rejected the same as `@p1`.
- **The error of undeclared values grew with whatever whoever asks sent**: one name per
  each key of the object, without cap. Now it names the first 20, like that of the text.
- Two forced type conversions in the reading of a relative range were replaced with
  checks.
- **A test with texts built at random** (proposal), with a fixed seed: 12,000 texts made
  of quotes, comments, marks and blocks. What the parser accepts is built with and without each
  value and read again with each possible reading: each value has to be left outside
  quotes and comments in all of them. Removing each fix above, it fails.

Reviewed and without changes:

- Context variables cannot be stepped on: a value called `user`, `user.email` or `now`
  cuts as undeclared; a parameter declared with those names cannot be written in the
  text (`{{now}}` is always the server's); and values are read only from the own
  keys of a plain object.
- `{{x.from}}` and `{{x.to}}` only hold in a range, which only accepts two dates that exist.
- `literal` receives only values that passed `isCommonValue` with their type, and what it returns is
  checked. The parser writes no names: when task 9 writes any, it goes with
  `quoteIdentifier`. Quoted names are read with the dialect's `identifierEscape`.
- `core` imports nobody, and `@mixto/query` declares the two packages it uses.

Noted, without change:

- **The dialect does not say how single-quoted texts are read.** The parser
  deduces it: it reads the backslash as escape if `identifierEscape` is `backslash`. There are sources
  where names are escaped by repeating the quote and texts carry a backslash. With
  parameters apart there is no risk of a value changing the query, but there a correct
  query with `'O\'Brien'` before a mark is rejected with `parameter_in_quotes`. Proposal
  for when such a connector arrives: that the dialect declare the escape of texts. It changes
  the connector's contract (ADR 0022), so the team decides it.
- With parameters apart, the reading is only the dialect's. If that reading is wrong and whoever
  writes the query puts by hand a mark of the source inside what the parser believes
  to be a text, that mark takes the value of a parameter. Only whoever writes
  the query can build it, and they already decide what is queried; whoever sends the values cannot.

## What it costs

- **The reading with variants rejects queries the source would understand well.** A backslash
  inside a text, a `#` or a `$$` in a source without parameters can be enough. The
  error says where, and it is almost always fixed by writing that part differently. It is the price of
  writing values in the text; with own parameters it does not happen.
- In a source without parameters, a long query that brings many of those marks goes over the work
  cap and is rejected (`too_complex`), even if it is not ambiguous.
- **The list of variants is not complete.** It covers the known differences between sources. The
  first defense is still `literal`, which the conformance suite tests in each connector.
- In a dialect that quotes names with brackets, a name that starts with `[` (`[[x]`) cannot
  be written: the parser reads it as a block.
- In any dialect, two consecutive brackets outside quotes are a block: a list
  inside another (`[[1, 2], [3, 4]]`) or an index inside another (`a[b[1]]`) are written with a
  space in between (`[ [1, 2], [3, 4] ]`, `a[b[1] ]`).
- In a source without parameters, a value cannot go next to a quoted text, even if the
  source joins them well: it is written with the text concatenation operator.
- In a dialect with named marks, `@p1` and its siblings are reserved for the engine.
- The spaces the engine adds change the final text a little. If the source gives an error with a
  position, the position is that of the final text, not of the one the person wrote.
- `{{now}}` changes every second: a query that uses it is almost never found in cache.

## For the tasks that follow

- **Task 9 (engine).** It uses `prepareQuery`. The server builds the context on each query:
  the email of whoever asks, the names of their groups in the space, the time zone and the
  first day of the week of the space, and the instant. The history's fingerprint comes from
  `normalized`, never from the values. An `inline` source delivers `literal` in its connector.
- **Task 10 (cache).** The key joins the query, `normalized` and `context` (the variables
  used, with their value). With `{{user.email}}` the key is per person.
- **Tasks 12 and 13 (datasets and editor).** The declaration is that of
  `dataset-definition`; `@mixto/query` uses that type, without copy. What a
  plain schema does not check of the declaration (repeated names, minimum over maximum) is checked
  on saving. A declared parameter the text does not use is not an error.
- **Each connector without parameters.** `literal` returns a single complete value: nothing that can
  be read as two things, or that depends on what it has beside it.

## How it is tested

- `malicious.test.ts` (146 tests), the list of malicious inputs: 32 hostile texts
  (quotes, backslashes, comments, parameter and block marks, Unicode line
  separators, full-width quotes, long texts) run against the two fake
  sources, the one that receives values apart and the one that receives them written in the text, and only
  bring the rows that are called exactly so. Besides: texts with null character or broken
  Unicode, numbers and dates that are not, enormous lists, context variables sent as
  a value, object names (`__proto__`, `constructor`), 21 queries a source without
  parameters could read another way, the work cap, that what the engine puts or removes
  not form something else with the neighboring text in any reading, and the texts built at random.
- `template.test.ts` (15), `compile.test.ts` (20), `parameters.test.ts` (20),
  `dates.test.ts` (14) and `context.test.ts` (5): the reading, the building in each dialect, each
  type of value, relative dates with time zones and clock changes, and the context.

## Change of task 26 (ADR 0066, 2026-11-20)

What "Noted, without change" left for the team was closed: the dialect declares how
single-quoted texts are escaped (`stringEscape`), apart from names. The parser reads
texts with that and quoted names with `identifierEscape`. For dialects that escape
texts and names the same nothing changes. The detail, in
[ADR 0066](0066-second-round-of-the-connector-contract.md).
