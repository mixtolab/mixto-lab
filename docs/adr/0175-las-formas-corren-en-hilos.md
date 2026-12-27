# 0175. Las formas corren en hilos aparte

Fecha: 2026-11-26. Estado: aceptada, revisada. Arreglo, grave de mantenimiento que
encontró la revisión de la tarea 6 (ADR 0160, «Cambios de la revisión»). Lo marcado como propuesta
no lo pedía el issue.

## Contexto

Una forma que `validatePage` acepta, con los topes de fábrica (100.000 filas, menos de 50 MiB),
dejaba al proceso entre 3,8 y 4,8 s sin atender a nadie: ni otro pedido ni un temporizador. Tres
formas seguidas llegaron a 9,4 s. Devolver el turno entre formas no lo arregla, porque dentro de
una forma no se atiende nada. Un tope de filas propio de la forma sería un parche: con los topes
de fábrica ya se llega a casi 4 s.

## Qué se decidió

**1. La forma corre fuera del hilo del proceso.** `runShapedQuery` manda el resultado del dataset
y las formas a un hilo (`worker_threads`) y recibe una parte por forma. El motor (`shapeResult`)
no cambia de lugar ni de contrato: es puro y corre igual dentro del hilo
(`apps/web/src/server/shape-worker.ts`). Las filas se copian al hilo una vez por pedido (todas las
formas de un dataset salen de una sola copia).

**2. Un grupo fijo** (`worker-pool.ts`, genérico; `shape-runner.ts`, el de formas):

| Qué                                     | Valor                                                                              | Quién lo corta                                                                     |
| --------------------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Hilos vivos a lo más                    | Los de la talla (`SHAPE_WORKERS`): 1 en la chica, 2 en las otras                   | Los pedidos que sobran esperan; el hilo que se está terminando cuenta hasta salir  |
| Memoria de cada hilo                    | La de la talla (`SHAPE_WORKER_MEMORY_MB`): 384 MiB en la chica, 1.024 en las otras | V8 termina el hilo (`resourceLimits`), ver «Supuestos»                             |
| Pedidos nuevos esperando, una persona   | 50 (`SHAPE_QUEUE_PER_PERSON`)                                                      | El pedido nuevo de esa persona falla en seguida (`shape_person_queue_full`)        |
| Pedidos nuevos esperando, todos         | 100 (`SHAPE_QUEUE_MAX`)                                                            | El pedido nuevo falla en seguida con `rate_limited` (`shape_queue_full`)           |
| Espera de un pedido por su primer turno | 15 s (`SHAPE_WAIT_MS`)                                                             | Su señal, o el plazo: falla con `rate_limited` (`shape_queue_timeout`)             |
| Tramo antes de devolver el hilo         | 1 s (`SHAPE_SLICE_MS`)                                                             | Solo si alguien espera: el hilo vuelve después de la forma que está haciendo       |
| Lo que dura un pedido entero            | 60 s (`SHAPE_DEADLINE_MS`)                                                         | Las formas que faltan salen con `shape_too_heavy` y `skipped: true`                |
| Lo que tarda una forma                  | 30 s (`SHAPE_STEP_MS`)                                                             | El grupo termina el hilo; cada forma entregada reinicia el plazo                   |
| Hilos que un pedido puede perder        | 3                                                                                  | Pasado eso, las formas que faltan salen con error, sin correr                      |
| Filas de los pedidos en curso           | Las de la talla (`SHAPE_ROWS_MB`): 96 MiB en la chica, 768 en las otras            | El pedido que no cabe falla en seguida con `rate_limited` (cuarta ronda, al final) |

Los valores son propuesta. Los dos primeros y el último son configuración de la instalación, con un
valor de fábrica por talla (tercera y cuarta ronda, al final); los demás van como constantes exportadas (la segunda
ronda dice de dónde sale cada uno de los nuevos). Un hilo que termina, por plazo, por
memoria, por cancelación o por una falla, no se reutiliza: el siguiente trabajo arranca uno limpio.
Un hilo libre que cae sale del grupo.

**3. Qué ve quien pide.**

- Una forma que se pasa de memoria o de tiempo sale como **su** resultado con error
  (`validation_failed`, `details.reason = "shape_too_heavy"`, `limit` `memory` o `time`, `max`).
  Las demás formas del pedido salen bien: corren en un hilo nuevo. Con 3 hilos perdidos en un
  pedido, las que faltan salen con el mismo error y `skipped: true`, sin correr (un pedido de
  2.200 formas pesadas no arranca 2.200 hilos).
- Quien pide deja de esperar (su señal): el hilo se termina en el acto, no se queda calculando, y
  el pedido falla con `cancelled`.
- Pasado el plazo total del pedido, las formas que faltan salen con `shape_too_heavy`
  (`limit: "time"`, `max` el plazo, `skipped: true`) y las que ya salieron se quedan.
- Un error del motor que es del pedido entero (una zona o un idioma del espacio que no existen)
  llega con su código y su razón (`invalid_timezone`, `invalid_locale`), como cuando la forma
  corría en el hilo del proceso.
- Un error de forma (`shape_not_applicable`) cruza el hilo sin su clase (no sobrevive a la copia) y
  la entrada lo vuelve a armar igual: mismo código, mensaje y detalles.
- El hilo no arranca, o cae por algo que no es memoria ni tiempo: el pedido falla con `internal`
  (`shape_worker_failed`). Nunca se entrega un número a medias.

**4. Dónde queda el archivo del hilo.** `new Worker(new URL("./shape-worker.ts", import.meta.url))`,
escrito tal cual: Next (Turbopack) arma el hilo con todo lo que importa, también en la salida
`standalone`. Se comprobó dos veces, y las dos con el grupo de verdad:

- Con una app mínima aparte del repo: `next build` con `output: "standalone"`, `node server.js` y
  `next dev` respondieron desde el hilo, con `resourceLimits`.
- Con la app: una ruta de prueba temporal (no queda en el repo) llamaba a `shapeRunner().run(...)`;
  `pnpm --filter @mixto/web build` dejó `chunks/[worker thread]-…shape-worker…` en
  `.next/standalone/apps/web/.next/server`, y `node .next/standalone/apps/web/server.js` con las
  variables de los recorridos (modo servidor) respondió `[["A","4.50"],["B","2.25"]]`, calculado en el
  hilo.

Hoy ninguna ruta importa el grupo, así que `next build` no arma el hilo hasta la tarea 8: **esa
tarea repite la comprobación** (ver abajo). No hay paso de construcción nuevo, ni variable, ni
cambio en la imagen. Por eso el grupo recibe una función que arranca el hilo (`spawn`) y no una
ruta: Next tiene que ver el `new Worker(new URL(…))` escrito tal cual.

