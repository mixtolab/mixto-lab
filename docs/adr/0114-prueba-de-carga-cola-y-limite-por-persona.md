# 0114. Prueba de carga, cola y límite por persona

Fecha: 2026-11-22. Estado: aceptada, revisada. Tarea 24 de F1 (N3). Lleva revisión
propia: toca `apps/web/src/server/query-run.ts` (el motor) y `packages/platform/src/materialization/`
(el almacén con rol aislado), dos rutas de `docs/plantillas/rutas-sensibles.md`. Lo marcado como
propuesta no estaba pedido.

La tarea pedía: con las personas a la vez de la talla grande (500, `docs/metas-de-tamano.md`), las
consultas entran a una cola con límite por persona y por conexión; una consulta pesada no frena a las
demás; lo que no cabe espera o se rechaza con un mensaje claro y nunca tumba la app; y la prueba corre
sola en cada versión. El issue sumaba, de la revisión, un tope de lectura propio para el
almacén (`MATERIALIZATION_POOL_MAX`) y un máximo por espacio.

## Qué se comprobó antes de construir (las tres pistas, corridas)

1. **La transacción del reparto no fijaba `read committed`: cierta.** Con la base en `repeatable
   read` por defecto, 24 pedidos a la vez a una conexión de tope 2 tomaron 5 lugares. El ADR 0034 lo
   admitía como supuesto. Ahora la transacción lo pide (`SLOT_ISOLATION`), y la prueba pone la base en
   `repeatable read` y exige exactamente 2.
