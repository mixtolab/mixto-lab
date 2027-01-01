# Data models

A model brings published tables together, how they join and the measures that everyone computes the
same way. It is one screen, a map, and everything in it shows its figures while it is being changed
(ADR 0360). It is built without writing code; the formula is optional.

## What it covers

- `list`: the models are in [Data](data.md), with the button to create one.
- `map`: the tables with the columns the model uses, what joins them, the measures with their figure
  and the pages that ask for them. Choosing something lights where it comes from and what uses it.
- `test`: under the map, what is chosen is tried with data: a measure by what separates it, a join by
  how many rows match, a table by its rows and a column by what it brings.
- `bring`: add a published table. With the first one, `@models.map.whatToMeasure` offers what can be
  measured, with figures, and one touch adds it.
- `joins`: a match by name appears dotted on the map and is accepted with one touch. With different
  names, `@models.map.joinWith` lets the columns be chosen and says what matches before joining.
- `cuts`: choosing a column, `@models.map.cut` says whether it separates, and the line over the map
  changes what it is called.
- `measures`: summarize a column or write a formula, and how it is shown. The formula is written in
  the formula editor: it suggests measures, columns and functions, explains the function the cursor is
  in and marks the problem where it is. What is being written is tried live.
- `verify`: whoever may verify vouches for a published measure that says what it is.
- `calendar`: time zone, first day of the week and month in which the year starts.
- `publish`: save a draft, publish, and go back to a version from `@models.map.history`.

## How to get there

- From [Data](data.md), a model's name or `@data.openModel`, or on creating it: `screen:/w/[slug]/models/[modelId]`. The address
  keeps what is chosen.

## How to drive it

First: a published table, such as "Pedidos del mes" from [datasets](datasets.md).

- **Create, bring a table, measure with one touch and publish.** In a single batch:
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/data + clic rol=button nombre=@models.create.title + llenar etiqueta=@models.create.name valor=Comercial + clic rol=button nombre=@models.create.create + ver rol=heading nombre=Comercial + clic rol=button nombre=@models.map.bring + clic dentro-rol=region dentro-nombre=@models.map.bring rol=button "nombre=Pedidos del mes" parcial=si + clic dentro-rol=region dentro-nombre=@models.map.test rol=button "nombre=Suma de monto" parcial=si + clic rol=button nombre=@models.editor.publish + ver "texto=@models.editor.publishedNow{number=1}" + recargar + ver "texto=@models.editor.published{number=1}"`
- **Second view.** `V base "select number from data_model_version"` gives version 1.
- **Write a measure.** `clic dentro-rol=region dentro-nombre=@models.map.label rol=button nombre=@models.map.newMeasure`
  opens the panel; `@models.measures.addThis` leaves it in the model.
- **A model without measures.** `@models.editor.publish` stays off, and the test area offers what can be
  measured.
- **Something wrong.** Publish the table without a column the model uses and open the model: each
  thing to fix has a line over the map, its piece is marked and the other figures are still there.
- **Publish without a measure that a page uses.** `@publishImpact.title` names the widgets that ask for
  it, as when publishing a table.
- **Undo.** `@models.map.undo` goes back what was just changed, typed text included as one step.

## Pitfalls

- A source that charges for reading shows no figures until someone presses `@models.map.readAll`.
- The names of the tables and columns are titles: a column shows its own, or its name if it has none.
- To sum or average, only number columns are offered.
- The formula editor is not a form field: `llenar` does not reach it by its label. It is typed with
  the keyboard over `.cm-content` (`e2e/editor-de-formulas.spec.ts` does it).
- `@models.measures.addThis` turns off while the formula is not understood; a name that does not exist
  is marked, but the button stays on.
- On a phone the list of measures and tables is behind `@models.map.list`, at the bottom.
