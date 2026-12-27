# 0028. Datasets y sus versiones

Fecha: 2026-11-18. Estado: propuesta del constructor, revisada en otra sesión el mismo día
(ver "Cambios de la revisión"). Tarea 12 de F1. Lo marcado como propuesta no estaba pedido.

Lo pedido: las tablas de dataset y de versión, con borrador y publicada, comparar versiones y
volver a una anterior. Queda terminada cuando publicar una versión cambia lo que ve un lector y
deja intacto el borrador de otro editor.

## Decisión

- **Tres tablas** (migración 0010): `dataset` (la ficha), `dataset_version` (una versión
  guardada) y `dataset_draft` (el borrador de una persona). El plan pedía las dos primeras; la
  tercera es una propuesta (ver abajo).
- **Una versión no cambia nunca.** Un disparador de la base rechaza todo `UPDATE`, todo `DELETE`
  directo y el `TRUNCATE`; solo se va con su dataset, por el borrado en cascada (la misma técnica
  que `audit_log`, ADR 0011). La única columna que puede cambiar es la autora, que queda vacía
  cuando se borra a esa persona. El número crece de uno en uno por dataset y no se repite: el
  servicio toma un candado sobre la fila del dataset al guardar o publicar.
- **El dataset apunta a su versión publicada** (`published_version_id`), con una clave foránea
  compuesta que obliga a que sea una versión del mismo dataset. Publicar es mover ese puntero y
  nada más. Volver a una versión anterior es publicarla de nuevo; la auditoría lo marca con
  `rollback: true`.
- **El borrador es de cada persona.** Es lo único mutable. Parte de lo publicado (o de la última
  versión, o de vacío), lo ve y lo cambia solo su dueña, y publicar la versión de otra persona
  no lo toca. `base_version_id` dice de qué versión partió, y el servicio dice si desde entonces
  se publicó otra (`publishedChanged`) y si el borrador difiere de su base (`dirty`).
- **Guardar una versión congela el borrador de quien guarda.** Con `publish` la publica en la
  misma transacción. Un borrador igual a su base no crea otra versión idéntica.
- **Lo que se guarda con el texto es un documento** `dataset-definition` (versión de esquema 1,
  ADR 0005): los parámetros declarados y las columnas del último resultado medido. Parámetros:
  `text`, `number`, `boolean`, `date`, `date_range`, `list` y `choice`, cada uno con nombre
  (`{{nombre}}`), etiqueta, obligatorio, valor por defecto y validación según su tipo. Los
  nombres `user`, `workspace` y `now` están reservados para las variables de contexto. Lo que un
  esquema llano no puede decir (nombres que no se repiten, un defecto que no calza con su tipo,
  un mínimo mayor que el máximo) lo revisa `checkDatasetDefinition` al guardar una versión. El
  borrador acepta una definición a medias, porque se guarda mientras se escribe.
- **Cada versión anota con qué conector se escribió** (`connector_id`, `connector_version`),
  para detectar consultas que una actualización del conector podría romper (modelo de datos del
  plan). Si el conector no está instalado, queda sin versión.
- **Comparar** (`compareDatasetContents`, función pura en `core`): líneas del texto quitadas y
  agregadas, parámetros agregados, quitados, cambiados (con los campos) y reordenados, y columnas
  agregadas, quitadas, con otro tipo y reordenadas. Se compara cualquier par entre versión,
  publicada y el borrador propio. `identical` es exacto (mismo texto y misma definición, también
  en el orden) y no se deduce del resumen: de él dependen "hay cambios sin guardar" y "no repetir
  una versión idéntica".
- **Permisos.** Todo pide `query.edit` sobre el dataset, vuelto a leer de la base en cada
  llamada. No hay permiso de ver sin editar: un lector ve resultados, no consultas. El permiso
  de ejecutar es de la tarea 9.
- **Borrar la conexión de un dataset está bloqueado** (sin acción al borrar, no `RESTRICT`: así
  borrar el espacio completo, que se lleva las dos cosas, sigue funcionando). El dataset se
  mueve a otra conexión con `updateDataset`. `deleteConnection` responde `conflict` con
  `reason: in_use` y cuántos datasets la usan.
- **Auditoría:** `dataset.created`, `dataset.updated`, `dataset.deleted`,
  `dataset.version_saved` y `dataset.published`, con texto en los dos idiomas.
