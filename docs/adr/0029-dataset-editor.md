# 0029. Dataset editor and its routes

Date: 2026-11-18. Status: the builder's proposal, reviewed on the same day by another session with
the plan's reviewer model (see "Review" at the end). Task 13 of F1. What is marked as a proposal
was not asked for.

What was asked: the dataset editor (code, autocomplete, parameters, results table,
tabs). It is finished when the end-to-end walk passes in the flow test.
If the query engine (task 9) is not in `main`, execution is left behind its route and
added later.

## Decision

- **Code editor: CodeMirror 6** (`@codemirror/view`, `state`, `commands`, `language`,
  `autocomplete` and `lang-sql`, plus `@lezer/highlight`). It is a client component that is created
  once on mounting. Colors come from the theme's variables (`--mx-*`), the same as the rest
  of the interface: the color rule of `ui-rules.test.ts` passes without exceptions. It is chosen
  because it works with keyboard and screen reader (`role=textbox`, `aria-multiline`), weighs little
  compared with other options and lets autocomplete be replaced entirely.
- **Autocomplete as a pure function** (`lib/sql-autocomplete.ts`). It receives text, position and what
  the dataset declares, and returns what to offer. Inside `{{ }}` it offers the declared
  parameters and the context variables (`user`, `workspace`, `now`) and completes the closing; in
  the rest of the code, the columns of the last measured result and the common SQL words.
  It offers nothing inside a quoted text or a comment. CodeMirror only paints
  the result, so it is tested without a browser. For now it offers no tables or columns of the
  source: that needs the connector's catalog and arrives with the tasks that expose it.
- **Parameters declared from the query** (`lib/parameter-form.ts`). The query names
  `{{nombre}}`; what is not yet declared is offered as a button "Declare nombre". A new
  parameter is born valid for each of the seven types, and changing type keeps name,
  label and whether it is required. The panel validates with the same `checkDatasetDefinition` as the
  service, and does not let a draft with errors be saved (the server would reject it all the same).
- **Results table with virtualized rows** (`lib/virtual-rows.ts`). It is a real `<table>`
  (fixed header, `th scope=col`, `aria-rowcount`) that only draws the visible rows plus a
  margin, with a filler row above and another below to keep the height. With 5,000 rows
  some 20 come out. Values are shown as they arrive, in the common form of their type: neither
  time zone nor number format is changed (`lib/grid-cells.ts`).
- **JSON routes under `/api/w/[slug]/`** (`datasets`, `datasets/[id]`, `draft`, `versions`,
  `versions/[id]`, `.../publish`, `.../restore`, `compare`, `usages`, `dataset-connections`).
  Each route is a few lines: it builds who asks (`apiContext`), validates the body and the
  address with the schema of `lib/dataset-api.ts`, calls the operation (`server/dataset-api.ts`,
  which is tested with the database) and answers going through the output schema. An empty body in the
  routes that allow it counts as `{}`; one of more than 1 MB is rejected. Whoever is not a member is
  answered 404, as in the screens. Every error comes out with its stable code and its reason
  (`details.reason`); the interface reacts to the reason, never to the server's text. The browser
  talks to them through `lib/dataset-client.ts`, which returns failures as values.
- **One draft, one owner, and the editor respects it.** Opening the editor ensures the draft of
  whoever opens it. Saving sends the revision the screen has; if another tab of the same
  person saved before, the server answers `stale_draft` and the screen offers to load again
  instead of overwriting. Taking a version to the draft with unsaved changes asks for confirmation.
- **Warning before publishing on top.** If what is published is not the version the
  draft started from (`publishedChanged`), on saving a version with "Publish it now" a notice explains
  that publishing replaces it. Publishing is not blocked: it is the decision of whoever edits.
