# 0088. El pool de la base corta lo que no responde

Fecha: 2026-11-21. Estado: aceptada, revisada (ver "Cambios de la revisión"). Arreglo
(nivel N4), que salió de la revisión (ADR 0083, "Cambios de la revisión", 3). Toca dos
rutas sensibles, `packages/db/src/migrate.ts` y `packages/platform/src/materialization/postgres.ts`,
y el pool que usa toda la app (`packages/db/src/client.ts` y `pool.ts`): lleva revisión propia.

**Nota del 2026-11-24 ([ADR 0134](0134-el-corte-por-plazo-llega-al-servidor.md)).** El
grave 2 de la revisión quedó arreglado ahí. Al vencer un plazo, quien llama recibe su error como
antes, y la conexión se retira: el pool le pide a la base que corte la sentencia, con el pedido de
corte del protocolo, entregado antes de cerrar la conexión, y después se despide. El lugar de la
conexión vuelve al pool cuando el servidor la soltó, así que el servidor no pasa del tope. La sesión
de cada conexión lleva `idle_in_transaction_session_timeout` y `tcp_keepalives_*`, para cuando el
pedido no llega. Lo que este ADR dice de una sentencia cortada que sigue corriendo en el servidor
vale ahora solo si el pedido de corte no llega. Las frases que cambiaron llevan la fecha.

## Qué pasaba

`createDatabase` abría el pool solo con `max`. Medido el 21-nov-2026 contra el Postgres 16 del
hilo, con un intermediario TCP en la misma máquina que deja de pasar bytes sin cerrar nada (una red
cortada sin aviso):

1. **Una consulta que no responde se queda con su conexión.** Pool de 2: dos consultas trabadas
   ocupan las dos conexiones; a los 3 s siguen sin respuesta y sin error.
2. **Pedir otra conexión con el pool lleno espera sin plazo.** A los 5 s sigue en la fila
   (`waiting: 1`). Todo se suelta recién cuando el socket se cierra por fuera.
3. **El `query_timeout` de `pg` no arregla esto: corrompe.** Al vencer, falla la consulta pero no
   cierra la conexión, que sigue con la consulta en vuelo. En una transacción como la de drizzle,
   el `rollback` queda detrás de esa consulta y también vence, y drizzle suelta la conexión sin
   error: vuelve al pool con la transacción abierta. Con la red de vuelta, la siguiente parte de
   la app que la toma hace `begin`, su escritura y `commit`, y ese `commit` confirma **también las
   escrituras que la primera dio por fallidas**: la tabla quedó con `[1, 2, 3]` cuando solo la 3
   debía estar.
4. **Una conexión prestada que se corta tumba el proceso.** Mientras una transacción de drizzle
   tiene la conexión, el pool no escucha su aviso de error, y un aviso sin nadie que lo reciba es
   una excepción sin atrapar (`Connection terminated unexpectedly`). Pasaba ya en main; el
   `keepAlive` de este arreglo, que convierte una red muerta en un error, lo haría más frecuente.

La reproducción está en la bitácora (F1). Las pruebas de este ADR fallan con el código de main
(13 de las 16 de `pool.test.ts`, y las dos de tareas y almacén) y con el `query_timeout` de `pg`
(la de la transacción da `[1, 2, 3]`).

## Decisión

El plazo va en el pool, no en cada llamador. `createDatabase` arma un pool propio (`TimedPool`,
`packages/db/src/pool.ts`) sobre el de `pg`, y la app le pasa los plazos de su configuración.

