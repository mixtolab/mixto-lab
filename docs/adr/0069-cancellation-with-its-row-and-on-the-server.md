# 0069. La baja con su fila, el plazo ocioso y cancelar en el servidor

Fecha: 2026-11-20. Estado: aceptada, revisada (ver "Cambios de la revisión" y, del punto 5,
"Cambios de la revisión"). Arreglo de otro pendiente (N4) y otro cambio (N3), en
un solo PR porque tocan la misma sesión del almacén. Cambia el contrato del almacén de la tarea 16
([ADR 0033](0033-materialization-store.md) y [0064](0064-files-each-connection-has-its-own-tables.md)):
`dropTable` recibe lo que la cuenta hace con la baja. Toca una ruta sensible
(`packages/platform/src/materialization/`). Lo marcado como propuesta no estaba pedido.

Lo pedido, en cuatro puntos:

1. **La baja y la carga a la vez.** La fila y la tabla quedan siempre de acuerdo, sin que la fila
   quede tomada mientras se habla con el almacén.
2. **La carga vieja que sigue viva.** Una recarga dada por abandonada que en verdad sigue viva no
   deja en el almacén una tabla sin su fila. Sin depender de cuánto tarda nada.
3. **El plazo ocioso.** Una consulta que pone `idle_in_transaction_session_timeout` en 0 no apaga
   el plazo que promete la sesión.
4. **Cancelar corta en el servidor.** Con el tope en 2, cancelar varias lecturas largas
   deja, al rato, no más conexiones de lectura que el tope. Sin los `pg_terminate_backend` de las
   pruebas.

## Decisión

### 1. La tabla y la fila se van juntas

**Qué pasaba.** `removeMaterialization` leía la fila, quitaba la tabla y después, en otra
transacción, borraba la fila si todavía nombraba la carga leída. Si entre la lectura y la baja una
recarga ponía su tabla, la baja se la llevaba y la recarga dejaba la fila lista: fila sin tabla.
La ventana crecía con una lectura larga, porque quitar la tabla la espera hasta 30 segundos.

**Qué se hizo.** Quitar la tabla y quitar la fila son ahora una sola transacción del almacén, con
el candado de la conexión (`connection/<id>`). Es el mismo candado con que `replaceTable` revisa
que la fila todavía nombre su carga antes de poner su tabla.

- `dropTable(owner, table, { account })`. Dentro de su transacción, el almacén:
  1. quita la copia del esquema anterior, si la hay, y la tabla. Aquí espera a quien la lee;
  2. corre el paso de la cuenta con esa misma transacción (`account(tx)`);
  3. confirma.

  Si el paso falla, se deshace todo: la tabla vuelve y el error sale tal cual, sin pasar por los
  errores del almacén.
- El paso de la cuenta (`service.ts`) borra la fila solo si todavía nombra la carga que se leyó,
  la misma conexión y el mismo nombre, y anota `materialization.deleted` con la fila borrada. Si
  no borra ninguna, es `conflict` (`loading`): una carga tomó el nombre y manda ella.
- Si el almacén vuelve sin haber corrido el paso, `removeMaterialization` responde `internal`: un
  almacén que quita la tabla sin la fila es una falla, y se dice (propuesta).

**La fila no queda tomada mientras se habla con el almacén.** La espera larga (una lectura que
tiene la tabla) es antes del paso de la cuenta, con la fila libre. Una carga puede tomarla en ese
rato, y entonces el paso no encuentra la fila y se deshace todo. La fila queda tomada solo desde
el `delete` hasta la confirmación, y en ese tramo se escriben la fila y la auditoría, sin esperar
a nadie del almacén. Lo que la toma por otro lado son transacciones cortas de la cuenta (tomar el
nombre, cerrar una carga), que no esperan nada del almacén: no se pueden esperar en círculo.

**Lo que queda cubierto:**

- una carga entera entre la lectura y la baja: `conflict`, y su tabla y su fila quedan;
- una carga que tomó el nombre y no terminó: `conflict`, y lo cargado antes se sigue leyendo
  hasta que la carga pone lo suyo;
- la carga vieja que sigue viva (punto 2).

**Descartado:**

- **Que `dropTable` exija el número de carga** (la propuesta y del ADR 0064). Solo, no
  alcanza. Después de una carga fallida, la fila lleva el número de la fallida y la tabla el de la
  anterior buena, así que la baja necesitaría otra regla para quitarla. Y el caso de la carga vieja
  sigue abierto: la fila y la tabla se siguen yendo en dos pasos.
- **Reclamar la fila como si fuera una carga** (ponerla `loading` con un número de baja y después
  quitar). Si algo se corta en medio, la fila queda "cargando" una hora. Además, la conversión del
  formato anterior mira esas filas.
- **Tomar la fila (`for update`) durante `dropTable`.** Es lo que el issue y el ADR 0056 no
  permiten: la fila quedaría tomada mientras se espera a quien lee.

### 2. La carga vieja que sigue viva

