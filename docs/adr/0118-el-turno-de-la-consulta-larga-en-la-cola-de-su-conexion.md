# 0118. El turno de la consulta larga en la cola de su conexión

Fecha: 2026-11-23. Estado: aceptada, revisada (las dos rondas; la segunda, en "Segunda ronda", al
final: reemplaza la fila del turno por la señal). Arreglo (N3, de la frontera F1-4). Lleva
revisión propia: toca `apps/web/src/server/query-run.ts` (el motor, `docs/plantillas/rutas-sensibles.md`),
además de `query-slots.ts` y `query-jobs.ts`. Cambia "una consulta entera por llamada" del
[ADR 0034](0034-cancelacion-cola-y-concurrencia.md). Lo marcado como propuesta no estaba pedido.

Viene del grave de diseño que dejó la revisión de la tarea 24 ([ADR 0114](0114-prueba-de-carga-cola-y-limite-por-persona.md),
"Grave, de la fase, sin arreglar"): con una conexión llena, la cola de consultas largas rompía dos
frases de la promesa: "una consulta pesada no frena a las demás" (4) y "nunca se queda sin correr para
siempre" (8). Las tres caras venían de main (ADR 0034 y ADR 0111).

## Las tres caras y qué cambia

1. **Quien espera en la cola directa no veía a la consulta larga.** La consulta larga pedía su lugar
   sin esperar y no dejaba nada escrito; quien espera mira cada 25 a 250 ms y ella cada 3 s o en cada
   llamada de tareas, así que el lugar que se soltaba se lo llevaba siempre quien esperaba, aunque ella
   hubiera llegado antes. Ahora su turno queda escrito en la cola de la conexión (abajo).
2. **Un refresco no se tomaba mientras hubiera una consulta larga de primer plano sin lugar.** Cada
   llamada tomaba una sola consulta entera y la de primer plano iba siempre antes.
3. **Un intento sin lugar gastaba la llamada.** Con K consultas sin lugar, la de otra conexión esperaba
   hasta K llamadas.

