# 0083. Quien calcula no espera las renovaciones que no responden

Fecha: 2026-11-20. Estado: aceptada, revisada (ver "Cambios de la revisión", al final). Otro pendiente,
punto 10 (grave, de antes: ya era así en main). Toca `packages/platform/src/result-cache/result-cache.ts`, que no es ruta sensible. Lleva
revisión propia por pedido del issue.

## Qué pasaba

La caché de resultados (ADR 0041, 0075) renueva el reclamo de quien calcula con un latido, y al
terminar, `leader` hacía `await Promise.all(renewing)` antes de soltar: esperaba las renovaciones
en curso para que una que llegara tarde no viera el reclamo libre y lo retomara, sin nadie que
calculara. Si una renovación **nunca responde** (la caché dejó de contestar a esa operación), esa
espera no termina: `serve` no vuelve, con el resultado ya calculado, y quien lo pidió espera para
siempre. La espera dependía de que una operación ajena terminara, que es lo que la regla del repo
no permite.

**Reproducido** con una caché de prueba cuya `renewIfOwner` devuelve una promesa que no se resuelve,
contra el código de main: `serve` no vuelve (la prueba lo corta a los 3 s, plazo de la prueba, no
del código). Las cuatro pruebas nuevas fallan con el código de main, todas por colgarse.

## Decisión

Quien calcula **no espera** sus renovaciones. Al terminar cierra el latido (`closed`) y suelta con
`releaseIfOwner`. Lo que la espera protegía lo hace ahora la propia renovación, sin plazos:

- Antes de **cada** paso (la retoma con `setIfAbsent`, la segunda mirada con `renewIfOwner`) mira
  `closed`. Una renovación que llega después del cierre no retoma nada ni anota nada.
- Si un paso ya estaba en vuelo cuando se cerró y le devuelve el reclamo (lo retomó o lo renovó),
  **lo suelta ella misma** con `releaseIfOwner(flight, owner)`: solo si sigue siendo suyo, nunca el
  de otro. Todas las operaciones del reclamo comparan el dueño en un solo paso (ADR 0075), así que
  no puede haber dos dueños.
- Un paso que **falla** después del cierre pudo haber llegado a la caché y retomado el reclamo sin
  que nadie lo sepa: también suelta, con el dueño. No se anota como fallo de renovación (la
  petición ya terminó); sí el fallo de esa suelta (`result_cache.release_failed`).

## Qué supone, y qué pasa si falla

- **La renovación que llegó a la caché y cuya respuesta nunca vuelve** no puede soltar lo que
  tomó. Es el caso que el arreglo no cierra al instante (un error que vuelve sí se cierra): el reclamo queda puesto a nombre de
  quien ya terminó, sin nadie que lo renueve, y **vence solo en `leaseMs`** (15 s por defecto). No
  queda para siempre ni hay dos dueños. Quien llega en ese rato espera a que venza o a que se
  encuentre lo que dejó quien calculó (lo normal), y después reclama. Lo peor es una espera de
  hasta `leaseMs` de alguien que no encuentra resultado guardado (cuando `keep` dijo que no, por
  ejemplo); nunca se pierde ni se corrompe un dato. Una prueba lo fija.
- _(Cambió en la revisión: ahora cada operación tiene plazo. Ver "Cambios de la revisión", 1.)_
  **Todo lo demás del camino sigue esperándose** antes de entregar: el `get` de la primera mirada,
  el reclamo, el `cache.set` del resultado, el almacén de archivos y la suelta final. Si la caché
  entera deja de responder (la causa más probable de una renovación colgada), `serve` se cuelga
  igual en esos pasos. Supuesto: **toda operación del camino principal termina o falla**. Eso lo
  tiene que dar el adaptador, y hoy el de Postgres no lo asegura. Lo que se comprobó en el repo:
  `createDatabase` abre el pool solo con `max` (`packages/db/src/client.ts`) y la app lo llama sin
  más opciones (`apps/web/src/server/db.ts`); no hay `statement_timeout`, `query_timeout`,
  `connectionTimeoutMillis` ni `keepAlive` en el pool de la app. El único plazo que puede cortar
  una operación es el que quien administra la base ponga en el servidor (las migraciones lo
  respetan, ADR 0054). Sin él, una operación que nunca responde (red cortada sin aviso) deja su
  conexión del pool tomada hasta que el sistema operativo corte el socket, y con el pool lleno
  las demás esperan una conexión sin plazo. Ponerle plazo al pool es una decisión que alcanza a
  toda la app y **no se tomó aquí**: queda como issue.