Con lo del punto 1, una baja y una carga, por más vieja que sea, solo se pueden dar en dos
órdenes, porque las dos van con el candado de la conexión:

- **la carga pone su tabla antes.** Si la fila todavía la nombra, la baja se lleva la tabla y la
  fila juntas, y la carga, al cerrar, no encuentra su fila (`conflict`). Si la fila nombra otra
  carga, la baja se deshace;
- **la baja va antes.** La carga llega a poner su tabla, revisa la fila con el candado tomado, no
  la encuentra y no pone nada.

No hay plazo en el medio: da igual cuánto tarde cada una.

**Toda transacción del almacén va en `read committed`**, diga lo que diga la base o el rol
(`begin isolation level read committed`). No estaba pedido (propuesta), pero sin esto el punto 2
depende de cómo esté configurada la base. Lo que se revisa con el candado tomado (si la fila
todavía nombra la carga, si la conexión se borró) tiene que ver lo que confirmó quien tenía el
candado antes. En `repeatable read`, la foto se toma con la primera sentencia, que es la que pide
el candado, antes de esperar. Si quien opera deja la base o el rol en `repeatable read`
(`default_transaction_isolation`), la carga vieja vería la fila que la baja ya quitó y dejaría su
tabla sin fila. Con la base en `repeatable read` y sin este cambio, la prueba falla así ("una tabla
sin su fila"). Vale para todas las transacciones del almacén (`inTransaction` y `prepare`, que
revisa `isGone` igual). Con la base como viene, ya era `read committed`: para ella no cambia nada.

### 3. El plazo ocioso

La sesión fijaba el plazo ocioso antes de cada tanda, y la base lo cuenta cuando la tanda termina
y la transacción queda esperando. Una consulta que lo ponía en 0 mientras entregaba filas dejaba
la transacción abierta sin plazo.

Ahora el pedido de cada tanda es: fijar los dos plazos, `fetch` y fijar de nuevo el plazo ocioso.
Va todo en un mismo pedido. Entre la tanda y el plazo que la sigue, la transacción nunca queda
esperando sin él. La consulta corre solo dentro del `fetch`, así que nada suyo corre después. En el
pedido van solo números y el nombre fijo del cursor, nada de la consulta. De la respuesta se toma
el resultado del `fetch` (`fetchedOf`), no el último.

**Una tanda que falla se deshace en seguida** (lo que el ADR 0059, punto 6, dejaba para otro cambio;
el issue no lo pedía, así que va como propuesta).
Si la tanda falla, lo que sigue en el pedido no corre: la transacción queda abortada, la base suelta
sus tablas y los `set local` vuelven atrás, también el plazo ocioso, que queda en el de la base
(sin plazo, si la base no lo fija). Antes, la primera tanda que fallaba se deshacía en seguida,
pero una de las siguientes esperaba a que quien leía cerrara el cursor, y si no lo cerraba la
transacción quedaba abierta sin plazo. Ahora toda tanda que falla deshace la transacción antes
de devolver el error.

### 4. Cancelar corta en el servidor

**De las dos opciones del issue, la primera: cortar lo que corre**, que es lo que hace
`pg_cancel_backend`. **Propuesta: no por `pg_cancel_backend`, sino por el pedido de corte del
protocolo de Postgres**, el mismo que manda cualquier cliente de Postgres al cancelar. Los dos
llegan a lo mismo en el servidor (la base interrumpe la sentencia de ese proceso); cambia el
camino. Por qué el camino, abajo. Al soltar una conexión con error (una lectura cancelada, una
conexión perdida), el pool del almacén (`reader-pool.ts`):

- manda por un socket aparte un paquete de 16 bytes: el largo, el código del pedido de corte, y el
  número de proceso y la clave que el servidor le dio a esa conexión al abrirla;
- guarda el lugar de la conexión hasta que termina de cerrar (`closeKeepingSlot`), como ya lo
  hacía con todos los demás cierres (ADR 0045), en vez de soltarlo antes de cerrar (propuesta).
- espera a lo más 5 segundos a entregar el pedido (`cancelTimeoutMs`, propuesta), y recién con el
  pedido entregado cierra la conexión (de la revisión; el PR la cerraba a la par).

El pedido va solo a una conexión que se descarta: si llega tarde, no corta la consulta de otro.

**El tope en el servidor vale al rato, no en cada instante.** Con una consulta en curso, la
librería `pg` no manda el aviso de cierre: corta el socket (`client.end()` lo hace así para no
quedar colgada), así que el lugar vuelve apenas el pedido de corte quedó entregado. El proceso del
servidor se va cuando atiende el corte. Por ese rato, que son milisegundos, el servidor puede
tener una conexión de lectura más que el tope por cada conexión que se está cortando. Medido en la prueba, con muestras cada 2 ms durante las seis cancelaciones:
nunca hubo más de una conexión de lectura a la vez, porque la conexión nueva tarda más en entrar
que la vieja en irse. Esperar a que el servidor contestara el corte antes de soltar el lugar
queda abierto (ver "Cambios de la revisión": se puede hacer sin partes privadas de `pg`).

