# Datasets y editor SQL

Un dataset es una consulta con nombre sobre una conexión: se escribe en el editor, se ejecuta, se
guarda como borrador o como versión y se publica.

## Qué incluye

- `lista`: los datasets del espacio, por carpeta.
- `crear`: nombre, carpeta y conexión.
- `editor-ejecutar`: escribir la consulta y ver sus filas.
- `versiones`: guardar borrador, guardar versión y publicarla.
- `pestanas`: parámetros, columnas, caché, ejecuciones, versiones y datos. En `columnas`, una de moneda puede elegir la suya y una de número, su unidad.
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

## Trampas

- El botón de ejecutar y el de ejecutar en segundo plano empiezan igual: sin `parcial=si`.
- `@datasets.actions.saveVersion` es un botón de la cabecera y otro dentro del formulario: el segundo se
  señala con `dentro-rol=form dentro-nombre=@datasets.saveVersion.title`.
- En el editor, Tab sangra el texto; para salir con el teclado, Escape y luego Tab.
- Si el espacio no tiene conexiones, no se puede crear un dataset.
