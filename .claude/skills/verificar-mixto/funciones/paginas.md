# Páginas

Una página se crea y se edita desde la pantalla, se publica, y publicada se abre: cada uno de sus
widgets se dibuja o dice en qué estado está.

## Qué incluye

- `lista`: las páginas del espacio, con búsqueda por nombre, carpeta y estado.
- `crear`: nombre, dirección y carpeta; nace vacía y sin publicar.
- `administrar`: desde la lista, el menú de cada página cambia su nombre y carpeta (la dirección no
  cambia), la duplica (la copia nace sin publicar) o la borra pidiendo confirmar. Lo borrado queda en
  «Borradas», bajo la lista, y se restaura.
- `editor`: la galería de widgets y las versiones junto a la página dibujada (la versión guardada);
  agregar un widget guarda y lo lleva a la vista. En la pestaña `@pages.editor.viewDocument`, el
  documento con revisión en vivo y sugerencias. Guardar y publicar. Si hay modelos publicados,
  `@pages.gallery.source` los ofrece junto a los datasets: en cada ranura se eligen métricas y
  cortes. En `@pages.side.formulas`, los campos calculados de cada widget que lee un dataset se
  escriben con el editor de fórmulas; «Aplicar» los deja en el documento y «Guardar» los guarda. El
  campo nuevo no entra solo a las ranuras del widget.
- `ver`: abrir una página publicada.
- `estados`: cada widget dice si está cargando, sin datos, con error, sin permiso o atrasado.
- `acceso`: quien no puede verla no recibe nada de ella.
- `datos`: los widgets reciben sus datos de la fuente, también quien solo es lector, y se dibujan
  por partes: cada uno apenas llega el suyo.
- `controles`: un control elige el valor de una variable, un indicador la elige con un toque
  (selección cruzada) y abre otra página con esos valores (navegación con contexto); allá los
  filtros activos la quitan. El botón de atrás vuelve a la vista anterior.
- `contenido`: el texto (párrafos, títulos, listas y valores de los datos) se ve como letras aunque
  traiga HTML o Markdown; la sección dibuja sus hijos; las pestañas cambian con las flechas, Inicio
  y Fin, y la abierta queda en la dirección si su evento escribe una variable.
- `variables`: la dirección lleva el valor de cada variable de la página; abrirla reproduce la
  vista, un valor que no sirve vuelve al de la página y se dice, y «Volver a los valores de la
  página» los repone y deja de recordar lo que la persona eligió. El botón de atrás vuelve al valor
  anterior.
- `tablas`: la tabla ordena por el encabezado, busca, filtra por columna, elige filas, esconde
  columnas, pasa de tramo y, en teléfono, va
  en tarjetas con su lista «ordenar por»; la lista de ranking muestra los primeros y dice cuántos
  no se muestran.
- `composición`: la dona, el árbol de rectángulos, las barras al 100 %, la dispersión y el mapa de
  calor se dibujan y dicen debajo lo que no dibujan (filas sin valor, lo que pasa del tope).

## Cómo se llega

- Menú lateral, `@nav.pages`: `pantalla:/w/[slug]/pages`.
- Desde la lista, `@pages.list.new`, y desde la portada el paso de crear una página:
  `pantalla:/w/[slug]/pages/new`.
- Desde la lista, `@pages.list.edit`, o `@viewer.edit` en la página publicada:
  `pantalla:/w/[slug]/pages/[pageId]`.
- En la lista, el botón `@pages.list.more` de cada página, con `@pages.list.rename` y
  `@pages.list.duplicate` y `@pages.list.delete`. Lo borrado, con `@pages.list.restore` en
  `@pages.list.deletedTitle`.
- Por su dirección, `pantalla:/w/[slug]/p/[page]` (la última parte es la dirección corta), y desde
  el nombre en la lista si está publicada.

## Cómo se maneja

