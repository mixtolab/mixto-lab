# 0092. Pruebas que no dependen de cuánto tarda la máquina

Fecha: 2026-11-21. Estado: aceptada, revisada (ver "Cambios de la revisión", al final). Arreglo (N2). Toca una ruta
sensible, pero solo sus pruebas: `packages/platform/src/materialization/postgres.test.ts` y
`postgres-session.settings.test.ts`, y por eso lleva su revisión propia. Cambia además un archivo
del producto, `apps/web/src/server/files.ts` (una opción, ver 4). Lo marcado como propuesta no
estaba pedido. Sigue el [ADR 0042](0042-plazos-de-las-pruebas.md) (ningún plazo sube) y el
[ADR 0086](0086-tope-de-conexiones-para-toda-la-corrida-de-pruebas.md) (una prueba también espera
su reserva, y esa espera cae fuera de su plazo).

## Qué pasaba

Siete pruebas daban rojo por plazo en PR que no las tocaban, cuando la máquina tenía varias
corridas a la vez. Se midieron antes de cambiar nada, cada una sola (`vitest run <archivo>`) y con
la máquina cargada a propósito: 14 procesos que ocupan la CPU y `TURBO_FORCE=true pnpm test`
entero repetido, a la vez (carga del sistema entre 40 y 57 con 12 núcleos). Cinco corridas de cada
archivo, y donde no bastó, la medición del gancho o de la prueba por separado:

| Prueba                                                     | Sola    | Cargada (antes del arreglo)                              | Causa                                                                    |
| ---------------------------------------------------------- | ------- | -------------------------------------------------------- | ------------------------------------------------------------------------ |
| `postgres-session.settings`, "tienen cada una un texto…"   | 0,9 s   | pasó de sus 5 s en 3 de 5 corridas                       | unas 900 preguntas al servidor, una tras otra                            |
| `connection-delete`, "dos pasadas a la vez…"               | 0,3 s   | pasó de sus 5 s en 3 de 5 corridas                       | tres rondas completas en una sola prueba                                 |
| `files-sweep`, "con más de 200 subidas vencidas…"          | 1,2 s   | de 5 a 25 s; pasó de sus 30 s en 1 de 6 corridas         | 200 fallas por vuelta, en cuatro vueltas: miles de idas y vueltas        |
| `files`, "la vista previa recorta los valores muy largos…" | 0,4 s   | no se reprodujo en 5 corridas (sí en el control)         | 15 MB de texto por prueba para probar un recorte de 500 caracteres       |
| `query-slots`, "el que espera recibe el lugar…" y otras    | 0,6 s   | no se reprodujo en 5 corridas (sí en el control)         | esperaban 100 o 150 ms de reloj y suponían que el otro ya estaba en cola |
| `schema`, "varias instancias pueden migrar a la vez…"      | 0,2 s   | 4 a 11 s en 12 corridas (migrar 2 a 6 s, borrar 1 a 5 s) | trabajo lento a propósito: crea, migra y borra su propia base            |
| `postgres.test.ts`, el gancho final (`afterAll`)           | 1 a 2 s | 2 a 11 s en 8 corridas                                   | borrar la base, dos bases más y más de cien roles uno por uno            |

Las que no se reprodujeron lo dicen: no se les inventa una falla. Se arreglan por lo que sí se
mide (volumen de trabajo, relojes y supuestos de orden) y se comprueban con las 20 corridas.

La de `query-slots` tenía además dos relojes escondidos: un tope de tiempo para "sin esperar" y
otro de `WAITING_TTL_MS + 2 s` para el turno vencido, que dormía 5 s de verdad.

## Decisión

1. **Esperar el hecho, no el reloj** (ADR 0042, punto 3). `query-slots.test.ts` ya no duerme:
   `untilWaiting` espera a que la conexión tenga las filas `waiting` que la prueba supone, y el
   plazo de la prueba la corta si nunca llegan. Donde se medía con el reloj que algo no esperó
   ("con la cola llena… sin esperar"), la espera de la política pasa a ser de un minuto: si la
   respuesta esperara, la prueba se acabaría por su plazo antes, sin medir milisegundos. En la prueba
   de la fila vencida se mira, con el reloj de la base, que el turno vive a lo más
   `WAITING_TTL_MS`, y se lo adelanta con SQL en vez de dormir 5 s. En la de "nunca pasan más del
   tope" (ahora 12 peticiones, no 24) cada una guarda su lugar hasta que se ve el tope lleno (o ya
   no queda quién lo llene), y se comprueba que el máximo fue exactamente 3: con 20 ms de reloj, una
   máquina cargada no dejaba que dos coincidieran. En la de "orden de llegada", el segundo usa una
   base propia de una sola conexión que la prueba ocupa: mientras no pueda mirar la cola, al soltarse
   el lugar solo lo mira el tercero y tiene que dejarlo pasar. Con 150 ms de dormir, que el tercero
   no se colara dependía de la suerte del reloj; ahora un mutante que lo deja colarse da rojo cada
   vez (con la prueba de antes y la mía sin esta base, daba verde o rojo según el reloj).
