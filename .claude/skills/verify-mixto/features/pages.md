# Pages

A page is created and edited from the screen, published, and once published it is opened: each of its
widgets is drawn or says what state it is in.

## What it covers

- `list`: the workspace's pages, with search by name, folder and state.
- `create`: name, address and folder; it starts empty and unpublished. Beside it, the page with sample
  data (`@home.sample.action`), until the workspace has it.
- `manage`: from the list, each page's menu changes its name and folder (the address does not change),
  duplicates it (the copy starts unpublished) or deletes it asking for confirmation. What was deleted
  stays under "Borradas", below the list, and is restored.
- `data`: the list of data beside the drawn page (region `@pages.data.label`): the measures of the
  model and each table with its columns. Touching one starts a chart (over the page it asks which one)
  or, with a chart chosen, goes into it; dragging it onto the page, a chart or one of its places does
  the same. What the chosen chart shows is the line over the page (`@pages.strip.label`): its type, its
  places and `@pages.strip.look`. Nothing of this is saved until `@pages.editor.save`.
- `start`: an empty page shows up to six charts already drawn with the data beside it (region
  `@pages.starting.label`). A click on one, or its button, leaves it in the page; undo brings them all
  back. A source that charges for each reading is not read for them: those say
  `@pages.starting.unread`.
- `editor`: the gallery (`@pages.strip.newChart`) and the versions open beside the drawn page; adding a
  widget from the gallery saves and brings it into view. In the `@pages.editor.viewDocument` tab, the
  document with live review and suggestions. Save and publish. If there are published models,
  `@pages.gallery.source` offers them next to the datasets: in each slot you choose metrics and cuts.
  In `@pages.side.formulas`, the calculated fields of each widget that reads a dataset are written with
  the formula editor; "Aplicar" leaves them in the document and "Guardar" saves them. The new field
  does not go into the widget's slots on its own.
- `arrange`: in `editor`, the chosen widget has `@pages.arrange.move` and `@pages.arrange.resize`:
  dragged, or pushed with the arrows; what it lands on goes below, undo takes back one step or one
  drag, and it stays so after saving (`apps/web/e2e/editor-arrange.spec.ts`).
- `view`: open a published page.
- `states`: each widget says whether it is loading, without data, with an error, without permission or
  out of date.
- `access`: whoever cannot see it receives nothing from it.
- `use`: how much each published page is used, for whoever builds them: which ones nobody opened in the
  chosen time, and what to do with them (ADR 0401).
- `delivery`: the widgets receive their data from the source, also for whoever is only a viewer, and are
  drawn in parts: each one as soon as its own arrives.
- `controls`: a control chooses the value of a variable, an indicator chooses it with one tap (cross
  selection) and opens another page with those values (navigation with context); over there the active
  filters remove it. The back button returns to the previous view.
- `content`: text (paragraphs, headings, lists and values from the data) is seen as letters even if it
  carries HTML or Markdown; the section draws its children; tabs change with the arrows, Home and End,
  and the open one stays in the address if its event writes a variable.
- `variables`: the address carries the value of each variable of the page; opening it reproduces the
  view, a value that is no good goes back to the page's one and it is said, and "Volver a los valores de
  la página" restores them and stops remembering what the person chose. The back button returns to the
  previous value.
- `tables`: the table sorts by the header, searches, filters by column, selects rows, hides columns,
  moves to the next section and, on a phone, goes in cards with its "sort by" list; the ranking list
  shows the first ones and says how many are not shown.
- `composition`: the donut, the treemap, the 100% bars, the scatter and the heat map are drawn and say
  underneath what they do not draw (rows without a value, what goes over the cap). The scatter also says
  which dots go out of the usual, with their name and by how much, and choosing one filters the page.
  The bridge says how a figure got to be another one, cause by cause: a cause opens in its place, and
  what does not fit is gathered in a row that opens too.

## How to get there

- Side menu, `@nav.pages`: `screen:/w/[slug]/pages`.
- From the list, `@pages.list.new`, and from the home page the step to create a page:
  `screen:/w/[slug]/pages/new`.
- From the list, `@pages.list.edit`, or `@viewer.edit` on the published page:
  `screen:/w/[slug]/pages/[pageId]`.
- In the list, each page's `@pages.list.more` button, with `@pages.list.rename` and
  `@pages.list.duplicate` and `@pages.list.delete`. What was deleted, with `@pages.list.restore` in
  `@pages.list.deletedTitle`.