- **Running uses the engine's route** (`POST /api/w/[slug]/queries/run`, task 9) with
  `{datasetId, source: "draft" | "published", params}`. To run the draft, the editor
  saves it first (the engine reads it from the server). The values are built by type (`buildRunParams`),
  in the form the engine's parser reads (ADR 0030): a range goes as
  `{kind: "fixed", from, to}`, a list as an array; what is empty is left out and the engine uses the
  default value. What the person wrote and cannot be read (a half range, a list
  of numbers with something that is not one) is not discarded silently: it is named and it is not run. While the route does not exist (404 or 501) the screen says it as "queries cannot be
  run yet" and not as an error. On finishing, the result's columns
  go to the draft's definition. The Cache and Executions tabs show the last
  response (origin, age, duration) and the session's executions; the persistent
  history is the engine's.
- **Texts in two languages, typed.** Every visible text comes from `datasets.*` in `es.json` and
  `en.json`; the keys of the client's errors are a closed list (`ERROR_KEYS`) and a
  test requires that they exist in both languages.
- **Access.** The "Datasets" section appears for whoever has `query.edit`
  (`NAV_SECTIONS` asks for an object permission, so `buildNav` came to ask `Permission` and
  `access.allowed` builds the resource according to the permission).

## Proposals that were not asked for

- Autocomplete with the measured columns and SQL words, and the "Declare" button for the
  parameters the query uses and does not declare.
- `Ctrl/Cmd+S` shortcut to save the draft and the browser's warning on leaving with unsaved
  changes. There is no autosave: it is left for when what a revision costs is measured.
- The "Data" tab (name, description, folder and connection) inside the editor and the list with
  search by text and by folder.
- `lib/dataset-api.ts` as the single place of the input and output forms, read by the server
  and the editor.
- `inputClass` moved to `components/forms/classes.ts`: a client file cannot export
  constants that are read from the server, and the dataset list needs them. Along the way,
  the audit screen, which imported the constant from the client file, is fixed.

## What remains open

- The exact form of the values of `params` in `queries/run` is the one the editor sends
  (above); if the engine asks for another, it is changed in `buildRunParams`, which is a pure function.
- Catalog of the source's tables and columns for autocomplete (needs the extended connector
  contract).
- The app's connector registry (`server/connectors.ts`) starts empty: the connections
  task (6) fills it. Meanwhile, a connection is shown as not installed and
  saving versions notes the connector without its version.
- Uses of the dataset (`usages`) from pages and alerts: the route exists and returns empty until
  F2 registers its provider.
- The flow test runs everything but the query: the engine is not on this branch and there is no
  connector installed in the production output, and the walk checks it (the notice
  "queries cannot be run yet"). When task 9 goes in, the step of
  running and seeing rows is added.

## Review (2026-11-18)

Another session reviewed the task's commit cold, against the repo's rules, this ADR and what
the query engine will do (ADRs 0022 to 0025 and the parser of ADR 0030, which is on its own
branch). The repo's automatic reviewer left no findings: it does not review drafts. What changed:

**Contract with the engine**

- A date range was sent as `{from, to}` and the engine only reads `{kind: "fixed", from, to}`:
  every execution with a range would have failed. Fixed in `buildRunParams`.
- Autocomplete offered `{{user}}` and `{{workspace}}`, which for the engine are an error. Now it
  offers the complete variables (`user.email`, `user.groups`, `workspace.timezone`, `now`) and,
  after the dot, their parts.
- A result's columns were read with the schema of the dataset's definition (name of 1
  to 300 characters, without extra data), but the connector's contract lets a name come
  empty or repeated and brings more data per column. Such a result was rejected whole. Now it is
  accepted and shown by position; into the dataset's definition only the columns that
  fit in it go (`measuredColumns`), so as not to leave a draft that later cannot be saved.
- The reasons with which the engine rejects (`invalid_template`, `invalid_parameters`,
  `too_many_values`) have their text in both languages.

**Editor failures**

- Saving twice in a row (the shortcut pressed twice, or running while saving) sent
  two saves with the same revision, and the second came back as "the draft changed in another
  tab". Now there is a single save on its way at a time and an action does not start on top of another.