**5. Plataformas sin hilos.** En modo serverless la función es el mismo proceso de Node: los hilos
se crean ahí. Si una plataforma no los deja, `new Worker` falla, ninguna forma se calcula y el
pedido falla con `internal`. **No se vuelve al hilo del proceso:** dejaría de atender a todos el
tiempo que dure la forma, que es justo el defecto. No se pierde ni se corrompe nada (las formas no
escriben). La guía de serverless lo dice.

**6. El costo por fila del motor** (aparte de los hilos):

- _El filtro por día_ compara el instante contra los bordes del día en lugar de preguntarle el día
  a la zona. Ninguna zona se aparta un día entero del tiempo universal: un instante a más de un día
  antes del comienzo del día pedido, en UTC, cae en un día anterior; a más de dos después, en uno
  posterior. Solo los de en medio piden el día exacto (con la memoria por segundo que ya había).
  Así vale en cualquier zona, con horario de verano o con un día saltado, y no supone que los
  bordes de un día en la zona formen un intervalo. Los bordes se calculan una vez por filtro y el
  último instante leído se recuerda, porque varios filtros miran la misma fila.
- _La división de `share` y `ratio`_ no usa enteros grandes cuando el numerador y el denominador,
  con la misma escala, caben exactos en un número: una sola división de números es el cociente
  redondeado una sola vez, el mismo valor que daba antes (la prueba lo compara con el cálculo largo
  en 20.000 pares). Si no caben, sigue el camino de antes.
- Una zona que no existe sigue siendo una falla interna: se revisa al armar el filtro, no al llegar
  a un instante cercano.

## Medido

Todo en el segundo Mac de pruebas (M1 Pro), Node 24.22.3, zona `Etc/GMT+3`, 100.000 filas y 8 columnas
(8,8 MiB en JSON), salvo donde dice otra cosa.

**El peor caso del ADR 0160** (50 filtros por día, un grupo por fila, 50 conteos distintos y 50
participaciones, orden por tres campos). Mediana y máxima de 5 corridas, en ms, en el hilo del
proceso (`pnpm exec tsx packages/query/src/measure/shape-measure.ts Etc/GMT+3`):

| Caso                           | Antes (commit `2b3db2d5`) | Ahora         |
| ------------------------------ | ------------------------- | ------------- |
| Peor caso                      | 5.979 / 6.192             | 2.689 / 2.723 |
| Filtro por día sobre instantes | 435 / 445                 | 39 / 43       |

«Antes» es el mismo comando con `shape.ts` y `shape-values.ts` de ese commit. Los demás casos de la
tabla del ADR 0160 se midieron otra vez con el mismo comando y ninguno sube (entre 19 y 814 ms).

**El peor caso en un hilo, con un temporizador de 10 ms en el proceso**
(`pnpm exec tsx packages/query/src/measure/shape-measure.ts Etc/GMT+3 --hilo`, con
`--relleno=430` para el resultado ancho):

| Resultado               | Motor en el hilo | Copiar al hilo | Disparos del temporizador | Lo más que esperó de más |
| ----------------------- | ---------------- | -------------- | ------------------------- | ------------------------ |
| 100.000 filas, 8,8 MiB  | 2.637 ms         | 25 ms          | 255                       | 16 ms                    |
| 100.000 filas, 49,8 MiB | 3.259 ms         | 88 ms          | 306                       | 79 ms                    |

El guion sale con error si el temporizador espera más de 150 ms (`TIMER_LATE_MAX_MS`). Esa espera
es del orden de lo que dura la copia de las filas, que bloquea al proceso.

**El tope de memoria del hilo** (`... --hilo --memoria=<MiB>`): con 100.000 filas, 512 MiB
alcanza con los dos anchos (8,8 MiB: 2.740 ms; 49,8 MiB con `--relleno=430`: 3.307 ms) y **256 MiB
no**, con ninguno de los dos: el hilo termina con «Worker terminated due to reaching memory limit» y el proceso sigue. Con
`1000000` filas y 1.024 MiB, lo mismo. Por eso el tope de la app es 1.024 MiB, el doble de lo que
alcanzó.

## Supuestos, y qué pasa si fallan

- **El tope de memoria no es absoluto.** Node termina el hilo cuando pasa su tope y le da 16 MiB de
  holgura para acabar; si una sola reserva de V8 pasa esa holgura antes de que el hilo se detenga,
  V8 aborta **todo el proceso** (`FATAL ERROR: Reached heap limit`, salida 134). Se vio, 3 corridas
  seguidas de cada uno, con `pnpm --filter @mixto/web exec tsx e2e/medir-forma-hilo.ts <MiB> 60000`:
  con 96 MiB el proceso murió las 3 veces; con 128 MiB el hilo terminó limpio con su error las 3
  veces, y con 192 MiB la forma cupo. No hay regla de cuánto es «poco»: depende de qué reserva
  llegue a pasar la holgura. Con el tope de fábrica (1.024 MiB) la forma más pesada que el documento admite
  necesita entre 256 y 512 MiB, así que el tope no se alcanza con los topes de fábrica; sí puede
  alcanzarse si alguien sube `QUERY_MAX_ROWS`. Si pasa, caen las peticiones en vuelo de esa
  instancia y se reinicia: es una caída, no una pérdida de datos (las formas no escriben). Lo único
  que aísla de verdad es un proceso hijo: ver «Para las tareas que siguen».
- **Copiar las filas bloquea al proceso lo que dura la copia**, una vez por pedido: unos 90 ms con
  un resultado de 50 MiB (tabla). Es lo que el issue ya contaba.
- **Dos pedidos pesados a la vez ocupan los dos hilos**, pero ya no hasta terminar: el que llega
  detrás espera a lo más el tramo y la forma que se está haciendo (segunda ronda, al final).
  Una sola forma no se puede partir: una forma de 30 s (`SHAPE_STEP_MS`) hace esperar hasta 30 s a
  quien llega detrás si los dos hilos están en una así. Con los topes de fábrica la forma más pesada
  tarda unos 2,5 s.
- **La memoria de la salida sigue sin tope** (menor, abierto en el ADR 0160). Ahora vive en el hilo
  mientras se calcula, y en el proceso al recibirla.

## Para las tareas que siguen

