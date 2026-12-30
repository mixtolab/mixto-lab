# 0151. The page document, version 1

Phase and task: F2 task 3

Date: 2026-11-25. Status: accepted, reviewed (boundary F2-1). F2 task 3, a one-off contract. Its summary
is approved by its separate review (the team, 25-Nov-2026): the second review approved it with changes,
reservation covered ("Second review", at the end).

## Context

A page is a JSON document and the sole source of truth: the viewer renders it as is, the F3 builder
edits it and the F5 agent writes it (internal log, "The page document"). The rationale sets five rules:
no code or SQL, errors with an address, versions with a conversion path, a layout per breakpoint, and
widgets by type and type version.

The repo already saves versioned documents (`defineDocument`, ADR 0005). `documents.contract.ts`'s rule
requires plain schemas, without `refine` or defaults, strict objects, and a frozen copy per version. So
what a plain schema cannot express (references, repeats, grid) is a separate check.

## What was decided

**1. Parts.** Code in `packages/core/src/page-document.ts`, registered as the `page` document.

| Part        | Fields                                                                                                                        |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Header      | `title`; and optional `description`, `icon` and `settings` (`refreshSeconds`, `maxWidth`)                                     |
| `datasets`  | local alias → `{ "id": "<uuid del dataset>" }`                                                                                |
| `variables` | name → variable with `type`, `default` (or `null`; the field one, never), and optional `label` and `remember`                 |
| `widgets`   | list with `id`, `type`, `typeVersion`, `layout` and `options`; and optional `title`, `data`, `visibleWhen` and `interactions` |

**2. What it cannot contain.** No code or SQL, no data (requested on open), no widget code (in the
registry), no fixed colors or measures (`maxWidth` is a theme size). Enforced in two layers:

- **Structure (the guarantee).** No field is executed or interpreted. Objects are strict, so a `sql` or
  `query` key gives `unknown_key`. Data operations are a closed list: group, aggregate, sort, limit and
  the calculated ratio, share and running total. None is written as a formula. References are names.
- **Warnings about text.** `scanForCode` walks all document texts, unknown keys' and `options`'
  included, and warns `code_not_allowed`, with `kind` `sql`, `script` or `markup`. Warnings go in a
  valid page's `warnings` and reject nothing ("Changes from the review", 1). Matched: SQL statement
  shapes, JavaScript functions, arrows or calls, `${…}` templates and HTML tags.
  - It is a heuristic. A false positive is one extra warning. A false negative is inert text, since
    nothing runs it.
  - Known false positive: a text that is exactly «select X from Y» or «delete from Y».
  - Known false negatives: `TRUNCATE x` without `TABLE`, and an alias at the end of the query.
  - Before matching, space runs collapse to one, and each free-text quantifier is capped (at most 400
    characters, for queries and tag attributes), so at most a few hundred steps per text position.
    Without collapsing spaces, «function» followed by 5,000 spaces took 22 s. Texts over the schema
    maximum (20,000) are not checked, being rejected already.

**3. Names.**

- Dataset alias, variable, parameter, slot, measure, area, event, comparison rule and widget id:
  `^[a-z][a-z0-9_]{0,39}$`, the same pattern as the parameters of a dataset.
- Widget type: `^[a-z][a-z0-9-]{0,39}$` (e.g. `kpi-card`), plus an integer `typeVersion` from 1. The
  document does not list types.
- A dataset is named by a local alias pointing to its `id`. Its name is unusable: unique only per folder
  (`dataset_workspace_folder_name_idx`) and changed by renaming. With aliases, importing a page into
  another workspace changes only that list.
- A value fed into a parameter, filter or another page is `{ "kind": "variable", "name": "periodo" }` or
  `{ "kind": "value", "value": … }`; into another page it may also be a chosen point's field,
  `{ "kind": "point", "field": … }`. Not a `$` text, which would force guessing when text is a
  reference.

**4. Format of an error.** `validatePage(raw)` returns `{ ok: true, page, upgradedFrom, warnings }` or
`{ ok: false, problems }`, and each problem looks like:

```json
{
  "path": "/widgets/0/layout/desktop/w",
  "reason": "too_large",
  "params": { "maximum": 12, "inclusive": true }
}
```

- `path` is a JSON Pointer (RFC 6901) over the document as received; root is `""`. `/` and `~` in keys
  are escaped `~1` and `~0`, so even invalid keys do not break paths.
- `reason` comes from a closed list: `STRUCTURE_PROBLEM_REASONS` in `documents-problems.ts`, common to
  all documents, and `PAGE_PROBLEM_REASONS`. Not Zod's code or message.
- `params` carries only plain JSON values.
- No text message. The screen translates `reason` and `params` with es and en keys; the agent reads them
  raw.
- Each unknown key gives one problem with its path. A missing key gives `required`, not "wrong type".
- No duplicate path and reason, capped at `MAX_DOCUMENT_PROBLEMS` = 100; beyond that the last problem is
  `too_many_problems`.

**5. Check order.**