**Por qué no `pg_cancel_backend`:**

- pide una sesión más, con su entrada por clave. Con el tope lleno, o el servidor lleno, puede no
  haber lugar, y es justo cuando más hace falta cortar;
- necesita el número de proceso del servidor. Detrás de un intermediario de conexiones en modo
  transacción, ese número es el de una conexión del intermediario que puede estar ya sirviendo a
  otro: se cortaría la consulta de otro;
- el pedido del protocolo no abre sesión ni ocupa un lugar, el servidor lo atiende aunque esté
  lleno, y un intermediario que lo atiende (es lo común) lo pasa a la conexión que corresponde.

**Por qué no `client_connection_check_interval`:**

- cualquier usuario lo puede cambiar (`context = user`, comprobado en Postgres 16.16): la consulta
  se lo apaga con `set_config`, igual que el plazo ocioso, y habría que fijarlo de nuevo en cada
  tanda;
- detrás de un intermediario, el que se va es el cliente del intermediario. La conexión del
  intermediario al servidor sigue, y el servidor no nota nada;
- depende de cada cuánto se revisa: es un plazo más.

**El costo.** Poco. Con una consulta en curso, el lugar vuelve cuando el pedido de corte quedó
entregado (milisegundos) y, si no se puede entregar, a su plazo (`cancelTimeoutMs`). Sin consulta en curso (una conexión que se perdió, por
ejemplo), quien espera un lugar espera además el cierre normal, que tiene su plazo de 2 s. El ADR
0045 soltaba el lugar antes de cerrar porque esperar ese cierre frenaba a los demás sin acortar lo
que seguía corriendo. Ahora lo que acorta lo que sigue corriendo es el corte.

### 5. El paso de la cuenta al cargar (2026-11-22)

Lo marcado como propuesta no estaba pedido.

**Qué pasaba.** `materialize` cambiaba la tabla en el almacén (`replaceTable`) y, en otra
transacción, dejaba la fila `ready` con sus columnas, su cuenta, su hora y su origen
(`resource_load`). Si el proceso moría entre las dos, la tabla era la nueva y la fila describía la
anterior (o, en una primera carga, había una tabla consultable cuya fila no estaba `ready`, y una
carga nueva con ese nombre la tomaba sin avisar). La fila quedaba `loading` hasta el relevo de la
hora y el refresco siguiente volvía a leer con las opciones de antes: el cambio pedido se revertía
sin aviso. Lo mostró la revisión de la tarea 28 (ADR 0091).

**Qué se hizo.** El mismo paso que ya tenía la baja: `ReplaceTableRequest.account` es lo que la
cuenta hace con la carga. Recibe la transacción del cambio y lo que quedó cargado (`rowCount` y
las columnas guardadas), y `replaceTable` lo corre **al final de la transacción que cambia la
tabla**, con los mismos candados (la conexión y la tabla), después de `drop`, `rename`, `grant` y
el número de carga. `materialize` le pasa el `update` a `ready` y el registro de auditoría. Se
confirman las dos cosas o ninguna:

- si el proceso muere en cualquier punto, queda la carga anterior entera, con su fila (sus
  columnas, su cuenta, su hora y su origen), o la nueva entera. Nunca la tabla de una con la fila
  de otra;
- si el paso falla (la fila ya no nombra esta carga, un documento que no se pudo guardar, la base
  de la cuenta), la tabla anterior queda y el error sale tal cual (no pasa por `toStoreError`,
  como en la baja). La fila queda `failed` con el error y con lo anterior, salvo que ya sea de
  otra carga: esa no se toca (de la revisión);
- en una primera carga que no llega a confirmar no hay tabla, y la fila no dice que haya una
  carga terminada: el aviso `table_exists` ve siempre lo que hay. Desde que hay una tabla de la
  cuenta hay una fila lista, y al revés;
- va al final de la transacción, donde se espera a quien lee la tabla: la fila no queda tomada
  mientras tanto (como en el punto 1);
- no cambia `begin`, `lock_timeout` ni los plazos largos del almacén (ADR 0088): la transacción
  es la misma, con una sentencia más.

**Propuesta: si el almacén confirma y la respuesta se pierde** (la conexión cae al confirmar),
`replaceTable` rechaza con el cambio ya confirmado, y la fila ya está `ready` con la tabla nueva.
El `catch` de `materialize` pasa a `failed` solo una fila que sigue `loading` con el número de esta
carga; si ya está `ready` con ese número, la carga terminó y se devuelve esa fila. Antes habría
dejado `failed` una fila que describe la tabla nueva.

**Qué se supone y qué pasa si falla.**

- Que el almacén de Postgres viva en la misma base que la cuenta (igual que la baja). Si no,
  el paso no encuentra `materialization` y falla: la tabla anterior queda, la carga falla y no se
  puede cargar hasta corregirlo. No se pierde nada.
- Que el proceso muera **antes** de cambiar la tabla (leyendo, armando la tabla de espera): la
  fila queda `loading` hasta el relevo de la hora, con la carga anterior intacta. No cambió, es
  coherente con el punto 1 y no se pierde nada.