2. **Dos instancias con topes distintos aplican topes distintos: cierta.** Con tope 2 y tope 5,
   quedaron 5 corriendo (gana el más flojo si llega primero). Se arregla en parte (abajo, "Topes
   distintos entre instancias").
3. **El lugar vence por reloj aunque el trabajo siga en la fuente: cierta a medias.** Con `holdMs` 100,
   un segundo pedido toma lugar a los 300 ms. Pero un proceso vivo no llega ahí: el motor corta la
   consulta en su plazo y suelta el lugar recién después de cerrar la sesión. Lo que sí rompe el tope es
   un proceso congelado más allá del plazo, o una fuente que ignora cancelar y cerrar. No se "arregla"
   con un parche: es lo que se supone (abajo, "Qué se supone").

## La promesa

Cada frase tiene una prueba que da rojo si se rompe (abajo, "Cómo se probó").

- **P1.** Nunca más de M consultas corriendo de una conexión, sumando todas las instancias.
- **P2.** Nunca más de N consultas de primer plano corriendo de una persona, sumando todas sus
  conexiones e instancias.
- **P3.** Una persona no ocupa más de Q lugares de la cola de una conexión: no la deja sin cola a las
  demás.
- **P4.** Una consulta pesada no frena a las demás, también en la misma conexión: (a) en la cola de una
  conexión, el siguiente que recibe lugar es el que lleva menos lugares de su persona en esa conexión,
  y si empatan, el que llegó primero; (b) en una conexión de tope 3 o más, una persona ocupa a lo más el
  tope menos 1: siempre queda un lugar para otra. Otras conexiones nunca se ven afectadas, y la cola de
  consultas largas se toma por turnos entre personas, no por llegada.
- **P5.** Lo que no cabe espera hasta su plazo o se rechaza con `rate_limited` y `details.reason`
  (`connection_busy`, `person_busy`, `person_jobs_limit`) y un mensaje claro (es y en). Un candado de la
  base que no se soltó a tiempo se reintenta dentro del plazo y nunca le llega a la persona como otro
  error.
- **P6.** La app no se cae: bajo las 500 personas, las conexiones a Postgres de cada instancia no pasan
  de su pool y ningún proceso muere ni deja una excepción sin atender.
- **P7.** Un proceso muerto (`kill -9`) no deja lugares para siempre.
- **P8.** Los trabajos de segundo plano (refrescos de lo vencido y precalentado) nunca ocupan más de la
  mitad de los lugares de una conexión, redondeada hacia abajo (con tope 1, ver abajo). Ninguno de los
  dos lados queda sin correr para siempre.
- **P9.** Almacén: ningún espacio toma más de X de las conexiones de lectura de una instancia; lo que no
  cabe espera y vence como `unavailable`.

P2 y P3 cuentan solo lo de **primer plano**. Lo de segundo plano queda bajo P8 y bajo el tope de la
cola de la tarea 31 (`QUERY_QUEUE_MAX` refrescos por conexión): los refrescos y el precalentado no
cuentan para `QUERY_JOBS_PER_PERSON`, así quien mira muchos datasets vencidos no se queda sin poder
pedir su propia consulta larga. "Segundo plano" es un solo predicado, `isBackgroundRun`, el mismo que ya
decidía que una lectura grande corra sin confirmar (`unattended`).

## Decisión

### Dónde se cuenta el límite por persona

En la base, bajo un candado, nunca con un conteo leído antes de escribir.

- `query_slot` gana `user_id` (obligatorio), `background`, y los topes con que se tomó el lugar
  (`max_concurrent`, `max_per_person`). Nace `query_person_lock`, una fila por persona, con `user_id`
  como llave y borrado en cascada.
- **El candado de la persona no es la fila de `user`**: esa la escriben el perfil, la entrada por OIDC
  y las sesiones, y atar el reparto a esas transacciones es el problema que otro cambio encontró con la
  fila de la conexión. Es una tabla propia, creada la primera vez que la persona pide un lugar
  (`insert … on conflict do nothing` y se vuelve a leer: si dos la crean a la vez, el segundo espera la
  confirmación del primero y no hace nada).
- Cada paso del reparto es **una transacción en `read committed`**: `lock_timeout` local → `for no key
  update` de la fila de la persona → `for no key update` de la fila de la conexión → limpia lo vencido
  de la conexión → cuenta → escribe. **El orden persona → conexión es el mismo en todos los caminos**
  (el reparto, el tope de consultas largas): es lo que evita el interbloqueo entre dos personas y dos
  conexiones. Quien cuenta algo de la persona y escribe según lo contado pasa por `inPersonLock`.
- El conteo de lo que la persona tiene corriendo cruza conexiones y filtra `expires_at >= now()`: un
  lugar vencido de un proceso que murió en otra conexión no cuenta, aunque el paso solo limpie lo de la
  suya.
- Sin candados de asesoría (`pg_advisory_*`): sigue valiendo lo del ADR 0034 y el ADR 0067.

### Quién recibe el lugar que se libera

El paso elige al siguiente con una función de las filas, así todos los pasos eligen al mismo. Entre los
que **pueden** tomarlo (la conexión tiene lugar; su persona no está en su tope ni ocupa ya el tope menos
1 de la conexión; si es de segundo plano, la conexión no le dio ya su mitad), el que lleva menos lugares
de su persona en esta conexión; si empatan, el que llegó primero. Quien no puede tomarlo no frena a los
que esperan detrás: la entrada rápida de antes ("hay lugar y la cola está vacía") deja de valer, porque
un turno en espera cuya persona está en su tope frenaría a todos.

**Lo que cuesta la reserva** (tope 3 o más → una persona ocupa a lo más el tope menos 1): con tope 4,
quien trabaja solo tiene 3 a la vez y no 4. Con tope 1 o 2 no hay reserva y una persona puede ocupar la
conexión entera: una conexión que se configura así lo acepta. Quien necesite que una persona use todos
los lugares sube el tope de la conexión.

### La cola de consultas largas

Las consultas largas piden su lugar sin esperar (`wait: false`) y vuelven a la cola si no hay. Para que
no queden sin correr para siempre frente a quienes esperan en la cola directa:

- **Su turno es el de cuando se pidieron** (`arrivedAt`), no el de cada vez que vuelven a mirar: una
  consulta larga que lleva más tiempo pidiendo que cualquiera de las que esperan pasa delante de ellas.
- **El orden en que se toman** (`claim`) es por turnos entre personas: primero el trabajo más viejo de
  cada persona, después el segundo de cada una; dentro de un turno, primero a quien hace más que no se
  le toma uno (por su última toma, `claimed_at`: ver "Cambios de la revisión"). El turno se cuenta entre lo que está por tomarse, así que
  sin lo segundo, un trabajo corto de quien tiene muchos volvería a ser el primero apenas termina. Lo que
  pidió una persona sigue yendo antes que los refrescos (ADR 0111).
- **Un tope de consultas largas de primer plano por persona** (`QUERY_JOBS_PER_PERSON`), contado en la
  misma transacción que el `insert`, bajo el candado de la persona: en el borde no se pasa. Pasado el
  tope, `person_jobs_limit` al pedirla.
- **Tomar el lugar y anotarlo en la consulta son una sola transacción** (punto 1): `acquireSlot`
  recibe `onTaken(tx, slotId)`, que corre dentro de la transacción que toma el lugar. Si el proceso muere
  entre las dos cosas, no queda un lugar sin dueño.
- Una consulta cuyo `slot_id` apunta a una fila que ya no existe (por ejemplo, tras la migración) no
  sigue sin lugar: vuelve a pedir uno y, si no hay, espera.

### Segundo plano: la regla y el caso del tope 1

El segundo plano ocupa a lo más `max(1, ⌊tope/2⌋)` lugares de la conexión. **Con tope 1 la mitad es cero
y el segundo plano nunca correría**: se le deja el único lugar, pero detrás de quien llegó antes. Costo:
quien llega a una conexión de tope 1 mientras un refresco corre espera a que termine (a lo más el plazo
de ese refresco). Ni el segundo plano ni el primero quedan sin correr para siempre: los dos entran por el
orden de llegada, y el segundo plano nunca ocupa más de su parte. Que un refresco no lleve a nadie por
delante lo cuida el reparto de la cola por turnos (arriba).

### Topes distintos entre instancias (pista 2)

Cada fila guarda **el tope propio de la instancia que la tomó, no el que aplicó**. Quien pide un lugar
aplica el menor entre el suyo y los de las filas vivas de la conexión (y, por persona, de sus filas). Si
guardara el mínimo ya aplicado, un valor bajo se heredaría mientras hubiera una fila viva y subir la
configuración no surtiría efecto nunca. La instancia que ve un tope distinto lo anota
(`query.slots.policy_mismatch`, a lo más una vez por minuto por conexión y proceso).

**Qué se supone:** todas las instancias tienen la misma configuración de concurrencia. **Qué pasa si no:**
vale el tope más estricto de los lugares en uso; pero si la instancia más estricta no tiene ningún lugar
tomado en ese momento, la más floja no se entera de que existe, y la fuente puede ver hasta el tope más
flojo. No se pierde ni se corrompe nada; deja de valer "nunca más de N". La guía de instalación lo dice.

### Qué se supone con los lugares (pista 3)

El lugar vence solo (`expires_at`) para que un proceso muerto no lo deje tomado para siempre. Se supone
que el proceso que lo tiene o lo suelta o muere (en cuyo caso su conexión a la fuente también), y que la
fuente obedece a cancelar y a cerrar la sesión. **Si no pasa** (un proceso congelado más allá del plazo
de la consulta; una fuente que ignora cancelar y cerrar), la fuente puede ver más lecturas que el tope
mientras dura. No se pierde ni se corrompe nada en la app. Lo que se prueba: el motor corta la consulta
en su plazo, y un `kill -9` deja los lugares hasta que vencen, momento en que otro entra.

### El almacén: tope propio y tope por espacio

`MATERIALIZATION_POOL_MAX` (si falta, `DATABASE_POOL_MAX`: nada cambia) y
`MATERIALIZATION_POOL_MAX_PER_SPACE` (si falta, la mitad hacia arriba, mínimo 1; mayor que el total no es
un error, manda el total). En `reader-pool.ts`, un espacio que llegó a su tope **espera aunque haya lugares
libres**, y el tope vale en los cuatro caminos: reutilizar una conexión en reposo, abrir una nueva,
desalojar la de otro espacio y el relevo al soltarse una (`takeNextWaiter` salta a quien está en su tope;
sin nadie elegible la conexión queda en reposo). Entre los elegibles, primero el del espacio con menos
conexiones tomadas, después el del rol con menos. Cada rol se pide siempre con el mismo espacio; sin
espacio, el rol es su propio espacio. Sin tope por espacio (el almacén armado sin la opción) nada
cambia: quien arma el almacén de la app le pone el de la configuración.

### Configuración

`QUERY_MAX_PER_PERSON` (6), `QUERY_QUEUE_PER_PERSON` (8), `QUERY_JOBS_PER_PERSON` (20),
`MATERIALIZATION_POOL_MAX`, `MATERIALIZATION_POOL_MAX_PER_SPACE`. Se leen y se validan en un solo lugar
(`packages/core/src/concurrency-limits.ts`); un valor raro (0, negativo, no número) detiene el arranque
con la variable a la vista. Un tope por persona mayor que el total no es un error: manda el menor.
Se declaran en `packages/core/src/config.ts`, con las demás, y `concurrencyLimitsOf` (en
`concurrency-limits.ts`) deriva los dos valores que dependen de otra variable: el tope del almacén,
sin valor, es `DATABASE_POOL_MAX`, y el de un espacio, la mitad hacia arriba. No son secretas, y el
inventario de llaves las nombra con las demás (`docs/seguridad/inventario-de-llaves.md`).

### La migración 0034

Vacía `query_slot` (son préstamos con vencimiento), deja en nulo el `slot_id` de las consultas largas
abiertas, agrega las columnas y la tabla (también `query_job.claimed_at`, de la revisión), y los
índices nuevos. **Actualizar exige detener antes
todas las instancias viejas**, como en otro cambio; no hay convivencia. La migración toma `query_slot`
entera al empezar (`lock table … access exclusive`) y la suelta al confirmar: una instancia vieja que
insertara un lugar entre vaciarla y agregarle la columna obligatoria haría fallar la migración entera;
ahora esa inserción espera, y al confirmarse falla por la columna nueva. **Qué pasa con una instancia
vieja que siga viva después de actualizar:** su código no se puede cambiar desde aquí, y no sabe de la
persona, así que no puede tomar lugares: una consulta directa suya sale como `internal` (500), no como
un error claro, y una consulta larga que tome queda interrumpida. No se pierde ni se corrompe nada; lo
que evita el problema es detenerlas todas antes, como dice la guía, y la guía trae cómo comprobar que
no queda ninguna. Las consultas largas abiertas se recuperan después por el reclamo (ADR 0075). La prueba parte de una base escrita como
la escribe main, con lugares vigentes y consultas que los apuntan, y la aplica dos veces.

## La prueba de carga

- **Cuántas personas:** `SIZE_TARGETS.large.concurrentUsers` (500), leído de `size-targets.ts` (una
  prueba de guarda falla si el archivo lo escribe a mano).
- **Con qué:** tres procesos de Node de verdad (instancias, `e2e/carga/instance.ts`, con `tsx` que ya
  está en la raíz), cada uno con su pool de 6 conexiones, el motor real (`runQuery`, `submitQueryJob`,
  `runQueryJobs`) y la base de verdad. Una fuente de mentira retiene en una compuerta las consultas cuyo
  texto termina en `limit 7`, `8` o `9` hasta que la prueba la abre, **después de ver el hecho que
  espera**. Los vigilantes son disparadores sobre `query_slot` que anotan el pico por conexión, por
  persona y por persona en cada conexión, contando solo lugares vigentes.
- **La forma:** 500 personas, 40 sobre una conexión pesada (4 corren, 16 esperan, 20 se rechazan), 438
  repartidas en 24 conexiones comunes, una persona con 12 consultas pesadas en 4 conexiones (su tope:
  6 a la vez) y otra que pide en una de ellas, y 20 personas con consultas largas (una pide 100, las otras
  19 una cada una, después). Aparte: 500 personas sobre una sola conexión, y un `kill -9` a una instancia
  con sus lugares tomados.
- **Qué se afirma, sin comparar tiempos:** picos ≤ M por conexión, ≤ N por persona y ≤ M−1 de una persona
  en una conexión, y que cada tope se alcanzó (el vigilante no estaba ciego); todo pedido terminó bien o
  con `rate_limited` y su razón, y nada más; las 438 personas de las conexiones comunes terminaron con
  la pesada retenida; las 19 consultas largas entraron entre las primeras 20 tomas aunque pidieron
  detrás de las 20 de la persona con 100; las conexiones a la base no pasaron de los pools; ninguna
  instancia tuvo una excepción sin atender y todas salieron con código 0; tras el `kill -9`, los lugares
  siguen hasta que vencen y entonces otra instancia entra.
- **Cuánto tarda:** unos 4 s la primera, 3 s la de una sola conexión y 1 s la del `kill -9`, en un Mac
  de 12 núcleos con la máquina sin otra carga. Los plazos de la prueba son guardas contra un cuelgue
  (5 minutos), no medidas.
- **Los candados esperados de más (punto 2):** con 500 personas sobre una sola conexión, el reparto
  esperó un candado más que su tramo de 250 ms **0 veces** en las corridas hechas: cada paso mantiene el
  candado milisegundos. La cuenta (`slotCounters.contended`) queda en la prueba y en su salida.
- **Corre sola en cada versión:** es un archivo de `pnpm test` en `apps/web`: lo corre el trabajo `test`
  de `ci.yml` y el control local sin sumar pasos, y sin depender de cuánto tarda la máquina. Una prueba
  del repo (`query-load.guard.test.ts`) falla si el archivo falta, se salta o se aísla, si no cuenta con
  la talla grande de `size-targets.ts`, si sus instancias dejan de ser procesos o si `ci.yml` deja de
  correr todas las pruebas. Si falta Postgres, la prueba falla.
- Las instancias salen solas si la prueba muere (el canal de entrada se cierra) y la prueba las mata por
  grupo de procesos en `afterAll`, también cuando falla.

## Otro cambio: revisión de las transacciones sobre la fila de la conexión (punto 3)

Las que la cambian o la toman en `apps/web` son cortas: `connections.ts` (editar la conexión y sus
secretos, marcarla en borrado, y el borrado final con `for update`, que antes quita lo del almacén _fuera_
de la transacción) y `cache-settings.ts` (cambiar su política de caché). En `packages/platform` ninguna
toca la fila de la conexión: el almacén toma su propia tabla de candados (`locks`, ADR 0069). No se
encontró ninguna transacción larga. Una edición lenta sigue frenando un tramo al reparto (250 ms) y este
reintenta: no es un error.

## Qué cambia en los tests de main

Las pruebas de main que llaman a `acquireSlot` ahora pasan la persona (`userId`, obligatoria): ver el PR
por archivo y razón. Ninguna se aflojó.

## Para las tareas que siguen

- **El plazo de la consulta y el tope de la fuente** siguen siendo lo que se supone arriba. Una fuente
  que ignore cancelar y cerrar necesita su propia salvaguarda en el conector (tarea 21 mide con la vara).
- **Tope por espacio de las consultas largas** (el ADR 0034 decía "por persona y por espacio"): no se
  hizo. El tope por persona y por conexión ya acota lo que un espacio puede pedir; un tope por espacio es
  un issue aparte si se necesita.
- **`.env.example`** necesita las cinco variables nuevas (el orquestador lo pone: las sesiones no pueden
  escribir ese archivo).

## Cambios de la revisión

Revisó Fable 5.2, esfuerzo alto, sobre la punta `d87fc70` de otro cambio. Dos graves arreglados, cada uno
con una prueba que falla sin su arreglo, y uno de diseño que no se arregló y vuelve al orquestador.

### Grave, de la fase: una consulta larga sin lugar frenaba a las de las demás conexiones

`claim` ordenaba cada turno por "a quién hace más que no se le toma una", medido con `started_at`. Esa
hora se fija en la primera toma y no cambia. Una consulta que se tomaba, no encontraba lugar en su
conexión y volvía a la cola conservaba para siempre el primer puesto de su turno. Cada llamada de
tareas toma una sola consulta entera (`WHOLE_RUNS_PER_TICK`), y entre una llamada y la siguiente pasa
más que la espera de la que no encontró lugar (3 s contra un minuto): cada llamada tomaba la misma, y
las consultas largas de las demás personas, en conexiones libres, no se tomaban hasta que esa
consulta consiguiera lugar o venciera (`QUERY_JOB_TIMEOUT_SECONDS` desde que se pidió, 900 s de
fábrica), y sin fin si seguían llegando otras a la conexión llena. Rompía la promesa 4 ("las otras conexiones siguen corriendo"). En main no pasaba:
ordenaba por `run_after`, y la que volvía a la cola se iba atrás.

Arreglo: `query_job.claimed_at`, la última vez que una llamada tomó la consulta, haya encontrado lugar
o no. El turno se ordena por la última toma de la persona: quien tuvo su intento pasa al final. Se mira
solo lo de la misma familia (consultas enteras, o fuentes que lanzan trabajos): un trabajo lanzado en
la fuente se toma en cada llamada mientras corre, y eso no le quita el turno a las consultas enteras de
su persona. La columna y su índice (`query_job_user_claimed_idx`, en lugar de
`query_job_user_started_idx`) van en la migración 0034, corregida en su lugar porque no estaba en main.

### Grave, de mantenimiento: una toma dejaba sin trabajo a la que corría a la vez

Para elegir por turnos, `claim` leía hasta `max(4·límite, límite+20)` candidatos, les ponía candado a
todos y se quedaba con `límite`. Otra llamada a la vez (otra instancia, o la que parte al pedirse una
consulta en modo servidor) los saltaba todos y no tomaba nada, aunque hubiera trabajo: esa consulta
esperaba a la llamada siguiente. En main el candado iba solo sobre lo que se tomaba. Arreglo: el
candado se pone de a tandas, en el orden de los turnos, de tantas filas como falten.

### Grave, de la fase, sin arreglar: la cola de consultas largas con una conexión llena (es de diseño)

**Nota del 27-dic-2026:** ya está arreglado, en el
[ADR 0118](0118-el-turno-de-la-consulta-larga-en-la-cola-de-su-conexion.md). Lo que sigue describe cómo
era entonces.

Dos frases de la promesa no se sostienen en la cola de consultas largas cuando una conexión está llena:
"una consulta pesada no frena a las demás" (promesa 4) y "nunca se queda sin correr para siempre"
(promesa 8). Las tres caras vienen de main (ADR 0034 y ADR 0111); este PR las redujo, no las cerró.
No pierden datos ni abren un acceso. No se parcharon: arreglarlas cambia decisiones anteriores.

1. **Quien espera en la cola directa no ve a la consulta larga** (`query-slots.ts:443` y `:498`). La
   consulta larga pide su lugar sin esperar y no deja nada escrito en la cola de la conexión. Su hora
   de llegada (`arrivedAt`) solo vale en el instante en que mira. Quien espera en la cola directa mira
   cada 25 a 250 ms; la consulta larga, cada 3 s como mínimo y en la práctica en cada llamada de
   tareas. Cuando se suelta un lugar, lo toma quien espera, aunque la consulta larga haya llegado
   antes: solo entra si mira justo en ese hueco. Los refrescos y el precalentado de la cola van por el
   mismo camino. La prueba que lo cuidaba (`query-slots-person.test.ts:470`) pasa porque deja dormido
   a mano a quien espera. Reproducción, corrida: seis personas que llegan después entran una tras otra,
   y la consulta larga, diez minutos más vieja, mira doce veces (siempre con el lugar ya tomado) y no
   entra. Lo que prueba es que el orden depende de quién mira primero, no que nunca entre: si la cola
   directa se vacía cuando mira, entra.
2. **Un refresco no se toma mientras haya una consulta larga sin lugar** (`query-jobs.ts:1063`). Las
   consultas que pidió una persona van siempre antes que los refrescos (ADR 0111), y cada llamada toma
   una sola consulta entera. Con una consulta larga de primer plano sin lugar, que se puede tomar en
   cada llamada, los refrescos de todas las conexiones esperan hasta que esa consulta consiga lugar o
   venza (`QUERY_JOB_TIMEOUT_SECONDS` desde que se pidió, 900 s de fábrica, `query-jobs.ts:1348`); sin
   fin solo si siguen llegando otras. Reproducción, corrida: en ocho llamadas seguidas el refresco de
   otra conexión, libre, no se tomó ninguna vez (la reproducción adelanta la espera de la cola, no el
   plazo de la consulta, así que no llega a ese vencimiento).
3. **Un intento sin lugar gasta la llamada.** Con K consultas largas sin lugar, la de otra conexión
   espera hasta K llamadas (una por minuto). Con el arreglo de arriba ya no es para siempre: quien tuvo
   su intento pasa al final. Sale de leer el código; la prueba del primer grave lo muestra con K = 1.

Las dos reproducciones afirman lo que hoy pasa (por eso pasan) y no se fusionan; van enteras en el PR
de la revisión.

Propuesta, para que decida el orquestador:

- **Para 2 y 3:** que un intento sin lugar no cuente como la consulta entera de la llamada. La llamada
  sigue con el candidato siguiente, en el orden de los turnos, hasta que una corra o se acabe su tope
  de trabajos (`JOBS_PER_TICK`), y los refrescos tienen su propio intento cuando ninguna de primer
  plano pudo correr. Cambia "una consulta entera por llamada" del ADR 0034.
- **Para 1**, una de dos:
  - que el turno de la consulta larga quede escrito en la cola (una fila con su hora de llegada, que
    renueva mientras siga pendiente): los que esperan la ven y le ceden el lugar. Costo: el lugar queda
    vacío hasta que la consulta larga vuelve a mirar, hasta un minuto si solo la despierta la llamada
    de tareas;
  - o que la consulta larga espere su lugar dentro de la llamada que la tomó, como una más de la cola
    directa y con su hora de llegada. Costo: esa llamada queda ocupada mientras espera, y contradice
    "no se espera dentro de la llamada" del ADR 0034.

### Cambia una prueba que ya estaba en main

`packages/db/src/migration-0033.test.ts` compara la fila entera de `query_job` después de aplicar todas
las migraciones. La 0034 le suma `claimed_at`: la columna se saca de esa comparación y se comprueba
aparte que queda vacía en una fila que ya estaba. No se aflojó nada más.

### La migración 0034 cambió en su lugar

No estaba en main. Una base que ya aplicó la versión anterior de la 0034 (la de una copia de trabajo o
la de los recorridos) hay que crearla de nuevo: la huella no coincide.

### Lo que se comprobó

- Las pruebas de main sobre el código del PR: fallan 32, las que el PR declara (20 de
  `query-slots.test.ts`, 8 de `query-jobs.test.ts`, 2 de `query-cache.test.ts`, 2 de `schema.test.ts`),
  y a cada una solo le falta la persona o el número de migraciones. Ningún plazo ni comprobación cambió.
  La lista entera está en el PR de la revisión.
- La prueba de carga, 20 veces seguidas con la máquina cargada (carga del sistema de 22 a 32 en 12
  núcleos, más 8 procesos de carga propios), sobre la punta del PR: 20 de 20. Y otra vez sobre los
  arreglos (carga de 2 a 51 al empezar cada corrida, casi todas entre 13 y 25, más los mismos 8
  procesos): 20 de 20, entre 13 y 21 s cada una.
- Las 500 personas están a la vez: 591 pedidos en curso a la vez de 481 personas en la primera prueba
  (las 19 de consultas largas piden después, a propósito) y 500 de 500 en la segunda. La prueba lo
  anota pero no lo afirma (menor 3).
- El reloj: todo vencimiento se escribe y se compara con `now()` de la base.
- Una instancia vieja contra la base migrada: el reparto de main falla con la restricción de
  `query_slot.user_id`. No es un error de la app, así que sale como `internal` (500). Nada queda
  corrupto (menor 1).
- Defensas rotas a propósito contra las pruebas de cada pieza: 29 del PR, 28 con rojo; sobrevivió una
  (menor 5). Y las 3 de los arreglos, todas con rojo.
- Defensas rotas a propósito contra la prueba de carga, ya con los arreglos: seis, las seis con rojo
  (la fila de la persona sin candado, sin tope por persona, la cola larga sin turnos, la conexión que
  deja pasar uno más, sin tope de consultas largas por persona, y un lugar que no vence).
- Las suites de los paquetes tocados, con los arreglos: `@mixto/web`, 111 archivos y 1.684 pruebas en
  verde, 1 saltada (no es de esta tarea), dentro del turno; `@mixto/db`, 229 de 229 con la máquina
  sin carga (con carga falló `test-gate.test.ts`, menor 13); `@mixto/core`, 642 de 642; y las dos del pool del almacén, 26 de 26.
  `pnpm lint`, `typecheck` de `db` y `web`, `check:agnostic` y la deriva de migraciones, en verde.
- Valores raros en los cinco topes: 0, negativos, letras, decimales, `Infinity` y lo que pasa del
  máximo se rechazan. `1e2` y `0x10` entran como 100 y 16, igual que en las demás variables.

### Menores, para un issue de mantenimiento

Dice de cada uno si se corrió o si sale de leer el código.

1. **Arreglado (antes de entrar a main).** `docs/instalacion.md` y "La migración 0034" de este ADR
   decían que una instancia vieja "fallaría con un error claro". Sale un `internal` (500) en las
   consultas directas (corrido) y las largas que tome quedarían interrumpidas (de lectura). Es el
   código viejo y no se puede cambiar: los dos textos dicen ahora lo que pasa de verdad y que lo que
   lo evita es detenerlas todas antes.
2. **Arreglado (antes de entrar a main).** `0034_query_person_limits.sql` vaciaba `query_slot` y
   después agregaba una columna obligatoria: una instancia vieja que insertara entre las dos
   sentencias hacía fallar la migración entera. Ahora la migración toma la tabla al empezar
   (`lock table … access exclusive`), y una prueba provoca la inserción en medio (rojo sin el candado).
3. `e2e/carga/instance.ts:96` anota `inFlightPeak` y `query-load.test.ts` no lo afirma; su título dice
   500 a la vez cuando son 481 y 19. Corrido.
4. La prueba de carga no tiene segundo plano (promesa 8) ni lecturas del almacén (promesa 9). De
   lectura.
5. `reader-pool.ts:186`: dejar que el tope por espacio sea 0 no da rojo. Lo cubren `postgres.ts` y
   `concurrency-limits.ts`. Corrido.
6. `query-slots.ts:461`: el reparto ordena también el segundo plano por los lugares de primer plano de
   su persona. Un refresco de quien tiene una consulta corriendo en la conexión va detrás de quien
   espera sin ninguna, aunque haya llegado antes. Corrido.
7. `query-slots.ts:406`: con topes por persona distintos entre instancias, un turno en espera puede
   verse libre desde una y bloqueado desde la otra, y la cola de esa conexión se detiene hasta que ese
   turno vence. De lectura.
8. `query-slots.ts:410`: la reserva del tope menos 1 no cuenta el segundo plano de la misma persona.
   Con tope 3, dos consultas suyas y un refresco suyo ocupan la conexión entera. Corrido.
9. `query-slots.ts:138`: `slotExists` no mira si el lugar ya venció. Corrido.
10. `query-jobs.ts:1348`: una consulta larga sin lugar se da por vencida comparando el reloj de la app
    con una hora de la base. Viene de main. De lectura.
11. El costo del orden por turnos sigue sin medirse, y ahora la subconsulta junta la conexión
    (`query-jobs.ts:1034`).
12. Los cinco puntos de "Queda abierto" del PR son menores: el tope de consultas largas por espacio
    que pedía el ADR 0034 (la promesa aprobada no lo incluye; hoy lo acotan el tope por persona y el de
    la conexión); las dos mediciones del ADR 0034; el costo del orden por turnos (el 11); pasar las
    cinco variables a `config.ts` con sus líneas de `.env.example` cuando entre otro cambio; y la fuente
    que ignora cancelar y cerrar, que es lo que el ADR supone y dice, y va con la tarea 21.
13. `packages/db/src/test-gate.test.ts` falló dos veces de seis con la máquina cargada, en dos
    pruebas distintas, y pasó con la máquina sin carga. No es de esta tarea: es lo de otros cambios.
14. `e2e/carga/world.ts`: los vigilantes (`zz_peak_*`) no se limpian entre una prueba y la siguiente.
    Cuando la primera prueba de carga falla por un tope, las otras dos fallan a los pocos milisegundos
    con el mismo mensaje, aunque no hayan hecho nada. Corrido.
15. Roturas que dan rojo recién al vencer el plazo de la prueba, y no por una afirmación:
    `query-load.test.ts`, si un lugar no venciera nunca (5 minutos); en `query-slots-person.test.ts` y
    `query-jobs.test.ts`, el siguiente por llegada, sin tope de cola por persona y el segundo plano de
    la cola como primer plano (5 s); y en `reader-pool-space.test.ts`, las dos del tope por espacio
    (30 a 35 s). Corrido.