Las dos reproducciones de la revisión son ahora pruebas: afirmaban lo que pasaba, y ahora dan
rojo sin el arreglo y verde con él (`query-slots-turns.test.ts`, "la reproducción de la revisión, al
revés", y `query-jobs.test.ts`, "un refresco de una conexión libre se toma aunque haya una consulta
larga sin lugar en otra").

## La fila del turno

> **Segunda ronda:** ya no hay fila de turno por consulta, ni `renewTurns`, `wakeTurns`,
> `JOB_TURN_TTL_MS` ni `electedTurns`. Los reemplaza la señal (`query_job_signal`, migración 0037), que
> retiene a lo más una consulta por familia en toda la instalación: ver "Segunda ronda", "La señal".
> Esta sección queda como la decisión de la primera ronda.

- **Dónde:** una fila `waiting` de `query_slot`, la tabla de la cola directa. No hay tabla ni columna
  nueva, y no hay migración. Lleva la persona, `background`, los topes con que se tomó y `created_at`,
  que es la hora en que se pidió la consulta.
- **Qué la identifica:** su `id` es el número de la consulta (`query_slot.id = query_job.id`), la llave
  primaria: no se puede repetir. Un segundo intento de la misma consulta cae en la misma fila, y la de
  la cola directa nunca choca (su número es otro). Cuando la consulta consigue lugar, esa misma fila
  pasa a `running`.
- **Cuándo se escribe:** al pedir la consulta, en la misma transacción que crea el `query_job`, en los
  tres caminos (`submitQueryJob` con tope por persona, sin tope, y el refresco). Quien llega a la cola
  directa un instante después ya la ve, aunque ninguna llamada de tareas haya corrido (en serverless,
  hasta un minuto).
- **Cómo se renueva:** cada llamada de tareas, al empezar, renueva de una vez los turnos de **todas** las
  consultas pendientes (`renewTurns`), sin depender de cuántas consiga intentar (a lo más `JOBS_PER_TICK`
  por llamada, y las pendientes pueden ser más: una persona llega a 20, y con 19 personas, a 380). El
  intento de una consulta también renueva la suya. La llamada que parte al pedirse una consulta en modo
  servidor no renueva (`renew: false`).
- **Cómo vence sola:** por su `expires_at` contra el `now()` de la base, como el resto de `query_slot`.
  `JOB_TURN_TTL_MS` = 2 minutos. Es solo la señal de que alguien trabaja la cola: si las llamadas se
  detienen, los turnos vencen y la cola directa sigue sin ellos. No decide ningún tope, solo el orden.
- **Cuándo vale:** un turno solo vale mientras su consulta siga pendiente: en cola, o corriendo con su toma
  vigente. El reparto ignora el de una consulta con su cancelación pedida o corriendo con la toma vencida
  (su proceso murió), y borra el de una consulta ya cerrada. `finish`, la cancelación y `failAbandoned`
  también lo borran, en su transacción.
- **Si el proceso muere con la fila escrita:** la consulta sigue `queued` y otra llamada la toma y la
  renueva. Si estaba `running`, su toma vence a los 60 s (`HEARTBEAT_LEASE_MS`) y desde ahí no retiene
  nada; `failAbandoned` la cierra y se lleva la fila. Si nadie trabaja la cola, la fila vence a los 2
  minutos. En ningún caso un lugar queda reservado para siempre.
- **La invariante:** una fila de turno no puede sobrevivir a su consulta pendiente. `query_job.expires_at`
  solo se fija al cerrar y nace nula, así que `removeExpired` solo borra consultas cerradas, cuyo turno ya
  se fue. Borrar a la persona llega a `query_slot` por `query_person_lock` (cascada); borrar la conexión
  llega a las dos tablas. Una prueba sostiene las dos cascadas.

## Cómo la ve quien espera, y en qué orden se cede el lugar

> **Segunda ronda:** quien espera ya no ve un asiento por cada consulta larga pendiente: ve a lo más
> uno, el de la activa de la señal, y solo si es de su conexión y retiene (`signalSeats`). El reparto
> (`planSeats`, P4 (a) y los topes) no cambia. Lo de "cuántos lugares retiene un turno" vale para ese
> único asiento.

El paso del reparto ya leía todas las filas `waiting` de la conexión. Las filas de turno entran a la misma
función (`planSeats`) como un asiento más, con las mismas reglas de la tarea 24: de los asientos que
pueden tomar un lugar (la conexión tiene lugar; su persona está bajo su tope y bajo el tope menos 1 de la
conexión; si es de segundo plano, bajo la mitad), van primero los de quien lleva menos lugares de su
persona en la conexión, y si empatan, el que llegó primero. Un asiento que no puede tomarlo no frena a
nadie. Las filas de turno no cuentan para `QUERY_QUEUE_MAX` ni para `QUERY_QUEUE_PER_PERSON`: una
consulta larga no se come la cola directa.

**Cuántos lugares retiene un turno (la regla que manda):** N asientos de consultas largas delante retienen
a lo más N lugares, y quien espera toma el N+1. Toma el lugar quien tiene menos de `free` (tope menos
lo que corre) asientos con lugar delante. Desde la revisión, un asiento cuenta solo si sigue pudiendo
tomar su lugar cuando los de delante tomen el suyo (`seated`: ver "Cambios de la revisión"). Antes solo tomaba el primero: con dos lugares libres y un turno
adelante, una consulta larga ausente dejaba vacía la conexión entera hasta su próximo intento.

**Una decisión de orden que el plan no fijaba (propuesta):** dentro de un empate, los asientos de una
misma persona que van delante cuentan como lugares que ya ocupa. Con la regla de la tarea 24 sola ("menos
lugares de su persona que corren"), una persona con cuatro consultas largas pendientes tendría los cuatro
primeros asientos y las demás personas esperarían detrás; ahora van intercaladas (A1, B1, A2, A3). Es la
misma idea de "turnos entre personas" que ya usa `claim`, aplicada al reparto de lugares. Cambia el orden
de la cola directa solo cuando una persona espera con varias consultas a la vez.

## El despertar

> **Segunda ronda:** la cifra de abajo era de la primera ronda y la revisión mostró que no se sostenía.
> Lo que pasa ahora: retiene una sola consulta por familia, y la intenta primero la oportunidad
> siguiente. En serverless, a lo más una llamada de tareas (60 s con el programador de la plataforma,
> 20 s con el de `deploy/`); sin llamadas, la señal vence a los 2 minutos de su última renovación y
> desde ahí nada retiene. En modo servidor, lo que tarda en partir una corredora; con las 8 ocupadas,
> hasta que termine la primera (el despertar queda pendiente y no se pierde). Ya no se adelanta
> `run_after` al soltarse un lugar: la activa se intenta primero aunque su `run_after` no haya llegado.
> Si la llamada que la tomó se corta antes de pedir su lugar, el lugar queda retenido hasta que vence
> su toma (60 s). Si falla la escritura de la señal del pedido de una consulta de primer plano, un
> refresco concedido puede retener una llamada más (la excepción de "El pedido y la señal"). Ver
> "Segunda ronda", "Las dos respuestas" y "Qué se supone".

Quien espera en la cola directa toma el lugar apenas se lo ceden, pero una fila de turno no mira: el lugar
queda vacío hasta que su consulta vuelve a mirar. Para no depender de los 3 s ni del minuto:

- **Al soltarse un lugar** (`Slot.release`, `finish`, `failAbandoned`, después de confirmar), se adelanta
  `run_after` de las consultas de esa conexión que tienen su turno escrito. Pasa por la base: despierta
  también a otra instancia.
- **En modo servidor**, además, se llama a `kickQueryJobs` (el mecanismo que ya parte una corredora
  propia al pedirse una consulta, acotado por `MAX_LOCAL_RUNS`). La corredora hace una sola toma.
- **Cuánto puede quedar vacío un lugar, en números** (la revisión mostró que la cifra de serverless no
  se sostiene: ver "Cambios de la revisión", grave de diseño sin arreglar)**:** en modo servidor, lo que tarda en partir la
  corredora (la sentencia de `release` y una toma: milisegundos, con la máquina cargada decenas); si las 8
  corredoras locales (`MAX_LOCAL_RUNS`) están ocupadas, hasta que termine una. En serverless no hay quién
  corra después de responder: hasta la próxima llamada de tareas, **60 s** con el período de la
  plataforma y **20 s** con el de `deploy/`. Esos 60 s son el doble de `QUERY_QUEUE_WAIT_SECONDS` (30 s):
  una persona que espera en la cola directa puede agotar su espera mientras un lugar queda retenido para
  una consulta larga que nadie intentó. Por la regla de arriba son a lo más N lugares, y solo mientras la
  consulta larga sea más vieja y elegible. Como `run_after` ya se adelantó, esa llamada la toma sin
  esperar los 3 s.

## A cuál se intenta primero

Hoy hay dos órdenes: el del reparto (menos lugares por persona, después la llegada) y el de la toma
(turnos entre personas y última toma). Si la toma no es la consulta que eligió el reparto, el intento
sale sin lugar y el lugar queda retenido para una consulta que nadie intentó (con K > 9 consultas sin
lugar, o con la toma única del despertar). La regla: **las consultas que tienen un lugar esperándolas se
intentan primero, en el orden del reparto.**

`electedTurns` le pregunta al propio reparto (la misma `planSeats` que decide el lugar: no hay dos
ordenes que puedan discrepar): para cada conexión con turnos escritos, las consultas largas que están
entre los primeros `free` asientos. `claim` las toma primero, sin cambiar su orden entre ellas (turnos
entre personas y última toma): la corredora de una sola toma corre a la elegida, y con K > 9 la elegida
no queda detrás de las que no tienen lugar. **Límites de la pista:** se lee sin candados (la decisión de
verdad la toma el paso de cada consulta); mira a lo más 25 conexiones por llamada, las de turno más viejo;
y no sabe de otras instancias que ya cambiaron algo en este instante. Si la elegida de verdad es otra, el
intento sale `waiting` y la llamada sigue con el candidato siguiente.

## La llamada de tareas: cambia "una consulta entera por llamada" (ADR 0034)

Antes: cada llamada tomaba una consulta entera (`WHOLE_RUNS_PER_TICK`), y si no encontraba lugar, esa era
la corrida de la llamada. Ahora:

- Una llamada **corre** a lo más `maxWhole` consultas enteras (una, de fábrica), pero un **intento sin
  lugar** en su conexión no cuenta como esa corrida: la llamada sigue con el candidato siguiente, en el
  orden de los turnos, hasta que una corra, no haya más, o los intentos lleguen a `JOBS_PER_TICK`. Los
  intentos cuentan también las fuentes con trabajos. Ningún intento espera un lugar dentro de la llamada:
  solo lo pide y deja su fila (se mantiene "no se espera dentro de la llamada").
- Se toman de a las que falten por correr, a la vez (la concurrencia de `maxWhole` no cambia), y las que
  no encuentran lugar se reponen con las siguientes.
- **Los refrescos tienen su intento propio:** mientras ninguna corra, un intento queda reservado para
  ellos (si `JOBS_PER_TICK` lo permite). Si una de primer plano corrió, los refrescos esperan a la llamada
  siguiente (ADR 0111). Una elegida, sea de primer plano o refresco, va antes que todo.
- Las fuentes con trabajos se toman aparte y a la vez, como hoy; con un solo intento en total (la corredora
  del despertar), las enteras van primero.
- Con más de 9 consultas sin lugar, cada llamada intenta las que hace más que no se intentan (última
  toma): todas llegan a su intento en `ceil(K / 9)` llamadas.

## El orden de los candados (la condición que manda)

Hay tres escrituras en `query_slot` que antes no pasaban por el reparto: la fila al pedir, la renovación y
el cierre. La regla: todo camino toma **persona → conexión → consulta → lugar**, y quien no necesita uno
se lo salta sin cambiar el orden de los demás.

| Camino                                                    | Qué toma, en orden                                                                                                                    |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Paso del reparto (`acquireSlot`)                          | persona (`for no key update`) → conexión (`for no key update`) → [con `turn`: la consulta, antes de borrar nada] → filas de lugar     |
| Pedir una consulta larga                                  | persona (el candado del tope por persona) → consulta nueva y fila de turno nuevas                                                     |
| Pedir un refresco                                         | persona (`lockPerson`) → conexión (`for no key update`) → consulta nueva y fila de turno nuevas                                       |
| Renovar lo que está                                       | solo `update` del vencimiento con `for update … skip locked`: no revisa llaves, no toma persona ni conexión, no espera nunca una fila |
| Escribir lo que faltaba                                   | persona → conexión → la consulta con `for share … skip locked` (vuelve a mirar que siga pendiente) → la fila nueva                    |
| Cerrar una consulta (`finish`, cancelar, `failAbandoned`) | la consulta → su fila del lugar                                                                                                       |

- **La llave foránea no choca.** El `insert` de una fila de turno revisa las llaves hacia la persona
  (`query_person_lock`) y hacia la conexión, que toman `for key share`. El candado de la persona y el de la
  conexión son `for no key update`, que no choca con `key share`. Una prueba lo muestra con los modos de
  candado de verdad, y otra muestra que un `for update` ajeno (el modo que sí choca) frena la inserción:
  la prueba tiene sensibilidad.
- **El refresco toma persona antes que conexión** (antes tomaba solo la conexión). Con una persona nueva,
  cuya fila de persona crea a la vez otro paso, el orden al revés era un interbloqueo (el refresco con la
  conexión esperando la fila de la persona; el otro paso con la persona esperando la conexión). Una prueba
  con la base y dos transacciones lo provoca; con el orden al revés da rojo.
- **Consulta → lugar:** `finish` toma la consulta y después borra la fila del lugar (que es la misma fila
  del turno). El paso, al tomar el lugar con `turn`, anota primero `slot_id` en la consulta (`onTaken`) y
  después toca la fila del lugar. Si fuera al revés, un cierre a la vez y un paso se esperarían el uno al
  otro. Una prueba los corre a la vez, 30 veces, sin 40P01. La fila del lugar se escribe con `insert … on
  conflict do update`: si el cierre la borró entre que se leyó y ahora, se vuelve a escribir y el lugar
  queda tomado de verdad, y quien corre la consulta la suelta al terminar (`finish`, como siempre).
- **El paso con turno toma su consulta antes de borrar filas de lugar** (revisión): la limpieza de lo
  vencido borra filas de lugar, también turnos, y sin ese candado el paso las borraba antes de pedir su
  consulta. Ver "Cambios de la revisión".
- **Ningún candado esperado de más le llega a nadie como otro error.** La renovación y la escritura de lo
  que faltaba cuentan sus candados esperados y pasan a la llamada siguiente; el paso del reparto se
  reintenta dentro del plazo.
- **`lock_timeout` no decide nada:** ninguna regla de arriba depende de que un plazo venza antes que
  otro.

## Qué se supone, y qué pasa si falla

- **Quien trabaja la cola mira al menos una vez al minuto** (el período mínimo del programador). Si la
  llamada de tareas es más lenta que el TTL de 2 minutos, el turno vence entre dos miradas y en ese rato
  quien espera en la cola directa puede pasarle por delante. Al volver, `renewTurns` lo reescribe con su
  hora de llegada de siempre, así que el orden se recupera. Solo afecta el orden, nunca un tope.
- **La pista de `electedTurns` es una pista.** Si falla, la consulta se intenta igual en su turno; lo peor
  es un lugar vacío hasta la llamada siguiente (la cifra de arriba).
- **Un turno retiene un lugar aunque su consulta esté en una conexión que otra instancia gobierna con otro
  tope.** El tope más estricto de los lugares en uso manda (ADR 0114).
- Nada de esto pierde ni corrompe datos: la fila de turno solo ordena; cada paso vuelve a comprobar los
  topes con sus candados.

## Qué cambia en las pruebas de main

- `query-jobs.test.ts`: el apoyo `ownerlessSlots` (lugares que ninguna consulta tiene anotados) también da
  por de la consulta su fila de turno, que lleva su número. No se aflojó ninguna comprobación: antes no
  había turnos escritos.
- `query-load.test.ts`, el límite del puesto de la última consulta liviana (P4): **cambia, y es una
  decisión no fijada por el plan**. Con el código de main la última de las 19 livianas arrancaba en el
  puesto 20, exacto, en 40 de 40 corridas, porque el orden de arranque era el orden de la toma, sin mirar
  los lugares. Con este arreglo, el lugar que se suelta va primero a quien lleva menos lugares suyos en la
  conexión (la misma regla de la cola directa), así que la persona de las 20 consultas retiene siempre 1
  de los 4 lugares y las 19 se reparten los otros 3: la última queda en 19 + ⌈19 / 3⌉ = 26. Medido en 40
  corridas: 24 (10 veces), 25 (23) y 26 (7). El límite viejo (20 + los 6 trabajadores = 26) quedaba
  justo en la cola de esa distribución y dio 27 en una corrida de 20. El nuevo se sigue de la regla
  (`19 + ⌈19 / (maxConcurrent − 1)⌉ + trabajadores` = 32) y no de lo medido. Por orden de llegada la
  posición sería 39, y la prueba da rojo (probado: sin el turno ni en el reparto ni en la toma, 39 > 32).
  Es un límite más flojo que el de antes, y por una razón: antes se medía el orden de toma y ahora el de
  los lugares. Si se prefiere el orden por turnos puro (la persona de las 20 solo una vez por vuelta), hay
  que cambiar `planSeats` y no el límite: propuesta, no pedida.
- Las pruebas de main sobre mi código (`query-jobs.test.ts`, `query-load.test.ts` y
  `query-slots-person.test.ts`, con la versión de main de cada una y de `e2e/carga/instance.ts`): 93 de 95
  pasan; fallan **2**, las dos de "cerrar la consulta y soltar su lugar van juntos" ("si soltar el
  lugar falla…" y "si acortar el lugar falla…"). Las dos usan `ownerlessSlots`, y la causa es una sola:
  el apoyo de main da por sin dueño toda fila de `query_slot` que ninguna consulta tiene en `slot_id`,
  y desde este arreglo la fila de turno de una consulta (su `id` es el de la consulta) es suya. Es un
  apoyo que cambia, no una comprobación que se afloja: cada prueba sigue exigiendo que nada quede sin
  dueño.

## Para las tareas que siguen

- **El lugar retenido en serverless** (hasta 60 s) puede pasar de `QUERY_QUEUE_WAIT_SECONDS`. Si una
  instalación lo siente, el arreglo es un programador con período menor o un despertar propio de la
  plataforma; hoy el ADR lo dice y no lo cierra.
- **`electedTurns` mira a lo más 25 conexiones por llamada.** Con muchas conexiones llenas a la vez habría
  que subirlo o turnarlo.
- **Las mediciones del ADR 0034** (cuántas consultas largas caben en el programador antes de matar de
  hambre al latido, y el costo de mirar los lugares con la cola mucho más llena que 16) siguen sin
  hacerse.
- **El costo del orden por turnos** (`claim`, la subconsulta de "última toma" por candidato) sigue sin
  medirse con decenas de miles de filas.

## Cambios de la revisión

Revisó Fable 5.2, esfuerzo alto, el 23-nov-2026, sobre la punta `8f00b1e`. PR de revisión:
otro cambio. **Veredicto: no pasa sin graves.** Cinco graves: tres arreglados aquí, cada uno con una
prueba que da rojo sin su arreglo, y dos que vuelven al orquestador (uno de diseño, otro con su
propuesta). Otro pendiente no tiene comentarios: las condiciones de las dos rondas son las que trae el
encargo de la revisión.

### Grave, de la fase, de diseño, sin arreglar: los turnos retienen lugares que la llamada no va a usar

**Nota del 27-dic-2026:** quedó respondido en la «Segunda ronda», más abajo. Lo que sigue describe cómo era entonces.

`planSeats` retiene un lugar por cada asiento de consulta larga que puede tomarlo, hasta todos los libres
(`query-slots.ts`, `seated`). Pero la llamada de tareas corre una sola consulta entera, en toda la
instalación, y corta ahí (`query-jobs.ts:1380`, `if (ran > 0) break`); y un refresco solo corre si
ninguna de primer plano corrió. En serverless nadie corre entre una llamada y otra. Resultado: la cola
directa de una conexión queda cerrada con la conexión vacía, y quien pide recibe `connection_busy` al
agotar su espera (`QUERY_QUEUE_WAIT_SECONDS`, 30 s). En main no pasa (corrido: con el código de main,
en el primer caso y en el tercero de la tabla la cola directa entra en todas las llamadas): no hay fila
de turno.

Las reproducciones cuentan llamadas de tareas, no tiempo, y están corridas sobre el código ya arreglado
de esta revisión (el guion va en el PR de revisión; no se fusiona):

| Caso                                                                                                                                                                                                                  | Qué pasa                                                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Conexión vacía de tope 4, ocho personas con una consulta larga cada una (serverless)                                                                                                                                  | Nadie entra por la cola directa hasta la llamada 5, con 0 corriendo. Son 5 minutos con el programador de un minuto                                  |
| Lo mismo en modo servidor                                                                                                                                                                                             | Las ocho corren sin ninguna llamada de tareas: no pasa                                                                                              |
| Conexión X de tope 1 con un refresco pendiente; a otra conexión llega una consulta larga de primer plano por llamada                                                                                                  | En 10 llamadas el refresco no corre y nadie entra a X por la cola directa. Sin cota mientras sigan llegando                                         |
| 25 conexiones con un turno viejo que no puede tomar lugar (su persona está en su tope) y una consulta nueva con lugar por llamada; la conexión 26, de tope 1 y vacía, con una consulta larga más vieja que las nuevas | En 12 llamadas la de la 26 no corre y nadie entra a la 26 por la cola directa. Sin cota: `electedTurns` mira 25 conexiones y la 26 nunca es elegida |

- **Qué rompe.** P4 del ADR 0114 ("otras conexiones nunca se ven afectadas"): consultas largas de una
  conexión cierran la cola directa de otra. P5: se rechaza lo que sí cabe. P8 ("ninguno de los dos lados
  queda sin correr para siempre"): con llegadas sostenidas, la cola directa de esa conexión no corre.
  No pierde datos ni abre un acceso.
- **La cifra de "El despertar" no se reproduce.** Decía "hasta la próxima llamada de tareas, 60 s" y "a lo
  más N lugares". Son N lugares durante tantas llamadas como consultas tenga delante en la fila de toda
  la instalación, y sin cota en los dos últimos casos. `docs/instalacion.md` queda corregido.
- **Que un refresco no corra mientras corre una de primer plano por llamada ya pasaba en main** (ADR
  0111). Lo nuevo es que ese refresco, sin correr, retiene el lugar.
- **Por qué no se arregló aquí.** Sale de tres condiciones aprobadas juntas: todas las pendientes tienen
  su fila renovada, N filas retienen N lugares, y la llamada sigue solo "hasta que una corra". Cualquier
  salida cambia una, y eso lo decide el orquestador.
- **La restricción que manda:** los lugares que retienen los turnos no pueden ser más que las consultas
  que la próxima llamada va a correr.
- **Opciones (propuesta):**
  - **A. La llamada corre todas las que tienen un lugar esperándolas** (hasta `JOBS_PER_TICK`), sean de
    primer plano o refrescos. Cambia "hasta que una corra" (ADR 0034, `WHOLE_RUNS_PER_TICK`) y "los
    refrescos esperan si una de primer plano corrió" (ADR 0111). Deja cierta la cifra de este ADR: un
    lugar vacío dura a lo más una llamada. Costo: varias consultas enteras dentro de una llamada
    serverless, que es la medición que el ADR 0034 dejó pendiente. Recomendada si esa medición lo
    permite.
  - **B. Solo retienen lugar las consultas que la próxima llamada va a correr** (tantas como `maxWhole`):
    la llamada, al terminar, deja señaladas las siguientes. Cambia "N filas retienen N lugares" y pide
    una marca en la fila (columna nueva, con migración) o que solo las señaladas tengan fila vigente
    (cambia "se renueva para todas"). Lugares vacíos: a lo más `maxWhole` en toda la instalación. Hay
    que cuidar que una señalada sin lugar no frene a las de otras conexiones.
  - **C. Dejarlo y escribir la cifra de verdad.** No recomendada: dos casos no tienen cota.
  - En cualquiera: `electedTurns` sin el tope fijo de 25 conexiones (o turnándolas), y que la corredora
    local que termina vuelva a despertar (menor 1).
- El arreglo de `planSeats` de abajo no cierra este grave: lo acota en un caso (el segundo plano en una
  conexión de tope 2 o más).

### Grave, de la fase, arreglado: un asiento que no podía tomar su lugar lo retenía

`planSeats` miraba los topes de cada asiento contra lo que corría, y no contra los asientos de delante.
Cuatro refrescos de cuatro personas retenían los cuatro lugares de una conexión vacía de tope 4, donde
el segundo plano corre a lo más dos a la vez: nadie entraba por la cola directa (rompe P8: el segundo
plano se quedaba con más de la mitad). Lo mismo con los asientos de una persona sobre su tope o sobre el
tope menos 1.

- Arreglo: `planSeats` devuelve `seated`, los asientos con un lugar esperándolos. Recorre el orden y
  cada asiento que recibe lugar cuenta para los topes de los que vienen detrás (la mitad del segundo
  plano, el tope de la persona, el tope menos 1). El que no podría tomarlo no retiene nada ni frena a
  los de detrás. Lo usan el paso y `electedTurns`.
- **Un cambio que trae este arreglo, dicho sin rodeos:** los asientos de una persona cuentan también
  para su propia consulta directa. Con el código del PR, una persona con menos consultas largas
  pendientes que lugares libres entraba por la cola directa; ahora, si sus consultas pendientes llenan
  lo que ella puede ocupar (el tope menos 1, o su tope por persona), espera a las suyas aunque la
  conexión esté vacía, y si se le acaba el plazo la razón es `person_busy` (antes, `connection_busy`
  cuando tenía cuatro o más). El lugar que queda es para otra persona. En serverless esto cae dentro
  del grave de diseño de arriba: quien elija la opción tiene que mirarlo. Tiene su prueba.
- Pruebas (`query-slots-turns.test.ts`, "un asiento que no puede tomar su lugar no retiene ninguno"):
  cinco con la función sola y dos con la base. Sin el arreglo dan rojo las dos de la base, por lo que
  el código hace ("no slot was given"); las cinco de la función sola dan rojo porque `seated` no existe.

### Grave, de mantenimiento, arreglado: el paso tocaba filas de lugar antes que su consulta

La tabla de arriba dice persona → conexión → consulta → lugar en todos los caminos. El paso con turno
no lo cumplía: borraba las filas de lugar vencidas de la conexión (también su propio turno) y después
pedía su consulta en `onTaken`. Con el turno vencido y otra llamada cerrando esa consulta
(`failAbandoned`: consulta → lugar), los dos se esperaban el uno al otro. No salía `40P01` solo porque
`lock_timeout` (250 ms) cortaba al paso antes que `deadlock_timeout` (1 s): justo lo que la frase
"`lock_timeout` no decide nada" niega. Provocado: el cierre quedaba esperando al paso 250 ms.

- Arreglo: el paso con turno toma el candado de su consulta (`for no key update`) apenas tiene el de la
  conexión, antes de borrar nada. Desde ahí no espera ninguna consulta mientras tiene una fila de
  lugar. Qué pasa con una consulta ya cerrada no cambia.
- Prueba: "con su turno vencido, el paso toma la consulta antes de borrar ninguna fila de lugar: quien
  la cierra no lo espera". Sin el arreglo, rojo.

### Grave, de mantenimiento, arreglado: dos pruebas no veían la regla que dicen cuidar

"Quien está en su tope no frena a los demás" se rompió a propósito (un asiento en su tope que igual
cuenta delante) y dos pruebas siguieron en verde: `query-slots-person.test.ts`, "quien espera y su
persona está en su tope no frena a los que esperan detrás", y `query-slots-turns.test.ts`, "la fila de
una persona en su tope no retiene ningún lugar". Las dos dejaban lugares de sobra (cuatro y dos libres),
y desde este PR toma lugar quien está entre los primeros libres, no solo el primero. El PR afirmaba que
esa rotura daba rojo "por esa prueba y por otra": la veía solo una de `electedTurns`. Ahora las dos usan
una conexión de un solo lugar, y dan rojo con la regla rota.

### Grave, de mantenimiento, sin arreglar: el límite 32 de P4 depende del tiempo

**Nota del 27-dic-2026:** cerrado después: ver «El vigilante de P4», más abajo.

`query-load.test.ts`, el puesto de la última consulta liviana ≤ 19 + ⌈19/3⌉ + 6 = 32.

- **No es una cota que la regla asegure.** La cuenta supone que una consulta de la persona de las 20
  dura lo mismo que una liviana. En la prueba todas son la misma consulta, así que la diferencia la
  pone el reloj. Con una copia de la regla en una simulación (no es `planSeats`: es la misma regla
  escrita aparte), el puesto es 26 con duraciones iguales, 38 si las de la persona de las 20 duran un
  tercio y 39 si duran un décimo. Medido aquí con el código del PR: 25, 26 y 25.
- **Distingue la regla buena de algunas malas, no de todas.** Por llegada: rojo 2 de 2 (39). Sin contar
  los asientos de delante: rojo 2 de 2 (37 y 39). Al azar: rojo 1 de 2 (34 y 26). Por persona sin mirar
  la conexión: verde 2 de 2 (24 y 25), porque en ese mundo la persona de las 20 tiene todo en una
  conexión.
- **Propuesta, la comprobación que no depende del tiempo:** un vigilante en la base, como los de los
  topes. Cada vez que un lugar pasa a `running`, bajo el candado del vigilante, anota si quien lo
  recibe ya tenía k lugares en esa conexión mientras esperaban, con lugar posible, tantos asientos de
  personas con menos de k como lugares libres había. La prueba afirma que eso no pasó nunca. Vale con
  cualquier duración. Conviene hacerla junto con el grave de diseño, que va a cambiar la regla que mide.
- **¿Turnos puros en `planSeats`?** Con la misma simulación: el puesto de la última liviana es 20 con
  cualquier duración (la comprobación dejaría de depender del tiempo), y las 19 livianas terminan antes
  (5 contra 7 unidades con duraciones iguales; 15 contra 21 si las de la persona de las 20 duran un
  tercio). La persona de las 20 termina un poco después (12 contra 11). Pero P4 (a), aprobada por el equipo,
  dice "el que lleva menos lugares de su persona en esa conexión": turnos puros es otra promesa. Opinión:
  es mejor para las demás personas y para la prueba, y es una decisión del equipo, no de un arreglo.

### Lo que el PR dejó abierto, clasificado

- **El lugar retenido en serverless pasa de `QUERY_QUEUE_WAIT_SECONDS`.** Es el grave de diseño de
  arriba, no "hasta 60 s". En la letra no rompe "espera o `rate_limited` con su razón"; en el fondo sí:
  se rechaza lo que cabe.
- **`electedTurns` mira 25 conexiones.** Con 25 conexiones llenas y la 26 con lugar, la de la 26 corre
  en la llamada 3 (10 intentos por llamada) o en la 26 (la corredora de un intento): acotado. Con
  elegidas llegando sin parar, no corre nunca (tabla de arriba): parte del grave de diseño.
- **El costo de `claim` y las cifras del ADR 0034.** Siguen sin medirse; no se midieron aquí. De
  mantenimiento. Si se elige la opción A, la medición del ADR 0034 pasa a ser condición.

### Las pruebas de main sobre el código del PR

Con la versión de main de `query-jobs.test.ts`, `query-load.test.ts`, `query-slots-person.test.ts` y
`e2e/carga/instance.ts`: 93 de 95, como dice el PR. Fallan las dos de otro cambio que nombra, en la línea de
`ownerlessSlots`, por la fila de turno. Lo que comprobaban se sigue comprobando: con `failAbandoned`
roto para que no borre el turno de la consulta que cierra, dan rojo cuatro pruebas, esas dos entre
ellas. Las 4 de `query-slots-person.test.ts` que no afirmaban: tres dan rojo con su regla rota; la
cuarta no lo daba (grave de arriba, arreglado).

### La condición de terminada, comprobada

- **Las dos reproducciones dan rojo sin el arreglo.** Si quien espera no ve los turnos, dan
  rojo "la reproducción de la revisión, al revés", "al pedirla, la consulta deja su turno escrito" y
  "nunca para siempre". Si la llamada no intenta primero a las elegidas, da rojo "un refresco de una
  conexión libre se toma aunque haya una consulta larga sin lugar en otra", con otras dos; con eso y
  con el intento sin lugar gastando la llamada, dan rojo cinco. Ninguna duerme a mano a quien espera
  ni compara un plazo con otro: despiertan a quien espera con un aviso de la prueba y esperan hechos
  (sale de leer).
- **"Ninguna consulta larga ni ningún refresco queda sin correr para siempre con una conexión llena"**
  se cumple para la conexión llena. Lo que no se cumple es lo del grave de diseño: la cola directa de
  otra conexión, o de la misma vacía.
- **La prueba de carga 20 de 20:** abajo, en "Lo que se corrió".

### Menores, para un issue de mantenimiento

1. `query-jobs.ts:1406`, `kickQueryJobs`: con las 8 corredoras locales ocupadas el despertar se
   descarta, y la corredora que termina despierta antes de descontarse (`finish` corre dentro de ella).
   El lugar queda retenido hasta la llamada de tareas siguiente, no "hasta que termine una". Sale de
   leer.
2. `query-jobs.ts:1524`: el `onTaken` de `work` nunca devuelve `false`. Una consulta que otra llamada
   cerró entre tomarla y pedir lugar toma el lugar igual, como en main; la prueba de main "un trabajo
   que la fuente lanzó para una consulta ya cerrada se detiene en la fuente" depende de eso. La frase
   "si la consulta ya no está pendiente, no se toma el lugar" no es lo que hace producción. Corrido.
3. `query-slots.ts:195` y `query-run-deps.ts:79`: cada consulta directa que termina hace ahora un
   `update` de `query_job` (`wakeTurns`) y, en modo servidor, una llamada entera de `runQueryJobs`,
   aunque no haya ninguna consulta larga pendiente. Costo sin medir. Sale de leer.
4. `query-slots.ts:170`, `wakeTurns`: cambia varias filas de `query_job` en una sentencia sin orden; dos
   a la vez en la misma conexión podrían esperarse, y el error se traga. Sale de leer.
5. `query-jobs.ts:533`: `enqueue` sin `maxJobsPerPerson` toma `lockPerson` sin `lock_timeout`.
   Producción siempre pasa el tope; solo las pruebas llegan ahí. Sale de leer.
6. `query-jobs.test.ts:1785`, `ownerlessSlots`: da por con dueño toda fila cuyo número sea el de una
   consulta, también de una cerrada. Bastaba con las pendientes. Corrido (la rotura se ve por otras
   afirmaciones).
7. `query-slots-turns.test.ts`, "con el cierre a medias, tomar el lugar espera a la consulta": si el
   sondeo no ve al paso esperando antes de sus 250 ms, gira hasta el plazo de la prueba. La prueba nueva
   de la revisión relanza el intento. Sale de leer.
8. `query-slots.ts:629`, `electedTurns`: tres lecturas por conexión, hasta 75 por llamada, también en
   cada despertar del modo servidor. Costo sin medir. Sale de leer.
9. `query-jobs.test.ts`, "un intento sin lugar no gasta la llamada: la consulta de otra conexión corre
   en la misma": pasa aunque el intento sin lugar sí gaste la llamada, porque la consulta de la otra
   conexión es elegida y va primero. Esa regla la cuida otra prueba ("con más consultas sin lugar que
   intentos por llamada, el refresco tiene su intento propio"). Corrido.

### Lo que se corrió

Todo en mi base (Postgres 5594), sobre el código final de esta rama salvo donde dice otra cosa.

- **La prueba de carga entera, 20 veces seguidas con la máquina cargada:** 20 de 20, 9 a 11 s cada una, en una sola toma del turno, con 8 procesos de carga propios además de lo que corría (carga del sistema de 12 a 35 en 12 núcleos). Los 8 procesos se detuvieron por su número y no quedó ninguno.
- **La suite de `@mixto/web` entera, dentro del turno:** 114 archivos, 1805 pruebas en verde.
- **Las pruebas de main sobre el código del PR** (`8f00b1e`): 93 de 95, las dos de otro cambio que el PR declara.
- **Las reproducciones del grave de diseño** (tabla de arriba), sobre el código final; las de la conexión de tope 4 y la de tope 1, también sobre el código de main, donde la cola directa entra siempre.
- **Defensas rotas a propósito:**
  - las 4 de `query-slots-person.test.ts`: contar el lugar vencido, contar el segundo plano para el tope de la persona y contarlo en la cola dan rojo; "quien está en su tope cuenta delante" no lo daba (grave arreglado);
  - la regla del reparto contra la prueba de carga, dos corridas cada una: por llegada, rojo 2 de 2; sin contar los asientos de delante, rojo 2 de 2; al azar, rojo 1 de 2; por persona sin mirar la conexión, verde 2 de 2;
  - las dos mitades del arreglo de la llamada de tareas: sin la pista de las elegidas, rojo 3; con el intento sin lugar gastando la llamada, rojo 1; las dos a la vez, rojo 5;
  - quien espera no ve los turnos: rojo 3, la reproducción 1 entre ellas;
  - `failAbandoned` sin borrar el turno de la consulta que cierra: rojo 4;
  - mis tres arreglos, cada uno sin su cambio: rojo.
- **`pnpm lint`** (una nota de nivel info en `apps/web/e2e/medir-vara.ts`, que viene de main), **`pnpm typecheck`** y **`pnpm check:agnostic`:** verde.
- **No corrí** `pnpm build` ni los recorridos: los corre el control local. No medí el costo de `claim` ni las cifras del ADR 0034.
- **Codex** no revisó la punta ni la de otro cambio (estado `failed`, el límite de uso) y no dejó ningún hilo, ni abierto ni cerrado.
- **Un tropiezo de proceso:** la primera tanda de cargas la lancé con los procesos de carga corriendo mientras esperaba el turno, y mientras corría toqué el código con roturas a propósito. La detuve por su número y no la cuento: las 20 de arriba son de una tanda limpia, con el árbol sin tocar.

## Segunda ronda

Estado: aceptada, revisada (ver "Cambios de la revisión de la segunda ronda", al final). Construyó
Opus 5.5, esfuerzo extra alto, el 23-nov-2026, sobre otro cambio. Responde al grave de diseño de la revisión ("los turnos retienen lugares que la llamada no va a
usar") con la opción B, en la forma D3; las dos las aprobó el orquestador. Lo marcado como propuesta no
estaba pedido.

### La regla

**Los lugares que retienen las consultas largas nunca son más que las que van a correr antes de la
próxima oportunidad.** La próxima oportunidad es la llamada de tareas siguiente o, en modo servidor,
una corredora del proceso. Las dos corren una sola consulta entera, así que retiene lugar a lo más una
consulta por familia (`whole`, `async`) en toda la instalación: la activa de la señal.

### La señal

- **Dónde:** `query_job_signal`, migración 0037, una fila por familia: `members` (la lista), `granted`
  (los refrescos concedidos), `last_granted`, `version`, `written_at` y `renewed_at`. Reemplaza las filas
  de turno por consulta de la primera ronda.
- **La lista:** se recorre el orden de la toma (el de `claim`: turnos entre personas, lo de primer plano
  antes que los refrescos) y se deja una consulta por conexión, la primera cuya persona no está en su
  tope, hasta la primera que tiene lugar en su conexión. Las de delante no tenían lugar al escribirse.
  Desde la revisión de esta ronda, una de segundo plano sin lugar solo representa al segundo plano de
  su conexión, y la lista puede llevar también la de primer plano de esa conexión ("Cambios de la
  revisión de la segunda ronda").
  Se miran a lo más `SIGNAL_CANDIDATES` = 1000 pendientes por escritura.
- **La activa:** la primera de la lista que sigue pendiente y cuya conexión no está llena (desde la
  revisión de esta ronda: que tiene lugar por su conexión, que para una de segundo plano pide además
  que la mitad del segundo plano no esté tomada). Pendiente es
  en cola, o tomada por una llamada que todavía está pidiendo su lugar (`running`, sin lugar ni trabajo
  lanzado y con la toma vigente): esa sigue reteniendo hasta que lo tiene. Una que ya no está pendiente
  (corre con su lugar, se cerró, se pidió cancelarla) corta la lista; una llena deja pasar a la
  siguiente (la cabeza de fila: si la conexión de una de delante se libera, pasa a ser la activa). La
  última solo cuenta si `last_granted` (quien la escribió tenía tomada su conexión). Sin vigencia no hay
  activa.
- **Quién retiene:** solo la activa, en su conexión, y solo si retiene (D3, abajo). Quien espera en la
  cola directa la ve como un asiento más de `planSeats` (`signalSeats`), con su llegada y sus topes.
- **Quién la escribe**, siempre con `writeSignal` y el candado de la fila:
  - quien corre (`refreshSignal`): la llamada de tareas al empezar, y la llamada o la corredora en
    cuanto decidió sus intentos, con los que no encontraron lugar en su conexión (`attempted`). Solo
    ellos renuevan la vigencia;
  - quien pide una consulta larga, después de confirmarla, en su propia transacción y sin el candado
    de su persona (`requestSignal`; "El pedido y la señal", abajo). Cambia la lista (una de primer
    plano que llega va delante de un refresco, ADR 0111), no el reloj.
- **Cerrar o cancelar no escribe la señal.** Decisión que el plan no fijaba (la propuesta decía que sí):
  la que ya no está pendiente corta la lista al leerla, así que deja de retener en ese momento sin un
  candado más en el cierre, y la próxima escritura la saca.
- **El paso del reparto** lee la señal sin candado, en una sola sentencia con lo que necesita de cada
  consulta de la lista y de su conexión, y anota en `mixto.signal_seen` (local a su transacción) las
  versiones que leyó.

### D3: cuándo retiene la activa

- **Lo de primer plano retiene y se honra.** Si la activa anterior es de primer plano, sigue pendiente y
  tiene lugar, la lista nueva solo mira a las que iban delante de ella y a ella: quien llegó después va
  detrás. Si una de delante se libera, pasa a ser la activa. Si la honrada ya no puede (corre, se
  cerró, se llenó su conexión), la lista se calcula de nuevo.
- **Un refresco retiene solo si está concedido:** su conexión se vio llena mientras él seguía en la
  lista. Lo concede quien escribe si lo ve sin lugar, un intento sin lugar de quien corre, o la lista
  anterior si ya estaba concedido y sigue en ella. Una consulta de primer plano con lugar que llega
  delante lo saca de la lista, y con eso pierde lo concedido (si la escritura de ese pedido falla,
  recién en la escritura siguiente: "El pedido y la señal", abajo). Un refresco que va detrás de otra consulta
  de su conexión queda concedido por la llamada que arrancó a esa: la llamada escribe la señal con la
  conexión llena.
- **Por qué.** Con la forma aprobada antes de D3 (la activa retenía siempre), E3 no se cumplía, medido:
  la llamada escribía la señal y el refresco pasaba a ser la activa con X libre; la consulta de primer
  plano siguiente lo desplazaba recién al llegar. Si llegaban justo antes de cada llamada, X quedaba
  cerrada casi todo el tiempo para un refresco que ninguna llamada corría. Lo mismo le pasaba a una
  persona ya atendida, puesta a la cabeza, frente a personas nuevas.
- **Descartadas:** D1 (la activa de cualquier clase corre primero y los pedidos no escriben) cambiaba el
  ADR 0111, que es del equipo. D2 (los refrescos no retienen nunca) rompe "ningún refresco queda sin correr
  para siempre con una conexión llena": con la cola directa siempre con gente, el refresco no toma
  nunca el lugar (la prueba "un refresco con su conexión llena y la cola directa siempre con gente…" da
  rojo con D2).

### Cómo se cumple la regla en cada modo

- **Serverless:** retiene a lo más una consulta entera y una de fuente con trabajos. La llamada siguiente
  intenta primero la activa (`claim` la toma antes que el orden de la toma, aunque su `run_after` no
  haya llegado). "Una consulta entera por llamada" (ADR 0034) y el ADR 0111 no cambian.
- **La activa va primero una vez por elección.** Quien corre anota, junto con la activa que escribió,
  su `claimed_at` tal como lo vio (en microsegundos, de la base). `claim` la prefiere solo si sigue
  igual. Tomarla lo cambia siempre: cada toma deja `greatest(now(), claimed_at + 1 µs)`, estrictamente
  mayor que el anterior, con la fila bajo candado, y `claim` es el único que lo escribe. Así la
  igualdad es exacta: no depende de que dos tomas empiecen en microsegundos distintos ni de que el reloj
  no retroceda. Una activa tomada que no encontró lugar no vuelve a ir primero en las tandas
  siguientes de la misma llamada ni en otra instancia, hasta que otra escritura la elija de nuevo. La
  condición vive en la base y no en la memoria de la llamada, así que vale entre instancias.
- **Solo se prefiere la activa que retiene para quien lee** (`countedActive`): si la última de la lista
  no tiene `last_granted`, quien lee no ve activa y nadie le guarda lugar, así que la llamada sigue los
  turnos. Preferirla la pasaba delante sin la razón de la excepción a P4.
- **Modo servidor:** la llamada que dejó una activa, si algo corrió, despierta a otra corredora
  (`kickQueryJobs`). Con las 8 corredoras ocupadas (`MAX_LOCAL_RUNS`) queda un despertar pendiente que
  atiende la primera que termina, después de descontarse: no se pierde (cierra el menor 1 de la
  revisión). Al soltarse un lugar también se despierta a la corredora (`afterSlotRelease`). Prueba:
  "con las ocho corredoras ocupadas, la primera que termina atiende el despertar pendiente aunque las
  otras siete sigan ocupadas". La de E1s con las ocho ocupadas no lo veía: al terminar todas a la vez,
  cada una despertaba a otra por su cuenta.

### Las dos respuestas

1. **La vigencia.** Solo renuevan quienes corren (`SIGNAL_TTL_MS` = 2 minutos desde la última
   renovación). Mientras las llamadas corren, una activa retiene a lo más una llamada: la siguiente la
   intenta primero. Sin llamadas, la señal vence a los 2 minutos y desde ahí nada retiene: la cola
   directa queda como en main. Un pedido cambia la lista pero no el reloj: sin nadie que corra la
   consulta larga antes de la próxima oportunidad, retenerle un lugar no le sirve a nadie. En modo
   servidor, la activa espera a la primera corredora libre; si no hay ninguna y el despertar queda sin
   atender, a la llamada del programador: a lo más una llamada de 20 s con el de `deploy/`.
2. **El tope 1.** En una conexión de un solo lugar, la activa retiene ese lugar: por él, quien espera
   en la cola directa espera a lo más una llamada (después, la consulta larga corre y ocupa el lugar
   como cualquiera). Si el período T de las llamadas pasa de `QUERY_QUEUE_WAIT_SECONDS` (30 s; el
   programador de la plataforma es de 60 s), quien espera recibe `connection_busy` con la conexión
   vacía antes de que la llamada llegue. Con T menor, el rato retenido se suma a lo que ya esperaba.
   **Queda abierto.**

### El cruce de dos activas

Quien espera lee la señal y lo que necesita de las otras conexiones de la lista sin candado. Si dos pasos
leen a la vez un estado viejo pueden ver dos activas (la de delante se liberó y el paso de la de detrás
todavía no lo vio). Lo que se lee de otras conexiones solo puede quitarle retención a la propia, nunca
sumarle una espera que no venga de su propia cola. Nadie entra de más: cupos y topes se cuentan bajo el
candado de la conexión. Se corrige en la siguiente mirada de quien espera (prueba: "dos activas a la vez
(el cruce, ADR 0118)": queda en la mirada 1 y entra en la mirada 2).

### La excepción a P4 del ADR 0114

- **Qué frase cambia:** la última de P4, "la cola de consultas largas se toma por turnos entre personas,
  no por llegada". Desde aquí dice: _la cola de consultas largas se toma por turnos entre personas, no
  por llegada, salvo la activa de la señal, que va primero; una de primer plano se honra, y quien llega
  después espera a lo más una llamada detrás de ella._ P4 (a), P4 (b) y las demás P no cambian.
- **Por qué:** la activa es la única que retiene un lugar. Si la toma siguiente no la intenta primero,
  ese lugar queda retenido para nada (la cabeza de fila). Si no se honra, una persona ya atendida
  puesta a la cabeza queda detrás de cada persona nueva que llega antes de la llamada, con su lugar
  retenido (lo de D3).
- **La cota:** una llamada. Prueba: "lo de primer plano se honra: la activa corre en la llamada
  siguiente aunque lleguen personas nuevas, que esperan a lo más una llamada": la activa corre en la
  llamada 2, la cola directa de su conexión queda cerrada a lo más una llamada, y cada persona que llegó
  terminó antes de la llamada siguiente a la suya.
- **El 0114 no se edita:** lo cambia este ADR, que lo nombra.
- **El vigilante de la prueba de carga** juzga con esta P4 y no exime nada más (abajo).

### E3 y cuándo corre el refresco

"Un refresco pendiente en X (tope 1) y consultas de primer plano llegando a Y": en las 10 llamadas la
cola directa de X entra y el refresco no corre ni retiene (lo de primer plano va antes, ADR 0111).
Cuando paran las llegadas, el refresco corre en la llamada siguiente: una llamada. Se afirma justo
después de cada llamada, como la midió la revisión. Rojo con la primera ronda y con la forma aprobada
antes de D3; verde con D3.

### El orden de los candados

Persona → conexión → consulta → lugar → **señal**. Quien tiene la señal solo la lee y la escribe, sin
esperar ningún otro candado: la conexión de la activa la intenta tomar antes, con plazo, y si no la
consigue la última de la lista no cuenta (`last_granted` falso). El pedido de una consulta larga ya no
toma la señal con la persona tomada: la escribe después, en otra transacción (abajo). Pruebas: el orden
de los candados (cuatro), tomar y cerrar a la vez (dos), ninguna termina en `40P01`, y 160 escrituras a
la vez desde dos instancias.

**Cada camino, con lo que toma y cuánto espera.** Quién puede recibir un interbloqueo (`40P01`)
depende de la espera. Postgres se lo da a quien revisa el interbloqueo, y revisa quien lleva
`deadlock_timeout` esperando (1 s, de fábrica). Un camino que espera 250 ms sale antes por 55P03, que ya
se convierte, salvo en una instalación con un `deadlock_timeout` más corto.

| Camino                                                         | Qué toma, en orden                                                                                                                                       | Espera                                     |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| El paso del reparto (`step`)                                   | persona → conexión → consulta (si es larga) → su fila de lugar. Las vencidas de la conexión, con `skip locked`. La señal y el estado los lee sin candado | 250 ms                                     |
| El pedido de una consulta larga (`enqueue`)                    | persona; después, en otra transacción, la señal                                                                                                          | 250 ms (presupuesto de 5 s); la señal, 5 s |
| El pedido de un refresco (`enqueue`)                           | persona → conexión → su consulta nueva → señal                                                                                                           | 250 ms                                     |
| Quien corre (`refreshSignal`)                                  | la conexión de la activa, si puede → señal                                                                                                               | 250 ms; la señal, 5 s                      |
| La toma (`claim`)                                              | consultas, con `skip locked`                                                                                                                             | nunca espera                               |
| Cerrar y cancelar (`finish`, `cancelQueryJob`)                 | consulta → su lugar                                                                                                                                      | sin plazo                                  |
| Las perdidas (`failAbandoned`)                                 | consultas, con `skip locked` → sus lugares                                                                                                               | sin plazo                                  |
| Soltar un lugar, la vuelta a la cola, la renovación de la toma | una sola fila                                                                                                                                            | sin plazo                                  |

Ninguno toma dos candados en orden inverso al de otro. Los que esperan sin plazo no pueden cerrar un
ciclo, y por eso no se les convierte el `40P01`:

- soltar un lugar, la vuelta a la cola y la renovación de la toma tienen una sola fila;
- `finish` y `cancelQueryJob` esperan la consulta sin tener nada tomado, y después su lugar. Quien
  tiene ese lugar no espera ninguna consulta: el paso toma la consulta antes de tocar filas de lugar, y
  `failAbandoned` toma sus consultas con `skip locked`;
- `failAbandoned` toma sus consultas sin esperar (`skip locked`) y después espera sus lugares, que
  tampoco los tiene nadie que espere una consulta.

**Tres excepciones, arregladas en esta ronda.** Salieron de buscar la pista del `unknown` (hallazgo
"Tres excepciones al orden de los candados", abajo). Ninguna lo explica.

- **La limpieza del paso contra `failAbandoned`.** El paso borraba las filas de lugar vencidas de su
  conexión, varias, con la conexión tomada y en el orden del recorrido. `failAbandoned` escribe los
  lugares de varias consultas perdidas, en su orden y sin la conexión. Ahora la limpieza salta las que
  otro tiene (`skip locked`), y el paso no espera ninguna fila de lugar. Una vencida no cuenta para nada
  (`readState` y `readSignal` miran solo las vigentes), así que solo cambia cuándo se borra.
- **`failAbandoned` contra sí mismo.** Su `for update` tomaba varias consultas sin orden fijo, y dos
  llamadas a la vez (dos instancias) podían tomarlas en órdenes distintos. Las dos esperaban sin plazo,
  así que, aun con el servidor de fábrica, una recibía el `40P01` crudo en la llamada de tareas. Ahora
  salta las que otro tiene (`skip locked`): una perdida que otro tiene se cierra en la llamada
  siguiente.
- **La primera escritura de la señal de una familia.** `writeSignal` creaba la fila antes de tomar la
  conexión de la activa. Una fila nueva retiene a quien la quiera insertar hasta que se confirma, así
  que quien corre esperaba la conexión reteniendo la señal, mientras el pedido de un refresco esperaba
  la señal con esa conexión tomada. Ahora la fila se crea después de la conexión.

Pruebas fijas, cada una roja con su rotura:

- "la limpieza del paso salta una fila de lugar vencida que otro tiene tomada…" (`limpieza-espera`);
- "dar por perdidas las consultas salta la que otro tiene tomada…" (`perdidas-esperan`);
- "la primera escritura de la señal crea su fila con la conexión de la activa ya tomada"
  (`senal-antes-de-la-conexion`). Un disparador de la prueba detiene la inserción de la fila sin plazo,
  y mientras tanto se mira con `nowait` si la conexión ya está tomada.

**El `40P01` no sale crudo.** Se convierte con su propio predicado (`isDeadlock`), sin ensanchar
`isLockTimeout`, en los tres caminos que esperan con candados tomados y con plazo: con un
`deadlock_timeout` más corto que ese plazo, ellos recibirían el de un cruce. Como con el 55P03, la
transacción se deshizo entera y no quedó nada escrito:

- **el paso:** `contended`, contado aparte (`slotCounters.deadlocked`), y se vuelve a intentar;
- **`inPersonLock`:** se vuelve a intentar dentro del presupuesto. Pasado este, `person_busy`, con la
  causa `deadlock`;
- **el pedido de un refresco:** `busy`.

No se convierte en `requestSignal`, `refreshSignal` ni `tryLockConnection`: con el orden de arriba no
pueden cerrar un ciclo. `requestSignal` y `tryLockConnection` no tienen nada tomado cuando esperan.
`refreshSignal` espera la señal con la conexión de la activa tomada, pero quien tiene la señal ya no
espera nada más.

Las pruebas fijas provocan un 40P01 de verdad:

- las sesiones del producto revisan a los 20 ms (`-c deadlock_timeout=20ms`);
- la otra transacción, con una hora, ya está bloqueada cuando el producto empieza a esperar, así que
  quien revisa y recibe el error es el producto;
- son cuatro: "en el paso del reparto…", "con el candado de la persona…", "con el candado de la
  persona y el presupuesto agotado: sale `person_busy` con la causa `deadlock`" y "un pedido de
  refresco que se cruza con otra transacción (40P01) responde `busy`…";
- roturas: `paso-sin-40P01`, `persona-sin-40P01` (roja en las dos de la persona) y
  `refresco-sin-40P01`, todas rojas con "deadlock detected".

**El nivel de las transacciones de la cola.** `claim`, `finish`, `cancelQueryJob` y `failAbandoned`
fijan `read committed` (`SLOT_ISOLATION`), como ya lo hacían el reparto, los pedidos y la señal. Antes
tomaban el nivel por omisión de la base. Lo que promete esta ronda (el orden de los candados,
`skip locked` y la relectura de la señal) supone `read committed`, y una instalación con
`serializable` por omisión, que es legal, cambiaba las reglas de esos caminos. Fijar el nivel arregla la
causa; convertir el `40001` solo taparía el síntoma.

Pruebas fijas, en sesiones con `-c default_transaction_isolation=serializable`:

- un disparador de la prueba anota el nivel de cada toma y de cada cierre, y tienen que ser los cuatro
  `read committed` (roturas `toma-sin-nivel`, `cierre-sin-nivel`, `cancelacion-sin-nivel` y
  `perdidas-sin-nivel`);
- cancelar una consulta que otra transacción está cambiando la cancela igual: en `serializable` daba
  40001.

### El pedido y la señal

- **Qué hace el pedido de una consulta larga:** cuenta su tope y guarda la consulta en la transacción
  con el candado de su persona, como en main, y la confirma. Después escribe la señal de su familia en
  su propia transacción (`requestSignal`), sin el candado de la persona y con la espera de quien corre
  (`SIGNAL_LOCK_WAIT_MS` = 5 s). Si no la consigue, lo anota (`query.job.signal_not_written`) y responde
  con la consulta guardada.
- **Por qué** (hallazgo de esta ronda, abajo): la fila de la señal es una por familia en toda la
  instalación, y la toman todas las llamadas que corren y todos los pedidos. El pedido la esperaba dentro
  de la transacción de su persona, con el plazo de esa transacción (250 ms) y el presupuesto del candado
  de la persona (5 s). Con la fila tomada por otro, un pedido con cupo libre salía `person_busy`, y los
  otros pedidos de la misma persona esperaban detrás de la señal.
- **Por qué no se pierde nada si la señal no se escribe:** cada escritura arma la lista entera desde la
  cola (`computeSignal` la saca de `pendingCandidates`; de la anterior solo toma lo concedido y la activa
  honrada), no le agrega la consulta nueva a lo que había. La escritura siguiente la incluye sin que nadie
  la vuelva a pedir: la llamada que despierta el mismo pedido (`kickQueryJobs`) o, en serverless, la
  próxima llamada de tareas. La señal nunca nombra una consulta que no esté guardada.
- **Una excepción a la regla de la ronda (aprobada por el coordinador):** mientras la señal no se
  escribe, retiene lo que retenía. El caso que importa: un refresco R concedido en X, y llega una
  consulta de primer plano F con lugar en otra conexión. Con la escritura del pedido, R sale de la lista
  en el momento. Si esa escritura falla, R sigue reteniendo su lugar en X hasta la escritura siguiente
  (a más tardar, la que hace la llamada siguiente al empezar), y esa llamada intenta primero a F, no a
  R. Quien espera en la cola directa de X espera igual a lo más una llamada, la cota de siempre, pero esa
  espera es por un refresco que esa llamada no corre. O sea: **la regla se afloja para ese lugar durante
  a lo más una llamada, y solo cuando falla la escritura de la señal del pedido.** No pasa un tope ni
  pierde nada, tiene su cota, y queda anotada. Prueba fija (`query-signal.test.ts`): "si el pedido de
  una de primer plano no llega a escribir la señal, el refresco concedido sigue reteniendo hasta la
  escritura siguiente, y la de quien corre se lo quita".
- **La anotación lleva la clase del error.** El pedido se traga cualquier error de esa escritura (la
  consulta ya está confirmada, y responder un error haría creer que no), pero un plazo vencido se anota
  como aviso con `errorClass: "lock_timeout"`, y cualquier otro como error con `errorClass:
  "unexpected"`. Un error de programación no queda escondido detrás de un candado esperado de más.
- **Pruebas fijas** (`query-jobs.test.ts`, sin carga ni suerte):
  - "con la fila de la señal tomada por otra transacción, una persona con cupo libre recibe su consulta
    guardada, no `person_busy`";
  - "si la señal no se escribe, la consulta queda guardada y la escritura siguiente la incluye, sin que
    nadie la vuelva a pedir": a la espera del pedido se la corta con `pg_cancel_backend` en cuanto la
    consulta se ve confirmada, y se anota como error `unexpected`;
  - "si la espera de la señal vence, la consulta queda guardada y se anota como aviso con la clase
    `lock_timeout`": la fila queda tomada todo el pedido, y tarda los 5 s de la espera.

  Con el pedido de antes (rotura `senal-con-la-persona`), las tres dan rojo: las dos primeras con
  `rate_limited` `person_busy`, y la tercera con el error del pedido.
- **El refresco no cambia:** su pedido escribe la señal dentro de su transacción, con su conexión tomada
  (la concesión la necesita), y con 250 ms de espera por candado. Si no la consigue, no se encola
  (`busy`) y lo vencido se sigue entregando.

### Qué se supone, y qué pasa si falla

- **Quien corre la cola llama al menos una vez cada 2 minutos.** Si no, la señal vence y la cola
  directa no espera a la consulta larga: se pierde el orden un rato, nunca un tope ni un dato. La
  consulta larga sigue en cola y corre cuando vuelva una llamada.
- **La vigencia se mide con el reloj de la base** (`now()`), como el resto de `query_slot`.
- **La activa en curso retiene mientras dura su toma.** Si la llamada que la tomó muere antes de pedir
  su lugar, el lugar queda retenido hasta que vence la toma (`HEARTBEAT_LEASE_MS` = 60 s). Desde ahí
  ya no cuenta como pendiente, corta la lista y nada retiene. La consulta se da por interrumpida como
  cualquier toma vencida sin trabajo lanzado (`failAbandoned`). Lo peor es la cola directa de esa
  conexión cerrada 60 s, nunca un tope ni un dato.
- **Un refresco que no consigue a tiempo un candado no se encola** (`busy`): lo vencido se sigue
  entregando y el siguiente lector lo vuelve a pedir. Con mucha disputa por la señal, un refresco puede
  tardar más en pedirse; nunca queda a medias ni se pasa un tope.
- **Solo `claim` escribe `claimed_at`**, siempre mayor que el anterior de la misma consulta. Si otro
  código lo escribiera, la elegida podría volver a ir primero una vez; nunca se pasa un tope.
- **Una escritura de quien corre que falla** se anota (`query.job.signal_not_written`) y la llamada
  sigue; la señal anterior vence sola. Lo peor es un lugar retenido hasta su vencimiento.
- **Una escritura de quien pide que falla** se anota igual, y el pedido responde con su consulta
  guardada. La señal la incluye en la escritura siguiente. Lo peor es un lugar retenido para un refresco
  que la llamada siguiente no corre ("El pedido y la señal").
- **Lo que se lee sin candado puede estar viejo:** el cruce, arriba. Nadie entra de más.
- **Las sentencias sueltas de la cola toman el nivel por omisión de la base.** Son la vuelta a la cola
  sin lugar, el tiempo de la consulta al tener lugar, la renovación de la toma, la marca de cancelar
  una consulta que corre y soltar un lugar. Las transacciones de la cola fijan `read committed`, y estas
  no. En `repeatable read` o `serializable`, una de estas sentencias sobre una fila que otra cambió
  después de su foto da 40001, y la sentencia no hace nada. Según cuál sea:
  - la petición falla (la marca de cancelar);
  - la consulta larga se da por interrumpida cuando vence su toma (la vuelta a la cola, su tiempo o su
    renovación);
  - un lugar queda tomado hasta que vence (soltarlo).

  No se pierde ni se corrompe ningún dato. Fijar el nivel en toda la app, en la conexión, como lo hizo
  el ADR 0061 con las migraciones, queda en otro cambio.
- **`deadlock_timeout` mayor que la espera de un candado del reparto (250 ms)**, como el de fábrica
  (1 s). Si una instalación lo pone más corto, un cruce lo puede recibir el paso, la persona o el pedido
  de un refresco. Se convierte (arriba): se reintenta, o se responde `busy`. Nunca sale crudo.
- Nada de esto pierde ni corrompe datos: la señal solo ordena, y cada paso vuelve a comprobar los topes
  con sus candados.

### Qué cambia en las pruebas de main (esta ronda)

- **`query-jobs.test.ts`:** `ownerlessSlots` vuelve a ser el de main (ya no hay filas de turno). El
  `beforeEach` vacía también `query_job_signal` y, antes de vaciar, espera a las llamadas propias del
  proceso (`localRunsIdle`): con corredoras residentes de la prueba anterior, el `truncate` chocaba con
  ellas (`40P01`, visto una vez). El bloque de la primera ronda se reemplaza por el de esta.
  Ese bloque corre con caché (`cachedDeps`) y pide sus refrescos con `submitRefreshJob`, el camino de la
  caché: sin caché, el refresco de un dataset sale con `no_cache` antes de llegar a la fuente.
- **`query-load.test.ts`:** P4 de la cola larga deja de ser un límite de puesto (ni el 26 de main ni el
  32 de la primera ronda): la juzga el vigilante. Sale `WORKERS`, que solo usaba ese límite. La prueba
  de la mezcla cambia de nombre y suma el juicio.
- **`e2e/carga/world.ts`:** el historial del vigilante.
- **`e2e/carga/instance.ts`:** el tipo "refresh", de la primera ronda, que pide con `enqueue`. Un
  refresco sin candado a tiempo se anota como `busy`, no como error.

### El vigilante de P4

Cierra el grave de mantenimiento de la revisión ("el límite 32 de P4 depende del tiempo"), con la
propuesta que traía.

- **Qué anota** (`e2e/carga/world.ts`): cada versión de cada consulta larga, de cada lugar y de la
  señal, con la transacción que la escribió, lo que esa transacción veía de las demás
  (`pg_current_snapshot`), su hora de inicio y la del reloj. De cada lugar, además, la versión de la
  señal que leyó esa transacción (`mixto.signal_seen`). Los disparadores solo agregan filas: no leen
  otras tablas ni toman candados, así que no cambian el orden de lo que vigilan.
- **Qué juzga** (`e2e/carga/vigilante.ts`), después de la corrida, desde el texto de P4 y no con
  `planSeats` ni `takeOrder`:
  - cada toma de primer plano: ninguna pasó delante de una persona que esperaba con una consulta
    tomable y llevaba más sin que se le tomara una; la activa de la señal es la excepción y se cuenta
    aparte;
  - cada lugar entregado: no lo recibió nadie que tuviera delante, seguro, tantos de la cola de su
    conexión con menos lugares de su persona (o los mismos y llegados antes) como lugares libres había.
- **Qué recorre la carga.** La carga grande y la mezcla no pasan por dos caminos que el vigilante
  juzga. En ellas ninguna toma de la activa pasa delante de alguien ("de la activa 0" en cada
  corrida), y nadie que espera en una cola directa tiene más lugares ahí que otro: cada persona pide
  una sola consulta en cada conexión con cola. El caso "una conexión llena de consultas largas y una
  persona con varios lugares en una conexión llena…" los arma con compuertas y fases (`go`, `go2`,
  `go3`). Lo de la cola directa está contado: con la cola de una conexión por llegada
  (`lugar-por-llegada`) puesta, en 24 corridas bajo carga, la grande y la mezcla no tuvieron ninguna
  entrega con alguien esperando que tuviera seguro menos lugares que quien recibió. El hueco estaba en
  la carga, no en las cotas del juicio.
  - **la activa:** las seis corredoras (tres instancias de dos) quedan ocupadas, dos en X (tope 2) y
    cuatro en otra conexión. P, que no tuvo ninguna toma, pide en X, que está llena. Q, que ya tuvo una,
    pide en Y, que tiene lugar: la activa es la de Q. Se suelta una sola corredora, y toma a la de Q
    delante de la de P, que va antes por turnos;
  - **menos lugares:** en L (tope 4), A tiene dos lugares, y B y D uno cada una. A pide un tercero y
    espera; después llega C, sin ninguno. Se suelta el de B y el lugar va a C.

  La prueba pide que los dos caminos se hayan recorrido: una toma de la activa delante de alguien
  (`turns.active`) y un lugar entregado por menos lugares (`seats.byFewer`, que cuenta las entregas a
  quien tenía seguro menos lugares ahí que alguien que esperaba desde antes), los dos mayores que cero.
  Sin eso, un verde no diría nada de ellos. Suma entre 1 y 1,5 s al archivo (de unos 9 a unos 10 s,
  sin carga a la vez).
- **Qué roturas ve la carga**, con el caso dentro (3 corridas de cada una, con dos `tsc` en bucle a la
  vez):
  - la toma por llegada y no por turnos: rojo 3 de 3, por saltos de turnos en la grande y en la mezcla;
  - la cola de una conexión por llegada: rojo 3 de 3, por un salto en la cola de L;
  - la toma que no intenta primero a la activa (`sin-activa-primero`): rojo 3 de 3, pero por la
    aserción del camino ("de la activa 0"), no por un salto. Con la rotura, la llamada toma primero a
    la de P, que no tiene lugar y vuelve a la cola con un `run_after` más tarde. Después toma a la de Q
    sin nadie tomable delante, así que no hay salto que juzgar. El vigilante ve las tomas, no lo que
    eligió cada llamada; para verlo habría que anotar esa elección. Lo cuidan sus pruebas fijas, entre
    ellas "después de soltarse un lugar, una sola toma corre a la activa y no a otra que no tiene
    lugar";
  - la elegida que se vuelve a tomar primero (`elegida-sin-toma`) y la activa sin `last_granted` que
    se prefiere igual (`sin-contar-activa`): 0 de 3 cada una. La carga no produce su carrera. La
    primera necesita una llamada de varias tandas, o dos instancias con la misma elección, y la carga
    hace una toma por llamada. La segunda necesita que quien corre escriba la señal sin conseguir el
    candado de la conexión de la activa, y en la carga nadie lo tiene tomado en ese momento. Las
    cuidan sus pruebas fijas;
  - las demás roturas de la ronda no tocan lo que juzga el vigilante, y las cuidan sus pruebas fijas.
- **Cómo no se equivoca:** solo marca lo que puede demostrar. Toma como foto de lo que vio la
  transacción juzgada (G) la última fila anotada antes de que empezara, que es anterior a todo lo que
  leyó. Lo que cambió a la vez queda fuera del juicio: otra toma, el adelanto de `run_after` de la
  prueba, un lugar que se soltó, una fila nueva en la cola. "A la vez" es lo que G no ve y escribió una
  transacción que recibió su número antes que la juzgada: pudo verse o no, o tener el candado de la
  fila cuando la juzgada pasó por ella con `skip locked`.
- **De dónde sale cada orden, y hacia qué lado falla:**
  - "A la vez" sale del orden de los números de transacción, no de un reloj. Postgres los asigna de a
    uno, cuando la transacción escribe o toma un candado por primera vez. La toma de la cola toma de a
    una fila (`wholeLimit` = 1), así que recibe su número al tomar la suya, después de pasar por las que
    iban antes. Otra transacción con número mayor tomó su primer candado después, así que el de la fila
    de otra persona no lo tenía cuando la toma pasó por ella, y esa persona se juzga. No sirve comparar
    el número con el `xmax` de la foto: el `xmax` es la última terminada más uno, y una transacción que ya
    corría puede tener un número mayor (fue el rojo falso de esta ronda, abajo).
  - Lo que no distingue: una transacción que escribió primero otra cosa y después la fila de otra
    persona recibe su número con lo primero. Si eso fue antes que la toma juzgada y la fila la tomó
    después de que la juzgada pasara por ella, el vigilante no juzga a esa persona, aunque la juzgada
    la hubiera saltado sin razón. Ese lado deja de ver un salto que sí hubo. Por eso la prueba adelanta
    `run_after` de a una consulta, cada una en su sentencia (`advanceRetries`). Con una sola sentencia
    para todas, el número salía de la primera fila. En la carga no queda nadie más que escriba la
    consulta de otra persona después de haber escrito otra cosa en la misma transacción: la toma escribe
    solo la suya, la vuelta a la cola sin lugar es una sentencia sola, y el pedido de una consulta nueva
    escribe una fila que la juzgada no pudo saltar (si se confirmó después, no la vio). Si la toma
    juzgada tomara varias filas, recibiría su número en la primera, y el vigilante podría juzgar a
    alguien cuya fila estaba tomada cuando pasó: un rojo falso, con su historial.
  - G sale del reloj del servidor de la base: la última fila con reloj (`clock_timestamp()`) menor que el
    `now()` de la juzgada, los dos del mismo Postgres. Es de la prueba, no del producto, y no falla
    callado. Con el reloj bien, todo lo que G ve terminó antes de que la juzgada empezara, así que tiene
    número menor que el de la juzgada (que lo recibe después de empezar), y G también. Si G tiene número
    mayor, o ve terminada una transacción con número mayor o igual (el `xmax` de su foto es la última
    terminada más uno), el reloj retrocedió (`clockWentBack`). Esa toma o entrega no se juzga, queda
    anotada, y la prueba falla con "el reloj del servidor retrocedió durante la corrida" y lo anotado:
    ni un verde ni un salto. Con el reloj bien nunca se dispara. Pruebas fijas: "con un reloj que
    retrocede, la toma no se juzga…" y "…la entrega no se juzga…", rojas si no se comprueba. No sirve
    ordenar las filas por una secuencia y mirar que el reloj no baje: dentro de una misma fila,
    `nextval` y `clock_timestamp()` no se toman en el mismo instante, y dos transacciones a la vez
    pueden dejarlos cruzados con el reloj bien (una falsa alarma).
  - Lo que esa comprobación no ve: un retroceso que deja a G después de lo que leyó la juzgada, pero
    antes de que recibiera su número, sin que nada con número mayor haya terminado. G ve entonces lo
    que terminó en ese rato, que es "a la vez" de verdad, como si la juzgada lo hubiera visto. Es el
    mismo rato que el criterio de "a la vez" no distingue (arriba).
- La llegada a la cola se compara en milisegundos, la precisión con que la lee el reparto (una fecha
  de JavaScript): dos llegadas del mismo milisegundo son a la vez para el reparto, que las desempata
  siempre igual (por el número del lugar), y el vigilante no las juzga entre sí. Medido: con la
  comparación en microsegundos, el vigilante marcó una vez un salto entre dos llegadas separadas por
  117 µs del mismo milisegundo. Las pruebas del propio vigilante (`query-load-vigilante.test.ts`)
  muestran que marca el salto que debe y no lo que el texto permite.
- **Supuestos:** el reloj del servidor de la base no retrocede durante la corrida (solo para elegir G, y
  si retrocede, la prueba lo dice);
  quien escribe la consulta de otra persona recibe su número al tomar su candado (arriba); y lo que no
  deja versión no cambió nada que importe. El vigilante no ve una transacción que se deshace ni un
  candado sobre una fila que no se llega a escribir (`skip locked` salta esa fila y aquí no queda por
  qué). Si fallan, el vigilante puede equivocarse; nunca se pierden datos. En las corridas de esta
  ronda no se vio ninguno.
- **Lo de quien toma solo cuenta lo que ve G:** una toma suya que G no ve pudo no verla tampoco la
  toma juzgada, así que no la cuenta. Con eso, la última toma de quien toma solo puede quedar más vieja
  que la real, y el vigilante nunca marca de más por ese lado. Prueba de resguardo: "no cuenta una toma
  de quien toma que G no ve…".
- **Un salto trae su historial:** el mensaje de la aserción lleva lo que vio el vigilante
  (`explainTurnSkip`): la toma, su foto G, las versiones de quien tomó y de quienes esperaban (con su
  transacción, si G y la toma las veían, y sus horas) y la señal de alrededor. Un rojo que no se repite
  se puede explicar con lo que dejó.
- **Afirma:** que el reloj no retrocedió (antes que todo lo demás), cero saltos en las tres pruebas de
  carga que lo llaman, cero lugares entregados por una transacción que no leyó la señal (sin leerla, el reparto no
  pudo contar el asiento de la activa), que juzgó tomas y entregas con alguien esperando (no estaba
  ciego) y, en el caso de la conexión llena, que recorrió los dos caminos.

### Hallazgos de esta ronda

Salieron al construir y medir la segunda ronda. Cada uno tiene una prueba fija que da rojo sin su
arreglo, sin reloj, sin esperas y sin depender de cuántas corridas salen bien.

- **La elegida se volvía a tomar primero.** `claim` prefería a la elegida por su número. En una llamada
  de varias tandas, la elegida que no encontraba lugar volvía a la cola y la tanda siguiente la volvía a
  tomar primero, aunque su `run_after` no hubiera llegado, por delante de las demás en su turno. Lo
  mismo hacía otra instancia con la misma elección. No se le puede atribuir ninguna frecuencia: el salto
  de turnos que dio la carga con el defecto (1 en 34 corridas) no dejó historial, y el vigilante tenía
  entonces un rojo falso que da el mismo salto (abajo, "El vigilante decía «a la vez» con el número de
  la transacción contra el `xmax` de la foto"). Lo demuestra la prueba fija: "una activa que no
  encuentra lugar no vuelve a ir primero en la misma llamada…". Un disparador de la prueba llena la
  conexión de la activa en la misma transacción en que la llamada escribe la señal. Sin el arreglo, la
  activa se lleva los tres intentos de primer plano (`claimed: 3`), y con él la otra corre en la misma
  llamada. Arreglo: la condición de `claimed_at` (arriba), con su toma estrictamente creciente. Prueba
  fija de la toma creciente: "cada toma deja la hora de la toma mayor que la anterior…". Con
  `claimed_at` una hora por delante del reloj, `now()` a secas lo dejaba menor.
- **La activa en curso dejaba de retener.** Entre la toma (`running`) y el paso con que pide su lugar,
  la activa no contaba como pendiente: cortaba la lista, y quien llegaba por la cola directa de su
  conexión se llevaba el lugar que se le retenía. La activa, al pedirlo, ya no lo tenía, y la regla no se
  cumplía en esa llamada. No lo vio el vigilante (el rato es corto); lo mostró la prueba fija "una
  activa que la llamada ya tomó y todavía pide su lugar lo sigue reteniendo…", que deja ese rato
  abierto sin plazos. Arreglo: cuenta como pendiente la que está en curso sin lugar, sin trabajo
  lanzado y con la toma vigente, tanto para quien lee (`readSignal`) como para quien escribe
  (`pendingCandidates`).
- **La activa sin `last_granted` se prefería igual.** Quien lee no la ve activa, así que no retiene. La
  llamada la prefería y la pasaba delante de los turnos. No se vio en la carga; lo mostró la lectura del
  código. Prueba fija: "una activa sin `last_granted` no va primero…": otra transacción tiene el
  candado de la conexión de la activa durante toda la llamada. Sin el arreglo, la llamada toma a la
  activa; con él, toma a la que va antes por turnos.
- **El plazo del candado del pedido de un refresco salía como error crudo.** El pedido del refresco
  espera cada candado (el de la persona, el de su conexión y el de la señal) a lo más
  `REFRESH_LOCK_WAIT_MS` = 250 ms y no reintenta: si uno no se suelta, el refresco no se encola. La caché
  ya lo veía como `unavailable` y seguía entregando lo vencido, pero `enqueue` lanzaba el error de la
  base tal cual. No se le puede atribuir ninguna frecuencia: la prueba de carga, que pide los refrescos
  con `enqueue`, dio un `unknown` en los refrescos una vez en 64 corridas hechas con el defecto, pero no
  dejó mensaje, y después salió otro `unknown` por un camino que no pasa por `enqueue` ("Queda
  abierto"). Esta ronda le suma al pedido el candado de la señal, que también lo escriben quienes corren. Ahora
  `enqueue` responde `busy`, y la caché sigue respondiendo `unavailable`. Prueba fija: "un
  refresco que no consigue a tiempo el candado de la persona, de su conexión o de la señal responde
  `busy`…": otra transacción tiene cada candado durante todo el pedido. Sin el arreglo, el error de
  drizzle llega crudo.
- **El pedido de una consulta larga salía `person_busy` por la señal.** Bajo carga (dos `tsc` en bucle a
  la vez) y con roturas de `query-slots.ts` puestas, P5 de la carga grande dio rojo 2 veces en 23
  corridas (`regla-rota` y `lugar-por-llegada`, las dos de más de un minuto). De los 100 pedidos de quien
  pide en masa (tope 20), 13 salieron `rate_limited` `person_busy` en vez de `person_jobs_limit` (la
  diferencia de una de las dos; la otra corrida no la guardó). El mecanismo, demostrado sin carga: el
  pedido esperaba la fila de la señal (una por familia en toda la instalación) dentro de la transacción
  con el candado de su persona, y cualquier candado vencido ahí sale `person_busy`. El error de
  Postgres lo dice (`while locking tuple (0,1) in relation "query_job_signal"`). Con lo anotado no se
  sabe qué candado venció en esas dos corridas, si el de la persona o el de la señal. Arreglo: "El
  pedido y la señal" (arriba). Pruebas fijas: las tres de esa sección, rojas con el pedido de antes.
  Después del arreglo, con las mismas dos roturas bajo carga (3 + 3 corridas, anotando cada candado
  vencido y dónde): ningún `person_busy` y ningún vencido en la señal. Eso no confirma el arreglo: con
  el pedido de antes puesto (`senal-con-la-persona`), también 0 de 3 y ningún vencido en la señal. La
  carga casi no produce esa espera, y lo que sostiene el arreglo son las pruebas fijas. Los únicos
  vencidos fueron en `query_person_lock` (de 0 a 2 por corrida, pedidos de la misma persona a la vez),
  y ninguno llegó a `person_busy`.
- **El vigilante comparaba la llegada en microsegundos** y el reparto la lee en milisegundos (arriba).
  Marcó un salto falso una vez, en una de las 4 corridas de la carga hechas antes del arreglo. Prueba
  fija: "no compara dos llegadas del mismo milisegundo…" (`query-load-vigilante.test.ts`).
- **El vigilante decía "a la vez" con el número de la transacción contra el `xmax` de la foto.**
  Juzgaba a una persona si lo suyo lo había escrito una transacción con número mayor o igual que el
  `xmax` de la foto de la toma, como si eso quisiera decir "empezó después". Daba un salto de turnos
  falso: la carga lo dio 1 vez en 34 corridas, 1 en 71 y 1 en 17 (esta, con carga pesada a la vez).
  Solo la última tiene historial, que ya traía el mensaje de la aserción (`explainTurnSkip`); las otras
  dos son atribución:

  ```text
  salto: toma 561 de …639d (persona …5ea5-7014), xid 2987643, foto 2987635:2987635:, reloj 4.913
    G: 240, xid 2987628, foto 2987628:2987633:, reloj -2.109
    esperaba …5ea5-700b:
      …6398 327 queued  xid 2986812 GT inicio -3117.774 reloj -3117.274 toma -3259.959
      …6398 560 running xid 2987639 -- inicio -7.140    reloj 3.404     toma -7.140
  ```

  La consulta de quien esperaba la tomó a la vez otra transacción (2987639), que empezó 7 ms antes que
  la juzgada, recibió su número antes que ella (2987643) y escribió su toma a los 3,4 ms. Tenía el
  candado de esa fila, y `skip locked` la saltó, como debe. La propia toma muestra que el criterio no
  valía: su número es mayor que el `xmax` de su foto. No era un candado sin versión: la otra toma sí la
  dejó. Arreglo: el criterio de arriba, por el orden de los números. Un primer arreglo lo decía por el
  reloj ("la otra empezó antes de que la juzgada escribiera"). El coordinador lo paró antes de dar nada
  por bueno, y con razón: dependía de un reloj, y dejaba fuera del juicio a una transacción que empezó
  antes pero tomó el candado después de que la juzgada pasara por la fila (un salto real, que no se
  vería). Pruebas fijas, cada una con su rotura:
  - "no juzga a quien otra toma a la vez le tomó la suya, aunque el número de esa transacción pase el
    xmax de la foto de la toma": el historial de arriba, armado a mano. Rojo con el criterio del
    `xmax`.
  - "juzga a quien otra toma le tomó la suya después de que la toma juzgada pasara por ella, aunque
    haya empezado antes": rojo con el criterio del reloj, y rojo si todo lo que G no ve cuenta como a la
    vez.
- **El vigilante reconocía una toma por `claimed_at` igual al `now()` de su transacción.** Con la toma
  creciente eso deja de valer en el caso del microsegundo. Ahora una toma es la versión en curso que
  cambió `claimed_at`. Prueba: "cuenta como toma la que no dejó el now() de su transacción, y no la
  renovación de una toma".

- **Tres excepciones al orden de los candados.** Las buscó el coordinador como la pista del
  `unknown` de abajo, y ninguna lo explica: la prueba de una sola conexión no tiene consultas largas ni
  refrescos, y `failAbandoned` no corre en un pedido. Las tres:
  - la limpieza del paso contra `failAbandoned`, sobre las filas de lugar;
  - `failAbandoned` contra sí mismo, sobre las consultas;
  - la primera escritura de la señal, que creaba la fila antes de tomar la conexión.

  Con el servidor de fábrica (`deadlock_timeout` de 1 s), la primera y la tercera no daban 40P01: en
  las dos, un lado espera 250 ms y sale antes por 55P03, que se reintenta. La segunda sí podía: los dos
  lados esperaban sin plazo, así que, si dos llamadas tomaban las consultas en órdenes distintos, al
  segundo una recibía el 40P01 crudo, en la llamada de tareas. Con un `deadlock_timeout` más corto, las
  tres. Arreglo, pruebas y roturas: en "El orden de los candados". En la
  misma revisión se vio que cuatro transacciones de la cola tomaban el nivel de la base, y se fijó
  `read committed` (ahí mismo).

### Queda abierto

- **Un `unknown` de la carga, sin historial.** Bajo carga, la prueba "500 personas sobre una sola
  conexión… un candado esperado de más nunca llega como otro error" dio una vez, entre los 480
  rechazos, un error que no es de la app. Fue 1 en 24 corridas del archivo entero, y 1 en las 147
  corridas guardadas del archivo entero en toda la ronda, de distintas versiones. Sola, 0 de 20, pero
  sin la grande antes y en una base nueva. No dejó mensaje: la prueba solo agrupaba por código y la
  base se borra al terminar. No es atribuible.
  - **Las pistas descartadas:**
    - un 40P01, porque en esa prueba no hay cruces y el paso, que espera 250 ms, sale antes por 55P03
      ("El orden de los candados");
    - un 40001, porque el paso fija `read committed`, donde Postgres no lo da en un primario.
  - **Una candidata sin atribuir:** la base de las pruebas acepta 100 conexiones (`max_connections`), y
    la carga usa 3 × 6 más las de la prueba. Con la suite entera a la vez puede faltar lugar: el error
    es 53300 ("too many clients") y sale crudo.
  - **Lo que trae si vuelve:** la instancia de la carga anota la cadena entera del error, con el código
    de cada `cause` primero (`[53300] …`, `[40P01] …`), su `where` y su pila. La grande y la de una
    conexión la muestran antes de contar los rechazos.
- **Lo que la carga no ve:** la toma que no intenta primero a la activa la atrapa solo la aserción del
  camino, no el vigilante, que no anota lo que eligió cada llamada. La elegida que se vuelve a tomar
  primero y la activa sin `last_granted` no salen en la carga, que no produce su carrera. Las tres
  tienen su prueba fija ("El vigilante de P4", "Qué roturas ve la carga").
- **El tope 1 con un período de llamadas mayor que `QUERY_QUEUE_WAIT_SECONDS`** (respuesta 2).
- De los menores de la revisión, esta ronda cierra el 1 (el despertar se pierde), el 4 y el 8 (ya no
  existen `wakeTurns` ni `electedTurns`), el 6 (`ownerlessSlots` es el de main), el 7 (ya no existe
  `query-slots-turns.test.ts`) y el 9: "un intento sin lugar no gasta la llamada" sigue pasando aunque
  el intento la gaste, pero ahora lo cuida una prueba que sí da rojo, "una activa que no encuentra lugar
  no vuelve a ir primero en la misma llamada…" (la activa sin lugar es el intento, y la otra corre en
  la misma llamada). Siguen abiertos:
  - el 2: el `onTaken` de `work` nunca devuelve `false`;
  - el 3, en parte: en modo servidor, cada consulta directa que termina parte una llamada entera de
    `runQueryJobs` (`afterSlotRelease`), aunque no haya ninguna consulta larga pendiente. Costo sin
    medir;
  - el 5: `enqueue` sin `maxJobsPerPerson` toma `lockPerson` sin plazo (solo las pruebas llegan ahí).
- **El costo de `claim` y las mediciones del ADR 0034** siguen sin hacerse.

### Para las tareas que siguen

- Si una instalación usa un programador de más de 30 s, la respuesta 2 la toca: el arreglo es un
  programador más rápido o un despertar propio de la plataforma.
- Cualquier cambio del orden de la toma (`takeOrder`) cambia la señal, porque es el mismo orden: el
  vigilante lo juzga contra el texto de P4.

### Cambios de la revisión de la segunda ronda

Revisó Fable 5.2, esfuerzo alto, el 24-nov-2026, sobre otro cambio (punta 5165cce), en otro cambio. **Veredicto: no pasa sin graves.** Un grave de la fase, arreglado aquí con su prueba. El
diseño de la ronda (la señal, D3, el pedido que escribe después) se sostiene.

#### Las dos reproducciones, repetidas

- **Con el código de main** (de47071; los cuatro archivos del producto de la cola y su prueba), las dos
  originales de otro cambio dan lo que dice el issue: la consulta larga, diez minutos más vieja, mira doce
  veces y no entra mientras seis personas que llegaron después entran una tras otra; y en ocho llamadas
  seguidas el refresco de la conexión libre no se toma ninguna vez.
- **Con el código del PR**, sus versiones convertidas pasan: la consulta larga toma el lugar en las seis
  rondas, y el refresco corre en la primera llamada. Ninguna duerme a nadie ni compara plazos.

#### Grave, de la fase, arreglado: "sin lugar" no era lo mismo al escribir la señal que al leerla

- **Qué pasaba.** Quien escribe la señal anota como sin lugar (`walk`, con `planSeats`) a una consulta
  de segundo plano cuya mitad del segundo plano está tomada, aunque su conexión tenga lugares libres.
  Quien la lee (`signalActive`, con `looksFull` y el estado de la conexión propia) solo miraba si la
  conexión estaba llena. Esa consulta pasaba por la activa para todos: no podía tomar su lugar, no
  retenía nada, y la que sí podía tomar el suyo en otra conexión dejaba de retener. Duraba mientras la
  mitad siguiera tomada, y con refrescos seguidos en esa conexión, sin fin.
- **Con qué se reproduce.** X, de tope 2, con un lugar de segundo plano tomado y uno libre, y un
  refresco pendiente. Y, de tope 1, llena, con gente en la cola directa y un refresco que va después en
  el orden de la toma. La llamada intenta a los dos sin lugar. Al soltarse el lugar de Y se lo lleva
  quien espera en la cola directa, y la llamada siguiente no corre el refresco de Y. Es la cara 1 de
  otro
  cambio otra vez, para un refresco: incumple "ningún refresco queda sin correr para siempre con una
  conexión llena" y la cabeza de fila (una sin lugar no frena a las de otras conexiones).
- **El arreglo, en la causa.** Una sola regla, `noRoom` (llena, o la mitad del segundo plano tomada
  para una de segundo plano), que usan el reparto (`planSeats`) y quien lee la señal (`looksFull` para
  las otras conexiones y `signalSeats` para la propia). Quien lee la señal recibe además cuántos
  lugares de segundo plano tiene tomados la conexión de cada consulta de la lista.
- **Lo mismo, dentro de una conexión.** Una de segundo plano sin lugar representaba a toda su
  conexión en la lista, y tapaba a una de primer plano de la misma conexión que viniera después en el
  orden de la toma. Hoy no pasa en el producto: los refrescos van detrás de todo lo de primer plano, y
  el precalentado no pasa por la cola larga. Pero el orden de la toma pone un precalentado de la cola
  junto a lo de primer plano, y el código ya lo cuenta como segundo plano. Ahora una de segundo plano
  solo representa al segundo plano de su conexión, y la lista puede llevar las dos.
- **Pruebas fijas,** rojas sin el arreglo:
  - `query-jobs.test.ts`, "un refresco sin lugar por la mitad del segundo plano de su conexión, que
    tiene lugares libres, no le quita la retención al refresco de otra conexión llena": tres rondas, y
    al soltarse la mitad de X su refresco corre en la llamada siguiente;
  - `query-signal.test.ts`, "una de segundo plano con la mitad del segundo plano tomada no es la
    activa, aunque su conexión tenga lugares libres: deja pasar a la siguiente";
  - `query-signal.test.ts`, "una de segundo plano sin lugar no tapa a la de primer plano de su
    conexión: las dos van en la lista, y el lugar que se libera es de la que puede tomarlo".
- **Roturas:** con quien lee sin mirar la mitad, rojas las tres; con la de segundo plano
  representando a toda su conexión, roja la tercera.

#### Lo que trajo el arreglo: la sentencia de la señal y el compilador de Postgres

- La sentencia con que cada paso del reparto lee la señal (`readSignal`) traía los lugares de la
  conexión de cada consulta con una subconsulta por cada número. El arreglo necesita un número más.
  Con una tercera subconsulta, la prueba de carga pasó de 3,7 a 47 s en su caso grande, y de 2,6 a
  10 s en el de una sola conexión, que no tiene consultas largas.
- **La causa, medida:** en una base sin estadísticas (recién creada, como la de las pruebas o una
  instalación nueva), Postgres supone 540 filas en `query_job_signal` y 10 consultas por lista. Con
  eso estima el costo de la sentencia en unos 90.500 con dos subconsultas y en 135.500 con tres. El
  umbral de su compilador (`jit_above_cost`) es 100.000, de fábrica: con tres, cada lectura de la
  señal pagaba unos 6 ms de compilación para una sentencia que corre en 0,1 ms. La del PR quedaba al
  90 % del umbral.
- **El arreglo:** los tres números salen de una sola lectura lateral de `query_slot` por consulta. El
  costo estimado en la misma base baja a unos 2.300, y la carga vuelve a sus tiempos (3,7 s el caso
  grande).
- **Prueba fija, sin tiempo:** `query-signal.test.ts`, "sin estadísticas de la señal, su costo estimado
  queda bajo el umbral de fábrica del compilador de Postgres": pide el plan (`explain`) y exige que el
  costo quede bajo 100.000. Con una subconsulta por número da rojo (133.586).
- **De qué depende el costo, medido en Postgres 16 y 17 (el mismo en los dos):** 2.475 con el plan de
  fábrica, que guarda en memoria la lectura de cada conexión; 45.095 sin esa memoria; 60.390 en el
  peor plan (sin la memoria ni las uniones por tabla de dispersión y por mezcla). Todos bajo el
  umbral.
- **Qué se supone:** que el umbral de la instalación no es menor que el de fábrica y que Postgres no
  estima la sentencia muy distinto en otra versión. Si el costo sube, la prueba da rojo. En una
  instalación, lo peor es que cada paso tarde unos milisegundos más hasta que Postgres junte
  estadísticas de la señal (pocos minutos con el servidor de fábrica), nunca un tope ni un dato.

#### La vara de la ronda, punto por punto

1. **El orden de los candados.** Se cumple en todos los caminos. Buscado en `apps/web/src` y en
   `packages/*/src`: fuera de `query-jobs.ts`, `query-slots.ts` y `query-signal.ts` no hay código que
   tome filas de `query_job`, `query_slot`, `query_person_lock` o `query_job_signal`. El borrado de una
   conexión baja en cascada a sus consultas y a sus lugares; por lectura, sin correrlo, primero a las
   consultas (la llave de `query_job` se crea antes en la migración 0021, y Postgres dispara en ese
   orden), que es el mismo orden.
2. **El 40P01.** El argumento de `finish`, `cancelQueryJob`, `failAbandoned`, `requestSignal`,
   `refreshSignal` y `tryLockConnection` se sostiene: ninguno espera un candado teniendo otro que
   alguien pida en el orden inverso. Se buscó uno con todas las sesiones revisando a los 20 ms
   (`deadlock_timeout`), en seis archivos de la cola con la carga entre ellos (sus instancias heredan
   el entorno de la prueba): pasan las 192 pruebas y ningún 40P01 salió crudo.
3. **El nivel.** `claim`, `finish`, `cancelQueryJob` y `failAbandoned` fijan `read committed`. Con
   `serializable` por omisión en todas las sesiones de los mismos seis archivos, pasan 187 de 192, y
   ninguna de las 5 que fallan es de esos caminos:
   - una es una transacción de la propia prueba, con un disparador suyo que cuenta lugares;
   - tres son `createConnection` en el armado de la carga, que está fuera de la cola (lo de otro cambio).
     Esos tres casos de la carga no llegaron a correr con `serializable`;
   - una exige otro nivel por omisión en su sesión.
4. **La cola avanza con la conexión llena.** Sí, con el grave de arriba arreglado. Lo que queda es lo
   que el PR ya declara abierto (el tope 1 con un programador de más de 30 s).
5. **Las sentencias sueltas.** Si fallan no se pierde ni se corrompe ningún dato. La lista del
   ADR no nombra dos, y una de ellas puede dejar un trabajo corriendo en la fuente sin lugar (menor 2).

#### Menores, para un issue de mantenimiento

1. **Un candado esperado de más cuenta como "conexión llena" para un refresco** (por lectura, sin
   correrlo). Con otra transacción
   teniendo la fila de la conexión o de la persona más de 250 ms cuando la llamada intenta un refresco
   que tiene lugar, el paso vuelve `contended`, `acquireSlot` devuelve `null` sin decir la razón
   (`query-slots.ts`, en `acquireSlot`, "Sin lugar que dar ahora") y `work` lo toma por conexión llena
   (`query-jobs.ts`, `why.block` nace `"connection"`). El refresco queda concedido sin que su conexión
   se haya visto llena, y si es la activa retiene su lugar hasta la llamada siguiente. D3 dice que
   retiene solo si se vio llena.
2. **La lista de las sentencias sueltas no nombra dos, y una deja un trabajo huérfano en la fuente**
   (por lectura, sin correrlo).
   "Qué se supone" nombra cinco. Faltan guardar el comprobante de una fuente con trabajos
   (`asyncDriver`, `set({ ticket })`) y la vuelta de una que sigue trabajando (`work`, la rama de
   `isSuspended`). Con `serializable` o `repeatable read` por omisión, si guardar el comprobante se
   cruza con la renovación de la toma (`watchJob`) da 40001: la consulta se cierra como fallida y suelta
   su lugar, pero el trabajo recién lanzado sigue en la fuente hasta su plazo, sin lugar tomado y sin
   que nadie lo detenga (`stopOrphan` no lo hace: el conductor ya lo había recibido y la consulta no
   tiene comprobante guardado). Pasa igual con cualquier error de la base en esa sentencia. Viene de
   main; es de otro cambio.
3. **La cabecera de `query-signal.ts` dice otra cosa que el código.** Dice que quien pide una consulta
   larga escribe la señal "en la misma transacción del pedido y como lo último antes de confirmar".
   Desde "El pedido y la señal" eso vale solo para el refresco: el pedido de una consulta larga la
   escribe después, en otra transacción (`requestSignal`).
4. **Una cifra del PR no es la de la punta.** "Cómo se comprueba" dice 122 de 122 en
   `query-jobs.test.ts` y `query-signal.test.ts`. En la punta 5165cce son 131 (98 y 33): la cifra es de
   antes de sumar las pruebas del orden de los candados.

#### Observaciones

- En modo servidor, una llamada de un solo intento que no encontró lugar no despierta a otra
  corredora aunque al volver a escribir la señal haya quedado una activa (`ranTotal > 0`). Esa activa
  espera al próximo lugar que se suelte, al próximo pedido o a la llamada del programador.
- Quien corre espera la fila de la señal hasta 5 s con la fila de la conexión de la activa tomada. En
  ese rato ningún paso de esa conexión reparte lugares. Quien tiene la señal la suelta en milisegundos;
  solo se notaría con una transacción detenida a mitad de escribirla.
- Con más de 1.000 pendientes en una familia (`SIGNAL_CANDIDATES`), las que van después no entran a la
  lista y no retienen lugar. Se siguen tomando por su turno, como en main.
- En las pruebas del bloque, las dos líneas que siguen a "se suelta el lugar" (`directEnters`
  falso y cero lugares tomados) no esperan a que quien está en la cola directa termine de mirar. Si la
  retención fallara podrían pasar igual; lo que da el rojo es la llamada siguiente, que sí lo ve.
- Codex no revisó ningún commit del PR: no hay hilos que mirar.

#### Lo que se corrió

Sobre 3b23ad4 (el arreglo), con main de47071 dentro. Todo dentro del turno.

- **Las dos reproducciones originales de otro cambio, con el código de main:** pasan las dos, afirmando lo
  que dice el issue. Con el código del PR, sus versiones convertidas pasan.
- **Los diez archivos de prueba de la cola** (`query-jobs`, `query-signal`, `query-slots`,
  `query-slots-person`, `query-slots-isolation`, `query-load`, `query-load-vigilante`,
  `query-load.guard`, `query-jobs-access` y `query-jobs-cache`), con
  `--expect.requireAssertions=true --allowOnly=false --retry=0`: 295 de 295.
- **Las tres roturas del arreglo:** rojas en sus pruebas (arriba).
- **La compuerta, contra main de47071:** verde, con los dos cambios declarados del PR (la cuenta de
  migraciones), y su razón se sostiene: la 0037 suma una al diario. Corrió las 6.081 pruebas del árbol
  sin fallas, y de las 139 pruebas de main contra el código del PR fallan las 2 declaradas.
- **La prueba de carga con la máquina cargada:** 10 de 10 verdes, con 8 procesos de carga propios
  (carga del sistema de 11 a 19 en 12 núcleos), entre 19 y 29 s cada una. El tope de esta revisión
  son 10 corridas, no las 20 del issue. No quedó ningún proceso de carga vivo.
- **Con `deadlock_timeout` de 20 ms y con `serializable` por omisión en todas las sesiones:** en la
  vara, puntos 2 y 3.
- **Las tres pruebas del arreglo de `query-signal.test.ts`, contra Postgres 17:** verdes.
- **Los recorridos `consultas-largas` y `servir-y-refrescar`:** 11 de 11.
- **`pnpm lint`, `pnpm typecheck`, `pnpm build` y `pnpm check:agnostic`:** en verde.
- **Codex:** no revisó ningún commit de otro cambio; hallazgos sin cerrar, 0.
- **Lo que no se corrió:** la carga 20 veces (el tope de la revisión son 10) y los tres casos de la
  carga con `serializable`, que no pasan de su armado.

## Nota (2026-11-26, arreglo)

La revisión dice de las pruebas de la cola con una conexión llena que ninguna compara un plazo con
otro. No era así: quien esperaba en la cola directa usaba la espera máxima de 2 s, que el producto
cuenta con su reloj, y con la máquina cargada «nunca para siempre» caía con `connection_busy`. Desde
el [ADR 0158](0158-el-plazo-de-la-cola-con-una-conexion-llena-solo-ataja-un-cuelgue.md), esa espera,
`until` y el plazo del grupo llevan el mismo tope, que solo ataja un cuelgue.

La revisión encontró dos más que sí medían un tiempo con los 5 s de Vitest: el refresco que
no consigue su candado (`REFRESH_LOCK_WAIT_MS`) y la escritura de la señal con la conexión tomada
(`LOCK_WAIT_MS`). Desde esa revisión miden la espera del candado con su propio reloj, en la base (ADR
0158, «Cambios de la revisión»).