- Un almacén que cambie la tabla sin correr el paso es una falla del almacén: `materialize` dice
  `internal`, como `removeMaterialization`.

**Se prueba** en `service.test.ts` ("la fila de una carga y su tabla se confirman juntas", más la reproducción del issue sin `skip`) y en la suite de conformidad
(`materialization-conformance.ts`, que toda implementación pasa). Con el código de antes fallan la
reproducción, cuatro de las cinco pruebas nuevas de `service.test.ts` y el caso de la suite de
conformidad. La quinta ("si otra carga tomó el nombre mientras esta corría…") pasa igual: la para
la mirada que el almacén ya hacía, no el paso nuevo (corregido en la revisión; antes decía que
todas fallaban). Las que sumó la revisión están en "Cambios de la revisión".

## Qué se supone y qué pasa si falla

- **El almacén de Postgres vive en la misma base que la cuenta** (ADR 0033; `factory.ts` le da el
  pool de la app). Si se armara con otra base, el paso de la cuenta no encuentra
  `materialization`, falla y la baja se deshace entera: la tabla y la fila quedan. No se pierde
  nada; la baja no se puede hacer hasta corregirlo.
- **`replaceTable` revisa la fila con el candado de la conexión tomado antes de poner su tabla**
  (ya era así). Es lo que impide que una carga ponga su tabla después de la baja. Lo cuida la
  prueba de la carga vieja.
- **El proceso puede caerse en cualquier momento de la baja.** La transacción se deshace: la tabla
  y la fila quedan como estaban. Si se cae con la confirmación en vuelo, o se fueron las dos o
  quedaron las dos.
- **El servidor, o el intermediario, atiende el pedido de corte.** Si no se puede entregar (la
  conexión falla o vence su plazo), queda en el registro (`materialization.reader_cancel_failed`).
  Si se entrega y alguien lo tira (un intermediario que no lo pasa), no se nota. En los dos casos
  el lugar vuelve igual, y lo que corría termina con su plazo, como antes del arreglo: por ese rato
  el servidor tiene una conexión de lectura más que el tope por cada pedido perdido (con tope 2 y
  seis pedidos perdidos seguidos, la revisión contó seis). Es una lectura en una transacción de
  solo lectura: no hay datos que perder. Lo prueba "si el pedido de corte no llega…".
- **Quien recibe el pedido de corte cierra ese socket recién cuando ya lo atendió** (de la
  revisión). Así lo hace Postgres (16.16) y así lo hace PgBouncer (1.26.1), que lo cierra cuando ya
  lo pasó a la base: es lo medido. El pool cierra la conexión cuando ve ese cierre. Si un
  intermediario cerrara ese socket antes de pasar el pedido, la conexión se cerraría primero y el
  pedido se podría perder: vale lo de arriba, lo que corría termina con su plazo. No se pierde
  nada.
- **La librería `pg` guarda el número de proceso y la clave en `processID` y `secretKey`.**
  `@types/pg` no los declara: se leen con `Reflect.get` y se revisan. Si una versión los cambia de
  nombre, no se manda nada y vale lo del punto anterior. La prueba lo nota: vuelve a
  contar seis conexiones con tope 2.
- **El pedido de corte va sin cifrar**, como el de los clientes de Postgres hasta la versión 16,
  aunque la conexión de lectura vaya cifrada (la dirección sale de `DATABASE_URL`, que puede pedir
  `sslmode`). Lleva el número de proceso y la clave de una conexión que ya se descarta, nada de la
  consulta ni de la clave del rol: quien lo vea en la red solo puede cortar esa conexión. Postgres
  lo atiende igual (no pasa por `pg_hba`). Un intermediario que exige cifrado a sus clientes puede
  rechazarlo: entonces vale lo del punto anterior.

## Cómo se prueba

Contra el Postgres de prueba (16.16). Cada prueba nueva de un arreglo se corrió sobre el código
anterior y falló. La del pedido de corte que no llega es una guarda de lo que pasa si el arreglo
no alcanza. (La revisión la corrió con el pool anterior: ahí falla, porque exige que el pedido
haya salido.)

- `packages/platform/src/materialization/service.test.ts`, "la baja y una carga a la vez",
  con un almacén que corre algo justo antes o justo después de su `dropTable`. Cada una revisa
  que la fila y la tabla digan lo mismo, con el número de carga anotado en la tabla:
  - una carga entera entre la lectura y la baja: `conflict`, se sigue leyendo lo nuevo y nada se
    anota como quitado;
  - una carga que toma el nombre antes de la baja: `conflict`, se sigue leyendo lo anterior hasta
    que la carga pone lo suyo;
  - una carga de hace 61 minutos que sigue viva y termina después de la baja: no queda ni fila ni
    tabla, y la carga da `conflict`;
  - lo mismo, con la base en `repeatable read` y la carga esperando el candado de la conexión
    mientras la baja corre el paso de la cuenta. Falla quitando solo el `read committed`.