2. **Menos trabajo por prueba, sin cambiar lo que comprueba:**
   - Codificaciones: una sola consulta pregunta qué sabe escribir cada codificación (una función
     de la base que atrapa el error de `convert_to`), en vez de 41 × 23 preguntas.
   - Borrado de conexiones: las tres rondas pasan a tres pruebas (`it.each`), cada una con su
     espacio. Comprueban lo mismo que antes y la auditoría por ronda.
   - Vista previa: los valores miden 20 veces lo que muestra la vista previa (10.000 caracteres),
     no 300.000.
   - Limpieza de subidas: el lote es de 5, no de 200 (el producto lo toma por una opción,
     `batchSize`, ver 4). Lo que se prueba es que la cola llega a las que siguen sin quedar detrás
     de las que siempre fallan, y eso no depende de que el lote sea de 200.
   - Almacén (`postgres.test.ts`): las dos pruebas que dan permisos a un dueño de poco alcance
     comparten una sola base aparte, y los roles se borran en una sola sentencia.
3. **Un plazo propio solo para lo lento a propósito y medido.** La de migraciones simultáneas
   (`schema.test.ts`) crea, migra y borra su base: 4 a 11 s con la máquina cargada. Ya llevaba sus
   30 s (ADR 0042, punto 2); no se sube ni se baja. Se corrige el comentario con lo medido.
4. **Una opción en el producto (propuesta):** `sweepStaleUploads(deps, only, { batchSize })`.
   Por defecto sigue siendo `UPLOAD_SWEEP_BATCH` (200). Solo la usa la prueba.

## Cómo se comprobó que cada prueba sigue cuidando lo suyo

Ver el PR: por cada una, lo que se rompió a propósito y el rojo que dio.

## Riesgo que queda

- La del lote de 5 ya no prueba el valor 200 de `UPLOAD_SWEEP_BATCH`: si alguien lo cambia, ninguna
  prueba lo nota (antes la prueba usaba la constante, y tampoco lo habría notado). La revisión lo
  cerró con una prueba aparte (ver "Cambios de la revisión").
- Los 30 s de `schema.test.ts` y del gancho del almacén son holguras, no garantías (ADR 0042): una
  máquina todavía más cargada vuelve a pasarlos. Lo que queda es crear y borrar bases, cuyo costo
  es del servidor de pruebas (cada `DROP DATABASE` fuerza un punto de control), y no se arregla en
  los archivos de pruebas.

## Para las tareas que siguen

- Una prueba que supone que "otro ya está en la cola" o "ya pasó el tiempo" espera el hecho (una
  fila, un contador, un evento), con el plazo de la prueba como único límite.
- Una prueba que mide cuánto tardó algo con el reloj real no entra: se comprueba la causa (el
  motivo del error, la fila) y, si hace falta, se alarga la espera de la política para que esperar
  sea lo que la haga fallar.
- Antes de poner un plazo propio, medirla sola y con la máquina cargada; el PR dice las dos cifras.
- Para cargar la máquina: 14 procesos de CPU y `pnpm test` entero, a la vez, y detenerlos por su
  número al terminar.
- De la revisión: al cambiar un reloj por un hecho, hay que correr contra la prueba nueva y contra
  la de antes el cambio del producto que el reloj cuidaba. Alargar la espera de la política ve a
  quien espera su turno, pero no a quien duerme un rato y después responde. Y el hecho tiene que
  ser el que el reloj dejaba pasar: en "quien se cayó esperando", que el turno ya se renovó, no
  solo que existe.