- From the list, `@pages.list.usage`: `screen:/w/[slug]/usage`. Only for whoever can edit pages.
- By its address, `screen:/w/[slug]/p/[page]` (the last part is the short address), and from the name
  in the list if it is published.

## How to drive it

- **Build and publish a page**, with a published dataset (recipe in [datasets](datasets.md)). In a
  single batch, because what is typed does not survive into the next one:
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/pages + clic rol=link nombre=@pages.list.new + llenar etiqueta=@pages.new.name "valor=Resumen de ventas" + clic rol=button nombre=@pages.new.create + clic rol=button nombre=@pages.strip.newChart + clic rol=button "nombre=@pages.gallery.add{name=Barras}" + elegir rol=combobox nombre=@pages.gallery.dataset "opcion=<dataset>" + clic rol=button nombre=@pages.gallery.confirm + ver "texto=@pages.editor.savedState{number=2}" + clic rol=button nombre=@pages.editor.publish + ver texto=@pages.editor.published + clic rol=link nombre=@pages.editor.open + ver rol=heading "nombre=Resumen de ventas"`
  Second view: `V base "select number from page_version order by number"` gives 1 and 2.
  Confirm stays disabled if the dataset does not say which column to add up (a whole number with
  nothing declared, ADR 0326): choose it first in the list named `<slot>: @pages.gallery.addField`.
- **A chart from the data**, on the editor of a page, with a published dataset or model:
  `... + clic dentro-rol=region dentro-nombre=@pages.data.label rol=button nombre=<columna> + clic rol=button nombre=Barras + ver dentro-rol=region dentro-nombre=@pages.editor.previewLabel rol=region "nombre=<medida> por <corte>" + clic rol=button nombre=@pages.editor.save`
  A row in use has its place after its name (`<columna> Valores`): use `parcial=si`. To put something in
  one place, `clic rol=button "nombre=@pages.strip.addTo{slot=Valores}"` and then touch it in the list. To
  change one, touch it where it is (`@pages.strip.field{slot=Valores}{name=<columna>}`) and
  `@pages.strip.change`. On a phone the list opens with the button `@pages.data.label`.
- **A measure of the page**, with a published model: `clic dentro-rol=region
  dentro-nombre=@pages.data.label rol=button nombre=@pages.data.newMeasure` opens
  `rol=region nombre=@pages.measure.new` over the page. Touching the list writes in
  `@pages.measure.formula`; what is missing goes by hand. `@pages.measure.create` leaves it in the list.
  With `@pages.measure.scopes.model`, `@pages.measure.createAll` publishes a version of the model.
- **Put the page in order.** With a widget chosen and its settings open (`@pages.strip.look`),
  `elegir rol=combobox nombre=@pages.panel.place` with `Pestañas: Resumen` puts it in that tab, and with
  `@pages.panel.placePage` takes it out. What is added goes to the tab that is open. The tabs are named, added and
  moved in the settings of the tabs themselves. The bin of the bar over the page takes a widget out; of a filter, also what
  it filtered (ADR 0436).
- **Touch a row and the page is filtered by it** (ADR 0451). In the settings of a table, or of another
  widget that says what is touched, open the block its type names (`nombre="Al tocar una fila"`) and tick a
  widget. In the preview, touch a row: it stays marked and the ticked ones change; touching it again takes the
  filter away. It does the same over a model, and one that has no column for it says so.
- **A cut added to a table goes before its figures** (ADR 0452): with a table chosen, touch a name in the list of
  data. It is read before the first figure, and the options of the others stay with them.
- **Touch a figure and a chart draws it** (ADR 0423 and 0438). In the settings of a row of figures, open
  `@pages.panel.touch.title` and tick the chart. Touch another figure in the preview: the chart changes its values
  and its name. It is the same over a table and over a model. A chart that is cut by something a figure is not joined to
  cannot be ticked, and says the figure (`@pages.panel.touch.apart`).
- **Nothing to choose.** Without published data, adding a widget shows `@pages.dataLinks.newDataset` and
  `@pages.dataLinks.connect`, which open in another tab; on coming back to the editor the new data is
  in the list. With a model without cuts, the slot of a cut offers `@pages.dataLinks.addCuts`.
- **A widget that lost its column.** Publish its dataset without that column: the preview of the
  editor says which one is missing (`viewer.missingField`), `@pages.editor.toCheck` lists it with the
  name of the widget, and one click opens its settings. The published page says that a field is
  missing, not which.
- **Compare and sparkline**: with a dataset that has a date range parameter, when adding a widget that
  compares, `@pages.gallery.compare` comes up (preset to the previous period) and, on indicators,
  `@pages.gallery.trend`. Under each one go the options the type asks to be asked (checkboxes and
  lists, with the names the widget gives: "Decir con qué fechas se compara", "Qué variación es buena:
  <column>"). It compares only if the widget carries a measure. If it cannot, the figure
  comes out all the same and the widget says why (with too many rows,
  `@widgets.shared.compareFailures.too_much_data`). The
  compared widget also says against which dates (`@widgets.shared.comparedPeriod`) or, if the current
  period is not over, `@widgets.shared.comparedInProgress`. With `"until": "same_point"` next to
  `"against"` in `@pages.editor.viewDocument`, `@widgets.shared.comparedSamePoint`. To see it with more
  rows than fit, before `V arrancar`: `export QUERY_MAX_ROWS=100`.
- **A saved weekly series**. With a table titled `Serie`, a comparison against last year and
  no declared unit, use March 9, 16 and 23 of 2026 with 100 each and March 10, 17 and 24 of 2025
  with 50 each. The exact dates have no matches. Only the editor suggests Week.
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/pages/<id> + ver "texto=@pages.editor.weeklyHint{name=Serie}" + elegir rol=combobox "nombre=@pages.editor.comparisonUnit{name=Serie}" opcion=week + clic rol=button nombre=@pages.editor.save + ver texto=@pages.editor.saved parcial=si + recargar + ver rol=table + no-ver "texto=@pages.editor.weeklyHint{name=Serie}"`
  Each row now shows a 100% increase. Publish and check the same figures at the page address.
  With the week confirmed on the published dataset's range column, the same figures appear even
  without the page unit and the editor no longer offers the weekly hint (ADR 0335).