- `packages/platform/src/testing/materialization-conformance.ts` (toda implementación): si el paso
  de la cuenta falla, la tabla queda y su error sale tal cual; si sale bien, corrió una vez, con
  una transacción viva, y la tabla ya no está.
- `packages/platform/src/materialization/postgres.test.ts`:
  - una consulta que pone el plazo ocioso en 0 y deja el cursor abierto: la base cierra la
    transacción pasado el plazo (1 s) y el proceso se va;
  - una consulta que apaga el plazo ocioso y falla en la segunda tanda: sin cerrar el cursor, la
    transacción ya no está (antes quedaba `idle in transaction (aborted)`);
  - al cancelar, lo que corría se corta en el servidor en segundos, aunque la consulta se haya
    quitado el plazo y la sesión le diera un minuto;
  - si el pedido de corte no llega (un intermediario TCP delante de la base que lo tira), lo que
    corría termina igual con su plazo y el lugar vuelve: con tope 1, la lectura siguiente anda;
  - cerrar la sesión con un llamado en curso, y cancelar con el almacén andando: lo que corría se
    corta, sin `pg_terminate_backend`;
  - con el tope en 2, seis lecturas de `pg_sleep(120)` canceladas una tras otra: al rato no hay
    más de dos conexiones de lectura y nada sigue durmiendo. Sin el arreglo contaba seis.
- Los dos `pg_terminate_backend` ya no están.

**Las pruebas que cambiaron**, en `postgres.test.ts`. Ninguna afloja lo que miraba: donde antes
el plazo terminaba lo que corría, ahora el plazo es largo a propósito, para que solo el corte
pueda terminarlo a tiempo.

- "lo que queda corriendo en el servidor al cancelar termina con su plazo" (plazo de 1,5 s; el
  proceso se va en menos de 6 s) se partió en dos:
  - "al cancelar, lo que corría se corta en el servidor…": plazo de 60 s; el proceso se va en
    menos de 5 s;
  - "si el pedido de corte no llega…": la de antes tal cual (1,5 s y 6 s), con las lecturas a
    través del intermediario que tira el corte. Comprueba además que tiró exactamente un pedido y
    que el lugar vuelve.
- "cerrar la sesión con un llamado en curso…": antes `pg_sleep(2)` con plazo de 5 s, una pausa
  fija de 150 ms y `pg_terminate_backend` al final. Ahora `pg_sleep(30)` con plazo de 60 s,
  espera a ver el proceso durmiendo, y al final exige que el proceso se vaya en menos de 5 s.
- "cancelar suelta la conexión y el almacén sigue andando": antes `pg_sleep(3)` con plazo de 5 s y
  `pg_terminate_backend` de lo que siguiera activo. Ahora `pg_sleep(60)` con plazo de 120 s, y
  exige que nada del rol siga activo en menos de 5 s.

## Para las tareas que siguen

- **Otra implementación del almacén** (un motor embebido, fuera de la base de la cuenta) no puede
  usar una transacción común con la cuenta. Tiene que dar lo mismo de otra forma: que ninguna carga
  ponga su tabla entre la baja y el paso de la cuenta, y que, si el paso falla, la tabla quede. Por
  ejemplo: tomar el candado de la conexión en la base de la cuenta, apartar la tabla, correr el
  paso y quitarla solo si se confirmó. La suite de conformidad prueba lo que se ve desde afuera.
- **El paso de la cuenta tiene que ser corto.** Corre con el candado de la conexión y la tabla
  tomados: no espera nada de afuera. Vale igual para `ReplaceTableRequest.account` (punto 5).
- **Otra implementación del almacén**, al cargar, tiene que dar lo mismo que el punto 5: que
  ninguna tabla se pueda consultar sin que su fila diga que es la suya.
- Quien llama a `removeMaterialization` recibe `conflict` cuando una carga tomó el nombre;
  `files.ts` ya lo trata así.
- **Propuesta:** declarar `cancel` en `POSTGRES_STORE_CAPABILITIES`. Hoy ya es cierto (cancelar
  corta en el servidor), pero cambia lo que la app espera de la sesión, y no estaba pedido.
- **Propuesta:** mandar el pedido de corte cifrado cuando la conexión va cifrada.

## Queda abierto

- **El tope estricto en el servidor, en cada instante.** Hoy vale al rato: mientras el corte
  llega (milisegundos), el servidor puede tener una conexión de lectura más que el tope (arriba,
  punto 4). Para que valga siempre, el pool tendría que esperar a que el servidor conteste el
  corte antes de soltar el lugar, y eso hoy depende de partes de `pg` que no son públicas.

- **`transaction_timeout` en Postgres 17.** El ADR 0059 (punto 4) mostró que, en 17, una consulta
  que sube y baja `transaction_timeout` deja sin armar el plazo de la sentencia y el ocioso. El
  conector de Postgres lo desarma antes y después de cada tanda; la sesión del almacén todavía no.
  No estaba en lo pedido, y CI corre 16: hay que probarlo a mano contra un 17, como en el 0059.
