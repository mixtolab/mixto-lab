# 0029. Dataset editor and its routes

Phase and task: F1 · 13

Date: 2026-11-18. Status: the builder's proposal, reviewed on the same day by another session with
the plan's reviewer model (see "Review" at the end). Task 13 of F1. What is marked as a proposal
was not asked for.

The request: the dataset editor (code, autocomplete, parameters, results table, tabs). It is done when
the end-to-end walkthrough passes in the flow test. If the query engine (task 9) is not in `main`,
execution is left behind its route and added later.

## Decision

- **Code editor: CodeMirror 6** (`@codemirror/view`, `state`, `commands`, `language`, `autocomplete` and
  `lang-sql`, plus `@lezer/highlight`). It is a client component created once on mount. Colors come from
  the theme variables (`--mx-*`), like the rest of the interface: the color rule in `ui-rules.test.ts`
  passes without exceptions. It was chosen because it works with keyboard and screen reader
  (`role=textbox`, `aria-multiline`), is lightweight compared with other options and lets autocomplete
  be replaced entirely.
- **Autocomplete as a pure function** (`lib/sql-autocomplete.ts`). It receives the text, the position
  and what the dataset declares, and returns what to offer. Inside `{{ }}` it offers the declared
  parameters and the context variables (`user`, `workspace`, `now`) and completes the closing braces;
  elsewhere in the code, the columns of the last measured result and common SQL words. It offers nothing
  inside a quoted string or a comment. CodeMirror only paints the result, so it is tested without a
  browser. For now it does not offer the source's tables or columns: that needs the connector's catalog
  and arrives with the tasks that expose it.
- **Parameters declared from the query** (`lib/parameter-form.ts`). The query names `{{nombre}}`;
  anything not yet declared is offered as a "Declare nombre" button. A new parameter starts out valid
  for each of the seven types, and changing its type keeps the name, label and whether it is required.
  The panel validates with the same `checkDatasetDefinition` as the service, and does not allow saving a
  draft with errors (the server would reject it anyway).
- **Results table with virtualized rows** (`lib/virtual-rows.ts`). It is a real `<table>` (fixed header,
  `th scope=col`, `aria-rowcount`) that draws only the visible rows plus a margin, with a filler row
  above and below to keep the height. With 5,000 rows, about 20 are rendered. Values are shown as they
  arrive, in the common form of their type: neither time zone nor number format is changed
  (`lib/grid-cells.ts`).
- **JSON routes under `/api/w/[slug]/`** (`datasets`, `datasets/[id]`, `draft`, `versions`,
  `versions/[id]`, `.../publish`, `.../restore`, `compare`, `usages`, `dataset-connections`). Each route
  is a few lines: it builds the requester (`apiContext`), validates the body and URL against the schema
  in `lib/dataset-api.ts`, calls the operation (`server/dataset-api.ts`, tested with the database) and
  responds through the output schema. An empty body on routes that allow it counts as `{}`; one over 1
  MB is rejected. Non-members get 404, as in the screens. Every error comes out with its stable code and
  reason (`details.reason`); the interface reacts to the reason, never to the server's text. The browser
  talks to them through `lib/dataset-client.ts`, which returns failures as values.
- **One draft, one owner, and the editor respects that.** Opening the editor ensures a draft for whoever
  opens it. Saving sends the revision the screen holds; if another tab of the same person saved first,
  the server answers `stale_draft` and the screen offers to reload instead of overwriting. Loading a
  version into a draft with unsaved changes asks for confirmation.
- **Warning before publishing over something.** If the published version is not the one the draft
  started from (`publishedChanged`), saving a version with "Publish it now" shows a notice explaining
  that publishing replaces it. Publishing is not blocked: the editor decides.