- **Tarea 8 (ruta en lote).** Llama a `runShapedQuery` como antes, y en cuanto la ruta exista
  tiene que comprobar la salida `standalone` (el `chunks/[worker thread]-…shape-worker…` y una
  petición que calcule una forma) y, en el recorrido de serverless, que el hilo arranca; el `signal` del pedido tiene que
  ser el de la petición, para que cortar la conexión termine el hilo. Un resultado con
  `shape_too_heavy` es un estado de la forma, como `shape_not_applicable`: la pantalla lo muestra
  con sus claves de idioma (tareas 9 y 12 a 15).
- **La comparación de período sigue en el hilo del proceso.** `query-compare.ts` llama a
  `shapeResult` y `comparePeriod` directo. Cuesta lo mismo por fila que antes menos lo que bajó el
  motor, pero una comparación pesada dejaría al proceso sin atender igual. Moverla es el mismo
  patrón (un trabajo que lleva el resultado actual, el otro y el plan); no se hizo aquí porque
  `compare*` es de otro cambio.
- **Si se suben los topes de filas o de bytes**, pasar del hilo a un proceso hijo
  (`child_process`): es el único aislamiento que sobrevive a la falla de memoria de V8 de arriba. El
  grupo (`worker-pool.ts`) habla por mensajes y no sabe qué trabajo hace: cambia el transporte, no
  el motor.
- **El tamaño del grupo y el tope de memoria** salen de la configuración de la instalación desde
  la tercera ronda (abajo).

## Cambios de la revisión

Revisión propia (26-nov-2026, segundo Mac de pruebas, M1 Pro, Node 24.22.3). No cambia
código: lo que encontró grave es de diseño y queda propuesto abajo.

**Lo que se sostiene.**

- _El filtro por día_ da lo mismo que preguntarle el día a la zona: 12.810 comparaciones (`eq`,
  `gte`, `lte`, `gt`, `lt`) en las 427 zonas de `Intl` más 9 con desfases raros, días al azar entre
  1800 y 2100, 400 instantes cada uno, con y sin fracción de segundo. Ninguna diferencia.
- _El cociente_ de `share` y `ratio` da lo mismo que el cálculo con enteros grandes en 300.000 pares
  más, con numeradores pegados a `Number.MAX_SAFE_INTEGER`, divisores potencias de dos y escalas de 0
  a 24. Ninguna diferencia, tampoco en el signo del cero.
- _El temporizador de 10 ms_ con el peor caso: `shape-measure.ts Etc/GMT+3 --hilo` dio 2.472 ms de
  motor, 222 disparos y 14 ms de más como máximo. Por el camino de la app (`ShapeRunner`, con la
  respuesta de vuelta al proceso) el peor caso esperó 8 ms de más, y una forma de 102 columnas de
  salida sobre 100.000 filas (43,5 MiB de entrada), 14 ms.
- _Quien deja de esperar_ termina el hilo: 30 pedidos cortados a los 5, 100 y 400 ms dejan el grupo
  sin hilos vivos en unos 10 ms.
- _El tope de memoria de fábrica_ no se alcanzó con 43,5 MiB de entrada y la forma más ancha. El
  aborto de V8 se reproduce con 96 MiB (`medir-forma-hilo.ts 96 60000`, salida 134): no es una sola
  reserva grande, es V8 que da por perdido el montón al atender una interrupción
  (`Heap::CheckMemoryPressure`) antes de que el hilo se detenga.

**Grave (de mantenimiento): una persona deja sin formas a todas las demás.** Arreglado en la
segunda ronda (abajo). El grupo
atiende pedidos enteros en orden de llegada: un pedido tiene su hilo hasta terminar todas sus formas,
el plazo de 30 s es por forma y no por pedido, y nada mira de quién es cada pedido. Medido con el
`ShapeRunner` de la app: dos pedidos de una persona con 12 formas pesadas cada uno ocupan los dos
hilos 25 s, y la forma de otra persona sobre 2 filas falla a los 15,2 s con `rate_limited`
(`shape_queue_timeout`). Un pedido admite hasta 2.200 formas (`SHAPED_RESULTS_MAX`), y la forma
pesada de arriba ocupa unos 5 KB: una página de 1 MiB lleva unas 200, de 2 a 3 s cada una, así que
dos pedidos así dejan la instancia sin formas unos 8 minutos. Y 18 pedidos a la vez
de la misma persona llenan los dos hilos y la cola: las demás reciben `rate_limited` en el acto.
Antes el mismo pedido dejaba sin atender a todo el proceso; ahora deja sin formas a todos.
Es el síntoma movido de lugar, y va contra lo que el reparto de consultas ya asegura
(ADR 0114: nunca una persona ocupa todo, siempre queda lugar para otra).

No se parchó (un tope de formas por pedido o una cola más larga solo mueven la cifra). Lo que se
propone, para decidir antes de la tarea 8:

1. **Turnos por forma, no por pedido.** Un pedido tiene el hilo por un tramo (una forma, o lo que
   quepa en un tiempo corto); si otra persona espera, devuelve el hilo y sus formas que faltan vuelven
   a la cola. Copiar de nuevo las filas cuesta hasta unos 90 ms con 50 MiB, así que el tramo no puede
   ser una sola forma barata: el número sale de medir.
2. **El reparto de la ADR 0114 en el grupo.** El hilo que se libera va a quien espera con menos
   hilos de su persona; una persona tiene un tope de pedidos esperando, para que no llene la cola
   sola. `runShapedQuery` ya tiene el actor para pasarlo.
3. **Un plazo total por pedido**, como el `timeoutMs` de la consulta a la fuente: pasado, las formas
   que faltan salen con `shape_too_heavy` (`limit: "time"`, `skipped: true`).
4. **La cola y la página.** Una página admite 50 datasets (`PAGE_MAX_DATASETS`) y la cola, 16
   pedidos: si la tarea 8 pide los datasets a la vez, una sola página en una instancia quieta deja
   32 sin formas. El tamaño de la cola y cómo pide la ruta en lote van juntos.

La prueba que lo ataja vive en `worker-pool.test.ts`: con dos dueños, el segundo recibe un hilo antes
de que terminen los trabajos largos del primero.

**Menores, para issues:**

- `docs/despliegue/servidor.md` dice que una máquina sin la memoria libre «responde con el error de
  esa forma, no se cae». El tope del hilo es el del montón de V8 y no mira la memoria libre: sin ella,
  el sistema mata el proceso. Dos formas pesadas a la vez llevaron el proceso a 1,6 GB (5,4 MiB de
  entrada), y una corriendo y otra terminándose, a 1,8 GB (43,5 MiB): la talla chica es de 2 GB con
  Postgres en la misma máquina.