- La baja de toda una conexión (`deleteConnection`) con una carga vieja que sigue viva no tiene
  prueba nueva propia. Ese camino ya lo cortaba la marca de la conexión borrada (`isGone`, ADR
  0064), y pasa por la misma `removeMaterialization` que prueban las pruebas de arriba.

## Cambios de la revisión (2026-11-20)

Revisión propia, antes de entrar a main, contra Postgres 16.16 y contra un intermediario de
conexiones de verdad (PgBouncer 1.26.1 en modo transacción, en un contenedor aparte). Dos
hallazgos graves, arreglados en la rama de la tarea: el primero, de fondo; el segundo, una corrida
que el PR afirmaba y no se reproduce.

**Grave: detrás de un intermediario de conexiones, el pedido de corte se perdía siempre.** Al
soltar con error, el pool empezaba a abrir el socket del pedido y, en el mismo paso, cerraba la
conexión (`client.end()` corta el socket si hay una consulta en curso). El cierre llegaba antes
que el pedido. Contra Postgres directo no importa: el proceso está ocupado y no mira su socket.
Un intermediario sí lo mira: reconoce el pedido por la clave que le dio al cliente, y a un cliente
que ya cerró no lo conoce.

- Medido con el pool del PR a través de PgBouncer: el `pg_sleep` seguía corriendo pasados 6
  segundos y el intermediario anotaba `failed cancel request`. Nada quedaba en el registro de la
  app. Directo, el proceso se iba en 6 ms.
- Con cada pedido perdido el lugar volvía en seguida, así que el servidor juntaba una conexión de
  lectura por cada lectura cancelada: con tope 2 y seis canceladas, seis. Es lo que otro cambio pedía
  arreglar, y el ADR decía que un intermediario "lo pasa a la conexión que corresponde".
- **El arreglo** (`reader-pool.ts`): la conexión se cierra recién cuando el pedido quedó
  entregado. El pool manda el pedido y espera a que quien lo recibe cierre ese socket: Postgres lo
  cierra cuando ya avisó al proceso, y el intermediario, cuando ya lo pasó. Ya no cierra su lado
  apenas escribe (así lo hace un cliente de Postgres). Si el pedido no se puede entregar, espera a
  lo más `cancelTimeoutMs` y cierra igual. En todo ese rato la conexión sigue con su lugar tomado
  y no se le pasa a nadie. `cut` ya no puede fallar hacia quien suelta: si abrir el socket lanza
  un error, queda en el registro y el cierre sigue.
- Medido con el arreglo a través de PgBouncer, con dos lecturas a la vez: la cancelada se va en 8
  ms (`successfully sent cancel request`) y la otra termina entera.
- **Pruebas, que fallan sin el arreglo:**
  - `postgres.test.ts`, "detrás de un intermediario de conexiones, cancelar corta igual…": las
    lecturas pasan por un intermediario que solo pasa el pedido de un cliente que sigue conectado
    (como PgBouncer). Sin el arreglo lo tira, y el proceso sigue durmiendo;
  - `reader-pool.test.ts`, "si el pedido de corte no se entrega…": con el pedido atrasado en el
    camino, quien pide una conexión espera el plazo del pedido (1,5 s en la prueba), queda el
    aviso, y la conexión que recibe es otra de la base. Sin el arreglo el lugar volvía en seguida.

**Grave, por la regla de las corridas: "si el pedido de corte no llega…" no pasa con el código
anterior.** El PR, este ADR y la bitácora decían que esa prueba pasaba también con el código
anterior. Con el `reader-pool.ts` anterior falla: exige que el intermediario haya tirado un pedido,
y el código anterior no mandaba ninguno. La prueba está bien; lo que estaba mal era la frase.
Corregida aquí ("Cómo se prueba") y en la bitácora.

**Qué cambia en el costo.** Con el pedido entregado, nada que se note (milisegundos). Si no se
puede entregar (la red no contesta), cada conexión soltada con error guarda su lugar hasta 5
segundos más el cierre. Antes volvía en seguida, con lo que corría todavía en el servidor.

**Lo que la revisión probó y está bien:**

- cada prueba nueva del PR falla al volver atrás solo su parte (`postgres-session.ts`,
  `reader-pool.ts`, `service.ts`, y el `read committed` de `begin`);
- la fila y la tabla quedan de acuerdo en 450 vueltas de dos bajas y dos cargas a la vez, con dos
  almacenes sobre la misma base y desfases al azar, y con la carga vieja que pone su tabla antes
  de la baja y cierra después. La cuenta y el almacén viven siempre en la misma base
  (`factory.ts` le da al almacén el pool de la app);
- ninguna transacción de la app queda con una fila tomada mientras llama al almacén;
- el plazo ocioso vale también si la consulta lo apaga a nivel de sesión (`set_config(…, false)`)
  o en la última tanda, y `reset all` y `discard all` no corren (error de sintaxis);