- **Para el motor:** `resolveDataset` es el primer paso de la tarea 9: entrega texto,
  parámetros, conexión y número de la versión publicada o del borrador de quien pregunta. No
  pregunta por el permiso de ejecutar, pero sí exige que quien pregunta sea hoy miembro del
  espacio del dataset: el texto de una consulta nunca cruza de un espacio a otro.

## Propuestas (no estaban pedidas)

- **La tabla `dataset_draft`.** El plan nombra dos tablas, pero pide un borrador que "solo ve
  quien edita" y que otro editor no pierda al publicar otra persona. Una copia de trabajo
  mutable por persona, con cascada al borrar a la persona, es lo más simple que lo cumple. El
  total de tablas de F1 pasa de siete a ocho.
- **`revision` en el borrador**: dos pestañas de la misma persona no se pisan sin avisar
  (`stale_draft`).
- **No se crea una versión idéntica a su base.**
- **Carpeta como texto** (`Ventas/Mensual`, hasta cuatro niveles), sin tabla de carpetas. Los
  nombres no se repiten dentro de una carpeta, sin mirar mayúsculas. Las carpetas tampoco
  distinguen mayúsculas: `Ventas` y `ventas` son la misma, y la lista de carpetas las junta.
- **Búsqueda** por nombre, descripción y texto de la consulta vigente (la de la publicada o,
  si no hay, la de la última versión) más el borrador de quien busca.
- **Borrado definitivo**, con sus versiones. Si algo lo usa, pide confirmación y dice qué lo usa;
  quién usa un dataset lo aportan las fases que lo consumen (`DatasetUsageProvider`). Hoy nada.
- **`listConnectionChoices`**: un editor elige conexión sin poder ver su configuración
  (`connection.manage` sigue siendo del administrador).
- **Alinear con el motor**: los nombres de tipo de parámetro (`choice`), `previous` en un rango
  relativo (período anterior de igual largo) y la ausencia de una expresión regular en la
  validación del texto vienen de un acuerdo con la tarea 8: una expresión escrita por quien
  edita y evaluada sobre un valor que manda otra persona permite congelar el servidor.

## Lo que cuesta

- Un borrador por persona y dataset queda guardado aunque nunca se use; no hay limpieza.
- Los datasets de una conexión que se borra hay que moverlos uno por uno.
- Comparar con textos muy largos (más de unos 2.000 líneas distintas a cada lado) dice que el
  texto cambió pero no dónde.
- La lista entrega hasta 1.000 datasets y no dice si quedaron más afuera.
- Quien publica desde un borrador que partió de una versión vieja deja atrás lo que otra persona
  publicó entre medio. Nada se pierde (la versión queda y se puede comparar o volver a ella) y
  el borrador lo avisa con `publishedChanged`, pero el servicio no lo impide.
- La búsqueda por texto recorre las versiones con `ilike`; para miles de datasets habrá que
  indexarla.

## Para las tareas que siguen

- **Tarea 8 (analizador) y 9 (motor).** Usan `DatasetParameter` y `checkDatasetDefinition` de
  `@mixto/core`, y `resolveDataset` como paso "resolver". En la consulta un rango se usa como
  `{{nombre.from}}` y `{{nombre.to}}`; un valor que no viene toma el defecto, y un `null`
  explícito es "sin valor" (el bloque `[[ ]]` se omite).
- **Tarea 13 (editor).** Usa este servicio tal cual; las rutas lo llaman, no lo evitan.
- **Tarea 14 (esquema del resultado).** Agrega ajustes por columna con una versión 2 de
  `dataset-definition` y su conversión (ADR 0005): etiqueta, formato y si es dimensión o medida.
- **Tarea 10 (caché).** La política de caché y los límites propios del dataset llegan como
  columnas nuevas de `dataset`, con su migración.
- **F2 (páginas).** Aporta su `DatasetUsageProvider` y escribe el aviso de borrado.

## Cambios de la revisión

Revisión en frío en otra sesión (2026-11-18), con el modelo revisor del plan.

**Sobre `dataset_draft` (ocho tablas en vez de siete): se acepta.** La condición de la tarea
habla del borrador "de otro editor", o sea que hay más de un borrador por dataset. Guardarlos
como filas de `dataset_version` obligaría a que esa tabla dejara de ser inmutable y a saltarse
números de versión. Una tabla aparte, mutable y con una fila por persona, es lo más simple que
cumple, y deja que la base cuide sola que una versión no cambie. Falta que el plan diga ocho
tablas.