1. Size: up to 1 MiB of JSON (`document_too_large`). Non-JSON gives `too_deep` or `not_json`.
2. Version: `missing_version` or `newer_version`. On failure, only that is reported.
3. Each widget's options, checked manually with the schema's rules (`optionProblems`). Failing ones
   reach the schema empty, so cost does not depend on how they fail.
4. Structure and what no field may carry (`scanDocument`: `__proto__`, unstorable text, over 32 levels,
   or over 16 inside `options`), together with step 3's.
5. `checkPage`'s cross rules, only if the whole structure passed, options included: duplicate id,
   undeclared dataset or variable, wrong variable type, box outside the grid, overlapping boxes (unless
   opposite visibility), missing or cyclic container, field the shape does not deliver (also the chosen
   point's and a field variable's candidates), inverted range, nonexistent date, misplaced `days`,
   elements of another type, default outside candidates, single-line text with control characters and
   map caps.

Over a broken structure references would be guesses, and an invented problem is worse than a second
pass. The test «las reglas cruzadas esperan a que la estructura pase» pins it down.

**6. Version.**

- This is version 1, frozen in `packages/core/schemas/page.v1.json`.
- Any shape change, even a new optional field, adds version N+1 with its conversion from N and examples
  in `fixtures/page/`. `documents.contract.test.ts` requires it.
- An earlier-version document is validated in its own version, with its shape's paths, and opens
  converted; `upgradedFrom` reports it.
- A version newer than the code is rejected with `newer_version`, `schemaVersion` and `currentVersion`,
  and nothing is saved over it.
- The earlier-version branch is tested with an invented document of two versions
  (`documents-problems.test.ts`).

**7. Layout.**

- Each widget has mandatory `layout.phone`, `layout.tablet` and `layout.desktop`, each `{x, y, w, h}`
  over 12 columns with `x + w ≤ 12`. `y` and `h` count rows; the renderer decides row height.
- Sections, tabs and panel are container widgets. A widget goes inside via
  `layout.parent: { widget, area }`. The document checks the container exists and there are no cycles.
- Two boxes in the same place (container and area) must not overlap at any breakpoint, unless their
  visibility is opposite ("Changes after the review (reservation)", 6).

**8. Data binding (`data`).**

- `dataset` (the alias) and `params` (parameter → value).
- `shape`, optional, with `filters`, `groupBy`, `measures`, `calculated`, `sort` and `limit` with
  `rest`. A filter with a `null` variable is not applied. Each operation requires its own value shape
  ("Changes from the review", 4).
  - A measure is `{ name, agg, field }`, or `{ name, agg: "count_rows" }` to count rows without a column.
    `count` counts the non-null values of its column.
  - With `groupBy` or `measures`, the shape delivers those plus calculated fields, and slots, sort and
    `compare.measure` are checked against them.
  - Calculated fields use measures or earlier calculated fields, never grouping columns.
  - Without `groupBy` or `measures` (a pre-aggregated dataset), the shape works on columns unknown to
    the document, unchecked until saving.
- `slots`: slot → list of fields, always a list. A `slots` or `sort` field may be a `field` variable
  (metric selector).
- `extra`, optional: name → another shape of the same dataset, `{ shape, slots, compare? }`, up to 10.
- `compare`, optional:
  - `against` is `previous_period`, `previous_year`, `shift` (with `amount` and `unit`), `rule` (a named rule
    of the workspace), `measure` (another measure of the same result) or `variable` (a variable of type
    `comparison`).
  - `rangeParam` says which parameter is shifted.
  - `until: "same_point"` (version 4, [ADR 0312](0312-a-comparison-is-calculated-like-the-figure.md)) compares a period in progress only up to
    the day that corresponds to today.

**9. Variables, visibility and interaction.**

- Variables can be of type `date_range`, `date`, `text`, `number`, `boolean`, `choice`, `list`,
  `comparison`, `granularity` or `field`. Date and range defaults are shaped like dataset parameters.
  Dates span years 1 to 9999.
- `visibleWhen` is a list of conditions, all of which must hold: `variable_in`, `variable_not_in`,
  `variable_set`, `variable_empty` or `group` (by group id).
- `interactions` is a list of actions, each with its triggering event `on`:
  - `set_variable`: a control writes a variable, or a cross-selection takes it `from` a chosen point's
    field, `{ "kind": "point", "field": … }`.
  - `clear_variables`.
  - `open_page`: navigation with context: `page` (an id) and `pass` (up to 50), values being a variable,
    fixed value or chosen point field.
