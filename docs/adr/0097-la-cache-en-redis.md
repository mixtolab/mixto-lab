# 0097. La caché en Redis

Fecha: 2026-11-22. Estado: aceptada, revisada (frontera F1-3). Tarea 29 de F1 (nivel N3). Ninguna
ruta de `docs/plantillas/rutas-sensibles.txt` cambia. Tocan archivos que comparten otras tareas:
`pnpm-lock.yaml` (el cliente de Redis, autorizado por el encargo), `.github/workflows/ci.yml` (el
servicio de Redis) y `deploy/server/compose.yaml`. Sin migración. Lo marcado como propuesta no
estaba pedido.

## Qué pedía la tarea

`CACHE_DRIVER=redis` estaba declarado y apagado (ADR 0012): la configuración lo rechazaba con "redis
is not available in this version". La tarea 29 escribe el adaptador, que cumple el mismo contrato
que el de Postgres y pasa la misma suite de conformidad **sin cambiar ninguna de sus pruebas**, con
el reclamo con dueño del ADR 0075 y con plazos en cada operación (ADR 0083 y 0088).

## Decisión

### 1. El cliente: `ioredis` 6.0.0

Licencia MIT (la lista del ADR 0049), versión exacta, publicada el 31-jul-2026 (más de tres meses),
seis dependencias chicas (`debug`, `denque`, `redis-errors`, `cluster-key-slot`,
`@ioredis/commands`, `standard-as-callback`) y **sin guiones de instalación** (solo
`prepublishOnly`). `pnpm check:supply` y `pnpm check:agnostic` quedan en verde con él. Se eligió
porque trae lo que el ADR 0083 pide al cliente, escrito como opciones:

| Pide el ADR 0083 y 0088                  | Opción de `ioredis`                                                                           |
| ---------------------------------------- | --------------------------------------------------------------------------------------------- |
| Conectar con plazo                       | `connectTimeout`                                                                              |
| Plazo por comando                        | `commandTimeout`                                                                              |
| Soltar la conexión de lo que no responde | `socketTimeout`: sin datos en ese plazo mientras hay un comando esperando, destruye el socket |
| Señales de vida                          | `keepAlive`                                                                                   |
| Nada pendiente se aplica después         | `enableOfflineQueue: false` y `autoResendUnfulfilledCommands: false`                          |
| Scripts de Lua que se recargan solos     | `defineCommand` (usa `EVALSHA` y, si Redis lo olvidó, `EVAL`)                                 |

La alternativa mantenida, `redis` (node-redis), corta un comando con una señal de cancelación; no se
probó a fondo, y el cierre de la conexión de lo que no responde habría que escribirlo aparte. No se agrega ninguna otra dependencia externa. `apps/web` suma `ioredis` como
dependencia de desarrollo solo por el recorrido de arranque (`e2e/arranque-redis.spec.ts`), que
mira las conexiones del servidor de pruebas.

### 2. Cada operación es un script de Lua, con el reloj de Redis

`packages/platform/src/cache/redis.ts`. Lo que el ADR 0075 exige a un adaptador:

- **Atómico.** Comparar el dueño, la vigencia y escribir o borrar es un solo script, que Redis corre
  sin interrupción. Nada lee y después escribe desde el cliente. `setIfAbsent` no es `SET NX PX`
  suelto (ver 3), pero es lo mismo: un script que no escribe si la clave vive. Sirve en Redis con
  una sola clave por script (es válido en cluster), aunque la tarea supone un solo servidor
  (ver "Qué supone").
- **El reloj es el de Redis** (`TIME`, dentro del propio script). Dos instancias con relojes
  distintos ven vencer una entrada en el mismo instante. Una prueba lo comprueba con el reloj de
  este proceso adelantado un año y atrasado dos: nada de lo que vale cambia.
- **Vencido cuenta como ausente**, la renovación **no cambia el valor** y cuenta desde ahora, el
  dueño se compara por su texto JSON (un número guardado no es de nadie) y la validación es la de
  `set`: lo hacen los mismos `assert*` de `types.ts` que usan los otros dos adaptadores.
