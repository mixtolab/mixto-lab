# 0045. Tope compartido de conexiones del almacén y control de fugas en pruebas

Fecha: 2026-11-19. Estado: propuesta del constructor, revisada (ver "Cambios de la revisión").
Mantención.

## Qué pasaba

Al correr `TURBO_FORCE=true pnpm test` contra el Postgres de prueba (100 conexiones, 3 reservadas
al superusuario, es decir 97 disponibles para roles sin privilegios), las pruebas fallaban de forma
intermitente con `"The store ran out of a resource"` (`remaining connection slots are reserved for
roles with the SUPERUSER attribute`), sobre todo en `query-cache-files.test.ts` y
`packages/platform/src/materialization/postgres.test.ts`.

Al medir `pg_stat_activity` paquete por paquete y con todo el repo corriendo a la vez se vieron dos
causas, la primera un defecto real del producto:

1. **Defecto del producto en `PostgresMaterializationStore` (`packages/platform/src/materialization/postgres.ts`).**
   El almacén mantenía un `Map<string, Pool>` sin tope con un pool propio de hasta `readerPoolMax`
   conexiones (`DATABASE_POOL_MAX`, 10 por defecto en producción) **por cada espacio**. Cada
   espacio consultado dejaba sus conexiones en reposo abiertas durante 10 s y su `Pool` retenido
   en memoria hasta cerrar el almacén o borrar el espacio. En una instalación con decenas de
   espacios consultados en una ventana corta (o en pruebas que crean un espacio por caso), el
   almacén multiplicaba `DATABASE_POOL_MAX` por la cantidad de espacios y agotaba el Postgres.
   En `@mixto/platform` solo, `postgres.test.ts` abría hasta ~40 conexiones `mixto_reader_*` en
   reposo a la vez (81 roles distintos), llevando el paquete a un pico de 46 conexiones.
2. **Concurrencia sin tope en `apps/web` y pruebas que dejaban conexiones abiertas hasta el cierre.**
   En `apps/web`, 30 de los 58 archivos crean su propia base de prueba (`poolMax: 4`, hasta 12 en
   `query-cache.test.ts`). Sin tope de hilos, Vitest abría tantos hilos como núcleos y `apps/web`
   solo llegaba a 45 conexiones. En conjunto, los cuatro paquetes con base sumaban 115 en picos
   individuales y alcanzaban 96 conexiones en simultáneo (+1 del monitor = 97, el límite exacto
   para roles `mixto_reader_*`). Además, `createTestDatabase().drop()` usaba `DROP DATABASE ... WITH
   (FORCE)` sin comprobar si alguna conexión seguía abierta, tapando posibles fugas.

## Decisión

1. **Tope compartido de conexiones de lectura en el producto (`packages/platform/src/materialization/reader-pool.ts`).**
   Se reemplaza el `Map<string, Pool>` sin cota por `createReaderPool`, un pool compartido entre
   todos los roles de lectura del almacén con tope global `readerPoolMax` (en producción sigue
   siendo `DATABASE_POOL_MAX`, sin variables nuevas).
   - Mantiene el aislamiento del ADR 0033: una conexión de un espacio nunca se reutiliza en otro.
   - Si llega una consulta de otro espacio y el tope está lleno, cierra primero la conexión en
     reposo más antigua (LRU) y espera a que cierre antes de abrir la nueva.
   - Si todas las conexiones están activas, la nueva petición espera su turno con el mismo plazo
     de conexión (`10 s`) y respetando `AbortSignal`. (La revisión cambió el orden de la fila y
     el error al vencer el plazo: ver "Cambios de la revisión".)
   - Las conexiones en reposo siguen cerrándose a los 10 s sin uso.