- Two widgets in the same place may share a box if their visibility is opposite ("Changes after the
  review (reservation)", 6).

The rationale's **five-widget example**, written in full with these names, is in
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

`fixtures/page/v1-all-parts.json` uses every part: ten variable types, a tabbed container, filters,
calculated fields, a row count, a totals row in `extra`, the metric selector in a slot and sort,
comparison by variable and measure, group visibility, two opposite-visibility widgets in one box,
eight-level options, and cross-selection and navigation with the chosen point.

## What is assumed, and what happens if it fails

- **That no field is executed.** That is what "no code or SQL" rests on. If a later task executed or
  interpreted document text, `scanForCode`'s warning would not protect: that task breaks the rule and
  must change.
- **That 16 levels of `options` are enough.** A declarative chart with layers and axes, or a
  conditionally formatted table, reaches nine or ten. If not enough, raise it in a new version.
  Meanwhile the document is rejected with `too_deep` at the path, losing nothing.
- **That the manual `options` check matches its schema.** A test compares them value by value. If they
  ever diverged, only the cost bound is lost: a set-aside widget always carries its problem, and if not,
  `validatePage` revalidates the whole document. It never returns a page with emptied options.
- **That 1 MiB and 200 widgets are enough for a page.** The reference page has 27 types. If not enough,
  raise the cap in a new version.

## Proposals: what the plan did not ask for

- The `datasets` list with local alias.
- `kind` values instead of `"$variable"`.
- Slots always as a list.
- `maxWidth` as a size of the theme.
- The JSON Pointer format.
- The cap of problems.
- `control_character`.
- The three mandatory layouts.
- Containers as widgets with `parent`.

## For the tasks that follow

- **Task 4 (widget contract).** The document only requires `options` to be plain JSON: up to 16 levels,
  lists up to 500, texts up to 20,000 characters. Left to task 4:
  - each type's options schema, and that type and version exist;
  - which slots exist, with min and max counts;
  - which additional shapes (`extra`) a type accepts, under which names and slots;
  - which events a type emits, which carry a chosen point, and a container's areas;
  - option migration between type versions.

  A manifest must not declare a code, expression or formula option: that breaks this document's rule.
- **On saving (task 5).** Runs `validatePage` and also checks these exist in the workspace:
  - dataset `id`s, their columns and parameters;
  - groups, `open_page`'s page and the named comparison rule.

  A broken reference allows saving a draft but not publishing. `page_version`'s dataset list comes from
  `datasets`.
- **Tasks 6 and 7.** They implement `shape`, `extra` and `compare` as written here. Another form goes in
  version 2.
  - An additional shape is computed over the same cached result as the main one.
  - A field variable's value arrives via URL, bypassing this check: whoever resolves it (tasks 6 and 8,
    server side) rejects values outside `choices` and uses the default.
  - The schema already fixes each filter operation's value ("Changes from the review", 4).
- **Tasks 16 and 18 (declarative chart, text with dynamic values).** The document does not reject HTML
  tags or `${…}`, only warns. Making text execute nothing is those tasks' job: formatted text must be
  structured (or a Markdown subset), dynamic values must be `kind` references, not templates.
- **Tasks 9 and 10.** They render `layout` with `parent`, and carry variables to the URL and `remember`.
  - They evaluate `visibleWhen` with the semantics in "Changes after the review (reservation)", 6.
    Otherwise two widgets the document allows in one box could show at once.
  - Clearing a field variable (`clear_variables`) returns it to its default: it cannot be empty.
- **The editor (task 22 and F3)** translates each `reason` with es and en keys. A test must compare
  those keys with `STRUCTURE_PROBLEM_REASONS` and `PAGE_PROBLEM_REASONS`.
- **Third batch.** Drill-down, accompanying variables and views arrive as optional fields in version 2,
  with identity conversion.
- **Possible improvement.** Run cross rules over valid parts of structurally broken documents too,
  reporting everything in one pass.
- **The frozen copy weighs some 101 KB** (`wc -c packages/core/schemas/page.v1.json`: 103553 bytes).
  Each `options` level is now a named `$defs` entry; the weight is the shape, which `extra` repeats in
  full since Zod inlines the rest.

## Changes from the review

Reviewed by Fable 5.2 with high effort, on 2026-11-25, on `4c1d08d`. Four serious phase-level findings
(1 to 4), fixed in the round with tests red without the fix (28 total, in `page-document.test.ts`), and
one maintenance-level (5), a PR figure.

1. **The code detector no longer rejects: it warns.** It flagged ordinary prose as code: «Ventas =>
   Margen (%)», «<Todas las tiendas>», «JavaScript: uso por equipo», «Close the window. Open the
   report.», «Select a store from above», «Create user account (admin)». And it let
   `<svg/onload=alert(1)>`, `alert(1)` and `TRUNCATE ventas` through.
   - It also rejected values that must match data (filtering on category «<Sin asignar>»), which nobody
     can rewrite. And protected nothing there: variable values arrive via URL and never pass this check.
   - A heuristic cannot be contract: its expressions are not in the frozen copy, so tuning them would
     change which pages are valid without a new version.
   - Now `validatePage` returns warnings in `warnings` for valid pages. The structure is the guarantee.
     Rejecting a text shape would be an exact schema rule in a new version.
2. **A number list with a string reported another element's path.** `[1, "a"]` with `itemType: "number"`
   said «`/default/0` has to be text». The default was a union of two lists unaware of `itemType`. Now a
   single list of strings or numbers, and `item_type_mismatch` gives the element's path.
