# 0056. Quitar una conexión sin perder sus datos

Fecha: 2026-11-19. Estado: aceptada, revisada (ver "Cambios de la revisión"). Arreglo (hallazgo P1 de Codex en
otro cambio). Construye sobre el ADR 0052 (el descarte de subidas de otro cambio) sin deshacerlo. Toca una
ruta sensible (`apps/web/src/server/connections.ts`, y `connection-vault.ts` y `query-run.ts`, que
solo ganan una condición de lectura): lleva revisión propia.

## Qué pasaba

`deleteConnection` revisaba en una transacción corta que ningún dataset usaba la conexión, la
cerraba, quitaba las tablas del almacén y los trozos de cada subida, y solo después volvía a
revisar y borraba la fila. Si entre la primera revisión y el final alguien creaba un dataset sobre
ella, la segunda revisión rechazaba el borrado (`connectionInUse`), pero las tablas y los archivos
ya no existían: la conexión y su dataset seguían, sin datos, y el archivo original no se podía
volver a cargar. Quitar los datos antes de asegurar el borrado era el error; ninguna revisión
posterior lo deshace.

## Decisión

El borrado va en tres tiempos, y ninguno habla con el almacén dentro de una transacción:

1. **Marca** (transacción corta). Con la fila de la conexión tomada (`for update`) revisa lo de
   siempre (ningún dataset, ninguna tabla cargándose) y la marca "en borrado" (`connection.deleting_at`,
   más `deleting_by`, quien lo pidió). En la misma transacción pone en descarte todas sus subidas
   (`file_upload.discarding_at`, ADR 0052), así dejan de aceptar trozos, vistas previas y cargas.
   Si hay algo que quitar y falta con qué quitarlo (`files`, `store` o `logger`), se lanza dentro
   de la transacción: la marca se deshace y la conexión sigue a la vista.
2. **Datos** (sin transacción, se puede repetir). Quita las tablas (`removeMaterialization`: la
   tabla y después su fila; una tabla ya quitada no es error) y cada subida por el mismo camino del
   descarte del ADR 0052 (marca, objetos de su carpeta, fila, y `file_upload_gc` para la revisión
   tardía de la carpeta). Nada queda tomado en la base mientras se habla con el almacén.
3. **Fila** (transacción corta). Toma la fila, comprueba que ya no quedan tablas ni subidas y
   borra la conexión con su auditoría (`connection.deleted`, a nombre de `deleting_by`).

**Quién la ve.** Con la marca, la conexión ya no existe para nadie: `findRow` (ver, cambiar, probar,
borrar), `listConnections`, `listConnectionChoices`, la comprobación de dataset de `datasets.ts`,
`uploadSourceOf` (archivos: ver, subir, `removeTable`), la lectura del catálogo (`loadSummary`, que
ya no devuelve la última foto de una conexión marcada) y su lectura de la fuente, el alcance de conexión de
`cache-settings.ts` y `cache-invalidation.ts`, `sourceOf` de `query-run.ts` y la bóveda
(`connection-vault.ts`, que abre cada sesión a una fuente) dan "no encontrada". Solo `deleteConnection`
la sigue encontrando, para terminar. El nombre de una conexión en borrado queda libre (el índice
único del nombre pasa a ser parcial, `where deleting_at is null`).

**Qué la rechaza, en la base.** Un disparador (`connection_assert_live`, migración
`0027_connection_deleting.sql`) corre antes de insertar un `dataset`, un `file_upload` o una
`materialization`, antes de mover un dataset a otra conexión y antes de volver a poner una tabla en
`loading`. Toma la fila de la conexión (`for key share`, el mismo candado de la clave foránea) en
la transacción de la inserción y, si está marcada, rechaza con la restricción `connection_not_deleting`. Hay
dos órdenes posibles y los dos cierran:

- Gana la inserción: el borrado espera su `for update`, y al soltarse cuenta el dataset nuevo y se
  rechaza (`in_use`) sin haber tocado nada.
- Gana la marca: la inserción espera su `for key share`, y al soltarse ve la marca y se rechaza.

