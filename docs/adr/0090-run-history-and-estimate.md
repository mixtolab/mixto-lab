# 0090. Historial de ejecuciones y estimación antes de ejecutar

Fecha: 2026-11-21. Estado: aceptada, revisada. Tarea 30 de F1 (N3). Toca rutas
sensibles (`apps/web/src/server/query-run.ts`, que ahora también estima y hace cumplir el umbral,
`apps/web/src/server/connections.ts`, que lo guarda, y `packages/query/src/execute.ts`, donde se
comprueba) y lleva su revisión propia. Trae una migración (la 0031). Lo marcado como propuesta no
estaba pedido. La revisión cambió dónde se cumple el umbral y qué se entrega de la estimación
cuando hay un filtro de filas: ver "Cambios de la revisión".

Lo pedido: una sola ruta para listar ejecuciones, con filtros y por páginas, que usan la pestaña
del editor y el agente; decidir quién ve el campo `error` del historial y si se recorta (la duda
que dejó la revisión de la tarea 9, ADR 0031 y 0036); y estimar antes de ejecutar, sin ejecutar
nunca la consulta y sin inventar un número cuando la fuente no sabe estimar. Queda terminada
cuando las ejecuciones se listan con filtros por la misma ruta que usará el agente, la pestaña del
editor lee de ahí, y estimar avisa el costo antes de ejecutar en una fuente que cobra.

**Decisión del equipo (21-nov-2026) sobre "una fuente que cobra":** un umbral en la conexión, y sobre
el umbral se confirma. Está en "El umbral de aviso de la conexión", más abajo. Reemplaza lo que
esta tarea había propuesto (un aviso solo a pedido).

## Decisión

### 1. La ruta: `GET /api/w/[slug]/queries/runs`

Una sola ruta. El servicio es `listQueryRuns` (`apps/web/src/server/query-history.ts`) y recibe el
actor de la persona: la pestaña lo llama por la ruta y el agente (F5) lo hará con el actor de
quien le pregunta, como todo lo demás (ADR 0006).

- **Filtros** (`lib/run-history-api.ts`, `runHistoryQuery`): `datasetId`, `connectionId`,
  `userId`, `status` (`succeeded`, `failed`, `cancelled`), `origin` (`editor`, `page`, `agent`,
  `prewarm`), `from` (incluido) y `to` (excluido), y `limit`. Las fechas son instantes con su zona
  (`Z` o desfase): sin zona no se sabe qué instante es, y el producto no fija ninguna. El esquema
  es estricto: un nombre que no existe es un error, no se ignora, porque un filtro mal escrito
  devolvería más de lo que se pidió. `from` tiene que ser anterior a `to`.
- **Páginas.** De a 25 por defecto, hasta 100. Se ordena por la hora de la base (`created_at`) y,
  a igual hora, por `id`, de la más nueva a la más vieja, con el mismo cursor `{ at, id }` con
  microsegundos que la auditoría (ADR 0077): `next` es el cursor de la página siguiente, o nada si
  no hay más. Se reutilizan `parseAuditCursor` y `encodeAuditCursor` de `@mixto/db`, que no saben
  de auditoría (solo de `{ at, id }`). Un cursor mal formado, cortado, de antes o inventado es
  `validation_failed` con motivo `invalid_cursor`; nunca llega al SQL sin validarse.
- **Sin migración.** El índice `query_run_workspace_created_idx (workspace_id, created_at)` sirve
  al orden y al espacio; el desempate por `id` lo hace la base sobre las filas de igual hora. El
  filtro por dataset tiene su índice parcial. Los filtros por persona, estado y origen se aplican
  sobre ese recorrido, y la retención de 90 días (tarea 19) acota la tabla.
- **Quién ve qué.** Sin permisos nuevos (el catálogo de permisos es un contrato aprobado):
  - `audit.view` ("ver auditoría y uso") ve las ejecuciones de todas las personas del espacio.
  - `query.edit` ve las propias.
  - Sin ninguno de los dos, `forbidden`.
  - Quien no ve las de las demás y pide el filtro `userId` de otra persona recibe `forbidden` con
    motivo `history_other_people`, no una lista vacía: así "nadie ejecutó" no se confunde con "no
    puedes verlo". Pedir el filtro con su propio id es igual a no filtrar.
  - Todo va acotado al espacio de quien pide (`workspace_id`), y el actor de otro espacio es
    `forbidden`.
  - La respuesta trae `scope` (`all` u `own`) para que la pantalla sepa si ofrecer "Todas las
    personas".
  - _Propuesta:_ que `audit.view` abra las de todas las personas. Si el equipo prefiere un permiso
    propio ("ver el historial"), es un cambio del contrato de permisos (F4, roles a medida).
