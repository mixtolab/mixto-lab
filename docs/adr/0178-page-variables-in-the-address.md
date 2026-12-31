# 0178. Page variables: web address, per-person preference and selective recalculation

Phase and task: F2 · 10

Date: 2026-11-26. Status: accepted, reviewed. F2 task 10 (N3). It adds to what ADRs
0151 (the document variables) and 0166 (the viewer) left.

## What was missing

The viewer drew each page with the default values and asked for the data with `variables: {}`. A
filtered view could not be shared.

## Decision

### 1. A value has the shape of the default value, and is checked with the same rules

A range is `{ kind: "fixed", from, to }` or `{ kind: "relative", preset, days, previous }`, and "nothing
chosen" is `null`. `parseVariableValue` (`packages/core/src/page-variables.ts`) checks a value
by putting it in the place of the `default` of its variable: the same schema and the same `checkVariable` of the
v1 document. There is no second list of what is valid. Besides, it rejects a text the database does not
keep, and a comparison by a rule the page does not name (`pageComparisonRuleNames`, ADR
0162): that way a link opens with the page's value and says so, instead of failing on asking for the data.
The v1 document did not change.

### 2. Precedence: web address, preference, default value

It is decided variable by variable (`lib/viewer/variables-resolve.ts`, on the server).

- A value of the address that does not fit its type goes back to the **default value**, not to the
  preference, and the page says so with the label of the variable. The text that arrived is not repeated.
- A name the published version does not declare does not enter, and the page says the link brought
  filters it does not have.
- The preference only holds on variables with `remember`. One that no longer fits (the page changed) is
  ignored without notice: nobody brought it in a link.

### 3. How they travel in the address

`v.<nombre>=<texto>` (a list repeats the parameter), `vn=<nombre>` for "nothing chosen" and
`ve=<nombre>` for an empty list. That way no text is confused with "nothing". Ranges are
`2026-01-01..2026-03-31` or `last_days.30.prev`, and comparisons `shift.4.week`. The other
parameters of the address are kept.

- **The viewer writes all the variables, sorted by name**, also those at their default
  value. It is what makes the link faithful: whoever opens it does not mix their preference with the view of
  whoever sent it. They are sorted by name because the document is saved in a `jsonb`, which does not keep
  the order of the keys.
- On opening with an incomplete address, the viewer completes it with `history.replaceState`, without
  reloading. Changing a variable is `router.push`: the back button returns to the previous value.
- **Cap: 6,000 characters** for the part of the variables. The address arrives in the headers of
  the request, which Node limits to 16 KiB with the cookies. If it does not fit, those at their default
  value are written as `vd=<nombre>` ("that of the page"). If it still does not fit, the longest are left
  out and the page says which. A change whose value does not fit is not applied, and it is said.
- **A relative value travels relative.** "This month" shared today and opened next month shows
  next month: it is what the person chose. Whoever wants to fix dates sends a fixed range.

### 4. It is not a permission

Whoever views a page can put any valid value in any variable it declares. What
the address cannot do:

- add variables, widgets, parameters or filters: only those of the published version exist, and a
  fixed value of the document is not a variable;
- see a widget hidden by group (the condition is still not met) or a page without access;
- deliver to whoever computes the data something unchecked: `openPageData` checks again each value
  the browser sends, and `page.variables` is the only thing task 8 can use.

A `choice`, `text`, `number` or `list` variable has no candidates in the document: it accepts
any value of its type. **A row restriction is not made with a variable or with
`visibleWhen`**: it belongs to the access rules of the dataset (ADR 0032), which the data route applies with
whoever views.

### 5. Selective recalculation

The server delivers per widget `uses`: the variables its data binding names, also in the
additional shapes (`widgetDataVariables`). A test compares it with what `checkPage` says
each widget names. When the address changes, the server builds the page again (visibility is
decided there, ADR 0166) and the browser asks, in a single request, only for the widgets whose `uses`
changed value and those seen for the first time. One that is hidden and comes back without changes keeps
its data. An open request from which nobody expects anything any more is aborted, so at most one stays
open per widget. The options of a widget and `visibleWhen` do not count for asking for data.

### 6. Per-person preference

It goes in the database, in `user_page_state`. **Not in a cookie or in `localStorage`:** they would belong to the
browser and not to the person. They would not follow them to another machine, and whoever enters the same
browser would inherit it. Nor in `app_setting` or in the attributes of people: attributes decide which
rows each one sees. The orchestrator authorized the migration
(26-Nov-2026).

- **The table** (migration 0040): at most one row per person and page, `document` with the
  `page-state` v1 document and its version, and `updated_at`. It carries `workspace_id`, like the other tables of the
  workspace, and the composite key prevents a row of a page of another. It goes in cascade with the
  page, the person and the workspace. Removing someone from the workspace does not delete it: it cannot be read or
  written while they do not come back.
- **It is saved when the person changes a variable on the page** (`change`), never on drawing it.
  On drawing, an own change is not told apart from a link another person sent: opening a link
  does not change what is remembered. Writing the address by hand does not change it either.
- **"Back to the page values" forgets** those variables, instead of remembering today's default
  value: that way the person follows the page's if it changes.
- `PATCH /api/w/[slug]/pages/[pageId]/state` asks for `page.view` through `getPage`. The person comes out
  of the session. Only published variables with `remember` enter, checked against their type; one
  that does not fit rejects the whole request. On saving, those the page no longer remembers come out, so the
  row does not go past the variables of the page (50). It is not audited: it is the person's and changes nothing
  of what others see.
