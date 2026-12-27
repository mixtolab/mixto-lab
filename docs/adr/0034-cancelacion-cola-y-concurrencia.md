# 0034. Cancelación, consultas largas por la cola y concurrencia por conexión

Fecha: 2026-11-18. Estado: propuesta del constructor, revisada el mismo día por otra sesión con
el modelo revisor del plan; lo que cambió la revisión está en "Cambios de la revisión", al
final. Tarea 11 de F1. Lo marcado como propuesta no estaba pedido.

Lo pedido: cancelar una consulta hasta la fuente, que una consulta larga corra por la cola de F0
y se consulte por su número (igual en modo servidor y en serverless), y un máximo de consultas
simultáneas por conexión con una cola corta, para que una página con veinte widgets no agote la
fuente. Queda terminada cuando una consulta de varios minutos termina en modo serverless y se
puede cancelar. De la tarea 9 (ADR 0031): el ajuste de límites por conexión entra en
`narrowLimits`.

## Decisión

### Concurrencia por conexión

- **Un lugar por consulta que corre.** Tabla `query_slot` (migración 0021): una fila por consulta
  que ocupa la conexión (`running`) o espera su turno (`waiting`). Se toma y se suelta en
  transacciones cortas, bajo el bloqueo de la fila de la conexión. No hay candados de sesión, ni
  memoria compartida, ni transacciones abiertas mientras la fuente trabaja: sirve con varias
  instancias y con el intermediario de conexiones en modo transacción (ADR 0017). Cada fila vence
  sola, así un proceso que se cayó no deja la conexión ocupada: la que corre, al tiempo de la
  consulta más un margen; la que espera, a los 5 s si quien espera deja de renovarla (cambió en
  la revisión).
- **Cola corta, en orden de llegada.** La que no cabe espera su turno, mirando cada 25 a 250 ms,
  hasta `QUERY_QUEUE_WAIT_SECONDS` (30); con `QUERY_QUEUE_MAX` (16) esperando, la siguiente no
  entra. En los dos casos la respuesta es 429 `rate_limited` con `reason: "connection_busy"` y
  `cause: "queue_full" | "queue_timeout"`. Una consulta nueva no se le adelanta a las que
  esperan. Quien cancela mientras espera sale con `cancelled` y deja su turno.
- **El tope.** `QUERY_MAX_CONCURRENT` (4) es el techo de la instalación; cada conexión puede
  bajarlo (`connection.query_max_concurrent`), nunca subirlo. El tiempo de espera en la cola no
  cuenta en el tiempo de la consulta: este empieza al tener lugar.
- **Dónde va en el motor.** Es el paso 7, justo antes de abrir la sesión. Lo que salga de la
  caché (tarea 10) no pasa por aquí.

### Límites por conexión

- Cinco columnas con valor entero desde 1, vacías por defecto, en `connection`: filas, segundos,
  megabytes de resultado, gigabytes leídos y consultas a la vez. Columnas y no un documento, así
  no cae en la versión de esquema de los documentos (ADR 0005).
- Entran por `narrowLimits(techo, conexión, petición)`: el menor de cada uno. Una conexión con
  más que la instalación queda en el techo.
- El tiempo de la conexión vale para las consultas que esperan la respuesta; las de segundo
  plano tienen el suyo (abajo).
- Se cambian por `PATCH /api/w/[slug]/connections/[id]` con `queryLimits` (`null` quita uno) y
  por una sección nueva de la pantalla de la conexión. Quedan en la auditoría de la conexión.

### Consultas largas por la cola

- **Tres rutas.** `POST /api/w/[slug]/queries/jobs` (mismo cuerpo que `queries/run`; responde 202
  con el número), `GET .../queries/jobs/[jobId]` (estado y, si terminó bien, el resultado) y
  `POST .../queries/jobs/[jobId]/cancel`. `queries/run` sigue igual: espera la respuesta dentro
  de la petición y su tiempo máximo es `QUERY_TIMEOUT_SECONDS`.
- **Se revisa al pedir.** Permiso (`query.edit`), parámetros y filtro de solo lectura corren al
  pedir, con los mismos pasos 1 a 4 de la ejecución (`prepareRun`): un pedido que no vale
  responde su error en ese momento. Lo que se guarda es lo ya resuelto (la versión del dataset
  que se revisó, no la que esté publicada cuando le toque a la cola).
- **Una sola ejecución, un solo número.** El número del trabajo es también el de su fila en
  `query_run` (`runId`). La ejecución es `runQuery`, el mismo camino de siempre: el historial se
  escribe una vez, con la duración de todas las llamadas.
- **Tabla `query_job`.** Estado compartido entre instancias: `queued`, `running`, `succeeded`,
  `failed`, `cancelled`; quién la tomó y hasta cuándo (`lease_until`); `run_after`; el lugar que
  ocupa; el comprobante de la fuente; la marca de cancelar; cuándo se corta por tiempo
  (`deadline_at`); dónde quedó el resultado y cuándo vence.
- **La cola es el punto de entrada de tareas.** Cada llamada a `/api/internal/tick` (ADR 0012)
  corre, junto con las tareas de la instalación y sin que unas esperen a las otras, lo que
  `runQueryJobs` tome: lo pendiente, con `FOR UPDATE SKIP LOCKED` y una toma con vencimiento. Dos
  instancias no toman la misma. No se usa la tabla `job`: allí cada tarea tiene una corrida
  abierta a la vez y un tope fijo de cinco minutos, y una consulta larga es una fila por pedido.
- **En modo servidor, sin esperar a la llamada.** El proceso sigue vivo después de responder:
  `kickQueryJobs` toma lo pedido de inmediato (a lo más ocho a la vez por proceso). En serverless
  lo que corre después de responder se corta, así que no se hace: empieza en la llamada siguiente
  del programador (ADR 0017).
- **Dos caminos, según lo que sepa hacer la fuente:**
  1. **Con `async_jobs`** (ADR 0022). Una llamada lanza la consulta (`start`) y guarda el
     comprobante; cada llamada siguiente pregunta (`check`) y la que la ve terminada recoge el
     resultado (`collect`) con el mismo recorrido de límites y normalización de `executeQuery`,
     que se reutiliza tal cual dándole un `execute` que llama a `collect`. Ninguna llamada dura
     más que unos segundos: termina en serverless con cualquier tiempo máximo por función. Si el
     proceso se queda vivo, espera en el mismo proceso. Cancelar es `stop`.
  2. **Sin `async_jobs`** (Postgres, por ejemplo). La llamada que la toma la ejecuta entera. **La
     consulta no puede durar más que esa llamada**: en serverless, el tiempo máximo por función
     de la plataforma manda (ADR 0017). Una función cortada deja la consulta fallida como
     interrumpida (`abandoned`) y no se vuelve a lanzar sola: sería ejecutar dos veces algo que
     la fuente puede seguir corriendo. Cada llamada toma una sola consulta entera
     (`WHOLE_RUNS_PER_TICK`).
- **La cadena de tiempos de una consulta larga.** Techo `QUERY_JOB_TIMEOUT_SECONDS` (900), que
  una petición puede bajar con `limits.timeoutMs`; el tiempo corre desde que tiene lugar en la
  conexión, no desde que se pidió. El lugar vence a ese tiempo más 30 s y un margen; la toma
  dura un minuto y quien corre la consulta la renueva mientras vive (cambió en la revisión). El
  programador (`deploy/scheduler.mjs`) espera 330 s por llamada por defecto: para consultas más
  largas hay que subir `TICK_TIMEOUT_SECONDS`.