- **Lo que sale.** Una lista cerrada de campos (`runHistoryItemDto`): quién (su id, y su nombre
  solo para quien ve las de todas o para sus propias filas), origen, estado, si salió de la caché,
  conexión, dataset y versión (vacíos si se borraron), duración, filas, corte, bytes del resultado
  y bytes leídos, y el error. No sale la huella de los valores (`params_hash`), ni el texto de la
  consulta (que nunca se guarda), ni el `error` guardado tal cual. Es lo que cumple el criterio
  "Secretos": una prueba corre un conector que repite sus secretos en sus errores y busca cada
  trozo en lo que listan cuatro personas distintas.
- **Las cifras de lo que leyó la fuente, con una restricción de filas.** Lo que una ejecución
  leyó (`bytesRead`) es de antes del filtro de filas. A quien hoy no recibe todas las filas del
  dataset de esa ejecución (su decisión de acceso es `filtered` o `none`) le diría cuánto hay de
  lo que no ve, y eligiendo los valores con que ejecuta lo sondea. Se decide al leer, como el
  campo `error`:
  - `bytesRead` no se le entrega, sea la ejecución suya o de otra persona.
  - De la ejecución de otra persona tampoco se le entregan `rowCount`, `resultBytes` ni
    `truncatedBy`: son las filas que recibió esa otra persona, que pueden ser justo las que ella
    no ve. De las propias sí: es lo que ella misma recibió.
  - Sin dataset (una consulta suelta, o se borró) decide la conexión: se entregan a quien hoy la
    ve entera. Sin conexión no se puede saber, y no se entregan a nadie.
  - La fila lo dice con `sizesWithheld`, y la pantalla dice que no muestra las filas en vez de
    mostrar un cero.
  - La duración (`durationMs`) sigue saliendo: es un indicio grueso, anotado como menor.

### 2. El campo `error`: quién lo ve y si se recorta

El historial guarda, de una falla de la fuente, `{ errorClass, message, sourceMessage }`
(`toSourceErrorData`): `message` es el mensaje fijo del conector, que por contrato no trae nombres
ni valores; `sourceMessage` es el original de la fuente, que puede repetir un valor de una fila o
el de un parámetro que escribió otra persona (ADR 0031). La decisión se toma **al leer**, no solo
al guardar: una fila escrita antes de que existiera una política trae el mensaje completo.

- **Lo ve cualquiera que liste:** el código de la app, la clase del error de la fuente, el
  motivo y el límite (`reason`, `limit`: texto corto de letras minúsculas, números y guion bajo,
  lo demás no sale) y el mensaje fijo del conector, sin credenciales (`scrub`).
- **Solo lo ve quien corrió esa ejecución:** el mensaje original de la fuente, y solo si hoy
  puede editar consultas y ve toda la conexión (`connectionAccess`: sin política, o con ella y
  acceso completo). Es la misma regla con que se le mostró al ejecutar (`canSeeSource` en
  `runQuery`), tomada ahora. Si la conexión se borró, o no se puede saber, no se muestra.
  Quien ve la auditoría ve la clase y el código de la ejecución de otra persona, no su mensaje:
  de otra forma no vería nunca el valor de un parámetro ajeno (el historial guarda solo su huella
  a propósito).
- **Se recorta** a 300 caracteres (sin partir un carácter), con una marca
  (`sourceMessageTruncated`). La fuente puede mandar hasta 4000 (`MAX_SOURCE_MESSAGE_LENGTH`) y la
  lista trae hasta 100 filas por página.
- **Nada más del `error` guardado sale:** ni las columnas que nombra una política que no calza
  (`access_policy_not_applicable`: son nombres de la configuración, pero no de quien lista), ni
  lo que traiga de más.

### 3. Estimar antes de ejecutar: `POST /api/w/[slug]/queries/estimate`