3. **Two things passed silently.** `scanDocument` now catches them in any field:
   - The key `__proto__` in a map (`variables`, `options`, `params`): Zod silently drops it, so the
     saved page differed from the received one. Gives `unknown_key` with its path.
   - Text with U+0000 or a lone surrogate: it validated but Postgres cannot store it in `jsonb` (checked
     on Postgres 16). Gives `unstorable_text`.
4. **Filters accepted meaningless values.** `between` with one value, `in` with a string and `eq` with a
   list validated, and task 6 would have had to reject saved pages. Now the schema enforces:
   - `eq`, `ne`, `gt`, `gte`, `lt`, `lte`: a single value (string, number or boolean; no `null`, that is
     `is_null` and `not_null`'s job), or a `text`, `number`, `boolean`, `choice`, `date` or
     `granularity` variable.
   - `in`, `not_in`: a list of 1 to 100 values, or a `list` variable.
   - `between`: a pair `[desde, hasta]`, or a `date_range` or `list` variable.
   - Another variable type gives `wrong_variable_type`, with `params.expected` now always a type list.
5. **A PR figure did not reproduce.** «Sin la revisión de cruces, falla 1»: 2 fail without `boxesCross`
   and 39 without `checkPage`. Corrected in the PR body.

`serializePage` said "ready to save" but only checks the schema: its comment now says so.

**Recorded, without a code change:**

- `checkPage` runs over the converted page. If version 2 changes a path, a v1 document's cross-rule
  problems would carry v2 paths. Version 2's author must run each version's cross rules on its own
  shape, or translate paths.
- Duplicate JSON keys are invisible here: `validatePage` receives the parsed object and `JSON.parse`
  keeps the last. If it matters, the text reader checks.
- `visibleWhen` by group is not a permission: the data route (task 8) must enforce it, not the browser.
- Tests do not cover three currently working edges: a single-day range, C1 control characters and
  U+2029.

## Approved summary

Approved **with changes and a reservation** by its separate review (Fable 5.2, high effort, 2026-11-25;
the team delegated approval on 25-Nov-2026). The changes are the first four of "Changes from the
review", already made. The reservation, at the end of the summary, is not fixed and needs a decision
before closing task 4. The valid summary is:

**Parts.** What it cannot contain: code, SQL, data, widget code or fixed colors or measures.

| Part        | Fields                                                                                                           |
| ----------- | ---------------------------------------------------------------------------------------------------------------- |
| Header      | `title`; and optional `description`, `icon` and `settings`                                                       |
| `datasets`  | alias → `{ id }`                                                                                                 |
| `variables` | name → `{ type, default, label?, remember? }`, in nine types                                                     |
| `widgets[]` | `id`, `type`, `typeVersion`, `layout`, `options`; and optional `title`, `data`, `visibleWhen` and `interactions` |

- `layout`: `phone`, `tablet` and `desktop` over 12 columns, plus `parent`.
- `data`: `dataset`, `params`, `shape`, `slots` and `compare`.
- The guarantee against code is structural: strict objects, closed operations, nothing executed. No
  field means code.
- `scanForCode` only warns (`warnings`) about SQL-, script- or markup-shaped text. It never rejects: a
  heuristic does not decide page validity.
- A filter requires its operation's value shape: comparisons one value; `in` and `not_in` a list;
  `between` a pair; and the variable type must fit.

**Names.**

- Widget: `id` with `^[a-z][a-z0-9_]{0,39}$`, unique; `type` with `^[a-z][a-z0-9-]{0,39}$`; and `typeVersion`.
- Dataset: a local alias declared in `datasets`, pointing to the uuid. The name is unusable: unique only
  per folder, and changeable.
- Variable: a key of `variables`. It is used as `{ "kind": "variable", "name": "periodo" }`.

**Format of an error.** It is `{ path, reason, params }`:

```json
{
  "path": "/widgets/0/layout/desktop/w",
  "reason": "too_large",
  "params": { "maximum": 12, "inclusive": true }
}
```

- `path` is a JSON Pointer over the document as received.
- `reason` comes from a closed list, not Zod.
- No text: the screen (es and en keys) or agent translates.
- Capped at 100 problems; beyond that the last is `too_many_problems`.
- The cross rules run only if the structure passed.
- In any field, known to the schema or not, rejected with path: key `__proto__` (`unknown_key`), text
  with U+0000 or a lone surrogate (`unstorable_text`), and over 32 levels (`too_deep`).

**Version.**

- This is v1, frozen in `schemas/page.v1.json`.
- Every shape change is version N+1, with conversion and examples.
- An old document opens converted (`upgradedFrom`).
- Newer than the code gives `newer_version` on `/schemaVersion`, with `schemaVersion` and
  `currentVersion`, and is never overwritten.

**Open to task 4.**

- The `options` schema of each type (here only plain JSON, of up to six levels).
- That type and version exist.
- The slots, the events, the areas of a container and the migration of options.
- No option may be code or a formula.

Existence of datasets, columns, groups and pages is checked on save (task 5).

**Reservation: what the first two batches require and v1 cannot express.** Not fixed or designed. Each
would force version 2 once its task needs it, so they are potential serious phase-level findings needing
a decision before closing task 4. None is solvable via `options`.

- A second shape of the same dataset per widget: a sparkline card's total or a table's totals row, for
  non-additive measures (average, distinct count, ratio). Tasks 12 and 13.
- Counting rows without a column (`measures[].field` is mandatory). Task 6.
- A variable in place of a field: the metric selector. Task 17.
- The chosen point's value as an `open_page` `pass` value: today it must first be written to a
  source-page variable. Task 17.
- Over six `options` levels: a layered declarative chart or a conditionally formatted table does not
  fit. Tasks 13 and 16.
- Two opposite-visibility widgets in one place give `overlap`: the rule ignores `visibleWhen`. Task 9.

**Version 2 already foreseen by the rationale** (optional fields, identity conversion): the third batch,
with level, trend, bands and accompanying variables.

## Changes after the review (reservation)

Built by: Opus 5.5, high effort, on 2026-11-25. The review approved the summary with a reservation: six
things the first two batches require and v1 could not express. No saved pages exist yet (tables arrive
with task 5) and v1 is not in main, so changing it is free; leaving it would force version 2 with
conversion once something was built on top. The orchestrator decided v1 must cover them before merging.
For that reason only, the frozen copy `page.v1.json` was regenerated.

Each has a valid document using it and invalid ones with exact path and reason, in
`page-document.test.ts` («la reserva: lo que la v1 deja nombrar» and `CASES`). The five-widget example
is unchanged and still validates; `v1-all-parts` uses all six.

### The six, and how they were left

**1. Another shape of the same dataset: `data.extra`.** Name → `{ shape, slots, compare? }`, up to 10.
Same dataset and parameters, computed over the same cached result. The shape is complete and inherits
nothing from the main one: a totals row repeats its filters, so an average or distinct count is computed
over rows, not by summing groups. Its slots, sort and comparison are checked against its own fields.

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
- The widget contract (task 4) decides which names each type accepts (`totals`, `trend`) and with which
  slots, since the manifest knows that, not the document. The document only provides the place.

**2. Counting rows: `{ "name": "tickets", "agg": "count_rows" }`.** Without `field`. Other aggregations
require it, and `count` still means "non-null values of that column".

- Invalid: `count_rows` with `field` gives `unknown_key` on `…/measures/0/field`; `count` without it,
  `required` on the same path.

**3. A variable in place of a field: type `field` variables.**

```json
"metrica": {
  "type": "field",
  "choices": [{ "field": "venta_neta", "label": "Venta neta" }, { "field": "unidades" }],
  "default": "venta_neta"
}
```

- Candidates are a closed list in the document, since the value arrives via URL, bypassing this check.
  The server (tasks 6 and 8) rejects values not listed and uses the default.
- It always has a value: `default` is a candidate (else `not_allowed`), never null. Clearing restores
  the default.
- It is used as `{ "kind": "variable", "name": "metrica" }` in `slots` and `sort[].field`, which read
  the shape's output. So a ranking with a metric selector sorts by the chosen metric. Each candidate
  must come out of the shape: a missing one gives `unknown_field` at the use's path, with `params.name`
  (the candidate) and `params.variable`. If the shape's fields are unknown (no `groupBy` or `measures`),
  that is deferred to saving, like other fields.
- It does not hold on input columns (`groupBy`, `measures[].field`, `filters[].field`): there it would
  change grouping or filtering, which is the third batch's breakdown switching.
- Invalid: another variable type in a field position gives `wrong_variable_type` with
  `expected: ["field"]`; a repeated candidate, `duplicate_name`; no default, `wrong_type`.

**4. The chosen point: `{ "kind": "point", "field": "tienda" }`.** A field of the clicked row in the
widget's main result. Valid in `open_page.pass` and `set_variable.from`.

- `set_variable.from` used to name a slot. Now it names a field like `pass`, so "the chosen value" is
  expressed one way. A slot can hold several fields; a field is unambiguous.
- The field must come out of the main shape (else `unknown_field`) and the widget must have `data` (else
  also `unknown_field`). Points are not allowed in dataset parameters: `not_allowed` on
  `…/params/tienda/kind`.
- The type declares which events carry a point (task 4). A point `pass` on an event without one is
  rejected via the registry.

**5. `options` of up to 16 levels, without losing the cost cap.**

- Each level is a named `$defs` entry (`pageOptionLevel0` to `pageOptionLevel15`). The frozen copy grows
  linearly, not exponentially, with levels. Inlined, each level repeated the one below twice, and 16 did
  not fit.
- The cap remains in the schema, and `scanDocument` also reports `too_deep` with `params.maximum: 16`,
  once per cause, at the first excess level's path.
- Cost is bounded by size (1 MiB), depth and lists up to 500. Measurement showed cost depended on how
  the document failed, not on the cap. At 16 levels it worsened: a 1 MiB document with a problem at the
  bottom of each chain took 4 s. One with 125,000 invalid keys could crash `validatePage` with
  `RangeError`, even at six levels: it happened in one of two runs of the previous round's code, and
  always with the guarding test if both fixes are removed.
  - Cause: when a nested value fails, Zod concatenates all branches' problems at every level above, and
    `problemsFromZod` appended them with `push(...lista)`.
  - Fix: `optionProblems` checks the schema's `options` rules manually in one pass. Zod only sees
    passing options; failing ones arrive empty, with the same paths for the rest.
  - The `push` no longer spreads the list.
  - In each level's union, lists and objects come first: a valid value matches the first branch.
- A test compares manual check and schema value by value on 26 values straddling each rule («las
  opciones se revisan igual que el esquema»).
- Invalid: 17 levels give `too_deep` on `/widgets/3/options/a/…/a`, with 16 `a`.

**6. Two widgets in the same box with opposite visibility do not give `overlap`.** Decided statically,
with `visibleWhen` semantics tasks 9 and 10 must honor:

- empty means null, empty list or empty string; `variable_set` is the opposite of `variable_empty`;
- `variable_in` holds if the value equals one of `values` (same JSON type and value) or, for a `list`
  variable, any element does;
- `variable_not_in` is the opposite of `variable_in`.
- no type coercion (`1` is not `"1"`), and whitespace-only text is not empty;
- for non-`list` variables, a list value meets no `variable_in`: elements are not examined
  (clarification of the second review; the fourth case depends on it).

Under these semantics two widgets are provably opposite, for any value including badly typed URL input,
when on the same declared variable:

1. one requires `variable_set`, the other `variable_empty`;
2. one requires `variable_empty`, the other a `variable_in` without null or empty string;
3. one requires a `variable_in` whose values are all within the other's combined `variable_not_in`;
4. the variable is not a list, and no value is common to all `variable_in` of both.

Not provable, so treated as potentially co-visible:

- groups, since a person can be in several;
- different variables, even if linked;
- two `variable_not_in`;
- a list variable in two `variable_in`;
- a `variable_in` with null or empty string vs `variable_empty`;
- a widget without conditions.

Tests: eight opposite pairs that validate and eight still giving `overlap`. One more with three widgets:
the first pair is opposite, the second not, and the second is reported. Each widget is summarized once
per variable and each pair decided once, so 200 widgets in one box cost under 0.2 s.

### What changed besides the six

- `set_variable.from` is a field of the point, not a slot (point 4).
- `field` is the tenth variable type, the only one without null.
- `options` is checked before the schema (`optionProblems`, point 5). Any failing option defers cross
  rules, like any broken structure. Each level's union order changed in the frozen copy.
- `documents-problems.ts`, common to all documents, changes three things:
  - non-finite numbers (`Infinity`, `NaN`) report `received: "non_finite_number"`;
  - `jsonTypeName` is exported;
  - `problemsFromZod` no longer uses `push(...lista)`.
- Dates span years 1 to 9999, without `Date`.
- `optionProblems`, like `checkPage`, reads documents with v1 paths. Version 2's author must give it
  each version's paths, or run it on its own shape.

### The minor ones of the report

- **K10, year under 100.** `0099-01-01` gave `invalid_date`, because `Date.UTC` reads those years as
  19xx. Dates are now checked without `Date`, years 1 to 9999. Year 0 does not exist in Postgres, where
  the date arrives as a parameter, and gives `invalid_date`. `datasets.ts`'s `isRealDate` has the same
  defect, pending, outside this task.
- **K10, two errors for one cause.** 40 levels in `options` gave `wrong_type` at level 7 and `too_deep`
  at 32. Now a single `too_deep`, at level 17.
- **K8.** `pass` had no cap. Now 50 (`too_many`), like variables.
- **K9.** `Infinity` (JSON `1e999`) said "expected number, received number". Now it says
  `received: "non_finite_number"`, and the same for `NaN`.
- **K6b.** Comment and ADR said 400 characters while markup used 500. Now 400, with a test on both sides
  of the edge.
- **K6a.** The `compuerta` block goes in the body with whatever the gate asks to declare. The space-run
  tests still go red only via the runner's timeout: a regression test, with no other way to observe it
  without timing.

### Sentences of the "Approved summary" that no longer hold

- «in nine types»: there are ten, with `field`.
- «`data`: `dataset`, `params`, `shape`, `slots` and `compare`»: plus `extra`.
- «here only plain JSON, of up to six levels»: they are 16.
- «more than 32 levels (`too_deep`)»: and more than 16 inside `options`.
- «The cross rules run only if the structure passed»: the options too.
- «Reservation: … It is not fixed or designed»: covered here.

### Summary for approval: what is new

Added to the "Approved summary", which otherwise still holds:

- **Variables.** Ten types. `field` carries `choices` (`{ field, label? }`, up to 50) and a `default` that is
  one of them, never null.
- **`data`.** Measures can be `count_rows`, without `field`. `slots` and `sort` accept a field variable,
  and its candidates must come out of the shape. `extra` names up to 10 more shapes of the same dataset,
  each `{ shape, slots, compare? }`, no inheritance.
- **Interactions.** The chosen point is `{ kind: "point", field }`, in `set_variable.from` and in `pass` (up to
  50 values).
- **`options`.** Up to 16 levels, checked manually before the schema with its rules.
- **Visibility.** `visibleWhen` semantics are above. Two widgets in one place may share a box only in
  the four provably opposite cases.
- **Open to task 4.** Which extra shapes each type accepts and with which slots, and which events carry
  a point.

### Cost, measured

With `pnpm exec tsx`, on this round's head: median and max of 5 `validatePage` runs, all under 1 MiB.
With the previous round's code (`770fddc`), the first three took 0.9 to 1.1 s, 2.2 to 2.5 s and 1.7 to
2.4 s; with bad `options` keys it sometimes crashed.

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

No test asserts timing; what is tested is that 125,000 bad keys no longer crash validation.

**The worst case found within caps takes 1.3 to 1.6 s** (second review): 40 widgets, each with 11 shapes
of 20 slots of 50 numbers, 953 KB, all maps and lists within caps. It took 1.26 s median and 1.29 s max
in a batch of 3 runs, and 1.27, 1.48 and 1.56 s in another, both within the turn. It does not crash and
is rejected with 100 problems, but it concatenates 440,000 to return 100. The table's documents take
0.36 s or less; this one was not in it. Reproduce from the repo root:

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

The fix is left as a maintenance issue, code untouched in this task: `problemsFromZod` should stop
converting at the problem cap. That does not bound Zod's prior concatenation; if insufficient, validate
each widget separately and stop past 100.

### Red without the fix

Removed one at a time, with
`pnpm --filter @mixto/core exec vitest run src/page-document.test.ts src/documents-problems.test.ts src/documents.contract.test.ts`:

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

Reviewed by Fable 5.2, high effort, 2026-11-25, on `5466e90`: only changes since the first review
(`git diff a9c84e1`). **Verdict on the new summary: approved with changes.** The changes are the four
rules below; three are made this round and the fourth is a sentence in `visibleWhen`'s semantics. The
valid summary is the "Approved summary" plus "Summary for approval: what is new", with these rules.

### Changes from the review

**Serious, phase-level: `validatePage` crashed on an invalid document under 1 MiB.** An invalid document
must return each error's path and reason, but these threw `RangeError`:

- a list variable with 150,000 empty lists in `default` (with 120,000 it did not crash);
- a widget with 9,000 slots of 50 numbers each.

The previous round had seen that crash inside `options` and fixed it there (`optionProblems`). The cause
was still in the rest of the document: Zod appends each map value's and list element's problems with
`push(...lista)`, and above about 125,000 in one part it exceeds the argument limit. Everything the
schema let grow uncapped ended up there: maps, whose key count Zod cannot cap (checked later, in
`checkPage`), and a variable's default list, which had no maximum. A capped list is unaffected: Zod
rejects it by length before examining any element.

Rules, implemented:

1. **Maps are bounded before the schema.** `mapProblems` checks the keys of `datasets` (50), `variables`
   (50), `data.params` (50), `slots` (20, also in each extra shape), `data.extra` (10) and `pass` (50).
   An oversized one gives `too_many` at its path, with the same `maximum` as before, and reaches the
   schema empty, its contents unexamined. As with options, cross rules wait (an emptied map would invent
   problems, e.g. a missing dataset). Those caps left `checkPage` and live in one place. `options` (100
   keys) stays in `checkPage`, since `optionProblems` already bounds its content.
2. **A list variable's default admits up to 100 elements**, like a filter list. The only change to the
   frozen copy `page.v1.json` (`maxItems: 100`).
3. **If the schema cannot concatenate the problems, the document is rejected rather than crashing.**
   `checkDocumentStructure` catches that `RangeError` and returns `too_many_problems` with `shown: 0`,
   no path. Applies to all documents using `documents-problems.ts`.
4. **`visibleWhen` semantics:** the two sentences added to point 6 (no type coercion; a list in a
   non-list variable meets no `variable_in`).

What is assumed: with all maps and lists within caps, what a widget can concatenate fits in one call: at
most about 75,000 problems (11 shapes with 50 filters of 100 values and 20 slots of 50 fields), computed
from the schema, not measured. The margin depends on the process stack, which is not ours. The
440,000-problem document spread over 40 widgets did not crash because Zod concatenates an object's
problems via its compiled path, without `push(...lista)`; where Zod does not compile (environments
forbidding `eval`), the bound is the whole document. Either way, if it fails rule 3 applies: the invalid
document is rejected with `too_many_problems`. Nothing is ever saved or lost.

Tests, red without the fix: «muchos problemas en una sola parte no hacen caer la validación»
(`page-document.test.ts`, 9 cases) and «un documento con más problemas de los que el esquema puede
juntar» (`documents-problems.test.ts`). With `5466e90`'s code, 10 fail, three with `RangeError`; without
rule 3 alone, 1. The existing test («125.000 claves inválidas no hacen caer la validación») missed it,
building the case only inside `options`.

This round changes two rows of "Red without the fix". Without the `pass` cap (K8), 2 fail, not 1
(measured). The caps of extra shapes, slots, parameters, datasets and variables moved from `checkPage`
to `mapProblems`, each with one more test; those rows were not re-measured. The other minor-finding rows
were rerun and match: K10, 1; K9, 2; K6b, 1.

### What was judged and holds

- **The six** express what the reservation required, and none puts widget-contract matters in the
  document: which `extra` names each type accepts, with which slots, and which events carry a point stay
  in task 4.
- **`set_variable.from` as a point.** One thing a slot expressed is lost: "the field in that slot". It
  matters when the slot holds a field variable: the point names a fixed field. Not needed today
  (cross-selection passes a dimension, and field variables are not allowed in `groupBy`); the third
  batch's breakdown switching will need `point.field` to accept a field variable: one more optional
  field in the foreseen version 2.
- **The four opposite-visibility cases** are correct under the written semantics, judged by reading the
  code case by case, without an executable test of the semantics: no pair was found that the validator
  calls opposite yet can show at once, with badly typed values, lists or several conditions on one
  variable. The third also holds with lists; the fourth does not, and the code excludes it.
- **The two checks of `options`.** The right way while the schema is Zod's: the cost comes from how Zod
  concatenates nested-union problems, unfixable from outside. Both now share constants (text length,
  list length, key pattern, levels); only the allowed types are written twice. No JSON value was found
  where they disagree. What was found is in "Minor ones".
- **`documents-problems.ts`.** Only pages use it today (`checkDocumentStructure` and `problemsFromZod`
  have no other caller): no other document changes behavior, and `non_finite_number` requires nothing of
  them.
- **The frozen copy** matches the code (contract test passes), and each minor finding of the first
  review goes red without its fix.

### Minor ones, not fixed (they go to the review report)

Classes follow the internal log's table.

- **K8, the cost with many problems within the caps.** With 40 widgets, each with 11 shapes of 20 slots
  of 50 numbers (953 KB), `validatePage` takes 1.3 to 1.6 s: the problem list grows uncapped while
  concatenating. Details, repro command and the maintenance-issue fix are in "Cost, measured".
- **K10, `isRealDate` of `datasets.ts`.** Reportedly has the under-100-years defect, per the builder.
  Unchecked by the review: outside the task's files.
- **K13, values that are not JSON in `options`.** Two copies of one rule. An object with an inherited
  prototype (`Object.create({ x: 1 })`) is rejected by the manual check (`wrong_type`, "expected object,
  received object") and accepted by the schema. A sparse list (`[1, , 3]`) is the reverse: the schema
  rejects it. Neither comes out of `JSON.parse`, and the comparison test lacks them.

Measured after the fix, within the turn: default list with 340,000 bad elements, 14 ms; widget with
9,000 slots, 16 ms; 200 widgets in one box with 10 conditions of 100 values each, opposite in pairs (785
KB), 227 ms median and 250 ms max. The overlap check is quadratic in a place's widgets, bounded by the
cap of 200.

## Note of 2026-11-25: what task 4 took

What this ADR leaves to task 4 (each type's options, type and version existence, slots, `extra`, point
events, areas and conversion) is set by ADR 0157. Pages are checked against types with
`validatePageWidgets` (`packages/widgets`), which runs `validatePage` first. For that `page-document.ts`
exports, behavior unchanged, `PAGE_MAX_SLOTS`, `PAGE_MAX_EXTRA_RESULTS`, `PAGE_SLOT_MAX_FIELDS`,
`PAGE_FIELD_ROLES` and `shapeFieldRoles`.

## Note of 2026-11-26: what task 5 took

What this ADR leaves to "On saving (task 5)" is set by ADR 0159: what is saved, what is not published
and which references are checked against the workspace.

**Note of 2026-11-26 (task 6, ADR 0160).** The shape engine now exists. Document v1 is unchanged. ADR
0160 gives what each operation does, in which order and with which types, and lists shapes v1 allows but
the engine cannot apply: `limit.rest` without `groupBy` or `measures`, a `sort` by a running total and a
calculated field that names a later one. Their fix goes into `validatePage`, in another change.

**Note of 2026-11-26 (fix, ADR 0167).** Problem shape and reason list are unchanged. Cap translation
changed: an integer outside the safe range is `too_large` or `too_small`, two caps on one side of a
field give one problem with the tighter one, and a cap from an origin without its own reason becomes
`invalid`.

## Note of 2026-11-26: what task 7 took

`compare` applies as written here, document unchanged. The named rule now exists (ADR 0162). Two things
the schema does not say, enforced when data is requested: a comparison variable's value may only name a
rule the page already names, and the shifted date dimension is the result's only one.

## Note of 2026-11-26: what task 10 took

URL variables, `remember`, `visibleWhen` semantics with external values and value shapes are set by
ADR 0178. Document v1 is unchanged; `page-document.ts` also exports, behavior unchanged, `checkVariable`,
`isStorableText`, `nameSchema` and the schemas of the date, range and comparison values.