| Plazo                    | Variable (segundos)                   | Por defecto | Quién lo usa                                                                                                                         | Qué pasa al vencer                                                                                                                                                           |
| ------------------------ | ------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pedir una conexión       | `DATABASE_CONNECT_TIMEOUT_SECONDS`    | 10          | Todo lo que usa el pool: tomar una libre o abrir una nueva                                                                           | Falla con el error de `pg-pool` (`timeout exceeded when trying to connect`, o `Connection terminated due to connection timeout` al abrir una). No se pidió nada a la base.   |
| Cada sentencia, lo corto | `DATABASE_QUERY_TIMEOUT_SECONDS`      | 30          | Todo lo que se pide fuera de un alcance: las peticiones, la caché, la cola de consultas largas, la comprobación de migraciones       | La sentencia falla (`AppError` `internal`, motivo `database_statement_timeout`, con `limitMs`). La conexión se cierra y no vuelve al pool. Lo que siga por ella falla igual. |
| Cada sentencia, lo largo | `DATABASE_LONG_QUERY_TIMEOUT_SECONDS` | 900         | El almacén de materialización (todo lo que pide a la base de la app, lo llame quien lo llame) y las tareas de la cola (`runDueJobs`) | Lo mismo que lo corto.                                                                                                                                                       |
| Señales de vida          | `DATABASE_KEEPALIVE_SECONDS`          | 30          | Cada conexión del pool: cuánto sin tráfico antes del primer aviso. El intervalo y los intentos son los del sistema                   | Cuando el sistema da la conexión por muerta, lo que corre por ella falla y la conexión no vuelve al pool.                                                                    |
| Migraciones              | (ninguna)                             | sin plazo   | `runMigrations`, venga de donde venga la base                                                                                        | No hay plazo de sentencia: el turno espera sin plazo a propósito (ADR 0054, punto 4) y las migraciones corren con los plazos de la base. Pedir la conexión sí tiene el suyo. |

Las cuatro se validan al arrancar: enteros, de 1 a 600, 3600, 86400 y 7200. Lo largo no puede tener
menos plazo que lo corto (`DATABASE_LONG_QUERY_TIMEOUT_SECONDS` ≥ `DATABASE_QUERY_TIMEOUT_SECONDS`,
también contra el valor por defecto del otro). El total de conexiones que la app tiene abiertas por
instancia no cambia: no hay pool nuevo (siguen siendo dos veces `DATABASE_POOL_MAX`, ADR 0045). En
el servidor puede haber más mientras siguen corriendo sentencias ya cortadas (de la revisión: ver
"Cambios de la revisión", 2). Desde el 2026-11-24 (ADR 0134), solo si el pedido de corte de una
sentencia cortada no llega: el lugar de la conexión vuelve cuando el servidor la soltó.

### Un plazo propio, que cierra la conexión

Cada sentencia lleva un reloj de este proceso. Al vencer, la sentencia falla, y la conexión se da
por vencida: `end()` (para que `pg` no tome el cierre como una caída) y el socket se corta sin
despedirse, porque una red que no responde tampoco respondería a la despedida y, mientras no termina
de cerrar, `pg-pool` no le pasa su lugar a quien espera. Lo que se pida después por esa conexión
(el `rollback` de drizzle) falla al tiro con el mismo error, sin llegar a la base, y al soltarla el
pool la descarta aunque se suelte sin error.

Cambió el 2026-11-24 (ADR 0134): al vencer ya no se corta el socket. Primero se entrega el pedido de
corte, por un socket aparte y con su plazo; después se espera la respuesta de la base y se despide
con el aviso de cierre. El socket se corta solo si vence el plazo de ese cierre. El lugar de la
conexión sigue tomado hasta entonces.

**Una transacción cortada no deja nada escrito.** Su `commit` no llega nunca a la base, porque la
conexión ya está cerrada de este lado y no vuelve a usarse; y la base deshace una transacción
abierta cuando nota que su conexión se cerró. Es lo que el punto 3 de arriba rompía.

### Lo largo, con un alcance y no con un pool aparte

Un pool aparte para lo largo no se puede garantizar: el cuerpo de una tarea llega a la base por
dentro (`getDb()`, la caché, la cola de consultas), y habría que revisar cada sentencia para ver
por qué pool va. Además, uno más para el almacén subiría las conexiones por instancia a tres veces
`DATABASE_POOL_MAX`.

En vez de eso, quien hace algo largo lo dice: `withQueryDeadline("long" | "none", work)`. Todo lo
que `work` pida al pool, directo o por varias llamadas y esperas, lleva ese plazo
(`AsyncLocalStorage`). Lo abren tres lugares:

- `runDueJobs`, alrededor del `run` de cada tarea: lo que la tarea pida lleva el plazo largo. Tomar
  las tareas y cerrar sus corridas sigue siendo corto.