Es un disparador y no una revisión en cada ruta porque la fila de `materialization` se inserta
dentro de `materialize` (`@mixto/platform`), en su propia transacción: ninguna revisión de la app
puede compartirla. La app traduce el rechazo a "no encontrada" (`isConnectionDeleting`).

**Quién termina.** Si el proceso se cae o el almacén falla en el tiempo 2, la conexión queda
marcada (y oculta). Terminan el trabajo:

- pedir el borrado otra vez (`deleteConnection` sobre una conexión ya marcada salta la revisión y
  sigue desde donde quedó);
- la cola: la tarea `connection.delete_pending`, cada 5 minutos (`sweepDeletingConnections`,
  en `appJobsOf`). Va por turnos, de a `CONNECTION_DELETE_BATCH` (20): la que lleva más sin
  intentarse pasa primero y el intento se anota antes de empezar (`deletion_tried_at`), así una que
  siempre falla no tapa a las demás. La falla de una no corta el recorrido y queda en el registro
  (`connection.delete_failed`). Va a nombre de `deleting_by`; si esa persona se borró, de `null`.

## Qué supone y qué pasa si falla

- **Quien marca toma la fila con `for update` antes de contar.** El disparador usa
  `for key share`, que solo choca con `for update` (y con un cambio de columnas de clave): un
  `update` simple de `deleting_at` no esperaría a una inserción en curso. Hoy el único que marca es
  `deleteConnection`, que toma la fila primero; las pruebas cubren los dos órdenes. Quien agregue
  otra forma de marcar tiene que hacer lo mismo. (Se eligió `key share` y no `share` para no
  agregar esperas ni riesgo de bloqueo mutuo a lo que ya toma la clave foránea.)
- **Una subida que ya existía** no necesita el disparador: la marca la deja "en descarte" en la misma
  transacción, y `putPart`, `completeUpload`, `previewUpload` y `loadUpload` ya rechazan lo que está
  en descarte (ADR 0052).

- **Dos pasadas a la vez** (quien reintenta y la cola) no se estorban entre sí: cada paso es
  idempotente (`drop table if exists`, `delete` de un objeto que no existe, una tabla que la otra
  ya quitó se salta) y el reclamo de una subida lo gana la última que llega, como en el ADR 0052.
  Si una termina sin que la otra haya quitado todo, la fila no se borra: responde `conflict`
  (`in_progress`) y la cola o el reintento la terminan. Nunca se borra una conexión con datos.
  Lo que sí puede pasar, y queda abierto (es del almacén): una pasada que se detiene entre
  leer la fila de una tabla y quitarla puede quitar después la tabla que **otra** conexión cargó
  con el mismo nombre. Ver "Cambios de la revisión", punto 3. (Desde el ADR 0064 ya no: cada
  conexión quita en su propio esquema, y la reproducción, que era `it.fails`, pasó a `it`. El
  mismo nombre dentro de una conexión sigue siendo de otro cambio.) (Cerrado en el [ADR 0069](0069-la-baja-con-su-fila-y-cancelar-en-el-servidor.md): la
  tabla y la fila se quitan juntas.)
- **El aislamiento.** Revisar con la fila tomada solo sirve si lo que se cuenta después de esperar
  el candado es lo que hay en ese momento. Por eso las dos transacciones del borrado (la marca y
  la fila) fijan READ COMMITTED ellas mismas (`DELETION_TX`) y no dependen de cómo parta la sesión
  (ver "Cambios de la revisión", punto 1). Del otro lado, quien inserta puede correr en cualquier
  modo: en READ COMMITTED el disparador vuelve a leer la fila ya marcada y rechaza; en REPEATABLE
  READ o SERIALIZABLE, tomar una fila que cambió después de la foto termina en un error de
  serialización (`40001`): la inserción se rechaza, sin perder nada. Los dos casos tienen prueba.