- **Armar y publicar una página**, con un dataset publicado (receta en [datasets](datasets.md)). En
  una sola tanda, porque lo escrito no sobrevive a la siguiente:
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/pages + clic rol=link nombre=@pages.list.new + llenar etiqueta=@pages.new.name "valor=Resumen de ventas" + clic rol=button nombre=@pages.new.create + clic rol=button "nombre=@pages.gallery.add{name=Barras}" + elegir rol=combobox nombre=@pages.gallery.dataset "opcion=<dataset>" + clic rol=button nombre=@pages.gallery.confirm + ver "texto=@pages.editor.previewOf{number=2}" parcial=si + clic rol=button nombre=@pages.editor.publish + ver texto=@pages.editor.published + clic rol=link nombre=@pages.editor.open + ver rol=heading "nombre=Resumen de ventas"`
  Segunda vista: `V base "select number from page_version order by number"` da 1 y 2.
- **Comparar y minitendencia**: con un dataset que tenga un parámetro de rango de fechas, al
  agregar un widget que compara salen `@pages.gallery.compare` (viene en el período anterior) y, en
  los indicadores, `@pages.gallery.trend`. Debajo de cada uno van las opciones que el tipo pide
  preguntar (casillas y listas, con los nombres que da el widget: «Decir con qué fechas se compara»,
  «Qué variación es buena: <columna>»). Se compara solo si el widget lleva una medida y las filas
  caben en el tope de la instalación; si no, la cifra sale igual y dice que no se pudo comparar. El widget comparado dice además contra qué fechas
  (`@widgets.shared.comparedPeriod`) o, si el período actual no termina,
  `@widgets.shared.comparedInProgress`.
- **Un widget sobre un modelo** (receta del modelo en [modelos](modelos.md)):
  `... + clic rol=button "nombre=@pages.gallery.add{name=Barras}" + elegir rol=combobox nombre=@pages.gallery.source opcion=<modelo> + elegir rol=combobox "nombre=Eje: Corte" opcion=<corte> + elegir rol=combobox "nombre=Valores: Métrica" "opcion=<métrica>" + clic rol=button nombre=@pages.gallery.confirm`
  Con un modelo publicado, la lista de datos se llama `@pages.gallery.source`; sin ninguno,
  `@pages.gallery.dataset`, como en la receta de arriba.
- Para ver widgets, antes de `V construir`: `export MIXTO_BUILD_TEST_WIDGETS=1` (sin ella su código
  no entra en el armado), y antes de `V arrancar`: `export ENABLE_TEST_WIDGETS=1`. Los de prueba
  dibujan filas o fallan al dibujarse. Sin las dos no existen.
- **Abrir.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/p/<dirección> + ver rol=heading nombre=<título> + captura nombre-de-archivo=pagina`
- **Una sin publicar**, como lector: `V manejar --como <lector> abrir ruta=/w/espacio-de-prueba/p/<dirección> + ver rol=heading nombre=@states.notFoundTitle`
- **En teléfono**, la misma con `--telefono`.
- **Por partes, como lector.** Una página con dos datasets, uno lento (por ejemplo, una consulta con
  `pg_sleep(20)` en la fuente inventada), con un widget «Total del mes» sobre el rápido y otro «Total
  de los lentos» sobre el lento, los dos con la suma de `monto` (780 en la fuente inventada), y Beto
  de lector (receta en [miembros](miembros.md)):
  `V manejar --como beto abrir ruta=/w/espacio-de-prueba/p/<dirección> + ver dentro-rol=region "dentro-nombre=Total del mes" rol=cell nombre=780 + ver dentro-rol=region "dentro-nombre=Total de los lentos" texto=@dataStates.loading.title + captura nombre-de-archivo=a-medias + ver dentro-rol=region "dentro-nombre=Total de los lentos" rol=cell nombre=780 plazo=30`
  Segunda vista: `V base "select u.email, q.origin, count(*) from query_run q join \"user\" u on u.id = q.user_id group by 1, 2"`
  da las ejecuciones de Beto con origen `page`: una por dataset cada vez que abre la página.
- **Variables.** `V manejar --como ana abrir "ruta=/w/espacio-de-prueba/p/<dirección>?v.<nombre>=<valor>" + ver texto="<widget que solo se ve con ese valor>" + captura nombre-de-archivo=vista`,
  y la misma dirección completa (la que queda en la barra) con `--como <lector>`. El botón es
  `rol=button nombre=@viewer.variables.reset`. También se cambian con los controles (receta de
  abajo).
- **Variables por la ruta de datos, como lector.** Una página con una variable `region` (`choice`,
  por defecto `Norte`) y un widget de prueba de valor «Ventas de la región» con el filtro
  `region = {kind: variable}` sobre un dataset con la región y el monto (por ejemplo,
  `select case when id % 2 = 0 then 'Norte' else 'Sur' end as region, monto from pedidos_de_prueba`):
  `V manejar --como beto abrir "ruta=/w/espacio-de-prueba/p/<dirección>?v.region=Sur" + ver dentro-rol=region "dentro-nombre=Ventas de la región" rol=cell nombre=Sur + no-ver dentro-rol=region "dentro-nombre=Ventas de la región" rol=cell nombre=Norte + clic rol=button nombre=@viewer.variables.reset + ver dentro-rol=region "dentro-nombre=Ventas de la región" rol=cell nombre=Norte`
  y un valor que no calza: `abrir "ruta=/w/espacio-de-prueba/p/<dirección>?v.region=" + ver "texto=@viewer.variables.rejected{names=Región}"`.
  Segunda vista: `V base "select u.email, q.origin, count(*) from query_run q join \"user\" u on u.id = q.user_id group by 1, 2"`:
  una ejecución de origen `page` por cada vez que cambió la vista.