- **Si la conexión no tiene lugar**, la consulta vuelve a la cola con su turno (reintento en 3 s)
  en vez de esperar dentro de la llamada; si pasa su tiempo máximo esperando, falla con
  `rate_limited`.

### Cancelación

- **De una petición que espera** (`queries/run`): cerrar la pestaña o cortar la petición activa
  la señal, que llega hasta la fuente donde el conector declara `cancel` (ya estaba, ADR 0031 y
  0026). El editor suma un botón Cancelar que corta la petición. Queda como `cancelled` en el
  historial. Hay recorrido que lo comprueba contra Postgres de verdad: la consulta deja de
  aparecer en `pg_stat_activity`.
- **De una consulta larga:** la ruta de cancelar cierra al instante lo que no empezó; en lo que
  corre, deja una marca (`cancel_requested_at`) y adelanta `run_after`. Quien la corre mira la
  marca cada segundo (`CANCEL_POLL_MS`) y activa la señal: lo corta en la fuente (con `cancel`)
  o llama a `stop` (con `async_jobs`, en la llamada siguiente). Funciona venga de otra
  instancia, porque lo único compartido es la fila.
- **Lo que queda.** `cancelled` en `query_job` y en `query_run`, el lugar suelto, el
  comprobante borrado.

### Lo que se guarda, y quién lo ve

- **La consulta pedida va sellada** con la caja de los secretos (contexto `query-job/<espacio>/
  <número>`) porque lleva los valores de los parámetros, que ADR 0031 no deja guardar en claro.
  Se borra (columna vacía, con una regla de la base que lo exige) apenas la consulta termina,
  de cualquier manera. Lleva su versión (`request_version`); una instancia que no la conoce no la
  toma.
- **El resultado** queda en el almacén de archivos (`query-jobs/<espacio>/<número>.json`, con su
  versión) y no en la base, y vence a las `QUERY_JOB_RESULT_HOURS` (24); cada llamada de tareas
  borra lo vencido, y cada diez minutos los archivos huérfanos (una conexión borrada se lleva sus
  filas). Mientras no vence se puede pedir las veces que haga falta.
- **Solo quien la pidió** ve el estado y el resultado y puede cancelar, y mientras siga pudiendo
  ejecutar consultas (`query.edit`): los resultados dependen de las variables de contexto de
  cada persona. Para cualquier otra, 404.
- **Se autoriza otra vez al correr**: si quien pidió ya no es miembro o ya no puede ejecutar, la
  consulta falla con `forbidden` sin tocar la fuente (y, como no pasó la autorización, sin fila
  en el historial).
- **El historial (ADR 0031, paso 9).** Toda consulta pedida que pasó la autorización deja su fila
  en `query_run`, con el número del trabajo: la que corre (`runQuery`) y también la que se cierra
  sin correr bien, por haber quedado interrumpida (`abandoned`) o por esperar demasiado un lugar
  (`rate_limited`); estas dos quedan sin el dataset ni la huella, que la consulta guardada ya no
  tiene. Las únicas que no dejan fila son las canceladas antes de empezar a correr: nunca
  llegaron a ejecutarse.
- **Cerrar es una sola vez.** El cierre solo vale si la consulta sigue corriendo: una llamada que
  ya había pasado su toma y otra dio por interrumpida no la reescribe como exitosa (y borra el
  resultado que alcanzó a guardar).
- Un error de la fuente queda en la fila como lo recibe quien edita (con el mensaje original) y
  solo lo ve quien la pidió.

## Propuestas (no estaban pedidas)

- Las dos tablas (`query_job`, `query_slot`) y las cinco columnas de `connection`.
- `QUERY_MAX_CONCURRENT` (4), `QUERY_QUEUE_MAX` (16), `QUERY_QUEUE_WAIT_SECONDS` (30),
  `QUERY_JOB_TIMEOUT_SECONDS` (900) y `QUERY_JOB_RESULT_HOURS` (24), y 429 para la cola llena.
- Las rutas `queries/jobs` y que `queries/run` no pase a segundo plano por su cuenta: quien pide
  elige. El editor ofrece "Ejecutar en segundo plano" y su mensaje de tiempo agotado lo sugiere.
- Que el resultado vaya al almacén de archivos y que solo lo vea quien lo pidió.
- Una consulta interrumpida no se vuelve a lanzar (en vez de reintentar).
- Los botones Cancelar y "Ejecutar en segundo plano" del editor, y la sección de límites de la
  pantalla de la conexión.
- En CI, el trabajo de recorridos suma el servicio S3 de pruebas, y una tercera instalación de
  recorridos corre en modo serverless (solo si hay `TEST_S3_*`).

## Lo que cuesta

- **Una consulta larga contra una fuente sin `async_jobs` en serverless ocupa una llamada de
  tareas entera.** El programador de `deploy/scheduler.mjs` deja cuatro llamadas en vuelo: con
  cuatro de estas, una quinta consulta y el latido esperan. No hay arreglo sin que la fuente
  sepa lanzar trabajos o sin una ruta de ejecución aparte, con su propio tiempo.
- Una llamada de tareas nueva (en serverless, cada una) lista el almacén de resultados una vez
  para buscar archivos huérfanos; son pocos y vencen a las 24 horas.
- La espera de turno mira la base cada 25 a 250 ms por cada consulta que espera. Con la cola
  corta es poco; la prueba de carga (tarea 24) lo mide.
- Con la cola de tareas, una consulta pedida en serverless espera hasta el período del
  programador antes de empezar (20 s con el de `deploy/`, un minuto con el de la plataforma).
- La cancelación de una consulta larga tarda hasta un segundo en llegar a quien la corre, y en
  una fuente con `async_jobs` en serverless, hasta la llamada siguiente.
- No hay límite de consultas largas por persona: lo hace la tarea 24.

## Qué toca del motor, para fusionar con las tareas 10 y 25

Cada punto está acotado para que el choque sea chico:

- `packages/query/src/execute.ts`: solo se exporta `limitError`. Nada más cambia.
- `apps/web/src/server/query-run.ts`:
  - los pasos 1 a 4 salen de `runQuery` a `authorize` y `prepareRun` (más `checkRunRequest`, que
    usa quien pide una consulta larga). **La tarea 25 (acceso a datos) debe poner lo suyo dentro
    de `prepareRun`**, así vale igual para lo que corre directo y para lo que corre por la cola.
    La autorización de la cola vuelve a pasar por `authorize` al correr.
  - el paso 7 (abrir la sesión y ejecutar) queda envuelto por el lugar de la conexión y por
    `request.driver`, que reemplaza a `executeQuery` cuando quien llama lo pide (así corre una
    fuente con `async_jobs`). **La tarea 10 (caché) va después de `prepareRun` y antes de
    tomar el lugar**: lo que salga de la caché no ocupa conexión. La espera compartida de una
    llave idéntica (paso 5) también va antes, para que quien espera no tenga un lugar.
  - `QueryRunDeps` suma `concurrency`; `QueryRunRequest` suma `runId`, `slot`, `background`,
    `priorMs` y `driver`; `QueryRunTarget` suma `stored`.
