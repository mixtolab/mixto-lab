# 0029. Editor de datasets y sus rutas

Fecha: 2026-11-18. Estado: propuesta del constructor, revisada el mismo día por otra sesión con
el modelo revisor del plan (ver «Revisión» al final). Tarea 13 de F1. Lo marcado como propuesta
no estaba pedido.

Lo pedido: el editor de datasets (código, autocompletado, parámetros, tabla de resultados,
pestañas). Queda terminada cuando el recorrido de extremo a extremo pasa en la prueba de flujo.
Si el motor de consultas (tarea 9) no está en `main`, la ejecución queda detrás de su ruta y se
suma después.

## Decisión

- **Editor de código: CodeMirror 6** (`@codemirror/view`, `state`, `commands`, `language`,
  `autocomplete` y `lang-sql`, más `@lezer/highlight`). Es un componente de cliente que se crea
  una vez al montar. Los colores salen de las variables del tema (`--mx-*`), igual que el resto
  de la interfaz: la regla de colores de `ui-rules.test.ts` pasa sin excepciones. Se elige
  porque funciona con teclado y lector de pantalla (`role=textbox`, `aria-multiline`), pesa poco
  frente a otras opciones y deja reemplazar el autocompletado por completo.
- **Autocompletado como función pura** (`lib/sql-autocomplete.ts`). Recibe texto, posición y lo
  que el dataset declara, y devuelve qué ofrecer. Dentro de `{{ }}` ofrece los parámetros
  declarados y las variables del contexto (`user`, `workspace`, `now`) y completa el cierre; en
  el resto del código, las columnas del último resultado medido y las palabras de SQL comunes.
  No ofrece nada dentro de un texto entre comillas ni de un comentario. CodeMirror solo pinta
  el resultado, así que se prueba sin navegador. Por ahora no ofrece tablas ni columnas de la
  fuente: eso necesita el catálogo del conector y llega con las tareas que lo exponen.
- **Parámetros declarados desde la consulta** (`lib/parameter-form.ts`). La consulta nombra
  `{{nombre}}`; lo que aún no se declara se ofrece como un botón «Declarar nombre». Un parámetro
  nuevo nace válido para cada uno de los siete tipos, y cambiar de tipo conserva nombre,
  etiqueta y si es obligatorio. El panel valida con el mismo `checkDatasetDefinition` que el
  servicio, y no deja guardar un borrador con errores (el servidor lo rechazaría igual).
- **Tabla de resultados con filas virtualizadas** (`lib/virtual-rows.ts`). Es una `<table>` real
  (encabezado fijo, `th scope=col`, `aria-rowcount`) que solo dibuja las filas visibles más un
  margen, con una fila de relleno arriba y otra abajo para conservar el alto. Con 5 000 filas
  salen unas 20. Los valores se muestran como llegan, en la forma común de su tipo: no se
  cambia zona horaria ni formato de número (`lib/grid-cells.ts`).
- **Rutas JSON bajo `/api/w/[slug]/`** (`datasets`, `datasets/[id]`, `draft`, `versions`,
  `versions/[id]`, `.../publish`, `.../restore`, `compare`, `usages`, `dataset-connections`).
  Cada ruta son unas pocas líneas: arma quién pide (`apiContext`), valida el cuerpo y la
  dirección con el esquema de `lib/dataset-api.ts`, llama a la operación (`server/dataset-api.ts`,
  que se prueba con la base) y responde pasando por el esquema de salida. Un cuerpo vacío en las
  rutas que lo permiten vale `{}`; uno de más de 1 MB se rechaza. A quien no es miembro se le
  responde 404, como en las pantallas. Todo error sale con su código estable y su motivo
  (`details.reason`); la interfaz reacciona al motivo, nunca al texto del servidor. El navegador
  habla con ellas por `lib/dataset-client.ts`, que devuelve los fallos como valores.
- **Un borrador, un dueño, y el editor lo respeta.** Abrir el editor asegura el borrador de
  quien lo abre. Guardar manda la revisión que la pantalla tiene; si otra pestaña de la misma
  persona guardó antes, el servidor responde `stale_draft` y la pantalla ofrece cargar de nuevo
  en vez de pisar. Llevar una versión al borrador con cambios sin guardar pide confirmar.
- **Aviso antes de publicar encima.** Si lo publicado no es la versión de la que partió el
  borrador (`publishedChanged`), al guardar una versión con «Publicarla ahora» un aviso explica
  que publicar lo reemplaza. Publicar no se bloquea: es decisión de quien edita.
