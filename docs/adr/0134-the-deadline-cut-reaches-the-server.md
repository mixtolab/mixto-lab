# 0134. El corte por plazo llega al servidor

Fecha: 2026-11-24. Estado: aceptada, revisada (ver "Cambios de la revisión"). Arreglo
(N4, con revisión propia), que salió de la revisión del
[ADR 0088](0088-the-database-pool-cuts-what-does-not-answer.md)
("Cambios de la revisión", grave 2). Toca el pool que usa toda la app (`packages/db/src/pool.ts` y
`client.ts`). Ninguno de los dos está en `docs/templates/sensitive-routes.md`. Cambia lo que el ADR
0088 decía que pasa al vencer un plazo; allí queda una nota que remite aquí. Lo marcado como
propuesta no estaba pedido.

## Qué pasaba

Al vencer el plazo de una sentencia, el pool cerraba la conexión de su lado y soltaba su lugar al
instante. El servidor no se enteraba mientras la sentencia corría o esperaba un candado. La revisión
del ADR 0088 lo midió con un pool de 2, un plazo de 300 ms y una tabla tomada por otra sesión. Doce
`insert` sueltos fallaron con el error del plazo y dejaron 12 procesos en el servidor. Al soltar la
tabla, las 12 filas quedaron escritas. Con la red muerta, la sesión cortada quedaba quieta en su
transacción, con sus candados, hasta que el servidor la daba por muerta.

## Decisión

### 1. Al vencer, la conexión se retira, y el corte se entrega antes de cerrarla

Quien pidió la sentencia recibe su error al vencer el plazo, como antes, sin esperar nada más. Lo
que se pida después por esa conexión falla con el mismo error, sin llegar a la base, también como
antes. Lo nuevo es el **retiro** de la conexión, que corre aparte y nunca falla hacia quien llamó:

1. **El pedido de corte**, el del protocolo de Postgres, por un socket aparte. Es un paquete de 16
   bytes con el número de proceso y la clave que el servidor le dio a esa conexión al abrirla, como
   en el pool de lectura del almacén ([ADR 0069](0069-cancellation-with-its-row-and-on-the-server.md),
   punto 4). Queda **entregado** cuando el otro lado cierra ese socket: Postgres lo cierra cuando ya
   lo atendió, y un intermediario de conexiones, cuando ya lo pasó. Tiene su plazo
   (`cancelTimeoutMs`, 5 s por omisión). Si no se entrega (el socket falla o vence el plazo), queda el
   aviso `db.cancel_failed` en el registro y el retiro sigue.
2. **El cierre, recién con el pedido entregado** (o a su plazo). Primero espera a que la base conteste
   la sentencia en curso: con el error del corte, o con su resultado si alcanzó a terminar. Después se
   despide con `end` de `pg`: sin sentencia en curso, `end` manda el aviso de cierre y espera a que el
   servidor cierre su lado. Todo este paso tiene su plazo (`closeTimeoutMs`, 2 s por omisión). Al
   vencer, se corta el socket y queda el aviso `db.cancel_failed` (de la revisión): el servidor no
   soltó la conexión, y lo que corría puede seguir ahí.

**Por qué en ese orden.** Pedir el corte a la par del cierre ya se probó en este repo, y la revisión
del ADR 0069 lo marcó grave. Detrás de un intermediario de conexiones, el pedido se pierde siempre:
el intermediario lo reconoce por la conexión del cliente, y esa conexión ya se cerró. Contra Postgres
directo no se nota, porque Postgres no mira esa conexión para atender el corte.

### 2. El lugar vuelve cuando el servidor soltó la conexión

**De las dos opciones del issue, la primera, y un paso más.** El lugar de la conexión en el pool sigue
tomado hasta que termina el retiro. Con el pedido entregado, eso es cuando el servidor cerró su lado
después del aviso de cierre. El servidor cierra ese socket recién cuando su proceso ya se fue, así
que **el servidor nunca tiene más conexiones de este pool que el tope** (`DATABASE_POOL_MAX`), como
antes del ADR 0088. Es lo medido: las pruebas cuentan los procesos del servidor en el instante en que
el pool suelta el lugar, sin esperar, y no queda ninguno (ver "Pruebas").