- `apps/web/src/server/tick.ts`: la llamada también corre `runQueryJobs`.
- `packages/db`: migración **0014**. El diario (`_journal.json`) exige que `idx` sea la posición
  y que las fechas crezcan: al fusionar con las migraciones 0012 y 0013 de las otras tareas hay
  que dejarlas en ese orden y volver a generar la mía si hace falta (`pnpm db:drift` lo avisa).
  También se suma a `F1_TABLES` y a la prueba de claves foráneas de `schema.test.ts`.

## Para las tareas que siguen

- **10 (caché):** lo dicho arriba. Para una consulta larga la caché se mira dentro de `runQuery`
  como siempre, al correr; falta, si se quiere, mirarla también al pedirla para responder de
  inmediato. `from_cache` en el historial y `origin: "cache"` en el resultado ya existen.
- **19 (retención, auditoría):** las filas de `query_job` y sus archivos los borra cada llamada
  de tareas al vencer; `query_run` sigue por su retención de 90 días. Cancelar una consulta
  larga queda en el registro (`query.job.cancel_requested`), no en la auditoría: decide la
  tarea.
- **24 (carga, límite por persona):** medir veinte pedidos a una conexión con tope 4 (cola,
  429, tiempos de espera), el costo de mirar los lugares en la base, y cuántas consultas largas
  caben en el programador antes de matar de hambre al latido. Falta un tope de consultas largas
  por persona y por espacio.
- **25 (acceso a datos):** `prepareRun`, arriba. La consulta guardada es la ya resuelta pero sin
  filtros de fila: el worker vuelve a armarla con quien la pidió.
- **20 (guía del conector):** una fuente que quiera consultas largas en serverless sin atar una
  llamada declara `async_jobs`; la guía lo dice. La suite de conformidad ya prueba sus cuatro
  métodos.
- **F2 (páginas):** `origin: "page"` ya está en `query_job`. Una página no pide consultas largas
  hoy; si lo hace, la ruta de estado usa a quien pidió, no a quien mira.

## Cómo se prueba

- `apps/web/src/server/query-slots.test.ts` (9), con la base de verdad y dos conexiones a ella
  como dos instancias: el tope, el orden de llegada, la cola llena, el tiempo de espera, cancelar
  esperando, un lugar vencido y 24 pedidos a la vez sin pasar el tope.
- `apps/web/src/server/query-jobs.test.ts` (22): cada llamada de tareas arma sus dependencias de
  cero, como una función de serverless; lo que pasa de una a otra es la base y la fuente. Una
  fuente con `async_jobs` que termina después de cuatro llamadas; cancelar a medias (con `stop` en
  la fuente); tiempo máximo; la que corre entera; cancelar desde otra instancia; una llamada que
  se corta; la conexión llena; dos instancias a la vez; quién ve qué; el permiso que se pierde; la
  versión desconocida; lo vencido; un error de la fuente. La consulta guardada no contiene el
  texto ni los valores.
- `query-run.test.ts` (+6): los límites de la conexión y sus topes, el tiempo, la concurrencia
  con tope 1, la cola llena en el historial, cancelar esperando y el lugar de una consulta que
  falla.
- `connections.test.ts` (+1), `dataset-client.test.ts` (+5) y la prueba de las claves de idioma.
- Recorridos (contra Postgres de verdad, con el conector real): `consultas-largas.spec.ts`
  (cortar la petición corta la consulta en la fuente; pedir, consultar y cancelar una larga; tope 1
  atiende de a una), `consultas-largas-editor.spec.ts` (los dos botones del editor) y
  `consultas-largas-serverless.spec.ts` (la app con `RUN_MODE=serverless` y los archivos en S3:
  la consulta espera a la llamada de tareas, termina dentro de ella y se cancela desde otra
  petición). La medición de varios minutos está en la bitácora de F1.

## Cambios de la revisión (2026-11-18)

Otra sesión revisó la tarea desde cero, contra la condición de terminada, los ADR 0012, 0016,
0017, 0022, 0026 y 0031 y el diff entero. Las pruebas y los controles del repositorio pasaban, y
el recorrido serverless también. Lo que sigue se encontró buscando carreras, tomas que vencen,
consultas que siguen en la fuente y llamadas cortadas a la mitad. Cada punto se comprobó con una
prueba que fallaba antes del arreglo y pasa después. Hay dos excepciones, que se dicen en su
lugar: suspender sobre una consulta cerrada y cancelar mientras se estima.

**La condición de terminada, ahora demostrada.** Antes, nada probaba que la consulta de la cola
durara más de lo que permite una petición: el recorrido serverless corría una consulta de 6 s con
el tiempo de petición por defecto (30 s). Ahora:

- `query-jobs.test.ts`: con el tiempo de una petición en 300 ms, la misma consulta por
  `queries/run` falla por tiempo y por la cola termina bien.
- `consultas-largas-serverless.spec.ts`: la instalación serverless de los recorridos corre con
  `QUERY_TIMEOUT_SECONDS=3`. La consulta de 6 s por `queries/run` falla por tiempo (y deja de
  correr en la fuente); por la cola termina dentro de la llamada de tareas.
- Se rompió el código a propósito para ver fallar las pruebas. Con las consultas largas usando el
  tiempo de una petición, falla la prueba unitaria. Con la cola corriendo después de responder en
  serverless y sin mirar la marca de cancelar, fallan los dos recorridos serverless.

**Graves, arreglados:**

- **Una llamada cortada dejaba la consulta "corriendo" hasta quince minutos.** La toma valía
  `QUERY_JOB_TIMEOUT_SECONDS` más 30 s, aunque la consulta pidiera dos minutos. Mientras tanto,
  nadie leía la marca de cancelar, el estado decía `running` y el lugar en la conexión seguía
  tomado por el mismo tiempo. Ahora:
  - la toma dura un minuto (`HEARTBEAT_LEASE_MS`), y quien corre la consulta la renueva en la
    misma vuelta en que mira la marca de cancelar;
  - una llamada cortada queda `abandoned` en a lo más un minuto;
  - el lugar dura lo que la consulta puede durar en la fuente (su tiempo, no el techo), más el
    margen.

  Al darla por interrumpida, el lugar **no** se suelta. Queda hasta el fin del tiempo de la
  consulta más el margen, porque la fuente puede seguir corriéndola: Postgres la corta recién por
  `statement_timeout`. Soltarlo antes dejaría pasar más consultas que el tope.
- **Quien se caía esperando un lugar trababa la cola de la conexión.** Su fila de espera vencía
  en `QUERY_QUEUE_WAIT_SECONDS` más 10 s (40 s). Como nadie se adelanta, las que llegaban detrás
  esperaban o recibían 429 con la conexión libre. Además, quien encontraba su fila borrada
  recibía `queue_full`. Ahora el turno vence a los 5 s si no se renueva (`WAITING_TTL_MS`; quien
  espera lo renueva en cada vuelta), y quien perdió su fila vuelve a la cola.
- **Un error de la base después de tomar el lugar lo dejaba tomado.** Si fallaba algo entre tomar
  el lugar y pasarle la consulta al motor (fijar el tiempo, buscar a quien pidió), la excepción
  salía de `work`. El lugar quedaba ocupado hasta vencer y la consulta, en `running` hasta que
  venciera la toma. Ahora todo eso va dentro del mismo `try`: la consulta se cierra como
  `internal` con `reason: "start_failed"`, deja su fila en el historial y el lugar se suelta.
