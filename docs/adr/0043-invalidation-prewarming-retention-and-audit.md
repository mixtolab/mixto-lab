# 0043. Invalidación a mano, precalentado, retención del historial y auditoría de F1

Fecha: 2026-11-19. Estado: aceptada, revisada. Tarea 19 de F1. Lo marcado como propuesta no estaba pedido.

Lo pedido: invalidar la caché a mano, precalentar, una retención configurable del historial de
ejecuciones (90 días por defecto) y la lista de acciones de auditoría de F1. Queda terminada
cuando cada acción aparece en la auditoría y la limpieza corre por la cola.

## Decisión

### Invalidar a mano

`invalidateQueryCache` (ADR 0041) ya cambiaba la generación de un alcance. Ahora tiene sus
rutas, su permiso, su auditoría y su pantalla (`cache-invalidation.ts`):

| Alcance         | Ruta                                                   | Permiso               |
| --------------- | ------------------------------------------------------ | --------------------- |
| Un dataset      | `POST /api/w/[slug]/datasets/[id]/cache/invalidate`    | `query.edit`          |
| Una conexión    | `POST /api/w/[slug]/connections/[id]/cache/invalidate` | `connection.manage`   |
| Todo el espacio | `POST /api/w/[slug]/cache/invalidate`                  | `workspace.configure` |

- Se usan permisos que ya existen: ninguno nuevo, así que el contrato del ADR 0006 no cambia.
  Cada alcance pide lo mismo que pide elegir su política de caché; el espacio entero pide
  `workspace.configure` (propuesta).
- El dataset o la conexión tienen que ser del espacio: si no, `not_found` y sin fila de
  auditoría.
- **La fila y el cambio van juntos.** Dentro de una transacción: permiso, comprobar el objetivo,
  `recordAudit` y, al final, cambiar la generación. Si la caché falla, la transacción se deshace
  y no queda una fila que diga lo que no pasó. (Si la base falla justo después de cambiar la
  generación, queda invalidado sin fila: es el lado seguro.)
- Acción de auditoría: `cache.invalidated`, con `entityType` `dataset`, `connection` o
  `workspace` (para el espacio entero) y `after: { scope }`.
- Pantalla: un botón en la pestaña Caché del dataset, otro en el detalle de la conexión y otro
  al pie de la lista de conexiones (el espacio entero, solo para quien tiene
  `workspace.configure`). Los textos van por las claves `cacheInvalidate.*`.

### Precalentado

Un dataset puede marcarse para que la cola recalcule su **versión publicada con los valores por
defecto** apenas vence lo guardado (`prewarm.ts`).

- **No hay un actor del sistema** (ADR 0006), así que corre como una persona: quien lo encendió,
  que queda guardada en `dataset.prewarm_user_id` (migración 0025). `runQuery` la vuelve a leer en
  cada corrida. Si ya no es miembro o ya no puede editar consultas, el dataset se salta, se anota
  en el registro (`query.prewarm.skipped`) y se vuelve a mirar en una hora. La pantalla avisa
  ("no se está precalentando") y propone volver a encenderlo.
- **El alcance es el de esa persona.** La llave lleva la decisión de acceso (ADR 0032): con una
  política de acceso, el precalentado deja listo lo de quien lo encendió, y quien tenga otro
  alcance sigue yendo a la fuente. Sin política, todos comparten. Hay una prueba de las dos cosas.
- **Corre igual que el camino directo:** mismos límites de la instalación y de la conexión, sin
  `background`, para que la llave sea la que pedirá un lector (con otros límites calentaría una
  llave que nadie pide).
- **Qué mira y cuándo.** Una tarea de la cola, cada minuto (`query.prewarm`). Toma hasta 10
  datasets por vuelta (`for update skip locked`: dos instancias a la vez no toman el mismo) y
  mueve su próximo turno en la misma transacción. Con `cache: "fill"`, `runQuery` calcula solo si
  no hay nada vigente bajo la llave; si hay, o si la política que rige no guarda nada, lanza
  `QueryPrewarmSkipped` y **no anota ninguna ejecución**: un minuto sin novedad no llena el
  historial. Lo que sí calcula queda con `origin: "prewarm"` y pasa por el aviso de cambio de
  esquema (ADR 0038), que es lo que se pedía: detectarlo antes de que lo vea un lector.