- **Ejecutar usa la ruta del motor** (`POST /api/w/[slug]/queries/run`, tarea 9) con
  `{datasetId, source: "draft" | "published", params}`. Para ejecutar el borrador, el editor lo
  guarda antes (el motor lo lee del servidor). Los valores se arman por tipo (`buildRunParams`),
  en la forma que lee el analizador del motor (ADR 0030): un rango va como
  `{kind: "fixed", from, to}`, una lista como arreglo; lo vacío queda fuera y el motor usa el
  valor por defecto. Lo que la persona escribió y no se puede leer (un rango a medias, una lista
  de números con algo que no lo es) no se descarta en silencio: se nombra y no se ejecuta. Mientras la ruta no exista (404 o 501) la pantalla lo dice como «todavía
  no se pueden ejecutar consultas» y no como un error. Al terminar, las columnas del resultado
  pasan a la definición del borrador. Las pestañas Caché y Ejecuciones muestran la última
  respuesta (origen, antigüedad, duración) y las ejecuciones de la sesión; el historial
  persistente es del motor.
- **Textos en dos idiomas, tipados.** Todo texto visible sale de `datasets.*` en `es.json` y
  `en.json`; las claves de los errores del cliente son una lista cerrada (`ERROR_KEYS`) y una
  prueba exige que existan en los dos idiomas.
- **Acceso.** La sección «Datasets» aparece para quien tiene `query.edit`
  (`NAV_SECTIONS` pide un permiso de objeto, así que `buildNav` pasó a preguntar `Permission` y
  `access.allowed` arma el recurso según el permiso).

## Propuestas que no estaban pedidas

- Autocompletado con las columnas medidas y las palabras de SQL, y el botón «Declarar» para los
  parámetros que la consulta usa y no declara.
- Atajo `Ctrl/Cmd+S` para guardar el borrador y aviso del navegador al salir con cambios sin
  guardar. No hay guardado automático: se deja para cuando se mida cuánto cuesta una revisión.
- La pestaña «Datos» (nombre, descripción, carpeta y conexión) dentro del editor y la lista con
  búsqueda por texto y por carpeta.
- `lib/dataset-api.ts` como lugar único de las formas de entrada y salida, que leen el servidor
  y el editor.
- `inputClass` pasó a `components/forms/classes.ts`: un archivo de cliente no puede exportar
  constantes que se lean desde el servidor, y la lista de datasets las necesita. De paso queda
  corregida la pantalla de auditoría, que importaba la constante del archivo de cliente.

## Queda abierto

- La forma exacta de los valores de `params` en `queries/run` es la que manda el editor
  (arriba); si el motor pide otra, se cambia en `buildRunParams`, que es una función pura.
- Catálogo de tablas y columnas de la fuente para el autocompletado (necesita el contrato del
  conector extendido).
- El registro de conectores de la app (`server/connectors.ts`) empieza vacío: la tarea de
  conexiones (6) lo llena. Mientras tanto, una conexión se muestra como no instalada y
  guardar versiones anota el conector sin su versión.
- Usos del dataset (`usages`) desde páginas y alertas: la ruta existe y devuelve vacío hasta
  que F2 registre su proveedor.
- La prueba de flujo ejecuta todo menos la consulta: el motor no está en esta rama ni hay un
  conector instalado en la salida de producción, y el recorrido lo comprueba (el aviso de
  «todavía no se pueden ejecutar consultas»). Cuando la tarea 9 entre, se suma el paso de
  ejecutar y ver filas.

## Revisión (2026-11-18)

Otra sesión revisó el commit de la tarea en frío, contra las reglas del repo, este ADR y lo que
hará el motor de consultas (ADR 0022 a 0025 y el analizador del ADR 0030, que está en su propia
rama). El revisor automático del repo no dejó hallazgos: no revisa borradores. Lo que cambió:

**Contrato con el motor**

- Un rango de fechas se mandaba como `{from, to}` y el motor solo lee `{kind: "fixed", from, to}`:
  toda ejecución con un rango habría fallado. Corregido en `buildRunParams`.
- El autocompletado ofrecía `{{user}}` y `{{workspace}}`, que para el motor son un error. Ahora
  ofrece las variables completas (`user.email`, `user.groups`, `workspace.timezone`, `now`) y,
  después del punto, sus partes.
- Las columnas de un resultado se leían con el esquema de la definición del dataset (nombre de 1
  a 300 caracteres, sin datos de más), pero el contrato del conector deja que un nombre venga
  vacío o repetido y trae más datos por columna. Un resultado así se rechazaba entero. Ahora se
  acepta y se muestra por posición; a la definición del dataset solo pasan las columnas que
  caben en ella (`measuredColumns`), para no dejar un borrador que después no se pueda guardar.
- Los motivos con que el motor rechaza (`invalid_template`, `invalid_parameters`,
  `too_many_values`) tienen su texto en los dos idiomas.

**Fallas del editor**

- Guardar dos veces seguidas (el atajo apretado dos veces, o ejecutar mientras se guarda) mandaba
  dos guardados con la misma revisión, y el segundo volvía como «el borrador cambió en otra
  pestaña». Ahora hay un solo guardado en camino a la vez y una acción no parte sobre otra.
- La selección del texto tenía el mismo color que la línea activa y no se veía.
- La tecla Tab sangra dentro del editor, así que con teclado no se podía salir sin saber el
  truco. Hay una ayuda visible, enlazada al campo: Esc y luego Tab.
