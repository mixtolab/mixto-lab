# 0157. The widget contract, its registry and its suite

Date: 2026-11-25. Status: accepted, reviewed (boundary F2-1). F2 task 4, a one-time contract. The first
review of its own approved the summary with changes (the team, 25-Nov-2026); the second approved it with
changes again and asked to close two serious items before entering main, which were closed on 2026-11-26
(see "Second review"); the third approved it with changes, made in its round (see "Third review"). The
summary that holds is the one in the body, and "Approved summary" says the same. What is marked as a
proposal was not asked for by the plan.

## Context

The rationale of F2 ("The widget definition") asks that a widget type be declared like an F1 connector: with
a manifest, and without the viewer or the builder knowing a widget by its name. Page document v1 (ADR 0151)
leaves to this task what depends on the type:

- the schema of each type's `options`, and that the type and its version exist;
- the slots, with their minimum and maximum count;
- which additional shapes (`data.extra`) it accepts, under which name and with which slots;
- which events it emits, which bring a chosen point, and which areas a container has;
- the conversion of options between versions of the type.

## What was decided

The code lives in `packages/widgets/src/`: `manifest.ts` (what is declared and its check), `registry.ts`,
`page.ts` (the page against the types) and `suite.ts` (the contract suite). The pretend types and their
frozen copies are in `src/testing/`.

**1. A definition has four parts.**