`estimateQuery` (`query-run.ts`) recibe el mismo cuerpo que `queries/run` y hace los mismos pasos
1 a 4 (permiso `query.edit`, acceso a datos, parámetros, filtro de solo lectura). De ahí sale a la
fuente **solo por `session.estimate`**: nunca por `execute` ni `start`. Para el motor y para la
fuente es un ensayo (`dryRun` en la bodega; `explain` sin ejecutar en Postgres).

- **Tres respuestas distintas**, para no inventar un número:
  - `unsupported`: el conector no declara `estimate` (o su sesión no lo trae). No se abre la
    sesión.
  - `unknown`: sabe estimar, pero esta vez no informó ni bytes ni filas. Trae el tope y el umbral.
  - `estimated`: lo que informó. Un dato que no informó va vacío. Trae el tope de lectura que
    valdría al ejecutar (instalación, conexión y petición: el de la petición lo baja, nunca lo
    sube) y `overLimit`, que dice que los bytes estimados pasan ese tope. Si lo pasan, ejecutar no
    iría a la fuente: el motor lo rechaza antes (ADR 0031, paso 6). Trae también el umbral de la
    conexión (`confirmReadBytes`) y `overConfirm` (ver abajo). `overLimit` y `overConfirm` son dos
    cuentas distintas: uno corta, el otro pide confirmar.
- **Sin precio ni moneda.** La fuente informa bytes y filas; el producto no sabe cuánto cobra y no
  fija una moneda. El editor muestra los bytes (en B, KB, MB, GB o TB según el tamaño) y dice que
  Mixto Lab no conoce lo que cobra la fuente.
- **Con una política de por medio** no se devuelve `rows`: es el conteo antes del filtro de filas.
- **Con un filtro de filas de por medio tampoco se devuelven los bytes** (`withheld: true`,
  `bytesRead` vacío). En una fuente que los calcula desde el plan (Postgres: filas por ancho) los
  bytes son ese mismo conteo y cambian con los valores: una persona que no ve las filas de un
  cliente averiguaba cuántas eran. `overLimit` y `overConfirm` sí se calculan con lo que informó
  la fuente, y el tope contra el que se dice `overLimit` es el de la instalación y la conexión,
  sin lo que baje la petición: con el número oculto, bajar el tope de a poco lo recuperaba. Lo
  mismo vale al ejecutar (`runLimits` en `query-run.ts`): con un filtro de filas, la petición no
  baja el tope de bytes leídos. Los demás límites sí los baja.
- **Una estimación no es una ejecución:** no deja fila en `query_run` (tampoco el intento de SQL
  libre que se rechaza por el acceso a datos: no sale ninguna fila de la fuente, y queda una
  línea de aviso en el registro, `query.estimate.failed`, con el código y el motivo) y no toca la
  caché. Deja una línea `query.estimate` en el registro, sin texto ni valores.
- **Toma un lugar en la conexión** y se corta con el mismo plazo que una ejecución, con la señal
  de quien pide. Si no, un editor podría saltarse el tope de consultas a la vez de la tarea 11
  pidiendo estimaciones. El lugar se suelta siempre (`finally`); la sesión también.
- **Los errores** salen por `answerError`, como al ejecutar: el mensaje de la fuente solo a quien
  edita (y, con política, ve toda la conexión); sin número de ejecución (`runId` vacío): no hay
  ejecución a la que apuntar. Por eso `answerError` ahora acepta `runId: null`.

### 4. La pantalla

- **La pestaña "Ejecuciones"** pasa de la lista de la sesión (en memoria, se perdía al salir) al
  historial del servidor, filtrado por el dataset que se edita: estado, y "Todas las personas /
  Solo las mías" para quien ve las de todas. De a 20, con "Ver más". Se vuelve a pedir cuando
  termina una ejecución. Las ejecuciones fallidas muestran su motivo por las mismas claves de
  error que el aviso del editor, y el mensaje de la fuente solo si la ruta lo mandó.
- **Estimar a pedido.** El botón "Estimar costo" junto a "Ejecutar" se queda (decisión mía, no
  pedida): sirve en cualquier conector que estima, tenga la conexión umbral o no, para mirar antes
  de decidir. Guarda el borrador (la fuente estima el texto guardado), pide los mismos valores que
  ejecutar y muestra lo que la fuente dijo, o que no sabe estimar, o que no informó. Si el
  resultado de la versión publicada ya está en la caché, no se lee de la fuente: el aviso lo
  dice, porque la estimación no mira la caché. Se quita sola si cambia el texto, los valores,
  qué se ejecuta o la conexión.