2. **Detección automática de conexiones abiertas en `createTestDatabase().drop()` (`packages/db/src/test-database.ts`).**
   Después de cerrar el pool principal y antes de borrar la base, `drop()` consulta
   `pg_stat_activity` (con un margen corto de hasta 250 ms para que Postgres termine de recoger
   sockets ya cerrados). Si queda alguna conexión abierta a esa base de prueba, borra la base igual
   en `finally` para no dejar basura y hace fallar `drop()` con el detalle de usuario, estado,
   aplicación y consulta. También se protegió `createTestDatabase` con `try/finally` para no dejar
   clientes administrativos ni bases huérfanas si falla la creación o las migraciones.
3. **Tope de hilos en `apps/web/vitest.config.ts` (`maxWorkers: 4`).**
   Sin tocar `max_connections` (sigue en 100) ni quitar el paralelismo de Turbo entre paquetes,
   `maxWorkers: 4` acota `apps/web` de forma independiente de la cantidad de núcleos de la máquina
   (de 45 a 23 conexiones pico).
4. **Limpieza en `packages/platform/src/materialization/postgres.test.ts`.**
   Las instancias extra del almacén creadas dentro de cuatro pruebas se cierran al terminar su
   prueba, y las dos pruebas que dejan un `pg_sleep` corriendo en el servidor tras cancelar o
   cerrar en curso terminan ese backend al terminar la aserción.

## Medición (antes y después)

Contra Postgres 16 con `max_connections = 100` (`superuser_reserved_connections = 3`):

| Ámbito                                | Pico antes   | Pico después                                        |
| ------------------------------------- | ------------ | --------------------------------------------------- |
| `@mixto/db`                           | 13           | 15                                                  |
| `@mixto/platform`                     | 46           | 18                                                  |
| `@mixto/connector-postgres`           | 11           | 11                                                  |
| `@mixto/web`                          | 45           | 23                                                  |
| `TURBO_FORCE=true pnpm test` completo | 96 (fallaba) | 46–49 (10/10 en verde)                              |
| …con la limpieza del ADR 0053         | —            | 55–72 (5/5 en verde; `main` en el mismo día: 42–59) |

## Riesgo que queda

Si en producción un solo proceso tiene muchos espacios consultando a la vez más allá de
`DATABASE_POOL_MAX`, las consultas adicionales esperan su turno en la cola de lectura del almacén
(como ya ocurre con el pool principal de la app) en lugar de tumbar la base. Conviene revisar si
conviene separar `MATERIALIZATION_POOL_MAX` de `DATABASE_POOL_MAX` en la tarea 24 (límites de la
instalación).

## Cambios de la revisión

Revisión en otra sesión, con Fable 5.2 y esfuerzo alto, el 2026-11-19. El almacén es una pieza N4
(ADR 0033) y se revisó así. Lo marcado como propuesta no estaba pedido.

### Lo que se confirmó

- **El aislamiento se sostiene.** Una conexión solo se reutiliza para el rol con que entró, tanto
  al tomarla del reposo como al pasarla a quien espera, y una conexión en uso nunca se desaloja.
  Probado con dos espacios que tienen una tabla del mismo nombre y datos distintos, con tope 1 y
  2: 40 consultas cruzadas y a la vez, cada una salió con su rol (`current_user`) y vio solo lo
  suyo; la conexión que pasa a quien espera por el mismo espacio llega limpia (`discard all`); a
  quien espera por otro espacio no le llega, se cierra y abre la suya; una lectura a medias
  termina entera mientras el otro espacio espera; y al cancelar una lectura a medias, el que
  esperaba entra con su rol.
- **No apareció ningún pedido que necesite dos conexiones a la vez.** El producto abre sesiones
  del almacén en un solo lugar (`query-run.ts`) y no retiene una conexión de la app mientras
  espera una de lectura. Las 50 pruebas de archivos y de caché de la app (`files*.test.ts`,
  `query-cache-files.test.ts`) pasan igual con el pool de la app y el tope de lectura los dos en
  2 (el valor del ejemplo de serverless) y los dos en 1. Los recorridos de punta a punta corren
  con los valores por defecto.