- El almacén, en cada uno de sus miembros (`onLongDeadline`), también en los de la sesión que abre:
  antes de leer convierte lo que quede del formato anterior. Uno nuevo del almacén que no se nombre
  ahí no compila. Lo que la sesión lee va por el pool de lectura, que tiene sus propios plazos.
- `runMigrations`, con `"none"`.

Tres cuidados que las pruebas fijan:

- **El alcance se lee al pedir la conexión, no al entregarla.** `pool.query` de `pg-pool` le pasa la
  conexión a la sentencia desde la función de vuelta de `connect`, que puede correr en el alcance de
  quien soltó la conexión que se entrega. Con un pool de 1, lo largo que espera lo que suelta lo
  corto no se corta, y al revés sí.
- **`work` se espera adentro del alcance.** Drizzle arma una consulta sin correrla hasta que alguien
  la espera; esperada por quien llama, correría fuera del alcance. Lo encontró la primera corrida de
  las pruebas.
- **El alcance es uno para todo el proceso** (en el objeto global, con `Symbol.for`): la app corre
  este módulo más de una vez, y una tarea podría abrirlo en otra copia que la del pool.

### Lo demás del pool

- **Cada conexión escucha siempre su aviso de error.** Arregla el punto 4: la falla llega igual a la
  sentencia en curso, el proceso sigue, y la conexión, que ya no sirve, no vuelve al pool.
- **Cursores y flujos de filas** (`submit`) se rechazan en una conexión con plazo: llevan la conexión
  entre varias idas y vueltas que este plazo no cubre. Nada de la app los usa en este pool.
- **Sin plazos, el pool es el de antes**, con señales de vida del sistema: así lo abren las pruebas
  y los comandos de consola.
- No se usa `statement_timeout`: depende de que el servidor responda, y cortaría también lo largo.

## Qué supone, y qué pasa si falla

- **Que una sentencia sana de lo corto tarda menos que su plazo.** Si una tarda más, falla con un
  error a la vista. Si iba en una transacción, la transacción se deshace entera. Si iba suelta
  (fuera de una transacción), puede quedar aplicada igual, más tarde: la base no mira si el cliente
  sigue ahí mientras la sentencia corre o espera un candado, y al terminarla la confirma (de la
  revisión, medido: "Cambios de la revisión", 2). Más lento o con error, nunca a medias. Desde el
  2026-11-24 (ADR 0134), una suelta queda aplicada solo si el pedido de corte no llega.
- **Que nada de lo corto espera un candado más que su plazo dentro de una sola sentencia.** Se
  revisó el código el 21-nov-2026 (`for update`, `lock table`, candados con llave y `lock_timeout`
  fuera de las pruebas). Las transacciones con filas tomadas solo tocan la base y son cortas. Lo
  que puede tardar no se espera con un candado: la cola de consultas sondea con transacciones
  cortas (`query-slots.ts`), las subidas usan préstamos con vencimiento, una carga marca su fila
  como "cargando" y carga sin candado, y las tareas, el precalentado y los barridos usan
  `skip locked`. Las dos esperas de candado que sí son largas ya tienen su alcance: el turno de
  las migraciones (sin plazo) y el candado del almacén (lo largo, con su `lock_timeout` de 30 s).
  Si una migración toma una tabla con un candado fuerte mientras otra instancia atiende (un
  despliegue de a una), lo que espere esa tabla falla a los 30 s con un error a la vista, en vez
  de esperar sin plazo como antes.
- **Un corte durante el `commit`.** La base pudo confirmar o no, y quien llama recibe el error sin
  saber cuál: todo o nada, nunca a medias. Es lo mismo que pasa hoy si la red se corta ahí.
- **La base puede seguir con la sentencia cortada**, y con sus candados, hasta que nota el cierre.
  Si la red murió, eso depende de las señales de vida del servidor o de que la sentencia termine y
  no pueda responder. Mientras tanto, lo que espere esos candados choca con su propio plazo y falla
  a la vista. La conexión del pool ya está libre. Que la base lo note antes es propuesta (ver
  "Queda abierto" del PR). La revisión midió lo que eso cuesta y lo dejó como grave abierto
  ("Cambios de la revisión", 2). Desde el 2026-11-24 (ADR 0134), la base corta la sentencia cuando
  le llega el pedido de corte. Si no le llega, una sesión quieta (también en una transacción, con sus
  candados) la suelta la base sola, por el plazo ocioso o las señales de vida de la sesión. Una que
  sigue corriendo dura hasta que su sentencia termina.