- «Hilos vivos a lo más 2» (tabla de arriba y `worker-pool.ts`) no se cumple al cancelar: el hilo
  que se está terminando no cuenta para el tope (`#take` mira `#slots`, no `#retiring`). Con
  cancelaciones en ráfaga hubo 4 hilos vivos a la vez.
- Con una zona o un idioma del espacio que no existen, el error llega como `shape_worker_failed`
  («The shape worker failed») y no con su razón (`invalid_timezone`, `invalid_locale`): el hilo
  convierte en caída todo error que no sea `shape_not_applicable`.
- El PR presenta los recorridos `servir-y-refrescar-serverless` y `consultas` como comprobación de
  la salida serverless, pero ninguna ruta usa el grupo todavía: pasan igual sin otro cambio. Que el
  archivo del hilo viaje en el paquete de una plataforma de funciones sigue sin comprobar (lo dice
  «Para las tareas que siguen»).

## Segunda ronda: el reparto por persona

26-nov-2026, después de la revisión. Arregla el grave y los cuatro menores de arriba. Se tomó la
propuesta de la revisión con un cambio en el punto 1 (el turno se pide, no se fija por forma).

**1. Turnos por tramo, pedidos por el grupo.** Un pedido no tiene su hilo hasta terminar. Cuando
alguien espera, el grupo sube una bandera compartida con el hilo (`SharedArrayBuffer`); el hilo la
mira entre forma y forma y, si el tramo ya lleva `SHAPE_SLICE_MS` (1 s), devuelve el turno: lo
entregado queda entregado y lo que falta vuelve a la cola, al final (`resumed`). Sin nadie
esperando no hay tramos: no se vuelve a copiar nada. El tramo no es «una forma» porque volver a copiar
las filas cuesta: medido con `shape-measure.ts Etc/GMT+3 --hilo --hilos=2 --relleno=430`, 112 ms para
copiar 49,8 MiB a dos hilos (unos 56 ms cada uno); con 8,8 MiB, 24 ms a uno. Con tramos de 1 s, la
copia de más es a lo más un décimo del tramo, y solo mientras alguien espera. El resultado no
depende de cuándo se devuelve el turno: cada forma sale entera, en la vuelta que sea.

**2. El reparto de la ADR 0114, en el grupo.** Cada pedido lleva su dueño (`actor.userId`, desde
`runShapedQuery`). El hilo que se libera va al que espera con menos hilos de su persona; si empatan, a
la persona que hace más que no recibe un hilo (la que nunca recibió, primero), y entre los pedidos de
una misma persona, al que llegó primero (lo corrigió la segunda revisión: antes desempataba el orden
de llegada entre personas, y con un solo hilo eso no repartía). El grupo pide el turno solo a los hilos de una persona con más hilos que la que
espera, o de la misma persona (por turnos entre sus propios pedidos), primero al dueño con más
hilos y, entre los suyos, al tramo más largo. Una persona tiene a lo más `SHAPE_QUEUE_PER_PERSON`
pedidos nuevos esperando.

**3. Un plazo total por pedido**, `SHAPE_DEADLINE_MS` (60 s, del orden del plazo de una consulta),
desde que llega. Corta la espera de cada vuelta y el tramo que corre (el hilo se termina). Las formas
que faltan salen con `shape_too_heavy`, `limit: "time"`, `max: 60000`, `skipped: true`. El pedido
que sigue después de devolver el turno no pasa por `SHAPE_WAIT_MS` ni por los topes de la cola (ya
tenía lugar): lo corta su señal, que lleva el plazo total. El tipo lo exige (`resumed: true` pide
`signal`).

**4. La cola, contra la ruta en lote.** Una página tiene a lo más 50 datasets (`PAGE_MAX_DATASETS`).
El tope por persona es ese mismo número (sale de la constante, no se escribe dos veces): si la
tarea 8 pide todos los datasets de una página a la vez, la página no se rechaza a sí misma. El tope
de todos es el doble: una persona no ocupa más de la mitad de la cola. Los pedidos que siguen no
cuentan para el tope, así que la cola llega a lo más a `SHAPE_QUEUE_MAX + SHAPE_WORKERS`. Esperar en
la cola no copia nada: el pedido que espera tiene las filas que `runQuery` ya le dio a quien pide.

**Menores.**

- _Hilos vivos a lo más 2_: el hilo que se está terminando cuenta hasta que sale, y su salida es la
  que reparte el lugar (`#retiring`, `#dispatch`). La prueba cancela en ráfaga y cuenta los hilos de
  verdad (arrancados y sin salir) en cada arranque.
- _La razón del error_: el hilo manda todo `AppError` del motor con su código y sus detalles;
  `shape_not_applicable` es de la forma y lo demás es del pedido (`fatal`), como antes.
- _La memoria del proceso_: `shape-measure.ts --hilo` informa la memoria residente máxima del
  proceso con sus hilos y falla sobre 1.024 MiB, la mitad de la máquina chica de 2 GB, porque la
  otra mitad es de Postgres y del sistema (propuesta: `docs/metas-de-tamano.md` fija la máquina, no
  cuánto le toca a la app). Medido (`--hilo`, `--hilo --hilos=2`, `--hilo --hilos=2 --relleno=430`):
  608, 1.041 y 1.324 MiB. **Con dos formas pesadas a la vez, la talla chica no alcanza.** La
  tercera ronda (abajo) lo arregla. La guía de servidor ya no dice que la máquina sin memoria «no se
  cae».

**Medido** (segundo Mac de pruebas, M1 Pro, Node 24.22.3), la reproducción de la revisión con el
`ShapeRunner` de fábrica (`pnpm --filter @mixto/web exec tsx e2e/medir-reparto.ts`, 3 corridas): la
forma de 2 filas de la persona B salió bien a los 2.251, 2.292 y 2.235 ms (antes fallaba a los
15,2 s con `rate_limited`), y los pedidos de A terminaron a los 24 a 30 s, lo mismo que sin B.

**Qué se supone, y qué pasa si falla.**

- Que el hilo mire la bandera entre forma y forma: una forma no se parte. Si una forma tarda mucho,
  quien espera espera esa forma, hasta `SHAPE_STEP_MS`. No se pierde ni se corrompe nada.
- Que los dueños sean personas (`actor.userId`). Una persona con muchas sesiones es un solo dueño.
- El tope por persona es por instancia, no de toda la instalación: con varias instancias, una
  persona puede tener 50 pedidos esperando en cada una. Lo que protege a las demás personas es el
  reparto dentro de cada instancia.