- _(Cambió en la revisión: ahora tienen tope. Ver "Cambios de la revisión", 2.)_
  **Cada latido sigue lanzando una renovación** aunque la anterior no haya vuelto (ADR 0075: una
  que no termina no puede frenar a las siguientes). Con la caché sin responder, se acumulan hasta
  que termina el cálculo; con el pool sin plazo, cada una toma una conexión. Acotarlas también va
  al issue.

## Para las tareas que siguen

- **Tarea 29 (Redis).** El cliente del adaptador tiene que poner su propio plazo a cada operación
  (`commandTimeout` o equivalente): `serve` no puede seguir esperando a una caché que no
  contesta, y la renovación colgada de Redis también retiene su conexión. La prueba "una renovación
  que nunca responde" corre con la caché de prueba; sumar una igual con el cliente de Redis
  detenido.
- Quien lance trabajo de fondo ligado a una petición (un latido, una renovación) lo cierra con una
  bandera y hace que lo que quede en vuelo deshaga lo que gane; no lo espera.

## Cambios de la revisión

Revisión propia (Fable 5.2, esfuerzo alto, 2026-11-20), contra Postgres 16. El arreglo
del punto 10 aguantó. Salieron tres hallazgos graves, los tres de la misma clase que el punto 10
(una espera que se cuelga) y los tres de antes de este PR, que los dejaba anotados en "Queda
abierto". Dos se arreglaron con sus pruebas en otro cambio, hacia `claude/arreglo-269`. El
tercero queda abierto con su reproducción y una propuesta, porque su causa no está en esta pieza.

### Lo que aguantó

- **El arreglo del punto 10.** Con el `result-cache.ts` de main caen las cinco pruebas nuevas,
  todas por colgarse y cortadas por el plazo de la prueba (este ADR y el PR decían cuatro; son
  cinco desde que se sumó la del paso que falla). Diez cambios al arreglo, de a uno y sin dejarlos
  en el repo: siete hacen caer alguna prueba (no mirar el cierre antes de retomar, no soltar la
  retoma que gana ya cerrada, soltar sin dueño, no soltar cuando el paso falla, quitar la suelta
  final, no cerrar nunca, anotar un fallo después de cerrar). Los tres que sobreviven están en
  los menores.
- **Ni dos dueños ni un reclamo perdido.** La suelta compensatoria va con el dueño de ese intento,
  que no se repite: no puede soltar el reclamo de otro. Las cinco pruebas, con sus órdenes
  forzados, pasan también con la caché en memoria (corridas así para la revisión; en el repo usan
  Postgres).
- **Las pruebas de los puntos 1 a 5.** Doce cambios a `postgres.ts` y `memory.ts` (no comparar el
  dueño al renovar o al soltar, correr el borde del vencimiento hacia cada lado, tratar el reclamo
  sin plazo como vencido, no ponerle plazo al renovarlo): caen los doce. La prueba del punto 4 cae
  si renovar o soltar dejan de comparar el dueño.
- **Ninguna prueba se aflojó.** La que esperaba las renovaciones se reemplazó por la que afirma lo
  contrario, que es lo que cambió.

### 1. Grave, arreglado: `serve` se seguía colgando con cualquier otra operación que no respondiera

El PR quitó una espera sin plazo y dejó las demás. Con una caché de prueba que no responde nunca
en `get`, en `setIfAbsent`, en `set` o en la suelta final, `serve` no volvía; lo mismo si no
respondía el almacén de archivos o `keep`, y `read`, `put` y `evict` igual. Quien esperaba a otro
tampoco respetaba su plazo si la mirada a la caché no respondía. Y antes de llegar a `serve`, la
app lee las generaciones directo de la caché (`readEpochs`), también sin plazo.

**Arreglo: un plazo por operación, del lado de quien espera.** Un reloj de este proceso
(`withDeadline`, `packages/platform/src/cache/deadline.ts`): no depende de que la operación ni
nadie más responda. Pasado el plazo, la operación cuenta como fallida y entra por el camino de
fallo que ya existía (se anota y se sigue como si no hubiera caché).

- **En la caché de resultados**, cada llamada a la caché y a `keep` se espera `operationMs` (5 s
  por defecto) y cada llamada al almacén de archivos `fileOperationMs` (30 s, el plazo que ya
  tiene cada llamada a S3). Son dos porque lo que se espera antes de calcular sale del tiempo de
  la consulta (ADR 0041), y un archivo grande tarda legítimamente más que una entrada.