- **Running uses the engine's route** (`POST /api/w/[slug]/queries/run`, task 9) with
  `{datasetId, source: "draft" | "published", params}`. To run the draft, the editor saves it first (the
  engine reads it from the server). Values are built by type (`buildRunParams`), in the form the
  engine's parser reads (ADR 0030): a range is sent as `{kind: "fixed", from, to}`, a list as an array;
  empty values are omitted and the engine uses the default. Anything the person typed that cannot be
  read (half a range, a list of numbers containing a non-number) is not silently discarded: it is named
  and the query is not run. While the route does not exist (404 or 501), the screen says "queries cannot
  be run yet" rather than showing an error. When the run finishes, the result's columns go into the
  draft's definition. The Cache and Executions tabs show the last response (origin, age, duration) and
  the session's executions; persistent history is the engine's.
- **Texts in two languages, typed.** All visible text comes from `datasets.*` in `es.json` and
  `en.json`; the client's error keys are a closed list (`ERROR_KEYS`) and a test requires them to exist
  in both languages.
- **Access.** The "Datasets" section appears for anyone with `query.edit` (`NAV_SECTIONS` asks for an
  object permission, so `buildNav` now asks for a `Permission` and `access.allowed` builds the resource
  according to the permission).

## Proposals that were not asked for

- Autocomplete with measured columns and SQL words, and the "Declare" button for parameters the query
  uses but does not declare.
- A `Ctrl/Cmd+S` shortcut to save the draft, and the browser's warning when leaving with unsaved
  changes. There is no autosave: it is left until the cost of a revision is measured.
- The "Data" tab (name, description, folder and connection) inside the editor, and the list with search
  by text and by folder.
- `lib/dataset-api.ts` as the single home of the input and output shapes, read by both the server and
  the editor.
- `inputClass` moved to `components/forms/classes.ts`: a client file cannot export constants that are
  read from the server, and the dataset list needs them. Along the way, the audit screen, which imported
  the constant from the client file, is fixed.

## What remains open

- The exact shape of the `params` values in `queries/run` is what the editor sends (above); if the
  engine asks for another, it is changed in `buildRunParams`, a pure function.
- A catalog of the source's tables and columns for autocomplete (needs the extended connector contract).
- The app's connector registry (`server/connectors.ts`) starts out empty: the connections task (6) fills
  it. Meanwhile, a connection is shown as not installed, and saving versions records the connector
  without its version.
- Dataset uses (`usages`) by pages and alerts: the route exists and returns empty until F2 registers its
  provider.
- The flow test runs everything except the query: the engine is not on this branch and no connector is
  installed in the production build, and the walkthrough checks this (the "queries cannot be run yet"
  notice). When task 9 lands, the step of running and seeing rows is added.

## Review (2026-11-18)

Another session reviewed the task's commit cold, against the repo's rules, this ADR and what the query
engine will do (ADRs 0022 to 0025 and the parser of ADR 0030, which is on its own branch). The repo's
automatic reviewer left no findings: it does not review drafts. What changed:

**Contract with the engine**

- A date range was sent as `{from, to}` and the engine only reads `{kind: "fixed", from, to}`: every run
  with a range would have failed. Fixed in `buildRunParams`.
- Autocomplete offered `{{user}}` and `{{workspace}}`, which for the engine are an error. Now it
  offers the complete variables (`user.email`, `user.groups`, `workspace.timezone`, `now`) and,
  after the dot, their parts.
- A result's columns were read with the schema of the dataset's definition (a name of 1 to 300
  characters, no extra data), but the connector contract allows a name to be empty or repeated and
  carries more data per column. Such a result was rejected outright. Now it is accepted and shown by
  position; only the columns that fit go into the dataset's definition (`measuredColumns`), so as not to
  leave a draft that later cannot be saved.
- The reasons the engine gives for rejecting (`invalid_template`, `invalid_parameters`,
  `too_many_values`) have their text in both languages.

**Editor failures**

- Saving twice in a row (the shortcut pressed twice, or running while saving) sent two saves with the
  same revision, and the second came back as "the draft changed in another tab". Now only one save is in
  flight at a time, and an action does not start on top of another.
