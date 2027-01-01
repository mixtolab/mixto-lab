# 0358. Publishing says what it would break, and a missing piece says where it is made

Date: 2026-12-30. Status: accepted. First stage of putting the data first in the page editor.

## Context

The data of a page goes through a chain: a connection, a dataset, a model, a widget. Whoever worked
on one link was told nothing about the others.

- **A column that left broke what used it, in silence.** Publishing the dataset said it went well. The
  widget said «something went wrong, try again», although trying again gave the same: the engine knew
  which column was missing, and its answer was lost on the way to the screen.
- **The list of what to fix in a page did not see it either.** A widget was compared with the
  published model, not with the datasets of that model: a metric whose column had left was fine.
- **An empty list gave no reason.** A model without cuts, a workspace without published data or a page
  whose formulas live in a model left nothing to choose, no reason and nowhere to go.

## Decision

- **Before publishing a dataset or a model, it is said what works today and would stop**: which
  metrics and cuts, which widgets of which pages, and what each one would no longer find, by the
  name a person knows it by. Going back to an older version is publishing too. If nothing breaks,
  nothing is asked.
- **It warns and does not prevent.** Sometimes breaking is what is wanted, and only whoever publishes
  knows. The answer is computed with the checks that already existed, with what there is and with
  what there would be; there is no second set of rules to keep the same as the first.
- **What was already broken is not blamed on the change**, and what could not be looked at is said:
  more pages than the cap, no room for the check, or an answer that did not arrive. Not knowing is
  never shown as nothing breaking.
- **What whoever publishes cannot see is counted without its name.** The datasets that read from the
  one that changes are listed only if it loses a column or changes its type: whether they need it is
  known by running them.
- **The check of a page looks at the datasets of its models** (`model_field_lost`), so the same list
  that says what to fix before publishing a page says it when a dataset changed under it. A cut also
  falls with the relationship it is reached through, and a formula, with any metric it uses.
- **The error of a widget says that a field is missing**, and does not offer to try again. Which one
  is said only to whoever edits the page: for whoever looks, one that left and one they are not
  allowed to see have to be the same.
- **Where there is nothing to choose, it is said why, with a link to where it is made.** Only links that
  whoever builds the page can open; without permission, it says whom to ask. They open in another
  tab, and on coming back the editor reads the data again and keeps what was being built.
- **A model says what it still lacks** while it is built: a metric, without which it cannot be
  published, or something to split it by, without which a chart has no axis.

## Consequences

- Publishing asks the server one more thing. Each page that reads what changes is checked once, and
  again only if something is wrong with it. At most 200 pages are looked at, the published ones
  first. If only the query changed, no page is looked at. With pages of 12 widgets, on a busy
  computer, 40 pages took 1 to 4 seconds and 200 took 4 to 6.
- Publishing a page also locks the datasets of its models, in the same order as before: models first,
  then datasets by their id.
- It is not known what breaks outside the pages and the models: what an agent asks, or an address
  someone saved.