**Lo que quedaba abierto.** Con la talla chica, dos formas pesadas a la vez llevaban al proceso a
más memoria de la que le queda a la app (`shape-measure.ts Etc/GMT+3 --hilo --hilos=2`: 1.041 MiB;
con `--relleno=430`, 1.324 MiB). Este PR lo trajo (antes corría una forma a la vez), así que se
arregla aquí: tercera ronda.

**Para las tareas que siguen (de la segunda ronda).**

- La tarea 8 pasa a `runShapedQuery` el `actor` de la petición (ya lo hace la firma) y su señal; si
  pide los datasets de una página a la vez, caben (50 por persona). Un `rate_limited` con
  `shape_person_queue_full` o `shape_queue_full` se muestra como «hay mucha gente pidiendo, prueba
  de nuevo», con sus claves de idioma.
- `shape_too_heavy` con `skipped: true` y `max` igual al plazo total quiere decir «la página pidió
  más de lo que cabe en un minuto»: la pantalla lo distingue de la forma que sola pasa su tope.

## Tercera ronda: los hilos salen de la talla

27-nov-2026. El orquestador pidió arreglar en este PR lo que la segunda ronda dejaba abierto: con
dos hilos, la talla chica pasaba su memoria.

**Qué se decidió.**

- **El tamaño del grupo y el tope de memoria por hilo son configuración de la instalación.**
  `INSTALLATION_SIZE` (`small`, `medium` o `large`; sin ella, `small`, la que menos supone de la
  máquina) da los valores de fábrica, y `SHAPE_WORKERS` y `SHAPE_WORKER_MEMORY_MB` (mínimo 128 MiB,
  por el aborto de V8 de «Supuestos») fijan otros. `shapePoolOf(config)` (`shape-runner.ts`) los
  resuelve y `shapeRunner()` los lee de la configuración: el código no fija ninguno.
- **Los valores de fábrica viven con las metas de tamaño**: `SIZE_MACHINES` y
  `APP_SERVER_MEMORY_MB` en `packages/core/src/size-targets.ts`, y la tabla «La memoria de una
  instancia» en `docs/metas-de-tamano.md`. Una prueba compara la tabla con el código.

| Talla   | Memoria de la app | Del servidor sin formas | Para las formas | Hilos | Tope de cada hilo |
| ------- | ----------------- | ----------------------- | --------------- | ----- | ----------------- |
| Chica   | 1.024 MiB         | 256 MiB                 | 768 MiB         | 1     | 384 MiB           |
| Mediana | 3.072 MiB         | 256 MiB                 | 2.816 MiB       | 2     | 1.024 MiB         |
| Grande  | 3.072 MiB         | 256 MiB                 | 2.816 MiB       | 2     | 1.024 MiB         |

**De dónde sale cada número.**

- _La memoria de la app_ es propuesta. `docs/metas-de-tamano.md` fija la máquina, no cuánto le toca
  a la app. En la chica, «una instancia de 2 GB de memoria y Postgres en la misma máquina»: la
  mitad para la app y la otra mitad para Postgres y el sistema. Postgres no tiene en el repo un tope
  propio que permita afinar esa mitad, y por eso es una propuesta. En la mediana y la grande, la
  instancia de 4 GB con Postgres aparte: 4.096 MiB menos 1.024 para el sistema.
- _El servidor sin formas_: la app armada (`.claude/skills/verificar-mixto/verificar construir` y
  `arrancar`, que levanta `.next/standalone` sobre una base vacía) tenía 170 MiB de memoria residente
  recién arrancada y 196 MiB después de servir `/`, `/login` y `/api/health` cinco veces cada una
  (`ps -o rss= -p <pid>`). Redondeado hacia arriba: 256 MiB. Es lo que no mide `shape-measure.ts`,
  que solo carga el motor.
- _Para las formas_: lo que queda. `shape-measure.ts --hilo --talla=<talla>` falla si las formas le
  suman al proceso más que eso: la memoria residente máxima menos la que tenía antes de armar las
  filas (unos 45 MiB: Node, el cargador y el motor ya importado, que el servidor ya cuenta en sus
  256). Lo que se suma es lo que la app suma por las formas: las filas, su copia en cada hilo, el
  hilo mismo, el motor y la respuesta de vuelta (ahora el hilo la devuelve, como en la app).
- _Los hilos y su tope_: medido con la forma más pesada que el documento admite (`--relleno=430`:
  100.000 filas en 49,8 MiB, el tope de bytes de fábrica), en MiB que suman las formas:

| Comando (`pnpm exec tsx packages/query/src/measure/shape-measure.ts Etc/GMT+3 --hilo …`) | Suman las formas | Presupuesto |
| ---------------------------------------------------------------------------------------- | ---------------- | ----------- |
| `--talla=small` (8,8 MiB de filas)                                                       | 540              | 768         |
| `--talla=small --relleno=430`, 3 corridas                                                | 694, 690 y 687   | 768         |
| Lo mismo, con 8 procesos de cálculo cargando la máquina, 3 corridas                      | 699, 695 y 733   | 768         |
| `--talla=small --relleno=430 --memoria=512`                                              | 706              | 768         |
| `--talla=small --relleno=430 --memoria=256` (la forma no cabe: el hilo termina)          | 572              | 768         |
| `--talla=small --relleno=430 --hilos=2`                                                  | 1.235            | 768         |
| `--talla=medium --relleno=430`                                                           | 1.267            | 2.816       |

Con un hilo la forma entera cabe, también con el tope de 384 MiB. Se eligió 384 y no 512 porque el
tope es lo que acota la memoria cuando una forma no cabe (con 256, la forma termina su hilo con
`shape_too_heavy` y el proceso queda en 572): con 384 se acota antes, y la forma más pesada de
fábrica todavía cabe. Con dos hilos, la chica no cabe. **El margen es corto**: 35 MiB en la peor
corrida con la máquina cargada (la memoria depende de cuándo limpia V8, y eso cambia con la
carga). Si una máquina lo pasa, la prueba da rojo: es la señal de bajar el tope o de corregir la
meta, no de aflojar la prueba.

- **La prueba**: `packages/query/src/measure/shape-measure.test.ts` corre el guion en un proceso
  aparte para cada máquina distinta de las tallas (chica y mediana; la grande es igual a la
  mediana) y falla si las formas pasan el presupuesto o si un hilo no termina bien. Con 2 hilos en
  la chica da rojo (1.220 MiB contra 768). Pasó 2 de 2 dentro de la suite de `@mixto/query` con 8
  procesos cargando la máquina. No mira el temporizador: con la máquina cargada puede pasar su tope
  sin que cambie la memoria. `size-targets.test.ts` exige además que ninguna talla dé a sus hilos,
  sumados, más tope que lo que deja para las formas.