- **Fallas.** Una consulta que falla queda como ejecución fallida y el dataset espera 15 minutos
  (un dataset roto no deja 1.440 filas al día). Sin política que guarde: 10 minutos.
- **Solo la versión publicada**, con los valores por defecto de sus parámetros. Un parámetro sin
  valor por defecto falla en cada intento (cada 15 minutos) y queda a la vista en el historial.
- Encender o apagar deja `dataset.prewarm_changed` (antes y después, con quién). Pedirlo es
  `query.edit`. Cada vez que alguien lo enciende pasa a ser el dueño de la ejecución.
- Ruta: `PUT /api/w/[slug]/datasets/[id]/cache/prewarm` con `{ "enabled": true }`; la ficha de la
  caché (`GET .../cache`) trae `prewarm: { enabled, byUserId, active }`.

### Retención del historial

- Variable `QUERY_RUN_RETENTION_DAYS` (90 por defecto, de 1 a 3650). La limpieza horaria
  (`housekeeping`) borra de `query_run` lo que pasó la retención por `created_at`, en lotes de
  5.000 y hasta 20 vueltas por corrida: lo que quede lo toma la hora siguiente.
- **Corre por la cola**: es la tarea `housekeeping` de la instalación, con su corrida en
  `job_run`. La retención llega por `handleTick` → `tick` → `housekeeping`.
- Deja `query_run.pruned` por cada espacio y cada lote al que se le borró algo (`{ runs,
  olderThan, retentionDays }`, sin autor: la hizo la tarea). Con el historial al día es una fila
  por hora y por espacio; con un atraso grande, hasta 20 en esa hora. Una limpieza que no borra
  nada no deja fila.
- Esto acota lo que el ADR 0031 y el 0036 dejaron dicho: el mensaje de la fuente puede repetir un
  valor, y el historial lo guarda; ahora no lo guarda más de la retención.

### Subidas viejas por la cola

