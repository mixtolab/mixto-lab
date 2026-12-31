# 0157. The widget contract, its registry and its suite

Phase and task: F2 · 4

Date: 2026-11-25. Status: accepted, reviewed (boundary F2-1). F2 task 4, a one-off contract. The first
separate review approved the summary with changes (the team, 25-Nov-2026); the second approved it with
changes again and required two serious findings closed before merging, done 2026-11-26 (see "Second
review"); the third approved it with changes, made in its round (see "Third review"). The valid summary
is the body's, and "Approved summary" says the same. Anything marked as a proposal was not requested.

## Context

The F2 rationale ("The widget definition") requires widget types declared like F1 connectors: with a
manifest, the viewer and builder knowing no widget by name. Page document v1 (ADR 0151) leaves
type-dependent matters to this task:

- each type's `options` schema, and that type and version exist;
- slots, with min and max counts;
- accepted extra shapes (`data.extra`), with names and slots;
- emitted events, which carry a chosen point, and container areas;
- option conversion between type versions.

## What was decided

Code in `packages/widgets/src/`: `manifest.ts` (declaration and its check), `registry.ts`, `page.ts`
(pages against types) and `suite.ts` (contract suite). Mock types and frozen copies in `src/testing/`.

**1. A definition has four parts.**

| Part       | What it is                                                                                                                                                                  |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manifest` | Plain data: `contract` (currently 1), `type`, `version` (the current one), `name` and `description` in es and en, `icon`, `category` and `exports` (`csv`, `xlsx`, `image`) |
| `versions` | One declaration per type version, 1 to N without gaps                                                                                                                       |
| `upgrades` | N to N+1 conversion, one for each N below current                                                                                                                           |
| `load`     | Loads the component. Only the renderer calls it, not registration or validation                                                                                             |

**2. What each version declares.**

- `size`: minimum and recommended grid `{ w, h }` per breakpoint. Used by editor and agent; validation
  does not reject smaller boxes (proposal: see "For the tasks that follow").
- `data`: `null` for data-less types. Otherwise `required`, `compare` (comparison allowed), `slots` and
  `extra`.
  - A slot declares label, `min` (0 = optional) and `max` (up to 50), accepted roles (`dimension`,
    `measure`) and column types (`DATASET_COLUMN_TYPES` of core).
  - An extra shape declares label, whether mandatory, whether it admits `compare`, and its slots.
  - The document's caps apply: 20 slots, 10 extra shapes (`PAGE_MAX_SLOTS`, `PAGE_MAX_EXTRA_RESULTS`,
    exported from `page-document.ts`, not copied).
- `events`: name → `{ label, point, value }`. `point`: whether it carries the chosen point. `value`:
  variable types the event can write with its own value (a control's); empty means none.
- `areas`: `null`, or fixed (`{ kind: "fixed", names }`, labeled), or from an option
  (`{ kind: "option", option: "tabs", key: "id" }`: a list of objects with that mandatory string).
- `options`, a strict Zod object. Each top-level option is mandatory or has a default (`.default()`)
  that passes its own schema.
- `optionLabels`: es and en labels for each option by path (`tabs`, `tabs.*.label`), exactly one each.
- `valueLabels`: es and en labels for each closed-list value, by path and value, exactly one each (added
  after review).

**3. What a type cannot declare.**

- Options the frozen copy cannot describe: transforms, `refine`, rewritten or coerced values, recursion,
  objects passing unknown keys, or non-JSON values. Nor text patterns or formats outside the approved
  list (after review). Gives `options_not_plain` with `params.detail` at the option's path. Since the
  second review it is decided by an allowlist, not a denylist: each node type, each definition field and
  its permitted values (`WIDGET_OPTION_NODES`). Anything absent fails.
- More slots, extra shapes or fields per slot than the document allows.
- An option naming a field or variable with free text. Use `optionFieldRef()`
  (`{ kind: "field", field }`) and `optionVariableRef()` (`{ kind: "variable", name }`), shaped like
  document references (proposal). The page recognizes references by value shape, not schema marks: any
  `options` object exactly `{ kind: "field", field }` or `{ kind: "variable", name }` is checked,
  declared or not. Types cannot use those two shapes otherwise: `reserved_shape` checks it (after
  review).
- Code, expressions or formulas in options. **Nothing checks this automatically:** a heuristic cannot
  decide what is code (rejected by 0151's review). Each widget's review covers it, and `scanForCode`
  still warns about document texts.

**4. Names and versions.** The type is `^[a-z][a-z0-9-]{0,39}$` (`WIDGET_TYPE_PATTERN`, the document's)
and version an integer 1 to 1000, the document's `typeVersion`. A document naming an unregistered type
gives `unknown_widget_type` on `/widgets/i/type`; one requesting a newer version than the type's gives
`newer_type_version` on `/widgets/i/typeVersion`, with `typeVersion` and `currentVersion`. Never
silently accepted or truncated. Names not starting with `x-` belong to the catalog; external types are
named `x-<autor>-<tipo>` (after review).

**5. The page against the types: `validatePageWidgets(raw, registry)`.** Runs `validatePage` and, only
if the whole page passed, checks each widget against **its own version's** declaration, using the
received document's paths. Same format: `{ path, reason, params }`, capped at 100.

| What                       | Problem                                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `options`                  | Zod's structure reasons, on `/widgets/i/options/…` (`not_allowed`, `unknown_key`, `required`…)                      |
| References in `options`    | `unknown_field` (field not from the main shape) or `unknown_variable`                                               |
| `data` without a data type | `data_not_allowed`; a data-requiring type without data, `required`                                                  |
| Slots                      | `unknown_slot` (with `allowed`), `required`, `too_few`, `too_many`, `wrong_role`                                    |
| `extra`                    | `unknown_extra`, `required` if mandatory; its slots like the main ones                                              |
| `compare`                  | `compare_not_allowed`, on main or extra                                                                             |
| Events                     | `unknown_event`; `event_without_point` (point in `from` or in `pass`); `event_without_value`; `wrong_variable_type` |
| Containers                 | `not_a_container`, `unknown_area` (with `allowed`), `duplicate_name` on repeated areas                              |

- A field's role comes from the shape: `groupBy` is a dimension; measures and calculated fields are
  measures (`shapeFieldRoles`, exported from core: one computation for document and contract). A field
  variable is checked per candidate. Without `groupBy` or `measures` the document does not know the
  fields and nothing is checked: deferred to save, as in 0151.
- Slot column types are not checked here, being unknown to the document. Saving checks them (task 5),
  with the registry.

**6. Type version and its conversion.** Every published version has a frozen copy (`freezeVersion`) of
what a document can name in it: the options schema (input JSON Schema with defaults, plus its full rules
in `optionRules`: see "Changes from the review"), slots (`min`, `max`, roles, types), extra shapes,
events (`point`, `value`) and areas. Labels and size are excluded, being correctable without a new
version. So changing a default, a slot's max or an event in place, which alters how saved pages read,
fails in the suite (`frozen_mismatch`).

- Changing a version means adding N+1 with its declaration, frozen copy and N to N+1 conversion.
- The conversion takes and returns the type-controlled parts (`WidgetParts`: `options`, `data` and
  `interactions`). It leaves identity, layout, title and visibility alone. A proposal: the plan said "of
  options", but options alone could never rename a slot or event.
- On validation, an earlier-version widget is validated in its own version, converted, and the whole
  converted page revalidated. If conversion throws or leaves the page invalid it gives
  `type_upgrade_failed` on `/widgets/i/typeVersion`: a type error, the saved page unchanged. The
  response lists upgraded widgets (`upgradedWidgets`).
- Conversion keeps a container's areas, lest children be orphaned. The suite checks it with examples.

**7. The registry.** `createWidgetRegistry()`: `register`, `get`, `require`, `parseOptions`, `list`.
Registration checks the whole definition (`reviewWidgetDefinition`) without running loading or
conversions. After review, `register` asks for the type's origin (`origin`) and keeps its own copy of
the definition. Since the second review that copy comes from what was checked, not a second read of the
definition, and options are validated with a schema built from the frozen copy (`parseOptions`): no
author function reaches the validator. An invalid type throws `validation_failed` with its problems; a
repeated one, `conflict` with `duplicate_widget_type`. The cap is 500 types (the catalog has 49): the
excess one throws `conflict` with `registry_full` and is not added, leaving the registered ones
untouched. `describeWidget` returns a type's declaration as plain data, with the options schema as JSON
Schema, for the API, F3 panel and F5 agent.

**8. The suite: `checkWidgetContract(definition, harness)`.** The harness brings the frozen copies and
examples per version (`{ parts, variables? }`). It looks, in order, at: the definition; that each frozen copy
equals its version; that each version has an example and that it validates inside a page of one widget, in
its version and without converting (after the review); that the conversion of each example gives exactly its
pair of the next version and removes no areas; and that the component loads within its deadline (5 s by
default, cut by the suite). The problems have a path inside the definition or the harness
(`/versions/1/options`, `/examples/2/basic/parts`); those of an example carry the reason of the page. A real
type runs it in its test with its `schemas/<tipo>.v<N>.json`.

**9. The cost, for every type.** The options schema is written by the author of the type, and may have no
caps. The contract does not trust it (the time of a regular expression was closed after the review, with the
list of approved patterns):

- the document already bounds `options` (1 MiB, 16 levels, lists of 500);
- `safeParse` of the type's schema goes in a `try`: if Zod cannot join the problems (`RangeError`, ADR 0151
  "Second review"), the widget gives `too_many_problems` on `/widgets/i/options` and validation does not
  fall;
- of the Zod problems of a widget at most 101 are translated; if there were more, it is said with
  `too_many_problems`.

The test «un esquema de opciones sin topes no hace caer la validación» builds 500 × 500 numbers under a
single element of a list, and under a single value of a map, in an option without a cap: 250,000 problems
that Zod joins with `push(...lista)`. Without the `try`, both fall with `RangeError`; with it, they give
`too_many_problems` on `/widgets/0/options`. With 500 × 500 under an object key, Zod does not fall (it joins
them through its compiled path), and that shape is no use for the test.

Cost of the list case (504 KB), five runs within the turn: 147 to 172 ms. It is repeated from the root with:

```sh
pnpm --filter @mixto/widgets exec tsx -e '
Promise.all([import("./src/index.ts"), import("./src/testing/index.ts"), import("zod")]).then(([w, m, { z }]) => {
  const options = z.strictObject({ m: z.array(z.array(z.array(z.string()))).nullable().default(null) });
  const reg = w.createWidgetRegistry();
  for (const d of m.MOCK_WIDGETS) reg.register(d.manifest.type === "kpi-card" ? { ...d, versions: { 1: { ...d.versions[1], ...m.labelled(options) } } } : d, "catalog");
  const raw = JSON.parse(require("node:fs").readFileSync("../core/fixtures/page/v1-five-widgets.json", "utf8"));
  raw.widgets[0].options = { m: [Array.from({ length: 500 }, () => Array(500).fill(1))] };
  for (let n = 0; n < 5; n += 1) { const t = performance.now(); const r = w.validatePageWidgets(raw, reg); console.log(JSON.stringify(raw).length, "bytes,", Math.round(performance.now() - t), "ms,", r.ok ? "ok" : r.problems.map((p) => p.reason).join()); }
});'
```

## What is assumed, and what happens if it fails

- **That a type's conversion is correct.** The suite tests it with examples. If it fails on a real page,
  that page gives `type_upgrade_failed`: not opened converted nor overwritten. Nothing is lost: the
  saved page stays in its version.
- **That a plain schema only throws `RangeError`.** Validating a page runs none of the type author's
  code except conversions, which run for old-version widgets. This is ensured by how the validator is
  built, not a denylist: the registry validates with a schema built from frozen rules, which are data,
  using the allowlisted Zod constructors; no author function is copied (second review). Author code runs
  only on checking and registering: a default written as a function (`.default(() => …)`) and a getter
  option, each read once. If they throw there, the definition fails (`cannot_freeze`). What runs at
  validation is Zod; a non-`RangeError` throw is rethrown: an app or library error.
- **That viewer and agent read resolved options** (`resolveWidgetOptions`), with type defaults, not
  saved `options`.

## Proposals: what the plan did not ask for

- Conversion over `options`, `data` and `interactions`, not just options.
- `optionFieldRef` and `optionVariableRef`, checked by the page.
- Slot roles (`roles`).
- `value` in events (variable types a control writes) and `event_without_value`.
- Areas from an option.
- `optionLabels` by path, outside the frozen copy: fixing a label needs no version.
- Freezing a version's whole declaration, not just options.
- The registry cap.

## For the tasks that follow

- **Out of scope:** the catalog's real widgets (tasks 12 to 18), the viewer (9) and builder (F3). Each
  real widget is a package declaring its definition, frozen copies and examples, running
  `checkWidgetContract` in its test. Each adds `zod` to its `package.json`, changing `pnpm-lock.yaml`:
  two cannot merge at once.
- **Task 5 (saving).** Runs `validatePageWidgets`, not just `validatePage`. Also checks each slot's
  column types (`slot.types`) against dataset columns. Decides whether a draft with an uninstalled type
  can be saved; the widget is never discarded. Also whether to save the converted page or keep its
  version until the next save.
- **Task 9 (viewer).** Builds the registry at load without naming types: the widget package list comes
  from the installation, like connectors (ADR 0081). Registers each with its `origin`: catalog packages
  as `"catalog"`, the rest `"external"`; only this stops third parties using catalog names. Calls `load`
  only for the page's types and passes `resolveWidgetOptions`. A failing `load` isolates that widget.
- **Task 17.** A control reads its displayed value from the variable of its `set_variable` on `change`.
- **Task 22 and F3.** Translate the reasons of `WIDGET_DEFINITION_REASONS`, `WIDGET_SUITE_REASONS` and
  `WIDGET_PAGE_PROBLEM_REASONS` with es and en keys; a test must compare them.
- **What the catalog may need that this contract cannot declare without version 2.** Added as optional
  declarations in contract version 2 (`contract: 2`), invalidating no pages:
  - an `options` reference to an extra shape's field (today only main);
  - drill-down (third batch): a level event or capability, with document v2;
  - minimum size rejecting smaller boxes: not now, as it would forbid minimums growing between versions
    (conversions don't touch layout);
  - capabilities not yet foreseen: accessible description (task 22), full screen (34).
- **Possible improvement.** Check widgets even when other parts have problems, reporting everything in
  one pass (as 0151 notes for cross rules).
- **Still not checked automatically:** that options are not code or formulas, and that option colors
  come from the theme (a color option must be a theme name, not a value). Each widget's review covers
  these.
- **Review observations deferred** (no change to frozen copy format or type declarations):
  - **Conversions are not frozen.** Changing a published conversion with its examples passes the suite.
    Conversions are code; freezing them would need freezing real-page examples per version. Widget
    review covers it.
  - **`resolveWidgetOptions` swallows any error** and returns `null`; `optionProblems` swallows only
    `RangeError`. The registry validates with a schema built from the frozen copy, without author
    functions, so other errors are the app's or Zod's. Task 9 decides whether the viewer shows or
    isolates them.
  - **The load deadline of the suite (5 s)** may give false reds with heavy components on a loaded
    machine. Raise with `loadTimeoutMs`; task 9 establishes real component weight.
  - **Additional shapes have a fixed name:** a chart with a shape per layer declares them individually,
    up to ten. If the catalog needs more, it is an optional `contract: 2` declaration.
  - **What the component receives** is set by task 9; `WidgetDefinition<Component>` allows adding it.
- **Addresses have no approved form yet** (see "Changes after the review", serious 2). The catalog needs
  one for images, buttons or links and card galleries. The image task, first user, adds a non-rewriting
  web address format with its case, 20,000-character measurement and rationale in this ADR. Adding it
  breaks no frozen copy.

## Changes from the review

Reviewed by Fable 5.2, high effort, 2026-11-25. Two serious findings, both maintenance-level: one fixed
this round, one open needing another. None phase-level.

### Serious, fixed: the frozen copy did not say everything Zod validates

It was only the options schema's JSON Schema, with unfreezable things detected by a denylist. Three
kinds of change to a published version passed the suite:

- what JSON Schema omits: `z.url()`'s protocol and domain, `z.jwt()`'s algorithm, a format pattern's
  flags (`z.email({ pattern: /…/i })`);
- what `.meta()` overrides: `z.string().max(5).meta({ maxLength: 100 })` froze 100, and lowering the
  real max to 3 left the copy unchanged. API, panel and agent read that same JSON Schema;
- custom formats (`z.stringFormat("x", fn)`), validating with an author function yet passing as plain.

The fix adds no denylist cases: it freezes the full rules.

- `freezeVersion` adds `optionRules`: each schema node's Zod definition as plain data
  (`freezeOptionRules`). It is what Zod reads when validating, so nothing validated is omitted. Patterns
  are saved with flags. Error text (`error`) is excluded: it does not change what is accepted.
- Non-data cannot be frozen and the definition fails: a function or recursion give `options_not_plain`
  with `detail: "cannot_freeze"`.
- Zod puts two of its own functions in plain definitions, which stay: the `when` of length checks, and
  the `fn` of pattern-only formats (`z.hex()`, `z.hash()`, `z.stringFormat("x", /…/)`), whose pattern
  stays frozen in `pattern`. Both are compared with the running library's, not a copy. An author
  function is neither.
- `.meta()` may only carry `title`, `description` and `widgetReference`. Other keys give
  `options_not_plain` with `detail: "meta"`.
- The ten mock type copies were regenerated (not in main). Total 38.7 KB.

**What is assumed.**

- That Zod's internal definition shape only changes with the `zod` version, pinned (4.6.7). If an
  upgrade changes it, copies give `frozen_mismatch` or plain schemas give `cannot_freeze`: loud, never
  silent, nothing lost. Upgrading `zod` becomes a task regenerating copies, with review. The test «un
  esquema llano con todo lo que Zod ofrece para JSON se puede congelar» warns first.
- That authors do not cheat deliberately: a function with Zod's exact source plus a `pattern` passes.
  The contract guards against mistakes, not malicious packages, which run their code in `load` and
  conversions anyway.

**Red without the fix.** With the old `manifest.ts` (`c19d575`), six `suite.test.ts` cases fail: the
four `frozen_mismatch` (protocol, domain, algorithm and flags) and the two `options_not_plain` (`meta`
and the format of one's own).

### Serious that stayed open: a regular expression of the author could hang validation

**Note of 27-Dec-2026:** now closed. See "Serious 2, closed: only approved patterns and formats", below.
What follows describes the state then.

Point 9 claimed the cost cap for every type. True for crashes (`RangeError`) and problem counts, not
time: with `t: z.string().regex(/^(a+)+$/)` in a type and a 28-character page string,
`validatePageWidgets` takes 2.1 s, doubling per extra character (24: 82 ms; 26: 399 ms). At 40 it is
hours, and documents allow 20,000. Anyone who can save a page can hang the process if one registered
type has such a pattern.

Not fixed this round since it needs a catalog-level decision:

- **The easy way** is a heuristic for dangerous patterns. Insufficient: none finds them all, and this
  ADR already rejected one for code.
- **The correct way** is that options schemas use only approved patterns: those `core` exports
  (`PAGE_NAME_PATTERN`, `WIDGET_TYPE_PATTERN`) and Zod formats. Other `regex` patterns give
  `options_not_plain`, in `plainOptionProblems` with a `suite.test.ts` case. Longer: the F2 catalog's
  patterns must be surveyed before closing the list, and `templateLiteral` decided.
- Conversions (`upgrades`) are author code and can take arbitrarily long: no schema prevents that;
  widget review covers it.

### What was measured

Outside the turn (another thread held it), with the fix, three runs: 500 types register in 27 to 49 ms;
a page of 200 widgets of 55 types, 50 columns each with option errors (715 KB), is checked in 57 to 78
ms.

Ten rules can be removed without any test going red: slot `too_few`, mandatory extra shape, extra-shape
slots, field reference in a data-less widget, four `options_not_plain` details (`coerce`, `rewrite`,
`regex_flags`, `recursive`), the events cap, a non-function conversion and the version over cap. They
work today: left as an observation.

### Minor ones, not fixed

They go to the review report, each with its failure.

1. `option_without_default` is bypassed by `.optional().nullable()`, unions with an optional branch and
   `.optional().readonly()`.
2. `bad_default` only checks the first level: an invalid nested default reaches the component.
3. With two old-version widgets and one broken conversion, `type_upgrade_failed` blames both types.
4. The suite reports two problems for one broken conversion, one with path
   `/examples/N/nombre/typeVersion`, nonexistent in the harness.
5. Nothing stops types using `{ kind, field }` or `{ kind, name }` otherwise: the page gives
   `unknown_field` for a valid option.
6. Option-derived areas do not require the name pattern: a tab `id` with spaces passes the definition
   and can never have children.
7. `testing/index.ts` says copies are written with `UPDATE_SCHEMAS=1`, but nothing reads it.
8. A function default (`.default(() => …)`) passes as plain: it runs four times when checking the
   definition and on each validation; if it throws, `validatePageWidgets` throws. The copy freezes its
   value, not the function.

## Approved summary

Approved **with changes** by its separate review (Fable 5.2, high effort, 2026-11-25; the team's
decision of 25-Nov-2026). Changes are in bold. The second review (2026-11-26) found this text
contradicted the code in places (its minor item 6): corrected on 2026-11-26 to match the code today,
corrections in italics. The originally approved text remains in history (`8e43bde`). This summary and
the body's say the same; if they ever differ, another change's governs.

**What a type declares.**

- `manifest`, plain data: `contract: 1`, `type`, `version` (current), es and en name and description,
  icon, category and exports.
- `versions`, from 1 to N without gaps. Each version declares:
  - `size`: minimum and recommended per breakpoint. Never rejects;
  - `data` (`null` if none): slots with `min`, `max`, roles (dimension or measure) and column types;
    named extra shapes (`extra`) with slots and whether they admit `compare`;
  - `events`: whether they carry the chosen point (`point`) and which variable types they write with
    their value (`value`);
  - `areas` of a container, fixed or from an option (`tabs[].id`);
  - `options`, a strict Zod object with defaults, `optionLabels` (es and en) by path _and `valueLabels`
    (es and en) for each closed-list value, also for each key of a closed-list map._
- `upgrades` from N to N+1, and `load`, deferred component loading.

**What it cannot declare.**

- **A non-data-only options schema:** transforms, `refine`, rewrites, recursion, non-strict objects,
  non-JSON values, **a custom function (a function-based format) or a `.meta()` with value-describing
  keys.** _Decided by an allowlist: each node type, definition field and permitted values
  (`WIDGET_OPTION_NODES`). Anything absent gives `options_not_plain` with its path. Nor text patterns or
  formats off the approved list. A function default is read once at registration and kept as data._
- Optional top-level options without defaults _(any form allowing a missing key)._
- More slots, extra shapes or fields than the document allows.
- **The shapes `{ kind: "field", field }` and `{ kind: "variable", name }` for anything but a
  reference** _(`reserved_shape` checks it)._

**What the contract cannot check, left to widget review.** Four things:

- that options are not code or formulas;
- **that fields and variables are references, not free text** (mock type `chart-spec` does so and
  passes);
- **that colors come from the theme;**
- **that conversions do not take too long** _(approved patterns bound regex time)._

**Name and version.** Types use the document's pattern; their version is `typeVersion`. A missing type
gives `unknown_widget_type` on `/widgets/i/type`. A version newer than registered gives
`newer_type_version` on `/widgets/i/typeVersion`. Never silently accepted or truncated.

**The page against the manifests: `validatePageWidgets(raw, registry)`.** Runs `validatePage`, and only
if it fully passes checks each widget against its own version's declaration, with received-document
paths and the same format `{ path, reason, params }`:

- `options`, with the type's schema;
- slots (`unknown_slot`, `required`, `too_few`, `too_many`, `wrong_role`) and `extra` (`unknown_extra`,
  plus their slots);
- `compare_not_allowed`;
- events: `unknown_event`, `event_without_point`, `event_without_value` and `wrong_variable_type`;
- areas: `not_a_container`, `unknown_area` and `duplicate_name`;
- references inside `options` (`unknown_field`, `unknown_variable`).

**The cost cap covers crashes and problem count, for every type:** if a type's schema cannot concatenate
problems (`RangeError`), the widget gives `too_many_problems` and validation survives; at most 101 Zod
problems per widget are translated. **It does not cover the time of author-written code.** _At
validation only author conversions run: the registry validates with a schema built from the frozen copy,
without author functions, with approved patterns._

**How a type's version advances.** Each version has a frozen copy (`freezeVersion`) compared by the
suite. **It carries the options JSON Schema and full rules (`optionRules`),** plus slots, extra shapes,
events and areas; labels and size are excluded. Changing a published version fails (`frozen_mismatch`):
add N+1 with its conversion. _The registry validates with the schema built from those rules._

Conversion covers `options`, `data` and `interactions`. Each converted N example must give exactly its
N+1 pair and remove no container areas. An old widget is validated in its version, converted, and the
converted page revalidated. On failure it gives `type_upgrade_failed` and the saved page is unchanged.
**Conversions are not frozen.**

**Why approved.** The F2 catalog's needs can be declared without `contract: 2`:

| Case                            | How it is declared                                               |
| ------------------------------- | ---------------------------------------------------------------- |
| Table with user-defined columns | Slots, and a list of options with `optionFieldRef()` per column  |
| Chart with layers               | A list of layers in `options`, with references to the main shape |
| Container with tabs             | `areas` taken from `options.tabs[].id`                           |
| Filter that sets a variable     | An event with `value` and `set_variable` without `from`          |
| Text without data               | `data: null`, or `data.required: false`                          |
| Third-party widget              | _The same definition and suite; it is called `x-<autor>-<tipo>`_ |

_Closed-list value labels and type namespacing, left open by this summary, were decided after review:
`valueLabels`, now mandatory, and `x-<autor>-<tipo>` for external types, checked by
`register(definition, origin)`._

**Open, and why not blocking.** All can be added later as optional declarations, touching no existing
types or pages:

- a reference to an extra shape's field. Today a layer drawing from `extra` cannot name its fields.
  Added as a new three-key shape, unrecognized by contract 1;
- extra shapes have fixed names: a per-layer-shape chart declares them individually, up to ten;
- what the component receives. `WidgetDefinition<Component>` is generic: task 9 sets it;
- the third batch (drilling down) asks for `contract: 2`, as "For the tasks that follow" already says;
- saving (task 5): slot column types, and handling of uninstalled types.

**Sensitive paths.** Agreed to add `^packages/widgets/src/` excluding `testing/`: a one-off contract,
and `validatePageWidgets` decides which pages get saved. Each real widget's frozen copies (`schemas/`)
should be included too, like `^packages/core/schemas/`: a copy edited with its version lets changes
through.

## Changes after the review

Second round, 2026-11-25 (Opus 5.5, high effort), by the orchestrator's decision: everything the review
left is closed before merging, since no real widget sits on the contract yet and changing it now costs
no type versions. "Approved summary" is unchanged; here is what changed since, point by point.

### Serious 2, closed: only approved patterns and formats

An author's regex could hang validation (`/^(a+)+$/`: 2.1 s at 29 characters, doubling per character).
The easy way, hunting dangerous patterns, is insufficient: no heuristic finds them all. The correct one
was done: **a closed list**.

- An options schema may only use the patterns of `WIDGET_OPTION_PATTERNS`, which `core` exports
  (`packages/core/src/widget-option-patterns.ts`), and the Zod formats of `WIDGET_OPTION_FORMATS`. Any
  other `regex`, `templateLiteral` or off-list text format gives `options_not_plain` **with the option's
  path** (`/versions/1/options/t`, `/versions/1/options/spec/layers/*/id`), with `detail: "pattern"` or
  `"format"`.
- Expressions are compared by behavior (text and flags), not origin. Zod format patterns come from the
  running library, like the previous round's `when`: a `z.iso.date({ pattern })` with another pattern,
  or a `datetime` with another precision, fails.
- Every regex anywhere in a definition, even outside formats, must be listed. Zod 4.6.7 puts none
  outside formats today; if a new version does, the rule catches it (case «una expresión regular fuera
  de un formato»).
- All `options_not_plain` now report their option's path, not only pattern ones. Unlocatable ones
  (`cannot_freeze`, `cannot_copy`) go on `/versions/N/options`.
- `regex_flags` is no longer a separate detail: an approved pattern with flags is not the approved
  pattern and gives `pattern`. The branch was deleted.

**The list comes from the F2 catalog.** "F2 widget catalog" was surveyed type by type:

| What the catalog needs                                          | How it is declared                                  | Pattern                  |
| --------------------------------------------------------------- | --------------------------------------------------- | ------------------------ |
| Identifier (tabs, section, side panel, collapsible container)   | `z.string().regex(PAGE_NAME_PATTERN)`               | `name` of core           |
| Color (conditional format, bands, quadrants, reference lines)   | `z.enum(THEME_COLOR_TOKENS)` or a palette and index | none: theme list         |
| Number format (card, table, axes, bullet, gauge)                | `z.enum(DATASET_COLUMN_FORMATS)` and whole decimals | none                     |
| Fixed date (annotations, reference lines and bands, projection) | `z.iso.date()` or `z.iso.datetime()`                | Zod's `date`, `datetime` |
| Address (image, button or link, card gallery)                   | Its task decides it: see below                      | none for now             |
| Field or variable (table columns, layers, metric selector)      | `optionFieldRef()`, `optionVariableRef()`           | that of the reference    |
| Granularity, date shortcuts, shape of the mark, sort            | `z.enum(...)`                                       | none                     |
| Thresholds, targets, ranges, quadrants                          | `z.number()` with its caps                          | none                     |
| Text with format and dynamic values, labels, notes              | `z.string().max(…)`                                 | none                     |

What does not fit a closed list, and why it is unneeded:

- **Template formats** (`#,##0.00`, `dd/MM/yyyy`): a language of their own, and pattern-validating them
  is exactly what cannot be bounded. Formats are structured (style, decimals, compact); currency,
  language and time zone come from workspace settings, as "Format and theme" already requires.
- **Literal colors** (`#ff0000`, `oklch(…)`): the catalog cannot require them, since colors come from
  the theme. core's `colorSchema` is for the theme editor, not widgets.
- **Dynamic text values** (`{venta}`): the component reads them when drawing; the schema only bounds
  length.
- **Small multiples** repeats a chart: naming the type in `options` would leave its options
  unvalidatable. It is a container with a fixed area, the chart as child, needing no
  `WIDGET_TYPE_PATTERN`.
- **An address** is not yet approved, though the catalog needs it. Zod's `url` format rewrites the
  value: trims spaces and removes tabs and newlines, so the component would not receive what the
  document stores. That is what the contract forbids as `rewrite`, and approving it would be an
  undeclared exception. `z.url()` also accepts any protocol, `javascript:` included. The image and link
  task decides (a non-rewriting web address, with case and measurement); adding it later breaks no copy.
  Case: «una dirección web, que recorta el valor» gives `format`. Measured with Zod 4.6.7, from
  `packages/widgets`:

  ```sh
  node -e 'const { z } = require("zod"); for (const [n, s] of [["httpUrl", z.httpUrl()], ["url", z.url()]]) { const v = "  https://ejemplo.test/a\tb\n "; console.log(n, JSON.stringify(v), "->", JSON.stringify(s.parse(v))); }'
  # httpUrl "  https://ejemplo.test/a\tb\n " -> "https://ejemplo.test/ab"
  # url "  https://ejemplo.test/a\tb\n " -> "https://ejemplo.test/ab"
  ```
- Email, Zod identifiers (`uuid`, `nanoid`…), bare times and text checks (`startsWith`, `lowercase`) are
  needed by no type: excluded. `z.email()` also has an ambiguous pattern (`(?:X+\.)*X*X@`).

Starting strict is right: adding an approved pattern later invalidates no saved copy. Removing one does,
so each addition brings its case, measurement and rationale here.

**What was measured.** Within the turn, five runs per row. Each approved pattern with 50 texts of 20,000
characters crafted to traverse the whole pattern before failing (page just under 1 MiB), and a
200-widget page with all patterns at once:

| What is validated                 | Size      | Time        | Problems |
| --------------------------------- | --------- | ----------- | -------- |
| name                              | 1002896 B | 7 to 15 ms  | 50       |
| date                              | 1002896 B | 5 to 6 ms   | 50       |
| datetime offset=false local=false | 1002896 B | 6 to 7 ms   | 50       |
| datetime offset=false local=true  | 1002896 B | 7 to 8 ms   | 50       |
| datetime offset=true local=false  | 1002896 B | 6 to 7 ms   | 50       |
| datetime offset=true local=true   | 1002896 B | 7 to 7 ms   | 50       |
| 200 widgets, 6 patterns each      | 992572 B  | 13 to 15 ms | 101      |

All pages fail in widget options (`bad_format` on `/widgets/0/options/v/0` onward), so the check reaches
every text; none is cut earlier. The 200-widget one stops at the 100-problem cap. For comparison, the
serious finding's pattern, now rejected by definitions, run by hand with Zod: `886 ms` at 26 characters.
Addresses are no longer measured: not approved.

Reproduce from the root with the command below.

```sh
pnpm --filter @mixto/widgets exec tsx -e '
Promise.all([import("./src/index.ts"), import("./src/testing/index.ts"), import("@mixto/core"), import("zod")]).then(([w, m, core, { z }]) => {
  const n = 20_000;
  const pad = (head, fill, tail = "!") => (head + fill.repeat(n)).slice(0, n - tail.length) + tail;
  const T = "2026-01-01T00:00:00.";
  // Cada patrón aprobado, con textos que lo recorren entero antes de fallar.
  const cases = [
    ["name", z.string().regex(core.WIDGET_OPTION_PATTERNS.name), [pad("", "a"), pad("a", "_")]],
    ["date", z.iso.date(), [pad("2026-01-01", "1"), pad("", "9")]],
    ...[false, true].flatMap((offset) => [false, true].map((local) => [`datetime offset=${offset} local=${local}`, z.iso.datetime({ offset, local }), [pad(T, "1"), pad(T, "1", "+0")]])),
  ];
  const base = JSON.parse(require("node:fs").readFileSync("../core/fixtures/page/v1-five-widgets.json", "utf8"));
  const v1 = m.kpiCard.versions[1];
  const time = (raw, reg) => {
    const out = [];
    let seen = "";
    for (let i = 0; i < 5; i += 1) { const t = performance.now(); const r = w.validatePageWidgets(raw, reg); out.push(Math.round(performance.now() - t)); if (i === 0) { if (r.ok) throw new Error("debía fallar"); const first = r.problems.slice(0, 2).map((p) => `${p.path} ${p.reason}`); seen = `${r.problems.length} problemas: ${first.join(", ")}`; } }
    return `${Math.min(...out)} a ${Math.max(...out)} ms (${seen})`;
  };
  const registryWith = (options) => {
    const reg = w.createWidgetRegistry();
    for (const d of m.MOCK_WIDGETS) reg.register(d.manifest.type === "kpi-card" ? { ...d, versions: { 1: { ...v1, ...m.labelled(options) } } } : d, "catalog");
    return reg;
  };
  for (const [name, schema, texts] of cases) {
    const reg = registryWith(z.strictObject({ v: z.array(schema).max(500).default([]) }));
    const raw = structuredClone(base);
    // 50 textos de 20.000 caracteres: la página queda justo bajo 1 MiB.
    raw.widgets[0].options = { v: Array.from({ length: 50 }, (_, i) => texts[i % texts.length]) };
    console.log(`${name}: ${JSON.stringify(raw).length} bytes, ${time(raw, reg)}`);
  }
  // Una página de 200 widgets, cada uno con todos los patrones aprobados a la vez.
  const all = z.strictObject(Object.fromEntries(cases.map(([name, schema], i) => [`p${i}`, schema.nullable().default(null)])));
  const reg = registryWith(all);
  const raw = structuredClone(base);
  const one = raw.widgets[0];
  raw.widgets = Array.from({ length: 200 }, (_, k) => ({ ...structuredClone(one), id: `w${k}`, layout: Object.fromEntries(Object.entries(one.layout).map(([bp, l]) => [bp, { ...l, x: 0, y: k * l.h }])), options: Object.fromEntries(cases.map(([, , texts], i) => [`p${i}`, texts[k % texts.length].slice(-740)])) }));
  console.log(`200 widgets, ${cases.length} patrones cada uno: ${JSON.stringify(raw).length} bytes, ${time(raw, reg)}`);
  // Para comparar: el patrón del grave, que ya no pasa la definición, con 26 caracteres.
  const evil = z.string().regex(/^(a+)+$/);
  const t = performance.now(); evil.safeParse("a".repeat(25) + "!"); console.log(`/^(a+)+$/ con 26 caracteres, fuera del contrato: ${Math.round(performance.now() - t)} ms`);
});'
```

**Red without the fix.** With `formatProblem` neutralized, twelve `suite.test.ts` cases fail,
`/^(a+)+$/` among them; without the every-expression rule, the case simulating it; without the
`template_literal` entry, its case.

### The eight minor ones

| #   | How it was left                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Case that goes red without the fix                                                                                                                                         |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `option_without_default` asks whether the key can be missing in what the component receives (`_zod.optout`), not which node is on the outside                                                                                                                                                                                                                                                                                                                                                                                        | Three in `suite.test.ts`: `.optional().nullable()`, a union with an optional branch and `.optional().readonly()`                                                           |
| 2   | `bad_default` checks each default value, at any level, with the path of its option (`/versions/1/options/cols/*/w`)                                                                                                                                                                                                                                                                                                                                                                                                                  | «un valor por defecto anidado que no pasa su esquema»                                                                                                                      |
| 3   | `type_upgrade_failed` blames the conversion that broke. A problem inside a converted widget belongs to its conversion; a child that loses its area (`layout.parent`) belongs to its parent's conversion; what has no clear owner (a cap of the whole document) goes to all the converted ones. The page is not validated once per widget: with 200 it would be 200 validations                                                                                                                                                       | Two in `page.test.ts`: two types that go up with one broken conversion, and a container that leaves a child without its area next to another widget that goes up fine      |
| 4   | Step 3 of the suite validates each example in its version, without converting (`validatePageWidgetsInVersion`, outside the package index); the conversion belongs to step 4. A problem outside the parts and the variables goes to the whole example, without a path the harness does not have. Each case of `suite.test.ts` has a single problem, and the test checks it                                                                                                                                                            | «upgrade_failed: la conversión lanza», which now gives a single problem                                                                                                    |
| 5   | `reserved_shape`: a node that is not `optionFieldRef()` or `optionVariableRef()` cannot accept `{ kind: "field", field }` or `{ kind: "variable", name }`, and a node marked as a reference has to be that of the function, unchanged. Exact on `kind` and on the keys of a map (the texts are tried); conservative on the other text of an object (any node that can accept a text). A map of free texts is left out: it accepts `{ kind: "field", field: "field" }`. A `z.unknown()` or `z.any()` option too: it accepts any value | Five in `suite.test.ts`, among them the `sort` of the review, a map of texts and `z.unknown()`; and one that passes: with another mandatory key it is not a reserved shape |
| 6   | The areas of an option require the key to have the name pattern                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | «áreas de una opción cuya clave no tiene el patrón de los nombres»                                                                                                         |
| 7   | `mockHarness` reads `UPDATE_SCHEMAS=1` and writes the missing copies (`writeMissingFrozen`), without overwriting any; it receives the environment and the folder, and the test writes into a temporary folder it deletes                                                                                                                                                                                                                                                                                                             | «con UPDATE_SCHEMAS=1 el arnés escribe las copias que faltan, y nunca pisa una»                                                                                            |
| 8   | The default value stays as data. See below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | «un valor por defecto escrito como función corre al registrar, nunca al validar»                                                                                           |

**Minor item 8, plainly.** From outside one cannot tell whether `.default()` got a value or a function:
Zod keeps it in a closure, and `.default(1)` and `.default(() => 1)` leave the same definition. Any
detection would be heuristic. What was done:

- The registry keeps its own schema copy (`copyOptionSchema`), node by node, built with each Zod node's
  constructor. The default is read **once** at registration, copied as JSON and kept as data: each use
  gets its own copy.
- The author's function **is not rejected**: it runs a few times at check and registration, never again.
  If it throws then, the definition fails (`cannot_freeze`, case «un valor por defecto que lanza al
  revisarlo»). Throwing later no longer matters: the test deliberately breaks it after registration, and
  validation gives the same result without throwing.
- `checkWidgetDefinition` checks the copy freezes identically to the original (JSON Schema and rules).
  Otherwise `options_not_plain` with `detail: "cannot_copy"`: if a Zod version builds a different node
  from its definition, the type is rejected rather than silently validating something else. The one real
  case today is `z.base64()`, whose JSON Schema does not come from its definition; unapproved, so it
  never gets there. The "everything Zod offers" test copies and compares the rest.

### The ten rules without a case (eleven)

The review counted ten; there are eleven. Each now has a case, and the mutation removing it goes red
(full table below):

- slot `too_few`, mandatory extra shape and extra-shape slots (`page.test.ts`);
- field reference in a data-less widget (`page.test.ts`);
- `options_not_plain` details `coerce`, `rewrite` and `recursive`, plus the former `regex_flags`, now
  "an approved pattern with flags" (`suite.test.ts`);
- the events cap, a non-function conversion and the version over cap (`suite.test.ts`).

Others the review missed also lacked cases: details `catch`, `prefault` and `not_json` (a date and a
JavaScript Map), `cannot_freeze`, and `valueLabels`' two caps (lists, and values per list).

### Three observations that belonged to the contract

**The registry kept definitions by reference.** Decision: its own copy. Later changes would have altered
what validates saved pages. `register` keeps `copyWidgetDefinition`: data copied and frozen, each
version's schema copied node by node. Loading and conversions are code, kept as the same functions in an
immutable list. Same mechanism as minor item 8. Case: «cambiar la definición después de registrarla no
cambia lo que se valida» (changes a slot, an `enum` list and a whole version).

**Type names carried no author prefix.** Decision: a namespace reserved within the document's pattern
(unchanged, already in main), decided by name alone:

- names not starting `x-` belong to the catalog, including future ones;
- external types are named `x-<autor>-<tipo>` (`WIDGET_EXTERNAL_TYPE_PATTERN`: author of 1 to 16 letters
  and digits, starting with a letter).

So an external type never clashes with a future catalog one, and pages saved with one are never read
with the other, the serious part: without a namespace, uninstalling the external type and adding a
same-named catalog one read pages with another schema. Checked in two places:

- `register(definition, origin)`: whoever builds the registry states each package's origin (`"catalog"`
  or `"external"`), no default. A name outside its namespace gives `validation_failed` with
  `reserved_type_name` on `/manifest/type`.
- the suite infers namespace from the name: an authorless `x-medidor` fails.

Not checked automatically: that a third party naming their type `medidor` registers it as external. The
installation knows that (task 9), not the contract. Cases: three in `registry.test.ts` for rejected
ones, two for accepted, one in `suite.test.ts`.

**Closed-list value labels had no declaration place.** Decision: `valueLabels`, same place and form as
`optionLabels`, outside the frozen copy (fixing a label needs no version). Keyed by option path and
value, each es and en, never free text: `{ format: { currency: { es: "Moneda", en: "Currency" } } }`.
**Mandatory from now**, one per value of each `z.enum` and `z.literal`, none extra (`missing_label`,
`unknown_label` on `/versions/N/valueLabels/<camino>/<valor>`), since requiring it later would break
every written type. Reference values carry none: a reference is one option. `describeWidget` delivers it
to the F3 panel and agent.

### What was not touched

- The nine mock types' frozen copies are unchanged: none used an off-list pattern, and `valueLabels` is
  not in the copy.
- `pnpm-lock.yaml`: unchanged this round. `core` adds one file and one index line.

### The mutations

Each row removes a fix or rule, runs `@mixto/widgets` tests and restores the file to head with
`git checkout` (ending with a clean `git status`). That round's table; today's is in "Second review":

| What is removed                                        | Failing tests |
| ------------------------------------------------------ | ------------- |
| minor 1: the key may be missing                        | 3 of 166      |
| minor 2: nested default value                          | 1 of 166      |
| minor 3: blame the conversion that breaks              | 2 of 166      |
| minor 4: step 3 does not convert                       | 1 of 166      |
| minor 5: reserved shapes                               | 6 of 166      |
| minor 6: the key of an area with the pattern           | 1 of 166      |
| minor 7: UPDATE_SCHEMAS                                | 1 of 166      |
| minor 8: the default value stays as data               | 1 of 166      |
| observation: the registry keeps a copy                 | 3 of 166      |
| serious 2: approved patterns                           | 1 of 166      |
| serious 2: approved formats                            | 12 of 166     |
| serious 2: templateLiteral                             | 1 of 166      |
| rule: too_few of a slot                                | 1 of 166      |
| rule: mandatory additional shape                       | 1 of 166      |
| rule: slots of an additional shape                     | 1 of 166      |
| rule: field in a widget without data                   | 1 of 166      |
| rule: coerce detail                                    | 1 of 166      |
| rule: rewrite detail                                   | 1 of 166      |
| rule: flags (formerly regex_flags)                     | 1 of 166      |
| rule: recursive detail                                 | 1 of 166      |
| rule: cap of events                                    | 1 of 166      |
| rule: conversion that is not a function                | 1 of 166      |
| rule: version over the cap                             | 1 of 166      |
| rule: namespace                                        | 4 of 166      |
| rule: value labels                                     | 1 of 166      |
| rule: copy that does not come out equal                | 1 of 166      |
| rule: catch detail                                     | 1 of 166      |
| rule: prefault detail                                  | 1 of 166      |
| rule: not_json detail (date)                           | 1 of 166      |
| rule: not_json detail (map)                            | 1 of 166      |
| rule: cannot_freeze                                    | 1 of 166      |
| serious 2: no address approved                         | 2 of 166      |
| minor 5: an unknown option accepts any value           | 1 of 166      |
| minor 5: an any option accepts any value               | 1 of 166      |
| minor 5: another mandatory key is not a reserved shape | 2 of 166      |
| rule: cap of lists with value labels                   | 1 of 166      |
| rule: cap of values with a label                       | 1 of 166      |

All 37 rows go red. A first run with 156 tests left the every-regex row green: Zod puts none outside
formats today and no case reached it. A simulating case was added («una expresión regular fuera de un
formato tampoco pasa») and everything rerun. The last eleven rows come from a third batch after the
advisor's review: the address, `z.unknown()` and `z.any()`, the reserved shape's negative side, and
details and caps lacking cases. The mutation script is in the body.

### Observations left for later

In "For the tasks that follow": conversions are not frozen; `resolveWidgetOptions` swallows any error
and `optionProblems` only `RangeError`; the suite's load deadline; fixed-name extra shapes; and what the
component receives.

## Second review

Reviewed by Fable 5.2 with high effort, on 2026-11-26, on `8e43bde`. It completed the review and hit its
cap before fixing; a third round fixed the same day (Opus 5.5, high effort). Previous sections still
hold except as corrected here.

**The verdict, verbatim from its report:** «Aprobado con cambios, y todavía no entra a main: las tres
decisiones del contrato y la lista cerrada de patrones se sostienen, pero dos frases del resumen no son
ciertas hasta cerrar los dos graves.» The required changes, as concrete rules:

1. The validating copy carries no author function (serious 1).
2. Option-schema node types are a closed list (serious 2), like patterns.
3. `register` rejects an `origin` not in the list (minor 3).
4. Keys of a closed-list map carry `valueLabels` labels (minor 4), before the first real widget.
5. The ADR states which text governs (minor 6).

All five are met. The body's summary holds, and "Approved summary" was corrected to match.

### The pattern that repeated, and the cause

Three reviews in a row found something slipping through because the contract used a denylist: the frozen
copy (anything unnamed passed), text patterns, and now node types (`NOT_PLAIN`: `z.success()` passed)
and author functions surviving in the registry's copy (an `error` as a function, or a `when` or `fn`
with Zod's exact source, since `isZodOwn` compared text). Fixing those two and awaiting a fourth would
have been a patch. The cause was changed, with two rules.

### Rule 1: everything with a list of what is allowed

`OPTION_NODES`, in `manifest.ts`, is the closed list of nodes an options schema may have, exported as
data by `WIDGET_OPTION_NODES` (node type → fields). It is what plain schemas produce with approved Zod
4.6.7 features, nothing else:

- **Nodes:** `string`, `string/date`, `string/datetime`, `number`, `number/safeint`, `boolean`, `null`,
  `never`, `enum`, `literal`, `array`, `tuple`, `record`, `object`, `union`, `union/discriminated`,
  `default`, `optional`, `nullable`, `readonly` and `nonoptional`. **Checks:** `min_length`,
  `max_length`, `length_equals`, `greater_than`, `less_than`, `multiple_of` and `regex`. Node type is
  Zod's `type`, plus format if any; a check counts only in its node's list (string checks on strings,
  number on numbers, length on lists).
- **Fields:** each node states each definition field and its permitted values: one of given values
  (`type`, `check`, `format`, `precision: null`, `inclusive: false` of a discriminated union), a finite
  number, boolean, string, `enum` entries, `literal` values, a pattern from that place's list, a child
  node, a node list, object options, a strict object's `never`, or the default as JSON.
- **Anything absent gives `options_not_plain` with its path**: a node, `detail: "node"` and
  `params.node` (`success`, `intersection`, `union/exclusive`, `unknown`…); a field, `detail: "field"`
  and `params.field`; a value, `detail: "value"` and `params.field`. Known cases keep their names
  (`transform`, `refine`, `rewrite`, `coerce`, `catch`, `prefault`, `recursive`, `not_json`,
  `not_strict`, `pattern`, `format`): names only label, they do not decide. One problem per node, the
  first, fields in alphabetical order.
- **Constructors are listed too.** The same definition under another constructor validates differently,
  and neither rules nor JSON Schema say so: `z.stringFormat("date", patrón)` is called `date` with the
  approved pattern, but uses another constructor and validates via a function. Gives `format`; an
  approved node with another constructor gives `cannot_copy` at its path.
- **`when`, by identity.** In Zod 4.6.7 length checks' `when` is one library function
  (`_whenHasLength`), shared by all. The function is compared, not its source: an author `when` with
  identical source gives `value`. Error text (`error`, always a function in Zod, even for string
  messages) is allowed and not copied: `problemsFromZod` ignores Zod's message
  (`packages/core/src/documents-problems.ts` does not read it).
- **Recursion without `lazy`.** Self-referencing objects via getters, Zod 4's recursion idiom, give
  `recursive` at the repeating path; before, they overflowed or passed.

Decided to stay outside the list:

- **`intersection`.** The page read it wrong (minor 1) and the catalog does not need it. Removing it
  closes minor 1.
- **`z.xor()`** (a single-branch union) and partial or key-passing maps (`z.partialRecord`,
  `z.looseRecord`): no type needs them.
- **`z.any()` and `z.unknown()`.** They accept anything, references included. Before they gave
  `reserved_shape`; now they are off-list and give `options_not_plain` with `node`. Listing something
  always rejected made no sense.

**The list's guard test does not enumerate it by hand.** «El esquema con todo lo aprobado pasa, y usa
cada nodo y cada campo de la lista cerrada» builds a schema using every approved node and field, checks
it passes the definition and compares each definition's actual fields with `WIDGET_OPTION_NODES`. If a
Zod version adds a field to one of those nodes, the schema fails (unknown field); if it renames or drops
one, the comparison fails. A node Zod adds is used by no one yet and fails: it is off-list without
anyone naming it.

### Rule 2: no code of the author reachable from what validates

The robust approach: **the registry builds its validator from the frozen copy**, which is data.

- `readOptionRules` reads the author schema once against the list, extracting its rules (the frozen
  copy's `optionRules`, now with approved `.meta()`). No function enters the rules.
- `optionSchemaFromRules` builds the schema from the rules node by node, with listed constructors and
  data-copied definitions. The only functions left are the library's own. Defaults stay as data, each
  use getting a copy.
- `reviewWidgetDefinition` checks the definition and returns what was checked: the manifest, each
  version as it left its schemas, and each options schema's rules. The remaining checks (reserved
  shapes, defaults, missing keys, labels, areas) run on the built schema. The registry keeps that
  (`copyWidgetDefinition`) without rereading the definition: what was checked validates. Before, it
  checked the original and kept a later copy (a review observation).
- The registry validates with a schema built once per version that never leaves it (`parseOptions`).
  `validatePageWidgets`, `resolveWidgetOptions` and the suite validate through it.
- Rereading the built schema must give the same rules; else `cannot_copy`. With Zod 4.6.7 it always
  does: the case simulates it with a constructor altering a maximum.

This ensures exactly: **page validation runs no author code, except conversions for old-version
widgets.** Check and registration do run it: function defaults and getter options are read once per
check. The suite reads again when freezing each version.

The tests, in `registry.test.ts`:

- «ninguna función del esquema del autor se alcanza desde lo que valida el registro»: it walks
  everything reachable by properties (values and getters) from the author's schema and the registry's,
  and no author function is in both. Library ones (Zod exports and its `when`) are excluded by identity,
  not name.
- «la función de error del autor no se llama al validar» and «una función del autor que lanza no hace
  lanzar a la revisión de la página»: they go through `validatePageWidgets`, since property walking does
  not see closures.

### How each serious one was left

| Serious                                        | How it was left                                                                                                                                             |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Author code runs during validation          | Closed at the cause: the validator comes from the frozen rules (rule 2). `isZodOwn`, `RULES_IGNORED` and the node-by-node copy of the original were deleted |
| 2. `z.success()` passes, and it is a transform | Closed at the cause: list of what is allowed per node type, field and value (rule 1). `NOT_PLAIN` was deleted; it remains only as names of the details      |

### The six minor ones

| #   | How it was left                                                                                                                                                                                                  | Case that goes red without the fix                                                                                                |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `intersection` outside the list: it gives `options_not_plain` with `node`                                                                                                                                        | «una intersección» (`suite.test.ts`)                                                                                              |
| 2   | A strict object without the other key does not accept the reference: it is not a reserved shape                                                                                                                  | «un objeto estricto con kind y sin la otra clave no es una forma reservada»                                                       |
| 3   | `register` rejects a space that is not of `WIDGET_ORIGINS` (`validation_failed`, `unknown_widget_origin`), and `typeNameProblems` does not take anything as catalog by default                                   | «un espacio que no es de la lista no entra», with `undefined`, `"externo"` and `"External"`                                       |
| 4   | The keys of a closed-list map carry a label in `valueLabels`, on the path of the map                                                                                                                             | «missing_label: una clave de un mapa de lista cerrada sin etiqueta»                                                               |
| 5   | The comment of `widget-option-patterns.ts` no longer names formats: it points to `WIDGET_OPTION_FORMATS`                                                                                                         | «el comentario de los patrones de core no nombra formatos: apunta a la lista». It is a text test: no check looks at code comments |
| 6   | "Approved summary" corrected where it contradicted the code (the third one, the author prefix, `valueLabels`, and the parentheses "still", "to be closed" and "serious, open"); what was corrected is in italics | It has no test: it is text. I checked it by reading it against the code                                                           |

### The own copy: the three observations and `get`

| Observation                               | How it was left                                                                                                                                                                                                                                           | Case that goes red without the fix                                             |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| The copy without freezing the data        | Manifest, declarations, versions and conversions frozen                                                                                                                                                                                                   | «lo que entrega get no deja cambiar lo que se valida»                          |
| Conversions kept by reference             | A frozen list of its own of the same functions is kept                                                                                                                                                                                                    | «cambiar las conversiones después de registrar no cambia cómo sube una página» |
| The default value not copied              | Each use receives its own copy of the data                                                                                                                                                                                                                | «cada uso del valor por defecto recibe su propia copia»                        |
| `get()` lets what is validated be changed | What validates does not leave the registry. `get` and `require` give the frozen definition, and each read of `options` builds a new schema: changing one (an entry, or `safeParse` replaced) does not change what is validated or what the next one reads | «lo que entrega get no deja cambiar lo que se valida»                          |

Freezing the Zod schema failed: Zod 4.6.7 builds methods on first use, and a frozen schema is unusable
(measured: `safeParse` throws `TypeError`). So the validator stays inside the registry and a copy goes
out.

Other review observations: nothing ties an author to a prefix (the installation's job, task 9); pages
with uninstalled external types (task 5); `z.literal(1)` and `z.literal("1")` on one path share a label
(stays: labels are keyed by text).

### Tests that changed on purpose

- «todo lo que Zod ofrece para JSON se puede congelar y copiar igual» was replaced by «el esquema con
  todo lo aprobado pasa, y usa cada nodo y cada campo de la lista cerrada» and «el esquema armado desde
  las reglas dice y valida lo mismo que el original» (same rules, JSON Schema and answers for 16
  values). Unapproved things are no longer copied.
- «de todo eso, lo que no es un patrón ni un formato aprobado pasa la definición» was deleted: it
  required `intersection` and `z.xor()` to pass, and now they do not (two new cases).
- «una expresión regular fuera de un formato tampoco pasa» is now «un campo planta en un nodo aprobado,
  aunque sea una expresión, no pasa»: it gives `field` with `pattern`, not `pattern`. Expressions only
  go in listed `pattern` fields.
- «una copia que no sale igual que el original no pasa la definición (cannot_copy)» is «un nodo aprobado
  con otro constructor no pasa la definición»: the problem is on `/versions/1/options/flag`, not
  `/versions/1/options`. The `z.base64()` part was deleted: unapproved things are not copied.
- «la copia congelada cambia con lo que el JSON Schema no dice» tried a URL's protocol and domain, a
  JWT's algorithm and an email's flags: none can be frozen now. The property remains with something
  approved: whether a check aborts the rest (`abort`).
- «un formato de solo patrón congela su patrón, con banderas» was deleted: `z.stringFormat` no longer
  passes (two new cases).
- «un valor por defecto que lanza al revisarlo»: the problem is on `/versions/1/options/goal`.
- `z.unknown()`'s and `z.any()`'s two `reserved_shape` are now `options_not_plain` with `node`.
- The `frozen_mismatch` case swapping a web address for a date now swaps a datetime for a date:
  addresses can no longer be frozen.
- The copy of `table` (`table.v1.json`) was regenerated: its rules carry the reference's `.meta()`. The
  other seven are unchanged (the suite ignores key order).

### The mutations

Each row removes a fix or rule, runs `@mixto/widgets` tests and restores the file to head with
`git checkout` (ending with a clean `git status`). It replaces the "Changes after the review" table:
several rows mutated code that no longer exists. The script is in the body.

| What is removed                                                | Failing tests |
| -------------------------------------------------------------- | ------------- |
| rule 1: a node type outside the list                           | 21 of 186     |
| rule 1: a field outside the list                               | 4 of 186      |
| rule 1: a value outside the list                               | 9 of 186      |
| rule 1: the constructor of the list                            | 2 of 186      |
| rule 1: Zod's when, by identity                                | 1 of 186      |
| rule 1: intersection gets in (minor 1)                         | 2 of 186      |
| rule 1: recursion with a getter                                | 1 of 186      |
| rule 2: the validator comes from the author's schema           | 3 of 186      |
| rule 2: get delivers the author's schema                       | 3 of 186      |
| minor 2: strict object without the other key                   | 1 of 186      |
| minor 3: register accepts an unknown space                     | 3 of 186      |
| minor 3: typeNameProblems takes catalog by default             | 3 of 186      |
| minor 4: keys of a map without a label                         | 1 of 186      |
| minor 5: core's comment names the address                      | 1 of 186      |
| observation: the copy without freezing the data                | 1 of 186      |
| observation: conversions by reference                          | 10 of 186     |
| observation: the default value not copied                      | 1 of 186      |
| observation: get gives the same schema each time               | 1 of 186      |
| observation: the registry keeps a copy                         | 8 of 186      |
| minor 1 (first): the key may be missing                        | 3 of 186      |
| minor 2 (first): nested default value                          | 1 of 186      |
| minor 3 (first): blame the conversion that breaks              | 2 of 186      |
| minor 4 (first): step 3 does not convert                       | 1 of 186      |
| minor 5 (first): reserved shapes                               | 4 of 186      |
| minor 5 (first): another mandatory key is not a reserved shape | 1 of 186      |
| minor 6 (first): the key of an area with the pattern           | 1 of 186      |
| minor 7 (first): UPDATE_SCHEMAS                                | 1 of 186      |
| serious 2 (first): approved patterns                           | 7 of 186      |
| serious 2 (first): pattern flags                               | 1 of 186      |
| detail: templateLiteral                                        | 1 of 186      |
| detail: coerce                                                 | 1 of 186      |
| detail: rewrite                                                | 1 of 186      |
| detail: refine                                                 | 1 of 186      |
| detail: recursive (lazy)                                       | 1 of 186      |
| detail: catch                                                  | 1 of 186      |
| detail: prefault                                               | 1 of 186      |
| detail: not_json (date)                                        | 1 of 186      |
| detail: not_json (map)                                         | 1 of 186      |
| detail: not_strict (map that lets through)                     | 1 of 186      |
| detail: cannot_freeze                                          | 1 of 186      |
| rule: too_few of a slot                                        | 1 of 186      |
| rule: mandatory additional shape                               | 1 of 186      |
| rule: slots of an additional shape                             | 1 of 186      |
| rule: field in a widget without data                           | 1 of 186      |
| rule: cap of events                                            | 1 of 186      |
| rule: conversion that is not a function                        | 1 of 186      |
| rule: version over the cap                                     | 1 of 186      |
| rule: namespace                                                | 7 of 186      |
| rule: value labels                                             | 2 of 186      |
| rule: cap of lists with value labels                           | 1 of 186      |
| rule: cap of values with a label                               | 1 of 186      |
| net: the copy read again gives the same rules                  | 1 of 186      |

All 52 rows go red with 186 tests. The last row had no case initially: Zod 4.6.7 offers no path to it. A
case simulating a differently-building Zod version was added and everything rerun.

### What was measured

Within the turn, five runs per row, registering 500 types with one options schema (script in the body):

| What is registered                                   | Before (`8e43bde`) | Now           |
| ---------------------------------------------------- | ------------------ | ------------- |
| 500 types with the options of `kpi-card`             | 48 to 66 ms        | 49 to 67 ms   |
| 500 types with the options of `chart-spec` (largest) | 207 to 232 ms      | 253 to 278 ms |

The new cost is building the schema from rules and rereading to compare. Once per type at app start:
negligible. Page validation is unchanged in order of magnitude: the validator is the same kind of Zod
object, built once per version.

Page validation with this ADR's two commands (Zod module imported), five runs:

| What is validated                                       | Before        | Now           |
| ------------------------------------------------------- | ------------- | ------------- |
| Each approved pattern, 50 texts of 20,000 (1,002,896 B) | 5 to 15 ms    | 6 to 14 ms    |
| 200 widgets with the six patterns at once (992,572 B)   | 13 to 15 ms   | 13 to 15 ms   |
| The list of 500 × 500 numbers (503,748 B)               | 147 to 172 ms | 159 to 179 ms |

Same figures, within machine noise.

### What is assumed

- **That Zod stays at 4.6.7** (pinned in `package.json`). A version adding a field or node to approved
  ones makes types using it fail the definition: loud, never silent. If it stops sharing one `when`
  function, no length check passes: loud.
- **That building a node from its definition reproduces it.** If a Zod version changes that, the type
  gives `cannot_copy`.
- **That each widget uses the same Zod copy as `@mixto/widgets`.** The listed constructors come from
  that copy. A schema built with another (the CommonJS build via `require("zod")`, or another version)
  gives `cannot_copy`: loud, never silent. Measured: with `require("zod")` under `tsx`, `z.ZodString`
  differs and the type is rejected. This ADR's commands that used `require("zod")` now import the
  module.

## Third review

Reviewed by Fable 5.2 with high effort, on 2026-11-26, on `97466b8`. It looked only at changes since
`8e43bde`. Previous sections still hold except as corrected here.

**Verdict on the summary: approved with changes, made this round.** The second review's two rules hold:
no denylist remains, and the rule-built validator validates like the author's schema. Two statements
were not true as written, both maintenance-level, none phase-level:

1. "There is a test by identity" tested nothing inside options.
2. "Anything absent gives `options_not_plain` with its path" did not hold for what the reading missed or
   what threw when read.

### Changes from the review

**Serious 1: the identity test did not reach options.** Zod 4.6.7 keeps `def.shape` a getter until first
use. The test's walk recorded the getter without reading its result; `get`'s schema is new each read, so
it only saw the top node. With the author's `error` function copied into the validator (a mutation), the
test stayed green; only the two behavior tests failed. Now the walk reads each getter's result and
checks it reached an option's length check. With the same mutation it goes red.

**Serious 2: reading the author schema could throw, and unseen things passed.** Same cause: reading
trusted the author objects' shape.

- These made `checkWidgetDefinition` and `register` throw: a Proxy with a throwing trap (root, option,
  `_zod`, definition or `.meta()`), a throwing `def.type` getter and 20,000 nested `.optional()`
  (`RangeError`). Only field and option reads caught errors.
- These passed while the registry validated something other than the author schema: non-enumerable or
  prototype-inherited `coerce` (the author accepted `"si"`, the registry did not), inherited checks (a
  `refine` the registry skipped) and an option named `__proto__`, which vanished from the rules.

The result, in `readOptionRules`:

- **Reading a node is a boundary.** Anything thrown while reading it gives `options_not_plain` with
  `cannot_freeze` at the node's path; the root likewise. One `try` per node around its whole reading,
  not one per case.
- **Depth was not closed, and there is no softening that.** The boundary catches stack exhaustion while
  reading (20,000 levels give `cannot_freeze`), but it is no cap. Measured with `register`, 1,500 to
  3,000 levels in steps of 100: some get in, others give `cannot_freeze`, in no order (stack-dependent),
  and at 2,400 `register` threw `RangeError` in a step after reading. The robust fix is a declared depth
  cap with its case. It is a contract rule for the team to decide, before the first real widget.
- **Each node's definition is read whole.** A non-plain-object prototype gives `cannot_copy`. A `Symbol`
  or non-enumerable key gives `field` with its name (or the known name, like `coerce`). No new details.
- **An option named `__proto__` stays in the rules** as an own key, requiring its label like any other.

Cases in `suite.test.ts`: each Proxy trap (five) at each schema place (seven), with a table of results
and no crash; a throwing getter; the 20,000-level schema; things the list cannot see; and `__proto__`.
All five fail without the fix (5 of 191).

### What was judged and holds

- **No denylist.** `REJECTED_DETAILS` and `REJECTED_FIELDS` only name. `acceptsText` and
  `acceptsReference` answer `false` for what they do not name, but walk the already-built schema,
  containing only listed nodes: they do not decide admission.
- **The built validator validates identically.** A schema with every approved node and 40,000 random
  values (seed 607), via the author schema and `parseOptions`: 0 differences in result, data and
  problems.
- **Validation runs no author code except conversions.** A conversion that throws, is `async`, returns a
  throwing getter or Proxy, or mutates its input gives `type_upgrade_failed`, leaving the received page
  unchanged.
- **A hanging conversion cannot be bounded here**, and no cap is needed now. It is synchronous code:
  nothing in-process interrupts it, and a deadline would be a patch. Whoever runs it on external pages
  bounds it by isolation (task 5), as does whoever installs the type (task 9). The contract already
  allows that without `contract: 2`: conversions take and return data, and promises are rejected.
- **Cost is still bounded.** Five runs, within the turn: 500 types with `kpi-card` options, 47 to 66 ms;
  500 types with a column list of seven options, 144 to 167 ms; a 200-widget page of 55 types with 25
  columns each (1,029,932 B), 43 to 66 ms without errors and 56 to 61 ms with.
- **No test loosened.** The five deleted tests are those in "Deliberately changed tests".

"186 tests" and the 52-mutation table in "Second review" predate this round: now 191 tests, mutations
not rerun.

### Left open (minor ones)

- A closed list or object in a tuple's fixed elements asks for no label: `optionTree` ignores
  `prefixItems`. Best closed before the first real widget, like the second review's minor 4.
- A top-level option named `a.b` and option `b` inside `a` share a label path.
- No depth cap: between about 1,500 and 3,000 levels a schema gets in, gives `cannot_freeze` or makes
  `register` throw `RangeError` (at 2,400), stack-dependent. Details above.
- An option named `__proto__`, label written as an own key, passes the definition, and Zod loses its
  value when validating. With `a.b`, it calls for an allowlist of option names.
- A throwing getter outside the options schema (`versions`, `manifest`, `optionLabels`) still makes
  `checkWidgetDefinition` throw (measured). Same class as serious 2, one level up. Not fixed here: it
  needs a new `WIDGET_DEFINITION_REASONS` reason ("the definition cannot be read"), part of the
  contract.

The first three and the depth cap tighten the contract; doing so later would break written types, so
they precede the first real widget.

## Note of 2026-11-26: what task 5 decided

An uninstalled type allows saving but not publishing, without touching the widget; the page is saved as
received and converted on read. Slot column types are checked against the dataset's published version
(ADR 0159).

## Note of 2026-11-26 (task 9)

What the component receives and widget-by-widget page checking (`view.ts`) are in ADR 0166. The app's
registry comes from the installation, and a widget check error is isolated in the viewer.
