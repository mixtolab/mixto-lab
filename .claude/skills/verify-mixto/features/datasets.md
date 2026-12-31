# Datasets and SQL editor

A dataset is a named query over a connection: it is written in the editor, run, saved as a draft or
as a version and published.

## What it covers

- `list`: the workspace's datasets, by folder.
- `create`: name, folder and connection.
- `editor-run`: write the query and see its rows.
- `date-unit`: review the first draft run and confirm, change or skip the period for each date.
  Edit or clear it later in Columns (ADR 0335).
- `versions`: save a draft, save a version and publish it.
- `tabs`: parameters, columns, cache, runs, versions and data. In `columns`, a currency one can
  choose its own and a number one, its unit.
- `access`: whoever administers data access marks each column as normal, sensitive or hidden
  (ADR 0273). Only whoever has that permission sees the `@datasets.access.tab` tab. What was chosen
  and not saved stays there when changing tab or running, and the tab and the header say so
  (`@datasets.header.accessUnsaved`).
- `column-range`: in a date range parameter, choose the column of the result with the date it filters
  on (ADR 0176). It offers only the dates of the last measured result.

## How to get there

- Side menu, `@nav.datasets`: `screen:/w/[slug]/datasets`.
- From the list, the new dataset button: `screen:/w/[slug]/datasets/new`.
- From the list, a dataset's name: `screen:/w/[slug]/datasets/[datasetId]`.

## How to drive it

First: the connection "Ventas de prueba" from [connections](connections.md), over `V fuente`.

- **Search the list.** There is no button: it filters as you type and the address carries what was
  searched.
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/datasets + llenar etiqueta=@datasets.list.searchLabel valor=Pedidos + ver rol=link "nombre=Pedidos del mes"`

- **Create.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/datasets + clic rol=link nombre=@datasets.list.new + llenar etiqueta=@datasets.new.name "valor=Pedidos del mes" + clic rol=button nombre=@datasets.new.create + ver rol=heading "nombre=Pedidos del mes"`
- **Write, run, save a version and publish.** In a single batch, because what is typed does not
  survive into the next one:
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/datasets + clic rol=link "nombre=Pedidos del mes" parcial=si + llenar rol=textbox nombre=@datasets.editor.label "valor=select id, nombre, monto from pedidos_de_prueba order by id" + clic rol=button nombre=@datasets.run.button + ver "texto=Cliente inventado 1" + clic rol=button nombre=@datasets.actions.saveVersion + llenar dentro-rol=form dentro-nombre=@datasets.saveVersion.title etiqueta=@datasets.saveVersion.note "valor=Primera versión" + marcar dentro-rol=form dentro-nombre=@datasets.saveVersion.title etiqueta=@datasets.saveVersion.publish + clic dentro-rol=form dentro-nombre=@datasets.saveVersion.title rol=button nombre=@datasets.saveVersion.confirm + ver "texto=@datasets.header.published{number=1}" parcial=si + recargar + ver "texto=@datasets.header.published{number=1}" parcial=si`
  The rows are shown, and the published version is still there on reload.
- **Second view.** `V base "select number from dataset_version"` gives version 1.
- **Confirm a date unit on a phone.** Use a new dataset for each run.
  `V manejar --como ana --telefono abrir ruta=/w/espacio-de-prueba/datasets + clic rol=link nombre=@datasets.list.new + llenar etiqueta=@datasets.new.name "valor=Balance diario" + clic rol=button nombre=@datasets.new.create + ver rol=heading "nombre=Balance diario" + llenar rol=textbox nombre=@datasets.editor.label "valor=select date '2028-02-25' + id as fecha, monto from pedidos_de_prueba order by id" + clic rol=button nombre=@datasets.run.button + ver texto=@datasets.dateUnit.reason.day plazo=30 + captura nombre-de-archivo=daily + clic rol=button "nombre=@datasets.dateUnit.confirmFor{column=fecha}" + ver texto=@datasets.notices.dateConfirmed + clic rol=button nombre=@datasets.actions.saveDraft + ver texto=@datasets.notices.draftSaved + recargar + clic rol=tab nombre=@datasets.tabs.columns + ver rol=combobox "nombre=@datasets.dateUnit.question{column=fecha}" + captura nombre-de-archivo=daily-saved`
  After reload, the daily option is selected. Use `7 * id` instead of `id` in the date expression
  for the weekly suggestion. For a gap, insert `where id <> 7` before `order by`, check
  `@datasets.dateUnit.reason.irregular` and choose `@datasets.dateUnit.skipFor{column=fecha}`.
  After saving, `V base "select definition->'columns'->0->>'dateUnit' from dataset_draft"`
  shows `day` for the first dataset and null for the skipped choice.
- **The column of a range.** Over a created dataset, in one batch:
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/datasets + clic rol=link "nombre=Pedidos del mes" parcial=si + llenar rol=textbox nombre=@datasets.editor.label "valor=select date '2031-03-01' + id as fecha_compra, date '2031-03-01' + id / 3 as fecha_alta, monto from pedidos_de_prueba where date '2031-03-01' + id between {{periodo.from}} and {{periodo.to}} order by id" + clic rol=tab nombre=@datasets.tabs.parameters + clic rol=button "nombre=@datasets.parameters.declare{name=periodo}" + elegir etiqueta=@datasets.parameters.type opcion=date_range + elegir etiqueta=@datasets.parameters.default opcion=fixed + llenar etiqueta=@datasets.parameters.from valor=2031-03-01 + llenar etiqueta=@datasets.parameters.to valor=2031-03-31 + clic rol=tab nombre=@datasets.tabs.results + clic rol=button nombre=@datasets.run.button + ver texto=fecha_alta parcial=si plazo=30 + clic rol=tab nombre=@datasets.tabs.parameters + elegir etiqueta=@datasets.parameters.rangeColumn opcion=fecha_compra + captura nombre-de-archivo=columna-del-rango`
  The list offers `fecha_compra` and `fecha_alta`, not `monto`. Second view, after saving the
  version: `V base "select definition->'parameters'->0->>'column' from dataset_version"` gives
  `fecha_compra`.