La limpieza de subidas que no se terminaron o no se cargaron (ADR 0040) pasa de "al subir otro
archivo a la misma conexión" a una tarea de la cola cada hora (`file_upload.sweep`), en todos los
espacios, hasta 200 por vuelta. Borra los trozos y la fila, y deja `file_upload.expired` por cada
una (sin autor). La limpieza al subir sigue, con la misma función, y también deja su fila. No
quita las subidas de una conexión que tiene una carga en curso (revisión, propuesta: ver "Cambios
de la revisión").

### Tareas de la app en la cola de la instalación

`tick` conocía solo las tareas de la instalación. Ahora acepta `appJobs` (una definición y su
programación) y las crea y corre por la misma tabla `job` y `job_run`: toma exclusiva, tiempo
máximo, fallas y abandono, sin un mecanismo aparte. La app las arma en `appJobsOf` (`tick.ts`),
con lo que ya trae la cola de consultas largas.

### La lista de acciones de auditoría de F1

La lista cerrada (`AUDIT_ACTIONS`) suma, con su texto en español e inglés:

| Acción                         | Cuándo                                                             |
| ------------------------------ | ------------------------------------------------------------------ |
| `cache.invalidated`            | Alguien invalida la caché de un dataset, una conexión o el espacio |
| `connection.tested`            | Se prueba una conexión guardada (`{ ok }`, sin el diagnóstico)     |
| `connection.catalog_refreshed` | Se lee el catálogo de una conexión (`{ resources, truncated }`)    |
| `dataset.prewarm_changed`      | Se enciende o se apaga el precalentado                             |
| `query_run.pruned`             | La limpieza borra historial vencido                                |
| `file_upload.expired`          | La limpieza quita una subida vencida                               |

Junto con las de las tareas 3, 5, 12, 13, 14, 16 y 17 (`connection.*`, `dataset.*`,
`data_access.*`, `materialization.*`, `dataset.schema_changed`, `file_upload.*`), son todas las de
F1. Las filas nunca llevan secretos, valores de parámetros ni filas de resultados. Una prueba
comprueba que cada acción de la lista tiene su texto en los dos idiomas.

Lo que **no** se audita, y por qué (propuesta): leer el catálogo guardado y ejecutar una consulta
(el historial `query_run` ya es su rastro), y **cancelar una consulta larga**, que el ADR 0034
dejó a esta tarea: cancelar lo que uno mismo pidió no cambia la configuración, y queda en el
registro (`query.job.cancel_requested`).

## Para las tareas que siguen

- **F2 (páginas):** una página que lea un dataset con precalentado encendido recibe de la caché lo
  que dejó la cola, si su alcance de acceso es el de quien lo encendió. Si se quiere que el
  precalentado sirva a todos los alcances, hay que decidir con qué alcance se calienta (hoy, el de
  una persona).
- **F4 (refrescos programados):** el precalentado es "recalcular al vencer"; la programación fina
  (a esta hora, con estos valores) es de F4. Puede reemplazar `prewarm_next_at` por su propio
  calendario sin cambiar `runQuery` (`cache: "fill"`).
- **Lectura periódica del catálogo por la cola** (ADR 0037): no se hizo. `appJobs` es el lugar.
- **Tarea 24 (carga):** medir el costo de la tarea de precalentado con muchos datasets (hoy, 10 por
  minuto, uno tras otro) y de la limpieza con una instalación que genera más de 100.000
  ejecuciones al día (el tope es 100.000 por hora).
- **Otra acción de auditoría nueva:** va a `AUDIT_ACTIONS` con su texto en los dos idiomas.
- **Cambiar la forma de una columna de `dataset`** que cuente al precalentado exige su migración;
  no hay documento nuevo guardado, así que no hay versión de esquema que subir (ADR 0005).

## Propuestas (no estaban pedidas)

- Permisos de la invalidación (`workspace.configure` para el espacio entero).
- Precalentar con el alcance de quien lo enciende, sin actor del sistema.
- Esperas de 1, 10 y 15 minutos, 10 datasets por vuelta, 5.000 filas por lote de limpieza.
- `connection.tested`, que el registro interno pedía ("prueba") y no existía.
- No auditar la cancelación de una consulta larga.
- `QUERY_RUN_RETENTION_DAYS` por instalación, no por espacio.

## Lo que no cubre (queda abierto)

- **"Servir y refrescar"** (entregar lo vencido mientras se refresca): no está; el ADR 0041 lo
  dejaba a esta tarea o a F4. El precalentado cubre el caso de quien lo enciende; no el de un
  lector que llega justo en el vencimiento.
- **Un listado del historial** (`query_run`) y quién ve el campo `error`, que puede repetir un
  valor de la fuente (ADR 0031 y 0036): no hay pantalla ni ruta, así que no hubo qué decidir. Quien
  las escriba tiene que decidirlo; la retención solo acota cuánto dura.
- **La carrera del trozo** (ADR 0040): un trozo que llega justo cuando la limpieza descarta su
  subida puede quedar sin dueña en el almacén de archivos. No se cerró: pide tomar la fila de la
  subida al guardar cada trozo.
- **El análisis previo de una carga** (revisión): mientras se lee el archivo para averiguar los
  tipos todavía no hay fila `loading`, así que una subida que justo cumple las 24 horas puede
  perder sus trozos en esa ventana. Cerrarlo pide que `loadUpload` deje una marca antes de abrir
  el archivo.
- **La lectura periódica del catálogo** (ADR 0037).
- **El precalentado no distingue "valores por defecto" de "los más usados"**: calienta solo la
  llave de los valores por defecto.
- Una limpieza de historial muy grande (más de 100.000 filas vencidas) tarda varias horas en
  ponerse al día.

## Cómo se prueba

- `cache-operations.test.ts` (21; eran 18 al entregar), con la base de verdad, la caché de Postgres y una fuente que
  cuenta consultas: invalidar cada alcance vuelve a la fuente solo en su alcance; cada
  invalidación deja su fila con su autora; quien no puede (lector, editor sobre una conexión o
  sobre todo, objetivo de otro espacio) no invalida ni deja fila; si la caché falla, no queda
  fila. Precalentado: calcula lo vencido y otra persona del mismo alcance lo recibe de la caché
  sin otra consulta (con el control sin precalentar); no deja filas mientras lo guardado vale; al
  vencer vuelve a calcular; se recompone tras invalidar; dos instancias a la vez, una consulta;
  no mira lo no publicado ni lo que no guarda; quien lo encendió ya no es miembro; una falla
  espera 15 minutos; con una política de acceso, otro alcance no recibe lo calentado. Desde la
  revisión: quien perdió el permiso espera una hora, sin política que guarde espera diez minutos
  y una señal cancelada no calcula nada.
- `retention-and-audit.test.ts` (14; eran 11), por `handleTick`, que es por donde corre la cola: 91 días
  se va y 89 queda; con 30 días se va lo de 40; por espacio y en más de un lote (5.200 filas);
  `housekeeping`, `query.prewarm` y `file_upload.sweep` dejan su corrida en `job_run`; la subida
  vencida y sus trozos se van, la reciente y la ya cargada quedan; probar y leer el catálogo
  dejan su fila sin datos de la fuente (ni con una prueba que falla); cada acción tiene su texto
  en los dos idiomas; y, desde la revisión, la limpieza de subidas no toca la de una conexión con
  una carga en curso (sí la de una carga trabada pasado su plazo, ni la de otra conexión).
- `connection-boundary.test.ts`: `prewarm.ts` entra a la lista de quienes llaman al motor.
- `jobs.test.ts`, `dataset-client.test.ts` y `datasets-ui.test.tsx`: el conteo nuevo de la
  limpieza, las rutas del cliente y el botón en los dos idiomas.
- `e2e/cache.spec.ts` (+1): desde la pantalla y la API de la app construida, invalidar un dataset,
  una conexión y todo; un dataset ajeno da 404; encender el precalentado y, con una llamada del
  programador, el siguiente lector recibe lo calentado de la caché; la auditoría muestra las cuatro
  invalidaciones y el cambio de precalentado.

## Cambios de la revisión

Revisión en frío, a ciegas, de esta construcción y de otra de la misma tarea que no entra a
`main` (el piloto de la tarea 19). Nada grave: la condición de terminada se cumple (cada acción
nueva aparece en la auditoría y la limpieza corre por la cola, por `handleTick`). Lo que sigue
son menores; lo marcado como propuesta no estaba pedido.

Comprobado sin dejar nada en el repo: se quitó de a una cada fila de auditoría nueva (las seis),
el paso de la retención y de las tareas de la app por `handleTick`, y 14 defensas del precalentado
y de la invalidación. Todas hacían fallar alguna prueba salvo cuatro (abajo), que ya la tienen.

1. **La limpieza de subidas no quita las de una conexión con una carga en curso** (propuesta). La
   subida que se carga no lleva `table_name` hasta el final, así que desde fuera es igual a una
   abandonada: una que justo cumplía las 24 horas perdía sus trozos y su fila a mitad de la
   carga. Ahora `sweepStaleUploads` salta las de una conexión con una fila `loading` iniciada
   hace menos de `MATERIALIZATION_MAX_LOAD_MS`; una fila trabada más allá de ese plazo no frena a
   nadie. Cubre la carga a la base, no el análisis previo (arriba, "Lo que no cubre"). Prueba
   escrita antes, que falló sin el arreglo; otras dos fijan que una carga trabada y la de otra
   conexión no protegen.
2. **Cuatro defensas del precalentado sin prueba** (propuesta de pruebas, sin cambio de código):
   la espera de una hora de quien perdió el permiso, la de diez minutos sin política que guarde,
   la señal cancelada y la comprobación de `query.edit` antes de ejecutar. Quitar cualquiera de
   las cuatro no hacía fallar nada; ahora cada una tiene su prueba y falla sin su defensa.
3. **Una clave de texto sin uso** (`cache.prewarm.enabledBy`), quitada de es y en.
4. **El ADR decía de menos**: eran 18 pruebas en `cache-operations.test.ts`, no 17, y la limpieza
   del historial deja una fila por espacio **y por lote**, no una por espacio.

Anotado, sin cambio:

- **`query_run.pruned` es una fila por hora y por espacio, para siempre.** La auditoría no tiene
  retención y esa fila es de mantención, no de un cambio de nadie: con el tiempo empuja hacia
  abajo las filas que sí lo son. Se puede filtrar por acción. Si estorba, se puede dejar una por
  día. Decide el equipo.
- **Cada prueba de conexión deja una fila**, y se puede probar muy seguido (la prueba tiene su
  límite de intentos, no el de la auditoría).
- **Un parámetro sin valor por defecto** falla en cada intento del precalentado (cada 15 minutos).
  Queda a la vista en el historial, pero la pantalla no lo avisa.
- Con un entorno de pruebas justo de conexiones (100 en el Postgres de prueba), una de las
  cuatro corridas completas de `pnpm test` hechas en la revisión falló en
  `query-cache-files.test.ts` por "remaining connection slots": no toca esta tarea y pasó en las
  otras tres.