- **Si el alcance se pierde** (algo que corre fuera de la cadena de esperas, como un reloj o un
  aviso armado fuera del alcance), cae al plazo corto: error y rollback, nunca datos a medias.
- **Los comandos de consola** (`migrate`, `reset-link`) abren su propio pool sin los plazos de la
  configuración: solo leen sus variables de siempre. Tienen una conexión, no atienden peticiones y
  quien los corre los ve. Las migraciones no tendrían plazo de sentencia igual (punto de arriba).
  Queda abierto.
- **El intervalo y los intentos de las señales de vida** son los del sistema; Node solo fija el
  primer aviso. En una conexión trabada por un intermediario que sigue vivo no sirven: lo cubre el
  plazo de cada sentencia.

## Pruebas

`packages/db/src/pool.test.ts`, contra Postgres y con el intermediario de `test-proxy.ts`
(`startStallingProxy`, exportado en `@mixto/db/testing`): la sentencia trabada que se corta, su
conexión cerrada y el pool que vuelve a atender; lo que sigue por esa conexión; la transacción
cortada con la red que vuelve y otro que confirma (queda solo lo del otro); la conexión prestada
que se corta de golpe, sin excepción sin atrapar; el pool lleno, por `pool.query` y por una
transacción; la base que acepta y no contesta; las señales de vida; el alcance; lo largo y lo corto
en un pool de 1, en los dos sentidos; las migraciones que esperan el turno más que el plazo corto y
el largo del pool. `jobs.test.ts`: una tarea con una sentencia más larga que el plazo corto.
`postgres.deadline.test.ts`: una carga que espera el candado del almacén más que el plazo corto.
`config.test.ts`: valores por defecto, reglas y la regla entre los dos plazos.
`apps/web/src/server/db.test.ts`: el pool de la app (`getDb`), con la configuración armada por
`loadConfig` desde variables de texto, corta con cada uno de los cuatro plazos que dicen esas
variables.

Donde una prueba pide que algo se corte, lo que se corta es lo que el intermediario trabó y no
responde nunca: no depende de lo rápida que sea la máquina. Donde pide que algo largo pase, el
plazo largo es de un minuto y lo largo dura un segundo y medio.

Cambios al arreglo, de a uno y sin dejarlos en el repo, y la prueba que cae con cada uno: sin el
oyente de error, la del corte de golpe; leer el alcance al entregar la conexión, las dos del pool
de 1 y la de las migraciones; al vencer solo rechazar, sin cerrar, la de lo que sigue por esa
conexión; las migraciones sin `"none"`, la suya; sin el alcance en el corredor de tareas, la de
tareas; sin `onLongDeadline`, la del almacén; `getDb` sin los plazos de la configuración, las
cuatro de `db.test.ts`.

## Para las tareas que siguen

- Lo que corra largo sobre el pool de la app va dentro de `withQueryDeadline("long", …)`, si no lo
  llama ya una tarea o el almacén. Lo que deba esperar sin plazo (solo las migraciones, hoy) va con
  `"none"`, y su porqué en su ADR.
- Quien sume un miembro al almacén lo nombra en `onLongDeadline`.
- Lo corto no espera un candado que otro pueda tener más que el plazo corto: se espera como hoy
  (sondeos cortos, préstamos, `skip locked`), o la espera va dentro de un alcance con su porqué.
- Un cursor sobre este pool necesita su propio plazo por lectura: hoy se rechaza.
- **Tarea 29 (Redis).** Lo mismo del ADR 0083 vale: el cliente de Redis necesita su propio plazo
  por operación, que cierre lo que la operación tiene tomado. Los plazos de la caché de resultados
  siguen siendo los del código (ADR 0083, menor 5).
- Las pruebas que necesiten una base que no responde usan `startStallingProxy`: `stall()` traba lo
  abierto, `deliver()` entrega lo guardado, `cut()` corta de golpe.

## Cambios de la revisión (2026-11-21)