El pool de lectura del almacén devuelve el lugar al entregar el pedido, y por unos milisegundos puede
tener una conexión de más por cada una que se está cortando (ADR 0069, "Queda abierto"). Aquí se
espera también la respuesta de la base y el cierre, que es lo que aquel ADR dejó como el arreglo de
fondo. Cuesta milisegundos más por cada sentencia cortada con la red sana.

**Cómo.** `pg-pool` saca la conexión de su cuenta al soltarla, antes de cerrarla: soltarla al
instante dejaría abrir otra en su lugar. El pool le da a cada conexión prestada un `release` que,
si la conexión venció, la entrega a `pg-pool` recién al terminar el retiro, y con el error del plazo:
drizzle la suelta sin error, y así `pg-pool` la descarta. Hasta entonces `pg-pool` la cuenta entre
las suyas. Quien pide una conexión mientras tanto espera, con el plazo de pedir conexión. `pool.end()`
espera los retiros.

**Si vence un plazo del retiro** (el pedido no llegó, o el servidor no cerró a tiempo), el socket se
corta y el lugar vuelve. El proceso del servidor puede seguir hasta que su sentencia termine o hasta
que note que el cliente se fue (punto 4). Por ese rato, **el servidor tiene una conexión de este pool
más que el tope por cada retiro que terminó así**, como pasaba antes de este arreglo con todas. Pasa
cuando:

- la red murió. Entonces la instancia tampoco puede abrir conexiones nuevas por esa red, así que no se
  le juntan conexiones al servidor: queda la que ya estaba;
- el pedido no llega aunque la red esté sana (un cortafuegos que no deja pasar una segunda conexión,
  o un intermediario que tira el pedido). Cada sentencia cortada deja su proceso hasta que termina. Un
  intermediario de conexiones pone además su propio tope hacia el servidor.

En los dos casos queda el aviso `db.cancel_failed` en el registro: al vencer el plazo de entregar el
pedido, y otra vez al vencer el del cierre. El protocolo no confirma la entrega, así que un
intermediario que cierra el socket del pedido sin pasarlo se ve igual que uno que lo pasó: ahí el
aviso que queda es el del cierre (de la revisión; antes no quedaba ninguno). Pasado el plazo del
retiro, la conexión cuenta para el `max_connections` del servidor y no para el tope del pool.

**Los plazos del retiro y el de pedir conexión.** Con la red muerta, un lugar tarda en volver a lo más
5 s + 2 s = 7 s. Es menos que el plazo de pedir conexión por omisión (10 s): quien espera ese lugar lo
recibe dentro de su plazo. Si una instalación baja `DATABASE_CONNECT_TIMEOUT_SECONDS` de 7, quien
espera falla con el error de siempre (`timeout exceeded when trying to connect`). Es un error a la
vista; no se pierde nada.

### 3. Una sentencia a la vez por una conexión con plazo

`pg` encola las sentencias que se le piden a una conexión mientras otra está en curso, y manda la
siguiente cuando la base contesta la anterior. Con la conexión abierta hasta entregar el pedido de
corte, la siguiente saldría **después** del corte: una sentencia que ya respondió con error llegaría
a la base y, suelta, quedaría escrita. Antes no pasaba porque el cierre cortaba el socket al instante.

Ahora el pool le pasa a `pg` una sentencia a la vez por cada conexión con plazo, y las demás esperan
en una fila propia. Al vencer la conexión, las de la fila fallan con el mismo error sin llegar a la
base. El plazo de cada una sigue contando desde que se pide, como antes (ADR 0088, menor 4). Las
conexiones sin plazo (las migraciones) siguen con la fila de `pg`: ninguna vence.