- Lo que rechaza el esquema de un parámetro (un nombre con mayúsculas, una fecha fija sin fecha,
  una opción sin opciones) solo daba el aviso general. Ahora se dice junto al parámetro
  (`definitionProblems`). De paso, un problema del parámetro 10 ya no aparece también en el 1.
- Un nombre de columna repetido rompía las llaves de la tabla de resultados, de la pestaña
  Columnas y de la comparación. Ahora van por posición.
- La comparación mostraba las claves guardadas (`default`, `integer`) en vez de textos de los
  dos idiomas.
- La tabla de resultados dice cuando el resultado se cortó en el tope de filas.
- Un campo numérico con algo que no se pudo leer (por ejemplo, coma decimal) se marca como
  inválido en vez de quedar vacío por dentro sin avisar.
- Dos textos nombraban tareas del plan («llega con la tarea siguiente»): un texto de la
  pantalla no habla del plan de construcción.

**La tarea 12 ya revisada**

La rama de esta tarea partió de la tarea 12 antes de su revisión. Se le sumó la 12 revisada
(ADR 0028, «Cambios de la revisión») y se hizo lo que esa revisión dejó para el editor:

- La comparación trae ahora si las columnas cambiaron de orden. La ruta de comparar respondía
  con una falla interna, porque su esquema de salida no conocía ese dato. Ahora lo entrega y la
  pantalla lo dice. La ruta arma su respuesta campo por campo, para que un dato nuevo del
  servicio no compile hasta decidir si sale.
- Antes de publicar desde el borrador se avisa cuando lo publicado no es la versión de la que
  partió ese borrador (`publishedChanged`): publicar lo deja atrás, y puede ser de otra persona.
- La misma puesta al día la hizo en paralelo quien construyó la tarea, sobre la rama. Al juntar
  las dos quedó una sola: su forma del formulario (`defaultPublish`, aviso con `role="alert"`) y
  el texto de la revisión. El texto «se publicó otra versión desde que partió tu borrador» no
  se usó porque `publishedChanged` también es verdadero cuando la misma persona guarda una
  versión sin publicarla: ahí nadie publicó nada nuevo. Por lo mismo el aviso no va en el
  encabezado (saldría casi siempre) y se quitó la clave de idioma que nadie pintaba.

**Rutas**

- El tope del cuerpo se mide en bytes y se corta apenas se supera, sin leer el cuerpo entero.
- Las respuestas salen con `cache-control: no-store`.

**Propuestas de la revisión (no estaban pedidas)**

- Con cambios sin guardar, un enlace de la propia app pregunta antes de salir
  (`lib/leave-guard.ts`). El aviso del navegador solo cubre cerrar y recargar.
- El registro de conectores pasó a `server/connectors.ts`, con la misma función y la misma llave
  global que usa la tarea de conexiones (6). Así, al juntarse las dos ramas, el choque se ve y
  queda un solo registro; con dos, los datasets verían toda conexión como «sin conector».

**Queda abierto después de la revisión**

- **Choque con la tarea 6 (rutas de conexiones).** Las dos ramas crean `server/api.ts` con
  ayudas distintas (aquí `handleApi`, `readBody`, `respond`; allá `handle`, `readJson`, `json`) y
  las dos tocan `server/access.ts`, `lib/nav.ts` y `server/connectors.ts`. La que entre segunda a
  `main` tiene que dejar un solo juego de ayudas. El tope de cuerpo de allá (256 KB) no alcanza
  para un borrador: una consulta puede llegar a 100 000 caracteres.
- Borrar una conexión que tiene datasets responde `conflict` con `in_use` (tarea 12 revisada).
  La pantalla de conexiones es de la tarea 6 y no está en esta rama: quien junte las dos ramas
  le pone su texto a ese motivo.
- Al sumar la ejecución (tarea 9): mostrar la línea y la columna de cada problema de
  `invalid_template` y el parámetro de cada problema de `invalid_parameters`. Hoy el editor solo
  dice el motivo general.
- Ejecutar «la versión publicada» arma los valores con los parámetros del borrador. Si la
  publicada declara otros, el motor la rechaza: hay que leer los parámetros de la publicada.
- Qué hace el motor con un nombre de columna vacío o de más de 300 caracteres al medir el
  esquema del resultado (tarea 14): hoy esas columnas se muestran pero no se guardan.
- Los parámetros que la consulta nombra los encuentra una lectura simple del texto
  (`textContextAt`: comillas simples, dobles e invertidas, `--` y `/* */`). El analizador del
  motor lee más variantes; cuando esté en `main`, el editor debería usar el suyo.
- Salir con los botones atrás y adelante del navegador no pregunta.
- Abrir el editor crea el borrador de quien entra, también por la ruta `GET`. Es la decisión de
  arriba; se anota porque un `GET` que escribe es poco habitual.