- **A widget over a model** (model recipe in [models](models.md)):
  `... + clic rol=button "nombre=@pages.gallery.add{name=Barras}" + elegir rol=combobox nombre=@pages.gallery.source opcion=<modelo> + elegir rol=combobox "nombre=Eje: Corte" opcion=<corte> + elegir rol=combobox "nombre=Valores: Métrica" "opcion=<métrica>" + clic rol=button nombre=@pages.gallery.confirm`
  With a published model, the data list is called `@pages.gallery.source`; without any,
  `@pages.gallery.dataset`, as in the recipe above. The gallery stays open after adding.
- To see widgets, before `V construir`: `export MIXTO_BUILD_TEST_WIDGETS=1` (without it their code
  does not go into the build), and before `V arrancar`: `export ENABLE_TEST_WIDGETS=1`. The test ones
  draw rows or fail to draw. Without both they do not exist.
- **Open.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/p/<dirección> + ver rol=heading nombre=<título> + captura nombre-de-archivo=pagina`
- **An unpublished one**, as a viewer: `V manejar --como <lector> abrir ruta=/w/espacio-de-prueba/p/<dirección> + ver rol=heading nombre=@states.notFoundTitle`
- **On a phone**, the same with `--telefono`.
- **How much they are used.** Open a published page (recipe above) and then
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/usage + ver rol=button "nombre=<título>: 1 vez" parcial=si + clic rol=button "nombre=<título>: 1 vez" parcial=si + ver rol=dialog nombre=<título>`
  On the first days there is no limit to choose: it is offered when the workspace has counted for that
  long. Second view: `V base "select p.name, o.ready_ms, o.opened_at from page_open o join page p on p.id = o.page_id order by 3"`.
- **In parts, as a viewer.** A page with two datasets, one slow (for example, a query with
  `pg_sleep(20)` on the made-up source), with a widget "Total del mes" over the fast one and another
  "Total de los lentos" over the slow one, both with the sum of `monto` (780 in the made-up source),
  and Beto as a viewer (recipe in [members](members.md)):
  `V manejar --como beto abrir ruta=/w/espacio-de-prueba/p/<dirección> + ver dentro-rol=region "dentro-nombre=Total del mes" rol=cell nombre=780 + ver dentro-rol=region "dentro-nombre=Total de los lentos" texto=@dataStates.loading.title + captura nombre-de-archivo=a-medias + ver dentro-rol=region "dentro-nombre=Total de los lentos" rol=cell nombre=780 plazo=30`
  Second view: `V base "select u.email, q.origin, count(*) from query_run q join \"user\" u on u.id = q.user_id group by 1, 2"`
  gives Beto's runs with origin `page`: one per dataset each time the page is opened.
