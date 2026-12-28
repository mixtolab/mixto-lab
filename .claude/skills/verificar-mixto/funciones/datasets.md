# Datasets y editor SQL

Un dataset es una consulta con nombre sobre una conexión: se escribe en el editor, se ejecuta, se
guarda como borrador o como versión y se publica.

## Qué incluye

- `lista`: los datasets del espacio, por carpeta.
- `crear`: nombre, carpeta y conexión.
- `editor-ejecutar`: escribir la consulta y ver sus filas.
- `versiones`: guardar borrador, guardar versión y publicarla.
- `pestanas`: parámetros, columnas, caché, ejecuciones, versiones y datos. En `columnas`, una de moneda puede elegir la suya y una de número, su unidad.
- `acceso`: quien administra el acceso a datos marca cada columna como normal, sensible u oculta
  (ADR 0273). La pestaña `@datasets.access.tab` solo la ve quien tiene ese permiso. Lo elegido sin
  guardar sigue ahí al cambiar de pestaña o ejecutar, y lo dicen la pestaña y la cabecera
  (`@datasets.header.accessUnsaved`).
- `rango-columna`: en un parámetro de rango de fechas, elegir la columna del resultado con la fecha
  que filtra (ADR 0176). Ofrece solo las fechas del último resultado medido.

## Cómo se llega

- Menú lateral, `@nav.datasets`: `pantalla:/w/[slug]/datasets`.
- Desde la lista, el botón de dataset nuevo: `pantalla:/w/[slug]/datasets/new`.
- Desde la lista, el nombre de un dataset: `pantalla:/w/[slug]/datasets/[datasetId]`.

## Cómo se maneja

Antes: la conexión «Ventas de prueba» de [conexiones](conexiones.md), sobre `V fuente`.

- **Buscar en la lista.** No hay botón: filtra al escribir y la dirección lleva lo buscado.
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/datasets + llenar etiqueta=@datasets.list.searchLabel valor=Pedidos + ver rol=link "nombre=Pedidos del mes"`

- **Crear.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/datasets + clic rol=link nombre=@datasets.list.new + llenar etiqueta=@datasets.new.name "valor=Pedidos del mes" + clic rol=button nombre=@datasets.new.create + ver rol=heading "nombre=Pedidos del mes"`
- **Escribir, ejecutar, guardar versión y publicar.** En una sola tanda, porque lo escrito no
  sobrevive a la siguiente:
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/datasets + clic rol=link "nombre=Pedidos del mes" parcial=si + llenar rol=textbox nombre=@datasets.editor.label "valor=select id, nombre, monto from pedidos_de_prueba order by id" + clic rol=button nombre=@datasets.run.button + ver "texto=Cliente inventado 1" + clic rol=button nombre=@datasets.actions.saveVersion + llenar dentro-rol=form dentro-nombre=@datasets.saveVersion.title etiqueta=@datasets.saveVersion.note "valor=Primera versión" + marcar dentro-rol=form dentro-nombre=@datasets.saveVersion.title etiqueta=@datasets.saveVersion.publish + clic dentro-rol=form dentro-nombre=@datasets.saveVersion.title rol=button nombre=@datasets.saveVersion.confirm + ver "texto=@datasets.header.published{number=1}" parcial=si + recargar + ver "texto=@datasets.header.published{number=1}" parcial=si`
  Se ven las filas, y la versión publicada sigue ahí al recargar.
- **Segunda vista.** `V base "select number from dataset_version"` da la versión 1.
- **La columna de un rango.** Sobre un dataset creado, en una tanda:
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/datasets + clic rol=link "nombre=Pedidos del mes" parcial=si + llenar rol=textbox nombre=@datasets.editor.label "valor=select date '2031-03-01' + id as fecha_compra, date '2031-03-01' + id / 3 as fecha_alta, monto from pedidos_de_prueba where date '2031-03-01' + id between {{periodo.from}} and {{periodo.to}} order by id" + clic rol=tab nombre=@datasets.tabs.parameters + clic rol=button "nombre=@datasets.parameters.declare{name=periodo}" + elegir etiqueta=@datasets.parameters.type opcion=date_range + elegir etiqueta=@datasets.parameters.default opcion=fixed + llenar etiqueta=@datasets.parameters.from valor=2031-03-01 + llenar etiqueta=@datasets.parameters.to valor=2031-03-31 + clic rol=tab nombre=@datasets.tabs.results + clic rol=button nombre=@datasets.run.button + ver texto=fecha_alta parcial=si plazo=30 + clic rol=tab nombre=@datasets.tabs.parameters + elegir etiqueta=@datasets.parameters.rangeColumn opcion=fecha_compra + captura nombre-de-archivo=columna-del-rango`
  La lista ofrece `fecha_compra` y `fecha_alta`, no `monto`. Segunda vista, tras guardar la
  versión: `V base "select definition->'parameters'->0->>'column' from dataset_version"` da
  `fecha_compra`.