- De la revisión: dos pruebas que comparten una base aparte comparten también lo que el almacén
  crea en ella. Si cada una usa su credencial, la segunda puede pasar por un "permiso denegado" que
  no es el que quiere mirar.

## Cambios de la revisión

Revisión propia (2026-11-21), en otra sesión y desde cero. Por cada prueba cambiada se
rompió a propósito lo que cuida, con la prueba nueva y con la de `main`: un cambio del producto que
la de `main` ve y la nueva no es una comprobación aflojada. Salieron cuatro, las cuatro graves, y
se arreglaron con su prueba. Lo demás se sostiene.

**1. `query-slots`, "quien se cayó esperando": esperaba el hecho equivocado**

- La prueba esperaba a que el turno existiera y mataba la instancia ahí mismo, antes de que lo
  renovara. Los 150 ms de antes dejaban pasar varias renovaciones. Con la renovación cambiada para
  durar lo que dura un lugar (un minuto, `holdMs`), la prueba nueva pasaba 3 de 3 y la de `main`
  fallaba 3 de 3.
- Además, quien llegaba después ya no se ponía en la cola: pedía el lugar sin esperar, con el turno
  abandonado ya vencido. Con la limpieza de lo vencido hecha solo al llegar (y no por quien ya
  espera), la nueva pasaba y la de `main` fallaba.
- Ahora la instancia muere con su turno renovado al menos una vez (el hecho es que cambió su
  vencimiento), se mira con el reloj de la base que el turno vive a lo más `WAITING_TTL_MS` al
  entrar y después de renovarse, y quien llega después se pone detrás del turno abandonado y
  recibe el lugar cuando ese turno vence (se adelanta el reloj de esa fila, sin dormir). La espera
  de la política es de un minuto: lo único que corta la prueba es su plazo.
- Con el arreglo dan rojo los cuatro: renovar por un minuto, limpiar solo al llegar, el turno que
  al entrar vive la espera entera y no limpiar lo vencido.

**2. `files-sweep`: nadie miraba el lote de producción**

- La prueba pasó a fijar siempre `batchSize: 5`, y ninguna otra corre la limpieza con tantas
  subidas como para llegar al tope. Con el camino sin opción cambiado para no tener tope
  (`options?.batchSize ?? 1_000_000`), las cuatro pruebas que usan la limpieza pasaban; la de
  `main` fallaba (`{ removed: 5, failed: 200 }`). Ese camino es el de producción: la cola de cada
  hora (`tick.ts`) y cada subida nueva (`files.ts`, al anunciarla) llaman sin opción. Ninguna de
  las dos deja pasar `batchSize` desde una petición.
- Prueba nueva: con 201 subidas vencidas y sin opción, la vuelta toma 200. Para no traer de vuelta
  los cientos de idas y vueltas, la base responde la consulta de la vuelta y, al reclamar cada
  subida, dice que ya no está para tomarla (el camino de "otra pasada la tiene"): se cuentan los
  reclamos, sin una ida y vuelta por subida. Tarda 16 ms sola. La primera versión hacía fallar
  cada reclamo y anotaba la falla en la base (200 idas y vueltas): con carga llegó a 3,0 s de sus
  5 s, y se cambió por esta. La prueba fija además el valor 200 (ADR 0043).

**3. `postgres.test.ts`: "sin permiso para crear roles" pasaba por otro motivo**

- Las dos pruebas de la base aparte usaban cada una su dueño. Las tablas con que el almacén se
  ordena son de quien las creó: el segundo dueño recibía "permiso denegado" (42501) sobre las del
  primero, antes de llegar a crear el rol, y el almacén da el mismo aviso para cualquier 42501
  (`cannot_create_roles`). La prueba pasaba sin mirar la creación del rol, y solo en ese orden:
  sola, sí la miraba. Con el producto cambiado para dar otro aviso cuando falla crear el rol, la
  de `main` fallaba, la nueva pasaba en el orden del archivo y fallaba sola.
- Ahora las dos pruebas usan el mismo dueño en la misma base, y cada una le pone o le quita el
  permiso de crear roles: no dependen del orden (probado en los dos órdenes y cada una sola). La
  prueba comprueba además el motivo: las tablas del almacén son de esa credencial y el rol de la
  conexión no existe. Se conserva una sola base aparte.

**4. `query-slots`, "con la cola llena… sin esperar": el reloj se fue y no quedó nada en su lugar**

