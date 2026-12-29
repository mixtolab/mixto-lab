# 0064. Archivos: cada conexión con sus propias tablas

Fecha: 2026-11-19. Estado: aceptada, revisada (ver "Cambios de la revisión") y con la decisión del
20-nov-2026 sobre las instancias anteriores (ver "Actualizar exige detener antes las instancias
anteriores"). Arreglo, con la decisión del equipo
(opción 2: un esquema y un rol por conexión dentro del almacén). Cambia el contrato de la tarea 16
(ADR 0033) y deshace la ampliación del ADR 0032 que trajo el ADR 0040. Toca rutas sensibles
(`packages/platform/src/materialization/`, `apps/web/src/server/connections.ts`, `data-access.ts`
y `query-run.ts`): lleva revisión propia. Lo marcado como propuesta no estaba pedido.

## Qué pasaba

Las tablas de archivos eran del espacio: un esquema `mixto_data_<espacio>` y un rol de lectura por
espacio. Una consulta por cualquier conexión de archivos veía las tablas de todas. Para que eso no
abriera datos de más, `connectionsSharingData` (en `data-access.ts`) medía el acceso a una
conexión de archivos contra los datasets de todas las del espacio (la ampliación del ADR 0032). La
garantía era de la app, no de la base. Y se armaba esto: un dataset de B que lee una tabla
que cargó A; al quitar A, el dataset de B pierde sus datos, y no se puede tener un grupo de
archivos protegido y otro abierto en el mismo espacio.

## Decisión

**Cada conexión tiene su lugar en el almacén**, como una conexión de SQL tiene su base:

| Qué                     | Nombre                                                      |
| ----------------------- | ----------------------------------------------------------- |
| Las tablas              | `mixto_data_c_<conexión sin guiones>`                       |
| El rol de lectura       | `mixto_reader_<24 hex de sha256(etiqueta, base, conexión)>` |
| Las conexiones borradas | `mixto_data_load.mixto_gone` (nada vuelve a crear su lugar) |

La etiqueta del rol es `mixto/materialization-role/connection/v1`; la del formato anterior era
`mixto/materialization-role/v1`, con el espacio en lugar de la conexión. Las cargas siguen
armándose en `mixto_data_load` y la app se sigue ordenando con `mixto_data_load.mixto_lock`. El rol se crea igual que antes (ADR 0033: `LOGIN` con su clave
derivada, sin atributos, solo lectura) y la comprobación de aislamiento trata como ajeno a todo
esquema del almacén que no es el suyo.

- **El contrato de la tarea 16 cambia.** `replaceTable`, `dropTable` y `openSession` reciben la
  conexión (`StoreOwner`: espacio y conexión), no el espacio. `dropWorkspace` se va y entra
  `dropConnection`. Entra `legacy`, opcional, para dejar atrás el formato anterior (abajo).
- **El acceso es por conexión** (ADR 0032 sin ampliación). Se quitó `connectionsSharingData`: una
  conexión de archivos se mide sola, como una de SQL. La familia `tabular` sigue diciendo qué
  conexión corre sus consultas sobre el almacén (`sourceOf`, en `query-run.ts`); lo que se quitó es
  que todas las de esa familia compartieran la sesión y el acceso del espacio. La base impide el cruce: con el nombre suelto
  de una tabla de A, una consulta por B da 42P01 (no existe en su esquema); con el esquema de A da
  42501 (sin permiso). La prueba lo afirma además mirando los privilegios del rol de B sobre cada
  tabla de la base.
- **Una tabla que no es de la conexión** se responde con el motivo `table_not_in_connection` (los
  errores 42P01 y 3F000 del almacén llevan su marca, `isStoreMissingTable`). La pantalla lo
  explica con las claves `datasets.errors.table_not_in_connection` (es y en).
- **Las conexiones de todos los roles** siguen bajo el tope compartido del ADR 0045.
- **Quitar una conexión** (ADR 0056) borra su esquema y su rol en el tiempo de los datos. En la
  marca, una conexión que puede vivir en el almacén (un conector que no es de la familia `sql`, o
  uno desconocido) exige el almacén. `finishDeletion` llama a `dropConnection` después de quitar
  sus archivos, siempre, aunque no queden tablas: se puede repetir, y si se corta lo termina la
  cola. `dropConnection` convierte primero, saca al rol de su grupo de conexiones y en una
  transacción, con los candados `store` y `connection/<id>`, borra el esquema entero y el rol y
  escribe la marca en `mixto_gone`. `prepare` y el cambio de tabla de `replaceTable` revisan la
  marca con el mismo candado: una carga o una sesión que llega tarde recibe `connection_removed` y
  no vuelve a crear nada. Borrar una conexión de SQL no necesita el almacén.
- **Caché y precalentado.** La huella de lo cargado (`storeStamp`, ADR 0041) es de la conexión,
  no del espacio: cargar una tabla de B no vuelve a calcular lo guardado de A.
- **Catálogo.** La sesión solo ve su esquema, así que `introspect` lista solo lo de su conexión. La
  lista de tablas que muestra la app (`listFiles`) ya filtraba por la conexión.
- **Subidas.** `linkUpload` y `removeTable` sueltan solo los archivos de su conexión.
- **La cola** borra por conexión y corre la tarea de la conversión (abajo).

## La conversión del formato anterior

Lo que el formato anterior dejó en `mixto_data_<espacio>` pasa al esquema de su conexión según la
cuenta (`materialization.connection_id`), tabla por tabla, con `alter table … set schema`: la tabla
cambia de lugar sin copiar una fila, y o queda entera en el esquema nuevo o queda donde estaba. Se
le quita el permiso al rol anterior y se le da al de la conexión. Cada tabla va en su transacción,
con el candado del espacio (el que tomaba el código anterior para cargar o quitar) y el de la
conexión; la dueña se lee adentro, con la tabla quieta.

**Quién es la dueña** (revisión). Una tabla del esquema del espacio es de una conexión solo si su
fila de la cuenta **terminó una carga** (`refreshed_at`). Que una fila lleve su nombre no alcanza:
una fila que nunca cargó (una carga que falló o que va por la mitad) no se lleva una tabla que
quedó allá sin fila y que pudo ser de otra conexión. El formato anterior ponía la tabla y después
anotaba la hora, así que toda tabla que dejó con dueña tiene esa hora.

**Cuándo corre y por qué.**

- **Antes de cualquier operación sobre una conexión** (`ready`, `dropTable`, `dropConnection`), y
  de nuevo cada hora como `prepare`. Así ninguna consulta, carga ni borrado ve el lugar a medias,
  en los dos modos (servidor y sin servidor), sin un gancho de arranque que el modo sin servidor no
  tiene. `dropConnection` convierte siempre antes de borrar, para no dejar atrás una tabla que
  después nadie quitaría.
- **Antes de cada lectura de una sesión** (`execute` e `introspect`; revisión): si en el esquema del
  espacio hay algo de la conexión, pasa primero. Cuesta una consulta al catálogo por lectura, y
  nada más mientras el espacio no tenga su esquema anterior (dos más si lo tiene ya retirado). Es
  lo que hace que una carga de una instancia con el código anterior, antes de la retirada, se lea
  en la consulta siguiente y no hasta una hora después.
- **Al cargar o quitar una tabla** (revisión): el cambio de tabla de `replaceTable` y `dropTable`
  se llevan también la copia de ese nombre que haya en el esquema del espacio, si el nombre es de
  la conexión según la cuenta. Así lo hacía el formato anterior, y así ninguna copia queda atrás.
  Con el espacio ya retirado, solo una que quedó al retirarlo (abajo, "Actualizar exige detener
  antes las instancias anteriores").
- **Una tarea de la cola, cada hora** (`materialization.convert_shared`, hasta diez minutos): para
  cada espacio cuyo lugar anterior no se retiró, pasa lo que ninguna operación tocó, avisa de los
  datasets partidos y retira el rol y el esquema anteriores (`legacy.retire`) cuando ya no queda
  nada con dueña ni una tabla con dos copias sin decidir. Lo que no tiene dueña (una tabla sin fila
  en la cuenta) se queda en el esquema, que entonces no se borra. La retirada queda anotada, y
  desde ahí nada pasa de ese esquema a una conexión.
- **No es una migración.** La conversión necesita las piezas del almacén (los nombres, los
  candados, los roles y sus claves, que salen del secreto de la instalación) y el permiso de crear
  roles, que la app puede no tener: sin él el almacén avisa que no está disponible y lo demás
  anda, pero una migración que falla deja la instalación sin arrancar. Además tiene que poder
  repetirse y cortarse. No hay despliegue gradual a esta versión: actualizar exige detener antes
  toda instancia con el código anterior.

**Se puede repetir, cortar y correr en dos instancias.** Lo que ya pasó no se pasa de nuevo; una
vuelta cortada deja cada tabla en un lugar u otro, entera. Si una lectura tiene tomada una tabla,
la espera termina en `lock_timeout` (30 s) con `cannot_convert`, y se retoma en la vuelta o la
operación siguiente. Entre dos instancias, los candados ordenan cada tabla y la retirada la hace
una sola (`removed`).

**Un nombre que ya existe en el destino** (revisión): decide el número de carga. Cada tabla del
lugar de una conexión lleva anotado, como comentario en la base, el número de la carga de la cuenta
que la escribió (`materialization.load_id`), y una carga solo pone su tabla si la fila todavía la
nombra. Con las dos copias a la vista:

- si la fila está lista con el número que lleva la tabla de la conexión, describe esa. La del
  espacio es ajena (una carga vieja que terminó tarde, por ejemplo): no se mueve ni se toca, y
  cuenta como sin dueña;
- si está lista con otro número, esa carga no la terminó este código: la terminó una instancia con
  el código anterior, y su tabla es la del espacio. Reemplaza a la de la conexión en la misma
  transacción, y se registra `materialization.legacy_replaced`;
- si la fila no está lista, o la tabla de la conexión no lleva número (una base restaurada sin
  comentarios), **no se puede saber** cuál vale: no se toca ninguna, la conexión sigue leyendo la
  suya y la cola avisa cada hora (`materialization.legacy_unsettled`) y no retira el espacio. Ver
  "Cambios de la revisión", "Lo que quedaba abierto del grave 2".

El PR dejaba siempre las dos y se lo dejaba a quien opera; ver "Cambios de la revisión".

### Los datasets partidos

Un dataset que juntaba tablas de dos conexiones deja de correr: la base no deja que una lea las de
otra. **No se borra ni se cambia.** Quien lo ejecuta recibe `table_not_in_connection`, y la pantalla
dice que la tabla es de otra conexión, que por eso dejó de funcionar y que sigue guardado y se
puede corregir.

Para quien opera la instalación, la tarea busca antes de retirar los datasets de la familia
`tabular` cuya versión publicada o algún borrador nombra una tabla de otra conexión del espacio, y
al retirar escribe uno por uno `materialization.dataset_split` en el registro de la instalación,
una vez (lo escribe la instancia que quitó el lugar; abajo, cuándo no). No va a auditoría: la lista
de acciones de F1 está cerrada (ADR 0043). La búsqueda es sobre el texto de la consulta: reconoce
el nombre entre comillas tal cual, y sin comillas como palabra entera, sin distinguir mayúsculas y
también fuera de ASCII (la base lee `años` sin comillas). Puede contar de más (una columna o un
alias con el mismo nombre de una tabla); lo único que no reconoce es un nombre escrito con escapes
(`U&"…"`).

### Los documentos guardados

**No cambia ninguno.** Los datasets, sus versiones y borradores siguen como estaban. La llave de la
caché no sube su versión (`KEY_VERSION`): la huella nueva cuenta solo las filas de la conexión, y
una llave armada con el formato anterior solo coincide con una nueva si todas las filas del espacio
eran de esa conexión; en ese caso la consulta no podía leer otra cosa, y el resultado guardado es
el mismo.

## Qué supone y qué pasa si falla

- **Ninguna instancia con el código anterior corre después de actualizar** (decisión del
  20-nov-2026, abajo). Si igual queda una, lee y carga en el esquema del espacio. Una tabla que ya
  se movió le falta (su consulta falla, nada se pierde). Una carga suya **antes de la retirada**
  deja la tabla en el esquema del espacio, y la lectura siguiente de una instancia nueva la pasa:
  si era nueva, se mueve; si recargó una que ya se había movido, reemplaza a la de antes. **Después
  de la retirada** no pasa nada a ninguna conexión: la cola da error (`legacy_reappeared`) hasta que
  quien opera decide. Lo que no se puede arreglar desde el código nuevo, ni detectar, es lo que la
  instancia anterior **quita**: quita en el esquema del espacio, donde la tabla ya no está, y borra
  la fila. La tabla queda en el lugar de la conexión sin fila (la conexión la sigue leyendo aunque
  la pantalla no la muestra) hasta que se vuelve a cargar con ese nombre o se quita la conexión; y
  si lo que quitó fue una conexión, quedan su esquema y su rol. No se pierde ni se cruza nada, pero
  queda algo que se pidió borrar. Eso lo cierra la regla de detener antes, no el código.
- **Mover una tabla espera a quien la lee** (`AccessExclusive`), y mientras espera, las lecturas
  de esa tabla que llegan después esperan detrás. La espera no pasa de `lock_timeout` (30 s), una
  vez por tabla; lo que no se movió se mueve después.
- **El aviso de datasets partidos puede contar de más** (arriba). Si la búsqueda falla, no se
  retira, y la vuelta siguiente busca de nuevo. Sale una vez en lo normal, pero no está
  garantizado: se pierde si el proceso muere entre la retirada y el registro; no sale mientras una
  tabla con dos copias sin decidir deje el espacio sin retirar; y se repite si quien opera borra la
  marca de la retirada (la tarea lo vuelve a retirar). En ningún caso se pierde un dato: quien
  ejecuta el dataset recibe igual su motivo, y cada falla queda en el registro de consultas
  (`query.run.failed`).
- **`mixto_gone` crece** con una fila por conexión borrada que no es de SQL (un uuid y una fecha). Es lo
  que garantiza que una sesión o una carga tardía no vuelva a crear el lugar.
- **Otra instancia puede guardar en su grupo una conexión de la base del rol borrado.** La base no
  la corta al borrar el rol; esa conexión ya no lee nada (el esquema no existe) y el grupo la cierra
  sola a los diez segundos sin uso. Nada vuelve a crear el lugar.
- **42P01 frente a 42501.** Con el nombre suelto de otra tabla la base responde "no existe", no "sin
  permiso": no dice si la tabla existe en otro lugar. La prueba no se queda con el código: afirma
  también que el rol no tiene ningún privilegio sobre las tablas de otra conexión.

## Lo que cuesta

- Un rol de base y un grupo de conexiones por conexión de archivos, no por espacio (bajo el mismo
  tope compartido).
- Una consulta ya no junta tablas de dos conexiones de archivos. Para juntarlas, se cargan en la
  misma conexión.
- El índice único `(workspace_id, table_name)` de `materialization` sigue por espacio: dos
  conexiones del mismo espacio no pueden tener una tabla con el mismo nombre (`table_taken`), aunque
  ya vivan en esquemas distintos. Pasarlo a `(connection_id, table_name)` es una migración y queda
  abierto.

## Propuestas

- El informe de los datasets partidos en el registro de la instalación, y no en auditoría ni en
  una pantalla propia.
- Que una conexión de un conector desconocido cuente como del almacén al quitarla (exige el almacén
  y llama a `dropConnection`): lo prudente es no dejar un lugar sin quitar.
- Un comando de operación para resolver `legacy_reappeared` (mostrar las dos copias de cada tabla y
  borrar la marca de la retirada), en lugar del SQL a mano de hoy.

## Para las tareas que siguen

- **F6 (varios espacios):** `dropWorkspace` ya no existe. Al borrar un espacio, llamar a
  `dropConnection` por cada conexión que pueda vivir en el almacén antes de que la cascada borre las
  filas. Si el espacio tenía todavía su lugar anterior, la tarea de la conversión retira el rol y el
  esquema (vacío) cuando la cuenta ya no tiene filas.
- **22 y 23 (planillas y API):** su conexión tiene su propio lugar. Lo que cargan solo lo lee esa
  conexión, y su acceso se mide solo. Una que quiera juntar datos de dos fuentes tiene que cargarlos
  en la misma conexión. Ojo con las dos reglas: al quitarla, toda conexión que no es de la familia
  `sql` (también una `api`) pasa por `dropConnection`, pero solo las de la familia `tabular` corren
  consultas sobre el almacén (`sourceOf`) y entran en la búsqueda de datasets partidos. Una familia
  que cargue en el almacén y se consulte tiene que entrar en `sourceOf`.
- **Quitar `legacy`** cuando no quede ninguna instalación con el formato anterior: el contrato lo
  tiene opcional para eso. Una instalación nueva nunca lo usa.
- **El índice por conexión** (arriba), con su migración nueva (ADR 0048).
- **Otros cambios** seguían abiertos al escribir esto; hoy los dos están cerrados. El caso de dos pasadas del borrado que quitaban la tabla de
  **otra** conexión con el mismo nombre ya no se puede armar (cada una quita en su esquema); el del
  mismo nombre dentro de una conexión sigue siendo de otro cambio. La revisión dejó la pieza que otro cambio
  proponía: el número de carga va anotado junto a la tabla (su comentario en la base, `loadOf` y
  `noteLoad` en `postgres.ts`) y `replaceTable` ya se niega a poner la tabla de una carga que la
  fila dejó de nombrar. Lo que falta para otro cambio es que `dropTable` exija ese número. (Cerrados
  en el [ADR 0069](0069-cancellation-with-its-row-and-on-the-server.md), por otro camino: `dropTable` no exige el número, sino que se lleva la
  tabla y la fila juntas, en una transacción del almacén. Eso cubre también lo que el número no
  alcanzaba.)

## Cómo se prueba

- `packages/platform/src/materialization/postgres.test.ts`: el rol de una conexión no lee nada
  fuera de su esquema; una consulta por B que nombra una tabla de A falla por la base, con y sin el
  esquema de A; el tope compartido con varias conexiones del mismo espacio; quitar una conexión
  borra su esquema y su rol, y una sesión que llega tarde recibe `connection_removed`.
- `packages/platform/src/materialization/legacy.test.ts`: la conversión con datos (conteo y huella
  de las filas), una operación que convierte lo suyo antes, cortada y retomada, dos instancias a la
  vez y la retirada con tablas sin dueña. De la revisión: una recarga del código anterior reemplaza
  a la de la conexión; una tabla ajena que llega tarde al esquema del espacio no reemplaza a la
  que la conexión cargó ni a la que ya pasó; con dos copias y la fila sin terminar no se toca
  ninguna, se avisa y no se retira; lo que una instancia anterior carga se lee en la consulta
  siguiente; si no puede reemplazar porque alguien lee la tabla, falla sin perder nada y se
  retoma; la conversión de antes de leer respeta el plazo y la cancelación; quitar o volver a
  cargar una tabla se lleva la copia del espacio; y una tabla sin fila no pasa a la conexión que
  toma su nombre con una carga que no termina. De la decisión del 20-nov-2026: una instancia
  anterior que reaparece después de retirar (la del `it.fails` de antes) hace fallar `convert` y
  `retire` sin tocar ninguna copia, ni al leer ni al cargar desde la versión nueva, y borrada la
  marca la cola vuelve a las reglas de antes; cada rastro (el rol, o una tabla sin la nota) se ve
  solo; y en una base que nunca usó el almacén la cola no crea nada. `service.test.ts`: una carga
  que dejó de ser la de la fila no pone su tabla.
- La suite de conformidad del almacén: el catálogo y las consultas de una conexión solo ven lo suyo.
- `apps/web/src/server/connection-delete.test.ts`: la reproducción ya no se arma; quitar
  una conexión borra su lugar, también cortada y terminada por la cola; el `it.fails` pasó
  a `it`.
- `apps/web/src/server/files-access.test.ts`, `query-cache-files.test.ts` y `files.test.ts`:
  acceso, caché, precalentado y subidas por conexión; otra conexión no quita una tabla de esta, y
  cada conexión lista solo sus tablas en `listFiles` (la lista de tablas de la pantalla: el
  conector de archivos no declara `catalog`) y en `introspect` de su sesión.
- `apps/web/src/server/store-conversion.test.ts`: la tarea con datos, el aviso que sale una vez, el
  dataset partido que falla con su motivo y no se borra; y la tarea misma (`appJobsOf`) que termina
  con error, en cada vuelta y sin tocar las copias, cuando una instancia anterior reaparece.
- `deploy/install.test.mjs`: `install.sh` pregunta a la base quién sigue conectado después de
  detener la app y antes del respaldo; si queda alguien, o si no puede preguntar, no cambia nada.

## Cambios de la revisión (2026-11-19)

Revisó Fable 5.2, esfuerzo alto. Dos hallazgos graves. El primero quedó arreglado. El segundo,
arreglado en parte: quedaba un caso que no se puede decidir con lo que la base sabe y que pedía
una decisión ("Lo que quedaba abierto del grave 2"); el equipo la tomó el 20-nov-2026 (última sección). Cada arreglo tiene su prueba, que falla sin él. Lo
demás se reprodujo contra Postgres de verdad sin encontrar falla, o va en la lista de menores del
informe.

### Grave 1: una conexión leía una tabla que nunca cargó

La conversión decidía de quién es una tabla del esquema del espacio solo porque una fila de la
cuenta llevaba su nombre, sin mirar si esa fila había cargado algo. Y `materialize` anota la fila
(`loading`) antes de llamar al almacén, que convierte antes de cargar.

- **El caso.** En el esquema del espacio queda una tabla sin fila, por ejemplo `reservada`, que
  cargó otra conexión (el ADR 0056 ya anota cómo se llega ahí: "lo peor que pasa es una tabla sin
  fila en el almacén"). Una persona con acceso a la conexión A sube un archivo con ese nombre y la
  carga falla (pasa el tope de filas, un tipo que no calza, la cancela). El nombre lo ve cualquiera
  en el catálogo de la base.
- **Lo que pasaba.** La fila de A quedaba `failed` y la tabla ajena quedaba en el esquema de A, con
  permiso para su rol: `select * from reservada` por A devolvía sus 7 filas. Era el cruce que este
  ADR cierra, por otro camino. Con la carga exitosa y la conversión ya hecha en el proceso, quedaba
  en cambio un conflicto sin fin: `legacy_conflict` cada hora y el espacio sin retirar nunca.
- **El arreglo.** La dueña es la fila que terminó una carga (arriba, "Quién es la dueña"), en las
  tres consultas de la conversión y dentro de la transacción que mueve. Y el cambio de tabla de una
  carga que sí termina se lleva la copia del espacio con ese nombre, como hacía el formato
  anterior, así que no queda nada que resolver.

### Grave 2 (arreglado en parte): con una instancia del código anterior, la cuenta y el almacén quedaban en desacuerdo sin fin

El PR lo dejaba como supuesto: "no se pierde nada, lo resuelve quien opera". Se reprodujo con el
almacén y el servicio de `b00342e` corriendo sobre la misma base que los de esta rama:

- **Recarga.** La instancia anterior recarga `ventas` (20 filas) después de la conversión: la fila
  dice "lista, 20 filas" y las instancias nuevas siguen leyendo las 10 de antes, sin plazo. La
  caché de resultados guardaba esas 10 bajo la huella de la carga nueva. Al quitar la tabla desde
  una instancia nueva, la copia de 20 filas quedaba en el esquema del espacio sin fila: un dato que
  se pidió borrar, donde nadie lo ve ni lo quita, y que el grave 1 dejaba adoptar.
- **Tabla nueva.** Una que la instancia anterior carga después de la conversión no se veía desde
  una instancia nueva hasta una hora después (lo que recuerda `ready`), con su fila en "lista".
- **Por qué es grave y no un supuesto aceptable.** Quien opera no tiene con qué decidir (ninguna
  herramienta, solo SQL a mano sobre la base), y mientras tanto se sirve un dato que la cuenta
  desmiente. Es la misma vara que la revisión del ADR 0054: que hoy no haya instalaciones no
  alcanza, porque lo que pasa si un supuesto falla nunca puede ser perder ni corromper datos.
- **El arreglo.** Tres piezas, las tres del almacén:
  1. cargar o quitar una tabla se lleva la copia del espacio con ese nombre (con el candado del
     espacio, que se toma solo si esa copia existe);
  2. el número de carga va con la tabla. `replaceTable` recibe `loadId` (opcional; lo pasa
     `materialize`), lo anota como comentario de la tabla y solo pone la tabla si la fila todavía
     nombra esa carga; si otra tomó el nombre mientras corría, falla con `conflict` y la tabla
     queda como estaba. Con las dos copias, la conversión sabe cuál describe la fila ("Un nombre
     que ya existe en el destino", arriba) sin suponer cuál llegó última. `LegacyConversion` ya no
     trae `conflicts`; trae `replaced`;
  3. la sesión mira antes de cada lectura si hay algo de su conexión en el esquema del espacio.
     Va en la lectura y no al abrir la sesión porque `query-run.ts` lee la huella de la caché
     entre las dos: si la huella ya es la de la carga nueva, esa carga ya está en la base cuando
     se mira, y lo que se lee y se guarda es lo suyo. Si la carga entra después, la huella cambia
     y lo calculado no se guarda (`keep`).
- **Por qué el número y no el orden.** La primera versión de este arreglo reemplazaba siempre
  ("la del espacio llegó después, así que es la más nueva"). Eso descansa en que hay una carga a
  la vez por tabla, el supuesto de tiempo que otro cambio (caso B) y el ADR 0056 ya muestran que
  falla: una carga vieja de una instancia anterior, de una conexión que ya se quitó, termina
  tarde y deja su tabla en el esquema del espacio con un nombre que hoy es de otra. Reproducido:
  A leía las 7 filas ajenas y perdía su tabla. Con el número, esa tabla no es de nadie y no se
  toca (tiene prueba en los dos sentidos).
- **Qué supone ahora y qué pasa si falla.** Que en el esquema del espacio, mientras una tabla no
  se convierte, es la que su fila describe: es lo que suponía el formato anterior, que no anotaba
  nada junto a la tabla. Si falla (la misma carga vieja de otro cambio, pero pisando una tabla que
  todavía no pasó), la conversión se lleva lo que hay bajo ese nombre, que es lo mismo que el
  formato anterior ya le daba a leer a esa conexión y a todas las del espacio: no abre nada que no
  estuviera abierto ni pierde nada que no se hubiera perdido.
- **El número vive en el comentario de la tabla.** Una base restaurada sin comentarios deja las
  tablas sin número: ahí la conversión no reemplaza nada (no tiene con qué probar cuál vale) y
  avisa. La carga siguiente de cada tabla vuelve a anotarlo.

- **Lo que cuesta.** Reemplazar espera a quien lee la tabla de antes (`AccessExclusive`). Mientras
  una lectura larga la tenga tomada, las demás lecturas de esa conexión esperan a lo más su propio
  plazo o el de los candados (30 s) y fallan con `cannot_convert`, en vez de leer la carga de antes
  como si fuera la de ahora; las dos copias quedan enteras y la lectura siguiente lo retoma. Solo
  pasa con una instancia del código anterior recargando a la vez. La conversión de antes de leer no
  espera más que el plazo de la lectura, ni después de cancelada.

### Lo que quedaba abierto del grave 2: dos copias y la fila sin terminar

El equipo eligió la salida 1 el 20-nov-2026: ver "Actualizar exige detener antes las instancias
anteriores", abajo.

**El caso** (era el `it.fails` de `legacy.test.ts`, "dos copias sin poder saber cuál vale"). La
instancia anterior recarga `ventas` (20 filas) y, antes de que ninguna instancia nueva lea esa
conexión, el nombre se vuelve a tomar para otra carga que falla o que sigue en curso (de la
instancia anterior o de una nueva). Tomar el nombre pisa el número de carga de la fila: la fila
ya no dice que la última que terminó fue la de 20. Quedan la tabla de la conexión (10 filas, la de
antes) y la del espacio (20), y la conexión lee la de 10.

**Por qué no se arregló con otra regla.** Con la fila y el número anotado no se puede distinguir
esa tabla del espacio (la última carga buena) de una ajena que llegó tarde (la de otro cambio, que no
se debe tomar): las dos se ven igual. Pasar el número anterior desde `materialize` cerraría solo
la variante en que la segunda carga es del código nuevo, no la de dos cargas seguidas de la
instancia anterior. Decidir a ciegas en cualquiera de los dos sentidos pierde o cruza datos; por
eso no se toca ninguna.

**Qué pasa antes de la retirada.** Nada se pierde ni se cruza: las dos copias quedan enteras. La
conexión lee la carga de antes hasta que esa tabla se vuelve a cargar con éxito o se quita (las
dos cosas, desde la app, dejan una sola copia). Mientras dure, la cola avisa cada hora
(`materialization.legacy_unsettled`) y no retira el espacio. Solo puede pasar mientras corre una
instancia con el código anterior, que la decisión del 20-nov-2026 excluye. Después de la retirada
ya no es este caso: la cola da error.

**Las salidas que había** (ninguna era de la revisión):

1. **Cerrarle el paso al código anterior**: que actualizar a esta versión exija detener antes
   todas las instancias anteriores, dicho en `docs/installation.md` y `docs/deployment/`, y que la
   tarea de la cola dé error si ve que el rol del espacio vuelve a aparecer después de retirado.
   Cuesta una ventana sin servicio en esa actualización (hoy no hay ninguna instalación). Es la
   única que cierra también lo que una instancia anterior _quita_ (menor 3 del informe).
2. **Fallar las lecturas de esa conexión mientras dure la duda.** No sirve nunca un dato viejo,
   pero deja la conexión entera sin leer hasta que alguien recargue esa tabla, también cuando la
   del espacio era una ajena.
3. **Dejarlo como queda**: se sirve la carga de antes, con el aviso.

### Lo que se buscó y no falló

- **El cruce por la base, entrando con el rol de B** (por `openSession` y con `set session
  authorization`): nombre suelto y calificado, `set_config('search_path')` con `query_to_xml`,
  `set role`, `pg_stats` del esquema de A (vacío aunque la carga hace `analyze`), una tabla nueva
  de A, una carga de A detenida a la mitad en `mixto_data_load`, `mixto_gone`, `mixto_lock` y la
  cuenta. No sale ni una fila. Lo que B sí ve de A es lo que el ADR 0033 ya acepta: nombres de
  tablas y columnas, filas aproximadas y tamaño, por el catálogo (va a la lista de menores, porque
  ahora es entre conexiones de un mismo espacio).
- **La caché sin subir `KEY_VERSION`.** La huella se arma igual que en `b00342e` (los mismos
  campos, en el mismo orden) y la llave lleva la conexión aparte: una llave de antes coincide con
  una de ahora solo si todas las filas del espacio eran de esa conexión.
- **El tope de conexiones** con 12 conexiones de archivos de un espacio y tres consultas a la vez
  por cada una, con tope 3: nunca más de 3 conexiones de lectura abiertas.
- **Las pruebas que cambiaron** siguen midiendo lo mismo; el `it.fails` que pasó a `it`
  detiene la pasada en el mismo punto y mira la tabla de la otra conexión.

## Actualizar exige detener antes las instancias anteriores (20-nov-2026)

**La decisión.** El equipo eligió la salida 1 de "Lo que quedaba abierto del grave 2": actualizar a esta
versión exige detener antes **todas** las instancias con el código anterior, en todas las máquinas
y en la plataforma. No hay despliegue gradual a esta versión. Cuesta una ventana sin servicio en esa
actualización. La regla sirve para toda actualización (una instancia vieja tampoco entiende lo que
la nueva migró), pero en esta es obligatoria: es lo que cierra lo que la conversión no puede
decidir sola.

**Dónde se dice.** `docs/installation.md` (sección [Upgrading](../installation.md#upgrading)), `docs/deployment/server.md` y
`docs/deployment/serverless.md` dicen, en el paso de actualizar, que primero se detienen todas,
por qué, y cómo comprobar que no queda ninguna:

- **Modo servidor:** `install.sh` ya detenía la app y el programador antes del respaldo. Ahora,
  con la base levantada, pregunta además en `pg_stat_activity` quién sigue conectado a la base
  (fuera de su propia consulta y de los respaldos, `pg_dump` y `psql`). Si queda alguien, no
  sigue, dice quién (`pid`, usuario, aplicación, desde cuándo) y no cambia nada; si no pudo
  preguntar, tampoco sigue. No corta esas sesiones: una instancia viva se volvería a conectar.
  Es lo que se ve en ese momento: una instancia sin ninguna conexión abierta no aparece. Por eso
  la segunda revisión le sumó, antes, la pregunta que no depende del momento: qué contenedores
  alcanzan la base ("Cambios de la segunda revisión", abajo).
- **Serverless:** la app entra por un intermediario en modo transacción, y la base ve al
  intermediario, no a cada función: preguntarle a la base no distingue una función de la versión
  anterior. Se comprueba en la plataforma (ninguna versión anterior publicada ni recibiendo
  tráfico, tampoco una vista previa con la misma base, y el programador detenido).
- **A mano:** la misma consulta a `pg_stat_activity`, con las instancias detenidas.

**Lo que hace el código.**

- **La retirada queda anotada** en `mixto_data_load.mixto_retired` (una fila por espacio, junto a
  las de los candados; la crea el almacén, no es una migración), y cada tabla que queda sin dueña en
  el esquema del espacio lleva en su comentario la nota `mixto/materialization-retired/v1`. Desde
  ahí nada pasa de ese esquema a una conexión: ni la conversión de cada operación, ni la de antes
  de leer, ni la cola. Cargar o quitar una tabla solo se lleva una copia que tenga la nota (como
  antes, una tabla sin dueña cuyo nombre toma la conexión).
- **Si el código anterior reaparece** en un espacio ya retirado (su rol existe de nuevo, o hay en
  su esquema una tabla de la credencial de la app sin la nota), `legacy.convert` y `legacy.retire`
  fallan con `conflict`, motivo `legacy_reappeared`, y dicen qué vieron (`role`, `tables`). No
  tocan ninguna de las dos copias ni el rol. `legacy.workspaces` vuelve a listar el espacio. La
  tarea de la cola registra `materialization.legacy_reappeared` con el espacio y lo que vio, sigue
  con los demás espacios y termina con error (la corrida queda fallida, con `jobs.run_failed`), en
  cada vuelta, hasta que se resuelva. Leer y cargar desde la versión nueva tampoco tocan la copia
  del espacio: la conexión lee la suya.
- **Por qué una nota en el comentario y no el número de cada objeto (`oid`).** Un respaldo
  restaurado (`pg_dump` y `pg_restore`, como hacen `backup.sh` y `restore.sh`) crea las tablas con
  números nuevos y conserva los comentarios: con los números, una base restaurada daría un falso
  aviso por cada tabla que quedó al retirar. El código anterior no comenta tablas (`b00342e` no
  tiene `comment on table`), así que una tabla suya nunca lleva la nota. Si falla (una base
  restaurada **sin** comentarios, por ejemplo con `pg_restore --no-comments`): las tablas que
  quedaron pierden la nota y la cola da un `legacy_reappeared` falso (`role: false`, `tables` con
  esas tablas). No se toca nada; se resuelve borrando la marca, y como esas tablas no tienen dueña,
  la cola vuelve a retirar y les pone la nota.
- **Con una tabla sin decidir ya no se retira** (cambio frente a otro cambio, que retiraba igual y
  seguía mirando el espacio). Con la marca, retirar dejaría esas dos copias donde nada las vuelve a
  mirar. Lo que cuesta: el rol del espacio sigue y el aviso de datasets partidos espera hasta que
  esa tabla se vuelva a cargar o se quite desde la app. Solo pasa si una instancia anterior corrió
  antes de la retirada (lo que la regla excluye) o con una base restaurada sin comentarios.
- **Una base que nunca usó el almacén** no se toca: la cola lee la marca solo si su tabla existe,
  y no crea nada.

**Qué hace quien opera si la cola da error.** Lo dice `docs/installation.md`, "If the queue
reports a leftover old instance":

1. detener esa instancia y comprobar que no queda ninguna;
2. mirar las dos copias: la de la conexión en `mixto_data_c_<conexión>`, la de la instancia
   anterior en `mixto_data_<espacio>` (las tablas sin la nota);
3. decidir y borrar la marca:
   `delete from mixto_data_load.mixto_retired where workspace_id = '<espacio>'`.

Borrada la marca, la vuelta siguiente aplica las reglas de antes de la retirada ("Un nombre que ya
existe en el destino"): si la fila de la cuenta describe la copia del espacio (la instancia
anterior terminó esa carga y nadie cargó después), la cola **la pasa y reemplaza a la de la
conexión**; si describe la de la conexión, la del espacio queda sin dueña; si no se puede saber,
quedan las dos y avisa `legacy_unsettled` hasta que esa tabla se cargue o se quite desde la app.
Para quedarse con la de la conexión, basta volver a cargar la tabla desde la app antes de borrar la
marca. Después la cola retira de nuevo, y el aviso de datasets partidos sale otra vez. Hoy es SQL
a mano: un comando de operación queda como propuesta.

**Desde cuándo se detecta y qué no.**

- La detección empieza con la retirada. Antes, lo que una instancia anterior carga en el espacio
  lo resuelve la conversión con las reglas de la revisión, sin error.
- No ve la primera aparición en un espacio que nunca se retiró, ni una instancia anterior que
  **quita** una tabla (borra la fila y la copia del espacio, si la hay, sin dejar nada nuevo). Por
  eso lo que una instancia anterior quita (el punto 3 de otro cambio, y la menor 3 de la revisión) lo
  cierra la regla de detener antes, no la detección.
- Una instancia anterior que recuerda su lugar con el rol ya retirado no llega a escribir: su
  cambio de tabla le da permiso de lectura a ese rol, que no existe, y la transacción entera
  falla. Una que prepara de nuevo vuelve a crear el rol y escribe: esa se detecta. Visto con el
  código de `b00342e` (abajo).

**Qué supone y qué pasa si falla.** Supone que quien actualiza detiene antes todas las instancias
anteriores. Si no lo hace: lo que esa instancia escribe después de la retirada queda en el esquema
del espacio sin pasar a ninguna conexión, y la cola da error hasta que quien opera decide; lo que
quita deja una tabla sin fila en el lugar de su conexión. Supone también que una base restaurada
conserva los comentarios (arriba). En ningún caso se pierde ni se corrompe un dato: no se toca
ninguna copia sin saber cuál vale.

La comprobación de `install.sh` se probó con su docker de prueba (`deploy/install.test.mjs`) y, la
función tal cual, contra un Postgres 16 en Docker: sin nadie da cero; lista una sesión ociosa y una
con una consulta en curso, y no cuenta las del respaldo; muerto el cliente, la ociosa desaparece y
la de la consulta sigue hasta que termina (por eso el guion dice "espera" en ese caso). El
constructor no corrió una actualización entera con Docker; la corrió la segunda revisión (abajo).

**Cómo se probó.** En el repositorio, con el ayudante que repite las sentencias del código
anterior (`packages/platform/src/testing/legacy-layout.ts`), las pruebas de "Cómo se prueba";
las nuevas fallan con el almacén de antes. Aparte, fuera del repositorio, el almacén y el servicio
reales de `b00342e` corriendo sobre la misma base que el almacén de esta rama: una instancia
anterior que recuerda su lugar no escribe con el rol retirado; otra que prepara de nuevo recarga
`ventas` (20 filas) y la cola falla con `legacy_reappeared` (`role: true`, `tables: 1`) sin tocar
las copias (20 en el espacio, 10 en la conexión, también después de leer); y quitar desde esa
instancia borra la fila y deja la tabla de la conexión, sin rastro. Con el almacén de antes, la
misma corrida no da error: reemplaza la copia de la conexión con la del espacio y vuelve a retirar.

## Cambios de la segunda revisión (2026-11-20)

Revisó Fable 5.2, esfuerzo alto, solo el cambio del 20-nov-2026 (detener antes las instancias
anteriores). Un hallazgo grave, en `install.sh`, arreglado con sus pruebas. Lo demás se reprodujo
y se sostiene.

### El grave: `install.sh` dejaba pasar una instancia anterior viva una de cada tres veces

La comprobación era una foto de `pg_stat_activity`. Una instancia sin tráfico suelta sus conexiones
a los diez segundos (el pool de la app), y la revisión de salud de la imagen le abre una cada
quince: entre una y otra, la base no la ve. Y `docker compose stop app scheduler` no detiene una
instancia levantada a mano.

- **Medido**, en una actualización entera con Docker de `b00342e` a `66e615c` (proyecto e imagen
  propios), con una instancia anterior viva levantada con `docker compose run -d app`: con la app
  detenida, la pregunta dio cero sesiones en 13 de 40 muestras.
- **De punta a punta**, con una levantada con `docker run --network`: el guion se negó dos veces y
  al tercer intento, ocho segundos después, respaldó, construyó y arrancó la versión nueva con esa
  instancia todavía andando. El mensaje del guion invita a eso mismo ("espera y vuelve a correr").
- **Por qué es grave.** Es la única comprobación de la regla que eligió el equipo, y solo funcionaba si
  la instancia tenía una conexión abierta en ese instante: un parche donde cabía lo robusto.
- **El arreglo.** La base no abre ningún puerto hacia afuera (`compose.yaml`): le llega quien
  está en una de sus redes de Docker. Antes de mirar las sesiones, `install.sh` lista los
  contenedores andando en esas redes (`other_containers`). Pueden estar la base, el proxy y el
  respaldo de la instalación; cualquier otro lo nombra y no sigue, tenga o no una conexión abierta.
  Si no puede preguntar, tampoco sigue. No detiene nada: lo decide quien actualiza. La pregunta por
  las sesiones se queda, para lo que no es un contenedor de esas redes y para la consulta en curso
  que deja una instancia ya detenida.
- **Con el arreglo**, la misma corrida: con las dos instancias vivas se negó las tres veces que se
  corrió, nombrándolas; detenidas todas, terminó y la app respondió por el proxy. Las pruebas del
  guion pasan también con `dash`, que es el `/bin/sh` de una máquina Linux.
- **Qué supone y qué pasa si falla.** Que una instancia levantada a mano está en una de las
  redes de Docker de la base, que es como le llega por su nombre (`db`). No es el único camino:
  lo que corre en la máquina misma fuera de esas redes (un proceso del anfitrión, o un contenedor
  con `--network host`) llega en Linux a la dirección interna de la base, y también quien entre
  por un puerto que alguien le abrió en `compose.yaml`. Comprobado: un contenedor con
  `--network host` contesta `pg_isready` contra esa dirección. Esas instancias no se listan: para
  ellas queda la pregunta por las sesiones, con el mismo límite de antes (solo ve a quien tiene
  una conexión abierta), y después el error de la cola. Nada se pierde. Un contenedor ajeno en esa red (un monitor) hace que el guion se niegue
  hasta que se detenga: es a propósito, porque no hay cómo saber que no es la app.

### Lo que se reprodujo y se sostiene

- **Lo demás de `install.sh`**, en la misma corrida con Docker: con una sesión ociosa abierta se
  niega, no cambia nada (ni la versión anotada ni un respaldo nuevo) y `docker compose up -d`
  vuelve a levantar la versión anterior con su misma imagen; con un cliente muerto que dejó una
  consulta en curso se niega hasta que la consulta termina (80 segundos en la prueba) y después
  pasa. `mixto` es superusuario en la base, así que ve la aplicación de cada sesión.
- **`legacy_reappeared`**, con el almacén y el servicio reales de `b00342e` sobre la misma base:
  una instancia anterior que solo lee vuelve a crear el rol y se detecta (`role: true`,
  `tables: 0`); con el espacio reaparecido, recargar una tabla, quitar otra y borrar una conexión
  desde la versión nueva dejan intactas las tres copias del espacio (20 filas cada una), y
  `convert` y `retire` siguen fallando; borrada la marca, la cola retira y esas copias quedan sin
  dueña, con la nota. Por la tarea de la cola, con dos espacios y el reaparecido primero, el otro
  se convierte y se retira en la misma vuelta.
- **Sin retirar con una tabla sin decidir.** Con la fila en cada estado (`failed`, `loading` de
  hace dos horas, lista con la tabla sin número) y por cada salida (recargar, quitar la tabla,
  borrar la conexión): la salida funciona, la conexión lee la suya todo el tiempo, no se pierde
  nada, y después la cola retira y anota. Con la fila `loading` de hace menos de una hora ninguna
  de las tres se puede todavía (`conflict`, `loading`): es la regla de siempre de una carga en
  curso, y pasada la hora vale lo anterior. Ninguna conexión queda trabada.
- **El `it.fails` que pasó a `it`**: con el almacén de `04de88e` falla en su aserción de fondo (la
  cola no da error). Prueba lo que ahora se promete, que es otra cosa que lo que prometía el
  `it.fails`: no que la conexión lea la última carga, sino que la cola lo diga y no toque ninguna.

### Lo que queda, sin ser grave

- **La primera aparición en un espacio que nunca tuvo archivos no da error** (el PR lo anota).
  Reproducido: la instancia anterior carga, la cola convierte y retira sin avisar, y recién la
  recarga siguiente da `legacy_reappeared`. No se pierde nada (la conexión lee lo que dice su
  fila), pero nadie se entera de que hay una instancia anterior viva. Propuesta: que la cola anote
  como retirado todo espacio que no tiene lugar anterior, así cualquier aparición da error.
- **Mientras una tabla queda sin decidir no hay marca**, así que ahí una instancia anterior nunca
  da error: solo el aviso de cada hora (`legacy_unsettled`).
- **En serverless y a mano no hay comprobación equivalente**: la base ve al intermediario. Sigue
  siendo la regla, dicha en los documentos.