- **En la app**, `readEpochs` e `invalidateQueryCache` usan la caché con plazo
  (`createDeadlineCache`, 10 s por defecto). Si no responde, la consulta sigue sin caché, como con
  cualquier otro fallo, e invalidar falla en vez de quedarse esperando.
- **La caché con plazo no se le pasa a la caché de resultados**, y la fábrica no la pone para
  todos. Detrás de ese plazo una operación colgada parece terminada mientras sigue ocupando su
  conexión: el tope del punto 2 dejaría de contar las renovaciones de verdad, y el reclamo tardío
  de abajo no se podría soltar. Una primera versión de este arreglo lo ponía en la fábrica y se
  descartó por eso.

**La operación no se cancela: deja de esperarse.** Puede llegar igual, más tarde. Qué pasa:

| Lo que llega tarde                | Qué pasa                                                                                                                                                                                                                                                    |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| El reclamo (`setIfAbsent`) y gana | Quedaría a nombre de un dueño que nadie renueva. Quien lo lanzó lo suelta cuando responde, con su dueño; también si respondió con error. Si no responde nunca, vence en `leaseMs`.                                                                          |
| El reclamo y pierde               | Nada: el reclamo es de otro y no se toca.                                                                                                                                                                                                                   |
| La lectura (`get`, el archivo)    | Nada: nadie la espera.                                                                                                                                                                                                                                      |
| Guardar el resultado (`set`)      | Queda guardado el mismo resultado con el `storedAt` que traía. No se entrega más allá de su política: la vigencia se mide al leer, desde `storedAt`.                                                                                                        |
| El archivo de un resultado grande | Queda sin entrada y lo borra la limpieza. Si entretanto otra petición guardó el suyo para la misma llave, lo pisa: la entrada trae el largo y la huella de su archivo, así que si difieren es "no hay resultado" y se calcula de nuevo, nunca un dato malo. |
| La suelta final                   | Suelta entonces. Si no llega nunca, el reclamo vence en `leaseMs`.                                                                                                                                                                                          |
| La generación nueva (invalidar)   | Lo guardado queda invalidado entonces. Nunca revive nada.                                                                                                                                                                                                   |

**Qué supone, y qué pasa si falla.**

- Que una operación sana tarda menos que su plazo. Si una sana tarda más, cuenta como fallida: se
  calcula de nuevo o no se guarda. Más lento, nunca un dato perdido ni cruzado.
- Los plazos se suman. Con la caché entera sin responder, una petición espera como mucho 10 s
  antes de calcular (la mirada y el reclamo; 15 s si además le toca la segunda mirada) y 15 s
  después (`keep`, guardar y soltar), más los 10 s de las generaciones, y 30 s por cada llamada
  al almacén de archivos que no responda. Antes era para siempre.
  Lo de antes de calcular sale del tiempo de la consulta: con un `QUERY_TIMEOUT_SECONDS` menor
  que esa suma, la consulta puede terminar por tiempo. Quien espera a otro puede pasarse de su
  plazo en una operación, no más.
- La limpieza (`pruneResultFiles` y `prune`) sigue sin plazo: no corre dentro de una petición y
  borrar mucho tarda legítimamente. Está en los menores.

**Pruebas** (`result-cache.test.ts`, `deadline.test.ts`, `query-cache.test.ts` de la app): una por
operación que no responde, el reclamo que llega tarde y gana, el que vuelve con error, el que
pierde (los tres con los dos adaptadores), quien espera a otro, y `read`, `put` y `evict`. Todas
caen sin el arreglo, por colgarse. Las que ponen un plazo corto usan la caché en memoria de
base, para que lo único que pueda vencerlo sea la operación que la prueba deja sin respuesta; las
de Postgres llevan plazos de segundos.
Veintinueve cambios al arreglo de los puntos 1 y 2, de a uno y sin dejarlos en el repo: caen los
veintinueve.

### 2. Grave, arreglado: las renovaciones sin respuesta se juntaban sin tope

Cada latido lanzaba una renovación aunque las anteriores no hubieran vuelto. Con
Postgres de verdad, un pool de 10 como el de la app y la fila del reclamo tomada por otra
conexión, una sola petición ocupó las 10 conexiones en 2,5 s, dejó 14 pedidos esperando conexión
(56 un rato después) y a otra parte de la app sin poder consultar; y `serve` no volvió, porque
guardar el resultado tampoco tenía conexión.

**Arreglo:** con tres renovaciones sin respuesta no se lanza otra, y se anota una vez
(`result_cache.renew_stalled`). Tres latidos son un plazo entero del reclamo: si en ese rato
ninguna respondió, lanzar más no lo salva. El tope cuenta respuestas, no tiempo: en cuanto una
vuelve, bien, mal o tarde, el latido siguiente renueva otra vez. La misma reproducción con el
arreglo: 3 conexiones tomadas, ninguna en espera, la otra consulta responde y `serve` vuelve.