- La prueba de `main` pedía que el rechazo tardara menos de un segundo. El arreglo quitó esa
  medida y alargó la espera de la política a un minuto, para que esperar el turno la hiciera
  fallar por plazo. Eso ve a quien se pone en la cola, pero no a quien duerme un rato y después
  rechaza: con una pausa de 1,5 s antes del rechazo (`query-slots.ts`, antes de
  `throw busy("queue_full")`), la prueba nueva pasaba y la de `main` fallaba.
- Ahora "sin esperar" es un hecho: quien espera en la cola escucha su señal mientras duerme (por
  eso cancelar lo despierta en seguida), así que la prueba le pasa una señal a quien va a ser
  rechazado y comprueba que nunca la escuchó. Da rojo con una pausa de 1,5 s y también con una de
  1 ms, que la medida de antes dejaba pasar.
- **Queda cerrado solo en parte, y se dice.** La prueba supone que toda espera de la cola pasa
  por `pause` y que `pause` escucha la señal. Si eso deja de ser cierto (alguien duerme antes del
  rechazo con un `setTimeout` a secas), la prueba pasa aunque la respuesta duerma, hasta el plazo
  de la prueba: con esa pausa de 1,5 s la de `main` falla y esta pasa. Lo que pasa entonces es
  una respuesta lenta que ninguna prueba ve; no se pierde ni se corrompe ningún dato. Verlo del
  todo pide medir tiempo, o que la cola reciba su espera desde afuera (un cambio del producto, que
  no es de esta revisión). Tampoco hay prueba de que cancelar despierte en seguida a quien
  duerme: con una pausa que no escucha la señal pasan las once pruebas, porque después de dormir
  se mira la señal y se sale igual con `cancelled`, hasta 250 ms más tarde.

**Lo que se comprobó y se sostiene**

- Dan rojo con la prueba nueva: el orden de llegada roto (4 de 4), la cola llena que espera, el
  tope superado, perder la fila, cancelar sin `cancelled`, la baja final sin candado de fila (3 de
  3), el lote que ignora `batchSize`, el orden `nulls last` y la vista previa sin recorte. No se
  repitieron los dos del PR que quedan: migrar sin serializar (`schema.test.ts` solo cambió un
  comentario) y el almacén sin cerrar en el gancho final.
- El mapa de textos de las 41 codificaciones es igual con una consulta que con las 900 de antes,
  contra el mismo servidor.
- Ningún plazo subió. Se quitó el de 15 s de "quien se cayó esperando".
- Con la máquina cargada a propósito y dentro del turno del control (14 procesos de CPU,
  `pnpm test` entero repetido y las tres corridas a la vez; carga del sistema entre 36 y 164 con
  12 núcleos), sobre el estado con los tres primeros arreglos de la revisión (commit `8aeee1e`):
  las siete, 20 de 20 (60 corridas en verde). El máximo de cada una contra su plazo: migraciones simultáneas 9,9 s de 30; cada ronda
  de "dos pasadas a la vez" 3,5 s de 5; "nunca pasan más del tope" 2,1 s de 5; la del lote de 5,
  2,3 s de 30; la vista previa 1,4 s de 5; las demás de `query-slots`, menos de 0,6 s; la de
  codificaciones, 0,06 s.

- Lo que cambió después de esas 20 vueltas (la prueba del lote de producción, más barata, y la
  de "sin esperar") se repitió aparte: `query-slots.test.ts` y `files-sweep.test.ts`, 20 veces
  más con carga y dentro del turno. El resultado está en el PR de la revisión.

**Lo que no quedó demostrado**

- `files.test.ts` y `query-slots.test.ts` de antes del arreglo pasaron 5 de 5 con carga de 31 a
  50: su rojo no se reprodujo tampoco en la revisión. Se arreglan por lo que se ve en el código.
- El gancho de `postgres.test.ts` que pasó de 30 s en el control sigue sin identificar.
  Medidos desde adentro, cuatro corridas de cada lado con carga de 50 a 106: antes del arreglo,
  `beforeAll` de 2,4 a 5,5 s y `afterAll` de 2,8 a 9,2 s; después, `beforeAll` de 2,3 a 4,2 s y
  `afterAll` de 1,2 a 5,7 s. Ninguno se acercó a los 30 s, y con cuatro muestras la mejora del
  `afterAll` no se separa del ruido.

Los menores de la revisión van en el informe y los vuelve issue el orquestador.