- **Variables.** `V manejar --como ana abrir "ruta=/w/espacio-de-prueba/p/<dirección>?v.<nombre>=<valor>" + ver texto="<widget que solo se ve con ese valor>" + captura nombre-de-archivo=vista`,
  and the same full address (the one left in the bar) with `--como <lector>`. The button is
  `rol=button nombre=@viewer.variables.reset`. They are also changed with the controls (recipe below).
- **Variables through the data path, as a viewer.** A page with a variable `region` (`choice`, default
  `Norte`) and a test value widget "Ventas de la región" with the filter `region = {kind: variable}`
  over a dataset with the region and the amount (for example,
  `select case when id % 2 = 0 then 'Norte' else 'Sur' end as region, monto from pedidos_de_prueba`):
  `V manejar --como beto abrir "ruta=/w/espacio-de-prueba/p/<dirección>?v.region=Sur" + ver dentro-rol=region "dentro-nombre=Ventas de la región" rol=cell nombre=Sur + no-ver dentro-rol=region "dentro-nombre=Ventas de la región" rol=cell nombre=Norte + clic rol=button nombre=@viewer.variables.reset + ver dentro-rol=region "dentro-nombre=Ventas de la región" rol=cell nombre=Norte`
  and a value that does not match: `abrir "ruta=/w/espacio-de-prueba/p/<dirección>?v.region=" + ver "texto=@viewer.variables.rejected{names=Región}"`.
  Second view: `V base "select u.email, q.origin, count(*) from query_run q join \"user\" u on u.id = q.user_id group by 1, 2"`:
  one run with origin `page` for each time the view changed.

- **Tables.** On a page with a `table` widget:
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/p/<dirección> + ver rol=table + clic rol=button nombre=<columna> + ver rol=columnheader nombre=<columna> + captura nombre-de-archivo=tabla-ordenada`
  (the header says its order with `aria-sort`; a second click goes down and the third goes back to how
  it arrived). Hide a column: `clic rol=button nombre=@widgets.table.columns + clic rol=menuitemcheckbox nombre=<columna>`;
  the menu stays open to change another, and closes with `tecla tecla=Escape` or with a click
  outside. On a phone, with `--telefono`, the table goes in cards: `clic rol=button nombre=@widgets.table.sortBy parcial=si + clic rol=menuitemradio nombre=<columna>`.
  The ranking list is a list (`rol=listitem`) with one line per row.
  Search: `llenar etiqueta=@widgets.table.search "valor=<texto>"`. Filter:
  `clic rol=button nombre=@widgets.table.filters` and fill in the column's field
  (`@widgets.table.from{name=<columna>}`) or open its list (button with the column's name).
  Select: `marcar rol=checkbox nombre=@widgets.table.selectAll` and
  `clic rol=button nombre=@widgets.table.onlySelected`.
  That is the table with lines. The compact one, with which a table is born, has its tools as icons in
  the line of the title: to search, first `clic rol=button nombre=@widgets.table.search`. Its rows
  are touched by their name: `clic rol=button nombre=<nombre> parcial=si` opens what there is to know of
  that one (`ver texto=@widgets.table.facts.median`) or filters the page, as the panel says; another
  one closes it. By the change: `clic rol=button "nombre=@widgets.table.sortByChange{name=<columna>}"`.
  On a phone it is the same table and not cards. With a table of thousands of rows, `tecla tecla=End`
  on a name goes to the last one.

- **Composition and relationship.** The page of `e2e/composicion.ts` (the dataset of sales by zone,
  channel and store, and the five widgets), created through the API. None of them is
  drawn on canvas: all of it is in the page, and `leer` gives it. The donut is an image with its table,
  both with the same name; without its list it is a group, and each part a button. The treemap is a
  group with a button for each rectangle and for each title, and the 100 % bars a table.
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/p/<dirección> + ver rol=img nombre=@widgets.donut.label + ver dentro-rol=region "dentro-nombre=<título de la dona>" texto=Total + ver rol=group nombre=@widgets.treemap.label + ver rol=button "nombre=<horizontal> y <vertical>: 4 puntos" + captura nombre-de-archivo=composicion`.
  The scatter is one button that the keyboard goes over dot by dot (the arrows, and Enter to choose). A
  quadrant says its count beside its name, in its corner: `ver "texto=Estrellas 2"`, if the page names
  the top right one that way. With fewer than 30 dots it does not mark what is usual, and it says so.
  With `--telefono`, each one full width. A color is
  not seen in `leer`: `composicion.spec.ts` reads the pixels of each part (`e2e/painted-parts.ts`).