**La que sigue sale recién cuando `pg` puede mandarla** (de la revisión). `pg` contesta el error de
la base apenas llega, antes del aviso de que la base está lista para otra sentencia, y lo que se le
pida en ese rato lo guarda en su fila hasta que llega el aviso. Después de una sentencia que la base
contestó con un error, la siguiente espera en la fila del pool hasta que `pg` avisa que quedó libre
(`drain`) o que la conexión terminó (`end`). Así `pg` nunca tiene una sentencia guardada sin mandar,
y vencer la conexión alcanza siempre a todo lo que no salió.

### 4. La sesión le dice al servidor que suelte a un cliente que se fue

Para cuando el pedido de corte no llega. Cada conexión del pool pone en su sesión, al abrirse:

| Ajuste                                | Por omisión | Por qué ese valor                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `idle_in_transaction_session_timeout` | 60 s        | Las transacciones de la app solo hablan con la base (lo revisó el ADR 0088 en las que toman filas; este arreglo miró por encima las demás): entre dos sentencias pasan milisegundos. Un minuto deja un margen de mil veces, y suelta en un minuto los candados de un cliente muerto. Mientras, lo que los espera falla a su plazo (30 s lo corto), a la vista |
| `tcp_keepalives_idle`                 | 30 s        | Los mismos que pone la transacción de migrar (ADR 0054). El servidor nota un cliente que desapareció sin cerrar a los 30 s sin tráfico más tres avisos cada 10 s: un minuto, en vez de las dos horas del sistema. Además de los candados, una conexión quieta de una instancia muerta ocupa un lugar del `max_connections`                                    |
| `tcp_keepalives_interval`             | 10 s        |                                                                                                                                                                                                                                                                                                                                                               |
| `tcp_keepalives_count`                | 3           |                                                                                                                                                                                                                                                                                                                                                               |

El plazo ocioso se puede cambiar al abrir la base (`idleInTransactionTimeoutMs`, como los del retiro):
lo usan las pruebas. No hay variable de configuración nueva. Una transacción que deba quedar quieta
más de un minuto pone el suyo con `set local`, como ya hace `reseal.ts`.