- **Dos llamadas que recogían el mismo trabajo dejaban la consulta sin resultado.** Con una fuente
  con `async_jobs`, si la toma vencía mientras una llamada recogía, otra podía recogerlo también.
  Las dos escribían el mismo archivo, una sola cerraba, y la otra borraba el archivo al perder el
  cierre: quedaba `succeeded` y el resultado respondía 404. Ahora la que pierde solo borra su
  archivo si no es el que quedó en la fila. Ningún conector de hoy declara `async_jobs`; la
  prueba usa la fuente de mentira.

**Menores, arreglados:**

- Una consulta cancelada antes de tomar lugar (con la señal ya cortada) quedaba como falla
  `internal` en vez de `cancelled`. En `main` salía como cancelada; volvió a ser así. Lo mismo al
  cancelar mientras una fuente con `async_jobs` estima. Este último caso no tiene prueba propia:
  la fuente de mentira no permite cancelar a mitad de la estimación. Es el mismo cambio de una
  línea que el de la señal ya cortada, que sí la tiene.
- El resultado de una consulta larga se podía leer durante 24 h aunque quien la pidió hubiera
  perdido `query.edit`. Ahora el estado y el resultado vuelven a pedir el permiso: sin él, 404.
- La cola miraba las primeras `2 × tope` consultas pendientes en orden. Con veinte o más
  consultas enteras esperando (se toma una por llamada), las de fuentes con `async_jobs` no se
  tomaban nunca. Ahora se buscan por separado: las enteras hasta su tope, y las otras en lo que
  queda.
- Una consulta que otra llamada ya había cerrado, o cuya fila se borró con su conexión, seguía
  corriendo en la fuente hasta terminar. Ahora la vuelta que mira la marca de cancelar también
  corta si la fila ya no está en `running`.
- Volver a la cola (sin lugar), suspender (fuente con `async_jobs`) y guardar el comprobante de
  la fuente ahora exigen que la consulta siga en `running`. Antes, una consulta que otra llamada
  había dado por interrumpida volvía a `queued` y se corría de nuevo. Y si la fuente lanzaba el
  trabajo para una consulta ya cerrada, ese trabajo quedaba corriendo sin nadie que lo detuviera.
  Ahora no se reabre, y el trabajo se detiene en la fuente. Las dos cosas tienen prueba. Suspender
  sobre una consulta cerrada no tenía efecto visible: solo tocaba la toma, no el estado. Su guarda
  es solo defensiva, y no tiene prueba.
- El editor seguía preguntando por una consulta larga, cada pocos segundos, después de salir de
  él. Ahora, al salir, deja de preguntar (`signal` en `runInBackground`) y la consulta larga
  sigue en la cola. Una consulta que espera respuesta (`queries/run`) sí se corta al salir, y con
  ella la consulta en la fuente, como si se apretara Cancelar.

**Anotado, sin cambio:**

- **El tiempo de una conexión no acota las consultas largas.** `connection.query_timeout_seconds`
  solo vale para las que esperan respuesta. Quien baja el tiempo de una conexión para cuidar la
  fuente no puede acotar las largas: su tope es el de la instalación. Propuesta de la revisión:
  una sexta columna (`query_job_timeout_seconds`), o que la de hoy valga para las dos. Toca la
  migración 0014.
- **Las consultas largas no entran a la cola corta de la conexión.** Sin lugar, vuelven a
  intentar a los 3 s, y las que esperan respuesta sí hacen fila: con tráfico directo constante,
  una larga puede esperar hasta su tiempo máximo y fallar con `rate_limited`. Lo mide la tarea 24.
- **Una consulta entera ocupa una llamada de tareas** (ya estaba en "Lo que cuesta"). El
  programador deja cuatro en vuelo, y `TICK_TIMEOUT_SECONDS` (330) es menor que
  `QUERY_JOB_TIMEOUT_SECONDS` (900). Tarea 24.
- **Un trabajo lanzado en la fuente puede quedar huérfano.** Pasa si una consulta con comprobante
  falla fuera de su camino de la fuente: por ejemplo, si quien la pidió pierde el permiso entre
  dos llamadas. Se cierra sin llamar a `stop`, y la fuente la corre hasta su propio tiempo. Ningún
  conector de hoy declara `async_jobs`.
- **Versiones de esquema fuera del registro.** La consulta guardada (`request_version`) y el
  archivo del resultado (`schemaVersion`) llevan su versión, pero no pasan por el registro de
  documentos del ADR 0005. Es el mismo caso que `settingsVersion` de las conexiones. Queda como
  excepción; cambiar alguna de las dos exige su conversión con prueba igual.
- **`query_slot` no tiene `workspace_id`.** Cuelga de la conexión, que sí lo tiene, y se borra
  con ella. Es una excepción a la regla de que toda fila de un espacio lo lleve.
- **`apps/web/.env.example`** sigue sin las cinco variables nuevas. El constructor no pudo
  escribirlo y la revisión no lo intentó; falta sumarlas.
- **Lo que cuesta la toma renovada.** Si la base de la app deja de responder por más de un minuto,
  quien corre una consulta larga no puede renovar su toma. La siguiente llamada que mire la da por
  interrumpida, y quien la corría la corta en la fuente al ver que ya no está en `running`. Antes,
  la consulta habría sobrevivido a ese corte. Se aceptó a cambio de notar en un minuto una llamada
  muerta.
- Cada `GET` del estado de una consulta busca, en toda la tabla, las interrumpidas. Son pocas
  filas, pero es una consulta por cada pregunta del editor; la tarea 24 lo mide.
- El orden de llegada entre instancias sale del número de cada fila (uuidv7, con el reloj de cada
  instancia): con relojes desfasados es aproximado.

**Choques esperados con la tarea 25 (acceso a datos)**, para quien junte las ramas:

- La tarea 25 cambia el cuerpo de `runQuery`, que aquí se partió en `authorize` y `prepareRun`.
  La decisión de acceso y la huella (`queryFingerprint`) tienen que ir dentro de `prepareRun`,
  así valen también para la cola.
- `StoredTarget` no dice si la consulta guardada es la versión publicada o el borrador (solo
  `version === null` para el borrador). La tarea 25 decide por
  `target.kind === "dataset" && source === "published"`: una consulta guardada pasaría por texto
  libre. Sumar el dato obliga a subir `QUERY_JOB_REQUEST_VERSION` con su conversión.
- `DriverInput` no lleva el acceso, así que el `executeQuery` propio de `asyncDriver` no
  filtraría.
- `storedResultSchema`, `runResultSchema` y `jobViewSchema` (en `query-api.ts`) son estrictos y
  rechazan un campo `masked`: sumarlo obliga a subir la versión del resultado.
- Un resultado guardado sobrevive 24 h a un cambio de la política, y el estado no vuelve a
  decidir el acceso, solo el permiso.
- Los cambios de `answerError` y `canSeeSource` cambian el error que queda guardado en la
  consulta.
- Las migraciones 0012 (tarea 25) y 0014 (esta) chocan en el `idx` del diario y en
  `MIGRATION_COUNT`.
- Las dos tocan `queries/run/route.ts`, `dataset-client.ts`, `dataset-api.ts` y los archivos de
  mensajes.

**Pruebas nuevas de la revisión:**

