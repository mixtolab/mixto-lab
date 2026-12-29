# Data models

A model brings published datasets together as tables, how they join, what they are cut by and the
metrics that everyone computes the same way. It is built without writing code; the formula is
optional.

## What it covers

- `list`: the workspace's models and the button to create one.
- `data`: add a published dataset as a table and say its date and the column that identifies each
  row.
- `joins`: the suggested ones (they are not added on their own) and the ones written by hand.
- `cuts`: by which columns a metric is broken down.
- `metrics`: summarize a column or write a formula, and how it is shown. The formula is written in the
  formula editor: it suggests metrics, columns and functions, explains the function the cursor is in
  and marks the problem where it is.
- `calendar`: time zone, first day of the week and month in which the year starts.
- `publish`: save a draft, publish, and go back to a version from "Versiones".

## How to get there

- Side menu, `@nav.models`: `screen:/w/[slug]/models`.
- From the list, a model's name, or on creating it: `screen:/w/[slug]/models/[modelId]`.

## How to drive it

First: a published dataset, such as "Pedidos del mes" from [datasets](datasets.md).

- **Create, add data, a metric and publish.** In a single batch:
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/models + clic rol=button nombre=@models.create.title + llenar etiqueta=@models.create.name valor=Comercial + clic rol=button nombre=@models.create.create + ver rol=heading nombre=Comercial + elegir etiqueta=@models.data.dataset "opcion=Pedidos del mes" + clic rol=button nombre=@models.data.addButton + clic rol=tab nombre=@models.editor.tabMeasures + clic rol=button nombre=@models.measures.add + llenar etiqueta=@models.measures.label "valor=Monto pedido" + elegir etiqueta=@models.measures.column opcion=monto + clic rol=button nombre=@models.measures.save + clic rol=button nombre=@models.editor.publish + ver "texto=@models.editor.publishedNow{number=1}" + recargar + ver "texto=@models.editor.published{number=1}"`
- **Second view.** `V base "select number from data_model_version"` gives version 1.

## Pitfalls

- The "Publicar" button stays off while the model has no metric.
- The column lists show the column's title, or its name if it has none.
- To sum or average, only number columns are offered.
- The formula editor is not a form field: `llenar` does not reach it by its label. It is typed with
  the keyboard over `.cm-content` (`e2e/editor-de-formulas.spec.ts` does it).
- "Guardar métrica" turns off while the formula is not understood; a name that does not exist is
  marked, but the button stays on.
