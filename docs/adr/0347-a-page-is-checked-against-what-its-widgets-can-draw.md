# 0347. A page is checked against what its widgets can draw

Phase and task: Fix

Date: 2026-12-31. Status: accepted.

## What was happening

A declarative chart with one layer too many, a stack that mixed classes or an annotation on a layer
that did not exist was saved and published without a word. Whoever opened the page found an error in
the cell. ADR 0210 had left the check on saving pending, because the widget contract had nowhere to
declare a rule that needs several options or the columns of a slot.

## Decision

A version of a widget type may declare `check({ options, slots })`. The page check runs it after the
options passed their schema, with the fields bound to each slot, of the data or of the model. What it
returns are problems like any other: a path inside the widget, a reason from a closed list
(`WIDGET_RULE_REASONS`) and its parameters. So a draft is saved with them and cannot be published,
and an agent reads the same as a person.

- **It may refuse only what the component cannot draw.** It is code and does not go in the frozen
  copy of the version, so this is what keeps a tightened rule from needing a new version.
- **The viewer does not run it** (`preparePageWidgets`). A page published before keeps drawing as it
  did: the cell still says which field fails.
- The declarative chart asks the same function on saving and on drawing (`rules.ts`), so the two
  cannot drift apart. The check on drawing stays: the data that arrives is what is drawn.

A list of named rules in the declaration, data instead of code, was not chosen: each rule of each
type would be a new shape of the contract.

## What is assumed, and what happens if it fails

That whoever writes a type keeps the first rule. One that refused what draws well would stop the
next publication of pages that already use it; what is published stays as it is.

A published page that breaks a rule can no longer be published again until it is corrected.
