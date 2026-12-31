# 0257. Changes to a page: operations with their inverse

Phase and task: F3 · 1

Date: 27-Dec-2026. Status: in force. The team approved it on 27-Dec-2026 with all its proposals,
including the rules the review added. It is a one-time contract (F3 task 1,
brought forward to the door for agents by the order in force). What is marked as **proposal** was not
asked for by the plan.

## Context

A page is a JSON document (ADR 0151). Today it is changed in a single way: by sending the whole
document. The editor gallery does that same thing inside (ADR 0236).

The plan asks for a single change language for everything that edits a page: the visual builder,
undo, the comparison of versions and the agents' tools (F2b task 7). It also asks
that each operation have its inverse, that the result be the same by any path and
that what leaves the page invalid be rejected with the path and the reason.

## Summary to approve

1. **A change is a list of operations that goes in complete or does not go in.** Moving a widget pushes
   others: they are several operations and a single change. The page is checked at the end of the list, with
   the same check as saving. If something fails nothing changes, and the answer says which operation or
   which part of the page failed and why.
2. **There are thirteen operations.** Add, change and remove for what has a name (datasets,
   variables and widgets), reorder widgets, and put or take out a value in a part of the page or
   of a widget, named by its path. The gestures of the plan (duplicate, change type, move to
   another container, connect a filter) are built with them. **Proposal:** the plan listed some 35
   gestures as operations; with thirteen there is less to learn and less to get wrong, and a
   new part of the document is covered without inventing operations.
3. **Each accepted change returns its inverse**, which is another list of the same operations.
   Applying it leaves the page exactly as it was. Undoing is applying the inverse, and redoing, the
   inverse of the inverse.
4. **Everything is named by its identity, never by its position:** a widget by its `id`, a variable
   or a dataset by its name. Nothing is invented on applying (neither identifiers nor positions), so
   the same change on the same page always gives the same, whether a person, the API or an
   agent does it.
5. **It only touches the document.** With these operations one cannot publish, delete the page,
   rename it or touch permissions, connections or data.
6. **Proposal: comparing two versions comes out of the same language.** A function delivers the list of
   operations that takes one page to another. It serves for comparing versions, for reviewing what
   an agent did and so that editing the code by hand does not break undo.
7. **Proposal: operations are not saved to be repeated.** What counts is the document. That way
   a new version of the document does not force converting old operations.

**27-Dec-2026 (F5a task 6):** version 2 of the page adds `models`, so with the rule of
named maps there are sixteen operations: `model.add`, `model.set` and
`model.remove` are added.

## What was decided

The code lives in `packages/core/src/page-operations.ts`. `core` imports nobody, so the
operations know neither the widget registry, nor the database, nor who asks for them.

### 1. The change

```json
{
  "operations": [
    { "op": "variable.add", "name": "periodo", "value": { "type": "date_range", "default": null } },
    {
      "op": "widget.set",
      "id": "w3",
      "path": "/data/params/rango",
      "value": { "kind": "variable", "name": "periodo" }
    },
    {
      "op": "widget.set",
      "id": "w3",
      "path": "/layout/desktop",
      "value": { "x": 0, "y": 2, "w": 6, "h": 4 }
    }
  ]
}
```

`applyPageChange(page, change)` returns `{ ok: true, page, inverse, warnings }` or
`{ ok: false, problems }`. It does not change the page it receives and does not throw errors for a bad input.

- The operations are applied in order, each one over what the previous one left.
- The intermediate steps may not be a valid page: swapping two widgets goes through a
  moment in which they cross. Only the end is checked.
- An empty list is valid and changes nothing.

### 2. The operations