**Qué cubren y qué no.** Los dos sirven para una sesión **quieta**, en una transacción o fuera de ella:
la base está esperando leer del cliente, y nota que se fue. Una sesión que corre una sentencia, o que
espera un candado, no lee su socket: nota que el cliente se fue recién cuando la sentencia termina.
Ese caso lo cubre el pedido de corte, y si el pedido no llega (red muerta), la sentencia sigue hasta
terminar. Si es una escritura suelta, queda escrita aunque quien la pidió recibió error ("Queda
abierto" del PR). `client_connection_check_interval` cubriría ese caso en los sistemas que lo
admiten: es propuesta (abajo).

**Van con una sentencia al abrir, no como parámetros del arranque.** Un intermediario de conexiones
rechaza los parámetros de arranque que no conoce, y la app puede entrar por uno
(`docs/installation.md`, el modo serverless). Van dentro del `connect` de la conexión, antes de
entregarla a `pg-pool`: así los cubre el plazo de pedir conexión. Si la base no admite alguno, se
pone uno por uno y se sigue sin ese. Si falla por otra causa, la conexión se cierra y pedirla falla
con ese error.

**Detrás de un intermediario de conexiones en modo transacción, estos ajustes no alcanzan** (de la
revisión, medido con PgBouncer 1.26.1). La sentencia de abrir los deja en la conexión del
intermediario a la base que la atendió. Una que el intermediario abre después no los tiene: en la
medición tenía el plazo ocioso en `0`, y una transacción quieta 4 s con plazo de 1,5 s no se cortó.
Ahí el plazo va en el intermediario (su propio plazo para una transacción quieta) o en el rol de la
base (`alter role … set idle_in_transaction_session_timeout`), que vale para toda conexión que el
intermediario abra con ese rol. Lo dice `docs/installation.md`. Con conexión directa, o con un
intermediario en modo sesión, cada conexión del pool es una sesión de la base y los lleva.

### Lo que no cambia

- Quien llama recibe el error del plazo al vencer, con el mismo motivo y el mismo plazo.
- Una transacción cortada no se confirma nunca.
- Las migraciones siguen sin plazo de sentencia (ADR 0054), y su turno es una espera de candado:
  activa, no quieta, así que el plazo ocioso no la alcanza.
- Sin plazos (los comandos de consola, las pruebas), el pool es el de antes, con sus señales de vida.
  Su sesión lleva igual los ajustes del punto 4.

## Qué se supone, y qué pasa si falla

- **Que el servidor, o el intermediario, acepta una segunda conexión para el pedido de corte.** El
  pedido no abre sesión, no pide clave ni ocupa un lugar, y Postgres lo atiende aunque esté lleno. Si
  no se puede entregar, vale lo del punto 2: aviso, el lugar vuelve a los plazos del retiro, y lo que
  corría sigue en el servidor hasta que termina, como antes de este arreglo. Una sentencia suelta que
  seguía puede quedar escrita: es una escritura entera que la app pidió. No se pierde ni se corrompe
  nada.
- **Que quien recibe el pedido cierra ese socket recién cuando ya lo atendió.** Así lo hace Postgres
  16, y así lo hace PgBouncer 1.26.1, medido en la revisión del ADR 0069. Si un intermediario lo
  cerrara antes de pasarlo, o lo cerrara sin pasarlo, la conexión podría cerrarse antes de que el
  pedido llegue: vale lo del punto anterior, con el aviso del cierre en vez del de la entrega.
- **Que el servidor cierra la conexión recién cuando su proceso se fue.** Lo miden las pruebas (en
  el instante en que el pool suelta el lugar, el servidor ya no tiene el proceso). Si una versión
  cerrara antes, el tope valdría al rato, por milisegundos, como en el pool de lectura.
- **Que `pg` guarda el número de proceso y la clave en `processID` y `secretKey`.** `@types/pg` no
  los declara: se leen con `Reflect.get` y se revisan. Si una versión los cambia, no se manda ningún
  pedido, queda el aviso `db.cancel_failed` en cada corte, y vale lo de no entregado. La medición de
  los doce `insert` lo nota.
- **Que el pedido de corte va sin cifrar**, como el del pool de lectura (ADR 0069): lleva el número de
  proceso y la clave de una conexión que se descarta, nada de la sentencia ni de la clave del rol.
- **Que el pedido no corta la sentencia de otro.** Va solo a una conexión que se descarta, y después
  del vencimiento esa conexión no manda nada más (punto 3). Si la sentencia ya había terminado, la
  base ignora el pedido.
- **Que ninguna transacción de la app queda quieta más de un minuto.** Si una lo hiciera, la base la
  corta: esa operación falla con un error a la vista y se deshace entera. No se pierde ni se corrompe
  nada; el arreglo es un `set local` en esa transacción.
- **Que la app entra directo a la base, o por un intermediario en modo sesión, o que quien instala
  detrás de uno en modo transacción puso el plazo ocioso en el intermediario o en el rol** (de la
  revisión). En modo transacción, los ajustes de la sesión quedan en la conexión del intermediario a
  la base que los recibió, que puede atender después a otro cliente del mismo usuario y base (solo
  esta app, con los mismos valores), y las demás conexiones del intermediario no los tienen. Ahí las
  señales de vida del servidor miran al intermediario, no a la instancia. Si falla (modo transacción
  y nadie puso el plazo): una transacción cuya instancia murió sin cerrar queda quieta con sus
  candados hasta que el intermediario note que su cliente se fue, como antes de este arreglo. Lo que
  espere esos candados falla a su plazo, a la vista. No se pierde ni se corrompe nada.
- **Que una conexión que falló sin plazo no vuelve al pool** (de la revisión). La fila del punto 3
  cuida las sentencias con plazo. Una sin plazo (`"none"`, solo migrar) que la base contesta con un
  error deja a `pg` esperando el aviso de lista; si esa conexión volviera al pool y se prestara con
  plazo antes del aviso, valdría la ventana del grave 1 de la revisión. Hoy no pasa: migrar suelta
  con error la conexión que falló (`client.release(failed)`), y `pool.query` suelta con el error.
- **El costo.** Una ida a la base más al abrir cada conexión (los ajustes). Con la red sana, cada
  sentencia cortada guarda su lugar unos milisegundos más.

## Pruebas

`packages/db/src/pool-cancel.test.ts`, contra Postgres. Los plazos del retiro son de horas y los
suelta la prueba (`controlDeadlines`, ADR 0115): lo sano nunca corre contra ellos.

- **La medición del issue:** pool de 2, plazo de 300 ms, una tabla tomada por otra sesión y doce
  `insert` sueltos. Después de cada corte el servidor tiene a lo más 2 procesos del pool. Al cerrar el
  pool no queda ninguno, contado en ese instante. Al soltar la tabla no queda ninguna fila. El plazo
  de 300 ms es de verdad: en ese pool lo único que se pide es lo que espera la tabla.
- **Detrás de un intermediario de conexiones** (uno de prueba que solo pasa el pedido de un cliente
  que sigue conectado, como PgBouncer): el pedido pasa, ninguno se tira, el servidor suelta la
  conexión sin que venza ningún plazo del retiro, y no queda la fila.
- **El lugar:** con dos pedidos de corte retenidos en el intermediario, quien pide una tercera
  conexión espera (`waitingCount` 1) y el servidor tiene 2 procesos. Al soltarlos, la tercera entra.
- **Dos sentencias sueltas a la vez por una conexión prestada:** las dos fallan con el mismo error y
  ninguna queda escrita.
- **El pedido que no se puede entregar** (el intermediario lo recibe y no contesta nunca): quien llamó
  recibe al vencer el error de siempre, el lugar sigue tomado hasta los plazos del retiro, queda el
  aviso, el pool vuelve a atender, y no hay excepciones sin atrapar.
- **La red muerta**, con `startStallingProxy(url, { keepServerOpen: true })`, el modo nuevo del
  intermediario de las pruebas, que no le pasa a la base el cierre del pool. Una transacción escribe
  una llave y espera una tabla tomada, todo en una sola ida a la base, así que ninguna parte sana queda
  quieta. Otra escritura suelta de la misma llave se corta a su plazo y no queda. La red de la primera
  se traba y su plazo vence. El pedido de corte entra por una conexión nueva, que la traba no alcanza:
  modela una red que murió para esa conexión y no para todas. La sentencia se corta y la sesión queda
  quieta en su transacción, con la llave tomada. El cierre del pool no llega a la base. La base corta
  la sesión sola, por su plazo ocioso (1 s en la prueba), y no queda nada escrito. Otra prueba fija
  que el modo nuevo no le pasa el cierre a la base.
- **La sesión:** cada conexión lleva los cuatro ajustes, con los valores por omisión o con otro plazo
  ocioso.

`pool.test.ts`: "lo que se pide después por esa conexión…" afirmaba que el lugar volvía al instante
de soltarla. Ahora afirma que sigue tomado mientras se retira, que quien pide espera, y que el lugar
vuelve al plazo del cierre, porque la red trabada no deja que la base la suelte.

Con el `pool.ts` y el `client.ts` de main dan rojo siete de las ocho pruebas nuevas y la cambiada
(corregido en la revisión: decía "las ocho"). La octava, "el intermediario de la red muerta no le
pasa el cierre a la base", no usa el pool: fija el modo nuevo de `test-proxy.ts` y pasa con cualquier
`pool.ts`. En la medición, el servidor tiene 3 procesos al tercer corte, con tope 2.

Cada regla rota a propósito, de a una, sin dejarlo en el repo:

| Regla rota                                                                     | Pruebas que dan rojo                                                                                                                                                        |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| El cierre a la par del pedido de corte (`stream.end()` sin esperar la entrega) | 6 de 25: "detrás de un intermediario…" (el intermediario tira el pedido), "el lugar…", "dos sentencias…", "el pedido que no…", "la red muerta…" y "lo que se pide después…" |
| El lugar vuelve al soltar la conexión, sin esperar el retiro                   | 6 de 25: "el lugar…" (el pool abre una tercera), "detrás de un intermediario…", "dos sentencias…", "el pedido que no…", "la red muerta…" y "lo que se pide después…"        |
| Sin los ajustes de la sesión                                                   | 2 de 25: "la red muerta…" (la sesión queda con la llave tomada) y "la sesión…"                                                                                              |
| Sin la fila propia: cada sentencia va directo a `pg`                           | 1 de 25: "dos sentencias…"                                                                                                                                                  |

La medición de los doce `insert` no cae con ninguna de las cuatro: contra Postgres directo, el pedido
llega aunque la conexión se cierre antes, y con la red sana el proceso se va en milisegundos. Cae con
el código de main, que no manda el pedido.

## Para las tareas que siguen

- **Propuesta:** `client_connection_check_interval` en la sesión de la app, para que el servidor
  corte una sentencia en curso cuyo cliente se fue (el caso que queda abierto del punto 4). La migración
  ya lo pone en su transacción (ADR 0054) y sigue sin él donde el sistema no lo admite. Hace falta
  una prueba en un sistema que lo admita.
- **Propuesta:** un solo código para el pedido de corte. Hoy está en `reader-pool.ts` (almacén, ruta
  sensible) y en `pool.ts`, igual. Podría vivir en `@mixto/db` y usarlo el almacén.
- Si una instalación necesita otros plazos de retiro o de sesión, van como variables `DATABASE_*`, con
  el compose del modo servidor (ADR 0088, "Cambios de la revisión", 1).
- Una transacción de la app que tenga que quedar quieta más de un minuto (esperando algo que no es la
  base) pone su `idle_in_transaction_session_timeout` con `set local`, y su porqué en su ADR.
- Las pruebas que necesiten una base que no se entera de que el cliente se fue usan
  `startStallingProxy(url, { keepServerOpen: true })`; `close()` corta también esas conexiones.

## Cambios de la revisión (2026-11-24)

Revisión propia, antes de entrar a main (Fable 5.2, esfuerzo alto), contra el Postgres 16 del hilo y
contra un intermediario de conexiones de verdad (PgBouncer 1.26.1 en modo transacción, en un
contenedor aparte). Cuatro graves, todos de mantenimiento, arreglados en la rama de la tarea: uno de
fondo, uno por la regla de las corridas y dos por la regla de lo que se supone (el PR dice qué pasa
si falla, y tiene que ser lo que pasa).

**Lo que se repitió y coincide.**

- La medición del issue: con el código de main, 12 procesos en el servidor y las 12 filas escritas al
  soltar la tabla. Con este, 1 proceso a lo más después de cada corte y ninguna fila.
- La misma medición a través de PgBouncer en modo transacción: los doce cortes, doce pedidos que el
  intermediario anota como `successfully sent cancel request`, ninguna fila y ningún aviso.
- **Un pedido de corte no corta la sentencia de otro cliente** en ese PgBouncer. Dos instancias
  compartían la única conexión del intermediario a la base. Una cortó 389 sentencias que duraban casi
  lo mismo que su plazo (unas terminaban justo antes y otras justo después), mientras la otra corría
  1627 sentencias cortas: ninguna de estas se cortó. El intermediario tiró los pedidos que llegaron
  tarde (`cancel request for idle client`). Con un PgBouncer anterior al 1.18 no se midió.
- La compuerta, sobre main 0e7992a y la punta f09a364: verde, con las mismas cifras del PR y las dos
  declaraciones.
- Las cuatro reglas rotas de a una dan rojo con las cifras de la tabla (6, 6, 2 y 1 de las 25 pruebas
  de entonces; con las de la revisión son 29).

### 1. Grave, arreglado: una sentencia que ya respondió con error salía detrás del corte

El punto 3 dice que después del corte no sale nada más por la conexión. Había una ventana donde sí.
`pg` contesta el error de la base apenas llega, antes del aviso de que la base está lista para otra
(`ReadyForQuery`); la base manda los dos por separado. El pool le pasaba a `pg` la siguiente de su
fila en ese momento, y `pg` la guardaba en la suya hasta el aviso. Si la conexión vencía en ese rato,
el pool ya no tenía esa sentencia en su fila: respondía con el error del plazo, pedía el corte (que
no encontraba nada que cortar) y esperaba la respuesta. Al llegar el aviso, `pg` mandaba la
sentencia, y suelta quedaba escrita.

- **Reproducido** con un intermediario que retiene el aviso que sigue a un error: `select 1/0` y un
  `insert` suelto pedidos a la vez por una conexión prestada. Vence el plazo del `insert`, que
  responde con el error del plazo, y al soltar el aviso la fila queda escrita.
- Es angosta: hace falta que un plazo venza entre los dos mensajes, con otra sentencia esperando
  detrás de una que falló. Nada de la app pide hoy dos sentencias sueltas a la vez por una conexión
  prestada. Pero depende de que dos cosas no pasen a la vez, y es justo lo que la fila propia existe
  para impedir. Es de mantenimiento: la escritura que queda es entera y la app la pidió.
- **El arreglo** (`pool.ts`, `leaveWhenReady`): después de una sentencia que la base contestó con un
  error, la siguiente sale cuando `pg` avisa que quedó libre (`drain`) o que la conexión terminó
  (`end`). Hasta entonces sigue en la fila del pool, donde vencer la conexión la hace fallar sin
  llegar a la base. Con una respuesta sin error `pg` ya puede mandar otra, y con un error que no es
  de la base (la conexión se cayó) ya no sale nada: en los dos casos sigue como antes.
- **Se supone** que `pg` entrega el error de la base como `DatabaseError`. Si una versión lo
  cambiara, la ventana vuelve y la primera prueba de abajo da rojo. Y que una conexión que falló sin
  plazo no vuelve al pool ("Qué se supone").
- **Pruebas** (`pool-cancel.test.ts`, "la fila de una conexión con plazo, cuando la base contesta
  con un error"):
  - "la que espera detrás de una que falló no sale detrás del corte…": sin el arreglo da rojo, con
    la fila escrita;
  - "si la conexión se cae antes del aviso de lista, la que espera falla al tiro…": cuida el camino
    de `end`;
  - "varias a la vez dentro de una transacción, y una falla con un error de la base…": un
    `Promise.all` dentro de `db.transaction` no se cuelga ni espera su plazo, y nada queda escrito.

### 2. Grave, por la regla de las corridas: "las ocho pruebas nuevas dan rojo con main" no se reproduce

Este ADR y la bitácora decían que con el `pool.ts` y el `client.ts` de main daban rojo las ocho
pruebas nuevas y la cambiada. Dan rojo siete y la cambiada: 8 de 25. "El intermediario de la red
muerta no le pasa el cierre a la base" pasa igual, porque no usa el pool. La prueba está bien; lo
que estaba mal era la frase. Coincide con la cifra de la compuerta (9 con la de `reseal.test.ts`).
Corregido en "Pruebas" y en la bitácora.

### 3. Grave, arreglado: un pedido de corte perdido en silencio no dejaba aviso

Por la regla de lo que se supone. El PR y este ADR decían que, si el pedido de corte no se entrega,
queda el aviso `db.cancel_failed`, también con "un intermediario que tira el pedido". El pool da el
pedido por entregado cuando el otro lado cierra el socket, y eso es todo lo que el protocolo deja
saber. Un intermediario que lo cierra sin pasarlo se ve igual.

- **Reproducido** con un intermediario que cierra el socket del pedido sin pasarlo: el retiro
  esperaba el plazo del cierre y cortaba el socket, sin ningún aviso. La sentencia seguía en el
  servidor (un proceso de más que el pool no cuenta) y, suelta, quedaba escrita al soltar la tabla.
  Tampoco quedaba aviso cuando el pedido llegaba y el servidor no soltaba a tiempo.
- **El arreglo** (`pool.ts`, `closeAfterCancel`): el aviso queda también cuando vence el plazo del
  cierre (`the server did not release the connection in time`). Ese hecho sí se sabe: el servidor no
  soltó la conexión. Con el pedido que no se entrega a su plazo quedan los dos avisos.
- **Prueba:** "si el intermediario cierra el socket del pedido sin pasarlo, el retiro termina a su
  plazo y queda el aviso". Sin el arreglo da rojo, y también "si el pedido de corte no se puede
  entregar…", que ahora exige los dos avisos.
- Los ayudantes de `pool.test.ts` y `pool-cancel.test.ts` abren el pool sin mandar este aviso a la
  salida de las pruebas, como ya hacían con el del pool.

### 4. Grave, arreglado en los documentos: los ajustes de la sesión en modo transacción

Por la regla de lo que se supone. Detrás de un intermediario de conexiones en modo transacción, los
ajustes no llegan a cada conexión del servidor. El punto 4 decía que cada conexión del pool los pone
en su sesión, y `docs/installation.md`, que la base cierra sola en un minuto una sesión quieta cuya
instancia desapareció. "Qué se supone" nombraba el modo transacción sin decir qué pasa ahí.

- **Medido** con PgBouncer en modo transacción y dos instancias de un lugar cada una, con plazo
  ocioso de 1,5 s. Las dos sentencias de abrir cayeron en la misma conexión del intermediario a la
  base. Con esa ocupada, lo que pidió la otra instancia fue por una conexión nueva del intermediario:
  tenía el plazo en `0`, y una transacción quieta 4 s ahí se confirmó.
- No hay un arreglo en el pool que no dependa del modo del intermediario: un ajuste de sesión es de
  la conexión del servidor, y en modo transacción esa conexión no es de nadie. Lo que sí vale para
  toda conexión es un ajuste del rol o el plazo del propio intermediario, y eso lo pone quien instala.
- **El arreglo**, en los documentos: el punto 4 y "Qué se supone" dicen lo que pasa y qué pasa si
  falla, y `docs/installation.md` dice qué poner detrás de un intermediario en modo transacción.
  **Propuesta:** que el arranque en modo serverless compruebe el plazo ocioso que ve una conexión
  nueva y avise si es `0`.

### Lo que se miró y no cambió

- Las transacciones de la app y el plazo ocioso de un minuto: se revisaron todas las de
  `db.transaction` y las que toman una conexión a mano (el almacén, migrar, el recifrado). Ninguna
  espera algo de afuera entre dos sentencias. La carga del almacén lee la fuente lenta entre
  sentencias sueltas, fuera de la transacción del cambio de tabla.
- El aviso `db.cancel_failed` lleva el mensaje del sistema, que trae la dirección y el puerto de la
  base cuando el socket del pedido no conecta (`connect ECONNREFUSED …`), como ya los lleva
  `db.pool_error`. No lleva usuario ni clave.
- `processID` y `secretKey` se leen con `Reflect.get` y se revisan: sin `any` ni `!`.
- Una ráfaga de plazos vencidos con el pedido sin entregar deja cada lugar tomado 7 s más (5 + 2).
  Quien espera un lugar lo recibe dentro de su plazo de 10 s; no hay un camino donde el lugar no
  vuelva: los dos pasos del retiro terminan por su plazo.

## Cambios en otros ADR

- [0088](0088-the-database-pool-cuts-what-does-not-answer.md): nota con fecha al principio, y la
  tabla, "Un plazo propio, que cierra la conexión" y "Qué supone" dicen lo que pasa ahora.
