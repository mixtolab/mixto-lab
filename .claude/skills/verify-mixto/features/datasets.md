# Datasets and SQL editor

A dataset is a named query over a connection: it is written in the editor, run, saved as a draft or
as a version and published.

## What it covers

- `list`: they are in [Data](data.md), under the model that uses them or apart.
- `create`: name, folder and connection.
- `rows`: a table opens with its rows already read, and each column says what it brings (ADR 0359).
  Choosing a column shows, in the line over the rows, its name, what it is for, how it looks and who
  sees it.
- `editor-run`: in the `@datasets.table.sql` view, write the query and see its rows. A new table opens
  there.
- `date-unit`: review the first draft run and confirm, change or skip the period for each date.
  Edit or clear it later from the column (ADR 0335).
- `versions`: save a draft, publish it, or keep it as a version without publishing.
- `panels`: from the line over the rows, the table itself, how it is read, its values and its history.
  From a column, how it looks and who sees it. A currency column can choose its own and a number one,
  its unit.
- `access`: whoever administers data access says who sees each column (ADR 0273). Only whoever has
  that permission sees `@datasets.table.seenBy` in the line of a column. What was chosen and not saved
  stays there when opening another panel or running, and the bar says so
  (`@datasets.table.unsavedPanel`).
- `column-range`: in a date range parameter, choose the column of the result with the date it filters
  on (ADR 0176). It offers only the dates of the last measured result.

## How to get there

- From where a table is brought ([Data](data.md)), `@bring.sql`: `screen:/w/[slug]/datasets/new`, with the
  connection of the chosen source.
- From [Data](data.md), a table's name: `screen:/w/[slug]/datasets/[datasetId]`.

## How to drive it

First: the connection "Ventas de prueba" from [connections](connections.md), over `V fuente`.

- **Create.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/datasets/new + llenar etiqueta=@datasets.new.name "valor=Pedidos del mes" + clic rol=button nombre=@datasets.new.create + ver rol=heading "nombre=Pedidos del mes"`
- **Write, run and publish.** In a single batch, because what is typed does not survive into the next
  one:
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/data + clic rol=link "nombre=Pedidos del mes" + llenar rol=textbox nombre=@datasets.editor.label "valor=select id, nombre, monto from pedidos_de_prueba order by id" + clic rol=button nombre=@datasets.run.button + ver "texto=Cliente inventado 1" + clic rol=button nombre=@datasets.actions.publish + llenar dentro-rol=form dentro-nombre=@datasets.saveVersion.title etiqueta=@datasets.saveVersion.note "valor=Primera versión" + clic dentro-rol=form dentro-nombre=@datasets.saveVersion.title rol=button nombre=@datasets.saveVersion.publish + ver "texto=@datasets.notices.published{number=1}" + recargar + ver "texto=Cliente inventado 1"`
  The rows are shown, and on reload they are there without running anything.
- **Second view.** `V base "select number from dataset_version"` gives version 1.
- **Change how a column looks.** The rows change at once:
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/data + clic rol=link "nombre=Pedidos del mes" + ver "texto=Cliente inventado 1" + clic rol=button nombre=monto parcial=si dentro-rol=columnheader + ver "rol=region" "nombre=@datasets.table.aboutColumn{name=monto}" + llenar "etiqueta=@datasets.table.columnName{name=monto}" "valor=Monto del pedido" + ver rol=columnheader "nombre=Monto del pedido" parcial=si + ver texto=@datasets.header.unsaved + captura nombre-de-archivo=columna`
- **Confirm a date unit on a phone.** Use a new dataset for each run.
  `V manejar --como ana --telefono abrir ruta=/w/espacio-de-prueba/datasets/new + llenar etiqueta=@datasets.new.name "valor=Balance diario" + clic rol=button nombre=@datasets.new.create + ver rol=heading "nombre=Balance diario" + llenar rol=textbox nombre=@datasets.editor.label "valor=select date '2028-02-25' + id as fecha, monto from pedidos_de_prueba order by id" + clic rol=button nombre=@datasets.run.button + ver texto=@datasets.dateUnit.reason.day plazo=30 + captura nombre-de-archivo=daily + clic rol=button "nombre=@datasets.dateUnit.confirmFor{column=fecha}" + ver texto=@datasets.notices.dateConfirmed + clic rol=button nombre=@datasets.actions.saveDraft + ver texto=@datasets.notices.draftSaved + recargar + clic rol=button nombre=fecha parcial=si dentro-rol=columnheader + clic rol=button nombre=@datasets.table.looks parcial=si + ver rol=combobox "nombre=@datasets.dateUnit.question{column=fecha}" + captura nombre-de-archivo=daily-saved`
  After reload, the daily option is selected. Use `7 * id` instead of `id` in the date expression
  for the weekly suggestion. For a gap, insert `where id <> 7` before `order by`, check
  `@datasets.dateUnit.reason.irregular` and choose `@datasets.dateUnit.skipFor{column=fecha}`.
  After saving, `V base "select definition->'columns'->0->>'dateUnit' from dataset_draft"`
  shows `day` for the first dataset and null for the skipped choice.
- **Publish something others use.** With a model or a page that reads the dataset, publish it without
  one of the columns they use. Before publishing, `@publishImpact.title` names each metric and each
  widget with what it would lack; `@publishImpact.cancel` leaves everything as it was and
  `@publishImpact.publish` goes ahead. Adding a column asks nothing.
- **From a loaded table.** In a connection with loaded tables, `@files.tables.newDataset` opens
  `screen:/w/[slug]/data/bring` with its rows; the table is born published, with no query to write.
- **The column of a range.** Over a created dataset, in one batch:
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/data + clic rol=link "nombre=Pedidos del mes" + clic rol=button nombre=@datasets.table.sql + llenar rol=textbox nombre=@datasets.editor.label "valor=select date '2031-03-01' + id as fecha_compra, date '2031-03-01' + id / 3 as fecha_alta, monto from pedidos_de_prueba where date '2031-03-01' + id between {{periodo.from}} and {{periodo.to}} order by id" + clic rol=button nombre=@datasets.table.values parcial=si + clic rol=button "nombre=@datasets.parameters.declare{name=periodo}" + elegir etiqueta=@datasets.parameters.type opcion=date_range + elegir etiqueta=@datasets.parameters.default opcion=fixed + llenar etiqueta=@datasets.parameters.from valor=2031-03-01 + llenar etiqueta=@datasets.parameters.to valor=2031-03-31 + clic rol=button nombre=@datasets.run.button + ver texto=fecha_alta parcial=si plazo=30 + elegir etiqueta=@datasets.parameters.rangeColumn opcion=fecha_compra + captura nombre-de-archivo=columna-del-rango`
  The list offers `fecha_compra` and `fecha_alta`, not `monto`. Second view, after publishing:
  `V base "select definition->'parameters'->0->>'column' from dataset_version"` gives
  `fecha_compra`.