## Cambios de la revisión

Menores de la revisión anterior ([ADR 0104](0104-la-cola-de-lugares-recibe-su-espera-desde-afuera.md)).

- **Los bucles de espera de `query-slots.test.ts` terminan con su prueba.** `untilWaiting`,
  `untilBlocked` y los bucles de "orden de llegada" y "nunca pasan más del tope" salen con la señal
  del contexto de Vitest o con una propia que la prueba activa en su `finally`. Las colas que la
  prueba deja esperando reciben esa señal, y los lugares que quedan tomados se sueltan. Con el
  tope superado a propósito en el camino de tomar el lugar (`maxConcurrent + 1`), "nunca pasan"
  falla por su comprobación (4 de 3, 3 de 3 corridas). Las pruebas que esperan un hecho que con la
  rotura nunca llega (por ejemplo, un segundo que espera en la cola) siguen terminando por su plazo,
  como dice el punto 3 de este ADR; lo que cambia es que no dejan nada corriendo después.
- **La espera de la política de las pruebas pasa de 2 s a un minuto.** Con cada sentencia de
  `query_slot` 120 ms más lenta (un disparador con `pg_sleep`), todas las pruebas del archivo
  pasan; antes "perdió su fila" fallaba por `queue_timeout`. Las que cuidan la espera de la cola
  (`queue_timeout` y las del candado) ponen la suya.
- **"Nunca pasan más del tope" ya no es la más justa.** Sus relevos salen al aviso de que se soltó
  un lugar, no al sondeo de 250 ms, y pide ocho peticiones en vez de doce. **Decisión:** con doce y los
  avisos, con 60 ms más por sentencia tardaba 4,5 s de 5 s, y con 120 ms pasaba de plazo; con ocho
  pasa con 120 ms más (hasta 2,7 s). Ocho bastan para ver el cuarto lugar que un tope de más daría:
  el mutante falla 3 de 3 ("4 de 3"). Con carga de 26 su máximo fue 0,58 s (antes 2,2 s).
- **`connection-delete.test.ts`, "dos pasadas a la vez".** Armar la conexión (crearla y cargarle
  dos tablas y tres subidas) era más de la mitad del trabajo de cada ronda, y no es lo que se
  cuida: pasa al `beforeEach`. **Es una decisión, y se dice como tal:** ese armado pasa de estar
  dentro del plazo de la prueba (5 s) al del gancho (30 s, ADR 0042). Ningún plazo subió, pero lo
  armado ya no tiene el plazo corto. La carrera, que hace lo mismo de antes, queda sola contra los
  5 s: con 14 procesos de CPU y otras dos corridas a la vez (carga de 21), su máximo fue 1,1 s
  (30 corridas); el cuerpo y el gancho juntos, 3,1 s.
- **`postgres.test.ts` (`@mixto/platform`): los roles se borran de a uno**, cada uno por su cuenta
  y en una sola ida y vuelta (una función temporal que atrapa el error de cada uno). Uno que no se
  puede borrar no deja a los demás, y al final se dice cuál falló y por qué.
- **Cancelar despierta en seguida a quien duerme: ya hay prueba** (`pause` con un reloj de mentira),
  y la cola recibe su espera desde afuera (`SlotOptions.sleep`, ADR 0104): "sin esperar" mira que
  quien se rechaza nunca llama al `sleep`, y da rojo con una pausa de 1 ms. **Sigue sin verse** un
  `setTimeout` a secas antes del rechazo: pide una regla de lint o medir tiempo (queda abierto).
- **De la revisión propia** ([ADR 0104](0104-la-cola-de-lugares-recibe-su-espera-desde-afuera.md),
  "Cambios de la revisión"). Estas pruebas habían quedado más flojas que las de `main` en cuatro
  puntos, y se arreglaron: "nunca pasan más del tope" veía un tope de más 7 veces de 10 (no "3 de 3"), y ahora
  espera el hecho de que las que faltan miraron la cola con el tope lleno, con cinco peticiones y no
  ocho; "sin esperar" pide además que quien se rechaza no escuche su señal (una pausa hecha con
  `pause` a secas no pasa por `sleep`); en "perdió su fila", que la petición reciba un lugar ya no
  cuenta como haber vuelto a la cola; y cada cuánto sondea la cola, que solo cuidaba el plazo de
  "nunca pasan", tiene ahora su prueba sin reloj.