Revisó Fable 5.2 con esfuerzo alto, desde cero, sobre la rama (cf8ed98), en otro cambio. No pasa sin
graves: salieron dos, los dos de mantenimiento (ninguno pierde ni corrompe datos ni abre un
acceso). Uno quedó arreglado aquí y el otro queda abierto, porque arreglarlo cambia la decisión
central de este ADR.

### 1. Grave, arreglado: en el modo servidor los plazos no se podían configurar

`deploy/server/compose.yaml` le da a la app solo las variables que nombra, y no nombraba las cuatro
nuevas. Quien instala en modo servidor podía escribirlas en `.env`, como dice
`docs/instalacion.md`, y la app seguía con sus valores por defecto, sin aviso. La condición del
issue pide que los plazos salgan de la configuración; en el modo servidor no salían.

**Arreglo:** el compose pasa las cuatro (`${X:-}`: vacías, valen las de la app). Prueba en
`apps/web/src/deploy-config.test.ts`: toda variable `DATABASE_*` de la configuración llega al
servicio `app` del compose. Falla sin el arreglo (`falta DATABASE_CONNECT_TIMEOUT_SECONDS…`). El
modo serverless no tiene este problema: ahí las variables las pone la plataforma, todas.

### 2. Grave, abierto: lo que se corta sigue corriendo en el servidor

**Arreglado el 2026-11-24** en el [ADR 0134](0134-el-corte-por-plazo-llega-al-servidor.md).
Lo de abajo es lo que la revisión midió con el código de entonces.

Al vencer un plazo, la conexión se cierra de este lado y su lugar en el pool queda libre. El
servidor no se entera mientras la sentencia corre o espera un candado: Postgres solo mira si el
cliente sigue ahí al terminar. Medido contra el Postgres 16 del hilo, sin intermediario (la red
está sana; lo lento es la base):

- **Más conexiones en el servidor que el tope del pool.** Pool de 2 con plazo de 300 ms, y una
  tabla tomada por otra sesión (`lock table … in access exclusive mode`). Doce `insert` sueltos,
  uno tras otro: los doce fallan con el error del plazo, el pool queda con 0 conexiones abiertas, y
  en el servidor hay **12 procesos** esperando el candado. Cada sentencia cortada deja el suyo, y
  el pool abre otra conexión para la que sigue. Con una base lenta o una tabla tomada un rato largo
  (una migración en un despliegue de a una instancia, por ejemplo), una instancia puede llegar al
  `max_connections` del servidor, y ahí dejan de entrar todas las instancias y los comandos. Antes
  de este arreglo esas peticiones esperaban sin plazo, pero el servidor nunca tenía más conexiones
  que el tope (ADR 0045).
- **Una sentencia suelta que dio error queda escrita.** En esa misma medición, al soltarse la
  tabla, las **12 filas quedaron escritas**, cuando las doce habían respondido con error. Lo mismo
  con una sola: `insert … select … from pg_sleep(1.5)` suelto con plazo de 300 ms falla, y un
  segundo y medio después la fila está. Dentro de `db.transaction` no pasa: la base termina la
  sentencia, no puede responder y deshace la transacción entera (medido: no queda nada).
- **Con la red muerta** (un intermediario que no le pasa el cierre a la base): la sesión queda
  `idle in transaction` con sus candados hasta que el servidor la da por muerta. Otro `insert` con
  la misma llave espera, se corta a su plazo y, cuando la primera sesión por fin se cierra, queda
  escrito. El PR ya dejaba abierto lo de los candados; el intermediario de las pruebas
  (`test-proxy.ts`) le corta la conexión a la base apenas el pool cierra la suya, así que ninguna
  prueba ve este lado.

**Por qué es de mantenimiento y no de la fase.** Cada escritura queda entera o no queda, y es una
que la app pidió; lo que falla es lo que se le dijo a quien llamó. Se buscó un flujo donde una
escritura tardía rompa algo guardado, y no apareció: `materialize` (marca la carga fallida o lista
con el número de carga en la condición), el cierre de corridas de `runner.ts` y los estados de
`query-jobs.ts` (condición por identificador y estado; el archivo de un resultado no se borra al
fallar el cierre) y la baja de `connections.ts` (transacciones, y pasos que se pueden repetir).
Tampoco abre un acceso: lo que da acceso se escribe dentro de una transacción, con su auditoría, y
cortado se deshace entero (los miembros, las invitaciones, las concesiones de `data-access.ts`, el
cambio de contraseña); las escrituras sueltas de sesiones solo las quitan. Si aparece un flujo que
se rompa, pasa a ser de la fase.