- **El reparto con un hilo.** El turno por tramos de la segunda ronda vale igual con un hilo:
  `shape-runner.test.ts` corre la reproducción de la revisión con los valores de fábrica de cada
  máquina. Medido con `pnpm --filter @mixto/web exec tsx e2e/medir-reparto.ts small`, 3 corridas: la
  forma de 2 filas de B salió bien a los 4.147, 4.145 y 4.274 ms (con un hilo espera dos tramos: el
  otro pedido de A llegó antes), y los pedidos de A terminaron a los 46–49 s, el doble que con dos
  hilos porque los hace uno solo. Con `medium`: B a los 2.270 ms y A a los 24 s.

**Qué se supone, y qué pasa si falla.**

- Que el servidor sin formas no pase sus 256 MiB. Con más pantallas y más sesiones va a crecer: lo
  vuelve a medir el cierre de fase («la medición contra la vara»). Si pasa, las formas se quedan
  con menos que lo medido. Una forma que no cabe termina su hilo con `shape_too_heavy`; lo que no
  se puede descartar es que el sistema mate el proceso, que es una caída y no una pérdida de datos.
- Que quien elige otra talla o sube `SHAPE_WORKERS` mida antes con el mismo comando y su
  `--talla` o `--hilos`. La guía de servidor lo dice.
- `INSTALLATION_SIZE` vale por instancia. En la mediana y la grande, cada instancia usa sus 2 hilos.

**Para las tareas que siguen.** Cuando el cierre de fase mida en las máquinas de cada talla, la tabla
de `docs/metas-de-tamano.md` se corrige con lo medido (y con ella `SIZE_MACHINES`). Si otra parte de
la app depende de la memoria de la máquina, saca su valor de fábrica de la misma talla.

## Cambios de la revisión (segunda)

Segunda revisión (26-nov-2026, segundo Mac de pruebas, M1 Pro, Node 24.22.3), sobre la
segunda y la tercera ronda. PR de revisión contra `claude/arreglo-628`.

**Lo que se sostiene.**

- _El temporizador y la memoria de la chica_, medidos de nuevo:
  `shape-measure.ts Etc/GMT+3 --hilo --talla=small` sumó 545 MiB (11 ms de más como máximo), y con
  `--relleno=430`, 700 MiB contra 768 (16 ms).
- _Pasarse del tope_ da el error de la forma, sin tumbar el proceso: con `--memoria=128` (el mínimo
  que admite la configuración) el hilo termina con su error de memoria y el guion sigue; con el tope
  de la chica y más filas de las de fábrica (`medir-forma-hilo.ts 384 250000` y `384 400000`), la
  forma sale con `shape_too_heavy`, `limit: "memory"`, y el proceso sale con 0.
- _La configuración_: un valor que no es de la lista o que pasa sus topes detiene el arranque con
  `config_invalid`; vacío vale como no dicho, también en `compose.yaml`. Las guías, los ejemplos y
  el inventario dicen lo mismo que `SIZE_MACHINES`.
- _El plazo total y el tramo_ no cambian el resultado: cada forma sale entera o con su error.

**Grave (de mantenimiento): con un solo hilo, una persona todavía deja sin formas a las demás.**
Arreglado aquí. El desempate entre personas con los mismos hilos ocupados era el orden de llegada
de cada pedido. Con un hilo (la talla chica, la de fábrica), cada vez que se libera nadie tiene
hilos ocupados, así que los pedidos que una persona ya tenía en la cola, que llegaron antes, pasan
antes que el de otra, uno por tramo. Medido con el `ShapeRunner` de la chica: la persona A pide 10
veces 12 formas pesadas sobre 100.000 filas y en seguida la persona B pide una cuenta sobre 2 filas;
B falló a los 15,0 s con `rate_limited` (`shape_queue_timeout`). La prueba de fábrica del PR no lo
veía porque A tenía un solo pedido en la cola.

Ahora `#next` (`worker-pool.ts`) desempata por la persona que hace más que no recibe un hilo (la que
nunca recibió, primero), y solo entre los pedidos de una misma persona por orden de llegada. El
grupo guarda cuándo recibió hilo cada persona (`#served`) y olvida a quien ya no está y lo recibió
antes que todos los que están (`#forget`): así no crece con cada persona que alguna vez pidió, y
quien vuelve queda ordenado igual que con su número viejo. No olvida a todo el que no está porque un
pedido que devuelve el turno deja a su persona un momento sin hilo ni lugar en la cola: volver como
«nunca recibió» la pondría delante de una persona con pedidos en la cola, tramo tras tramo. Con el
arreglo, la misma medida dio B bien a los 2.178, 2.192 y 2.223 ms. La prueba,
`worker-pool.test.ts`, «con un solo hilo, los pedidos que una persona ya tenía en la cola no pasan
antes que otra»: sin el arreglo, 3 tramos de A antes que B (rojo); con él, a lo más 1.

**Menores, para issues:**

- Los pedidos que esperan tienen sus filas en la memoria del proceso, y la cola los cuenta por
  número, no por bytes. Con 8 pedidos de 100.000 filas (unos 50 MiB cada uno) esperando en la chica,
  el proceso llegó a 1.299 MiB, sobre los 1.024 de la app. La guía de servidor y las metas de tamaño
  dicen que lo que la app usa por las formas cabe en la mitad de la máquina: vale con un pedido a la
  vez. Lo robusto es un tope de bytes de las filas que esperan, junto con la ruta en lote de la
  tarea 8.
- Los pedidos de una misma persona se turnan el hilo entre ellos aunque nadie más espere. Con 10
  pedidos de 12 formas pesadas de una persona en la chica, ninguno salió entero: 8 llegaron al plazo
  de 60 s con formas `skipped` y 2 fallaron a los 15 s con `rate_limited`. Sin turnarse entre los
  propios (solo cuando espera otra persona), los dos primeros saldrían enteros, y cada turno de más
  vuelve a copiar las filas.

**Para las tareas que siguen.**

- Hoy el dueño es siempre una persona con cuenta (`actor.userId`). Cuando una página se vea sin
  cuenta (F6b), el dueño de ese pedido tiene que ser algo que quien mira no pueda multiplicar (el
  enlace o la página, no cada visita): si no, una sola visita se hace pasar por muchas personas y
  llena los 100 lugares de la cola.
