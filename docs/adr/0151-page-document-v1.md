# 0151. The page document, version 1

Date: 2026-11-25. Status: accepted, reviewed (boundary F2-1). F2 task 3, a one-time contract. Its summary is
approved by the review of its own (the team, 25-Nov-2026): the second review approved the summary with
changes, with the reservation covered ("Second review", at the end).

## Context

A page is a JSON document and is the only source of truth: the viewer draws it as it is, the F3 builder edits
it and the F5 agent writes it (the internal log, "The page document"). The rules the rationale sets are five:
no code or SQL, errors with an address, a version with its conversion path, a layout per breakpoint and widgets
by type and type version.

The repo already has a way to save versioned documents (`defineDocument`, ADR 0005). The rule of
`documents.contract.ts` requires plain schemas, without `refine`, without default values and with strict
objects, and a frozen copy per version. That is why what a plain schema cannot say (references, repeats, the
grid) goes in a separate check.

## What was decided

**1. Parts.** The code lives in `packages/core/src/page-document.ts`, as a registered `page` document.

| Part        | Fields                                                                                                                        |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Header      | `title`; and optional `description`, `icon` and `settings` (`refreshSeconds`, `maxWidth`)                                     |
| `datasets`  | local alias → `{ "id": "<uuid del dataset>" }`                                                                                |
| `variables` | name → variable with `type`, `default` (or `null`; the field one, never), and optional `label` and `remember`                 |
| `widgets`   | list with `id`, `type`, `typeVersion`, `layout` and `options`; and optional `title`, `data`, `visibleWhen` and `interactions` |

**2. What it cannot contain.** No code or SQL, no data (they are asked for on opening), no widget code (it
lives in the registry), no fixed colors or measures (`maxWidth` is a size of the theme). This is taken care of
in two layers:

- **Structure (the guarantee).** No field is run or interpreted. Objects are strict, so a `sql` or `query` key
  gives `unknown_key`. The operations on data are a closed list: group, aggregate, sort, limit and the
  calculated ratio, share and running total. None is written as a formula. References are names.
- **Warnings about text.** `scanForCode` walks all the texts of the document, also those of unknown keys and
  those of `options`, and warns with `code_not_allowed`, with `kind` `sql`, `script` or `markup`. The warnings
  go in `warnings` of a valid page and reject nothing ("Changes from the review", 1). What has the shape of a
  SQL statement, of a JavaScript function, arrow or call, of a `${…}` template or of an HTML tag.
  - It is a heuristic. A false positive is one warning too many. A false negative is inert text, because
    nothing runs it.
  - Known false positive: a text that is exactly «select X from Y» or «delete from Y».
  - Known false negatives: `TRUNCATE x` without `TABLE`, and an alias at the end of the query.
  - Before comparing, each run of spaces becomes a single one, and each quantifier over free text has a cap (at
    most 400 characters, that of the query and that of the attributes of a tag). So, for each position of the
    text at most a few hundred steps are tried. Without joining spaces, «function» followed by 5,000 spaces
    took 22 s. It does not check texts longer than the schema maximum (20,000), because those are already
    rejected.

**3. Names.**

- Dataset alias, variable, parameter, slot, measure, area, event, comparison rule and widget identifier:
  `^[a-z][a-z0-9_]{0,39}$`, the same pattern as the parameters of a dataset.
- Widget type: `^[a-z][a-z0-9-]{0,39}$` (for example `kpi-card`), plus an integer `typeVersion` from 1. The
  document does not enumerate types.
- A dataset is named by a local alias that points to its `id`. The dataset's name is no use: it is only unique
  per folder (`dataset_workspace_folder_name_idx`) and changes on renaming. With the alias, importing a page
  into another workspace changes only that list.
- A value that goes into a parameter, a filter or another page is `{ "kind": "variable", "name": "periodo" }`
  or `{ "kind": "value", "value": … }`; into another page a field of the chosen point can also go,
  `{ "kind": "point", "field": … }`. It is not a text with `$`, which would force guessing when a text is a
  reference.

**4. Format of an error.** `validatePage(raw)` returns `{ ok: true, page, upgradedFrom, warnings }` or
`{ ok: false, problems }`, and each problem is like this:

```json
{
  "path": "/widgets/0/layout/desktop/w",
  "reason": "too_large",
  "params": { "maximum": 12, "inclusive": true }
}
```

- `path` is a JSON Pointer (RFC 6901) over the document as it arrived; the root is `""`. A key with `/` or `~`
  is written `~1` or `~0`, so not even an invalid key breaks the path.
- `reason` comes from a closed list: `STRUCTURE_PROBLEM_REASONS` in `documents-problems.ts`, common to every
  document, and `PAGE_PROBLEM_REASONS`. It is not Zod's code or message.
- `params` carries only plain JSON values.
- There is no message in text. The screen translates `reason` and `params` with its es and en keys, and the
  agent reads them as they are.
- An unknown key gives one problem per key, with the path of the key. A missing key gives `required`, not
  "wrong type".
- The list does not repeat path and reason, and has a cap (`MAX_DOCUMENT_PROBLEMS` = 100). If there are more,
  the last problem is `too_many_problems`.

**5. The order of the check.**

1. Size: up to 1 MiB of JSON (`document_too_large`). If the document is not JSON, it gives `too_deep` or
   `not_json`.
2. Version: `missing_version` or `newer_version`. If it fails, only that is said.
3. The options of each widget, checked by hand with the schema's rules (`optionProblems`). Those that do not
   pass arrive empty at the schema, and so their cost does not depend on how they fail.
4. Structure and what no field can bring (`scanDocument`: `__proto__`, text that cannot be saved, more than 32
   levels, or more than 16 inside `options`), together with that of step 3.