- **Confirmar al ejecutar:** ver la sección siguiente.
- Todos los textos van por las claves de idioma (`datasets.runs`, `datasets.estimate`, es y en).
  Los colores salen del tema (`border-danger`, `text-danger`, `text-muted-foreground`).

## El umbral de aviso de la conexión (decisión del equipo, 21-nov-2026)

"Una fuente que cobra por consulta" no se puede reconocer por el conector: el manifiesto no dice
quién cobra, y `estimate` ("costo sin ejecutar", ADR 0022) lo declaran también las fuentes
gratuitas (Postgres estima con `explain`). Que una cuenta cobre depende de su tarifa, no del
conector. Por eso el equipo decidió que lo fije quien administra la conexión, y el contrato del conector
no cambia.

- **Dónde se guarda:** `connection.query_confirm_read_mb` (migración `0031_connection_confirm_read`,
  nueva; una columna que acepta nulo y su restricción `>= 1`). Es un número, no un documento con
  versión de esquema: no hay conversión que escribir. Megabytes, como los demás límites de la
  conexión (`query_max_result_mb`); de 1 a 10.000.000 (10 TB). Vacío: la conexión no pide
  confirmar. **No es un límite**: con la confirmación la consulta corre, y no pasa por
  `narrowLimits`. El límite de lectura (`query_max_read_gb`) sigue siendo otra cosa.
- **Quién lo fija:** quien puede editar la conexión (`connection.manage`), por el mismo
  `PATCH .../connections/[id]` y el mismo formulario de límites de la pantalla de la conexión
  (`queryLimits.confirmReadMb`), con su fila de auditoría antes y después. Un editor sin
  `connection.manage` recibe `forbidden`.
- **Lo hace cumplir el motor, no la pantalla.** `runQuery` es el único camino que va a una
  fuente, y ahí se mira el umbral, con la estimación que el paso 6 ya hace en cada ejecución
  (`passReadConfirmation` en `packages/query/src/execute.ts`; en una fuente que lanza trabajos, el
  conductor de `query-jobs.ts` lo llama antes de lanzar el suyo). Vale igual para la pantalla, el
  agente y cualquier llamada a `queries/run` o `queries/jobs`:
  - Lo estimado no llega al umbral (`bytesRead < umbral`): ejecuta.
  - Llega (`>=`, "desde"), o la fuente estima pero no informó bytes (no se puede saber): **no se
    ejecuta**. Responde 409 `conflict` con motivo `read_confirmation_required` y, en los detalles,
    `estimatedBytesRead`, `confirmReadBytes` y `withheld`. No es una ejecución ni una falla: no
    deja fila en `query_run`, y queda una línea `query.run.confirmation_required` en el registro,
    sin texto ni valores.
  - Para ejecutarla, quien pide vuelve a llamar con lo que aceptó: `confirmRead: { bytesRead }`,
    el número que le mostró el rechazo (o `null` si no había número). **Lo aceptado cubre hasta
    ese número y no más.** Si entre el aviso y la confirmación lo estimado creció (otra persona
    publicó otra versión, cambió la fuente), el motor vuelve a rechazar con el número nuevo.
    Aceptar sin número cubre solo el caso sin número.
  - La fuente no sabe estimar (no declara `estimate`): ejecuta directo, como antes.
  - La estimación falla o tarda: es la ejecución la que falla, con su error. Nada corre en
    silencio, porque no hay un paso aparte que pueda fallar sin que se note.
  - Lo que sale de la caché no lee de la fuente y no pide confirmar.
  - Sin umbral nada cambia: ni los recorridos ni Postgres.
- **Con un filtro de filas de por medio** el rechazo no dice el número (`withheld: true`,
  `estimatedBytesRead` vacío), por lo mismo que la estimación. Esa persona acepta sin número
  (`bytesRead: null`), y ningún número aceptado se compara: si se comparara, sería una forma de
  preguntar "¿pasa de tanto?".
- **La cola.** El pedido guardado de una consulta larga lleva lo aceptado: pasa a la forma 3
  (`QUERY_JOB_REQUEST_VERSION`), con su conversión y su prueba. Las formas 1 y 2 se leen sin
  confirmación, lo más cerrado. El umbral se mira al correr, igual que por el camino directo: sin
  lo aceptado, la consulta larga termina `failed` con `read_confirmation_required` y no se
  ejecuta ni lanza un trabajo en la fuente.