| Operation         | Fields                | What it does                                          | Its inverse                                         |
| ----------------- | --------------------- | ----------------------------------------------------- | --------------------------------------------------- |
| `page.set`        | `path`, `value`       | Puts a value of the header (title, description, etc.) | `page.set` with what there was, or `page.unset`     |
| `page.unset`      | `path`                | Takes a value out of the header                       | `page.set` with what there was                      |
| `dataset.add`     | `name`, `value`       | Declares a dataset with an alias that does not exist  | `dataset.remove`                                    |
| `dataset.set`     | `name`, `value`       | Changes which dataset an existing alias points to     | `dataset.set` with what there was                   |
| `dataset.remove`  | `name`                | Removes an existing alias                             | `dataset.add` with what there was                   |
| `model.add`       | `name`, `value`       | Declares a model with an alias that does not exist    | `model.remove`                                      |
| `model.set`       | `name`, `value`       | Changes which model an existing alias points to       | `model.set` with what there was                     |
| `model.remove`    | `name`                | Removes an existing model alias                       | `model.add` with what there was                     |
| `variable.add`    | `name`, `value`       | Creates a variable that does not exist                | `variable.remove`                                   |
| `variable.set`    | `name`, `value`       | Changes the whole definition of an existing variable  | `variable.set` with what there was                  |
| `variable.remove` | `name`                | Removes an existing variable                          | `variable.add` with what there was                  |
| `widget.add`      | `widget`, `before`    | Adds a whole widget, with an `id` that does not exist | `widget.remove`                                     |
| `widget.remove`   | `id`                  | Removes an existing widget                            | `widget.add` with the widget and its place          |
| `widget.reorder`  | `id`, `before`        | Changes the place of a widget in the list             | `widget.reorder` with the place it had              |
| `widget.set`      | `id`, `path`, `value` | Puts a value in a part of a widget                    | `widget.set` with what there was, or `widget.unset` |
| `widget.unset`    | `id`, `path`          | Takes an optional part out of a widget                | `widget.set` with what there was                    |

- **`add` requires that it not exist and `set` and `remove`, that it exist.** An agent that thinks it is creating
  a variable does not step on another with the same name: it receives `already_exists`.
- **`before`** is the `id` of the widget that is left after it, or `null` to go to the end. It always goes. The
  order of the list is part of the document: it is the order in which the viewer puts them on the screen.
  Reordering a widget before itself leaves it where it is.
- **`page.set` and `widget.set` create or replace.** For a title or an option one does not have to know whether
  it already had a value.
- **The `id` of a widget and the names do not change.** Renaming is adding the new one, pointing each
  use and removing the old one, in a single change (proposal: it is left as a recipe, point 9).
- **A new map at the root of the document receives its three operations with the same rule.**
  Version 2 of the page, which brings the cube, added `models` with `model.add`, `model.set` and
  `model.remove`. What that version adds inside a widget (`modelData`) is covered by
  `widget.set`.
- **A named map always exists, even if empty** (proposal). In the schema in force it is
  mandatory, as `datasets` and `variables` are today. If it could be missing, adding the first entry
  would have to create it, and removing the last one would leave `{}` where there was nothing before: the inverse would no longer
  return the same page. For version 2, the conversion from version 1 puts
  `models: {}`.
- **Each key of the root is changed in a single way.** The header is a closed list
  (`title`, `description`, `icon` and `settings`); `datasets`, `variables` and `widgets` have their
  operations. A test compares those lists with the schema in force: whoever adds a key to the
  root does not pass the tests until deciding with which operation it is changed. Without this, `page.set` would have
  accepted `/models` as soon as it existed, and giving it its operations afterwards would have changed the
  meaning of one that was already in main (point 11).

### 3. The paths

A path is a JSON Pointer (RFC 6901), like those of the problems of ADR 0151. That of `page.*`
starts from the root of the document and that of `widget.*`, from the widget: `/title`, `/layout/desktop`,
`/data/slots/value`, `/options/columns/2/label`.

- All the segments but the last have to exist. Intermediate parts are not created: to put
  `/data/shape/limit` in a widget without a shape, the whole `/data/shape` is put.
- The last segment is an object key or a place that already exists in a list. `set` creates or
  replaces the key, or replaces the place. `unset` removes the key, which has to exist: if it
  is missing it answers `path_not_found`, because its inverse has to know what there was.
- To add or remove elements of a list the whole list is put. It holds for the columns of
  a table, the tabs, the filters and the measures.
- A path measures at most 4,000 characters and has at most 32 segments, which is what a
  page nests; with more it is rejected with `too_deep`. One that is not a JSON Pointer is rejected with
  `bad_format`.
- What cannot be done is rejected before touching anything, and the answer says why in `cause`, from
  a closed list:

| `cause`           | Which path                                                                               |
| ----------------- | ---------------------------------------------------------------------------------------- |
| `root`            | The empty path: the page or the whole widget are not replaced this way                   |
| `identity`        | `/id` of a widget                                                                        |
| `other_operation` | In `page.*`, `/widgets`, `/datasets` and `/variables`. `use` says which operation serves |
| `reserved`        | `/schemaVersion` in `page.*`, and any `__proto__` segment                                |
| `list_item`       | Taking a place out of a list: the whole list is put                                      |
| `not_header`      | In `page.*`, a key that is not of the header. `allowed` says which ones are              |

### 4. The inverse

- It comes out of the page as it was just before each operation. That of the change is the list of
  inverses in the opposite order.
- **It holds on the page the change left.** Applied there, it returns a page equal to the
  original. Equal means the same JSON: the order of the lists counts and that of the keys does not,
  because the database does not keep it either (`jsonb`).
- The inverse is a change like any other: it goes through the same function and the same check, and
  has in turn an inverse. Redoing gives again the page of the change.
- If the page changed afterwards from elsewhere, the inverse no longer corresponds. Whoever saves does not
  apply it: the request names the revision it works on and an old revision is rejected
  (point 8).

### 5. What is checked, and when

1. The weight of the change (point 7) and the shape of each operation, with a strict schema.
2. On applying each operation, only its own: that what it names exist, that what it adds not exist and
   that the path can be followed.
3. At the end, the whole page with `validatePage`: the same check as saving, with its caps, its
   cross rules and its warnings. There is no second check written for the operations.

What `validatePage` does not see stays where it was (ADR 0159): a widget type that is not installed
or a column that does not exist let the change be applied and do not let it be published. Whoever saves answers with
the same list of what is missing for publishing as on saving the whole document.

### 6. The rejections

```json
{ "scope": "operation", "operation": 1, "path": "/id", "reason": "not_found",
  "params": { "kind": "widget", "name": "w9" } }
{ "scope": "page", "operation": null, "path": "/widgets/3/layout/desktop/w", "reason": "too_large",
  "params": { "maximum": 12, "inclusive": true }, "widget": "w3" }
```

Each problem says what it belongs to, in `scope`, because where its `path` is looked at depends on that:

- **`change`, of the change as it arrived:** it is not an object, it has an extra key, it exceeds the cap, it nests
  too much (`too_deep`) or brings something that is not JSON (`not_json`). `operation` is `null`, and `path`
  says where, inside the change.
- **`operation`, of an operation:** `operation` is its place in the list and `path`, the path inside
  the operation as it arrived. The shape problems are all reported together, up to a hundred, and with
  a single one nothing is applied. On applying, the first one is reported and it stops there: the following ones
  depend on that one, and an invented problem is worse than a second round.
- **`page`, of the page:** almost always of the one that would result. `operation` is `null` and the rest is
  the problem of `validatePage`, unchanged. If it falls inside a widget, it also carries its `id`,
  because whoever sends operations thinks in identifiers and not in positions. It is also `page`
  what prevents starting from the page that arrived: it brings its version number, something that is not JSON,
  it nests or weighs too much, or repeats a widget `id`.
- **Only JSON.** A value that does not exist in JSON (`undefined`, `NaN`, a date, a function, a
  gap in a list) is rejected with `not_json` and its path, in the change and in the page that arrives.
  It is not silently discarded: written and read back it would be something else or would disappear, and the
  screen and the server would see different changes.
- The reasons come from closed lists. For the shape of an operation they are those of ADR 0151
  (`required`, `unknown_key`, `wrong_type` and the others). Its own are six:

| Reason              | When                                                  | `params`                                                |
| ------------------- | ----------------------------------------------------- | ------------------------------------------------------- |
| `unknown_operation` | `op` is not in the list                               | `op`                                                    |
| `not_found`         | The widget, variable or dataset named does not exist  | `kind`, `name`                                          |
| `already_exists`    | What one wants to add already exists                  | `kind`, `name`                                          |
| `path_not_found`    | A segment of the path does not exist                  | `missing`: the path up to that segment                  |
| `path_not_allowed`  | The path names something that is not changed this way | `cause` and, depending on the cause, `use` or `allowed` |
| `change_too_large`  | The change or its inverse exceed the cap              | `maximum`, `what`                                       |