**Qué supone, y qué pasa si falla.** Mientras hay tres sin respuesta el reclamo no se renueva y
puede vencer: otro lo toma y calcula lo mismo a la par. Es una consulta de más, nunca un resultado
ajeno, y es lo que ya pasaba si las renovaciones no llegaban. La decisión ("una que no
termina no frena a las siguientes") sigue valiendo hasta dos colgadas; su prueba pasa sin tocarla.

### 3. Grave, abierto: el adaptador de Postgres no corta sus operaciones

_(Se arregló en otro cambio: ver el ADR 0088. Lo que sigue es lo que se dejó anotado aquí.)_

Los plazos de arriba hacen que nadie espere para siempre, pero no sueltan lo que la operación
tiene tomado. Una consulta a la base que no responde sigue con su conexión del pool hasta que la
base conteste o el sistema operativo corte el socket, y pedir una conexión a un pool lleno espera
sin plazo. Una petición ya no puede ocupar más de tres conexiones con renovaciones, más las pocas
de su camino principal; varias a la vez contra una base que no responde sí pueden ocupar el pool
entero. Eso vale para toda la app, no solo para la caché: cualquier consulta por ese pool hace lo
mismo.

No se arregló aquí porque la salida robusta es del pool, que comparten las migraciones, el
almacén y todo lo demás, y un plazo solo para la caché sobre el mismo pool dejaría la causa.
**Propuesta**, para un issue propio (toca `packages/db/src/client.ts`, y por el almacén y las
migraciones es de nivel N4):

1. `connectionTimeoutMillis` en el pool: pedir o abrir una conexión con plazo, y error en vez de
   espera sin fin.
2. `keepAlive` con un primer aviso corto: una conexión cuya red murió sin aviso termina con error
   cuando el sistema la da por muerta, en vez de nunca.
3. Un plazo del cliente por consulta (`query_timeout` de `pg`, que al vencer cierra la conexión y
   libera su lugar) para las consultas cortas. No cabe para todo el pool tal cual: las cargas del
   almacén y las migraciones corren largo. O un pool aparte para lo corto, o el plazo por
   consulta. `statement_timeout` solo no alcanza: depende de que el servidor responda.
4. Con prueba de cada uno: la fila tomada por otra conexión (como en las pruebas de esta revisión)
   y un proxy que deja de pasar bytes sin cerrar.

### Menores (van a issue, no se arreglaron aquí)

1. Tres piezas del arreglo del punto 10 no tienen prueba que las fije: soltar cuando una
   renovación (no una retoma) vuelve con éxito ya cerrada la petición; mirar el cierre antes de
   la segunda mirada (sin ella el resultado es el mismo, con una operación de más); y no anotar
   `lease_lost` después del cierre.
2. La prueba "una renovación que nunca responde…" usa el reloj real con `leaseMs: 300`: su
   `get(flight)` da `undefined` también por puro vencimiento si la máquina tarda más de 300 ms.
   Nunca falla en falso, pero en esa corrida no vería que falta la suelta final. Otras trece
   pruebas sí lo ven.
3. El cuerpo y este ADR dicen que cuatro pruebas caen con main; son cinco.
4. `pruneResultFiles` y `Cache.prune` no tienen plazo: si la caché o el almacén no responden, la
   limpieza horaria se queda esperando. No es una petición; hay que ver qué plazo le da el tick.
5. `operationMs`, `fileOperationMs` y los 10 s de las generaciones son valores del código, como
   `leaseMs`. Si una instalación necesita otros, pasan a configuración (propuesta).
6. No hay una prueba de punta a punta de una consulta de la app con la caché sin responder: están
   las de cada pieza (`serve`, `readEpochs`, `invalidateQueryCache`).

### Para las tareas que siguen (se suma a lo de arriba)

- **Tarea 29 (Redis).** El `commandTimeout` del cliente sigue haciendo falta: es lo que suelta lo
  que la operación tiene tomado. Los plazos de esta revisión son la red de atrás, del lado de
  quien espera. El adaptador se le pasa a `createResultCache` tal cual, sin `createDeadlineCache`.
- Quien use la caché directo desde una petición la envuelve con `createDeadlineCache`. Quien
  reclame con `setIfAbsent` y ponga plazo a esa espera tiene que soltar el reclamo que llegue
  tarde, como hace `serve`.