- En el modo de funciones cada instancia tiene su propio grupo: el reparto y los topes valen dentro
  de cada una, y donde la plataforma da una instancia por petición no hay a quién repartir. La
  memoria de la función tiene que alcanzar para la app y un hilo de la talla.

## Cuarta ronda: la cola pesa sus filas, y una persona no se turna consigo misma

27-nov-2026. Arregla los dos menores de la segunda revisión, que contradecían lo que el PR promete.

**1. Lo que espera tiene un tope de bytes.** Las filas de un pedido de formas viven en la memoria
del proceso desde que llega hasta que termina, espere o corra: son las que `runQuery` le dio a quien
pide. Al hilo se copian recién cuando le toca (`#execute`, `worker-pool.ts`), no al esperar; lo que
no se puede evitar es que estén en el proceso, porque ya llegaron. Por eso el grupo las pesa en el
acto:

- `resultMemoryBytes` (`packages/query/src/result-memory.ts`) da un techo de lo que ocupan las
  filas en el montón de V8: cada fila con su arreglo, cada texto con su cabecera y una letra por byte
  si es ASCII (dos si no), cada número en su caja. Medido con las filas del peor caso
  (`shape-measure.ts Etc/GMT+3 --hilo --talla=small --relleno=430 --cola`): 75,7 MiB según la cuenta,
  73,8 a 75,2 en el montón contando lo que sobró al armarlas; la cuenta tarda 44 a 49 ms en el hilo
  del proceso, del orden de copiar las filas al hilo. (La revisión cambió la cuenta: no era un techo
  con filas armadas con `push` ni con valores `json`; ahora el peor caso pesa 89,9 MiB. Ver
  «Cambios de la revisión (tercera)».)
- `WorkerPool.open(dueño, bytes)` abre el pedido y su peso cuenta para `bytesMax` hasta `release`,
  en todas sus vueltas. Si no cabe, falla en el acto con `rate_limited` (`shape_rows_full`): esperar
  no libera esa memoria, rechazarlo sí. Una persona no abre otro pedido si ya tiene la mitad
  (`shape_person_rows_full`); su primero entra aunque pese más que la mitad, porque si no un
  resultado grande no entraría nunca. Uno que pesa más que el tope solo sale con sus formas en
  `shape_too_heavy`, `limit: "rows"`, `skipped: true`, sin correr.
- El tope sale de la talla, como los hilos: `shapeRowsMb` en `SIZE_MACHINES`, o `SHAPE_ROWS_MB`.
  En la chica, 96 MiB: cabe el peor caso de fábrica (76) y unos 20 MiB de pedidos chicos esperando
  (con la cuenta de la revisión, 90 y unos 6).
  En la mediana y la grande, 768.

**Lo que encontró la medida: `shape-measure.ts` subestimaba.** Con `--relleno`, el texto de relleno
era uno solo, compartido por las 100.000 filas. Ahora cada fila tiene su texto, como los entrega una
fuente o la caché. Con eso, la forma más pesada sola, en la chica, suma 747, 748 y 767 MiB (antes,
691): pasaba los 768 que la chica le dejaba a las formas con 1.024 de app, con o sin cola. Bajar el
tope del hilo no alcanza: con `--memoria=320`, 747 y 772 con la cola llena; con 288, la forma no cabe.

**La causa de fondo: la forma más pesada usa unas 15 veces lo que pesan sus filas** (unos 50 MiB de
filas en JSON, unos 750 MiB de proceso). Subir el presupuesto no la arregla; el orquestador abre un
issue para bajarla.

**Mientras tanto, la chica reparte sus 2 GB como hipótesis: 1.152 MiB para la app y 896 para
Postgres y el sistema** (decisión del orquestador, 27-nov-2026). El lado de Postgres no se midió: se
corrige en la medición de cierre de F2. `docs/metas-de-tamano.md` lo dice igual. Medido con la cola
llena (`… --talla=<talla> --relleno=430 --cola`, M1 Pro, Node 24.22.3):

| Talla   | Filas en curso         | Suman las formas | Presupuesto |
| ------- | ---------------------- | ---------------- | ----------- |
| Chica   | 96 MiB                 | 775, 778 y 780   | 896         |
| Chica   | 128 MiB (`--cola=128`) | 804 y 802        | 896         |
| Mediana | 768 MiB                | 1.995 y 2.019    | 2.816       |

Se eligió 96 y no 128 en la chica para dejar margen a la máquina cargada (en la tercera ronda la
máquina cargada midió 699 a 733 contra 687 a 694 sin carga). `shape-measure.test.ts` corre ahora con `--cola` y falla si
se pasa del presupuesto o si la cola no quedó llena; `size-targets.test.ts` exige que los hilos y
las filas en curso, sumados, no pasen lo que la talla deja a las formas.

**2. Entre los pedidos de una misma persona no hay turnos.** El grupo pide el turno solo a un hilo
de una persona con más hilos que la que espera (`#askTurns`). Antes también se lo pedía al de la
misma persona: con 10 pedidos de una persona, ninguno salía entero y cada turno volvía a copiar las
filas. Ahora el que tiene el hilo sigue hasta terminar, salvo que espere otra persona; y un pedido
que devolvió el turno conserva su lugar de llegada entre los de su persona (antes volvía al final,
detrás de los que llegaron después que él). La prueba, en `worker-pool.test.ts`: con una sola
persona y 10 pedidos, el primero termina antes de que empiece el último, y cada uno sale entero
antes del siguiente. Con el turno entre los de la misma persona, da rojo.

**Qué se supone, y qué pasa si falla.**

- Que `resultMemoryBytes` quede por encima de lo que ocupan las filas. Vale para textos propios de
  cada fila; un texto que es un pedazo de otro más grande (V8 lo guarda como referencia al grande)
  puede retener más. Ni la fuente ni la caché los arman así hoy (la revisión encontró que el lector
  de CSV de `source-kit` sí: ver «Cambios de la revisión (tercera)»). Si pasa, el proceso tiene más
  memoria que la contada: con la cola llena puede pasar el presupuesto, y en la chica el sistema
  puede matar el proceso, que es una caída y no una pérdida de datos.
- Que lo que se carga antes del grupo esté acotado por otro lado: las filas llegan al proceso antes
  de pesarse. Lo acotan los lugares por persona y por conexión de las consultas (ADR 0114); un
  pedido rechazado las suelta en seguida.
- Una persona con un pedido del tamaño de la cola la ocupa hasta que termina (a lo más el plazo
  total, 60 s); en la chica, con el peor caso de fábrica corriendo, solo entran pedidos chicos.

**Para las tareas que siguen.**