- **A filter from the gallery.** With an indicator already on the page:
  `... + clic rol=button "nombre=@pages.gallery.add{name=Selector}" + elegir rol=combobox nombre=@pages.gallery.dataset "opcion=<dataset>" + elegir rol=combobox "nombre=Valor de cada opción: Columna" opcion=<column> + clic rol=button nombre=@pages.gallery.confirm`.
  Choosing the control, `@pages.filters.title` in its panel says how many pieces it filters and lets them
  be ticked and unticked, and `@pages.filters.start.title`, what it starts with: it is chosen in the
  control itself and kept with `@pages.filters.start.withThis`. A date range asks `@pages.gallery.filterDataset` and `@pages.gallery.filterColumn`.
  Those that filter nothing are named together at the top (`@pages.filters.idle`).
- **Controls, from summary to detail, as a viewer.** The two pages of `e2e/controles.ts` (the dataset of
  four stores in two regions, the variables `region` and `metrica`, and in the summary a segmented
  control, a row of indicators and a card that opens the detail), with the dataset created through the
  screen and the pages through the API:
  `V manejar --como beto abrir ruta=/w/espacio-de-prueba/p/<resumen> + clic rol=radio nombre=Sur + ver dentro-rol=region "dentro-nombre=<título de la tarjeta>" rol=button "nombre=250 (mirar venta)" + clic dentro-rol=region "dentro-nombre=<título de la fila>" rol=button nombre=Tickets + ver rol=button "nombre=21 (mirar tickets)" + clic rol=button "nombre=21 (mirar tickets)" + ver dentro-rol=region "dentro-nombre=<título del detalle>" rol=cell nombre=Bahía`
  and on the detail `clic rol=button "nombre=@widgets.controls.active.remove{name=Región}" + ver texto=@widgets.controls.active.empty`.
  Second view: `recargar`, or `V base` with the runs with origin `page`.
- **Content and structure, as a viewer.** The page of `e2e/contenido.ts` (a text with attempts to
  smuggle in code, a section with a text inside and tabs `Resumen`, `Detalle` and `Notas` that write the
  variable `vista`), published through the API:
  `V manejar --como beto abrir ruta=/w/espacio-de-prueba/p/contenido-y-estructura + ver dentro-rol=region dentro-nombre=Nota texto=<script> + clic rol=tab nombre=Resumen + tecla tecla=ArrowRight + ver rol=tab nombre=Detalle`
  and the address ends up with `v.vista=detalle`. That nothing runs (no dialog, no content policy
  violation) is checked by the walk `contenido.spec.ts`.

## Pitfalls

- An opening is noted when the data of the page arrive, or on leaving. Opening it again within a minute
  is not another one, and neither is the editor: wait, or use another person.
- In the editor, widgets off screen do not load until you get close: a `ver` of their content needs
  `tecla tecla=End` first.
- The verification instance has a cap of 20 rows per query: with a longer dataset, the widgets say
  `@viewer.dataErrors.too_much_data`.
- `abrir` waits up to 15 s for the data request to end (`AVISO sigue en camino`): to see the page half
  drawn, the slow dataset has to take longer than that. With a faster one, everything has already
  arrived when the first `ver` runs.
- With variables, what is seen changing on the screen is which widgets appear (`visibleWhen`) and the
  data of the ones that use them; what is requested again is counted by `visor-variables.spec.ts`.
- A page with test widgets is neither published nor drawn without `ENABLE_TEST_WIDGETS=1`, nor with it
  if the build was made without `MIXTO_BUILD_TEST_WIDGETS=1`.
- `manejar` has no step for the browser's back button (`tecla tecla=Alt+ArrowLeft` does not navigate):
  the walk `controles.spec.ts` checks it.