- **Say who sees a column.** First: "Pedidos del mes" published and Beto invited as `@roles.editor`
  ([members](members.md)). If it is the connection's first protection, saving asks for confirmation:
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/data + clic rol=link "nombre=Pedidos del mes" + clic rol=button nombre=nombre parcial=si dentro-rol=columnheader + clic rol=button nombre=@datasets.table.seenBy parcial=si + ver rol=heading nombre=@datasets.access.title + elegir "etiqueta=@datasets.access.classFor{column=nombre}" opcion=@datasets.access.classes.sensitive + clic rol=button nombre=@datasets.access.save + ver rol=alertdialog nombre=@datasets.access.confirm.title + clic rol=button nombre=@datasets.access.confirm.save + ver texto=@datasets.access.saved`
  Second view, what was saved: `V base "select column_name, class from dataset_column_class"` gives
  `nombre` with `sensitive`. Second view, another person: Beto is not offered who sees the column and
  receives it protected in all its rows:
  `V manejar --como beto abrir ruta=/w/espacio-de-prueba/data + clic rol=link "nombre=Pedidos del mes" + ver texto=120 + no-ver "texto=Cliente inventado 1" + clic rol=button nombre=nombre parcial=si dentro-rol=columnheader + no-ver rol=button nombre=@datasets.table.seenBy parcial=si`
- **Choose without saving and open something else.** What was chosen stays there and the bar says it:
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/data + clic rol=link "nombre=Pedidos del mes" + clic rol=button nombre=monto parcial=si dentro-rol=columnheader + clic rol=button nombre=@datasets.table.seenBy parcial=si + elegir "etiqueta=@datasets.access.classFor{column=monto}" opcion=@datasets.access.classes.hidden + clic rol=button nombre=@datasets.table.history + ver "texto=@datasets.table.unsavedPanel{name=Quién ve cada columna}" + clic rol=button "nombre=@datasets.table.unsavedPanel{name=Quién ve cada columna}" + clic rol=button nombre=@datasets.access.discard + no-ver "texto=@datasets.table.unsavedPanel{name=Quién ve cada columna}"`
  Second view: `V base "select count(*) from dataset_column_class where column_name = 'monto'"`
  gives 0, because none of that saved.
- **Unprotect it.** The same steps choosing `@datasets.access.classes.normal`, with no warning because
  it adds no protection. Beto, with the same batch as before, sees "Cliente inventado 1" again. The
  [audit](audit.md) shows each change as `@settings.audit.actions.data_access_policy_set`.

## Pitfalls

- The run button and the run-in-background button start the same way: without `parcial=si`.
- `@datasets.actions.publish` is one button in the bar and another inside the form: the second is
  pointed at with `dentro-rol=form dentro-nombre=@datasets.saveVersion.title`.
- The line over the rows shows the table or the chosen column, not both. To go from a column to the
  values or to how it is read, first `@datasets.table.done`.
- Opening a table over a source that does not bill reads it: its history grows by one.
- In the editor, Tab indents the text; to leave with the keyboard, Escape and then Tab.
- If the workspace has no connections, a dataset cannot be created.
- A column nobody sees does not reach whoever marked it either: Ana stops seeing it in the published
  rows. With a protected column, Beto can no longer run their draft over that connection, only read the
  published version.
- `@datasets.access.changes` and the other texts with a count cannot be asked for by their key: check
  the step that follows (the warning or `@datasets.access.saved`).