- **Sin plazo:** un reclamo sin `ttlMs` no vence; renovarlo le pone plazo y soltarlo lo borra
  (el caso que la suite ya tiene desde otro cambio).

### 3. Cómo vencen las entradas en la suite (la salida (a) del ADR 0075)

La suite mueve el tiempo con `clock.advance` en todos sus casos de vencimiento, también los del
borde exacto (un instante antes gana quien renueva, en el instante gana quien reclama). Redis no
tiene un reloj que mueva la prueba. De las tres salidas que dejó el ADR 0075, "Cambios de otro cambio":

- **(a) Guardar el vencimiento junto al valor y compararlo en el script, contra un "ahora" que el
  script recibe o, si viene vacío, lee de `TIME`.** Es la que se tomó. Es la misma idea del reloj
  propio del adaptador de Postgres (`now`, que sin él es la hora de la base), y es la única que
  deja la suite **sin tocar** y con el borde comprobable.
- (b) Una función `advance` en la suite que espere de verdad: pide años de espera (hay casos que
  adelantan diez años) y cambiaría la suite.
- (c) Una suite aparte para adaptadores con plazo del servicio, con plazos reales y sin el borde:
  hay que cambiar o duplicar las pruebas, y el borde exacto, que es lo que más importa en un reclamo,
  queda sin comprobar.

Cómo queda guardado: un hash por clave, con el valor (`v`, su texto JSON) y el vencimiento (`e`, en
milisegundos desde 1970, ausente si no vence). Además la clave lleva `PEXPIREAT` a ese mismo
instante, para que Redis borre sola lo que venció y no se acumule. **Producción y pruebas corren el
mismo script**: solo cambia de dónde sale "ahora" (`TIME` o el reloj de la prueba). Con el reloj de
Redis, el vencimiento guardado y el plazo de la clave coinciden; con un reloj de prueba (2030 de
fábrica), la clave no llega a vencer de verdad y el script decide. Dos cuidados:

- **Un reloj propio es solo para pruebas y tiene que ir adelantado del real**: si no, Redis borraría
  la clave al escribirla (`PEXPIREAT` en el pasado). Está dicho en `redis.ts`.
- Los números que el script pasa a Redis salen con `%.0f`: el formato corriente de Lua los pone con
  exponente (`1.7e+12`) y Redis no los aceptaría.