- `query-slots.test.ts`, +2: quien se cayó esperando no traba la cola; quien perdió su fila
  vuelve a ella.
- `query-jobs.test.ts`, +10:
  - la condición de terminada;
  - la toma renovada y el lugar acotado al tiempo de la consulta;
  - el lugar de una interrumpida que se queda hasta su tiempo;
  - el error de la base después de tomar el lugar;
  - las consultas de fuentes con `async_jobs` detrás de veinticinco enteras;
  - la doble recogida;
  - el permiso perdido antes de leer el resultado;
  - la fila borrada mientras corre;
  - volver a la cola sin reabrir una consulta cerrada;
  - el trabajo lanzado en la fuente para una consulta cerrada, que se detiene.

  Además, la prueba de "una llamada viva que pasó su toma" ahora comprueba que la consulta se
  corta en la fuente.
- `query-run.test.ts`, +1: la señal ya cortada queda como `cancelled`.
- `dataset-client.test.ts`, +1: dejar de mirar una consulta larga deja de preguntar.
- `consultas-largas-serverless.spec.ts`: la consulta directa falla por tiempo y la misma por la
  cola termina.

## Integración con el contrato de acceso (2026-11-18)

Al juntar esta rama con `main`, que trae el contrato de acceso a datos (tarea 25, ADR 0032), la
cola tenía que aplicar el contrato igual que el camino directo. Antes del arreglo, por la cola:
lo guardado corría como SQL libre, la columna oculta llegaba, quien tiene alcance limitado podía
pedir SQL libre, un resultado guardado se entregaba aunque la regla hubiera cambiado, la fuente
que lanza trabajos recibía un tope de filas que cortaba antes de filtrar, y el mensaje de la
fuente quedaba guardado con una política de por medio.

Las pruebas nuevas están en `query-jobs-access.test.ts` (39). Las primeras 37 se escribieron
antes del arreglo, y 33 fallaban sin él; muchas por una misma causa, lo guardado corriendo como
SQL libre. Las otras cuatro ya pasaban: quien pierde el acceso completo entre pedir y correr
(dos, porque el merge ya decidía al correr), el control sin política, y la consulta guardada con
la forma 1, que la base ya leía como SQL libre. Las dos últimas (perder el permiso de ver lo
sensible, por cada camino) se sumaron después. Para ver qué prueba vigila cada defensa, se
quitaron una a una doce, y cada una hizo fallar al menos una prueba; las dos últimas fallan sin
la comparación de la huella.

**Qué cambió, y por qué:**

- **La decisión va en `prepareRun`** (`decideRunAccess`), con la huella (`queryFingerprint`) que
  la lleva. Con la versión publicada de un dataset decide su política; si no, es SQL libre y
  pide ver toda la conexión. Como pedir (`checkRunRequest`) y correr (`runQuery`) pasan por ahí,
  la cola decide dos veces: al pedir rechaza a quien no puede, y deja la fila del intento en el
  historial, como el camino directo; al correr decide otra vez con quien pidió como es hoy.
- **La consulta guardada dice si es la publicada.** `StoredTarget.dataset` suma `source` y
  `published` (la versión y sus columnas). `QUERY_JOB_REQUEST_VERSION` pasa a 2, y la forma 1 se
  lee como borrador, o sea SQL libre: lo más cerrado. Con `published` guardado, el aviso de que
  la fuente cambió (`noteResultSchema`) también corre por la cola; antes no corría.
- **Un dataset borrado entre pedir y correr no corre sin su política.** La política se va con el
  dataset y la decisión saldría vacía. Después de decidir se mira que el dataset siga; si no,
  `not_found`. Vale también para el camino directo.
- **El motor es el único que ejecuta.** `QueryDriver` ya no devuelve filas: devuelve la sesión de
  la que se recoge (`DrivenSession`). `asyncDriver` lanza, pregunta y arma esa sesión, y
  `runQuery` hace una sola llamada a `executeQuery`, con la decisión. Al lanzar le pide a la
  fuente el mismo tope que pediría el motor (`sourceRowLimit`, de `@mixto/query`): sin tope si
  hay un filtro de filas. Así, `execute.ts` ya no exporta solo `limitError`: exporta también
  `sourceRowLimit`. La prueba de la única puerta (`connection-boundary.test.ts`) suma la
  cola a quienes llaman a `runQuery` y nombra su excepción: `start` y `collect` por `.call`.
- **El resultado guardado lleva con qué decisión se armó.** `QUERY_JOB_RESULT_VERSION` pasa a 2:
  las columnas aceptan `masked` y el resultado lleva `access`. Es el dataset con un HMAC de la
  decisión (`accessKey`), o la conexión si fue SQL libre. Al leerlo, `getQueryJob` pregunta
  `sameAccessToday`. Si cambió la regla (los valores de quien pidió, su permiso de ver lo
  sensible, la política, un dataset que la recibe) o, en SQL libre, ya no ve toda la conexión,
  responde 409 `conflict` con
  `reason: "access_changed"` y no entrega lo guardado (ADR 0032, "Para las tareas que siguen",
  tarea 11; ver "Revisión de la integración"). El editor lo muestra
  con su texto, en es y en. La forma 1 se lee como SQL libre sobre su conexión: sin políticas en
  ella se entrega a quien la pidió, como antes; con políticas, solo si ve toda la conexión.
- **El mensaje de la fuente.** Con una política de por medio, la cola no lo guarda en la fila de
  la consulta larga (`canSeeSource` es falso con `background && governed`). El historial y el
  registro ya lo dejaban fuera (`record`). Sin política se guarda entero, como antes.
- **Migración.** La 0014 de esta rama quedó como `0021_query_jobs` (idx 16, después de la 0020),
  regenerada con drizzle-kit y con el mismo SQL. `MIGRATION_COUNT` pasa a 17.
- **Pruebas de la tarea 11 tocadas por la versión nueva:** en `query-jobs.test.ts`, la versión de
  la consulta guardada se lee de `QUERY_JOB_REQUEST_VERSION` (antes, 1 fijo), y la versión
  desconocida es esa más uno (antes, 2, que ahora es la conocida). En las pruebas de la tarea 25,
  las dependencias suman `concurrency`, que exige el tipo.
- **Dos cambios de conducta de la cola, sin regla que los pidiera:** un dataset borrado entre
  pedir y correr ahora falla con `not_found` (antes corría lo guardado), y el aviso de que la
  fuente cambió ahora corre también por la cola.

**Lo que no se pudo cumplir por la cola** (anotado, sin cambio):

- **Quien ve toda la conexión no recibe el mensaje de la fuente por la cola** cuando hay una
  política: lo que entrega la cola es lo guardado, y el mensaje no se guarda. Tiene que volver a
  ejecutar por el camino directo para leerlo.
- **Una fuente que lanza trabajos arma el resultado entero en su lado.** El filtro de filas lo
  aplica el motor al recoger. Con un filtro, al lanzar no hay tope de filas (solo el tiempo y los
  bytes leídos), y el resultado sin filtrar queda en la fuente hasta que se detiene o vence. Por
  el camino directo el motor deja de leer al juntar las visibles; aquí la fuente ya lo calculó.
- **Si la regla cambia entre lanzar y recoger**, la consulta recoge con la decisión de la llamada
  que recoge, pero la fuente ya recibió el tope de la decisión de antes. Pasar de ver todo a un
  filtro puede dejar el resultado corto sin marcarlo cortado. Nunca entrega de más: el filtro y
  las columnas son los de hoy.