- **Tablas.** En una página con un widget `table`:
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/p/<dirección> + ver rol=table + clic rol=button nombre=<columna> + ver rol=columnheader nombre=<columna> + captura nombre-de-archivo=tabla-ordenada`
  (el encabezado dice su orden con `aria-sort`; un segundo clic baja y el tercero vuelve a como
  llegó). Esconder una columna: `clic rol=button nombre=@widgets.table.columns + clic rol=menuitemcheckbox nombre=<columna>`;
  el menú sigue abierto para cambiar otra, y se cierra con `tecla tecla=Escape` o con un clic
  afuera. En
  teléfono, con `--telefono`, la tabla va en tarjetas: `clic rol=button nombre=@widgets.table.sortBy parcial=si + clic rol=menuitemradio nombre=<columna>`.
  La lista de ranking es una lista (`rol=listitem`) con un renglón por fila.
  Buscar: `llenar etiqueta=@widgets.table.search "valor=<texto>"`. Filtrar:
  `clic rol=button nombre=@widgets.table.filters` y llenar el campo de la columna
  (`@widgets.table.from{name=<columna>}`) o abrir su lista (botón con el nombre de la columna).
  Elegir: `marcar rol=checkbox nombre=@widgets.table.selectAll` y
  `clic rol=button nombre=@widgets.table.onlySelected`.

- **Composición y relación.** La página de `e2e/composicion.ts` (el dataset de ventas por zona,
  canal y tienda, y los cinco widgets), creada por la API. Los gráficos van en lienzo: lo que se lee
  es la figura, el texto de la celda y la captura.
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/p/<dirección> + ver rol=figure nombre=@widgets.donut.label + ver dentro-rol=region "dentro-nombre=<título de la dona>" texto=@widgets.donut.total + ver rol=figure nombre=@widgets.treemap.label + ver rol=figure nombre=@widgets.scatter.label + captura nombre-de-archivo=composicion`.
  La cuenta de los cuadrantes va debajo de la dispersión: `ver "texto=Estrellas: 2 puntos"`, si la
  página nombra así el de arriba a la derecha (la clave tiene plural: se busca escrita). Con
  `--telefono`, cada uno a lo ancho. Que el árbol diga la parte del total y no el valor
  (`labels: "share"`) solo se ve en la captura: lo comprueba `composicion.spec.ts`, que anota lo
  que se pinta en el lienzo.

- **Controles, de resumen a detalle, como lector.** Las dos páginas de `e2e/controles.ts` (el
  dataset de cuatro tiendas en dos regiones, las variables `region` y `metrica`, y en el resumen un
  segmentado, una fila de indicadores y una tarjeta que abre el detalle), con el dataset creado por
  la pantalla y las páginas por la API:
  `V manejar --como beto abrir ruta=/w/espacio-de-prueba/p/<resumen> + clic rol=radio nombre=Sur + ver dentro-rol=region "dentro-nombre=<título de la tarjeta>" rol=button "nombre=250 (mirar venta)" + clic dentro-rol=region "dentro-nombre=<título de la fila>" rol=button nombre=Tickets + ver rol=button "nombre=21 (mirar tickets)" + clic rol=button "nombre=21 (mirar tickets)" + ver dentro-rol=region "dentro-nombre=<título del detalle>" rol=cell nombre=Bahía`
  y en el detalle `clic rol=button "nombre=@widgets.controls.active.remove{name=Región}" + ver texto=@widgets.controls.active.empty`.
  Segunda vista: `recargar`, o `V base` con las ejecuciones de origen `page`.
- **Contenido y estructura, como lector.** La página de `e2e/contenido.ts` (un texto con intentos
  de meter código, una sección con un texto adentro y pestañas `Resumen`, `Detalle` y `Notas` que
  escriben la variable `vista`), publicada por la API:
  `V manejar --como beto abrir ruta=/w/espacio-de-prueba/p/contenido-y-estructura + ver dentro-rol=region dentro-nombre=Nota texto=<script> + clic rol=tab nombre=Resumen + tecla tecla=ArrowRight + ver rol=tab nombre=Detalle`
  y la dirección queda con `v.vista=detalle`. Que nada corre (ni diálogo, ni violación de la
  política de contenido) lo comprueba el recorrido `contenido.spec.ts`.

## Trampas

- En el editor, los widgets fuera de la pantalla no cargan hasta acercarse: un `ver` de su contenido
  necesita antes `tecla tecla=End`.
- La instancia de verificación tiene un tope de 20 filas por consulta: con un dataset más largo, los
  widgets dicen `@viewer.dataErrors.too_much_data`.
- `abrir` espera hasta 15 s a que termine la petición de datos (`AVISO sigue en camino`): para ver
  la página a medio dibujar, el dataset lento tiene que tardar más que eso. Con uno más rápido, todo
  ya llegó cuando corre el primer `ver`.
- Con las variables, lo que se ve cambiar en la pantalla es qué widgets aparecen (`visibleWhen`) y
  los datos de los que las usan; qué se vuelve a pedir lo cuenta `visor-variables.spec.ts`.
- Una página con widgets de prueba no se publica ni se dibuja sin `ENABLE_TEST_WIDGETS=1`, ni con
  ella si el armado se hizo sin `MIXTO_BUILD_TEST_WIDGETS=1`.
- `manejar` no tiene un paso para el botón de atrás del navegador (`tecla tecla=Alt+ArrowLeft` no
  navega): lo comprueba el recorrido `controles.spec.ts`.