- La tarea 8 muestra `shape_rows_full` y `shape_person_rows_full` como las demás razones de
  `rate_limited` («hay mucha gente pidiendo, prueba en un momento»), y `shape_too_heavy` con
  `limit: "rows"` como un resultado demasiado grande para calcular formas.
- Bajar lo que usa la forma más pesada (las 15 veces de arriba) dejaría más lugar a la cola en la
  chica; cuando baje, se vuelve a medir y se corrigen `shapeRowsMb` y la memoria de la app.
- Pesar las filas cuesta unos 45 ms con el resultado más grande de fábrica. Si la consulta
  entregara su tamaño (ya lo calcula para su tope de bytes), la cuenta podría salir de ahí; se
  dejó en `@mixto/query` para no tocar `query-run.ts`, que es una ruta sensible.

## Cambios de la revisión (tercera)

Tercera revisión (27-nov-2026, segundo Mac de pruebas, M1 Pro, Node 24.22.3), solo sobre la
cuarta ronda. PR de revisión contra `claude/arreglo-628`.

**Lo que se sostiene.**

- _El peso se descuenta siempre._ `ShapeRunner.run` abre el pedido y lo cierra en el `finally` que
  envuelve todas sus vueltas: al terminar, al cancelar, al caer el hilo, al pasar el plazo total y
  cuando la cola lo rechaza. `close()` vacía la cuenta y un `release` posterior no hace nada.
- _Sin turnos dentro de una persona_, y el turno vuelve cuando llega otra a esperar: `#take` llama a
  `#askTurns` al encolar, y este solo le pide el hilo a un dueño con más hilos que el que espera. El
  arreglo de la segunda revisión (el hilo libre va a quien hace más que no recibe uno) sigue.
- _La medida_: `shape-measure.ts Etc/GMT+3 --hilo --talla=small --relleno=430 --cola`, con la
  cuenta de la cuarta ronda, sumó 756 MiB contra 896 (el PR dice 775 a 780; dentro del presupuesto
  igual). El reparto de 1.152/896 está escrito como hipótesis, y dice que Postgres no se midió.

**Grave (de mantenimiento): `resultMemoryBytes` no era un techo.** Arreglado aquí. Comparada con el
montón (`--expose-gc`, 20.000 filas por caso), la cuenta daba la mitad de lo que ocupa una fila armada
con `push` (V8 le reserva hasta la mitad más 16 lugares de más, y la cuenta suponía la lista justa),
el 60 % con un `json` de arreglos anidados y el 76 % con uno de objetos vacíos (contaba 16 bytes por
letra del texto JSON, y un arreglo de un elemento ocupa 56 bytes por sus 2 letras). Con un `json` de
20.000 niveles, `JSON.stringify` agotaba la pila y el pedido fallaba con un `RangeError` crudo. Con
filas así la cola llena tiene en el proceso más memoria que su tope, y el presupuesto de la talla
deja de valer.

Ahora cada arreglo cuenta su cabecera y el lugar que pudo reservar al crecer, y un valor `json` se
recorre (sin recursión ni copia): cada arreglo como una fila, cada objeto con su cabecera, una clase
oculta suya y, por clave, su texto y su entrada. La prueba nueva, `result-memory.test.ts`, compara la
cuenta con el montón con filas de cada forma: con la cuenta de la cuarta ronda, 6 de 10 en rojo; con
la nueva, verde. El peor caso de fábrica pesa ahora 89,9 MiB (antes 75,7) y sigue cabiendo en los 96
de la chica, con unos 6 MiB de lugar para otros pedidos mientras corre. Con la cola llena, las formas
sumaron 767, 771 y 772 MiB contra 896. `shape-measure.test.ts` y las pruebas de `shape-runner.test.ts`
y `worker-pool.test.ts` siguen en verde.

**Lo que la cuenta no ve, y queda para un issue.** El lector de CSV de `source-kit` arma cada celda
con `current += text.slice(i, j)`: con `current` vacío, V8 guarda la celda como referencia al trozo
decodificado entero. Con 200 filas guardadas de un CSV de 200 trozos, el montón retuvo 16,4 MiB y la
cuenta dio 0,07. Un resultado filtrado de un archivo grande pesa en el proceso mucho más que lo
contado. El arreglo va en `source-kit` (cada celda, un texto propio), no en la cuenta: desde afuera no
se ve qué retiene un texto.

**Menores, para issues:** una persona llena el tope entero con dos pedidos (la mitad se mira antes de
sumar el nuevo); la documentación dice que con los topes de fábrica todo resultado cabe, y uno de
100.000 filas con 50 columnas de números no cabe en la chica. El detalle, en la bitácora de F2.

**Nota del 27-nov-2026.** Lo que este ADR dice del lector de CSV de `source-kit` («Cambios de la
revisión (tercera)», «Qué se supone, y qué pasa si falla») se arregló: las celdas de los lectores
de CSV y de libros ya no retienen su trozo, y lo retenido queda por debajo de lo que cuenta
`resultMemoryBytes`. Ver el ADR 0181.

## Nota del 2026-11-27 (ADR 0177, arreglo)

El grupo corre un segundo trabajo: la revisión de los datos de una página antes de publicarla
(`ShapeRunner.review`), sin filas, con el mismo reparto, plazos y topes. Las rutas de validar,
guardar y publicar páginas son las primeras rutas de la app que arrancan un hilo del grupo, y le
pasan su `request.signal`: quien corta la petición suelta su lugar (`pages.test.ts`, «cortar la
petición corta la revisión»).

## Nota del 2026-11-27 (ADR 0189, arreglo)

El motor de forma trabaja ahora por columnas: el peor caso necesita un hilo de 200 MiB en vez de
312, y el hilo de la chica bajó de 384 a 256 MiB. Con la cola llena, la chica suma 671 a 691 MiB
(antes 775 a 780) y la mediana 1.745 (antes 1.995 y 2.019). Los 1.152 MiB de la app se sostienen.
Lo medido por etapa y la regla nueva están en el ADR 0189.

En una segunda ronda del mismo ADR, las filas dejan de viajar al hilo con el clon estructurado: el
pedido las pasa a una tabla por columnas, guarda solo la tabla, y a cada tramo le manda al hilo una
copia transferida que el hilo suelta al terminar. Lo que dice «Medido» de copiar 50 MiB de filas a
cada tramo (unos 90 ms) ya no vale: la copia es la de la tabla. Un pedido pesa ahora lo más entre
sus filas y su tabla (`packedWeight`). Con la cola llena, la chica suma 568 a 600 MiB, y 630 a 638
con textos todos distintos.