- **En serverless no cambia cómo viven las conexiones:** una función en pausa conserva las que
  tiene en reposo hasta que despierta, igual que antes. Cambia el total por función, que pasa de
  `DATABASE_POOL_MAX` por cada espacio consultado más las de la app, a dos veces
  `DATABASE_POOL_MAX`.
- **El pico bajó.** Medido aquí con el mismo guion (pico de conexiones de cliente en
  `pg_stat_activity`, cada 50 ms, en diez corridas de `TURBO_FORCE=true pnpm test`):

  | Código                               | Pico total | Pico de lectura | Corridas en verde |
  | ------------------------------------ | ---------- | --------------- | ----------------- |
  | Antes del arreglo (`768b8f6`)        | 73 a 89    | 19 a 52         | 9 de 10           |
  | El arreglo como llegó                | 46 a 59    | 6 a 8           | 8 de 10           |
  | Con la revisión                      | 46 a 61    | 7 a 8           | 10 de 10          |
  | Con la revisión, sin `maxWorkers: 4` | 60 a 64    | 8 a 10          | 3 de 3            |
| Con la limpieza del ADR 0053 | 55 a 72 | 8 a 9 | 5 de 5 |
| `main` sin ella, mismo guion y día | 42 a 59 | 8 a 9 | 5 de 5 |

La fila "con la revisión" es la del commit final. Con el código de la revisión hubo en total 27
corridas completas, todas en verde (tres de ellas con otras pruebas corriendo al lado).
Las dos filas nuevas son del 2026-11-19, otro pendiente: cinco corridas de `TURBO_FORCE=true pnpm
  test` con y cinco sin el cambio, el mismo guion (muestreo cada 50 ms de las conexiones de
clientes de `pg_stat_activity`, sin contar al monitor) y en la misma máquina. La limpieza suma
una conexión por proceso de pruebas que tiene bases (la del dueño, con sus candados de sesión):
entre 17 y 18 a la vez en el pico (antes, `create` y `drop` abrían cada una la suya por un
instante).
El pico sube unas 13 conexiones y queda a 25 del límite de 97 (3 de las 100 son del
superusuario); el tope de este ADR sigue valiendo. La limpieza abre además una conexión por
proceso durante unos milisegundos, al empezar.

El rojo de "antes" fue por plazos de pruebas con la máquina cargada, no por conexiones: en diez
corridas el agotamiento no se repitió, pero el pico quedó a 8 del límite de 97. Por paquete,
con la revisión y cada uno corriendo solo: `@mixto/db` 15, `@mixto/platform` 23 (suma un archivo
de pruebas con su base), `@mixto/connector-postgres` 11 y `@mixto/web` 26.

### Graves, arreglados

1. **Las diez corridas en verde del PR no se repitieron: salieron 8 de 10, y los dos rojos venían
   del propio arreglo.**
   - El detector de fugas de `drop()` contaba cualquier proceso que estuviera en la base, también
     los del servidor. En una corrida, la limpieza automática (`autovacuum`) entró a la tabla
     recién cargada de `files-million.test.ts` justo al borrar la base, y el cierre falló sin que
     nadie hubiera dejado nada abierto. Era una fuente nueva de rojos intermitentes, justo lo que
     el issue pedía quitar. Ahora solo cuentan las conexiones de clientes
     (`leakedConnections`, con su prueba).
   - Las dos pruebas nuevas del detector crean su base dentro de la prueba, con el plazo por
     defecto de 5 segundos; con todo el repo corriendo y la máquina cargada, una se pasó. Ahora
     tienen 30 segundos, como los `beforeAll` que crean base.