- **At once:** the row is created if missing and locked (`for update`) before reading it, so two
  requests of the same person do not overwrite each other (test with two sessions and a barrier; without the lock it gives
  red). Two tabs that change the same variable: the last one to arrive stays.
- **In the browser one request goes at a time** (`preference-saver.ts`): two changes in a row cannot
  arrive the other way round. What is chosen in the meantime is gathered in a single pending one, which does not go past
  the variables of the page. The browser cuts each request at 20 s. If it fails, the screen
  says so and it is not repeated on its own.
- **What is saved that this version cannot read** (from a newer version) is not overwritten: the page
  opens without a preference and saving fails.
- **Until task 17 no control chooses a value.** The reading, the precedence, the saving and the
  forgetting work; from the screen one can only forget.

## What is assumed, and what happens if it fails

- **That Next (16.4.6, fixed version) intercepts `history.replaceState`** in an effect of its
  router, parent of the viewer (`next/dist/client/components/app-router.js`). If the viewer and the
  router are mounted in the same paint, the viewer's effect runs first, and a direct call
  erases the state Next keeps in the entry: on going back to it, the back button does nothing.
  That is why the address is completed in a microtask. Measured with `visor-variables.spec.ts`:

  | Build                             | Without the microtask | With the microtask |
  | --------------------------------- | --------------------- | ------------------ |
  | As it is (`w/[slug]/loading.tsx`) | green                 | green              |
  | Without `loading.tsx`             | red on going back     | green              |

  Today the viewer hydrates after the router because `loading.tsx` puts it under `Suspense`, so
  **the walk does not give red if only the microtask is removed**: it takes care that this not depend on
  that file. To repeat the table: delete `loading.tsx`, change `queueMicrotask(` for a
  direct call, and run `pnpm build` and that walk. If a new version of Next stopped
  intercepting the function so, the walk (incomplete address, a change and back) says it. It does not
  touch data.
- **That 6,000 characters fit** in whatever is in front of the app. A proxy with a lower cap
  would answer with an error to a long link; with the addresses of normal pages it is not reached.
  Nothing is lost.
- **That one round trip to the server per change is enough for the 300 ms bar** with data in cache. It was not
  measured: the data route belongs to task 8. The review measured it without that route (see "Changes from the
  review").

## Proposals: what the plan did not ask for

- The "Volver a los valores de la página" button. The controls that choose a value belong to task
  17: without this button, nothing on screen would change a variable.
- The format of the address, `vd`, the cap and the notices.
- That a relative value travel relative.

## For the tasks that follow

- **Task 8.** It uses `open.page.variables`, never what the request brings. The route has to pass the `variables` of the request
  in `DataAsk`: without that, a widget that is only seen with a value different from the page's answers
  `unknown_widget`. The values come with the
  shape of the document: for the shape engine, a relative date or range is resolved with
  `resolveDatePreset` and `resolveRangePreset` in the zone of the workspace, and a range becomes `[desde,
  hasta]`. `null`, `""` and `[]` are "nothing chosen" (the engine does not apply that filter). A variable
  value did not go through any list of the dataset: the compilation treats it like any parameter.
- **Task 17.** A control changes a variable with `change` of `useVariableUrl`
  (`components/viewer/variable-bar.tsx`), which writes the address. `WidgetViewProps` does not
  yet have how to emit it: it belongs to the widget contract. `clear_variables` on a field variable
  returns it to its default value (ADR 0151). Navigation with context builds the destination address
  with `variableSearch`; what it does not name comes out of the preference or of the default value.
- **Task 31.** The default view goes between the address and the preference: it is one more source of
  `resolveVariables`.
- **Possible improvement.** On copying the link, offer to fix the relative dates.
- **Possible improvement.** If the 300 ms bar is not met with the round trip to the server, resolve in the
  browser the changes that do not touch visibility.

## Changes from the review

Reviewed by: Opus, high effort (27-Nov-2026). Nothing serious: no code changed.

- **The 300 ms bar, measured in part.** From the click on "Volver a los valores de la página" to the cell
  with the new value, which is the same path `change` will use: `router.push`, the page built
  again on the server and the data request. With the `standalone` build of the walks
  (`MIXTO_BUILD_TEST_WIDGETS=1 pnpm build`), local Postgres, the test source in the browser
  (without a data route) and a page of five widgets: 12 changes, between 25 and 60 ms, median 40 ms. The
  back button, between 6 and 21 ms. It does not count the data route (task 8) or an average machine: the bar
  still cannot be taken as met until it is measured with real data. The test that measured reads the
  clock and did not stay in the repo.
  _Note of 28-Nov-2026:_ measured again with the data route of task 8, from a control of
  task 17: 12 changes between 90 and 222 ms, median 118 ms (ADR 0195, point 8).
- **Tried and without failure:** a field that is not a candidate of a `field` variable, or "nothing" in it,
  does not enter through the address, through `openPageData` or through the `PATCH`; a number `1e999`, a range
  `this_month.30` or `last_days` without days, `%00` and a repeated value go back to the page's; whoever is
  from another workspace does not read or write the preference of a page of this one; the row goes on deleting the
  person and on deleting the page. Removing the filter by person, the check in `openPageData`, the
  look at `remember` or the "only what changed", their tests give red (1, 3, 1 and 6 fail).
- **Left as minor:** on changing a variable with `change`, if another that was already in the address
  no longer fits, it falls without notice (see the review report).

## Note of 27-Nov-2026 (ADR 0185)

The data route now passes the `variables` of the request in `DataAsk` and shapes with
`open.page.variables`. It also asks for the strict check (`DataAsk.strict`): a variable the
page does not declare or a value that does not fit is rejected saying which, instead of taking its default
value. Opening the page is still as here.
