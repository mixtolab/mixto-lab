# Read a widget of an earlier version with its own version, and leave it as it is until it is converted

Date: 2027-01-01

**What happened.** Resizing a heat map of averages made before version 2 made it disappear from the editor, with
three problems to fix, and the page could not be published. Undoing brought it back. Version 0.4.5 went out with it.
It was found when the same code reached the table: moving an old one gave it a row of totals nobody had asked for.

**Cause.** A saved widget is converted to the version of today when something is changed in its panel, not when it
is moved. The editor goes over every change to ask for the averages its options need, and it read the
options of an old widget with those of today. What an old one does not say was taken as said, so it was
given three shapes that its version does not take. The walks moved only tables, and those of the heat map only
changed its panel, which converts it first.

**Since then.** Only a widget in the version of today is given what its options ask for. What goes over every
change of the editor is tried on one of each earlier version, moved and nothing else.

**Guarded by.** `apps/web/src/server/page-editor.test.ts`, that moves one of each earlier version of every type
that asks for more data, and `apps/web/e2e/composition-panel.spec.ts`. Both fail with the old code.