2. **Desalojar una conexión podía colgar a quien pedía, sin plazo y sin oír la cancelación, y
   perder el lugar para siempre.** El pool esperaba a que la conexión desalojada terminara de
   cerrar (`await client.end()`). Con una red que deja de contestar, ese cierre no termina:
   probado con un paso intermedio que se congela, la apertura siguiente seguía colgada a los 4
   segundos con la cancelación ya pedida, y con tope 1 la consulta que vino después falló aunque
   la red ya había vuelto, porque el único lugar seguía tomado. Ahora cada conexión tiene su socket a mano y cerrar tiene plazo (2 segundos): si no
   termina, el socket se corta. La espera por ese cierre oye la cancelación, y el lugar vuelve
   cuando el cierre terminó.
3. **Al borrar un espacio, su conexión en uso sobrevivía y se volvía a entregar.** `evictRole`
   solo cerraba las conexiones en reposo. Una sesión abierta durante `dropWorkspace` devolvía
   después su conexión al pool, con un rol que ya no existe; si el espacio se preparaba de nuevo,
   sus consultas entraban por esa conexión y fallaban (`relation "datos" does not exist`), y
   mientras se usara no se cerraba nunca. No cruza datos (el rol borrado no puede leer nada), pero
   es una conexión que sobrevive al borrado. Antes del arreglo el pool del rol se cerraba entero.
   Ahora las conexiones en uso del rol quedan marcadas y se cierran al soltarse, y
   `dropWorkspace` retira de nuevo después de borrar el rol, por si una sesión abrió conexión
   entre medio.
### Menores, arreglados

- **Un espacio con muchas consultas dejaba a los demás esperando detrás de su propia fila.** Antes
  del arreglo cada espacio tenía su pool y no dependía de los otros. Con el tope compartido y la
  fila en orden de llegada, probado con tope 2: un espacio con dos sesiones abiertas dejó a otro
  esperando 10 segundos para fallar, y si el primero tenía pedidos esperando, pasaban todos
  antes. No es un cuelgue (tiene plazo y error), pero es algo que el arreglo trajo. Dos cambios
  (**propuesta**):
  - Al soltarse una conexión pasa primero quien espera por el espacio con menos conexiones
    tomadas, y entre iguales el que llegó antes. Un espacio que ocupa todo el tope ya no pone a
    los demás al final de su fila.
  - Quien espera y no entra a su plazo falla con un error propio, "The store has no free
    connections", en vez del texto suelto de la librería. La clase sigue siendo `unavailable`,
    como antes del arreglo: es la que a la persona le dice "inténtalo más tarde".
    (`limit_exceeded` se probó y se descartó: su texto dice que la consulta pasó un límite, y la
    consulta no hizo nada mal.)

  Lo que **no** se resuelve aquí: no hay un mínimo por espacio. Si un espacio tiene todas las
  conexiones ocupadas con consultas largas, otro espera hasta que una termine o hasta sus 10
  segundos. Ver "Queda abierto".
- `close()` del almacén volvía sin esperar a las sesiones abiertas, que seguían con su conexión;
  antes (`pool.end()`) esperaba. Con el detector de fugas eso era una carrera contra su margen de
  250 ms. Ahora termina cuando la última conexión en uso se soltó y cerró.