- **Mark a column as sensitive.** First: "Pedidos del mes" published and Beto invited as
  `@roles.editor` ([members](members.md)). If it is the connection's first protection, saving asks
  for confirmation:
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/datasets + clic rol=link "nombre=Pedidos del mes" parcial=si + clic rol=tab nombre=@datasets.access.tab + ver rol=heading nombre=@datasets.access.title + elegir "etiqueta=@datasets.access.classFor{column=nombre}" opcion=@datasets.access.classes.sensitive + clic rol=button nombre=@datasets.access.save + ver rol=alertdialog nombre=@datasets.access.confirm.title + clic rol=button nombre=@datasets.access.confirm.save + ver texto=@datasets.access.saved + recargar + clic rol=tab nombre=@datasets.access.tab + ver "texto=@datasets.access.governed{connection=Ventas de prueba}"`
  Second view, what was saved: `V base "select column_name, class from dataset_column_class"` gives
  `nombre` with `sensitive`. Second view, another person: Beto does not see the tab and receives the
  column protected in all its rows:
  `V manejar --como beto abrir ruta=/w/espacio-de-prueba/datasets + clic rol=link "nombre=Pedidos del mes" parcial=si + no-ver rol=tab nombre=@datasets.access.tab + elegir etiqueta=@datasets.run.source opcion=@datasets.run.sources.published + clic rol=button nombre=@datasets.run.button + ver texto=120 + no-ver "texto=Cliente inventado 1"`
- **Choose without saving and leave the tab.** What was chosen stays there and is seen from the other
  tabs:
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/datasets + clic rol=link "nombre=Pedidos del mes" parcial=si + clic rol=tab nombre=@datasets.access.tab + ver rol=heading nombre=@datasets.access.title + elegir "etiqueta=@datasets.access.classFor{column=monto}" opcion=@datasets.access.classes.hidden + clic rol=tab nombre=@datasets.tabs.columns + ver rol=tab nombre=@datasets.access.flags.unsaved parcial=si + ver texto=@datasets.header.accessUnsaved + clic rol=button nombre=@datasets.run.button + ver "texto=Cliente inventado 1" + ver texto=@datasets.header.accessUnsaved + clic rol=tab nombre=@datasets.access.tab parcial=si + ver texto=@datasets.access.flags.unsaved dentro-rol=listitem dentro-texto=monto + clic rol=button nombre=@datasets.access.discard + no-ver texto=@datasets.header.accessUnsaved`
  Second view: `V base "select count(*) from dataset_column_class where column_name = 'monto'"`
  gives 0, because none of that saved.
- **Unmark it.** No warning, because it adds no protection:
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/datasets + clic rol=link "nombre=Pedidos del mes" parcial=si + clic rol=tab nombre=@datasets.access.tab + ver rol=heading nombre=@datasets.access.title + elegir "etiqueta=@datasets.access.classFor{column=nombre}" opcion=@datasets.access.classes.normal + clic rol=button nombre=@datasets.access.save + ver texto=@datasets.access.saved + no-ver "texto=@datasets.access.governed{connection=Ventas de prueba}"`
  Beto, with the same batch as before, sees "Cliente inventado 1" again. The [audit](audit.md) shows
  each change as `@settings.audit.actions.data_access_policy_set`.

## Pitfalls

- The run button and the run-in-background button start the same way: without `parcial=si`.
- `@datasets.actions.saveVersion` is one button in the header and another inside the form: the second
  is pointed at with `dentro-rol=form dentro-nombre=@datasets.saveVersion.title`.
- In the editor, Tab indents the text; to leave with the keyboard, Escape and then Tab.
- If the workspace has no connections, a dataset cannot be created.
- In `access`, a hidden column does not reach whoever marked it either: Ana stops seeing it when
  running the published version. With a protected column, Beto can no longer run their draft over that
  connection, only the published version.
- `@datasets.access.changes` and the other texts with a count cannot be asked for by their key: check
  the step that follows (the warning or `@datasets.access.saved`).
- With something chosen and not saved, the `access` tab is called "Acceso sin guardar": point at it
  with `rol=tab nombre=@datasets.access.tab parcial=si`, and at the mark, with
  `rol=tab nombre=@datasets.access.flags.unsaved parcial=si`.