- cancelar una lectura que ya terminó no manda ningún pedido, y la conexión vuelve al pool;
- borrar una conexión (`deleteConnection`) con una carga vieja que sigue viva, en los tres
  órdenes (la carga pone su tabla antes de la baja, entre la baja y `dropConnection`, y después
  del borrado): no queda fila, tabla ni esquema, y la carga termina con `conflict` o con
  `connection_removed`. Con un borrador, que no se sube.

**Queda abierto, además de lo de abajo:**

- **El tope estricto no pide partes privadas de `pg`.** La sesión sabe cuándo terminó lo que
  corría (la promesa de su consulta). Si se la pasa al pool al soltar, el pool puede esperar el
  error del corte, con plazo, y despedirse con el aviso de cierre: el lugar volvería cuando el
  proceso del servidor ya no está. Encolar una consulta detrás de la que corre no sirve: `pg` lo
  da por obsoleto.
- Los menores van en el informe de la revisión (PR de revisión), para un issue.

## Cambios de la revisión (2026-11-22)

Revisión propia del punto 5, antes de entrar a main, contra Postgres 16.16. **El código
del producto no cambió**: el paso corre donde dice el punto 5 y la revisión no logró que la fila y
la tabla dijeran cosas distintas. Dos hallazgos graves, los dos de mantenimiento (de las pruebas y
de una corrida afirmada), arreglados en la rama de la tarea. Ninguno de la fase.

**Grave: las pruebas no demostraban lo que el arreglo promete.** Se rompió a propósito el paso
nuevo y lo de antes, una cosa por vez, y se corrieron `service.test.ts` y `postgres.test.ts` (que
incluye la suite de conformidad). Tres roturas quedaban en verde:

- **El paso en una transacción propia, antes de la que cambia la tabla.** Es otro cambio al revés: si
  el proceso muere entre las dos, la fila queda lista con la carga nueva y la tabla es la anterior.
  Las pruebas del PR matan a la carga con el paso ya corrido, y ahí da lo mismo en qué transacción
  corrió. Prueba nueva: "el paso corre en la transacción que cambia la tabla…". Con el paso corrido
  y sin confirmar, por la transacción del paso se ven la fila lista y la tabla con el número de esta
  carga; desde afuera, la fila `loading` y la tabla con el número de la anterior.
- **El paso sin exigir el número de carga.** El almacén mira que la fila nombre la carga antes de
  cambiar la tabla, pero no la toma, y tomar el nombre no pide el candado de la conexión: otra
  carga puede tomarlo entre esa mirada y el paso. Ahí lo único que impide marcar lista la fila de
  la otra es la condición del paso, y ninguna prueba llegaba a ese punto. Prueba nueva: "si otra
  carga toma el nombre entre la mirada del almacén y el paso de la cuenta…".
- **Sin la mirada del almacén** (`superseded`, de antes). En main, quitarla ponía tres pruebas en
  rojo. Con el PR, ninguna: el paso también exige el número y la tapa. Sigue siendo lo único que
  cuida a quien carga con número y sin paso (`ReplaceTableRequest.loadId`). Prueba nueva: "el
  almacén no pone la tabla de una carga que la fila ya no nombra, tampoco sin paso de la cuenta".

Con las tres pruebas, cada rotura da rojo. Las dos primeras fallan además con el código de antes;
la tercera cuida algo de antes y con el código de antes pasa.

**Grave, por la regla de las corridas: no todas las pruebas nuevas fallan con el código de antes.**
Este ADR decía "las pruebas nuevas fallan con el código de antes" y la bitácora, "las cinco de
`service.test.ts` fallan". Con `postgres.ts`, `service.ts` y `types.ts` de main, de las seis que
elige `-t 324` fallan cinco (la reproducción y cuatro nuevas) y pasa una: "si otra carga tomó el
nombre mientras esta corría…". Las pruebas están bien; lo que estaba mal eran las frases.
Corregidas aquí (punto 5, "Se prueba") y en la bitácora.

**Lo que la revisión probó y está bien:**

- **Muertes de verdad.** Un proceso hijo que carga y se mata con `SIGKILL` en cuatro puntos (tras
  tomar el nombre, armando la tabla de espera, dentro de la transacción con el paso ya corrido, y
  tras confirmar sin haber respondido), en una primera carga y en un refresco. En los ocho casos la
  fila y la tabla dicen lo mismo (columnas, cuenta, origen y número de carga): en los tres primeros
  puntos queda lo de antes entero (sin tabla, si era la primera carga) y la fila `loading`; en el
  cuarto, lo nuevo entero y la fila `ready`. Con un borrador, que no se sube.
- **La hora que queda** cuando el proceso muere antes de confirmar. Refrescar y quitar responden
  `conflict` (`loading`); consultar lee la tabla anterior (o no hay tabla, si era la primera
  carga); pasada la hora, una carga la releva y queda lista. Es lo que el punto 5 dice. Lo que no
  dice está en "Queda abierto", abajo.
- **Esperas dentro del paso.** Con otra transacción teniendo tomada la fila de la carga, la del
  espacio o la de la persona (las que pide la auditoría), el paso espera a lo más el plazo del
  candado (`lock_timeout`), falla, la tabla anterior queda, la conexión vuelve al pool y se puede
  cargar de nuevo en seguida.