5. The cross rules of `checkPage`, only if the structure passed whole, options included: repeated identifier,
   undeclared dataset or variable, variable of another type, box outside the grid, boxes that cross (unless
   with opposite visibility), container that does not exist or in a cycle, field the shape does not deliver
   (also that of the chosen point and the candidates of a field variable), range the wrong way round, date that
   does not exist, `days` misplaced, elements of another type, default value outside the candidates, one-line
   text with control characters and caps of the maps.

Over a broken structure, a reference would have to be guessed, and an invented problem is worse than a second
pass. The test «las reglas cruzadas esperan a que la estructura pase» pins it down.

**6. Version.**

- This is version 1, frozen in `packages/core/schemas/page.v1.json`.
- A change of shape, even if it only adds an optional field, adds version N+1 with its conversion from N and
  its examples in `fixtures/page/`. `documents.contract.test.ts` requires it.
- A document of an earlier version is validated in its own, with the paths of its shape, and opens converted.
  `upgradedFrom` says it.
- One of a version newer than the code is not accepted: it gives `newer_version` with `schemaVersion` and
  `currentVersion`, and nothing is saved over it.
- The earlier-version branch is tested with an invented document of two versions
  (`documents-problems.test.ts`).

**7. Layout.**

- Each widget carries `layout.phone`, `layout.tablet` and `layout.desktop`, all three mandatory. Each one is
  `{x, y, w, h}` over 12 columns, with `x + w ≤ 12`. `y` and `h` are counted in rows, and the renderer decides
  the height of a row.
- Sections, tabs and panel are container widgets. A widget goes inside one with
  `layout.parent: { widget, area }`. The document checks that the container exists and that there are no
  cycles.
- Two boxes of the same place (same container and area) do not cross at any breakpoint, unless their
  visibility is opposite ("Changes after the review (reservation)", 6).

**8. Data binding (`data`).**

- `dataset` (the alias) and `params` (parameter → value).
- `shape`, optional, with `filters`, `groupBy`, `measures`, `calculated`, `sort` and `limit` with `rest`. A
  filter whose variable is `null` is not applied. Each operation asks for its value ("Changes from the review",
  4).
  - A measure is `{ name, agg, field }`, or `{ name, agg: "count_rows" }` to count rows without a column.
    `count` counts the non-null values of its column.
  - With `groupBy` or `measures`, the shape delivers those fields plus the calculated ones, and the slots, the
    sort and `compare.measure` are checked against them.
  - A calculated field uses measures or earlier calculated fields, never a grouping column.
  - Without `groupBy` or `measures` (a dataset that already comes aggregated), the shape works on columns the
    document does not know, and they are not checked until saving.
- `slots`: slot → list of fields, always a list. A field of `slots` or of `sort` can be a variable of type
  `field` (the metric selector).
- `extra`, optional: name → another shape of the same dataset, `{ shape, slots, compare? }`, up to 10.
- `compare`, optional:
  - `against` is `previous_period`, `previous_year`, `shift` (with `amount` and `unit`), `rule` (a named rule
    of the workspace), `measure` (another measure of the same result) or `variable` (a variable of type
    `comparison`).
  - `rangeParam` says which parameter is shifted.

**9. Variables, visibility and interaction.**

- Variables can be of type `date_range`, `date`, `text`, `number`, `boolean`, `choice`, `list`, `comparison`,
  `granularity` or `field`. Date and range default values have the shape of dataset parameters. A date goes
  from year 1 to 9999.
- `visibleWhen` is a list of conditions that are all met: `variable_in`, `variable_not_in`, `variable_set`,
  `variable_empty` or `group` (by group id).
- `interactions` is a list of actions, each with the event `on` that fires it:
  - `set_variable`: a control writes a variable, or a cross selection takes it `from` a field of the chosen
    point, `{ "kind": "point", "field": … }`.
  - `clear_variables`.
  - `open_page`: navigation with context, with `page` (an id) and `pass` (up to 50), whose values are a
    variable, a fixed value or a field of the chosen point.