- **Marcar una columna como sensible.** Antes: «Pedidos del mes» publicado y Beto invitado como
  `@roles.editor` ([miembros](miembros.md)). Si es la primera protección de la conexión, guardar
  pide confirmar:
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/datasets + clic rol=link "nombre=Pedidos del mes" parcial=si + clic rol=tab nombre=@datasets.access.tab + ver rol=heading nombre=@datasets.access.title + elegir "etiqueta=@datasets.access.classFor{column=nombre}" opcion=@datasets.access.classes.sensitive + clic rol=button nombre=@datasets.access.save + ver rol=alertdialog nombre=@datasets.access.confirm.title + clic rol=button nombre=@datasets.access.confirm.save + ver texto=@datasets.access.saved + recargar + clic rol=tab nombre=@datasets.access.tab + ver "texto=@datasets.access.governed{connection=Ventas de prueba}"`
  Segunda vista, lo guardado: `V base "select column_name, class from dataset_column_class"` da
  `nombre` con `sensitive`. Segunda vista, otra persona: Beto no ve la pestaña y recibe la columna
  protegida en todas sus filas:
  `V manejar --como beto abrir ruta=/w/espacio-de-prueba/datasets + clic rol=link "nombre=Pedidos del mes" parcial=si + no-ver rol=tab nombre=@datasets.access.tab + elegir etiqueta=@datasets.run.source opcion=@datasets.run.sources.published + clic rol=button nombre=@datasets.run.button + ver texto=120 + no-ver "texto=Cliente inventado 1"`
- **Elegir sin guardar y salir de la pestaña.** Lo elegido sigue ahí y se ve desde las demás:
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/datasets + clic rol=link "nombre=Pedidos del mes" parcial=si + clic rol=tab nombre=@datasets.access.tab + ver rol=heading nombre=@datasets.access.title + elegir "etiqueta=@datasets.access.classFor{column=monto}" opcion=@datasets.access.classes.hidden + clic rol=tab nombre=@datasets.tabs.columns + ver rol=tab nombre=@datasets.access.flags.unsaved parcial=si + ver texto=@datasets.header.accessUnsaved + clic rol=button nombre=@datasets.run.button + ver "texto=Cliente inventado 1" + ver texto=@datasets.header.accessUnsaved + clic rol=tab nombre=@datasets.access.tab parcial=si + ver texto=@datasets.access.flags.unsaved dentro-rol=listitem dentro-texto=monto + clic rol=button nombre=@datasets.access.discard + no-ver texto=@datasets.header.accessUnsaved`
  Segunda vista: `V base "select count(*) from dataset_column_class where column_name = 'monto'"`
  da 0, porque nada de eso guardó.
- **Desmarcarla.** Sin aviso, porque no agrega ninguna protección:
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/datasets + clic rol=link "nombre=Pedidos del mes" parcial=si + clic rol=tab nombre=@datasets.access.tab + ver rol=heading nombre=@datasets.access.title + elegir "etiqueta=@datasets.access.classFor{column=nombre}" opcion=@datasets.access.classes.normal + clic rol=button nombre=@datasets.access.save + ver texto=@datasets.access.saved + no-ver "texto=@datasets.access.governed{connection=Ventas de prueba}"`
  Beto, con la misma tanda de antes, vuelve a ver «Cliente inventado 1». La
  [auditoría](auditoria.md) muestra cada cambio como `@settings.audit.actions.data_access_policy_set`.

## Trampas

- El botón de ejecutar y el de ejecutar en segundo plano empiezan igual: sin `parcial=si`.
- `@datasets.actions.saveVersion` es un botón de la cabecera y otro dentro del formulario: el segundo se
  señala con `dentro-rol=form dentro-nombre=@datasets.saveVersion.title`.
- En el editor, Tab sangra el texto; para salir con el teclado, Escape y luego Tab.
- Si el espacio no tiene conexiones, no se puede crear un dataset.
- En `acceso`, una columna oculta tampoco le llega a quien la marcó: Ana deja de verla al ejecutar
  la versión publicada. Con una columna protegida, Beto ya no puede ejecutar su borrador sobre esa
  conexión, solo la versión publicada.
- `@datasets.access.changes` y los demás textos con cuenta no se pueden pedir por su clave: se
  comprueba el paso que sigue (el aviso o `@datasets.access.saved`).
- Con algo elegido sin guardar, la pestaña de `acceso` se llama «Acceso sin guardar»: se señala
  con `rol=tab nombre=@datasets.access.tab parcial=si`, y la marca, con
  `rol=tab nombre=@datasets.access.flags.unsaved parcial=si`.
