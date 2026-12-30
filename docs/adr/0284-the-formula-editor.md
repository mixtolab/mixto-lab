# 0284. The formula editor

Phase and task: F3 · 27

Date: 2026-12-28. Status: proposed, not reviewed. Task 27 of F3. It is the screen for writing the language of
[ADR 0228](0228-formula-language-contract.md) in a metric of a data model and in a calculated field of a
widget ([ADR 0274](0274-formulas-in-a-widget.md)).

## Context

Until now a formula was written in a text box, with no help: the error arrived on saving, as "near
character 14", and the list for adding columns pasted them at the end of the text. A widget had nowhere to write it: one had
to touch the page document by hand. The task asks that a person write a measure without reading a manual.

## Decision

1. **A single editor** (`components/formula-editor`) for every place. What changes from one to another is passed in:
   what can be named, how a loose name is read (model or dataset), which check runs and which functions do not apply.
   The logic that draws nothing is apart (`lib/formula-editor/assist.ts`) and has its tests.
2. **While typing**:
   - It suggests functions and names where the cursor is: inside a bracket, the names; after an `@`, the variables;
     in a word, the functions that start like that and the names that contain it, ignoring accents and capitals.
     A word goes whole with its accents and eñes, and the suggestion replaces it whole. Inside a quoted
     text it suggests nothing.
   - It shows the help of the function the cursor is in: how it is written, what it does, which part is being
     written and an example.
   - It marks the problem in its place, underlined, and says it below with the text where it is. It uses the same check as on
     saving: in a model, that of the whole model with the metric in place (`checkDataModel` and `checkDataModelDatasets`);
     in a widget, that each name exists and, when the formula is already in the document, what the server's check
     says. The underline is computed in the same editor transaction that changes the text, not afterwards: if it arrived in
     another, the next key could fall before the previous one (with a one-letter name, `[m]` ended up `[]m]`).
   - What is added from the list goes where the cursor is, not at the end.
3. **The help of each function is app text**, in es and en, under `formulaEditor.fn`. A test requires that each
   function written with its name have its own in both languages, and that each example be read as a formula.
4. **A widget's calculated fields** are written in a new tab of the page editor, "Fórmulas". What is applied
   changes the document as if it had been written in it and is saved with the rest. `COMPARED` and `CHANGE` are only offered if
   the widget compares with another period (ADR 0283). For now it covers the main shape of each widget, not those of
   `extra`.
   - Each field keeps its place in the document's `calculated` list, counting also what the tab cannot
     read (a calculated one half written in the code). Applying changes only that place, and only if a formula with
     that name is still there; if not, it changes nothing.
   - The document can change in the code with a formula open. Then it is looked for again: in its place if
     its name is still there, or the only one with that name. If it is not found (it was deleted, is repeated or is no longer a formula),
     what was written stays in view, but is not applied, and the tab says so.
5. **What is saved is not converted** (the team approved it on 28-Dec-2026; it sets aside what ADR 0228 said about converting it). Ratio, share and running total are shown with the
   equivalent formula (`[a] / [b]`, `[a] / TOTAL([a])`, `RUNNING([a])`) and stay saved as they were. The two approved
   ADRs say different things: 0228 says they become formulas by themselves in this task; 0274, newer, that they remain
   valid because changing them would touch pages nobody asked to change. This one follows 0274, which changes nothing that would later
   be costly to undo.
6. **The format rule and the Formula type of the panel** are left out: they depend on the panel and on conditional formatting, which
   do not exist yet, and will use this same editor. The team approved on 28-Dec-2026 moving them to tasks 5 and 6 of F3; the plan
   says so since another change, with the total number of tasks unchanged.
7. **Escape with the suggestions open only closes them.** The dialog that contains the editor (the metric one) listens for
   Escape before the editor and closed with what had been written. The editor handles that Escape first, only if the
   suggestions are open and the focus is its own; if not, Escape closes the dialog as always. The walk
   `e2e/editor-de-formulas.spec.ts` tests it, and fails without this fix.

8. **It looks like a field of the design system (ADR 0222 and 0240).** Under the editor, a single line: the problem or
   the help. That the formula is understood and how it is handled with the keyboard go to the screen reader. In the
   "Fórmulas" tab, the fields are rows separated by a line, like the list of versions.

## What is assumed and what happens if it fails

- In a widget, the server's check arrives half a second after applying. Meanwhile "Revisando" is shown and only
  what is known without asking (the names). If what is written changes, what the server said stops being shown, because it was about
  another text. Nothing that the save check does not let through is ever saved.
- A problem from the server's check that brings no place inside the formula is marked over the whole formula.

## Alternatives ruled out

- **An editor per place.** The naming rules are different in a model and in a widget, but the help, the suggestions
  and the place of the error are the same: repeating them would make them drift apart.
- **Writing the help in the `core` catalog.** Visible text goes through the language keys, not in the code.