There are no text messages: as in ADR 0151, the screen translates reason and parameters with its
es and en keys, and the agent reads them as they are.

### 7. Caps

A change weighs at most 4 MiB as JSON, four times the cap of a page, **and its inverse
too**. If either exceeds it, the change is rejected whole. That way every accepted change can be undone
through the same door it came in by, and redone.

The inverse is read with the same reader as a change that arrives, before accepting. Measuring its weight is not
enough: an intermediate step can nest more than what is read, and the inverse keeps what there was
there. If it cannot be read, the change is rejected saying that it is because of the inverse (`what: "inverse"`,
with `change_too_large` or `too_deep`). The review found it.

The inverse carries what the change took out: content of the page, which never weighs more than 1 MiB, and
content that the change itself put in and took out again. An ordinary change stays very far from the
cap. Only one that puts in and takes out again megabytes of content is rejected because of the inverse, and that one has no
use that asks for it.

**The cost of applying a change follows its weight.** For that there are three more rules:

- At no step can there be more than 400 widgets, twice those of a page: it is enough for
  replacing them all by adding first and removing afterwards. The operation that goes over that is rejected
  with `too_many`, at that moment and not at the end. Without this cap, a change of 70,000 additions fit in
  the 4 MiB and kept the process 30 to 40 seconds without serving anyone, because each operation
  walked a list that did not stop growing (the review found it).
- A widget is looked up by its `id` in an index, not by walking the list.
- What arrives is read with a budget: what would weigh more than the cap is cut off without finishing
  reading it, whatever its shape.

There is no cap on the number of operations: with these rules the weight gives it. The worst case measured is
0.24 s for a change of 3.9 MiB with 90,395 operations (removing and adding a widget over and over
with the list full). The change of 70,000 additions is rejected in 0.2 s, at operation 395.

### 8. Saving and not stepping on each other

It is not of this task, but the contract needs it to be stated:

- Whoever applies a change outside memory names the revision they work on. If the page
  already has another, nothing is applied and `stale_page` is answered, as today on saving.
- **Permissions are checked on the resulting page, whole,** and not only on what the
  change touched. Today saving a version asks for `page.edit` and being able to read all the datasets the
  page declares (ADR 0183). Nobody applies operations through a door that does not go through that same
  check.
- The answer, be it the problems or the inverse, does not go out before checking `page.edit`: the
  inverse brings content of the page.
- Today the revision is the version number (`baseNumber`). With the working draft of task 2
  it will be the draft revision. The F2b tool can start with today's.
- An undo stack is valid only for the chain of revisions that that same session made. If a
  revision of another comes in (a person or an agent), the stack is emptied and it is warned.

### 9. Recipes

A gesture that needs several operations is a recipe: a function that looks at the page and delivers
a change. It is not part of the contract, and adding one does not change it. Each one lives where what
it needs to know is: in `core` if it only looks at the document, in `packages/widgets` if it needs the registry
(changing type, raising a widget to the installed version of its type, renaming a variable that is
used in options) and in the layout engine if it pushes widgets.

| Gesture of the plan                               | With which operations                                                           |
| ------------------------------------------------- | ------------------------------------------------------------------------------- |
| Add, remove a widget                              | `widget.add`, `widget.remove`                                                   |
| Duplicate                                         | `widget.add` with the copy, its new `id` and its place                          |
| Move, resize                                      | `widget.set` of `/layout/<screen size>`, plus those of the ones it pushes       |
| Change type                                       | `widget.set` of `/type`, `/typeVersion`, `/options` and what changes of `/data` |
| Change title                                      | `widget.set` or `widget.unset` of `/title`                                      |
| Choose dataset                                    | `dataset.add` if the alias is missing, and `widget.set` of `/data`              |
| Assign a column to a slot                         | `widget.set` of `/data/slots/<slot>`                                            |
| Change the shape or the comparison                | `widget.set` of `/data/shape` or of `/data/compare`                             |
| Connect a parameter                               | `widget.set` of `/data/params/<parameter>`                                      |
| Change an option                                  | `widget.set` or `widget.unset` of `/options/<path>`                             |
| Sections and tabs                                 | `widget.add` and `widget.remove` of the container; its tabs are an option       |
| Move to another container                         | `widget.set` of `/layout`                                                       |
| Variables: create, change, remove                 | `variable.add`, `variable.set`, `variable.remove`                               |
| Connect to a control, cross selection, navigation | `widget.set` of `/interactions`                                                 |
| Visibility                                        | `widget.set` or `widget.unset` of `/visibleWhen`                                |
| Title, description, icon, settings                | `page.set`, `page.unset`                                                        |
| Page theme                                        | `page.set`, when the document has that field                                    |