- The text selection had the same color as the active line and was not seen.
- The Tab key indents inside the editor, so with the keyboard one could not leave without knowing the
  trick. There is a visible help, linked to the field: Esc and then Tab.
- What a parameter's schema rejects (a name with capitals, a fixed date without a date,
  a choice without options) only gave the general notice. Now it is said next to the parameter
  (`definitionProblems`). Along the way, a problem of parameter 10 no longer also appears on 1.
- A repeated column name broke the keys of the results table, of the
  Columns tab and of the comparison. Now they go by position.
- The comparison showed the saved keys (`default`, `integer`) instead of texts of the
  two languages.
- The results table says when the result was cut at the row cap.
- A numeric field with something that could not be read (for example, decimal comma) is marked as
  invalid instead of being left empty inside without warning.
- Two texts named tasks of the plan ("arrives with the next task"): a text of the
  screen does not speak of the construction plan.

**Task 12 already reviewed**

This task's branch started from task 12 before its review. The reviewed 12 was added
(ADR 0028, "Changes from the review") and what that review left for the editor was done:

- The comparison now brings whether the columns changed order. The compare route answered
  with an internal failure, because its output schema did not know that datum. Now it delivers it and the
  screen says it. The route builds its response field by field, so that a new datum of the
  service does not compile until it is decided whether it goes out.
- Before publishing from the draft a warning is given when what is published is not the version that
  draft started from (`publishedChanged`): publishing leaves it behind, and it may be another person's.
- The same update was done in parallel by whoever built the task, on the branch. On joining
  the two, a single one remained: its form of the form (`defaultPublish`, notice with `role="alert"`) and
  the review's text. The text "another version was published since your draft started" was not
  used because `publishedChanged` is also true when the same person saves a
  version without publishing it: there nobody published anything new. For the same reason the notice does not go in the
  header (it would come out almost always) and the language key nobody painted was removed.

**Routes**

- The body's cap is measured in bytes and cuts as soon as it is exceeded, without reading the whole body.
- Responses go out with `cache-control: no-store`.

**Proposals of the review (they were not asked for)**

- With unsaved changes, a link of the app itself asks before leaving
  (`lib/leave-guard.ts`). The browser's warning only covers closing and reloading.
- The connector registry moved to `server/connectors.ts`, with the same function and the same global
  key the connections task (6) uses. That way, on joining the two branches, the clash is seen and
  a single registry remains; with two, datasets would see every connection as "without connector".

**What remains open after the review**

- **Clash with task 6 (connection routes).** The two branches create `server/api.ts` with
  different helpers (here `handleApi`, `readBody`, `respond`; there `handle`, `readJson`, `json`) and
  the two touch `server/access.ts`, `lib/nav.ts` and `server/connectors.ts`. The one that goes second into
  `main` has to leave a single set of helpers. The body cap there (256 KB) is not enough
  for a draft: a query can reach 100,000 characters.
- Deleting a connection that has datasets answers `conflict` with `in_use` (reviewed task 12).
  The connections screen is task 6's and is not on this branch: whoever joins the two branches
  puts its text to that reason.
- On adding execution (task 9): show the line and column of each problem of
  `invalid_template` and the parameter of each problem of `invalid_parameters`. Today the editor only
  says the general reason.
- Running "the published version" builds the values with the draft's parameters. If the
  published one declares others, the engine rejects it: the published one's parameters have to be read.
- What the engine does with a column name that is empty or of more than 300 characters on measuring the
  result's schema (task 14): today those columns are shown but not saved.
- The parameters the query names are found by a simple reading of the text
  (`textContextAt`: single, double and back quotes, `--` and `/* */`). The engine's
  parser reads more variants; when it is in `main`, the editor should use its own.
- Leaving with the browser's back and forward buttons does not ask.
- Opening the editor creates the draft of whoever enters, also through the `GET` route. It is the decision
  above; it is noted because a `GET` that writes is unusual.