- **Una carga "vieja" que en verdad sigue viva** (más de `MATERIALIZATION_STALE_LOAD_MS`, 1 hora)
  no cuenta como carga en curso, y puede volver a escribir su tabla después de quitada. Es el
  supuesto de tiempo que ya existía; este arreglo no lo cambia. Lo peor que pasa es una
  tabla sin fila en el almacén, no un dataset sin datos. (Cerrado en el [ADR 0069](0069-la-baja-con-su-fila-y-cancelar-en-el-servidor.md): una carga
  vieja que llega después de la baja ya no encuentra su fila y no pone su tabla.)
- **El borrado de datos no se deshace.** Una vez marcada, la conexión solo avanza hacia borrarse.
  Si la persona se arrepiente después de la marca, no hay vuelta; antes de la marca el borrado se
  rechaza y nada se tocó.

## Lo que cuesta

- Tres columnas y un índice parcial en `connection`, un índice único que se vuelve parcial y un
  disparador sobre tres tablas. Cada inserción de un dataset, una subida o una tabla toma además
  `for key share` sobre la fila de su conexión (lo mismo que ya pide su clave foránea).
- La persona que pide el borrado y falla el almacén recibe el error, y la conexión desaparece de
  la lista aunque falte quitar sus datos. La pantalla no muestra todavía "en borrado" (queda abierto).
- Una conexión nueva con el mismo nombre se puede crear mientras la vieja se termina de quitar,
  pero no puede cargar una tabla con el mismo nombre de una que la vieja todavía no quitó
  (`table_taken`) hasta que termine.

## Para las tareas que siguen

- **Una operación nueva sobre una conexión** (leerla, usarla, colgarle algo) tiene que ignorar las
  que tienen `deleting_at`. Las lecturas por id de `connection` ya lo hacen; una nueva que olvide
  `isNull(connection.deletingAt)` mostraría una conexión a medio quitar. Lo que cuelga de ella con
  una clave foránea lo rechaza el disparador, al crearse y al moverse de conexión. Una tabla
  nueva que cuelgue de `connection` no depende de que alguien se acuerde: la prueba
  `packages/db/src/connection-live.test.ts` recorre el catálogo de la base y falla hasta que la
  tabla tenga su disparador (en una migración nueva, ADR 0048) o quede exenta ahí, con su razón.
- **Mover o borrar datos en el almacén** de una conexión hay que hacerlo después de asegurar que lo
  que lo justifica no se puede deshacer: primero la marca (o una decisión equivalente), después la
  E/S, y la fila al final.
- **Almacén** conviven con esto: la carga vieja y viva es de ese issue. (Cerrados
  en el [ADR 0069](0069-la-baja-con-su-fila-y-cancelar-en-el-servidor.md).)
- **El almacén es del espacio** (resuelto en el ADR 0064: cada conexión tiene su esquema y su
  rol, y quitarla los borra). Las tablas de las conexiones de archivos viven todas en el mismo
  esquema del espacio, y una consulta por una conexión de archivos lee las de las otras (lo dice
  `connectionsSharingData` en `data-access.ts`). Comprobado: mientras una conexión se quita, otra
  conexión de archivos sigue viendo sus tablas, y un dataset de la otra que las consulte pierde sus
  datos al quitarse. Es del diseño del almacén, no de este arreglo, y queda abierto.
- **Pantalla**: mostrar las conexiones "en borrado" (y reintentar) no está hecho; sería una
  columna `deleting` en `ConnectionSummary` con sus claves es y en.

## Cambios de la revisión

Revisión propia (Fable 5.2, esfuerzo alto, 2026-11-19). Las tres condiciones de
"terminada" se comprobaron de nuevo: la prueba del issue falla sobre main (`8f2c756`) con el mismo
error y pasa con el arreglo.

1. **Grave, arreglado: la marca dependía del aislamiento de la sesión.** El ADR decía que en otro
   modo de aislamiento "la inserción se rechaza, sin perder nada". Es cierto para quien inserta,
   pero no para quien borra. Con la sesión del borrado en REPEATABLE READ o SERIALIZABLE (basta
   que la instalación ponga `default_transaction_isolation` en su base o en su rol), si un dataset
   se confirmaba mientras el borrado esperaba la fila, el borrado contaba con la foto de antes de
   esperar: no lo veía, marcaba, quitaba las tablas y después no podía borrar la fila. Quedaban el
   dataset sin datos y la conexión en borrado para siempre: el escenario del issue, entero.
   Arreglo: las transacciones de la marca y de la fila fijan `read committed` (`DELETION_TX`, en
   `connections.ts`). Prueba: `connection-delete.test.ts`, "con la sesión en repeatable read" y
   "en serializable"; las dos fallan sin el arreglo.