### 10. Comparing two pages (proposal)

`diffPages(from, to)` delivers a list of operations that, applied to `from`, gives `to`.

- Header, datasets and variables: one operation for each different thing.
- Widgets: it removes those that are no longer there, adds the new ones and reorders with the fewest
  `widget.reorder`.
- A widget that is in both: it goes down the objects key by key and treats each list as a
  single value. If it needs more than 20 operations, it replaces it whole (`widget.remove` and
  `widget.add` in its place): it reads better and bounds the weight.
- Two equal pages give an empty list. The result is always the same for the same two
  pages, and always fits under the cap.

With this the set of operations is proven complete: from any valid page one
gets to any other.

### 11. How this contract changes

- Operations can be added. The meaning of one that is already in main does not change: if
  another is needed, it goes under another name. It is the rule of the migrations (ADR 0048).
- An unknown operation is rejected; it is never ignored.
- **Proposal:** the list of operations and their fields is kept as a frozen copy, in
  `packages/core/operations/page-change.json`, and a test compares it. The F2b tool
  describes its input with that same schema (`pageChangeJsonSchema()`), without writing it again.
  Its own reasons, the causes and the values of `scope` are closed lists with their test.
- **Proposal:** the operations are not a saving format. Nothing keeps them to repeat them
  later: the audit log may note them, but what counts is the document. They are applied
  on the page already converted to today's version, and the result stays in that version.

## What is assumed, and what happens if it fails

- **That the starting page is valid.** Every one that was saved with today's rules is. If a
  rule was tightened without raising the version (it happened once, ADR 0163), a page saved before may
  not validate. There only a change that fixes it gets in, and its inverse is rejected because it would
  leave it invalid again. Nothing is lost: the answer says where the problem is, and the document
  stays as it was.
- **That one person edits at a time and each request names its revision.** The operations do not merge
  two simultaneous edits and do not try to. If two arrive at once, the second receives `stale_page`
  and is not applied: nothing is ever stepped on silently.
- **That checking the whole page on each change is enough for fluidity.** On an ordinary page
  it is milliseconds; the worst case measured of `validatePage` is 0.4 s with 1 MiB valid (ADR 0151). If
  a very large page does not meet the 200 ms criterion, the fix is to check only what was touched,
  behind the same contract. Meanwhile, the change is applied correctly and takes longer.
- **That whoever receives a change over the network limits the size of the request first.** This function measures
  the change and rejects the one that exceeds the cap, but to measure it, it already has it in memory. The app's
  routes already limit the body of a request; the F2b tool and the route of task 2 have
  to do the same. If one does not, an enormous request spends memory of that process before
  being rejected; it changes no page.
- **That a page that arrives came out of `validatePage`.** If it brings something that is not JSON or repeats an
  `id`, no change gets in and the answer says where. `diffPages` assumes the same: with something that
  is not JSON it throws an error, because it is a failure of the caller and not an input of a person.
- **That the browser and the server run the same code.** The builder may apply a change
  on screen before the server answers. After an update they might differ: what the server
  says holds, and the screen reloads.

## Proposals: what the plan did not ask for

- Thirteen operations and recipes, instead of one operation per gesture.
- The change as the unit, checked at the end.
- Identity instead of position, and nothing invented on applying.
- That identifiers and names do not change.
- The cap of 4 MiB for the change and for its inverse.
- `diffPages` inside this task, with the whole replacement past 20 operations.
- The frozen copy of the operations.
- That the operations are not saved to be repeated.
- The widget `id` in the page problems, and `scope` in all.
- The header as a closed list, and that a named map always exist.
- The cap of 400 widgets in an intermediate step and that of 32 segments in a path.

## Alternatives left aside

- **One operation per gesture (some 35).** Each one with its inverse written by hand and its test. More
  surface for an agent and more places where an inverse can go wrong, and each new part of the
  document forces new operations. The names of the gestures are not lost: whoever shows a
  change takes them from the operation and its path.