Fallos corregidos, cada uno con una prueba que falla con el código de antes:

- **No se podía borrar a una persona que hubiera guardado una versión.** La base deja vacía la
  autora al borrar a la persona, y el disparador rechazaba ese cambio. Es el mismo fallo que la
  migración 0003 corrigió en `audit_log`. La migración 0010 se editó en su lugar, porque todavía
  no llega a `main`.
- **Cambiar solo el orden de las columnas no contaba como cambio**, y dos columnas con el mismo
  nombre se comparaban como una. El borrador salía "sin cambios", no se podía guardar como
  versión y restaurar otra versión lo pisaba sin avisar. Ahora `identical` es exacto, el
  resumen dice si las columnas cambiaron de orden y las columnas repetidas se cuentan aparte.
- **`resolveDataset` entregaba lo publicado a cualquiera**, también a alguien de otro espacio
  que conociera el id. Ahora exige ser miembro del espacio del dataset, y pregunta antes de
  buscar, para que no sirva para saber si un id existe.
- **Borrar una conexión con datasets salía como falla interna.** Ahora es `conflict` con
  `reason: in_use`.
- **Restaurar una versión y guardar el borrador a la vez** podían pasar los dos sin aviso y con
  el mismo número de revisión. Restaurar ahora toma el candado del borrador, como los demás.
  Además, un borrador escrito por una versión más nueva de la app ya no se pisa con `force`
  (regla del ADR 0005).
- **Pedir un dataset recorría la lista completa del espacio** (hasta 1.000) y respondía "no
  existe" para los que quedaban después de ese tope, también al terminar de crearlo. Ahora lee
  solo el que se pide. La lista ya no hace una consulta por cada borrador.
- Un valor que no es texto en la descripción, la carpeta o la nota, y un tope de lista que no es
  un número, salían como falla interna. Ahora son datos inválidos.
- `checkDatasetDefinition` acepta ahora solo un defecto de "últimos N días" que quepa en el
  máximo de días del parámetro.

- La lista de carpetas mostraba dos veces una carpeta escrita con distintas mayúsculas, aunque
  para los nombres sin repetir cuenta como una sola. Ahora las junta.

Sin cambios tras revisar: el documento `dataset-definition` cumple el ADR 0005 (esquema llano,
copia congelada, ejemplos, versión de esquema también exigida por la base, y una versión más
nueva no se abre ni se pisa); todo pasa por `can` con el actor vuelto a leer; cada cambio audita
en su transacción; los números de versión no se repiten con guardados a la vez.

Queda abierto, para quien corresponda:

- **Tarea 13 (editor).** Avisar antes de publicar cuando `publishedChanged` es verdadero, y
  tratar `in_use` al borrar una conexión. El resumen de comparar trae ahora `columns.reordered`.
- **Tarea 14 (esquema del resultado).** Una fuente puede dar una columna sin nombre; el esquema
  de hoy pide al menos un carácter.
- Una carpeta escrita de dos formas (`Ventas` y `ventas`) se guarda como la escribió cada
  quien. El árbol del editor tiene que juntarlas sin mirar mayúsculas, como hace la lista.
- La lista no avisa cuando corta en su tope, y los nombres y carpetas que se ven iguales pero
  se escriben con otra forma de Unicode (acento compuesto o suelto) cuentan como distintos.

## Cómo se prueba

- `datasets.test.ts` en `apps/web` (36 pruebas): crear, nombres y carpetas, permisos (lector,
  otro espacio, rol que cambió), borrador por persona y revisión, versiones numeradas, números
  sin repetir con dos guardados a la vez, **publicar sin tocar el borrador de otro editor**,
  volver a una versión, restaurar sin pisar cambios, comparar, búsqueda, borrar con y sin
  confirmación y borrar el espacio.
- `datasets.test.ts` en `core` (21) y las pruebas de contrato de documentos con la copia
  congelada y dos ejemplos.
- `schema.test.ts` en `db`: claves foráneas, versión inmutable, `TRUNCATE`, borrar a la autora,
  publicada del mismo dataset, un borrador por persona y cascadas.

## Nota del 2026-11-26: las páginas aportan sus usos

El primer `DatasetUsageProvider` es el de las páginas (ADR 0159). Recibe además a quien pregunta,
para no entregar el nombre de una página a quien no puede verla.