**Por qué no se arregló aquí.** Lo robusto es que el corte llegue al servidor, y eso cambia cuándo
se cierra la conexión y cuándo vuelve su lugar, que es la decisión central de este ADR:

- La forma simple, pedir el corte a la par del cierre, ya se probó en este repo y la revisión del
  ADR 0069 la marcó grave: detrás de un intermediario de conexiones el pedido se pierde siempre,
  porque la conexión se cierra antes. El pedido tiene que quedar entregado antes de cerrar.
- Con una sentencia en curso, `end()` de `pg` 8.23 corta el socket al instante, y `pg-pool` solo
  descarta una conexión soltada sin error si ya ve ese cierre pedido. Entregar el pedido primero
  obliga a decidir quién retiene la conexión mientras tanto y cuándo vuelve su lugar, y suma un
  plazo (el de entregar el pedido).

**Propuesta**, para un issue propio (N4, toca `packages/db/src/pool.ts`):

1. Al vencer el plazo, pedirle al servidor que corte lo que corre en esa conexión, con el pedido de
   corte del protocolo y por un socket aparte, como ya hace el pool de lectura del almacén
   (`reader-pool.ts`, ADR 0069, punto 4): entregado antes de cerrar, con su propio plazo, y sin
   fallar si no se puede entregar. Quien llama recibe su error al vencer el plazo, como hoy.
2. Decidir cuándo vuelve el lugar del pool: al entregar el pedido (o a su plazo), como en el pool
   de lectura, o al instante, como hoy. Lo primero mantiene el tope del servidor; lo segundo, no.
3. Para la red muerta, donde el pedido no llega: que el servidor suelte solo al cliente que se fue
   (`idle_in_transaction_session_timeout` y `tcp_keepalives_*` en la sesión de la app), que es lo
   que el PR ya proponía.
4. Pruebas: la medición de arriba (doce cortes con la tabla tomada: el servidor no pasa del tope y
   no queda ninguna fila), y la del pedido que no llega.

Mientras tanto, este ADR y `docs/instalacion.md` dicen lo que pasa de verdad. Decían que al vencer
"su transacción se deshace entera" y que "el total de conexiones por instancia no cambia"; las dos
frases se corrigieron ("Decisión" y "Qué supone").

### Lo que la revisión comprobó

- **Las condiciones del issue**, con las pruebas del PR corridas aquí: `pool.test.ts` (16),
  `jobs.test.ts` y `postgres.deadline.test.ts` (18), `config.test.ts` (44) y, en la app,
  `db.test.ts` (4) y `deploy-config.test.ts`, en verde.
- **Una carga del almacén cortada a mitad** (el PR no tenía prueba que cortara el camino largo).
  Con el plazo largo en 3 s y la red trabada al escribir la tabla de carga, y después dentro de la
  transacción que cambia la tabla (esperando su candado): la carga falla con el error del plazo, la
  tabla de antes queda entera, no queda ninguna tabla de carga suelta ni sesión abierta, y la carga
  siguiente pasa.
- **La configuración**: vacío vale el valor por defecto; cero, negativos, decimales, texto y
  valores sobre el tope se rechazan nombrando la variable; el largo menor que el corto se rechaza
  también contra el valor por defecto del otro. Se comportan igual que `DATABASE_POOL_MAX`.
- **Con la máquina cargada**, dentro del turno del control: cuatro vueltas de las pruebas del PR con
  36 procesos de carga, y tres vueltas de las suites enteras de `@mixto/db` y `@mixto/platform` con
  24 (carga de la máquina entre 30 y 60). Las pruebas de este PR pasaron todas las veces.