- **JSON Patch (RFC 6902) as is.** It names widgets by their position in the list. Adding one
  before shifts the positions of the others, and a change built on an earlier read would touch
  another widget without giving an error.
- **Checking after each operation.** It does not let one swap two widgets or remove a variable and
  its uses in steps.
- **Always computing the inverse by comparing before and after.** It works, but leaves a single piece
  (the comparison) holding up undo and comparing. With both, each one tests the other.

## For the tasks that follow

- **F2b task 7.** The tool for modifying a draft receives `{ base, operations }`, calls
  `applyPageChange` and saves through the same door as the versions route, with its permissions (point
  8). The parity test compares the same change through the route and through the tool, and carries a
  permission case: a `dataset.add` of a dataset the requester cannot read is rejected the same
  along both paths.
- **F2b task 7, the input schema.** The frozen copy uses `oneOf` with thirteen branches and
  `value` without a type. Some model providers accept only a part of JSON Schema in the
  input of a tool (an assumption of the review, untested). That task tests it with the
  providers that are used. If one does not accept it, the tool describes its input in another
  way and checks it with this same function: the contract is the function, not the drawing of the schema.
- **F3 task 2 (working draft).** The route for applying operations on a revision, and the
  rule of the undo stack of point 8.
- **F3 task 3 (layout).** The push delivers `widget.set` operations of `/layout/...`; they go in
  the same change as the gesture.
- **F3 tasks 4 and 5.** The canvas and the panel do not change the document on their own: they build changes.
  A widget saved in an earlier version of its type is raised first with a recipe
  (`upgradeWidget` already exists in `packages/widgets`), because the panel comes out of today's schema.
- **F3 task 11 and F2b task 10.** The comparison is shown from `diffPages`. The text of each
  line comes out of the operation and the start of its path, with es and en keys; for an option, from the
  label its type declares.
- **F5a task 6 (page version 2).** It adds `model.add`, `model.set` and `model.remove`, with `models`
  mandatory in the schema (empty if there are none) and `models: {}` in the conversion from version 1.
  The test that compares the root of the schema with the operations fails until that is there.
- **Today's editor (ADR 0236)** keeps saving the whole document until task 2 moves it
  to changes.
- **Possible improvement.** Operations to insert, remove and move an element of a list of
  options, if sending the whole list turns out to be uncomfortable for agents. They are added without changing the
  others.

## How it is tested

The plan's condition is "the random sequences pass and the F2b tool uses these same
operations". The sequences come from a fixed seed, start from the examples of `fixtures/page/`
and continue over the pages they themselves leave behind:

1. Every change ends in a valid page or in a rejection with problems from the closed lists.
   It never throws an error and never changes the page it received.
2. Every accepted change, followed by its inverse, returns the original page; and the inverse of the
   inverse, that of the change.
3. For pairs of valid pages, applying `diffPages(a, b)` to `a` gives `b`, and `diffPages(a, a)`
   is empty.
4. The test requires that a part of the changes be accepted and another rejected, and that each operation and
   each own reason appear.
5. With each inverse and each check broken on purpose, some test goes red. The figures go in the
   PR.

With today's seed there are 4,000 changes: 1,599 are accepted (476 with more than one operation) and 2,401 are
rejected, for 24 different reasons; each operation is accepted at least 30 times. The page and the
inverse travel written as JSON between one step and the next, which is how they really arrive.

The cost is tested without deadlines: the change of 70,000 additions has to be rejected at operation 395,
the one that exceeds the cap, and not at the end.

With failures put on purpose in the code, one at a time, the tests failed twenty-three times out of
twenty-three: twelve on writing the code (the inverse in the same order, a removed widget that forgets
its place, not checking the page at the end, letting `__proto__` through, not copying the page that arrives, not
measuring the inverse and others) and eleven after the review (without the widget cap, the header open,
letting `undefined` or `NaN` through, accepting the place that follows the last one of a list, not cutting the
problems at a hundred, the threshold of the comparison off by one, reading without a budget and others). The
case of the inverse that nests too much got in before the fix, and its test gave "accepted".

The second half of the condition, that the F2b tool use these operations, is closed in F2b
task 7 with its parity test.