- Tres documentos quedaron diciendo lo de antes: `docs/despliegue/serverless.md` ("cada rol abre
  a lo más `DATABASE_POOL_MAX` conexiones"), `docs/instalacion.md` (el total por instancia ahora
  es el doble de `DATABASE_POOL_MAX`: las de la app más las de lectura) y el ADR 0033 ("un pool
  por rol"). Puestos al día. No hay variable nueva, así que los ejemplos de entorno no cambian.

### Después de la revisión de Codex sobre otro cambio (`dbfb65e`)

Un hallazgo de Codex sobre el PR, corregido el mismo 2026-11-19 en el commit `dbfb65e`, que cambió
`reader-pool.ts` y su prueba (se anota aquí porque el ADR decía otra cosa):

- **El lugar de una conexión que cierra queda tomado hasta que termina de cerrar.** Al cerrar una
  conexión por reposo, porque se cayó en reposo, porque su espacio se retiró o porque se canceló a
  medio abrir, el pool contaba su lugar como libre de inmediato: el pedido siguiente abría otra
  mientras la vieja todavía existía, y por un rato había más conexiones que el tope. Ahora el lugar
  se guarda hasta que el cierre termina, o hasta el plazo de cerrar (2 s), que corta el socket. El
  desalojo ya lo hacía así. Lo que antes estaba arriba ("el lugar vuelve cuando el cierre
  terminó") ahora vale para todos los cierres, no solo el desalojo.
- **La excepción, a propósito:** una conexión soltada con error o por cancelación sigue dejando su
  lugar de inmediato. Lo que corría puede seguir en el servidor hasta su plazo (ADR 0033, "Cancelar
  no corta en el servidor"), y esperar ese cierre frenaría a los demás sin acortarlo. Por eso el
  tope es de este lado: por un rato el servidor puede tener más conexiones de lectura que el tope.
  (Cambió con el [ADR 0069](0069-la-baja-con-su-fila-y-cancelar-en-el-servidor.md): al soltar con error, el pool pide a la base que corte lo que corría,
  y el lugar espera el cierre como en los demás. El servidor se pasa del tope solo mientras
  llega el corte, en milisegundos.)
- **Seis pruebas nuevas** en `reader-pool.test.ts`, con una red lenta solo para la conexión vieja:
  cuatro casos de cierre lento (por reposo, porque se cayó en reposo, porque su espacio se
  retiró en reposo y porque se retiró en uso), la cancelada a medio abrir y el plazo de cerrar. El comentario del principio de `reader-pool.ts` se
  reescribió con la excepción.

### Anotado, sin cambio

- **El tope es de este lado, no del servidor.** Cancelar suelta el lugar de inmediato y la
  consulta sigue en el servidor hasta su plazo (ADR 0033, "Cancelar no corta en el servidor").
  Medido: con tope 2, seis `pg_sleep` cancelados uno tras otro dejaron seis conexiones de lectura
  activas en el servidor. No lo trajo este arreglo, pero es el camino que queda para agotar la
  base desde el producto. Las dos líneas `pg_terminate_backend` que el arreglo sumó a
  `postgres.test.ts` existen por esto: cortan el `pg_sleep` cancelado para que el detector de
  fugas no lo vea. No aflojan ninguna aserción (van después), pero tapan este costo en las
  pruebas. (Resuelto en el [ADR 0069](0069-la-baja-con-su-fila-y-cancelar-en-el-servidor.md): al rato, el tope vale también en el servidor, y los
  dos `pg_terminate_backend` ya no están.)
- **`maxWorkers: 4` no hace falta para pasar; da margen.** Sin él el pico sube de 46–61 a 60–64 y
  la corrida completa baja de unos 40 a unos 30 segundos en una máquina de 12 núcleos. No tapa
  nada: sin él no hubo rojos. Se deja.
- `createTestDatabase` ganó una opción `poolMax` que nadie usa. **Quitada** el 2026-11-19; `createDatabase` en `client.ts` conserva la suya, que sí se usa.
- Para poder cortar un cierre que no termina, el pool crea él mismo el socket de cada conexión
  (`node:net`), el mismo que la librería crea por defecto en Node. Si algún día el almacén corre
  en un entorno sin `node:net`, ese es el punto a cambiar.
- Con el tope lleno y varios espacios turnándose, cada consulta abre una conexión nueva (con su
  entrada por clave): es el precio de no pasar del tope.
- Una corrida de pruebas que se corta a medias deja bases `mixto_test_*` y roles
  `mixto_reader_*` huérfanos en el Postgres de prueba. Es anterior al arreglo. **Resuelto** el
  2026-11-19, con la limpieza del [ADR 0053](0053-limpieza-de-bases-y-roles-de-prueba-huerfanos.md).

### Queda abierto

- **Propuesta, para la tarea 24:** un tope de lectura propio (`MATERIALIZATION_POOL_MAX`, hoy es
  `DATABASE_POOL_MAX`) y un máximo por espacio dentro de él, para que ningún espacio pueda ocupar
  todas las conexiones de lectura de una instancia.
- **Propuesta, para la cola (ADR 0033 lo dejó anotado para la tarea 11):** cortar en el servidor
  al cancelar (`pg_cancel_backend` desde el mismo rol), o que la base note sola al cliente que se
  fue (`client_connection_check_interval` dentro de la transacción de lectura). Con eso el tope
  valdría también del lado del servidor y sobrarían los dos `pg_terminate_backend` de las
  pruebas. (Hecho en el [ADR 0069](0069-la-baja-con-su-fila-y-cancelar-en-el-servidor.md), con el pedido de corte del protocolo. Ahí se explica por qué
  no las otras dos.)
- ~~**Propuesta:** quitar la opción `poolMax` sin uso de `createTestDatabase`, y que una corrida
  cortada limpie sus bases y roles.~~ Hecho en el [ADR 0053](0053-limpieza-de-bases-y-roles-de-prueba-huerfanos.md).

### Cómo se prueba lo de la revisión

`packages/platform/src/materialization/reader-pool.test.ts` (13 pruebas, contra Postgres de
verdad): los cruces con tope 1 y 2, el traspaso a quien espera, la lectura a medias, la
cancelación con otro esperando, el borrado de un espacio con una sesión abierta, el reparto de
la espera, el error al vencer el plazo, la cancelación mientras se espera y mientras la conexión
se abre, el desalojo con la red congelada, el cierre que espera y el cierre por reposo. Con el pool como llegó fallan cinco: las
de los graves 2 y 3, las dos del reparto de la espera y la del cierre. `packages/db/src/test-database.test.ts` suma la del
detector. Comprobado además a mano, sin dejarlo en el repo: un almacén sin cerrar en
`files.test.ts` hace fallar `drop()` con el detalle de las dos conexiones.

## Cómo se reparte el tope de la corrida ([ADR 0086](0086-tope-de-conexiones-para-toda-la-corrida-de-pruebas.md))

Lo que este ADR acotó (el pool de lectura del almacén, `maxWorkers: 4`, las pruebas que abren lo
justo) acotaba cada pieza por separado, y nada acotaba la suma: el pico de toda la corrida llegaba
a 90 de las 97 conexiones. Desde otro cambio el tope de las pruebas es de **toda la corrida** y lo pone
el Postgres de prueba, no el reparto por paquete:

- **72 lugares** de las 97 conexiones a clientes. Los otros 25 son el margen para lo que la
  compuerta no cuenta: los intentos de quien espera (milisegundos), el vigilante de una medición,
  un `psql` a mano.
- **Se reparten por archivo de pruebas**, no por paquete: cada archivo toma antes de empezar una
  reserva entera, todo o nada (su máximo de conexiones más la de su propia reserva), y la suelta
  al terminar. Por defecto 8 por archivo; los que necesitan más (medido) lo declaran en el
  `vitest.config.ts` de su paquete. Cualquiera sea el orden, la cantidad de hilos o de paquetes a
  la vez, la suma de las reservas no pasa de 72.
- **El conteo** está en el `connect` de `pg.Client`: un archivo que abre más de lo que reservó
  falla con un error que nombra el archivo, y no pide lugares nuevos a mitad de camino.
- **Una prueba que encuentra el tope lleno espera su turno, no falla**: espera antes de empezar,
  fuera de todo plazo de prueba.
- `maxWorkers: 4` **se queda**, pero ya no para las conexiones sino para el trabajo de CPU a la
  vez. La tabla "Medición" de este ADR es de antes de la compuerta; la de después está en el
  ADR 0086.