- **500 vueltas** de tres cargas (una dada por abandonada, una que la releva) y dos bajas a la
  vez, con dos almacenes sobre la misma base y desfases al azar: tras cada vuelta las columnas, la
  cuenta y el origen de la fila son los de la tabla. Ningún abrazo mortal ni plazo vencido.
- **El `catch` de `materialize`.** Sin la condición de `loading`, o sin devolver la carga que
  quedó lista, la prueba de la respuesta perdida da rojo. Si la confirmación sigue en vuelo cuando
  el `catch` corre, su `update` espera la fila, que la transacción del almacén tiene tomada desde
  el paso, y decide con lo que quedó confirmado.
- **Nada se aflojó.** La suite de conformidad y `service.test.ts` solo sumaron líneas (más quitar
  el `skip`). Quitar el `read committed`, el número anotado en la tabla o el paso entero sigue
  dando rojo, con la suite del PR y con la de main.
- **El rol aislado no cambia.** El paso corre con la credencial de la app, en la conexión del pool
  de la app con que el almacén cambia la tabla. El PR no toca permisos, roles ni la sesión de
  lectura.
- **Los dos caminos pasan por el paso.** Archivos (`files.ts`) y recursos de API
  (`resource-load.ts`) cargan solo por `materialize`; nadie más llama a `replaceTable`. La baja
  (`dropTable`) no cambió. Las pruebas de los llamadores (131, en `apps/web`) pasan.

**Queda abierto.** Va en el informe de la revisión (el PR de revisión), para sus issues.

De antes, fuera de este arreglo:

- **Grave: el archivo que alimenta la tabla se anota en otra transacción** (`linkUpload`, en
  `files.ts`), después de `materialize`. Para una tabla de archivos, el origen no está en la fila
  sino en `file_upload` (ADR 0091, punto 3), así que otro cambio lo deja afuera. Reproducido haciendo
  que no corra ninguna transacción de la cuenta después de que la carga confirmó, tras reemplazar
  una tabla con otro archivo: la tabla y su fila son las del archivo nuevo; la pantalla sigue
  nombrando el anterior, con sus opciones; el nuevo queda como archivo que espera y la limpieza lo
  borra a las 24 horas, aunque el ADR 0040 promete conservar el archivo mientras exista su tabla;
  y "cargar de nuevo" con lo que la pantalla muestra vuelve a poner los datos del anterior. Es la
  misma familia que otro cambio, del lado del archivo. No lo trae ni lo agrava este arreglo, y
  `files.ts` es de otro hilo: no se tocó. Propuesta: que `materialize` reciba de quien llama un
  paso más para la misma transacción, y que `files.ts` anote ahí el archivo.
- **"Hasta el relevo de la hora" no es solo.** Nada releva la fila: queda `loading` hasta que una
  persona carga de nuevo o quita la tabla, pasada la hora. Y mientras alguna fila de la conexión
  esté `loading`, por vieja que sea, la caché de resultados de la conexión no se usa
  (`storeStamp`, en `query-cache.ts`, no mira la antigüedad; su comentario todavía habla de la
  ventana que cerró otro cambio).
- **Tomar el nombre a la vez que una baja** puede responder `internal` ("The materialization row
  is missing"): la carga choca con la fila que la baja está quitando y después no la encuentra.
  Salió 9 veces en las 500 vueltas. No deja nada mal; la persona ve un error interno.
- **`inTransaction` no mira qué contestó `commit`.** Si un paso de la cuenta se tragara un error de
  la base, la transacción quedaría abortada, `commit` la desharía sin dar error y el almacén
  respondería bien. Los dos pasos de hoy no se tragan nada.
- **Ninguna prueba cuida la marca de conexión borrada dentro del cambio de tabla** (`isGone`, en
  `replaceTable`): quitándola, todas las pruebas del almacén pasan. La revisión de más arriba la
  probó con un borrador que no se subió.

De este arreglo, menores:

- **Un plazo de candado vencido dentro del paso** sale como el error crudo de la base (queda
  `internal` en la fila). El mismo plazo, en el cambio de tabla, sale como "la tabla estaba
  ocupada".
- **El caso nuevo de la suite de conformidad, solo, no nota** un paso que corre en otra
  transacción (con el pool en vez de la conexión del cambio). Lo notan las pruebas de
  `service.test.ts`, que son de esta implementación.

## Cambios en otros ADR

Notas en el [0033](0033-materialization-store.md) (quitar, cancelar y la tarea 11), el
[0045](0045-shared-connection-cap-for-the-store-and-tests.md) (la excepción del lugar y lo que
dejaba abierto), el [0056](0056-removing-a-connection-without-losing-its-data.md) y el
[0059](0059-deadline-of-each-batch-in-the-postgres-connector.md) (lo que mandaban a otro cambio), y el
[0064](0064-files-each-connection-has-its-own-tables.md) (lo que decía de otros cambios).