2. **El disparador ya no depende de que alguien se acuerde.** `connection-live.test.ts` recorre
   `pg_constraint`: cada clave foránea hacia `connection` tiene que pasar por el disparador, al
   insertar y al cambiar de conexión, o estar exenta en la prueba con su razón. Al escribirla
   salieron dos cosas. La clave de `file_upload` es en cascada: su disparador no evita una conexión
   trabada sino objetos sueltos en el almacén de archivos, así que "sin cascada" no era la regla
   correcta. Y faltaba el caso de mover una subida o una tabla hacia una conexión marcada (hoy
   ningún código lo hace): se agregaron `file_upload_connection_moved_live` y
   `materialization_connection_moved_live` a la migración 0027, corregida en su lugar porque
   todavía no estaba en main.
3. **Grave, quedó abierto entonces y ya está cerrado
   ([ADR 0064](0064-archivos-cada-conexion-con-sus-tablas.md)). Es del almacén: dos pasadas
   y una tercera conexión.** Si una
   pasada del borrado se detiene entre leer la fila de una tabla y su `dropTable`, otra pasada
   termina el borrado y otra conexión carga una tabla con el mismo nombre, la primera, al seguir,
   quita la tabla de la otra conexión: su fila queda `ready` y la tabla no existe. Se reproduce
   igual sobre main con dos borrados a la vez; lo que este arreglo cambia es que la cola vuelve
   rutina la segunda pasada. La causa es que `removeMaterialization` quita por nombre sin nada que
   pruebe que el nombre sigue siendo de su fila, que es el punto 1 de otro cambio. No se arregló aquí:
   lo que cabía en este PR era un reclamo con plazo o un candado de sesión, y ninguno aguanta una
   pasada que sigue viva después de darse por muerta. Propuesta para otro cambio: que la baja sea
   condicional a la identidad de la tabla (el almacén guarda el número de carga junto a la tabla y
   `dropTable` lo exige), o que tabla y fila se quiten bajo el mismo candado. La reproducción
   queda en `connection-delete.test.ts` como `it.fails`: el día que otro cambio lo cierre, avisa.
4. **Grave, quedó abierto entonces y ya está cerrado
   ([ADR 0064](0064-archivos-cada-conexion-con-sus-tablas.md)). Era decisión de producto: el
   almacén compartido.** Reproducido: una
   conexión de archivos A sin datasets y otra B con un dataset que lee una tabla de A; quitar A se
   acepta y el dataset de B queda sin su tabla. Pasa igual sobre main. No se arregló aquí porque
   contar los datasets de las conexiones que comparten el almacén no cierra el caso: el disparador
   toma solo la fila de la conexión del dataset (un dataset que se crea en B no espera la marca de
   A), la base no sabe qué conexiones comparten (la familia vive en el registro de la app), y B
   sigue viendo las tablas de A hasta que se quitan. Además cambia qué se puede borrar: con esa
   regla, A no se podría quitar mientras B tenga cualquier dataset, lea o no sus tablas. Propuesta:
   decidir primero la regla (por ejemplo, que la base sepa de qué tablas depende cada dataset, o
   que las tablas sean de la conexión y no del espacio) y construirla como tarea propia.
5. **La carga vieja que sigue viva: este arreglo no la empeora.** Con una carga de hace más
   de una hora todavía corriendo, quitar la conexión deja lo mismo en main y aquí: la conexión y
   la fila se van, y cuando la carga termina queda una tabla sin fila en el almacén. No hay camino
   nuevo por el que vuelva con fila. Esa tabla suelta la puede leer otra conexión de archivos del
   espacio: va con otro cambio.