| Part       | What it is                                                                                                                                                              |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manifest` | Plain data: `contract` (today 1), `type`, `version` (the current one), `name` and `description` in es and en, `icon`, `category` and `exports` (`csv`, `xlsx`, `image`) |
| `versions` | One declaration for each version of the type, from 1 to N without gaps                                                                                                  |
| `upgrades` | The conversion from N to N+1, one for each N below the current one                                                                                                      |
| `load`     | Loads the component. Only whoever draws calls it: neither registering nor validating                                                                                    |

**2. What each version declares.**

- `size`: minimum and recommended `{ w, h }` in the grid, per breakpoint. The editor and the agent use it;
  validation does not reject a smaller box (proposal: see "For the tasks that follow").
- `data`: `null` if the type carries no data. If it does, `required`, `compare` (whether it admits
  comparison), `slots` and `extra`.
  - A slot says its label, `min` (0 = may be missing) and `max` (up to 50), the roles it accepts
    (`dimension`, `measure`) and the column types (`DATASET_COLUMN_TYPES` of core).
  - An additional shape says its label, whether it is mandatory, whether it admits `compare` and its slots.
  - The caps are those of the document: 20 slots, 10 additional shapes (`PAGE_MAX_SLOTS`,
    `PAGE_MAX_EXTRA_RESULTS`, exported from `page-document.ts`, without copying them).
- `events`: name → `{ label, point, value }`. `point` says whether it brings the chosen point. `value` is
  the list of variable types the event can write with its own value (that of a control); empty, the event
  brings no value.
- `areas`: `null`, or fixed (`{ kind: "fixed", names }`, with a label), or taken from an option
  (`{ kind: "option", option: "tabs", key: "id" }`: a list of objects with that mandatory text).
- `options`, a strict Zod object. Each first-level option is mandatory or has a default value
  (`.default()`), and the default value passes its own schema.
- `optionLabels`: the es and en label of each option, by its path (`tabs`, `tabs.*.label`), one for each and
  none extra.
- `valueLabels`: the es and en label of each value of a closed list, by path and value, one for each and
  none extra (added after the review).

**3. What a type cannot declare.**

- Options its frozen copy does not describe: transforms, `refine`, rewritten or converted values,
  recursion, objects that let unknown keys through, or values that are not JSON. Nor a text pattern or
  format outside the approved list (after the review). It gives `options_not_plain` with `params.detail`, on
  the path of the option. Since the second review it is decided with a list of what is allowed, not of what
  is forbidden: each node type, each field of its definition and what it may be worth
  (`WIDGET_OPTION_NODES`). What is not there does not pass.
- More slots, additional shapes or fields per slot than the document admits.
- An option that names a field or a variable with a loose text. For that there are `optionFieldRef()`
  (`{ kind: "field", field }`) and `optionVariableRef()` (`{ kind: "variable", name }`), with the shape of
  the document's references (proposal). The page recognizes a reference by the shape of the value, not by
  the mark of the schema: every object of `options` that is exactly `{ kind: "field", field }` or
  `{ kind: "variable", name }` is checked, whether the type declares it so or not. A type cannot use those
  two shapes for anything else: `reserved_shape` checks it (after the review).
- Code, expressions or formulas in the options. **Nothing checks this by itself:** a heuristic cannot decide
  what is code (the review of 0151 already rejected it). The review of each widget takes care of it, and
  `scanForCode` keeps warning about the texts of the document.

**4. Names and versions.** The type is `^[a-z][a-z0-9-]{0,39}$` (`WIDGET_TYPE_PATTERN`, the document's) and
its version an integer from 1 to 1000, the document's `typeVersion`. A document that names a type that is
not in the registry gives `unknown_widget_type` on `/widgets/i/type`; one that asks for a version newer than
the type's gives `newer_type_version` on `/widgets/i/typeVersion`, with `typeVersion` and `currentVersion`.
It is never accepted in silence or trimmed. What does not start with `x-` belongs to the catalog; a type
from outside is called `x-<autor>-<tipo>` (after the review).

**5. The page against the types: `validatePageWidgets(raw, registry)`.** It runs `validatePage` and, only if
the page passed whole, checks each widget against the declaration **of its own version**, with the paths of
the document as it arrived. Same format: `{ path, reason, params }`, cap of 100.

| What                       | Problem                                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `options`                  | Zod's structure reasons, on `/widgets/i/options/…` (`not_allowed`, `unknown_key`, `required`…)                      |
| References in `options`    | `unknown_field` (the field does not come from the main shape) or `unknown_variable`                                 |
| `data` without a data type | `data_not_allowed`; a type that asks for data and has none, `required`                                              |
| Slots                      | `unknown_slot` (with `allowed`), `required`, `too_few`, `too_many`, `wrong_role`                                    |
| `extra`                    | `unknown_extra`, `required` if it is mandatory; its slots, like the main ones                                       |
| `compare`                  | `compare_not_allowed`, on the main one or an additional one                                                         |
| Events                     | `unknown_event`; `event_without_point` (point in `from` or in `pass`); `event_without_value`; `wrong_variable_type` |
| Containers                 | `not_a_container`, `unknown_area` (with `allowed`), `duplicate_name` if an area repeats                             |

- The role of a field comes from the shape: `groupBy` is a dimension; measures and calculated fields, a
  measure (`shapeFieldRoles`, exported from core: a single calculation for the document and the contract). A
  field variable is checked for each candidate. Without `groupBy` or `measures`, the document does not know
  the fields and nothing is checked: it goes to saving, as in 0151.
- The column types of a slot are not checked here: the document does not know them. Saving checks them (task
  5), with the registry.

**6. Type version and its conversion.** Every published version has a frozen copy (`freezeVersion`): what
the document can name in it. They are the options schema (its input JSON Schema, with the default values,
and its whole rules in `optionRules`: see "Changes from the review"), the slots (`min`, `max`, roles and
types), the additional shapes, the events (`point`, `value`) and the areas. Labels and size are left out, as
they are corrected without a new version. So changing in place a default value, the maximum of a slot or an
event, which changes how saved pages are read, fails in the suite (`frozen_mismatch`).

- To change something of a version the N+1 is added, with its declaration, its frozen copy and the
  conversion from N to N+1.
- The conversion receives and returns the parts the type controls (`WidgetParts`: `options`, `data` and
  `interactions`). It does not touch identity, layout, title or visibility. It is a proposal: the plan said
  "of options", but with options alone a slot or an event could never be renamed.
- On validating, a widget of an earlier version is validated in its own, converted, and the converted page
  is validated whole again. If the conversion throws or leaves the page invalid, it gives
  `type_upgrade_failed` on `/widgets/i/typeVersion`: it is an error of the type, and the saved page does not
  change. The answer says which widgets were raised (`upgradedWidgets`).
- The areas of a container are not lost in converting: its children would be left without a place. The suite
  checks it with the examples.

**7. The registry.** `createWidgetRegistry()`: `register`, `get`, `require`, `parseOptions`, `list`.
Registering checks the whole definition (`reviewWidgetDefinition`) without running the load or the
conversions. After the review, `register` asks where the type comes from (`origin`) and keeps its own copy of
the definition. Since the second review, that copy comes from what was checked, not from reading the
definition again, and the options are validated with a schema built from the frozen copy (`parseOptions`):
no function of the author reaches what validates. An invalid type throws `validation_failed` with its
problems; a repeated one, `conflict` with `duplicate_widget_type`. The cap is 500 types (the catalog has
49): the one that goes over throws `conflict` with `registry_full` and does not get in, without touching
those recorded. `describeWidget` gives what a type declares in plain data, with the options schema in JSON
Schema, for the API, the F3 panel and the F5 agent.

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

- **That the conversion of a type is correct.** The suite tests it with its examples. If it fails with a real
  page, that page gives `type_upgrade_failed`: it is not opened converted and it is not saved over. Nothing
  is lost: the saved one stays in its version.
- **That a plain schema only throws `RangeError`.** On validating a page no code of the type's author runs,
  except its conversions, which run with a widget in an old version. What ensures it is how what validates
  is built, not a list of what is forbidden: the registry validates with a schema built from the frozen
  rules, which are data, with the Zod constructors of the closed list; no function of the author is copied
  (second review). What does run from the author, and only on checking and registering the definition: a
  default value written as a function (`.default(() => …)`) and an option written as a getter, which are read
  once. If they throw there, the definition does not pass (`cannot_freeze`). What runs on validating is Zod;
  if it throws something that is not `RangeError`, it is thrown: it is an error of the app or the library.
- **That the viewer and the agent read the resolved options** (`resolveWidgetOptions`), with the type's
  default values, and not the saved `options`.

## Proposals: what the plan did not ask for

- The conversion over `options`, `data` and `interactions`, not only options.
- `optionFieldRef` and `optionVariableRef`, and that the page check those references.
- The roles of a slot (`roles`).
- `value` in events (which variable types a control writes) and `event_without_value`.
- Areas taken from an option.
- `optionLabels` by path, outside the frozen copy: correcting a label does not ask for a version.
- Freezing the whole declaration of a version, not only its options.
- The cap of the registry.

## For the tasks that follow

- **Not this task's:** the real widgets of the catalog (tasks 12 to 18), the viewer (9) and the builder
  (F3). Each real widget is a package that declares its definition, its frozen copies and its examples, and
  runs `checkWidgetContract` in its test. Each one adds `zod` to its `package.json`, and that changes
  `pnpm-lock.yaml`: two cannot enter at once.
- **Task 5 (saving).** It runs `validatePageWidgets`, not only `validatePage`. It also checks the column
  types of each slot (`slot.types`) against the dataset's columns. It decides whether it can be saved as
  a draft with a type that is not installed; the widget is never discarded. It also decides whether it saves the
  converted page or leaves it in its version until the next save.
- **Task 9 (viewer).** It builds the registry on loading without naming types: the list of widget packages
  comes from the installation, like the connectors (ADR 0081). It registers each with its `origin`: the
  catalog packages as `"catalog"` and the rest as `"external"`; it is the only thing that stops a third party
  from using a catalog name. It asks for the component with `load` only for the types of the page, and passes
  it `resolveWidgetOptions`. A `load` that fails isolates that widget.
- **Task 17.** A control reads the value it shows from the variable of its `set_variable` on `change`.
- **Task 22 and F3.** They translate the reasons of `WIDGET_DEFINITION_REASONS`, `WIDGET_SUITE_REASONS` and
  `WIDGET_PAGE_PROBLEM_REASONS` with es and en keys; a test must compare them.
- **What the catalog may need and this contract does not let be declared without version 2.** It is added as
  an optional declaration in a version 2 of the contract (`contract: 2`), without invalidating pages:
  - a reference in `options` to a field of an additional shape (today only the main one);
  - drilling down (third batch): a level event or capability, with document v2;
  - that the minimum size reject a smaller box: not today, because it would force the minimum not to grow
    between versions (a conversion does not touch the layout);
  - capabilities that are not seen today: accessible description (task 22), full screen (34).
- **Possible improvement.** Check the widgets also when the page brings problems in other parts, to give
  everything in one pass (the same improvement 0151 leaves for its cross rules).
- **What is still not checked by itself:** that an option is not code or a formula, and that the colors of
  the options come from the theme (a color option has to be a theme name, not a value). They belong to the
  review of each widget.
- **Observations of the review left for later** (they do not change the format of the frozen copy or what a
  type declares):
  - **Conversions are not frozen.** Changing a published conversion together with its examples passes the
    suite. A conversion is code; freezing it would ask to freeze examples of real pages per version. The
    review of each widget takes care of it.
  - **`resolveWidgetOptions` swallows any error** and returns `null`; `optionProblems` only swallows
    `RangeError`. The registry validates with a schema built from the frozen copy, which has no function of
    the author, so another error belongs to the app or to Zod. Task 9 decides whether the viewer shows it as
    an error or isolates it.
  - **The load deadline of the suite (5 s)** may give a false red with a heavy component and the machine
    loaded. It is raised with `loadTimeoutMs`; task 9 says how much a real component weighs.
  - **Additional shapes have a fixed name:** a chart with one shape per layer declares them one by one, up to
    ten. If the catalog asks for more, it goes as an optional declaration in `contract: 2`.
  - **What the component receives** is set by task 9; `WidgetDefinition<Component>` lets it be added.
- **An address has no approved form** (see "Changes after the review", serious 2). The catalog asks for it
  for the image, the button or link and the card gallery. The image task, which is the first to use it, adds
  to the list a web address that does not rewrite the value, with its case, its measure with texts of 20,000
  characters and its reason in this ADR. Adding it breaks no frozen copy.

## Changes from the review

Reviewed by Fable 5.2 with high effort, on 2026-11-25. Two serious ones, both of maintenance: one fixed in
the round and one open, which asks for another round. None of the phase.

### Serious, fixed: the frozen copy did not say everything Zod validates

It was only the JSON Schema of the options schema, and what could not be frozen was looked for with a list of
what is forbidden. Three kinds of change to a published version passed the suite green:

- what the JSON Schema does not say: the protocol and domain of `z.url()`, the algorithm of `z.jwt()`, the
  flags of the pattern of a format (`z.email({ pattern: /…/i })`);
- what `.meta()` overrides: `z.string().max(5).meta({ maxLength: 100 })` froze 100, and lowering the real
  maximum to 3 did not change the copy. That same JSON Schema is what the API, the panel and the agent read;
- a format of one's own (`z.stringFormat("x", fn)`), which validates with a function of the author and
  passed as plain.

The fix does not add cases to the list of what is forbidden: it freezes the whole rules.

- `freezeVersion` adds `optionRules`: the Zod definition of each node of the schema, in plain data
  (`freezeOptionRules`). It is what Zod reads on validating, so nothing that is validated is left outside. A
  pattern is saved with its flags. The text of an error (`error`) does not go in: it does not change what is
  accepted.
- What is not data cannot be frozen, and the definition does not pass: a function or recursion give
  `options_not_plain` with `detail: "cannot_freeze"`.
- Zod puts two functions of its own in plain definitions, and those are left: the `when` of its length
  checks, and the `fn` of a format that is only a pattern (`z.hex()`, `z.hash()`,
  `z.stringFormat("x", /…/)`), whose pattern stays frozen in `pattern`. Both are compared with those of the
  library that is running, not with a copy. A function of the author is none of those.
- `.meta()` can only carry `title`, `description` and `widgetReference`. Another key gives
  `options_not_plain` with `detail: "meta"`.
- The ten copies of the pretend types were written again (they were not in main). They weigh 38.7 KB
  altogether.

**What is assumed.**

- That the internal shape of the Zod definition does not change without the version of `zod` changing, which
  is fixed (4.6.7). If on raising it it changes, the copies give `frozen_mismatch` or a plain schema gives
  `cannot_freeze`: it fails red, never in silence, and nothing is lost. Raising `zod` becomes a task that
  writes the copies again, with review. The test «un esquema llano con todo lo que Zod ofrece para JSON se
  puede congelar» warns first.
- That the author does not cheat on purpose: whoever writes a function with the same text as Zod's and adds a
  `pattern` to it gets through. The contract takes care of mistakes, not of a package installed in bad faith,
  which anyway runs its code in `load` and in the conversions.

**Red without the fix.** With `manifest.ts` as it was (`c19d575`), six cases of `suite.test.ts` fail: the
four `frozen_mismatch` (protocol, domain, algorithm and flags) and the two `options_not_plain` (`meta` and
the format of one's own).

### Serious that stayed open: a regular expression of the author could hang validation

**Note of 27-Dec-2026:** it is closed now. See "Serious 2, closed: only approved patterns and formats",
further down. What follows describes how it was then.

Point 9 said that the cost cap holds for every type. It holds for the crash (`RangeError`) and for the number
of problems. It does not hold for time: with `t: z.string().regex(/^(a+)+$/)` in a type and a text of 28
characters in the page, `validatePageWidgets` takes 2.1 s, and it doubles with each extra character (24:
82 ms; 26: 399 ms). With 40 it is hours, and the document admits texts of 20,000. Whoever can save a page
leaves the process dead if a single registered type has a pattern like that.

It was not fixed in this round because it asks for a decision that touches the catalog:

- **The easy way** is to look for dangerous patterns with a heuristic. It is not enough: there is no heuristic
  that finds them all, and this ADR already rejected one for code.
- **The correct way** is that an options schema only use approved patterns: those `core` exports
  (`PAGE_NAME_PATTERN`, `WIDGET_TYPE_PATTERN`) and Zod's formats. A `regex` with another pattern gives
  `options_not_plain`. It goes in `plainOptionProblems`, with its case in `suite.test.ts`. It is longer: one
  has to see which patterns the F2 catalog asks for before closing the list, and decide whether
  `templateLiteral` goes in.
- Conversions (`upgrades`) are code of the author and can take as long as they like: no schema closes that,
  and it is still for the review of each widget.

### What was measured

Outside the turn (another thread had it), with the fix, three runs: 500 types register in 27 to 49 ms; a page
of 200 widgets of 55 different types, with 50 columns each and errors in the options (715 KB), is checked in
57 to 78 ms.

Ten rules can be removed without a test going red: the `too_few` of a slot, the mandatory additional shape,
the slots of an additional shape, the reference to a field in a widget without data, four details of
`options_not_plain` (`coerce`, `rewrite`, `regex_flags`, `recursive`), the cap of events, a conversion that
is not a function and the version over the cap. Today they work: they remain as an observation.

### Minor ones, not fixed

They go to the review report, each with its failure.

1. `option_without_default` is skipped with `.optional().nullable()`, with a union that has an optional
   branch and with `.optional().readonly()`.
2. `bad_default` only looks at the first level: a nested default value that does not pass its schema reaches
   the component.
3. With two widgets in an old version and a single broken conversion, `type_upgrade_failed` blames both
   types.
4. The suite gives two problems for one broken conversion, and one with the path
   `/examples/N/nombre/typeVersion`, which does not exist in the harness.
5. Nothing stops a type from using `{ kind, field }` or `{ kind, name }` for something else: the page gives
   `unknown_field` to a valid option.
6. Areas taken from an option do not require the name pattern: a tab with an `id` with spaces passes the
   definition and can never have children.
7. `testing/index.ts` says the copies are written with `UPDATE_SCHEMAS=1`, and nothing reads that variable.
8. A default value written as a function (`.default(() => …)`) passes as plain: it runs four times on
   checking the definition and on each validation; if it throws, `validatePageWidgets` throws that error. The
   copy freezes the value it gave, not the function.

## Approved summary

Approved **with changes** by the review of its own (Fable 5.2 with high effort, 2026-11-25; the team's
decision of 25-Nov-2026). The changes are the sentences in bold. The second review (2026-11-26) found that
this text contradicted the code in several points (its minor item 6): it was corrected on 2026-11-26 so that
it says what the code does today, and what was corrected is in italics. The approved text as it was is still
in the history (`8e43bde`). This summary and the one in the body say the same; if they ever differ, the one in
another change holds.

**What a type declares.**

- `manifest`, in plain data: `contract: 1`, `type`, `version` (the current one), name and description in es
  and en, icon, category and what it exports.
- `versions`, from 1 to N without gaps. Each version declares:
  - `size`: minimum and recommended per breakpoint. It does not reject;
  - `data` (`null` if it carries none): slots with `min`, `max`, roles (dimension or measure) and column
    types; additional shapes (`extra`) by name, with their slots and whether they admit `compare`;
  - `events`: whether they bring the chosen point (`point`) and which variable types they write with their
    value (`value`);
  - `areas` of a container, fixed or taken from an option (`tabs[].id`);
  - `options`, a strict Zod object with default values, `optionLabels` (es and en) by path _and
    `valueLabels` (es and en) for each value of a closed list, also for each key of a closed-list map._
- `upgrades` from N to N+1, and `load`, the deferred loading of the component.

**What it cannot declare.**

- **An options schema that is not data only:** transforms, `refine`, rewrites, recursion, non-strict
  objects, values that are not JSON, **a function of one's own (a format made with a function) or a `.meta()`
  with keys that describe the value.** _It is decided with a list of what is allowed: each node type, each
  field of its definition and what it may be worth (`WIDGET_OPTION_NODES`). What is not there gives
  `options_not_plain` with its path. Nor a text pattern or format outside the approved list. The default
  value written as a function is read once on registering and stays as data._
- Optional first-level options without a default value _(any form that lets the key be missing)._
- More slots, additional shapes or fields than the document admits.
- **The shapes `{ kind: "field", field }` and `{ kind: "variable", name }` for anything other than a
  reference** _(`reserved_shape` checks it)._

**What the contract does not check by itself, and the review of each widget takes care of.** They are four
things:

- that an option is not code or a formula;
- **that a field or a variable do not go as loose text instead of a reference** (the pretend type
  `chart-spec` does it, and it passes);
- **that a color comes from the theme;**
- **that a conversion does not take too long** _(the list of approved patterns closes the time of a regular
  expression)._

**Name and version.** The type uses the document's pattern and its version is the `typeVersion`. A type that
is not there gives `unknown_widget_type` on `/widgets/i/type`. A version newer than the registered one gives
`newer_type_version` on `/widgets/i/typeVersion`. It is never accepted in silence or trimmed.

**The page against the manifests: `validatePageWidgets(raw, registry)`.** It runs `validatePage`, and only
if it passed whole checks each widget against the declaration of its own version, with the paths of the
document as it arrived and the same format `{ path, reason, params }`:

- `options`, with the type's schema;
- slots (`unknown_slot`, `required`, `too_few`, `too_many`, `wrong_role`) and `extra` (`unknown_extra`, plus
  their slots);
- `compare_not_allowed`;
- events: `unknown_event`, `event_without_point`, `event_without_value` and `wrong_variable_type`;
- areas: `not_a_container`, `unknown_area` and `duplicate_name`;
- references inside `options` (`unknown_field`, `unknown_variable`).

**The cost cap covers the crash and the number of problems, for every type:** if the type's schema cannot
join its problems (`RangeError`), the widget gives `too_many_problems` and validation does not fall; at most
101 problems per widget are translated from Zod. **It does not cover the time of what the author writes.**
_On validating, the only thing of the author that runs are their conversions: the registry validates with a
schema built from the frozen copy, without any function of the author, and the patterns are the approved
ones._

**How the version of a type goes up.** Each version has a frozen copy (`freezeVersion`), which the suite
compares. **It carries the JSON Schema of the options and their whole rules (`optionRules`),** plus slots,
additional shapes, events and areas; it leaves out labels and size. Changing a published version fails
(`frozen_mismatch`): the N+1 is added with its conversion. _The registry validates with the schema built from
those rules._

The conversion goes over `options`, `data` and `interactions`. Each example of N converted has to give
exactly its pair of N+1 and not remove areas from a container. On validating, an old widget is validated in
its version, converted, and the converted page is validated again. If it fails, it gives
`type_upgrade_failed` and the saved page does not change. **Conversions are not frozen.**

**Why it is approved.** What the F2 catalog asks for can be declared without `contract: 2`:

| Case                                  | How it is declared                                               |
| ------------------------------------- | ---------------------------------------------------------------- |
| Table with columns the person defines | Slots, and a list of options with `optionFieldRef()` per column  |
| Chart with layers                     | A list of layers in `options`, with references to the main shape |
| Container with tabs                   | `areas` taken from `options.tabs[].id`                           |
| Filter that sets a variable           | An event with `value` and `set_variable` without `from`          |
| Text without data                     | `data: null`, or `data.required: false`                          |
| Third-party widget                    | _The same definition and suite; it is called `x-<autor>-<tipo>`_ |

_The labels of the values of a closed list and the namespace of the types, which this summary left open,
were decided after the review: `valueLabels`, mandatory from now, and `x-<autor>-<tipo>` for a type from
outside, which `register(definition, origin)` checks._

**Open, and why it does not stop it.** All of this is added later as an optional declaration, without touching
the types already written or invalidating pages:

- a reference to a field of an additional shape. Today a layer that draws from `extra` cannot name its
  fields. It is added as a new shape of three keys, which contract 1 does not recognize;
- additional shapes have a fixed name: a chart with one shape per layer declares them one by one, up to ten;
- what the component receives. `WidgetDefinition<Component>` is generic: task 9 sets it;
- the third batch (drilling down) asks for `contract: 2`, as "For the tasks that follow" already says;
- saving (task 5): the column types of each slot, and what to do with a type that is not installed.

**Sensitive paths.** Agreed to add `^packages/widgets/src/` without `testing/`: it is a one-time contract,
and `validatePageWidgets` is going to decide which page gets saved. The frozen copies of each real widget
(`schemas/`) should go in too, like `^packages/core/schemas/`: a copy that is edited together with its
version lets the change through.

## Changes after the review

Second round, on 2026-11-25 (Opus 5.5 with high effort), by the orchestrator's decision: everything the
review left is closed before entering main, because the contract does not yet have any real widget on top
and changing it today does not cost a version of each type. "Approved summary" stays as it was; this is what
changed since then, point by point.

### Serious 2, closed: only approved patterns and formats

A regular expression of the author could hang validation (`/^(a+)+$/`: 2.1 s with 29 characters, double with
each one more). The easy way was to look for dangerous patterns; it is not enough, because no heuristic finds
them all. The correct one was done: **a closed list**.

- An options schema can only use the patterns of `WIDGET_OPTION_PATTERNS`, which `core` exports
  (`packages/core/src/widget-option-patterns.ts`), and the Zod formats of `WIDGET_OPTION_FORMATS`. Any other
  `regex`, a `templateLiteral` or a text format that is not in the list gives `options_not_plain` **with the
  path of the option** (`/versions/1/options/t`, `/versions/1/options/spec/layers/*/id`), with
  `detail: "pattern"` or `"format"`.
- What the expression does is compared (its text and its flags), not where it comes from. The patterns of
  Zod's formats are taken from the running library, like the `when` of the previous round: a
  `z.iso.date({ pattern })` with another pattern, or a `datetime` with another precision, does not pass.
- Every regular expression that appears anywhere in a definition, even if it is not in a format, has to be in
  the list. Today Zod 4.6.7 puts none outside a format; if a new version does, the rule catches it (case
  «una expresión regular fuera de un formato»).
- Now all the `options_not_plain` say the path of their option, not only those of patterns. Those that cannot
  be located (`cannot_freeze`, `cannot_copy`) go on `/versions/N/options`.
- `regex_flags` is no longer a separate detail: an approved pattern with flags is not the approved pattern,
  and gives `pattern`. The branch was deleted.

**The list comes from the F2 catalog.** "F2 widget catalog" was walked type by type:

| What the catalog asks for                                       | How it is declared                                  | Pattern                  |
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

What does not fit in a closed list, and why it is not needed:

- **A format written as a template** (`#,##0.00`, `dd/MM/yyyy`): it is a language of its own, and validating
  it with a pattern is just what cannot be bounded. The format goes structured (style, decimals, compact),
  and the currency, language and time zone come from the workspace's configuration, as "Format and theme"
  already asks.
- **A color written as a value** (`#ff0000`, `oklch(…)`): the catalog cannot ask for it, because colors come
  from the theme. core's `colorSchema` is for the theme editor, not for a widget.
- **The dynamic values of a text** (`{venta}`): the component reads them on drawing; the schema only bounds
  the length.
- **Small multiples** repeats a chart: if it named the type in `options`, its options could not be
  validated. It goes as a container with a fixed area, with the chart as a child, and does not ask for
  `WIDGET_TYPE_PATTERN`.
- **An address** is not approved yet, although the catalog asks for it. Zod's `url` format rewrites the
  value: it trims spaces and removes tabs and line breaks, so the component would not receive what the
  document saves. It is the same thing the contract forbids with `rewrite`, and approving it would be an
  exception without saying so. `z.url()` also accepts any protocol, `javascript:` too. The image and link
  task decides it (a web address that rewrites nothing, with its case and its measure); adding it then breaks
  no copy. Case: «una dirección web, que recorta el valor» gives `format`. Measured with Zod 4.6.7, from
  `packages/widgets`:

  ```sh
  node -e 'const { z } = require("zod"); for (const [n, s] of [["httpUrl", z.httpUrl()], ["url", z.url()]]) { const v = "  https://ejemplo.test/a\tb\n "; console.log(n, JSON.stringify(v), "->", JSON.stringify(s.parse(v))); }'
  # httpUrl "  https://ejemplo.test/a\tb\n " -> "https://ejemplo.test/ab"
  # url "  https://ejemplo.test/a\tb\n " -> "https://ejemplo.test/ab"
  ```
- Email, Zod's identifiers (`uuid`, `nanoid`…), the time alone and text checks (`startsWith`, `lowercase`)
  are not asked for by any type: they stay out. `z.email()` also has an ambiguous pattern (`(?:X+\.)*X*X@`).

Starting strict is the correct thing: adding an approved pattern later invalidates no saved copy. Removing it
does, so each one that is added brings its case, its measure and its reason here.

**What was measured.** Within the turn, five runs per row. Each approved pattern with 50 texts of 20,000
characters made to go through the whole pattern before failing (the page is just under 1 MiB), and a page of
200 widgets with all the patterns at once:

| What is validated                 | Size      | Time        | Problems |
| --------------------------------- | --------- | ----------- | -------- |
| name                              | 1002896 B | 7 to 15 ms  | 50       |
| date                              | 1002896 B | 5 to 6 ms   | 50       |
| datetime offset=false local=false | 1002896 B | 6 to 7 ms   | 50       |
| datetime offset=false local=true  | 1002896 B | 7 to 8 ms   | 50       |
| datetime offset=true local=false  | 1002896 B | 6 to 7 ms   | 50       |
| datetime offset=true local=true   | 1002896 B | 7 to 7 ms   | 50       |
| 200 widgets, 6 patterns each      | 992572 B  | 13 to 15 ms | 101      |

All the pages fail in the options of their widgets (`bad_format` on `/widgets/0/options/v/0` and following),
so the check reaches each text; none is cut earlier in the document. The one of 200 widgets cuts at the cap
of 100 problems. To compare, the pattern of the serious item, which no longer passes the definition, run by
hand with Zod: `886 ms` with 26 characters. The address is no longer measured: it is not approved.

It is repeated from the root with the command below.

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

**Red without the fix.** With `formatProblem` without effect, twelve cases of `suite.test.ts` fail, among
them `/^(a+)+$/`; without the every-expression rule, the case that simulates it; without the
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

**Minor item 8, without ornament.** From outside it cannot be known whether `.default()` received a value or a
function: Zod keeps it in a closure, and `.default(1)` and `.default(() => 1)` leave the same definition. Any
detection would be a heuristic. What was done:

- The registry keeps its own copy of the schema (`copyOptionSchema`), node by node, built with the same
  constructor of each Zod node. The default value is read **once**, on registering, is copied as JSON and
  stays as data: each use receives its own copy.
- The author's function **is not rejected**: it runs a few times on checking and registering the definition,
  and never again. If it throws there, the definition does not pass (`cannot_freeze`, case «un valor por
  defecto que lanza al revisarlo»). If it would throw later, it no longer matters: the test breaks it on
  purpose after registering, and validation gives the same and does not throw.
- `checkWidgetDefinition` checks that the copy freezes the same as the original (the JSON Schema and the
  rules). If not, `options_not_plain` with `detail: "cannot_copy"`: if a version of Zod builds a different
  node from its definition, the type does not get in, instead of validating something else in silence. The
  real case that exists today is `z.base64()`, whose JSON Schema does not come from its definition; it is not
  approved, so it does not arrive. The test of "everything Zod offers" copies the rest and compares.

### The ten rules without a case (eleven)

The review counted ten; there are eleven. Each one now has its case, and the mutation that removes it goes red
(full table, below):

- the `too_few` of a slot, the mandatory additional shape and the slots of an additional shape
  (`page.test.ts`);
- the reference to a field in a widget without data (`page.test.ts`);
- the details `coerce`, `rewrite` and `recursive` of `options_not_plain`, and the one that was `regex_flags`,
  which is now "an approved pattern with flags" (`suite.test.ts`);
- the cap of events, a conversion that is not a function and the version over the cap (`suite.test.ts`).

And others that the review did not count and had no case either: the details `catch`, `prefault` and
`not_json` (a date and a JavaScript map), `cannot_freeze`, and the two caps of `valueLabels` (how many lists
and how many values per list).

### Three observations that belonged to the contract

**The registry kept the definition by reference.** Decided: its own copy. Changing it later would have changed
what validates each saved page. `register` keeps `copyWidgetDefinition`: the data copied and frozen, and the
schema of each version copied node by node. The load and the conversions are code and the same functions are
kept, in a list that does not change. It is the same mechanism as minor item 8. Case: «cambiar la definición
después de registrarla no cambia lo que se valida» (it changes a slot, the list of an `enum` and the whole
version).

**A type name carried no author prefix.** Decided: the space is reserved inside the document's pattern, which
is not touched (it is in main), and it is decided by the name alone:

- what does not start with `x-` belongs to the catalog, also what the catalog adds later;
- a type from outside is called `x-<autor>-<tipo>` (`WIDGET_EXTERNAL_TYPE_PATTERN`: author of 1 to 16
  letters and numbers, starting with a letter).

So a type from outside never clashes with a future one of the catalog, and a page saved with one is never read
with the other, which was the serious part: without a space, uninstalling the outside one and adding a catalog
one with the same name read the pages with another schema. Two places check it:

- `register(definition, origin)`: whoever builds the registry says where each package comes from (`"catalog"`
  or `"external"`), without a default value. A name that is not of its space gives `validation_failed` with
  `reserved_type_name` on `/manifest/type`.
- the suite takes the space from the name: an `x-medidor` without an author does not pass it.

What is not checked by itself: that a third party who calls their type `medidor` registers it as from outside.
The installation knows that (task 9), not the contract. Cases: three in `registry.test.ts` for those that do
not get in, two for those that do, and one in `suite.test.ts`.

**The labels of the values of a closed list had nowhere to be declared.** Decided: `valueLabels`, in the same
place and with the same form as `optionLabels`, outside the frozen copy (correcting a label does not ask for a
version). By path of the option and value, each in es and en, never as loose text:
`{ format: { currency: { es: "Moneda", en: "Currency" } } }`. It is **mandatory from now**, one for each value
of each `z.enum` and `z.literal`, none extra (`missing_label`, `unknown_label` on
`/versions/N/valueLabels/<camino>/<valor>`), because requiring it later would indeed break all the written
types. The values of a reference carry none: the reference is a single option. `describeWidget` delivers it to
the F3 panel and the agent.

### What was not touched

- The frozen copies of the nine pretend types did not change: none used a pattern outside the list, and
  `valueLabels` does not go in the copy.
- `pnpm-lock.yaml`: no changes in this round. `core` adds a file and a line of its index.

### The mutations

Each row removes a fix or a rule, runs the tests of `@mixto/widgets` and returns the file to the tip with
`git checkout` (at the end, `git status` clean). It is the table of that round; today's is in "Second review":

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

They are 37 rows, and all 37 go red. In a first run, with 156 tests, the every-regular-expression row did not
go red: today Zod puts none outside a format, and no case got there. The case that simulates it was added («una
expresión regular fuera de un formato tampoco pasa») and everything was run again. The last eleven rows are
from a third batch, after the advisor's review: the address, `z.unknown()` and `z.any()`, the negative side of
the reserved shape, and the details and caps that had no case. The mutation script goes in the body.

### Observations left for later

They go in "For the tasks that follow": conversions are not frozen; `resolveWidgetOptions` swallows any error
and `optionProblems` only `RangeError`; the load deadline of the suite; additional shapes with a fixed name;
and what the component receives.

## Second review

Reviewed by Fable 5.2 with high effort, on 2026-11-26, on `8e43bde`. It did the whole review and reached its
cap before the fixes; a third round did them the same day (Opus 5.5 with high effort). What the previous
sections say still holds, except what this one corrects.

**The verdict, as it is in its report:** «Aprobado con cambios, y todavía no entra a main: las tres decisiones
del contrato y la lista cerrada de patrones se sostienen, pero dos frases del resumen no son ciertas hasta
cerrar los dos graves.» The changes it asked for, as concrete rules:

1. The copy that validates carries no function of the author (serious 1).
2. The node types of an options schema are a closed list (serious 2), as the patterns already are.
3. `register` rejects an `origin` that is not in the list (minor 3).
4. The keys of a closed-list map carry a label in `valueLabels` (minor 4), before the first real widget.
5. The ADR says which text rules (minor 6).

All five are met. The summary that holds is the one in the body, and "Approved summary" was corrected to say
the same.

### The pattern that repeated, and the cause

Three times in a row a review found something that slipped through because the contract decided with a list of
what is forbidden: the frozen copy (everything the list did not name passed), the text patterns, and now the
node types (`NOT_PLAIN`: `z.success()` passed) and the author's functions that survived in the registry's copy
(an `error` written as a function, or a `when` or an `fn` with the same text as Zod's, because `isZodOwn`
compared texts). Fixing those two cases and waiting for the fourth would have been a patch. The cause was
changed, with two rules.

### Rule 1: everything with a list of what is allowed

`OPTION_NODES`, in `manifest.ts`, is the closed list of the nodes an options schema can have, and
`WIDGET_OPTION_NODES` exports it as data (node type → fields). It is what a plain schema produces with what is
approved in Zod 4.6.7, and nothing else:

- **Nodes:** `string`, `string/date`, `string/datetime`, `number`, `number/safeint`, `boolean`, `null`,
  `never`, `enum`, `literal`, `array`, `tuple`, `record`, `object`, `union`, `union/discriminated`,
  `default`, `optional`, `nullable`, `readonly` and `nonoptional`. **Checks:** `min_length`, `max_length`,
  `length_equals`, `greater_than`, `less_than`, `multiple_of` and `regex`. The node type is Zod's `type`,
  with the format if it has one; a check only counts in the list of its node (text ones on a text, number
  ones on a number, length ones on a list).
- **Fields:** each node says each field its definition can have and what it may be worth: one of some values
  (`type`, `check`, `format`, `precision: null`, `inclusive: false` of a discriminated union), a finite
  number, a yes or no, a text, the entries of an `enum`, the values of a `literal`, a pattern of the list of
  that place, a child node, a list of nodes, the options of an object, the `never` of a strict object, or the
  default value as JSON.
- **What is not there gives `options_not_plain` with its path**: a node, with `detail: "node"` and
  `params.node` (`success`, `intersection`, `union/exclusive`, `unknown`…); a field, with `detail: "field"`
  and `params.field`; a value, with `detail: "value"` and `params.field`. What was already known keeps its name
  (`transform`, `refine`, `rewrite`, `coerce`, `catch`, `prefault`, `recursive`, `not_json`, `not_strict`,
  `pattern`, `format`): those names only name, they do not decide. One problem per node, the first, with the
  fields in alphabetical order.
- **The constructor is also in the list.** The same definition with another constructor validates something
  else, and neither the rules nor the JSON Schema say it: `z.stringFormat("date", patrón)` is called `date`
  and carries the approved pattern, but it is another constructor and validates with a function. It gives
  `format`; an approved node with another constructor, `cannot_copy` on its path.
- **`when`, by identity.** In Zod 4.6.7, the `when` of the length checks is a single function of the library
  (`_whenHasLength`), the same in all. The function itself is compared, not its text: a `when` of the author
  with the same text gives `value`. The text of an error (`error`, which Zod always keeps as a function, also
  for a message written as text) is admitted and not copied: `problemsFromZod` does not use Zod's message
  (`packages/core/src/documents-problems.ts` does not read it).
- **Recursion without `lazy`.** An object that names itself with a getter, Zod 4's way of recursion, gives
  `recursive` on the path where it repeats; before it overflowed or passed.

Decided, outside the list:

- **`intersection`.** The page read it wrong (minor 1) and the catalog does not ask for it. Removing it closes
  minor 1.
- **`z.xor()`** (a union that requires a single branch) and partial maps or maps that let keys through
  (`z.partialRecord`, `z.looseRecord`): no type asks for them.
- **`z.any()` and `z.unknown()`.** They accept any value, also a reference. Before they gave `reserved_shape`;
  now they are not in the list and give `options_not_plain` with `node`. Leaving in the list something that is
  always rejected made no sense.

**The test that looks after the list does not enumerate it by hand.** «El esquema con todo lo aprobado pasa, y
usa cada nodo y cada campo de la lista cerrada» builds a schema with each approved node and field, checks that
it passes the definition and compares the fields each definition really brings with `WIDGET_OPTION_NODES`. If
a version of Zod adds a field to one of those nodes, the schema stops passing (unknown field); if it changes a
name or stops putting it, the comparison fails. A node Zod adds is not used by anyone yet and does not pass: it
is outside the list without anyone naming it.

### Rule 2: no code of the author reachable from what validates

The robust thing was done: **the registry builds its validator from the frozen copy**, which is data.

- `readOptionRules` reads the author's schema once against the list, and takes its rules (those of
  `optionRules` in the frozen copy, now with the approved `.meta()`). No function passes into the rules.
- `optionSchemaFromRules` builds the schema from the rules, node by node, with the constructor of the list and
  the definition copied from the data. The only functions that remain are those the library puts when building
  each node. The default value stays as data, and each use receives its copy.
- `reviewWidgetDefinition` checks the definition and returns what was checked: the manifest and each version as
  they came out of their schemas, and the rules of each options schema. Everything else of the check (reserved
  shapes, default values, the key that may be missing, labels, areas) is looked at on the built schema. The
  registry keeps that (`copyWidgetDefinition`) and does not read the definition again: what was checked is what
  validates. Before, it checked the original and kept another copy, made afterwards (an observation of the
  review).
- The registry validates with a schema built once per version, which does not leave it (`parseOptions`).
  `validatePageWidgets`, `resolveWidgetOptions` and the suite validate through there.
- What the build gives, read again, has to give the same rules; if not, `cannot_copy`. With Zod 4.6.7 it
  always gives the same: the case simulates it with a constructor that changes a maximum on building.

What this ensures, no more and no less: **on validating a page no code of the author runs, except their
conversions, with a widget in an old version.** On checking and registering it does run: a default value
written as a function and an option written as a getter are read once per check. The suite reads again on
freezing each version.

The tests, in `registry.test.ts`:

- «ninguna función del esquema del autor se alcanza desde lo que valida el registro»: it walks everything
  reachable by properties (values and getters) from the author's schema and from the one the registry
  delivers, and no function of the author is in both. Those of the library (what Zod exports, and its `when`)
  are excluded by identity, not by name.
- «la función de error del autor no se llama al validar» and «una función del autor que lanza no hace lanzar a
  la revisión de la página»: they go through `validatePageWidgets`, because a closure is not seen by walking
  properties.

### How each serious one was left

| Serious                                        | How it was left                                                                                                                                             |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Author code runs on validating              | Closed at the cause: the validator comes from the frozen rules (rule 2). `isZodOwn`, `RULES_IGNORED` and the node-by-node copy of the original were deleted |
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

Freezing the Zod schema did not work: Zod 4.6.7 builds its methods on first use, and a frozen schema can no
longer be used (measured: `safeParse` throws `TypeError`). That is why what validates stays inside the
registry, and what goes out is a copy.

The other observations of the review: nothing ties an author to their prefix (the installation takes care of it,
task 9); a page with a type from outside that is not installed (task 5); `z.literal(1)` and `z.literal("1")` on
the same path share a label (it stays so: the label is by text).

### Tests that changed on purpose

- «todo lo que Zod ofrece para JSON se puede congelar y copiar igual» was replaced by «el esquema con todo lo
  aprobado pasa, y usa cada nodo y cada campo de la lista cerrada» and «el esquema armado desde las reglas dice
  y valida lo mismo que el original» (the same rules, the same JSON Schema and the same answers with 16
  values). What is not approved is no longer copied.
- «de todo eso, lo que no es un patrón ni un formato aprobado pasa la definición» was deleted: it required that
  `intersection` and `z.xor()` pass, and now they do not (two new cases).
- «una expresión regular fuera de un formato tampoco pasa» is now «un campo planta en un nodo aprobado, aunque
  sea una expresión, no pasa»: it gives `field` with `pattern`, not `pattern`. An expression can only go in a
  `pattern` field of the list.
- «una copia que no sale igual que el original no pasa la definición (cannot_copy)» is «un nodo aprobado con
  otro constructor no pasa la definición»: the problem goes on `/versions/1/options/flag`, not on
  `/versions/1/options`. The `z.base64()` part was deleted: what is not approved is not copied.
- «la copia congelada cambia con lo que el JSON Schema no dice» tried the protocol and domain of a URL, the
  algorithm of a JWT and the flags of an email: none can be frozen any more. The property remains with
  something approved: whether a check cuts off the rest (`abort`).
- «un formato de solo patrón congela su patrón, con banderas» was deleted: `z.stringFormat` no longer passes
  (two new cases).
- «un valor por defecto que lanza al revisarlo»: the problem goes on `/versions/1/options/goal`.
- The two `reserved_shape` of `z.unknown()` and `z.any()` are `options_not_plain` with `node`.
- The `frozen_mismatch` case that changed a web address for a date changes a date and time for a date: the
  address can no longer be frozen.
- The copy of `table` (`table.v1.json`) was written again: its rules carry the `.meta()` of the reference. The
  other seven did not change (the suite compares them without looking at key order).

### The mutations

Each row removes a fix or a rule, runs the tests of `@mixto/widgets` and returns the file to the tip with
`git checkout` (at the end, `git status` clean). It replaces the table of "Changes after the review": several of
its rows mutated code that no longer exists. The script goes in the body.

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

They are 52 rows, and all 52 go red with 186 tests. The last row had no case in the first run: with Zod 4.6.7
there is no way to get there. The case that simulates a version of Zod that builds differently was added, and
everything was run again.

### What was measured

Within the turn, five runs per row, registering 500 types with the same options schema (the script goes in the
body):

| What is registered                                   | Before (`8e43bde`) | Now           |
| ---------------------------------------------------- | ------------------ | ------------- |
| 500 types with the options of `kpi-card`             | 48 to 66 ms        | 49 to 67 ms   |
| 500 types with the options of `chart-spec` (largest) | 207 to 232 ms      | 253 to 278 ms |

The new cost is building the schema from the rules and reading it again to compare it. It happens once per
type, on starting the app: it does not weigh. Validating a page does not change order: the schema that
validates is the same kind of Zod object as before, built once per version.

Validating pages, with the two commands of this ADR (with the Zod module imported), five runs:

| What is validated                                       | Before        | Now           |
| ------------------------------------------------------- | ------------- | ------------- |
| Each approved pattern, 50 texts of 20,000 (1,002,896 B) | 5 to 15 ms    | 6 to 14 ms    |
| 200 widgets with the six patterns at once (992,572 B)   | 13 to 15 ms   | 13 to 15 ms   |
| The list of 500 × 500 numbers (503,748 B)               | 147 to 172 ms | 159 to 179 ms |

The same figures, within the noise of the machine.

### What is assumed

- **That Zod stays at 4.6.7** (fixed in the `package.json`). A new version that adds a field or a node to what
  is approved makes no type that uses it pass the definition: red, never silence. If it stops using a single
  function for `when`, no length check passes: red.
- **That building a node from its definition leaves it the same.** If a version of Zod changes it, the type
  gives `cannot_copy`.
- **That each widget uses the same copy of Zod as `@mixto/widgets`.** The constructors of the list are those of
  that copy. A schema built with another (the CommonJS one, with `require("zod")`, or a different version)
  gives `cannot_copy`: red, never silence. Measured: with `require("zod")` from `tsx`, `z.ZodString` is not the
  same, and the type does not get in. The commands of this ADR that used `require("zod")` before now import
  the module.

## Third review

Reviewed by Fable 5.2 with high effort, on 2026-11-26, on `97466b8`. It looked only at what changed since
`8e43bde`. What the previous sections say still holds, except what this one corrects.

**Verdict of the summary: approved with changes, made in this round.** The two rules of the second review hold:
no list of what is forbidden remains, and the validator built from the rules validates the same as the author's
schema. Two things were not true as they were written, both of maintenance, none of the phase:

1. "There is a test by identity" tested nothing inside the options.
2. "What is not there gives `options_not_plain` with its path" did not hold for what the reading did not see or
   for what threw when read.

### Changes from the review

**Serious 1: the identity test did not go into the options.** Zod 4.6.7 leaves `def.shape` as a getter until
first use. The walk of the test recorded the getter and did not read what it delivers; the schema `get` gives
is new on each read, so it only saw the top node. With the author's `error` function copied into the validator
(a mutation), the test stayed green; only the two behavior ones failed. Now the walk reads what each getter
delivers and checks that it got to the length check of an option. With the same mutation it goes red.

**Serious 2: reading the author's schema could throw, and what the list did not see passed.** The same cause:
the reading trusted the form of the author's objects.

- These made `checkWidgetDefinition` and `register` throw: a Proxy with a trap that throws (at the root, an
  option, `_zod`, the definition or the `.meta()`), `def.type` as a getter that throws and 20,000 nested
  `.optional()` (`RangeError`). It was only caught when reading a field or an option.
- These passed, and the registry validated something other than the author's schema: `coerce` not enumerated or
  inherited from the prototype of the definition (the author accepted `"si"` and the registry did not),
  inherited checks (a `refine` the registry did not run) and an option called `__proto__`, which disappeared
  from the rules.

How it was left, in `readOptionRules`:

- **Reading a node is a boundary.** Everything that throws when reading it, anywhere, gives
  `options_not_plain` with `cannot_freeze` on the path of the node; the root, the same. It is not one `try` per
  case: it is one per node, around its whole reading.
- **Depth was not closed, and there is no point softening it.** The boundary catches the stack that runs out on
  reading (20,000 levels give `cannot_freeze`), but it is not a cap. Measured with `register`, from 1,500 to
  3,000 levels by 100: some get in and others give `cannot_freeze`, without order (it depends on the stack), and
  with 2,400 `register` threw `RangeError` in a step after reading. The robust thing is a declared depth cap,
  with its case. It is a contract rule: the team decides it, and it goes before the first real widget.
- **The definition of each node is read whole.** With a prototype other than that of a plain object it gives
  `cannot_copy`. A `Symbol` key, or one that is not enumerated, gives `field` with its name (or the name already
  known, such as `coerce`). There are no new details.
- **An option called `__proto__` stays in the rules** as a key of its own, and asks for its label like any
  other.

The cases, in `suite.test.ts`: each Proxy trap (five) in each place of the schema (seven), with the table of
what each gives and no crash; a getter that throws; the schema of 20,000 levels; what the list cannot see; and
`__proto__`. The five fail without the fix (5 of 191).

### What was judged and holds

- **No list of what is forbidden.** `REJECTED_DETAILS` and `REJECTED_FIELDS` only name. `acceptsText` and
  `acceptsReference` answer `false` to what they do not name, but they walk the already built schema, which
  only has nodes of the list: they do not decide what gets in.
- **The built validator validates the same.** A schema with each approved node and 40,000 random values (seed
  607), through the author's schema and through `parseOptions`: 0 differences in the result, the data and the
  problems.
- **On validating no code of the author runs, except their conversions.** A conversion that throws, that is
  `async`, that returns a getter or a Proxy that throw, or that changes its input, gives `type_upgrade_failed`
  and the page that arrived does not change.
- **A conversion that hangs cannot be bounded here**, and a cap is not needed now. It is synchronous code:
  inside the process nothing cuts it, and a deadline would be a patch. Whoever runs the conversion with a page
  from outside bounds it, by isolating it (task 5), and whoever installs the type (task 9). The contract already
  allows it without `contract: 2`: a conversion receives and returns data, and a promise does not pass.
- **The cost is still bounded.** Five runs, within the turn: 500 types with the options of `kpi-card`, 47 to
  66 ms; 500 types with a column list of seven options, 144 to 167 ms; a page of 200 widgets of 55 types with
  25 columns each (1,029,932 B), 43 to 66 ms without errors and 56 to 61 ms with errors.
- **No test loosened.** The five deleted tests are those of "Tests that changed on purpose".

The figures "186 tests" and the table of 52 mutations of "Second review" are from before this round: now they
are 191 tests, and the mutations were not run again.

### Left open (minor ones)

- A closed list or an object inside the fixed elements of a tuple do not ask for a label: `optionTree` does not
  look at `prefixItems`. It is best closed before the first real widget, like minor 4 of the second review.
- A first-level option called `a.b` and the option `b` inside `a` share the path of their label.
- Without a depth cap: between some 1,500 and 3,000 levels a schema gets in, gives `cannot_freeze` or makes
  `register` throw `RangeError` (with 2,400), depending on the stack. The detail is above.
- An option called `__proto__`, with its label written as a key of its own, passes the definition, and Zod loses
  its value on validating. With that of `a.b`, it asks for a list of what is allowed for option names.
- A getter that throws outside the options schema (`versions`, `manifest`, `optionLabels`) still makes
  `checkWidgetDefinition` throw (measured). It is the same class as serious 2, one level higher up. It was not
  fixed here because it asks for a new reason in `WIDGET_DEFINITION_REASONS` ("the definition cannot be read"),
  which is part of the contract.

The first three and the depth cap tighten the contract: tightening them later would break types already
written, so they go before the first real widget.

## Note of 2026-11-26: what task 5 decided

A type that is not installed lets saving and does not let publishing, without touching the widget; the page is
saved as it arrived and converted on reading. The column types of each slot are checked against the published
version of the dataset (ADR 0159).

## Note of 2026-11-26 (task 9)

What the component receives and the check of the page widget by widget (`view.ts`) stayed in ADR 0166. The
app's registry comes from the installation, and an error in the check of a widget is isolated in the viewer.