- Two widgets of the same place can occupy the same box if their visibility is opposite ("Changes after the
  review (reservation)", 6).

**The five-widget example** of the rationale, written whole with these names, is in
`packages/core/fixtures/page/v1-five-widgets.json` and validates. Its first widget:

```json
{
  "id": "w1",
  "type": "kpi-card",
  "typeVersion": 1,
  "title": "Venta neta",
  "layout": {
    "phone": { "x": 0, "y": 0, "w": 12, "h": 2 },
    "tablet": { "x": 0, "y": 0, "w": 6, "h": 2 },
    "desktop": { "x": 0, "y": 0, "w": 3, "h": 2 }
  },
  "data": {
    "dataset": "ventas_diarias",
    "params": { "rango": { "kind": "variable", "name": "periodo" } },
    "shape": { "measures": [{ "name": "venta_neta", "agg": "sum", "field": "venta_neta" }] },
    "slots": { "value": ["venta_neta"] },
    "compare": { "against": { "kind": "previous_year" }, "rangeParam": "rango" }
  },
  "options": { "format": "currency" }
}
```

`fixtures/page/v1-all-parts.json` uses all the parts: the ten variable types, a container with tabs, filters,
calculated fields, a row count, a totals row in `extra`, the metric selector in a slot and in the sort,
comparison by variable and by measure, visibility by group, two widgets in the same box with opposite
visibility, eight-level options, and cross selection and navigation with the chosen point.

## What is assumed, and what happens if it fails

- **That no field is run.** It is what holds up "no code or SQL". If a later task ran or interpreted a text of
  the document, the `scanForCode` warning does not protect it: that task breaks the rule and has to change.
- **That 16 levels of `options` are enough.** A declarative chart with layers and axes, or a table with
  conditional formatting, get to nine or ten. If they are not enough, they are raised in a new version.
  Meanwhile, the document is rejected with `too_deep` on the path, without losing anything.
- **That the hand check of `options` and its schema say the same.** A test compares them value by value. If one
  day they did not, what is lost is only the bounded cost: a set-aside widget always brings its problem, and if
  it did not, `validatePage` validates the whole document again. It never returns a page with the options
  emptied.
- **That 1 MiB and 200 widgets are enough for a page.** The reference page has 27 types. If it is not enough,
  the cap is raised in a new version.

## Proposals: what the plan did not ask for

- The `datasets` list with local alias.
- The values with `kind` instead of `"$variable"`.
- Slots always as a list.
- `maxWidth` as a size of the theme.
- The JSON Pointer format.
- The cap of problems.
- `control_character`.
- The three mandatory layouts.
- Containers as widgets with `parent`.

## For the tasks that follow

- **Task 4 (widget contract).** The document only requires that `options` be plain JSON, with up to 16 levels,
  lists of up to 500 and texts of up to 20,000 characters. Left to task 4:
  - the options schema of each type and that the type and its version exist;
  - which slots there are, with their minimum and maximum count;
  - which additional shapes (`extra`) a type accepts, under which name and with which slots;
  - which events a type emits, which bring a chosen point, and which areas a container has;
  - the migration of options between versions of the type.

  A manifest must not declare an option that is code, an expression or a formula: that breaks the rule of this
  document.
- **On saving (task 5).** It runs `validatePage` and also checks that these exist in the workspace:
  - the dataset `id`s, their columns and their parameters;
  - the groups, the page of `open_page` and the named comparison rule.

  With a broken reference it can be saved as a draft but not published. The list of datasets of `page_version`
  comes from `datasets`.
- **Tasks 6 and 7.** They implement `shape`, `extra` and `compare` as they are written here. If they need
  another form, it goes in version 2.
  - An additional shape is computed over the same cached result as the main one.
  - The value of a field variable arrives through the web address and does not go through this check: whoever
    resolves it (tasks 6 and 8, on the server) rejects a value that is not in `choices` and uses the default
    value.
  - Which value each filter operation asks for is already set by the schema ("Changes from the review", 4).
- **Tasks 16 and 18 (declarative chart, text with dynamic values).** The document does not reject HTML tags or
  `${…}`: it only warns. That the text runs nothing belongs to those tasks: formatted text has to be structured
  (or a subset of Markdown), and dynamic values, references with `kind` and not templates.
- **Tasks 9 and 10.** They draw `layout` with `parent`, and take the variables to the web address and to
  `remember`.
  - They evaluate `visibleWhen` with the semantics written in "Changes after the review (reservation)", 6. If
    they evaluated it another way, two widgets the document leaves in the same box could be seen at once.
  - Clearing a field variable (`clear_variables`) returns it to its default value: it cannot be left without a
    value.
- **The editor (task 22 and F3)** translates each `reason` with es and en keys. A test must compare those keys
  with `STRUCTURE_PROBLEM_REASONS` and `PAGE_PROBLEM_REASONS`.
- **Third batch.** Drilling down, accompanying variables and views come in as optional fields in a version 2,
  with an identity conversion.
- **Possible improvement.** Run the cross rules also over valid parts of a document with a broken structure, to
  give everything in a single pass.
- **The frozen copy weighs some 101 KB** (`wc -c packages/core/schemas/page.v1.json`: 103553 bytes). Each level
  of `options` is now a named definition in `$defs`; what weighs is the shape, which `extra` repeats whole,
  because Zod writes the rest inline.

## Changes from the review

Reviewed by Fable 5.2 with high effort, on 2026-11-25, on `4c1d08d`. Four serious ones of the phase (1 to 4),
fixed in the round with tests that go red without the fix (28 in all, in `page-document.test.ts`), and one of
maintenance (5), which is a figure of the PR.

1. **The code detector no longer rejects: it warns.** It marked ordinary prose as code: «Ventas => Margen (%)»,
   «<Todas las tiendas>», «JavaScript: uso por equipo», «Close the window. Open the report.», «Select a store
   from above», «Create user account (admin)». And it let through `<svg/onload=alert(1)>`, `alert(1)` or
   `TRUNCATE ventas`.
   - It also rejected values that have to equal a piece of data (a filter by the category «<Sin asignar>»),
     which nobody can rewrite. And it protected nothing there: the value of a variable arrives through the web
     address and never goes through this check.
   - A heuristic cannot be part of the contract: its expressions are not in the frozen copy, so tuning them
     would change which pages are valid without a new version.
   - Now `validatePage` returns the warnings in `warnings` when the page is valid. The guarantee is the
     structure. If a shape of text is to be rejected, it goes as an exact rule of the schema in a new version.
2. **A list of numbers with a text gave the path of another element.** `[1, "a"]` with `itemType: "number"`
   said «`/default/0` has to be text». The default value was a union of two lists that does not know
   `itemType`. Now it is a single list of texts or numbers, and `item_type_mismatch` gives the path of the
   element.
3. **Two things passed without error.** Now `scanDocument` catches them, in any field:
   - The key `__proto__` in a map (`variables`, `options`, `params`): Zod discards it without warning, and the
     saved page was not the one that arrived. It gives `unknown_key` with its path.
   - A text with U+0000 or with half a surrogate pair: it validated and Postgres does not save it in a `jsonb`
     (checked in Postgres 16). It gives `unstorable_text`.
4. **Filters accepted values without meaning.** `between` with a single value, `in` with a text and `eq` with a
   list validated, and task 6 would have had to reject already saved pages. Now the schema says it:
   - `eq`, `ne`, `gt`, `gte`, `lt`, `lte`: a single value (text, number or boolean; without `null`, that is what
     `is_null` and `not_null` are for), or a `text`, `number`, `boolean`, `choice`, `date` or `granularity`
     variable.
   - `in`, `not_in`: a list of 1 to 100 values, or a `list` variable.
   - `between`: a pair `[desde, hasta]`, or a `date_range` or `list` variable.
   - A variable of another type gives `wrong_variable_type`, and its `params.expected` is now always a list of
     types.
5. **A figure of the PR did not reproduce.** «Sin la revisión de cruces, falla 1»: 2 fail without `boxesCross`
   and 39 without `checkPage`. Corrected in the body of the PR.

`serializePage` said "ready to save" and only checks the schema: its comment says it now.

**Recorded, without a code change:**

- `checkPage` runs over the already converted page. With a version 2 that changes a path, the problems of the
  cross rules of a v1 document would come out with v2 paths. Whoever writes version 2 has to run the cross
  rules of each version over its shape, or translate the paths.
- A repeated key in the JSON text cannot be seen here: `validatePage` receives the already read object, and
  `JSON.parse` keeps the last one. If it matters, whoever reads the text checks it.
- `visibleWhen` by group is not a permission: the data route (task 8) has to enforce it, not the browser.
- The tests do not look after three edges that work today: a single-day range, the C1 control characters and
  U+2029.

## Approved summary

Approved **with changes and with a reservation** by the review of its own (Fable 5.2, high effort, 2026-11-25;
the team delegated the approval on 25-Nov-2026). The changes are the first four of "Changes from the review",
already made. The reservation is at the end of the summary: it is not fixed and asks for a decision before
closing task 4. The summary that holds is this:

**Parts.** What it cannot contain: code, SQL, data, widget code or fixed colors or measures.

| Part        | Fields                                                                                                           |
| ----------- | ---------------------------------------------------------------------------------------------------------------- |
| Header      | `title`; and optional `description`, `icon` and `settings`                                                       |
| `datasets`  | alias → `{ id }`                                                                                                 |
| `variables` | name → `{ type, default, label?, remember? }`, in nine types                                                     |
| `widgets[]` | `id`, `type`, `typeVersion`, `layout`, `options`; and optional `title`, `data`, `visibleWhen` and `interactions` |

- `layout`: `phone`, `tablet` and `desktop` over 12 columns, plus `parent`.
- `data`: `dataset`, `params`, `shape`, `slots` and `compare`.
- The guarantee against code is the structure: strict objects, closed operations and nothing that runs. No
  field means code.
- `scanForCode` only warns (`warnings`) of texts shaped like SQL, script or markup. It does not reject: a
  heuristic does not decide which page is valid.
- A filter asks for the value of its operation: compare, a single one; `in` and `not_in`, a list; `between`, a
  pair; and the variable has to be of a type that fits.

**Names.**

- Widget: `id` with `^[a-z][a-z0-9_]{0,39}$`, unique; `type` with `^[a-z][a-z0-9-]{0,39}$`; and `typeVersion`.
- Dataset: a local alias declared in `datasets`, which points to the uuid. The name is no use: it is only unique
  per folder and changes.
- Variable: a key of `variables`. It is used as `{ "kind": "variable", "name": "periodo" }`.

**Format of an error.** It is `{ path, reason, params }`:

```json
{
  "path": "/widgets/0/layout/desktop/w",
  "reason": "too_large",
  "params": { "maximum": 12, "inclusive": true }
}
```

- `path` is a JSON Pointer over the document as it arrived.
- `reason` comes from a closed list, not from Zod.
- There is no text: the screen (es and en keys) or the agent translates it.
- The cap is 100 problems, and if there are more, the last is `too_many_problems`.
- The cross rules run only if the structure passed.
- In any field, whether the schema knows it or not, these are rejected with their path: the key `__proto__`
  (`unknown_key`), a text with U+0000 or half a surrogate pair (`unstorable_text`) and more than 32 levels
  (`too_deep`).

**Version.**

- This is v1, frozen in `schemas/page.v1.json`.
- Every change of shape is a version N+1, with conversion and examples.
- An old document opens converted (`upgradedFrom`).
- One newer than the code gives `newer_version` on `/schemaVersion`, with `schemaVersion` and `currentVersion`,
  and is not saved over.

**Open to task 4.**

- The `options` schema of each type (here only plain JSON, of up to six levels).
- That the type and its version exist.
- The slots, the events, the areas of a container and the migration of options.
- No option can be code or a formula.

That the datasets, columns, groups and pages exist is checked on saving (task 5).

**Reservation: what the first two batches ask for and v1 does not let be named.** It is not fixed or designed.
Each one would force a version 2 as soon as its task needs it, so they are possible serious ones of the phase
that ask for a decision before closing task 4. None is solved through `options`.

- A second shape of the same dataset for a widget: the total of a card with a sparkline or the totals row of a
  table, when the measure does not add up (average, distinct count, ratio). Tasks 12 and 13.
- Counting rows without naming a column (`measures[].field` is mandatory). Task 6.
- A variable in the place of a field: the metric selector. Task 17.
- The value of the chosen point as a `pass` value in `open_page`: today it has to be written first in a variable
  of the source page. Task 17.
- More than six levels in `options`: a declarative chart with layers or a table with conditional formatting do
  not fit. Tasks 13 and 16.
- Two widgets in the same place with opposite visibility give `overlap`: the rule does not look at
  `visibleWhen`. Task 9.

**Version 2 already foreseen by the rationale** (optional fields, identity conversion): the third batch, with
level, trend, bands and accompanying variables.

## Changes after the review (reservation)

Built by: Opus 5.5, high effort, on 2026-11-25. The review approved the summary with a reservation: six things
the first two batches ask for and v1 did not let be named. There are no saved pages yet (the tables arrive with
task 5) and v1 is not in main, so changing it costs nothing; leaving it so forced a version 2, with its
conversion, as soon as something was built on top. The orchestrator's decision was that v1 cover them before
entering. For the same reason, and only for it, the frozen copy `page.v1.json` was written again.

Each one has a valid document that uses it and invalid documents with their exact path and reason, in
`page-document.test.ts` («la reserva: lo que la v1 deja nombrar» and `CASES`). The five-widget example did not
change and still validates; `v1-all-parts` uses all six.

### The six, and how they were left

**1. Another shape of the same dataset: `data.extra`.** Name → `{ shape, slots, compare? }`, up to 10. It uses
the same dataset and the same parameters, and is computed over the same cached result. The shape is complete
and inherits nothing from the main one: a totals row repeats its filters, and so an average or a distinct count
is computed over the rows and not by adding those of each group. Its slots, its sort and its comparison are
checked against its own fields.

```json
"extra": {
  "totals": {
    "shape": { "measures": [{ "name": "ticket", "agg": "avg", "field": "ticket" }] },
    "slots": { "values": ["ticket"] }
  }
}
```

- Invalid: an `extra` slot with a field its shape does not deliver gives `unknown_field` on
  `/widgets/1/data/extra/totals/slots/values/0`. Without `shape`, `required`. With eleven, `too_many` on
  `/widgets/1/data/extra`.
- It belongs to the widget contract (task 4) which names each type accepts (`totals`, `trend`) and with which
  slots, because the manifest knows that and not the document. The document only gives the place.

**2. Counting rows: `{ "name": "tickets", "agg": "count_rows" }`.** Without `field`. The other aggregations ask
for it, and `count` is still "non-null values of that column".

- Invalid: `count_rows` with `field` gives `unknown_key` on `…/measures/0/field`; `count` without it,
  `required` on the same path.

**3. A variable in the place of a field: the variable of type `field`.**

```json
"metrica": {
  "type": "field",
  "choices": [{ "field": "venta_neta", "label": "Venta neta" }, { "field": "unidades" }],
  "default": "venta_neta"
}
```

- The candidates are a closed list in the document, because the value of the variable arrives through the web
  address and does not go through this check. The server (tasks 6 and 8) rejects a value that is not in the
  list and uses the default value.
- It always has a value: `default` is one of the candidates (`not_allowed` if not) and does not admit null.
  Clearing it returns it to the default value.
- It is used as `{ "kind": "variable", "name": "metrica" }` in `slots` and in `sort[].field`, which read the
  shape's output. With that, a ranking with a metric selector is sorted by the chosen metric. Each candidate
  has to come out of the shape: if one is missing, `unknown_field` on the path of the use, with `params.name`
  (the candidate) and `params.variable`. If the shape does not know its fields (without `groupBy` or
  `measures`), that goes to saving, like the other fields.
- It does not hold on input columns (`groupBy`, `measures[].field`, `filters[].field`): there it would change
  what is grouped or filtered, which is the change of breakdown of the third batch.
- Invalid: a variable of another type in the place of a field gives `wrong_variable_type` with
  `expected: ["field"]`; a repeated candidate, `duplicate_name`; without a default value, `wrong_type`.

**4. The chosen point: `{ "kind": "point", "field": "tienda" }`.** It is a field of the row of the widget's main
result that the person clicked on. It holds in `open_page.pass` and in `set_variable.from`.

- `set_variable.from` named a slot. Now it names a field with the same form as `pass`, so that "the chosen
  value" is said in a single way. A slot can have several fields, and the field leaves no doubt.
- The field has to come out of the main shape (`unknown_field` if not) and the widget has to have `data` (if
  not, `unknown_field` too). A point does not hold in a dataset parameter: `not_allowed` on
  `…/params/tienda/kind`.
- Which events bring a point is said by the type (task 4). A `pass` with a point on an event that does not
  bring it is rejected with the registry.

**5. `options` of up to 16 levels, without losing the cost cap.**

- Each level is a named definition in `$defs` (`pageOptionLevel0` to `pageOptionLevel15`). The frozen copy
  grows with the levels and not with their power. Written inline, each level repeated twice the one below, and
  16 levels did not fit.
- The cap is still in the schema, and `scanDocument` says it too as `too_deep` with `params.maximum: 16`, a
  single time per cause, on the path of the first level that is over.
- What protects the cost is the size (1 MiB), the levels and the lists of up to 500. On measuring it it turned
  out that the cost depended on how the document failed, and not on the cap. With 16 levels it got worse: a
  document of 1 MiB with a problem at the bottom of each chain took 4 s. And one with 125,000 invalid keys
  could bring `validatePage` down with `RangeError`, also with six levels: it happened in one of two runs with
  the previous round's code, and always happens with the test that looks after it if the two fixes are
  removed.
  - The cause: when a value fails inside, Zod joins the problems of all the branches of each level above, and
    `problemsFromZod` added them with `push(...lista)`.
  - The fix: `optionProblems` checks by hand, in one pass, the same rules of the schema for `options`. Zod only
    sees the options that passed, and those that do not arrive empty, with the same paths for the rest.
  - The `push` no longer spreads the list.
  - In the union of each level, lists and objects go first: a valid value fits in the first branch.
- A test compares the hand check with the schema, value by value, on 26 values on both sides of each rule («las
  opciones se revisan igual que el esquema»).
- Invalid: 17 levels give `too_deep` on `/widgets/3/options/a/…/a`, with 16 `a`.

**6. Two widgets in the same box with opposite visibility do not give `overlap`.** It is decided without
evaluating anything, with a semantics of `visibleWhen` that tasks 9 and 10 have to meet:

- empty is null, the empty list or the empty text; `variable_set` is the opposite of `variable_empty`;
- `variable_in` is met if the value equals one of `values` (same JSON type and same value) or, with a variable
  of type `list`, if any of its elements does;
- `variable_not_in` is the opposite of `variable_in`.
- the comparison does not convert types (`1` is not `"1"`), and a text of only spaces is not empty;
- with a variable that is not of type `list`, a value that arrives as a list meets no `variable_in`: its
  elements are not looked at (clarification of the second review; the fourth case depends on it).

With that semantics it is known that two widgets are opposite, for any value of the variable, also a badly
typed one that arrives through the web address, when over the same declared variable:

1. one asks for `variable_set` and the other `variable_empty`;
2. one asks for `variable_empty` and the other a `variable_in` without null or empty text;
3. one asks for a `variable_in` whose values are all in the `variable_not_in` of the other, together;
4. the variable is not a list, and there is no value common to all the `variable_in` of the two.

It is not known, and they are treated as if they could be seen together:

- groups, because a person can be in several;
- different variables, even if they are linked;
- two `variable_not_in`;
- a list variable in two `variable_in`;
- a `variable_in` with null or empty text against `variable_empty`;
- a widget without conditions.

Tests: eight opposite pairs that validate and eight that still give `overlap`. One more with three widgets: the
first crossing is opposite and the second is not, and the second is said. Each widget is summarized once per
variable and each pair is decided once, so 200 widgets in the same box cost less than 0.2 s.

### What changed besides the six

- `set_variable.from` is a field of the point, not a slot (point 4).
- `field` is the tenth variable type, and the only one without null.
- `options` is checked before the schema (`optionProblems`, point 5). If any option does not pass, the cross
  rules wait, as with any broken structure. The union of each level changed order in the frozen copy.
- `documents-problems.ts`, common to all documents, changes in three things:
  - a number that is not finite (`Infinity`, `NaN`) is said `received: "non_finite_number"`;
  - `jsonTypeName` is exported;
  - `problemsFromZod` no longer uses `push(...lista)`.
- A date goes from year 1 to 9999, without `Date`.
- `optionProblems`, like `checkPage`, reads the document with v1 paths. Whoever writes version 2 has to give it
  the paths of each version, or run it over the shape of its own.

### The minor ones of the report

- **K10, year under 100.** `0099-01-01` gave `invalid_date`, because `Date.UTC` reads those years as 19xx. Now
  the date is checked without `Date`, from year 1 to 9999. Year 0 does not exist in Postgres, where the date
  arrives as a parameter, and gives `invalid_date`. `isRealDate` of `datasets.ts` has the same defect and stays
  pending, outside this task.
- **K10, two errors for one cause.** 40 levels in `options` gave `wrong_type` at level 7 and `too_deep` at 32.
  Now they give a single `too_deep`, at level 17.
- **K8.** `pass` had no cap. Now it has 50 (`too_many`), like the variables.
- **K9.** `Infinity` (JSON `1e999`) said "expected number, received number". Now it says
  `received: "non_finite_number"`, and the same for `NaN`.
- **K6b.** The comment and the ADR said 400 characters and the markup used 500. Now it uses 400, and a test
  looks at both sides of the edge.
- **K6a.** The `compuerta` block goes in the body with whatever the gate asks to declare. The tests of the run
  of spaces still go red only by the runner's deadline: it is a test that it does not go back, and there is no
  other way to see it without measuring time.

### Sentences of the "Approved summary" that no longer hold

- «in nine types»: they are ten, with `field`.
- «`data`: `dataset`, `params`, `shape`, `slots` and `compare`»: plus `extra`.
- «here only plain JSON, of up to six levels»: they are 16.
- «more than 32 levels (`too_deep`)»: and more than 16 inside `options`.
- «The cross rules run only if the structure passed»: the options too.
- «Reservation: … It is not fixed or designed»: it is covered here.

### Summary for approval: what is new

It is added to the "Approved summary", which still holds in the rest:

- **Variables.** Ten types. `field` carries `choices` (`{ field, label? }`, up to 50) and a `default` that is
  one of them, never null.
- **`data`.** Measures can be `count_rows`, without `field`. `slots` and `sort` accept a field variable, and its
  candidates have to come out of the shape. `extra` names up to 10 more shapes of the same dataset, each
  `{ shape, slots, compare? }`, without inheritance.
- **Interactions.** The chosen point is `{ kind: "point", field }`, in `set_variable.from` and in `pass` (up to
  50 values).
- **`options`.** Up to 16 levels, checked by hand before the schema with its same rules.
- **Visibility.** The semantics of `visibleWhen` is written above. Two widgets of the same place can occupy the
  same box only in the four cases in which they are known to be opposite.
- **Open to task 4.** Which additional shapes each type accepts and with which slots, and which events bring a
  point.

### Cost, measured

With `pnpm exec tsx`, on the tip of this round: median and maximum of 5 runs of `validatePage`, all under
1 MiB. Before, with the previous round's code (`770fddc`), the first three took 0.9 to 1.1 s, 2.2 to 2.5 s and
1.7 to 2.4 s; with bad keys in `options`, it sometimes crashed.

| Document                                          | Size   | Median | Maximum |
| ------------------------------------------------- | ------ | ------ | ------- |
| `options`: chains of 16 levels, valid             | 977 KB | 356 ms | 382 ms  |
| `options`: chains with a list too long            | 977 KB | 160 ms | 182 ms  |
| `options`: bad key at the bottom of each chain    | 977 KB | 30 ms  | 60 ms   |
| `options`: 125,000 bad keys                       | 978 KB | 46 ms  | 53 ms   |
| `options`: 110,000 `{x:1}` objects, valid         | 978 KB | 304 ms | 315 ms  |
| 90,000 variables that are not an object           | 959 KB | 214 ms | 252 ms  |
| 25,000 slots with a badly written variable        | 968 KB | 202 ms | 240 ms  |
| 6,000 additional shapes that fail                 | 986 KB | 68 ms  | 87 ms   |
| Visibility: 200 widgets in the same box, opposite | 424 KB | 159 ms | 167 ms  |

No test asserts it with a clock; what is tested is that 125,000 bad keys no longer bring validation down.

**The worst case found within the caps takes 1.3 to 1.6 s** (second review). It is 40 widgets, each with 11
shapes of 20 slots of 50 numbers: 953 KB, with all the maps and lists within their cap. It took 1.26 s of
median and 1.29 s of maximum in a batch of 3 runs, and 1.27, 1.48 and 1.56 s in another, both within the turn.
It does not crash and is rejected with its 100 problems, but it joins 440,000 to return 100. The documents of
the table take 0.36 s or less; this one was not in it. It is repeated from the repo root with:

```sh
pnpm --filter @mixto/core exec tsx -e '
const { validatePage } = require("./src/page-document.ts");
const d = JSON.parse(require("node:fs").readFileSync("fixtures/page/v1-five-widgets.json", "utf8"));
const slots = () =>
  Object.fromEntries(Array.from({ length: 20 }, (_, i) => ["s" + i, Array(50).fill(1)]));
const extra = () =>
  Object.fromEntries(Array.from({ length: 10 }, (_, k) => ["e" + k, { shape: {}, slots: slots() }]));
const w = d.widgets[1];
d.widgets = Array.from({ length: 40 }, (_, i) => ({
  ...w,
  id: "w" + i,
  data: { ...w.data, slots: slots(), extra: extra() },
}));
for (let n = 0; n < 3; n += 1) {
  const t = performance.now();
  const r = validatePage(d);
  const ms = Math.round(performance.now() - t);
  console.log(JSON.stringify(d).length, "bytes,", ms, "ms,", r.ok ? "ok" : r.problems.length);
}'
```

The fix stays as a maintenance issue, without touching the code in this task: that `problemsFromZod` stop
converting on reaching the cap of problems. It does not bound what Zod joins before; if that is not enough, the
next thing is to validate each widget separately and stop past 100.

### Red without the fix

Removed one by one, with `pnpm --filter @mixto/core exec vitest run src/page-document.test.ts
src/documents-problems.test.ts src/documents.contract.test.ts`:

| Without                                                   | Fail          |
| --------------------------------------------------------- | ------------- |
| the check of additional shapes                            | 2             |
| the cap of additional shapes                              | 1             |
| `count_rows` (the previous measure schema)                | 5             |
| the check of candidates against the shape                 | 2             |
| the default value among the candidates                    | 1             |
| the check of the point's field                            | 3             |
| the 16 levels (with 6)                                    | 3             |
| setting aside options that do not pass (Zod sees them)    | 20            |
| the hand check saying the depth                           | 2             |
| looking at visibility in crossings                        | 10            |
| each of the four opposite cases                           | 3, 1, 3 and 3 |
| the fourth case not holding with lists                    | 1             |
| the date without `Date` (K10)                             | 1             |
| the cap of `pass` (K8)                                    | 1             |
| `non_finite_number` (K9)                                  | 2             |
| the 400 characters of markup (K6b)                        | 1             |
| setting aside options and the `push` not spreading: crash | 20            |

## Second review

Reviewed by Fable 5.2 with high effort, on 2026-11-25, on `5466e90`: only what changed since the first review
(`git diff a9c84e1`). **Verdict of the new summary: approved with changes.** The changes are the four rules
below; the first three are made in this round and the fourth is a sentence of the semantics of `visibleWhen`.
The summary that holds is the "Approved summary" plus "Summary for approval: what is new", with these rules.

### Changes from the review

**Serious, of the phase: `validatePage` crashed with an invalid document of less than 1 MiB.** An invalid
document has to return the path and the reason of each error, and these threw `RangeError`:

- a list variable with 150,000 empty lists in `default` (with 120,000 it did not crash);
- a widget with 9,000 slots of 50 numbers each.

The previous round had seen that crash inside `options` and fixed it there (`optionProblems`). The cause was
still in the rest of the document: Zod adds the problems of each value of a map and of each element of a list
with `push(...lista)`, and with more than some 125,000 in a single part it goes past the argument limit. There
arrived everything the schema let grow without a cap: the maps, which in Zod cannot say how many keys they
admit (their cap was checked later, in `checkPage`), and the default list of a variable, which had no maximum.
A list with a maximum does not have the problem: Zod rejects it by its length before looking at a single
element.

Rules, made:

1. **Maps are bounded before the schema.** `mapProblems` checks the keys of `datasets` (50), `variables` (50),
   `data.params` (50), `slots` (20, also in each additional shape), `data.extra` (10) and `pass` (50). The one
   that goes over gives `too_many` on its path, with the same `maximum` as before, and arrives empty at the
   schema: what is inside is not looked at. As with options, the cross rules wait (with an emptied map they
   would invent problems, for example a missing dataset). Those caps left `checkPage`: they live in a single
   place. `options` (100 keys) stays in `checkPage`, because `optionProblems` already bounds its content.
2. **The default value of a list variable admits up to 100 elements**, like the list of a filter. It is the only
   change to the frozen copy `page.v1.json` (`maxItems: 100`).
3. **If the schema cannot join the problems, the document is rejected and does not crash.**
   `checkDocumentStructure` catches that `RangeError` and answers `too_many_problems` with `shown: 0`, without a
   path. It holds for all documents that use `documents-problems.ts`.
4. **Semantics of `visibleWhen`:** the two sentences added in point 6 (no type conversion, and a list in a
   variable that is not a list meets no `variable_in`).

What is assumed: with all the maps and lists within their cap, what a widget can join fits in one call. They are
at most some 75,000 problems (11 shapes with 50 filters of 100 values and 20 slots of 50 fields): it is a
calculation over the schema, estimated and not measured. The margin depends on the process stack, which is not
ours. Besides, the document of 440,000 problems spread over 40 widgets did not crash because Zod joins those of
an object through its compiled path, without `push(...lista)`; where Zod does not compile (an environment that
does not allow `eval`), the bound is the whole document. In both cases, if it fails what rule 3 says happens:
the document, which is invalid, is rejected with `too_many_problems`. Nothing is ever saved or lost.

Tests, red without the fix: «muchos problemas en una sola parte no hacen caer la validación»
(`page-document.test.ts`, 9 cases) and «un documento con más problemas de los que el esquema puede juntar»
(`documents-problems.test.ts`). With the code of `5466e90`, 10 fail, three of them with `RangeError`; without
rule 3 alone, 1 fails. The test that existed («125.000 claves inválidas no hacen caer la validación») did not
catch it because it built the case only inside `options`.

The table "Red without the fix" changes in two rows with this round. Without the cap of `pass` (K8), 2 fail and
not 1 (measured). The caps of additional shapes, slots, parameters, datasets and variables are no longer in
`checkPage` but in `mapProblems`, and each one has one more test; those rows were not measured again. The other
rows of the minor ones were repeated and match: K10, 1; K9, 2; K6b, 1.

### What was judged and holds

- **The six** let be named what the reservation asked for, and none puts into the document something of the
  widget contract: which `extra` names each type accepts, with which slots, and which events bring a point stay
  in task 4.
- **`set_variable.from` as a point.** One thing the slot said is lost: "the field that is in that slot". It
  matters when the slot carries a field variable: the point names a fixed field. Today it is not needed (cross
  selection passes a dimension, and field variables do not hold in `groupBy`); the third batch, with the change
  of breakdown, is going to need `point.field` to accept a field variable. It is one more optional field in the
  already foreseen version 2.
- **The four cases of opposite visibility** are correct with the written semantics. It is by reading the code,
  case by case, and without an executable test that evaluates the semantics: no pair was found that the
  validator declares opposite and that can be seen at once, neither with badly typed values, with lists, nor
  with several conditions on the same variable. The third holds also with lists; the fourth does not, and the
  code excludes it.
- **The two checks of `options`.** It is the correct way while the schema is Zod's: the cause of the cost is how
  Zod joins the problems of a nested union, and it cannot be removed from outside. Both now come from the same
  constants (text length, list length, key pattern, levels); the only thing written twice is which types hold.
  With JSON values none was found where they say differently. What was found is in "Minor ones".
- **`documents-problems.ts`.** Today only the page uses it (`checkDocumentStructure` and `problemsFromZod` have
  no other caller): no other document changes behavior, and `non_finite_number` asks for nothing in them.
- **The frozen copy** says the same as the code (the contract test passes), and each minor one of the first
  review goes red without its fix.

### Minor ones, not fixed (they go to the review report)

The classes are those of the internal log's table.

- **K8, the cost with many problems within the caps.** With 40 widgets, each with 11 shapes of 20 slots of 50
  numbers (953 KB), `validatePage` takes 1.3 to 1.6 s: the list of problems grows without a cap while it is
  joined. The detail, the command to repeat it and the fix that stays as a maintenance issue are in "Cost,
  measured".
- **K10, `isRealDate` of `datasets.ts`.** It would have the defect of years under 100, according to the builder.
  The review did not check it: it is outside the files of the task.
- **K13, values that are not JSON in `options`.** They are two copies of the same rule. With an object with an
  inherited prototype (`Object.create({ x: 1 })`), the hand check rejects it (`wrong_type`, "expected object,
  received object") and the schema accepts it. With a list with a hole (`[1, , 3]`) it is the other way round,
  and the schema rejects it. Neither comes out of `JSON.parse`, and the test that compares the two checks does
  not have them.

Measured after the fix, within the turn: the default list with 340,000 bad elements, 14 ms; the widget with
9,000 slots, 16 ms; 200 widgets in the same box with 10 conditions of 100 values each, opposite in pairs
(785 KB), 227 ms of median and 250 ms of maximum. The crossing check is quadratic in the widgets of a place, and
the cap of 200 bounds it.

## Note of 2026-11-25: what task 4 took

What this ADR leaves to task 4 (options of each type, that the type and its version exist, slots, `extra`,
events with a point, areas and conversion) is set by ADR 0157. The page is checked against the types with
`validatePageWidgets` (`packages/widgets`), which runs `validatePage` first. For that `page-document.ts`
exports, without changing its behavior, `PAGE_MAX_SLOTS`, `PAGE_MAX_EXTRA_RESULTS`, `PAGE_SLOT_MAX_FIELDS`,
`PAGE_FIELD_ROLES` and `shapeFieldRoles`.

## Note of 2026-11-26: what task 5 took

What this ADR leaves to "On saving (task 5)" is set by ADR 0159: what is saved, what is not published and which
references are checked against the workspace.

**Note of 2026-11-26 (task 6, ADR 0160).** The shape engine now exists. Document v1 did not change. What each
operation does, in which order and with which types is in ADR 0160, which also says shapes that v1 allows to
be written and the engine cannot apply: `limit.rest` without `groupBy` or `measures`, a `sort` by a running total
and a calculated field that names a later one. Their fix goes in `validatePage`, in another change.

**Note of 2026-11-26 (fix, ADR 0167).** The shape of a problem and the list of reasons did not change. The
translation of the caps changed: an integer outside the safe range is `too_large` or `too_small`, two caps on
the same side of a field give a single problem with the one that presses most, and a cap of an origin without a
reason of its own comes out `invalid`.

## Note of 2026-11-26: what task 7 took

`compare` is applied as it is written here, without changing the document. The named rule now exists (ADR 0162).
Two things the schema does not say and that are met on asking for the data: the value of a comparison variable
can only name a rule the page already names, and the date dimension that is shifted is the only one of the
result.

## Note of 2026-11-26: what task 10 took

The variables in the web address, `remember`, the semantics of `visibleWhen` with values from outside and the
shape of a value are set by ADR 0178. Document v1 did not change; `page-document.ts` also exports, without
changing its behavior, `checkVariable`, `isStorableText`, `nameSchema` and the schemas of the date, range and
comparison values.