- **Quién no confirma: el precalentado** (_propuesta_, aceptada por el orquestador el
  21-nov-2026; se le contó al equipo). `origin: "prewarm"` no tiene una persona delante: lo configuró
  quien administra y corre solo. Si exigiera confirmación, un dataset precalentado sobre una
  conexión con umbral dejaría de precalentarse sin que nadie lo viera. Corre, y queda a la vista:
  la fila del historial lleva `read_unconfirmed` (columna nueva de `query_run`, en la misma
  migración 0031) y hay una fila de auditoría `query_run.read_unconfirmed`, a nombre de quien
  encendió el precalentado, con el umbral y lo estimado. `editor`, `agent` y `page` sí confirman;
  cómo se le pide a quien mira una página lo decide F2.
- **Qué hace la pantalla.** Ejecuta. Si el motor responde `read_confirmation_required`, muestra
  lo que dijo (lo estimado, el umbral) con "Ejecutar" y "Cancelar". "Cancelar" no ejecuta nada.
  "Ejecutar" reenvía la petición con lo aceptado. La pantalla no estima por su cuenta ni guarda
  si la conexión tiene umbral: no hay nada suyo que pueda quedar viejo. Si cambia el texto, los
  valores, qué se ejecuta o la conexión, la confirmación pendiente se quita.

## Supuestos y qué pasa si fallan

- **Lo que se compara con el umbral es lo que la fuente estima.** Una fuente puede estimar de
  menos y no pedir confirmación por una lectura que después resulta grande. No se pierde ni se
  corrompe nada, y el tope de lectura sigue cortando; falta el aviso. Es el mismo supuesto que
  "La estimación vale lo que valga la fuente", más abajo.
- **Confirmar es de quien llama.** El motor comprueba que la petición trae lo aceptado y que
  alcanza; no puede saber si detrás hubo una persona. Un cliente que mande de entrada un número
  enorme en `confirmRead` se salta el aviso, igual que una persona que confirma sin leer. Por eso
  la pantalla solo reenvía el número que mostró, y el agente no manda `confirmRead` por su
  cuenta. Lo que corta de verdad sigue siendo el tope de lectura.
- **Queda un sí o no contra el umbral.** Con un filtro de filas, la persona no recibe el número,
  pero sí sabe si su consulta llegó al umbral o al tope, que fijó quien administra y ella no
  mueve. Es una pregunta fija por consulta, no una forma de recuperar el número: el tope de
  bytes ya no lo baja la petición cuando hay un filtro de filas.
- **Quien tiene `query.edit` puede ver las ejecuciones propias de cualquier dataset del espacio.**
  Hoy un dataset no tiene visibilidad propia: la política de acceso decide qué datos ve cada
  persona, no si ve que el dataset existe. Si F2 o F3 le dan una visibilidad propia a datasets o
  páginas, `listQueryRuns` tiene que filtrar por ella (ver "Para las tareas que siguen"). Si no se
  hace, la lista mostraría ejecuciones de lo que la persona ya no ve (código, duración, filas:
  nunca los datos).
- **La hora de la base solo se compara con ella misma.** Mismos supuestos y mismo efecto que el
  ADR 0077: una transacción larga puede confirmar una fila "más vieja" que otra ya listada, y
  aparece al volver a abrir la lista; nada se pierde ni se repite dentro de un recorrido.
- **El filtro por persona, estado u origen se aplica sobre el recorrido por hora.** Con millones de
  ejecuciones de otras personas en un espacio, pedir "solo las mías" lee más filas de las que
  devuelve. La retención acota la tabla a 90 días; si falla el supuesto, la lista es lenta, no
  equivocada. Un índice `(workspace_id, user_id, created_at)` sería una migración nueva: queda
  abierto.
- **La estimación vale lo que valga la fuente.** Una fuente puede estimar de menos. Por eso al
  ejecutar siguen los otros tres sitios donde se hace cumplir el tope de bytes (ADR 0035): el
  ensayo propio del conector, el tope que viaja a la fuente y lo que informa la fuente por lote.
  Si la estimación se queda corta, ejecutar igual no pasa del tope.
- **El mensaje fijo del conector no trae valores.** Es lo que pide el contrato (ADR 0022) y lo
  vigilan la suite de conformidad y la prueba del secreto filtrado. Si un conector lo rompiera,
  saldría en esta lista a quien la vea; además pasa por `scrub`, que oculta credenciales.