- **El estado de una consulta que no terminó bien** (en cola, corriendo, fallida) se vuelve a
  autorizar con el permiso, no con la decisión de acceso. No lleva filas, y su error no lleva el
  mensaje de la fuente cuando hay política.
- **Más casos de trabajo huérfano en la fuente** (cambió en la revisión de la integración: ahora
  se detiene). Si entre lanzar y recoger quien pidió pierde el
  acceso, o se borra el dataset, la consulta se cierra con `forbidden` o `not_found` sin llamar a
  `stop`, y la fuente la sigue corriendo hasta su propio tiempo. No se recoge, así que nada se
  filtra, pero la bodega cobra por lectura. Amplía el caso que ya anotó la revisión ("Un trabajo
  lanzado en la fuente puede quedar huérfano"), que decía que ningún conector declaraba
  `async_jobs`: la bodega ya lo declara.

**La bodega de la tarea 15**, que llegó a `main` durante esta integración, es la primera fuente
real con `async_jobs`: la cola la conduce con `asyncDriver`. Su `start` no le pasa el tope de
filas a la fuente (solo los bytes y el tiempo), y `collect` lee con los límites del motor: el
resultado corto por un cambio de regla entre lanzar y recoger no le pasa a ella. Las pruebas de
la cola usan la fuente de prueba (`memory-sql`); no hay una prueba de la cola contra la bodega
simulada.

## Revisión de la integración (2026-11-18)

Otra sesión, con el modelo revisor del plan, revisó en frío el cruce de la cola con el contrato
de acceso (ADR 0032): el código de los últimos commits, no solo este documento. Buscó que una
consulta por la cola le entregara a alguien una fila o una columna que no debe ver, o dejara un
dato ajeno en la fila de la consulta larga, el historial, los registros o el resultado guardado.

**No se encontró un camino por el que una fila o el valor de una columna llegue a quien no
debe.** Hay una sola llamada a `executeQuery`, y la decisión con que lee es la de la llamada que
recoge. Lo que cambió, cada cosa con su prueba vista fallar antes del arreglo:

**Graves:** ninguno.

**Menores, arreglados:**

- **Lo guardado de un dataset borrado se volvía a entregar.** La decisión de un dataset que ya
  no existe sale vacía, igual que la de uno que nunca tuvo política. Un resultado armado cuando
  el dataset no tenía política dejaba de entregarse al ponerle una (409), y volvía a entregarse
  al borrar el dataset, porque borrar se lleva la política. Ahora `sameAccessToday` exige que el
  dataset siga, como ya lo exigía `decideRunAccess` al correr. Cuesta que el resultado de un
  dataset borrado deja de leerse aunque nunca haya tenido política.
- **El trabajo que quedaba sin dueño en la fuente ahora se detiene.** Si entre lanzar y recoger
  quien pidió pierde el permiso o el acceso, o se borra el dataset, la consulta se cerraba sin
  llamar a `stop` y la fuente la seguía corriendo hasta su propio tiempo. Lo mismo si se
  cancelaba mientras la llamada que recoge abría la sesión (este caso se leyó en el código y no
  tiene prueba propia; los otros tres, sí). La bodega de la tarea 15 cobra por lectura. Ahora `work` pide `stopSourceJob` (en `query-run.ts`, que es quien abre sesiones)
  cuando la consulta se cierra sin haber llegado a quien conduce su fuente. No lee ni entrega
  nada, así que no lleva decisión de acceso. Reemplaza lo que decían "Un trabajo lanzado en la
  fuente puede quedar huérfano" y "Más casos de trabajo huérfano en la fuente".
- **La prueba de la única puerta dejaba pasar a la cola ejecutando por su cuenta.** La excepción
  sumada para la cola aceptaba `execute` y `read` por `.call`, no solo `start` y `collect`, y
  nada miraba que la cola no leyera el cursor que recoge. Se comprobó cambiando el código: con
  la cola llamando a `execute.call(session, …)`, o leyendo ella misma el cursor de `collect` y
  anotando las filas en el registro, `connection-boundary.test.ts` pasaba; en el segundo caso
  pasaban las 47 pruebas. Ahora:
  - la excepción vale solo para `start` y `collect`, también por `.apply` y `.bind`;
  - nadie en la app saca `execute` ni `read` de una sesión, y un cursor (`.next(`) lo leen solo
    los de una lista nueva, `CURSOR_READERS`, hoy vacía. La tarea 17 (carga de archivos, todavía
    sin fusionar) lee cursores en `server/files.ts`: al juntarse va a fallar a propósito, y se
    suma a esa lista con su prueba, como ya hace con quienes abren sesiones;
  - en la cola, `collect` aparece tres veces y ninguna más, y su llamada es el `execute` de la
    sesión que recibe el motor.
- **Una columna oculta dejaba el aviso de que la fuente había cambiado.** El aviso
  (`noteResultSchema`) compara las columnas que guardó la versión publicada con las del
  resultado, y a nadie que lea el dataset le llega una oculta. Cada ejecución de un dataset con
  una columna oculta marcaba que la fuente la había quitado. Ya pasaba en `main` por el camino
  directo, y la integración lo llevó también a la cola. Ahora las ocultas no se comparan, y un
  cambio de verdad en otra columna sigue quedando marcado. No es una fuga: el aviso lleva
  nombres de columnas, no valores.
- **"ADR 0032, regla 7" no existe.** El código y este documento citaban esa regla para no
  entregar lo guardado cuando la regla cambia. El ADR 0032 tiene seis reglas y tres de la caché.
  Lo que sí dice, en "Para las tareas que siguen", tarea 11: "Su resultado es de esa llave de
  acceso: quien lo recoge pasa por la misma decisión". Las citas apuntan ahora ahí. El ADR 0032
  no se tocó.

**Pruebas que faltaban**, sin cambio en el código (pasaban al escribirlas):

- **Lo que cambia entre lanzar el trabajo y recogerlo.** Las 39 pruebas cambiaban la regla antes
  de la primera llamada de tareas o después de guardar el resultado, nunca en el medio. Ahora,
  con el trabajo ya lanzado en la fuente: otros valores, ningún valor, perder el permiso de ver
  lo sensible, una política que llega y una que deja de calzar. En cada caso lo recogido es lo
  que hoy daría el camino directo, lo guardado en el almacén no lleva lo de antes, y la fuente
  corrió un solo trabajo.
- **El mensaje de la fuente cuando falla al preguntar o al recoger.** La prueba que había solo
  hacía fallar la fuente al lanzar. Ahora también en `check` y en `collect`, con el dataset con
  política y con SQL libre sobre la conexión de la fuente que lanza trabajos.
- **Una consulta que sale bien no deja valores** en la fila de la consulta larga, el historial
  ni el registro.

**Defensas quitadas de a una** (23 cambios al código, ninguno queda en el repo), cada uno con al
menos una prueba que falla: el SQL libre sin exigir ver toda la conexión; no mirar que el dataset
siga, al correr y al entregar; lo guardado sin la decisión del dataset; el tope de filas de
siempre al lanzar con filtro; no preguntar si la regla cambió, y cada rama de esa pregunta por
separado (SQL libre, huella, solo si lo guardado tenía política, solo si hoy la hay); la forma 1
de la consulta leída como publicada; la forma 1 del resultado leída como un dataset sin política;
el intento rechazado sin su fila en el historial; el mensaje de la fuente en la fila de la
consulta larga, en el historial y en el registro; el motor sin la decisión cuando conduce la
cola; la marca `masked`; decidir al entregar con el actor de la petición sin volver a leerlo; no
detener el trabajo sin dueño; y los tres cambios a la cola de la prueba de la única puerta. Dos
cambios más (el error que sale con el original adentro, y la falla interna anotada entera en el
registro) no los ve ninguna prueba de la cola: la cola no anota la causa del error, y sus
pruebas no provocan una falla interna. Los vigilan las pruebas de la tarea 25
(`data-access.test.ts`), que fallan con cada uno.

**`sourceRowLimit`: aceptable, no grave.** Sin tope de filas cuando hay filtro es lo que el ADR
0032 ya pide por el camino directo. Para la bodega no cambia lo que se cobra: su `start` y su
`execute` lanzan el mismo trabajo y ninguno le pasa el tope de filas a la fuente, que siempre
arma el resultado entero. Lo que se cobra lo acotan el ensayo previo y el tope de bytes que
viaja a la fuente, iguales por los dos caminos. Tampoco tumba la app: el motor lee por lotes
(la bodega entrega páginas de a lo más 10 000 filas), descarta lo que no pasa la puerta y guarda
solo las filas visibles, hasta el tope de filas y de tamaño; lo acota el tiempo de la consulta.
Una fuente futura que sí haga caso al tope de filas al lanzar arma de más con un filtro: su
conector lo recorta por su cuenta, como ya dice el ADR 0032.

**Anotado, sin cambio:**

- **Recoger con un filtro de filas puede no caber en una llamada.** Con filtro, la llamada que
  recoge lee el resultado entero de la fuente. En serverless, si la función se corta ahí, la
  consulta no queda interrumpida (tiene comprobante): otra llamada la vuelve a recoger desde el
  principio, hasta que vence su tiempo y falla por tiempo. No entrega de más, pero "ninguna
  llamada dura más que unos segundos" no vale para ese caso. Leído en el código, sin prueba.
  Para la tarea 24.
- **Publicar otra versión no invalida lo guardado.** La huella que va con el resultado lleva el
  dataset y la decisión, no la versión. Si alguien publica una versión nueva para sacar una
  columna, quien ya pidió la anterior puede leer su resultado hasta 24 horas. No es un cambio de
  regla (el ADR 0032 protege a quien lee, no de quien escribe), pero su regla 1 de la caché sí
  pide la versión en la llave. Propuesta: sumar la versión publicada a la huella. Lo decide el equipo.
- **El resultado que ya no se entrega sigue en el almacén** hasta que vence. Nadie lo lee por la
  app, y si la regla vuelve a ser la de antes se entrega otra vez.
- **Cancelar no vuelve a pedir el permiso.** Quien perdió `query.edit` todavía puede cancelar lo
  suyo y ver su estado y su error, sin resultado. Se dejó así a propósito: cancelar detiene un
  gasto.
- **El error guardado de una consulta sin política** lleva el mensaje de la fuente, y se sigue
  mostrando a quien la pidió aunque después llegue una política. Es lo que ya recibió al correr.
- **Quedan trabajos sin dueño** si la fuente no responde al preguntar (la consulta se cierra con
  ese error y no se detiene), si no se puede abrir la sesión para detener, o si la fuente rechaza
  el corte: queda en el registro (`query.job.stop_failed`), con la clase del error.
- **Una llamada a la fuente que no responde no la corta el tiempo de la consulta.** Quien conduce
  una fuente que lanza trabajos mira el tiempo entre una llamada y otra (`check`, `start`), no
  durante. Lo señaló la revisión automática de otro cambio. El lugar en la conexión vence solo, así
  que no la traba para siempre, y la bodega pone su propio plazo a cada pedido. No toca el
  acceso; queda para la tarea 20 (guía del conector) o la 24.
- **No hay prueba de la cola contra la bodega simulada**, como ya decía la integración.

**Comprobado**, sin caché: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`,
`pnpm check:agnostic` y `node scripts/check-migrations.mjs`. La migración `0021_query_jobs` se
aplicó dos veces sobre una base vacía (17 migraciones, las dos tablas y las cinco columnas), y
sobre una base con las 16 de `main`, que la aplica y queda igual al repetir. Los 32 recorridos,
con el turno, ninguno saltado. Los números de las pruebas están en la bitácora de F1.

## El candado del reparto (arreglo, 2026-11-22)

Estado: en main, sin revisar. Lo encontró la revisión propia (menores 1 y 2 de su informe).
Nivel N3, sin migración. Toca `query-slots.ts` y `query-jobs.ts`; no toca `query-run*.ts`, ni la
firma de `acquireSlot`, ni el error que ve el motor.

### Qué pasaba

1. **El reparto se frenaba con cualquier transacción abierta que apuntara a la conexión.** Cada
   paso tomaba la fila de la conexión con `for update`, y eso espera al `for key share` que toma,
   por la llave foránea, cualquier inserción en una tabla que apunta a la conexión (`dataset`,
   `materialization`, `file_upload`, `catalog_snapshot`, los secretos, `query_slot`). La espera
   estaba dentro de la transacción: ni `maxWaitMs` ni la señal la cortaban. Medido en otro cambio:
   `acquireSlot` con `maxWaitMs: 200` seguía bloqueado a los 1,5 s.
2. **Cerrar la consulta y soltar su lugar eran dos escrituras.** Un proceso que moría entre las
   dos dejaba la consulta cerrada y el lugar sin dueño hasta que vencía.

### Qué candado se toma, y por qué

- **`for no key update` sobre la fila de la conexión.** Dos pasos del reparto se siguen
  excluyendo (este candado choca consigo mismo), que es lo que mantiene el tope: cada paso cuenta
  los lugares que corren con el candado ya tomado, y la base, en `read committed`, le muestra lo
  que el paso anterior confirmó. Pero ya no choca con el `for key share` de las inserciones que
  apuntan a la conexión. La prueba del tope (la de `query-slots.test.ts` y las dos de tope de
  `query-jobs.test.ts`) da rojo si se quita este candado: se comprobó quitándolo.
- **Lo que sí sigue chocando** es lo que cambia o borra la fila de la conexión (un `update`, un
  `delete`, un `for update` de otra transacción). Una de esas, lenta, ya no deja colgada a la
  cola: ver el plazo.
- **Por qué no un candado consultivo** (`pg_advisory_xact_lock`). La llave tendría que salir de un
  hash del número de la conexión, un dato que puede repetirse: dos conexiones se esperarían entre
  sí sin razón, y no habría forma de distinguirlo de un choque verdadero. El de sesión
  (`pg_advisory_lock`) no sirve con el intermediario de conexiones en modo transacción (ADR 0017).
  Y no cuida que la conexión se borre mientras se reparte, que la fila sí. La fila ya es el
  recurso que se reparte; no hace falta otra llave.
- **Por qué no `for share` ni `for key share`**: no se excluyen entre sí, y el tope se pasaría.

### El plazo: tramos de 250 ms

Todo el paso corre con `lock_timeout` local a su transacción (`set_config('lock_timeout', …, true)`
como primera sentencia), así que cualquier candado del paso, no solo el de la fila (el `delete` de
lo vencido contra una fila de `query_slot` tomada, o la comprobación de la llave foránea al
insertar), tiene plazo. El plazo no es lo que queda de `maxWaitMs` entero sino un tramo,
`LOCK_WAIT_MS` (250 ms), o menos si queda menos:

- **La señal corta la espera.** Entre un tramo y otro `acquireSlot` mira su señal y sale con
  `cancelled`, como cuando espera su turno. Con un solo plazo largo, la señal no habría valido
  hasta el final.
- **No choca con el plazo de una sentencia del pool** (ADR 0088: 30 s por defecto, igual que
  `QUERY_QUEUE_WAIT_SECONDS`). Con un `lock_timeout` igual a lo que queda de la espera, quién vence
  primero lo decidiría el reloj, y si gana el del pool la conexión se cierra y el error es
  `internal`, no la espera vencida de siempre.
- **Pasado el tramo**, la transacción se deshace entera (no queda nada a medias) y el paso vuelve
  como `contended`. Si ya se pasó `maxWaitMs`, la llamada lanza `rate_limited` con
  `cause: "queue_timeout"`, igual que una espera vencida de hoy, y su turno en la cola se borra.
  Si no, vuelve a intentar.
- **El `lock_timeout` nunca es 0**: con 0 la base no pone plazo. Va de 1 ms en adelante.

### Quien no espera (`wait: false`)

Es el caso de la cola de consultas largas (`query-jobs.ts`): si el paso no consigue el candado en
un tramo, `acquireSlot` devuelve `null`, lo mismo que "no hay lugar". La consulta vuelve a la cola
con su turno y se reintenta (`NO_SLOT_RETRY_MS`); si pasa más que `jobTimeoutMs` desde que se pidió,
falla con `connection_busy`, como ya pasaba con una conexión llena. Antes esa llamada se colgaba
dentro de la transacción, con la consulta tomada (`running`), hasta que otra llamada la diera por
interrumpida. No espera más que un tramo.

### Lo que cuesta, y lo que se supone

- **Los turnos pueden vencer.** Un turno que espera vive `WAITING_TTL_MS` (5 s) si quien espera no
  lo renueva, y renueva solo al lograr el candado. Si un candado ajeno dura más que eso, los
  turnos vencen y, al destrabarse, quienes esperaban vuelven a la cola al final: se pierde el orden
  de llegada de ese rato. Nadie falla por eso, y nadie pasa del tope. Es lo que ya pasaba con una
  pausa larga de quien esperaba.
- **Sin plazo el candado esperaba en el orden de la base**; ahora, tras cada tramo, quien reintenta
  vuelve al final de esa fila. Con pasos de milisegundos y candados ajenos lentos no se nota, y la
  espera total sigue acotada por `maxWaitMs`.
- **Se supone `read committed`**, el aislamiento por defecto de Postgres (ADR 0061 explica por qué
  el candado de las migraciones lo pide a propósito). Con `repeatable read` el paso vería los
  lugares de antes de esperar el candado y el tope no se sostendría. La base de la app no lo cambia
  y ninguna prueba lo pide; si alguien lo cambiara, la prueba del tope da rojo.

### Cerrar y soltar, en una sola transacción

`finish` (cierra la consulta de cualquier manera) cierra la fila y suelta el lugar en una
transacción, y `failAbandoned` (da por interrumpidas las que perdieron su toma) cierra y suelta o
acorta el lugar, también en una (vuelve a leer las filas adentro, con `for update`, para soltar el
lugar que tienen anotado al cerrar). `query_job.slot_id` no es llave foránea de `query_slot`, así
que cerrar y soltar no se esperan entre sí por una llave. Si el proceso muere en medio, la base deshace las dos: la consulta
sigue abierta con su lugar anotado, y la limpieza de las interrumpidas la recoge. Lo que no se hace
dentro de la transacción es el historial (`recordClosed`) ni borrar el archivo de un resultado
perdido: no son lo que ata el lugar. `cancelQueryJob` no soltaba ningún lugar: una consulta en la
cola (`queued`) nunca tiene lugar anotado, porque un lugar se anota recién al tomarlo y se vuelve a
`queued` solo sin lugar.

### Para las tareas que siguen

- **Tomar el lugar y anotarlo en la consulta siguen siendo dos escrituras** (`acquireSlot`, y
  después el `update` de `query_job.slot_id`). Si el proceso muere entre las dos, el lugar queda sin
  dueño hasta que vence. No pasa del tope y no es "al cerrar", así que no se cerró aquí; arreglarlo
  pide que el reparto reciba la transacción de quien lo llama, o que el lugar nazca con el dueño.
  Va como issue.
- **Una transacción larga que cambia una conexión** (`update` o `delete` de su fila) ya no cuelga
  la cola, pero sí la deja devolviendo `queue_timeout` mientras dure. Si alguna lo hace por
  minutos (hoy `connections.ts` y `files.ts` son cortas; `packages/platform` y el catálogo no se
  revisaron), conviene que esa transacción no toque la fila de la conexión.
- **La tarea 24 (carga)** puede medir cuántos `contended` por minuto hay bajo carga: no se cuentan
  hoy.

### Cómo se prueba

- `query-slots.test.ts` (7 nuevas, "el candado de la conexión no espera sin plazo"): una transacción
  de otro cliente que inserta una fila que apunta a la conexión y no confirma; otra que tiene
  tomada la fila (`for update`) y otra que la cambia (`update`), cada una con `wait: true` (vuelve
  como espera vencida, con más de un tramo de plazo, y no deja su turno) y con `wait: false`
  (devuelve `null`, con una espera de cola de un minuto); cancelar mientras el candado está
  tomado; y quien espera su turno lo conserva y recibe el lugar al soltarse. Esperan hechos
  (`pg_stat_activity`: que una sentencia espera un candado), no tiempos; si el código se cuelga, las cierra el plazo de la
  prueba, y la transacción ajena se cierra sola con él. Con el código de `main`, seis de las siete
  fallan por plazo (la del turno pasa: es de regresión).
- `query-jobs.test.ts` (3 nuevas): un disparador en la base hace fallar el `delete` del lugar (al
  terminar, y al dar por interrumpida una consulta sin tiempo fijado) o su `update` (al acortarlo,
  con el tiempo fijado), como si el proceso muriera entre las dos escrituras. No se mata un proceso:
  el disparador prueba que son todo o nada, que es lo que la base garantiza al cortarse la conexión. Con `main`, la consulta queda cerrada con su
  lugar sin dueño (las tres fallan); ahora queda abierta y con su lugar, y la siguiente llamada la
  cierra y lo suelta.

## Nota del 27-dic-2026: cancelar pide el mismo permiso que mirar

`cancelQueryJob` solo miraba que la consulta fuera propia: quien había perdido `query.edit` ya no la
podía mirar, pero sí cancelarla. No abría datos ni tocaba lo de otra persona. Se eligió que pida el
permiso, como las demás rutas, en vez de anotar una excepción: mirar y cancelar comparten
`assertStillQueries` y responden 404, como si la consulta no existiera.

Lo que cuesta: la consulta de quien pierde el permiso mientras corre ya no la puede cortar esa
persona; sigue hasta terminar o hasta su tiempo máximo (`QUERY_JOB_TIMEOUT_SECONDS`). La que todavía
espera falla con `forbidden` al autorizarse de nuevo, sin tocar la fuente.