**`prune()`**: Redis ya borra solo lo que vence, así que en producción casi no hay qué limpiar.
Recorre las claves de la caché con `SCAN` (nunca `KEYS`), por tandas de 500 y con el prefijo
escapado (`* ? [ ] \` valen como texto), y borra lo que ya venció y sigue ahí, que es lo que pasa
con un reloj propio. Cuesta recorrer la base de Redis una vez por llamada (la limpieza es horaria).

**El prefijo de las claves** es `mixto:cache:` (`REDIS_CACHE_KEY_PREFIX`), un valor del código que
las pruebas cambian por uno propio en cada caso: nunca vacían la base (ya pasó con el bucket de S3,
y el control local y otros hilos usan el mismo Redis).

### 4. Plazos (ADR 0083 y 0088): en la configuración, ninguno escrito en el código

| Plazo           | Variable (segundos)             | Por defecto | Qué pasa al vencer                                                                                                                           |
| --------------- | ------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Conectar        | `REDIS_CONNECT_TIMEOUT_SECONDS` | 10          | Cuánto espera una operación a que la conexión esté lista; la conexión misma la corta `connectTimeout`. Falla con `storage_operation_timeout` |
| Cada comando    | `REDIS_COMMAND_TIMEOUT_SECONDS` | 3           | El comando falla con `storage_operation_timeout` y, sin datos en ese plazo, **el socket se destruye** y el cliente se reconecta solo         |
| Señales de vida | `REDIS_KEEPALIVE_SECONDS`       | 30          | El sistema da por muerta una conexión cortada sin aviso; lo que corre por ella falla y se reabre                                             |

Se validan enteros de 1 a 600, 600 y 7200. El de cada comando (3 s, valor propuesto) es menor que el
plazo de la caché de resultados (`operationMs`, 5 s por defecto; ADR 0083): el del cliente corta
primero y es el que suelta lo que la operación tiene tomado; el de la caché de resultados es la red
de atrás. Subirlo por encima de ese plazo deja a la red de atrás cortando primero, sin soltar la
conexión hasta que venza el del cliente.

Lo que fija el adaptador y las pruebas comprueban (con un intermediario TCP, `testing/tcp-proxy.ts`):

- **`commandTimeout` solo no basta.** En `ioredis` solo rechaza la promesa: la conexión sigue
  tomada, con el comando en su cola. Es el mismo error que el `query_timeout` de `pg` en el ADR
  0088. Por eso va con `socketTimeout` (mismo plazo): el socket que no recibe datos mientras hay un
  comando esperando se destruye. No mata una conexión ociosa: solo corre mientras hay un comando
  pendiente.
- **Sin cola mientras no hay conexión y sin reenvío al reconectar.** Con los valores de fábrica,
  `ioredis` guarda los comandos que no pudo enviar y los reenvía al volver, también los que ya dio
  por fallidos por su plazo: un `SET NX` "fallido" podía aplicarse después, un reclamo a medias. Con
  `enableOfflineQueue: false` y `autoResendUnfulfilledCommands: false` nada de eso pasa. Quien llega
  con la conexión caída espera, junto con los demás, a que esté lista (con el plazo de conectar) y
  falla a la vista si no llega.
- **Se reconecta solo**, con una espera que crece de 50 ms en 50 ms hasta un cuarto del plazo de
  conectar: una operación que espera la conexión alcanza a ver varios intentos, y un Redis que vuelve
  se nota pronto. No hay una espera de 5 s del cliente que se pase del plazo de conectar.
- Sin `CLIENT SETINFO` ni comprobación de carga (`INFO`) al conectar: comandos de menos que podrían
  quedar sin respuesta.
- **Los errores**: `AppError` `internal` con motivo `storage_operation_timeout` (con `limitMs`) o
  `cache_unavailable`. No repiten la dirección: la dirección se lee con `readRedisUrl` y se le pasa
  al cliente por partes; ni el servidor ni la clave salen en un mensaje ni en los detalles.

### 5. Configuración y arranque

`packages/core/src/config.ts`: `CACHE_DRIVER=redis` pide `REDIS_URL` y arranca, en modo servidor y
en modo serverless (`RUN_MODE=serverless`; solo `memory` no sirve ahí). Sin `REDIS_URL`, o con una
mal formada, no arranca y nombra la variable. La forma de la dirección se lee en un solo lugar
(`packages/core/src/redis-url.ts`, `readRedisUrl`) que usan la configuración y el adaptador, así lo
que la configuración da por bueno es lo que el adaptador sabe abrir: `redis://` o `rediss://`,
usuario y clave opcionales (la clave se escribe codificada si trae `@`, `/` o `:`), puerto 1 a
65535, base `/N`, sin parámetros ni fragmento. **El mensaje no repite lo escrito**, y una prueba lo
comprueba con claves inventadas en la configuración, en el arranque de la app y en el adaptador. La
clave vive solo en `REDIS_URL`, y el registro ya oculta las direcciones `redis://` y `rediss://`
(`log.test.ts`).

Armar la caché **no conecta**: la primera operación abre la conexión (`lazyConnect`). Importar el
módulo, `pnpm build` y el arranque no abren un socket, y un Redis que no está no impide arrancar: las
operaciones fallan a la vista hasta que vuelve. `createCacheFromConfig` devuelve el adaptador tal
cual; **no** se envuelve en `createDeadlineCache` (ADR 0083).

### 6. La instalación

- `docs/instalacion.md` (sección 2, [Caching in Redis](../instalacion.md#caching-in-redis-optional)) y `docs/despliegue/servidor.md` dicen cómo
  usarlo, con qué Redis (uno solo, probado con la 7), por qué con clave (los conectores llegan por
  defecto a las redes internas) y qué pasa si no responde. `docs/despliegue/serverless.md` y
  `deploy/serverless/serverless.env.example` lo mencionan.
- `deploy/server/compose.yaml`: un servicio `redis` **opcional** (`profiles: ["redis"]`, que se
  enciende con `COMPOSE_PROFILES=redis` en `.env`), con la imagen fijada (`redis:7.4.12-alpine`),
  sin puertos hacia afuera, que **no arranca sin `REDIS_PASSWORD`**, no guarda nada en disco y con
  un tope de memoria (`REDIS_MAXMEMORY`, 256 MB) que expulsa lo menos usado. Nada depende de él: con
  `CACHE_DRIVER=postgres` (el valor de fábrica) el compose hace lo de siempre. La app recibe
  `CACHE_DRIVER`, `REDIS_URL` y los tres plazos desde `.env`, y `deploy-config.test.ts` comprueba que
  toda variable `REDIS_*` de la configuración llega al servicio `app` (la clase de falla grave que
  encontró la revisión con las `DATABASE_*`).

### 7. Una generación que falta nunca vale lo que valía antes (arreglo en `query-cache.ts`)

Las generaciones de invalidación (`qepoch/<espacio>/…`, ADR 0041) viven en la caché, no en la base.
Hasta aquí una que faltaba se leía como `"0"`, el mismo valor con que se guardaron los resultados
anteriores a la primera invalidación. En Postgres una generación solo falta si venció o si alguien
la borra; **en Redis la puede expulsar la propia caché por falta de memoria, con la política que
tenga esa instalación**, y entonces lo invalidado volvía a tener llave y se entregaba. Es un fallo
de "caché correcta" (criterio de F1), no solo de una consulta de más.

La causa es que "falta" valía un valor ya usado. No se arregla con la política de memoria del Redis
(el compose no es lo que instala cada cliente): se quita la causa. `readEpochs`
(`apps/web/src/server/query-cache.ts`), la única que las lee, **crea una generación nueva al azar
cuando falta**, con `setIfAbsent`: si dos instancias lo hacen a la vez, una gana y las dos usan la
misma. Lo guardado bajo cualquier generación anterior ya no calza con ninguna llave y se va por su
vencimiento. Perder una generación cuesta lo mismo que una invalidación: recalcular. Vale igual con
los tres adaptadores (memoria, Postgres y Redis), porque solo usa el contrato (`get` y
`setIfAbsent`); no hay código de Redis ahí.

- La generación creada vive `QUERY_CACHE_MAX_AGE_HOURS` máximo (8760 h) más una hora, más que lo que
  vive un resultado; nada depende de eso: si venciera antes, la lectura siguiente crea otra.
- Si tras tres intentos no se acuerda una (otra instancia la crea y se pierde, siempre), o lo que
  hay guardado no es un texto, `readEpochs` falla con `cache_epoch_unreadable` y la consulta sigue
  **sin caché**, como con cualquier otro fallo de la caché. Nunca un valor fijo.
- Cambia lo guardado: una instalación que actualiza ve la primera lectura de cada alcance crear su
  generación (una escritura más, una vez), y lo guardado antes con `"0"` queda sin llave: se
  recalcula una vez, nunca se entrega. Sin migración ni conversión de documentos (la caché se puede
  vaciar sin perder datos, ADR 0075).
- No toca `query-run*.ts` (ruta sensible) ni `result-cache.ts`: `readEpochs` conserva su
  firma y es la que ya llamaba `query-run-cache.ts`.
- Pruebas (`query-cache.test.ts`): con Postgres y con Redis, guardar un resultado, invalidar, borrar
  las generaciones (lo mismo que una expulsión) y pedir de nuevo no entrega lo de antes, y dos
  instancias acuerdan la nueva; falla con el código anterior (`Expected: "source", Received:
  "cache"`). Además: la primera lectura crea valores al azar (memoria y Postgres), una pérdida da
  valores nunca usados, 24 lecturas a la vez desde dos instancias acuerdan la misma, y sin acuerdo
  falla a la vista.

## Qué supone, y qué pasa si falla

- **Un solo servidor de Redis** (no Redis Cluster), versión 7 (la probada; las anteriores no se
  probaron: leer `TIME` en un script que después escribe pide la replicación por efectos). Si
  fuera un cluster, los scripts siguen válidos (una clave por script), pero `prune()` recorre un solo
  nodo. No pasa nada grave: lo que quede vence solo.
- **Lo que se pierde es solo caché.** Si Redis se reinicia sin persistencia o expulsa claves por
  falta de memoria, se pierden resultados guardados (se vuelven a calcular), reclamos (dos
  instancias pueden calcular lo mismo a la vez, que es lo que el ADR 0041 ya aceptaba: "una consulta
  de más, nunca un resultado ajeno") y generaciones de invalidación: una que falta se crea nueva
  (punto 7), así que perderla cuesta lo mismo que una invalidación y nunca entrega lo invalidado.
  La primera versión de este ADR no lo decía bien: suponía que las generaciones vivían en la base.
- **Una base de Redis por instalación.** El prefijo de las claves es fijo (`mixto:cache:`). Las claves
  de la caché (`qres/`, `qflight/`, `qepoch/<espacio>/…`) llevan identificadores `uuidv7`, así que dos
  instalaciones sin relación que compartan un Redis no chocan. Una **copia restaurada desde el
  respaldo de otra instalación** (una de pruebas hecha con el respaldo de la real) tiene los mismos
  identificadores: si las dos apuntan al mismo Redis y a la misma base, comparten resultados
  guardados, generaciones de invalidación y reclamos, y una puede entregar lo que calculó la otra.
  Se supone que cada instalación tiene su Redis o su base de Redis (`/<número>` en `REDIS_URL`);
  `docs/instalacion.md` lo dice. No hay nada en el código que lo compruebe, y si falla no se pierde
  ni se corrompe ningún dato guardado: es la caché la que entrega algo ajeno hasta que venza o se
  invalide. Un prefijo configurable lo resolvería sin cambiar de base (ver abajo).
- **Los bytes que ya salieron hacia un Redis que no contestaba pueden ejecutarse cuando despierte**
  (la respuesta se perdió, no el comando). Ningún cliente lo puede evitar. Para un reclamo es un
  reclamo puesto que nadie calcula, de su dueño (el que lo pidió todavía lo puede renovar o soltar)
  y que vence solo en su plazo. Nunca un dato perdido ni cambiado. Una prueba lo muestra con un
  intermediario que deja pasar el comando y retiene la respuesta.
- **El plazo de cada comando supone que una operación sana tarda menos que él.** Si tarda más, falla a
  la vista y la conexión se cierra y se reabre. Un valor muy grande sobre una red lenta pide subir
  `REDIS_COMMAND_TIMEOUT_SECONDS`.
- **El reloj de Redis es el del servidor primario.** Un cambio de primario con relojes distintos mueve
  el vencimiento por la diferencia: a lo sumo un reclamo o una entrada de más o de menos.

## Pruebas

- `packages/platform/src/cache/redis.test.ts` (49 casos con Redis): la **suite de conformidad
  entera** contra Redis, sin cambiar ninguna de sus pruebas (con dos instancias, `sibling`); el
  reloj de Redis (el vencimiento guardado queda entre dos lecturas de `TIME` del servidor, el plazo
  de la clave, y el reloj del proceso adelantado un año o atrasado dos no cambia nada); lo que
  vence lo borra Redis solo; veinticinco rondas de diez clientes a la vez sobre un reclamo (uno solo
  gana, solo su dueño renueva y suelta); los scripts se vuelven a cargar tras `SCRIPT FLUSH`; la
  limpieza con un prefijo con signos de patrón y por tandas (1300 entradas); la caché armada desde
  la configuración en modo servidor y en modo serverless; y, con un intermediario TCP, "un Redis que
  no responde": falla por su plazo y cierra su conexión, lo que no se contestó no se aplica después,
  el reclamo cuya respuesta se perdió queda puesto y es de su dueño, un servidor que acepta y no
  contesta, un Redis caído que vuelve y muchas operaciones a la vez con la conexión caída (sin
  acumular oyentes).
- `packages/platform/src/result-cache/result-cache-redis.test.ts`: "una renovación que nunca
  responde" con la caché de resultados sobre Redis detenido: el plazo de la caché de resultados se
  deja en un minuto, así que solo el del cliente puede cortar la renovación y soltar su conexión;
  quien calcula entrega y deja el reclamo libre.
- `packages/core`: la configuración (`config.test.ts`, `redis-url.test.ts`): arranca con Redis,
  pide la dirección, la valida sin repetirla y valida los tres plazos.
- `apps/web`: `instrumentation-node.test.ts` (arranque en modo servidor y serverless, y rechazo de
  una dirección mala sin repetir la clave), `deploy-config.test.ts` (el compose y el ejemplo de
  serverless) y `e2e/arranque-redis.spec.ts` (la salida `standalone` de verdad, en los dos modos:
  atiende, una llamada de tareas usa la caché y deja una conexión en Redis; con una dirección mala no
  arranca y no repite la clave).
- Sin `TEST_REDIS_URL` las pruebas que piden Redis se saltan, como las de S3 sin `TEST_S3_*`, salvo
  que la corrida exija Redis (`MIXTO_TEST_REQUIRE_SERVICES=redis`): entonces fallan diciendo qué
  falta ([ADR 0107](0107-las-suites-de-un-servicio-real-no-se-saltan-calladas.md)). El CI levanta
  un Redis como el de Postgres (jobs `test` y `flows`) y lo exige. `turbo.json` deja pasar
  `TEST_REDIS_URL` a las pruebas: sin eso turbo se la quitaba y todas las suites de Redis se
  saltaban, también en el CI.
- **Sin el plazo, dan rojo.** Quitado de a uno (sin dejarlos en el repo): sin `commandTimeout` ni
  `socketTimeout`, las cuatro pruebas de "no responde" y la de la caché de resultados no vuelven y
  caen por el plazo de la propia prueba; con solo `commandTimeout` (sin `socketTimeout`) caen las
  que miran que la conexión se cerró; con la cola y el reenvío de fábrica cae la que mira que lo
  retenido no se aplica después.

## Para las tareas que siguen

- Quien guarde un dato en la caché y lea su ausencia como un valor ("no hay generación, vale 0")
  tiene que pensar que la caché puede perder claves sin avisar (Redis las expulsa): una ausencia
  nunca puede valer un valor que ya se usó. Se crea uno nuevo, como `readEpochs` (punto 7).
- **Otro cambio** (el camino directo de la caché fecha al empezar) toca `result-cache.ts`. Este ADR no
  tocó ese archivo: ningún cambio de aquí lo pide.
- Quien guarde algo en la caché con una clave nueva la valida con los `assert*` de `types.ts`: el
  adaptador de Redis lo hace igual que los otros dos.
- Quien lea la caché desde una petición sigue usando `createDeadlineCache` (ADR 0083). Con Redis hay
  dos plazos: el del cliente (suelta la conexión) y el de ese envoltorio (deja de esperar).
- Un adaptador más que deje el vencimiento al servicio sigue este mismo camino: vencimiento guardado
  junto al valor, "ahora" que el script recibe o lee del servicio, y la suite sin tocar.
- Si algún día `prune()` pesa (muchísimas claves), se cambia a una lista de claves con plazo
  (`ZSET` por vencimiento) sin tocar el contrato; hoy no hace falta.
- Un prefijo de claves configurable (`REDIS_KEY_PREFIX`), que permitiría una copia restaurada o un
  Redis compartido con otras aplicaciones sin cambiar de base, queda abierto (propuesta): hoy el
  prefijo es el del código.