- **Lo que el PR afirma de sus pruebas se reproduce.** Con el pool de main caen 13 de las 16 de
  `pool.test.ts`, la de tareas y la del almacén. Los siete cambios de "Pruebas" hacen caer lo que
  dice: sin el oyente de error, la del corte de golpe; leyendo el alcance al entregar la conexión,
  las dos del pool de 1 y la de las migraciones; al vencer solo rechazar, sin cerrar, la de lo que
  sigue por esa conexión (y la de la transacción); `runMigrations` sin `"none"`, la suya; el
  corredor sin alcance, la de tareas; `replaceTable` sin envolver, la del almacén; `getDb` sin los
  plazos, las cuatro de `db.test.ts`. La revisión sumó nueve cambios más, y cae alguna prueba con
  siete: el plazo corto ignorado (9 de `pool.test.ts`, 2 de `db.test.ts`, la de tareas y la del
  almacén), el plazo largo ignorado (solo la de `db.test.ts`), `withQueryDeadline` sin esperar
  adentro, sin plazo para pedir conexión, sin `end()` al vencer, sin señales de vida y sin la regla
  entre los dos plazos. Los dos que no hacen caer ninguna son los menores 1 y 2.
- Ninguna prueba ni plazo que ya existía se aflojó: el PR solo agrega pruebas.

### Menores (van a issue, no se arreglaron aquí)

1. **Solo `replaceTable` tiene prueba del plazo largo en el almacén.** Con `dropTable`,
   `dropConnection` y `openSession` sin envolver en `onLongDeadline`, compila y las 404 pruebas del
   almacén pasan. "Uno nuevo que no se nombre no compila" vale para un miembro que falta, no para
   uno nombrado sin su alcance.
2. **Cortar el socket a mano en `expire` no lo fija ninguna prueba.** Sin
   `client.connection.stream.destroy()` pasan todas: con una sentencia en curso, el `end()` de
   `pg` 8.23 ya corta el socket. La línea protege de un cambio de `pg`; hoy no hace nada.
3. **Las pruebas ponen a lo sano a correr contra un plazo de 300 ms** (`pool.test.ts`: `select 1`,
   `begin`, `insert` y abrir una conexión; `jobs.test.ts`: tomar la tarea y cerrar su corrida;
   `db.test.ts`, con 1 s). No dieron rojo con la máquina cargada (arriba), pero es una holgura, no
   una garantía: un proceso ocupado 400 ms corta una sentencia sana que ya había respondido,
   porque al volver Node atiende primero el reloj y después la red (medido). Las pruebas de la
   revisión del ADR 0083 lo evitan dejando el plazo corto solo para lo que no responde.
4. **El plazo cuenta desde que la sentencia se pide, no desde que sale.** Dos sentencias a la vez
   por la misma conexión comparten el reloj: dos de 200 ms con plazo de 300 ms dentro de una
   transacción, y la segunda se corta (medido). `datasets.ts` pide varias a la vez por una
   transacción (`Promise.all` sobre `tx`).
5. **El alcance vale al pedir la conexión, también hacia adentro.** Una conexión o una transacción
   pedida en lo corto sigue corta aunque después corra algo dentro de
   `withQueryDeadline("long", …)` (medido), y al revés. Hoy nadie lo hace: el almacén pide sus
   conexiones adentro de su alcance. Queda como cuidado para "Para las tareas que siguen", sin
   prueba que lo fije.
6. **Lo que un alcance largo deja armado sigue largo.** Un reloj armado dentro de una tarea corre
   con el plazo largo (medido), y la fuente de filas de `replaceTable` también. Hoy son cosas que
   terminan con su trabajo; algo que quedara vivo en el proceso (un intervalo que parte dentro de
   una tarea) correría largo para siempre.
7. **`client.query({ text, callback })`**, con la función de vuelta dentro del pedido, no devuelve
   promesa y queda sin plazo. Nada de la app lo usa; drizzle y `pool.query` pasan por los caminos
   con plazo.
8. **Los comandos de consola** (`migrate`, `reset-link`) siguen sin los plazos de la configuración,
   y el comentario de `readJournal` (`migrate-check.ts`) dice que el pool no tiene plazo para
   conectar. Los dos ya estaban en "Queda abierto" del PR.
9. **`apps/web/.env.example`**: la revisión no lo pudo leer (las sesiones no leen archivos `.env`).
   `deploy-config.test.ts` comprueba que trae las cuatro variables y que con ellas la app arranca;
   que sus valores sean los por defecto queda sin comprobar.
