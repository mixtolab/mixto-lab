# 0185. The variables in the batch data route

Phase and task: F2 · 8

Date: 2026-11-27. Status: accepted, reviewed. F2 task 8, third round, after
task 10 (ADR 0178) entered main. What is marked as a proposal was not asked for by the plan.

## Context

Until task 10, the data route (ADR 0183) rejected non-empty `variables`
(`variables_not_supported`) and shaped with the default values. Task 10 made the viewer
send the value of each variable it draws with (those of the web address or the preference, with the
form of the `default` of the document), and the door (`openPageData`) check them with the same schema
of the document (`variableValuesFrom`): what does not fit takes its default value, silently. That
is fine for opening an address (the page opens all the same and says so), but not for the route: if
someone asks with a variable the page does not have or with a value that does not fit, delivering them the
data of the default view without saying so is answering something other than what they asked.

## What was decided

1. **The route passes the variables to the door and asks for the strict check** (`DataAsk.strict`,
   `variablesMisfit` in `page-viewer.ts`). A variable the published version does not declare is
   rejected with `validation_failed` and `unknown_variable`; a value that does not fit, with
   `invalid_variable_value`; both with `name`, the first in alphabetical order (the same form the
   preference already uses, `page-preference.ts`). If `variables` is not an object, `invalid_variables`.
   A missing variable takes its default value, as in task 10. The rejection comes out before the
   first part: nothing reaches the source.
2. **The check is that of task 10, not another.** `variablesMisfit` calls `parseVariableValue`
   with the rules the page names, the same function `variableValuesFrom` uses: the type, the
   candidates of a `field` variable, the comparison rules the page names (what is outside
   adds no rules or their calendars, ADR 0162). What the door delivers (`page.variables`) still
   comes out of `variableValuesFrom`: with the strict check green, the two give the same.
3. **Why an option of the door and not changing the door.** The permissive `openPageData` is what
   task 10 fixed with its tests (`page-viewer-variables.test.ts`), and opening the page still is so.
   The only one asking for the strict check is the route. What the viewer sends already came out checked from
   this same page, so with the viewer the strict check rejects nothing: a rejection is a
   request built by hand or from an old version, and the version `409` already cuts that one.
4. **The data comes out with the view values** (`resolveVariables` in `page-data.ts`): those of
   `page.variables`, with the relative dates resolved once with today's day of the workspace. The
   join is still by dataset and already resolved values of the parameters (ADR 0183, point 1): two
   widgets whose parameter comes from variables with different values are two queries; with the same
   value, one.

5. **Caps on the request, and no rejection repeats it whole** (review, K10). The schema of the
   route (`pageDataRequestSchema`, in `page-data.ts`) limits the name of a variable to 64
   characters (`VARIABLE_NAME_MAX`, the cut the engine uses for parameter names; a declared one
   has at most 40), the value to 32,768 characters of JSON and 3 levels of nesting
   (`VARIABLE_VALUE_MAX_CHARS` and `VARIABLE_VALUE_MAX_DEPTH`: the biggest thing a page can
   declare is a list of 100 texts of 200, some 20,400) and the quantity to `PAGE_MAX_VARIABLES`
   (50). The value is measured walking it with those caps, without `JSON.stringify`. Before, within the cap
   of the body (1 MB), a name of 900,000 characters came back whole in the `400`. Since the error of
   a schema carries in its path the key the requester sent, `zodProblems` (`api.ts`, of all the
   routes) repeats at most 64 characters of each part of the path and at most 20 problems, and the
   strict door, at most 64 of the name it does not know.

## What does not change

Permission: whoever only views runs the datasets the published version declares (ADR 0183, point 3) and
with their row and column access. A variable does not open them another dataset or widen their access: a
parameter the page fixes is not a variable and cannot be named; one that comes from a variable
receives only values of its type, and the row filter of the person applies all the same.

## How it is tested

`apps/web/src/server/page-data.test.ts`, «las variables de la vista»: the data comes out with the value
of the view; two widgets with variables of different values do not share a query and with the same
value do (count in the source); a variable the page does not declare and a value that does not fit are
rejected saying which, without going to the source; whoever only views cannot name a fixed parameter, a
field outside the candidates or a rule the page does not name; and asking for another region they do not
receive rows outside their access. With the code of before all five give red.

## For the tasks that follow

- **Task 17 (variable controls):** what the control lets choose has to come from the same
  check (`parseVariableValue`); if the viewer came to send a value that does not fit, the route
  rejects it and the widget is left in error with "Intentar de nuevo".
- **Proposal:** say in the answer all the names that do not fit, not only the first, if one
  day a screen wants to show them together.

## Changes from the review

Short review of 27-Nov-2026 (Opus, high effort), over the third round.

- **A request of an old version received the variable rejection instead of the `409`.** Point 3
  said that a request of an old version "is already cut by the version `409`", but the strict
  check ran inside the reading of the page, before comparing the version. If Ana published
  a version without the variable (or with another type, or other rules) while Beto looked at the page, Beto's
  viewer asked with the old version and its variables and received `400` with `unknown_variable`:
  the widget was left in error with "Intentar de nuevo", which failed the same each time, instead of saying
  that the page changed. Now the check returns the error (`variablesMisfit`, before
  `assertVariablesFit`) and `openPageData` throws it after the `409`. Test:
  `page-data.test.ts`, «si la página se republicó sin la variable…», red with the code of before
  (`validation_failed` / `unknown_variable` instead of `conflict` / `stale_page_version`).