- **Recortar a 300 caracteres corta el mensaje de la fuente.** Quien necesite el entero lo lee al
  volver a ejecutar (la respuesta de la ejecución trae hasta 4000).

## Lo que cuesta

- El editor ya no muestra las ejecuciones de la sesión mientras se escriben: espera a que
  terminen y se vuelve a pedir la lista. Una ejecución que falló antes de la autorización (un
  valor sin llenar, que la pantalla rechaza sola) nunca estuvo en el servidor, y no aparece.
- Cada persona con `audit.view` ve las ejecuciones de todo el espacio, incluidas las que
  intentaron SQL libre sobre una conexión con política y fueron rechazadas (ADR 0032): sin texto y
  sin valores.

## Para las tareas que siguen

- **Agente (F5a):** llama a `GET queries/runs` y a `POST queries/estimate` con el actor de quien
  pregunta; no hay un camino aparte. Las respuestas tienen esquema estricto y códigos estables
  (`history_other_people`, `invalid_cursor`, `invalid_fields`). El paso 3 del analista ("estima el
  costo") usa `estimate`: `unsupported` y `unknown` se dicen tal cual, no se inventa un costo.
- **F2 (páginas):** una ejecución con `origin: "page"` la corre quien mira la página (`page.view`,
  sin `query.edit`) y hoy esa persona no puede listar nada. Quien dé una pantalla de historial a
  quien mira páginas decide aquí qué ve. Y si un dataset o una página tienen visibilidad propia,
  `listQueryRuns` filtra por ella.
- **Agente (F5a):** no tiene que estimar antes para cumplir el umbral: `runQuery` lo detiene con
  `read_confirmation_required`. Le toca mostrarle a quien le preguntó lo que dice el rechazo y,
  si acepta, volver a llamar con `confirmRead`. Nunca manda `confirmRead` por su cuenta.
- **F2 (páginas):** `origin: "page"` también confirma. Quien construya las páginas decide cómo
  se le pide a quien mira una (o si una página sobre el umbral se resuelve con caché o
  precalentado).
- **Precio:** convertir bytes a dinero necesita un precio por unidad y una moneda de la
  instalación; es configuración, no código.
- **Pantalla:** la ruta ya filtra por conexión, origen y fechas; el editor ofrece estado y persona.
  Una pantalla de historial del espacio (F4, "Centro de operación") los usa tal cual.

## Cómo se prueba

- `apps/web/src/server/query-history.test.ts` (30, con la base de verdad; las de la revisión:
  la conexión que se está quitando, y las cifras con una restricción de filas, propias y de otra
  persona, sin dataset, sin conexión, al quitar la política y de punta a punta): quién ve qué (cada
  permiso, el rechazo de pedir a otra persona, otro espacio, conexión o dataset borrados);
  cada filtro; el recorrido de páginas contra el orden que dice la base, con filas de la misma hora
  y de microsegundos distintos y varios tamaños de página; el esquema de la ruta (lo que rechaza);
  el campo `error` en cada celda (quien corrió, otra persona, con política, sin conexión,
  recorte, lista cerrada de campos, un valor repetido por la fuente) y la prueba del secreto
  filtrado sobre la lista.
- `apps/web/src/server/query-estimate.test.ts` (20): con la fuente en memoria que informa bytes
  y filas, que no ejecuta (`activity.queries` queda en 0), sin historial ni lugar tomado después;
  el tope; un conector que no estima (no se abre su sesión); uno que no informó; los mismos permisos
  y el mismo acceso que ejecutar; el plazo, y que quien deja de esperar corta en la fuente. Y el
  umbral en la estimación: sin umbral nunca dice que hay que confirmar; con umbral, debajo no, en
  el umbral y encima sí; sin bytes no se puede decir que lo alcanza; quitarlo, que el de una
  conexión no es el de otra, y con un filtro de filas, sin entregar el número.
- `apps/web/src/server/query-estimate-postgres.test.ts` (7, contra un Postgres de verdad): que la
  estimación cambia con el valor del parámetro, que quien tiene un filtro de filas no recibe el
  número ni lo recupera bajando el tope, ni al estimar ni al ejecutar, y lo que el planificador
  evalúa al estimar (una función inmutable que escribe no deja nada; una que se demora se corta
  en el plazo y deja de correr en la fuente).
- `apps/web/src/server/query-read-confirm.test.ts` (14): el umbral en el motor. Una llamada
  directa sobre el umbral se rechaza sin ejecutar, sin historial y sin lugar tomado; el umbral
  puesto después de abrir el editor también rechaza; lo aceptado no cubre una estimación mayor ni
  una versión publicada entre el aviso y la confirmación; sin bytes; con filtro de filas; el
  precalentado (por `runQuery` y por su tarea, `runPrewarm`: historial y auditoría); la caché; y
  el cuerpo de las rutas.
- `apps/web/src/server/query-jobs.test.ts`: lo mismo por la cola, por los dos caminos (una fuente
  que lanza trabajos y una que corre entera), y las formas 2 y 3 del pedido guardado.
- `packages/query/src/execute.test.ts`: `passReadConfirmation` y el paso 6 de `executeQuery`.
- `apps/web/src/server/connections.test.ts`: el umbral se fija, se quita, queda en la auditoría,
  no vale 0 y solo quien administra conexiones lo cambia.
- `apps/web/e2e/umbral-de-lectura.spec.ts`: contra un Postgres de verdad con una tabla cuyo plan
  calcula varios megabytes: con umbral, lo grande se detiene y muestra su costo; "Cancelar" no
  ejecuta nada; llamar directo a `queries/run` y a `queries/jobs` tampoco (el historial sigue
  vacío); "Ejecutar" ejecuta; lo chico ejecuta directo; sin umbral, lo grande ejecuta directo; y
  con el editor ya abierto, poner el umbral detiene la ejecución siguiente sin recargar.
- `apps/web/src/components/datasets/datasets-ui.test.tsx` y
  `components/connections/query-limits-form.test.tsx`: los avisos de la estimación y de la
  confirmación (lo que dijo el motor, sin número, con filtro de filas) en es y en, que el cliente
  lee el rechazo y reenvía lo aceptado, el historial y el campo del umbral.
- `apps/web/e2e/datasets.spec.ts`: contra un Postgres de verdad, estimar (con su `explain`) y la
  pestaña leyendo el historial, con su filtro por estado.

## Cambios de la revisión (2026-11-21)

Otra sesión revisó la tarea desde cero, antes de entrar a main, buscando fallas. Encontró cuatro
graves y los arregló, cada uno con una prueba que falla sin el arreglo. El cuarto lo había
clasificado como menor; el orquestador lo subió a grave, con razón: es la misma fuga que el
segundo, por otra puerta.

1. **La confirmación del umbral vivía solo en la pantalla (grave).** `runQuery` no miraba el
   umbral: cualquier llamada a `queries/run` o `queries/jobs` ejecutaba sobre él sin confirmar, y
   el agente habría tenido que acordarse de estimar antes. Fallaba también sin salir de la
   pantalla: el editor leía al abrirse si la conexión tenía umbral, así que uno puesto después no
   valía hasta recargar; y entre el aviso y "Ejecutar" otra persona podía publicar otra versión,
   que corría sin volver a estimarse. Era un parche donde cabía lo robusto, y dejaba la decisión
   del equipo a merced de quien llamara. Ahora lo hace cumplir el motor, como dice "El umbral de
   aviso de la conexión": con la estimación de esa misma ejecución, con lo aceptado viajando en
   la petición y cubriendo solo hasta ese número, y sin dejar fila en el historial cuando
   rechaza. La pantalla ya no estima antes de ejecutar ni guarda nada sobre el umbral
   (`confirmsRead` se quitó): reacciona al rechazo.
   - El pedido guardado de una consulta larga pasó a la forma 3, con su conversión.
   - `packages/query/src/execute.ts` es ruta sensible: el cambio ahí es `passReadConfirmation` y
     una opción de `executeQuery` (`readConfirmation`); sin la opción, el motor hace lo de antes.
   - La migración 0031 se volvió a generar en su lugar (todavía no estaba en main): suma
     `query_run.read_unconfirmed`.
   - _Propuesta, aceptada por el orquestador:_ el precalentado no confirma y queda anotado en el
     historial y en la auditoría (acción nueva `query_run.read_unconfirmed`).
2. **Con un filtro de filas, la estimación decía cuántas filas hay de lo que la persona no ve
   (grave).** La tarea ocultaba `rows` "porque es el conteo antes del filtro", pero entregaba los
   bytes, que en Postgres son filas por ancho. Contra un Postgres de verdad, una persona que solo
   ve el norte recibía 486.000 bytes para un cliente del sur y 27.000 para otro, y ninguna fila
   de los dos al ejecutar. Ahora, con un filtro de filas, la estimación y el rechazo del umbral
   van sin número (`withheld`), y `overLimit` no se compara con un tope que la persona pueda
   mover.
3. **Bajando `maxBytesRead` al ejecutar se recuperaba ese mismo número (grave).** Con un filtro
   de filas, `queries/run` con un tope pedido de 100.000 bytes rechazaba al cliente grande del sur
   y dejaba pasar al chico: una pregunta de sí o no sobre lo estimado antes del filtro, y con unas
   veinte, el número entero. El camino es anterior a esta tarea (el paso 6 del ADR 0031), pero el
   umbral nuevo lo abarataba: en una conexión con umbral, la rama que antes ejecutaba y dejaba su
   fila en el historial ahora respondía `read_confirmation_required`, sin ejecutar y sin rastro.
   Por eso se cerró aquí: con un filtro de filas, lo que la petición baje del tope de bytes leídos
   no vale, ni al ejecutar, ni por la cola, ni al estimar (`runLimits`). Lo pedido se valida igual,
   y a quien ve todas las filas su tope le sigue valiendo.

4. **El historial entregaba lo que leyó la fuente a quien no recibe todas las filas (grave).**
   La ruta del historial es nueva de esta tarea, y traía `bytesRead` de cada ejecución: el mismo
   número de antes del filtro que la estimación ya no entrega, ahora medido en vez de estimado.
   Además, a quien ve las ejecuciones de todas las personas le decía cuántas filas recibió otra
   persona de un dataset del que ella ve solo una parte. Ahora esas cifras no salen, como dice
   "Las cifras de lo que leyó la fuente", en la sección 1.
   - Al arreglarlo apareció un hueco de los arreglos 2 y 3: miraban solo la decisión `filtered`, y
     a quien no le llega **ninguna** fila (`none`, le falta un valor en un atributo) el motor
     igual le estima y le ejecuta la consulta en la fuente. Esa persona seguía recibiendo el
     número por la estimación, por el rechazo del umbral y bajando el tope. Las cuatro puertas
     usan ahora la misma pregunta, `rowsHeldBack` (`packages/query/src/execute.ts`): no recibe
     todas las filas, por filtro o porque no recibe ninguna.

Lo que se comprobó y resistió:

- **El historial.** Rompiendo a mano cinco reglas (acotar al espacio, "solo las mías", el mensaje
  de la fuente solo a quien corrió, ver toda la conexión, quitar credenciales), sus pruebas caen.
  No se encontró un filtro ni una página que entregue algo de otro espacio o de otra persona. Una
  conexión que se está quitando (`deleting_at`) no le abre el mensaje de la fuente a quien no la
  veía entera: quedó como prueba.
- **Estimar no ejecuta.** `explain` va como sentencia preparada (una sola), dentro de la
  transacción de solo lectura y con plazo. El planificador sí evalúa una función declarada
  inmutable con argumentos constantes: una que escribe falla y no deja nada, y una que se demora
  se corta en el plazo y deja de correr en la fuente (unos 60 ms después). Es anterior a esta
  tarea: el paso 6 ya estimaba en cada ejecución. En la bodega es un ensayo (`dryRun`).
- **La migración 0031** corre sobre una tabla con filas, el esquema no deriva de ella, y el
  umbral rechaza 0, negativos y lo que no cabe; por la ruta, además, decimales, textos y más de
  10.000.000.
- **Textos y colores:** las claves de es y en son las mismas, y los componentes nuevos no
  escriben textos ni colores.

Queda abierto (no se arregló aquí):

- Menores: la lista está en el PR de la revisión y en el issue que abra el orquestador.

## Nota del 27-nov-2026 (ADR 0183)

Lo que pide una página publicada que declara el dataset no pregunta por el umbral de aviso: publicar
la página cuenta como la confirmación de quien la publicó, y quien la mira no tiene cómo confirmar.
Corre como el precalentado y el refresco (`unattended`): queda marcado en el historial
(`readUnconfirmed`) y en la auditoría (`query_run.read_unconfirmed`, con `pageId`). El tope de
bytes leídos sigue cortando. Fuera de la página, quien ejecuta sigue confirmando como aquí.