- Selected text was the same color as the active line and could not be seen.
- The Tab key indents inside the editor, so with the keyboard you could not leave it without knowing the
  trick. There is now visible help, linked to the field: Esc and then Tab.
- What a parameter's schema rejects (a name with capitals, a fixed date with no date, a choice with no
  options) only produced the general notice. Now it is shown next to the parameter
  (`definitionProblems`). Along the way, a problem with parameter 10 no longer also appears on
  parameter 1.
- A repeated column name broke the keys of the results table, the Columns tab and the comparison. Now
  they go by position.
- The comparison showed the saved keys (`default`, `integer`) instead of texts in the two languages.
- The results table says when the result was cut off at the row cap.
- A numeric field containing something that could not be read (for example, a decimal comma) is marked
  invalid instead of being silently left empty internally.
- Two texts mentioned tasks of the plan ("arrives with the next task"): on-screen text does not talk
  about the construction plan.

**Task 12 already reviewed**

This task's branch started from task 12 before its review. The reviewed task 12 was merged in (ADR 0028,
"Changes from the review") and what that review left for the editor was done:

- The comparison now says whether the columns were reordered. The compare route answered with an
  internal failure, because its output schema did not know about that field. Now it returns it and the
  screen shows it. The route builds its response field by field, so that a new field from the service
  does not compile until someone decides whether it goes out.
- Before publishing from the draft, a warning is given when the published version is not the one that
  draft started from (`publishedChanged`): publishing leaves it behind, and it may be someone else's.
- The same update was made in parallel by the task's builder, on the branch. When the two were merged,
  only one remained: its version of the form (`defaultPublish`, notice with `role="alert"`) and the
  review's wording. The text "another version was published since your draft started" was not used
  because `publishedChanged` is also true when the same person saves a version without publishing it:
  nobody published anything new in that case. For the same reason the notice does not go in the header
  (it would show almost always), and the language key that nothing rendered was removed.

**Routes**

- The body cap is measured in bytes and cuts off as soon as it is exceeded, without reading the whole
  body.
- Responses are sent with `cache-control: no-store`.

**Proposals of the review (not requested)**

- With unsaved changes, a link within the app asks before leaving (`lib/leave-guard.ts`). The browser's
  warning only covers closing and reloading.
- The connector registry moved to `server/connectors.ts`, with the same function and the same global key
  the connections task (6) uses. That way, when the two branches are merged, the clash is visible and a
  single registry remains; with two, datasets would see every connection as "no connector".

**What remains open after the review**

- **Clash with task 6 (connection routes).** The two branches create `server/api.ts` with different
  helpers (here `handleApi`, `readBody`, `respond`; there `handle`, `readJson`, `json`) and both touch
  `server/access.ts`, `lib/nav.ts` and `server/connectors.ts`. Whichever goes into `main` second has to
  leave a single set of helpers. The body cap there (256 KB) is not enough for a draft: a query can
  reach 100,000 characters.
- Deleting a connection that has datasets returns `conflict` with `in_use` (task 12, reviewed). The
  connections screen belongs to task 6 and is not on this branch: whoever merges the two branches gives
  that reason its text.
- When execution is added (task 9): show the line and column of each `invalid_template` problem and the
  parameter of each `invalid_parameters` problem. Today the editor only says the general reason.
- Running "the published version" builds the values with the draft's parameters. If the published one
  declares others, the engine rejects them: the published version's parameters have to be read.
- What the engine does, when measuring the result's schema (task 14), with a column name that is empty
  or longer than 300 characters: today those columns are shown but not saved.
- The parameters the query names are found by a simple reading of the text (`textContextAt`: single,
  double and back quotes, `--` and `/* */`). The engine's parser reads more variants; once it is in
  `main`, the editor should use that one.
- Leaving with the browser's back and forward buttons does not ask.
- Opening the editor creates a draft for whoever opens it, also through the `GET` route. That is the
  decision above; it is noted because a `GET` that writes is unusual.
