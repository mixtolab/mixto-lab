# 0080. `client_encoding` y `extra_float_digits` en cada tanda del almacén

Fecha: 2026-11-20. Estado: aceptada, revisada (ver "Cambios de la revisión"). Arreglo (N3). Toca `packages/platform/src/materialization/`, ruta sensible: lleva revisión propia.
Sigue la forma del [ADR 0059](0059-plazo-de-cada-lote-en-el-conector-de-postgres.md) ("Cambios del
arreglo" y su revisión), que cerró lo mismo en el conector de Postgres. Lo marcado como
propuesta no estaba pedido.

## Cambios de la revisión

Revisión propia (Fable 5.2, esfuerzo alto, 2026-11-20), contra Postgres 16.16 y 17.12.
**Pasa sin hallazgos graves: el código y las pruebas no cambiaron.** La revisión corrigió dos frases
de este ADR que no se sostenían (las de `TimeZone`, más abajo) y deja un hallazgo que no es de este
arreglo, para un issue propio.

### Lo que se reprodujo

- **Las corridas que afirma el PR.** Las 260 pruebas de `postgres-session.settings.test.ts` pasan
  en 16.16 y en 17.12, y `src/materialization` entero también: 378 en cada versión. Con el
  `postgres-session.ts` de `origin/main` fallan 194 de las 260 en las dos versiones: las 3 del
  pedido y 191 de comportamiento, y de esas, las 11 que fallan solo porque ahora se rechaza más.
  Las 47 de "lo devuelve dentro de la misma tanda" pasan con main, como dice el PR.
- **`postgres.test.ts` y `reader-pool.test.ts` no se tocaron** (`git diff origin/main...HEAD` sobre
  los dos está vacío) y pasan en las dos versiones. `pnpm lint` (el mismo aviso `info`, que no es
  de este PR), `pnpm check:agnostic` y el `typecheck` de `platform`, en verde.
- **Codex no revisó** (falló por cuota): no hay hilos suyos, ni abiertos ni cerrados.

### La guarda del supuesto delata de verdad

Las pruebas "lo devuelve dentro de la misma tanda" son la guarda de que el servidor corre el
`fetch` entero antes de escribir su primera fila. Se comprobó que delatan a un servidor que no lo
haga, corriendo sus mismas formas sin cursor, con una conexión propia, en 16.16 y 17.12:

- con el cambio en la fila 2 y la vuelta en la 4, de cinco filas, las filas 2 y 3 llegan mal: el
  texto como `���{��` en vez de `日本語`, y `0.1 + 0.2` como `0.3`;
- por la sesión, una sola tanda de 200.000 filas anchas (unos 70 MB, calculado y no medido: muy
  por encima de `work_mem`, que deja el almacén de filas del servidor en memoria solo hasta
  4 MB), con el cambio de codificación en la fila 1.000 y la
  vuelta en la 150.000, y el de los dígitos entre la 2.000 y la 140.000: 0 filas mal leídas. La
  misma con el cambio dejado: error, y no llega ninguna fila.

### Lo que se intentó para romperlo, y aguantó

Todo por la sesión del almacén, en las dos versiones. En cada caso llegó un error o llegaron los
valores buenos, y la sesión quedó sirviendo en `UTF8` y `3`:

- **Otro camino de lectura.** No hay: lo que escribe una persona corre solo por `execute`
  (`declare` y `fetch`). El catálogo (`introspect`) manda dos consultas fijas de la sesión sobre
  `pg_catalog`, sin nada de la consulta entre medio, y la carga usa otra conexión y no lleva texto
  de nadie.
- **Alcances mezclados** (`set_config` local y de sesión, en cualquier orden, con `null`, y el
  cambio en la última fila de una tanda con la vuelta en la primera de la siguiente): vale el que
  queda al terminar la tanda, que es el que lee el `show`.
- **Funciones de la base:** con cláusula `SET` (el servidor la deshace al salir de la función, y
  las filas se escriben después: llegan bien), que devuelven conjunto (en `plpgsql` y en `sql`, en
  el `from` y en la lista), estables (corren al ejecutar: falla), con un bloque de excepción que
  deshace el cambio (llega bien), con `set session`, con `reset` y con `reset all` (fallan).
- **Los nombres de las columnas** fuera de ASCII, con uno que SJIS sabe escribir (`列名`): el
  servidor los escribe al terminar el `fetch`, como las filas. Con el cambio dejado falla con el
  mensaje del ajuste; con el cambio devuelto llegan bien.
- **Lo que la sesión ya cuidaba.** Una tanda posterior a la primera que falla por el ajuste, con
  el plazo ocioso puesto en 0 por la consulta, deja la conexión `idle` en `pg_stat_activity` antes
  de que nadie cierre el cursor: se deshace ahí mismo. Una consulta que se quita los dos plazos y
  duerme en la tanda siguiente sale como `timeout` a su plazo (1,5 s).
- **El mensaje** es fijo y la clase es `syntax`, la misma que eligió el conector (ADR 0059): la
  fuente no corrió la consulta como venía escrita.
- **`DateStyle`** con sus nueve variantes sobre `date`, `timestamp`, `timestamptz` y `time`: error,
  o el mismo valor. El conversor solo acepta la escritura ISO.

### Lo que no se sostenía del texto: `TimeZone` (corregido; no es de este arreglo)

Este ADR decía que `TimeZone` "entrega el mismo instante con cualquier zona" y que ningún otro
ajuste "entrega un valor distinto en silencio". No es cierto en los bordes del calendario:

- `select timestamptz '9999-12-31 23:00:00+00' as t, set_config('timezone', 'Asia/Tokyo', true)`
  entrega `null` en vez de `9999-12-31T23:00:00Z`, sin error. Lo mismo con
  `timestamptz '0001-01-01 00:00:00+00'` y `America/Santiago`. En 16.16 y 17.12.
- **La causa no está en la sesión.** Con otra zona el servidor escribe el mismo instante con la
  hora de ese lugar (`10000-01-01 08:00:00+09`), y el conversor común (`toDatetime`, en
  `packages/connectors/src/values.ts`) mira si el año cabe **antes** de llevar el instante a UTC:
  un año 10000, o uno marcado `BC`, sale como nulo aunque en UTC el instante quepa. Pasa con
  cualquier fuente que escriba un instante con su desfase, sin que nadie cambie un ajuste.
- **Ya pasaba en main**, con la sesión de antes de este arreglo, y pasa igual en el conector de
  Postgres, que tampoco fija la zona en cada lote. Las dos cosas se corrieron: el almacén con el
  `postgres-session.ts` de `origin/main`, y las mismas dos consultas por la sesión del conector,
  en 16.16 y 17.12.
- **No se arregló aquí, y no se sumó `TimeZone` a `PINNED_SETTINGS`.** Fijar la zona en cada tanda
  taparía el síntoma solo en el almacén y haría fallar toda consulta que deje la zona cambiada,
  que hoy entrega bien todos los demás instantes. Lo robusto es que el conversor lleve el instante
  a UTC y recién entonces mire si cabe. Ese archivo es del contrato de los conectores y no es de
  este PR: va a un issue propio. Es un valor equivocado sin aviso, de la clase que otro cambio llama
  "no es un menor", aunque solo alcanza a los instantes a menos de un día del comienzo del año
  0001 o del final del 9999 (los centinelas de "fin de los tiempos" caen ahí).

### Menores que quedan (van a un issue, no se arreglaron aquí)

Todos en `postgres-session.settings.test.ts`, salvo el último:

- La prueba "después del error la conexión queda suelta" (línea 920) mira `pg_stat_activity`
  después de cerrar el cursor (`run` lo cierra, línea 124): no distingue "se deshace ahí mismo" de
  "se deshace al cerrar". El código lo hace bien (comprobado a mano, arriba).
- No hay prueba de nombres de columna fuera de ASCII ni de una tanda grande, con el almacén de
  filas del servidor en disco. Las dos pasan a mano.
- Dos de las 260 pruebas no afirman nada: "una función de la base la cambia" vuelve en seguida
  con `UTF8` y con `SQL_ASCII` (`if (trivial) return`, línea 448). Cuentan como pruebas que pasan.
- La prueba "TimeZone: llega el mismo instante" (línea 991) usa una sola fecha, de 2026: no ve el
  caso de arriba.
- `afterAll` cierra dos veces la conexión del dueño (líneas 92 y 95). No hace daño.
- En `beginRead` (`postgres-session.ts`, línea 159) los dos ajustes van antes de `setTimeouts`: en
  main lo primero que se fijaba eran los plazos. Nada exige ese orden (la consulta se lee en el
  `declare`, que es otro pedido), y las dos sentencias son de la sesión y no esperan nada: que los
  plazos vuelvan a ir primero es solo orden.

## Qué pasaba

La sesión del almacén ([ADR 0033](0033-almacen-de-materializacion.md), `postgres-session.ts`) lee
la consulta de una persona sobre las tablas de una conexión de archivos o materializadas. Tenía los
dos huecos que otro cambio cerró en el conector:

- **`client_encoding`.** No lo fijaba ni lo leía. La librería decodifica siempre como UTF-8. Una
  consulta que lo cambia (`set_config('client_encoding', 'SJIS', true)`, o una función de la base
  cuyo cuerpo ejecuta un `set`) hacía llegar los textos mal decodificados, sin error y como si
  fueran el dato.
- **`extra_float_digits`.** Lo fijaba una sola vez, al abrir la transacción (`beginRead`). La
  consulta lo puede bajar mientras entrega filas: con 0 para abajo el servidor redondea los
  decimales de punto flotante al escribirlos, y `123456.789` llegaba como `100000`.

Una consulta sobre una tabla de archivos puede quedar en un dataset publicado, y entonces le
entrega a otros un dato equivocado como si fuera bueno.

## Decisión

**Cada tanda fija los dos ajustes antes del `fetch` y los lee después, en el mismo pedido.** El
pedido de una tanda (`fetchPlan`) queda así, y la sesión lo manda por el protocolo simple, como ya
hacía:

1. `set local statement_timeout = …` y `set local idle_in_transaction_session_timeout = …`, con el
   tiempo que queda (`setTimeouts`, igual que en main);
2. `set local client_encoding = 'UTF8'`
3. `set local extra_float_digits = '3'`
4. el `fetch`
5. `show client_encoding`
6. `show extra_float_digits`
7. `set local idle_in_transaction_session_timeout = …` otra vez, último, como desde otro cambio.

La lista de ajustes (`PINNED_SETTINGS`) es una sola, y la usan los tres pasos: fijarlos, leerlos y
compararlos. Si alguna lectura no dice el valor que fijó la sesión (`UTF8` y `3`, por igualdad
exacta), la tanda **no se entrega**: el llamado falla con la clase `syntax` y el mensaje de la
fuente dice qué ajuste cambió, sin nada de la consulta ni de sus filas. La transacción se deshace
ahí mismo (como con cualquier tanda que falla), y con ella el cambio.

- **Va en el mismo pedido**, sin nada entre el `fetch` y las lecturas: la consulta corre solo
  dentro del `fetch`, y el servidor no corre ninguna parte suya entre las dos. No depende del aviso
  del servidor (`ParameterStatus`): desde la versión 14 lo manda al terminar el pedido y solo si el
  valor final es distinto del último dicho, así que un cambio y su vuelta dentro de un mismo pedido
  no se ven.
- **Se fija antes del `fetch`** porque una función que dice ser inmutable corre al planificar (en
  el `declare`), y dejaría el ajuste cambiado para la tanda; y para que la tanda no dependa de lo
  que haya tomado la conexión al abrirse (la sesión del almacén funciona igual a través de un
  intermediario de conexiones, que reparte una conexión distinta por transacción).
- **`beginRead` los fija también**, con la misma lista, antes de todo lo demás. El texto de la
  consulta se lee al declarar el cursor con la codificación que tenga la sesión en ese momento, y
  no debe ser la que dejó quien usó la conexión antes. Es propuesta: no estaba pedido, pero cuesta
  una sentencia en un pedido que ya existía.
- **Es `show` y no `current_setting(…)`.** La consulta puede cambiar el `search_path` de la
  transacción y poner primera una función suya con ese nombre que diga `UTF8`. Un `show` no
  resuelve ningún nombre. Hay prueba, con una `current_setting` falsa puesta primera en el
  `search_path`, para los dos ajustes.
- **Falla cerrado.** El pedido cuenta como tanda solo si la librería entregó un resultado por
  sentencia, ni una más ni una menos; el `fetch` contestó un `FETCH`; cada lectura contestó un
  `SHOW` con una sola fila de un solo texto. Cualquier otra cosa se toma por conexión perdida
  (`unavailable`), nunca por una tanda vacía, que terminaría la lectura corta y sin error. Se lee
  por posición (`batchOf`), no con `find`.
- **Se rechaza todo lo que no sea el valor de la sesión**, aunque sea equivalente: `SQL_ASCII`
  (el servidor no convierte), `UNICODE` (el servidor lo acepta como UTF-8 pero `show` dice
  `UNICODE`), y `1` y `2` de `extra_float_digits` (el servidor escribe lo mismo que con 3).
  Aceptarlos exigiría comparar nombres y saber qué escribe cada versión del servidor con cada
  valor; rechazar es seguro.
- **No se copió `BatchRequest`.** El conector tiene un pedido por protocolo extendido porque la
  copia de la consulta viaja en el `fetch`. El del almacén no lleva texto de nadie (la consulta va
  en el `declare`, como sentencia preparada), así que sigue siendo un pedido simple, todo en ASCII,
  y la librería entrega un resultado por sentencia.
- **No se agregó `@mixto/connector-postgres` como dependencia** de `platform`: la lista de ajustes
  es local, para no tocar `package.json` ni `pnpm-lock.yaml`. Los dos archivos dicen cuál es el
  otro.

### Por qué no rechazar la consulta que lo cambia

Es lo mismo que dice el ADR 0059: el filtro no ve lo que hace una función de la base, y ningún rol
puede dejar de poder fijar `client_encoding` ni `extra_float_digits`. Comprobar en la sesión vale
para toda consulta, sea cual sea el camino por el que cambió.

## Lo que se midió

Contra Postgres 16.16 y 17.12.

- **Las pruebas** (`postgres-session.settings.test.ts`, 260) corren la sesión del almacén con cada
  una de las 41 codificaciones que el servidor acepta del lado del cliente (la lista se compara
  con la del servidor en cada corrida) y con los seis valores de `extra_float_digits` que se
  prueban (`-15`, `-8`, `-1`, `0`, `1`, `2`). Para cada uno: lo cambia y lo deja (con una sola
  tanda y con una por fila), lo cambia en una tanda y lo devuelve en la siguiente, lo cambia en una
  tanda de más adelante, una función de la base lo cambia sin que la consulta lo nombre. Y, aparte:
  el cambio al planificar, la `current_setting` falsa, los alias, `UNICODE`, `set_config(…, false)`,
  un `set` suelto, una cuenta con otro valor por defecto (`alter role … set …`), un error de la
  consulta después del cambio, el mensaje fijo, y que después del error no queda una transacción
  abierta. Los testigos se arman en el servidor, o salen de una tabla del almacén, nunca de un
  literal: un literal entra con la codificación que haya y sale con la misma, y no delata nada.
- **Con el `postgres-session.ts` de `origin/main` fallan 194 de las 260**: tres son las del pedido
  (`fetchPlan` y `batchOf` no existen en main) y 191 son de comportamiento. De esas 191, once
  fallan solo porque la sesión ahora rechaza más y no porque llegara un dato malo: tres de
  `SQL_ASCII`, `UNICODE`, las seis de `1` y `2`, y la de volver a la base su valor por defecto.
  Las demás son textos que llegaban mal decodificados o números que llegaban redondeados, sin
  error. Se reproduce con `git checkout origin/main -- packages/platform/src/materialization/postgres-session.ts`
  y el archivo de pruebas.
- **No fallan con main** las de "lo cambia y lo devuelve dentro de la misma tanda" (47: una por
  codificación y una por valor de `extra_float_digits`): ya llegaban bien. Son la guarda del
  supuesto, no una prueba del arreglo. Tampoco fallan las de `UTF8`, que no cambian nada, ni las de
  abajo sobre los otros ajustes y las cuentas con otro valor por defecto: dicen que lo que ya
  andaba sigue andando.
- **Los otros ajustes que la sesión fija** (`DateStyle`, `bytea_output`, `TimeZone` e
  `IntervalStyle`), con el cambio vigente al terminar la tanda, tienen sus pruebas en el mismo
  archivo, y corren en las dos versiones: `DateStyle` con `German`, `SQL`, `Postgres` y sus
  variantes da error (`AppError`, "a connector produced a value that is not a valid date" o
  "datetime"), con `ISO, DMY` entrega el mismo valor; `bytea_output = escape` da error; `TimeZone`
  entrega el mismo instante con las tres zonas y la fecha que se probaron (de 2026);
  `IntervalStyle` entrega el intervalo como texto con otra escritura (`P1DT2H`). No se agregaron a
  la lista. Es lo mismo que midió el conector (ADR 0059).
  - **Corregido en la revisión:** aquí decía que `TimeZone` entrega el mismo instante "con
    cualquier zona" y que ninguno "entrega un valor distinto en silencio". Con un instante a menos
    de un día del comienzo del año 0001 o del final del 9999 llega `null`, sin error. La causa
    está en el conversor común y ya pasaba en main: ver "Cambios de la revisión".
- **Dos pruebas de cuenta con otro valor por defecto** (`alter role … set …`) corren con un almacén
  nuevo: un `alter role` solo vale para conexiones nuevas, y las demás pruebas tienen el pool con
  conexiones abiertas. Son guardas: la conexión del almacén fija los dos valores en cada
  transacción desde antes, y pasan también con el código de main.
- **Cada prueba de cambio afirma el mensaje de la fuente que nombra el ajuste**, no solo la clase
  `syntax`: esa también la da cualquier error de la consulta (un carácter sin conversión, una
  función que no se encuentra) y la prueba pasaría por otra razón.
- **Lo que ya cuida la sesión no cambió.** `postgres.test.ts` no se tocó (`git diff main` sobre él
  está vacío) y pasa entero: el plazo, el plazo ocioso, cancelar en el servidor, el rol aislado, la
  baja con su fila.

## Lo que se supone, y qué pasa si falla

- **Que el servidor corre el `fetch` entero antes de escribir su primera fila.** Es lo que hace
  Postgres con una sentencia de utilidad que devuelve filas (`PORTAL_UTIL_SELECT`: `FillPortalStore`
  y después `RunFromStore`; `printtup` pasa cada valor a texto y lo convierte en ese momento). Es
  lo que midió el ADR 0059 por el conector, y vale igual aquí porque la sesión del almacén también
  lee con cursor desde otro cambio. Si un servidor mandara las filas a medida que las calcula, una
  consulta que cambia un ajuste y lo devuelve dentro de una misma tanda entregaría las filas de en
  medio mal escritas, sin error. No se pierde ni se cambia ningún dato guardado: es una lectura. Lo
  guardan las pruebas "lo devuelve dentro de la misma tanda", que corren con cada codificación y
  cada valor y fallan si el servidor cambia.
- **Que la librería entrega un resultado por sentencia de un pedido simple, en orden.** Si no lo
  hiciera, `batchOf` no encuentra lo que espera y la tanda falla como conexión perdida: nunca se
  entrega. Lo prueba `batchOf` con respuestas armadas a mano.
- **Que la librería manda UTF-8 al conectar.** Con la codificación fijada en cada transacción ya
  no hace falta para las tandas, pero el `declare` lee el texto de la consulta antes de la primera.
  `beginRead` la fija antes. Hay prueba con una cuenta cuya codificación por defecto es SJIS.
- **Que `show` dice lo que hay en uso.** No siempre con el nombre canónico (`UNICODE`): se rechaza.

## Lo que cuesta

- Cuatro sentencias más por tanda, en el mismo pedido: ninguna ida y vuelta más.
- Una consulta que deja `client_encoding` o `extra_float_digits` distinto al terminar una tanda ya
  no corre. Lo que corría entregaba sus datos mal.
- Una consulta que devuelve un ajuste "a su valor por defecto" (`set_config(…, null, true)`) falla
  si ese valor no es el de la sesión. Con los dígitos, el de la base es `1`, no `3`: lo que llegó
  no es incorrecto, pero tampoco es lo prometido. Rechazar es seguro.
- **No cubre el texto de un mensaje de error.** Si la consulta cambió la codificación y después
  falla, el mensaje de la fuente (`sourceMessage`, que solo ve quien administra la conexión) puede
  traer sus textos mal leídos. No es un dato. Es lo mismo que dejó abierto el conector.

## Para las tareas que siguen

- Una sesión que lea por tandas con un cursor lo que escribe otra persona fija cada ajuste que
  cambia cómo llega un valor antes de cada `fetch` y lo lee después, con `show`, en el mismo
  pedido. Se suma a `PINNED_SETTINGS`, y las pruebas de `postgres-session.settings.test.ts` sirven
  de molde.
- Al subir de versión de Postgres, correr ese archivo: sus pruebas "lo devuelve dentro de la misma
  tanda" dicen si el servidor sigue mandando un `fetch` entero de una vez.
- **Propuesta:** que el conector y el almacén compartan la lista de ajustes y el armado del
  pedido, en un paquete que los dos usen. Hoy son dos copias de tres líneas de datos; compartirlas
  exige una dependencia nueva entre `platform` y un conector, y no cabía aquí.
- `DateStyle` y `bytea_output` fallan con un `AppError`, no con un error de la fuente (igual que en
  el conector): que salgan como `syntax` sigue abierto.

## Cambios por el control local: las conexiones de la corrida entera

El control local de otro cambio dio rojo en `pnpm test` sobre main 1f9952f: con todos los paquetes a
la vez contra un mismo Postgres (97 conexiones para roles sin privilegios, ADR 0045), se agotaron
las conexiones. Fallaron ocho pruebas de `connector-postgres` ("The source ran out of a resource")
y una de este PR ("una cuenta con otros dígitos por defecto…"). El control anterior, sin estas
pruebas, había pasado. Lo marcado como propuesta no estaba pedido.

### Lo que se midió

Con `TURBO_FORCE=true pnpm test` contra un Postgres con `max_connections` de fábrica (100), y
un muestreo de `pg_stat_activity` cada 50 ms (conexiones de clientes, sin contar al monitor):

| Corrida                                             | Pico  | Resultado                                                                                                                           |
| --------------------------------------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------- |
| El PR como estaba (sin tope de hilos)               | 97    | rojo: 6 fallas, también `legacy`, `reader-pool` y `jobs` de platform                                                                |
| El archivo recortado, sin tope de hilos (dos veces) | 97    | rojo las dos: fallas en `connector-postgres` y en `platform`                                                                        |
| Main sin el archivo de este PR                      | 94    | verde, pero a 3 del límite                                                                                                          |
| Tope de hilos, con el archivo como estaba (dos)     | 85-87 | verde las dos                                                                                                                       |
| Tope de hilos, con el archivo recortado (cinco)     | 84-90 | verde cuatro; una roja por una prueba de plazo de la app, no de conexiones (`query-jobs.test.ts`, "con proceso residente también…") |

Lo que se ve:

- **Main ya estaba al borde.** Sin este PR el pico era 94 de 97 (el ADR 0045 medía 46-72): los
  paquetes con base (`platform`, `db`, `connector-postgres`) abren tantos hilos como núcleos y
  cada uno suma su base, su pool de 4 y una conexión del dueño (la de la limpieza, ADR 0053). En la corrida
  entera hay entre 20 y 34 conexiones a la base `postgres` a la vez. Cualquier archivo con base que
  se sume empuja el pico por encima de 97, y quien se queda sin conexión es el que justo abre una:
  por eso las fallas caen en pruebas que no son las nuevas.
- **El archivo de este PR sumaba entre 4 y 6 al pico de platform** (44 sin él, 48-50 con él).
  Medido solo, el archivo llega a 5 conexiones.

### Qué se hizo

1. **El archivo abre lo justo y cierra lo que abre** (`postgres-session.settings.test.ts`):
   - El almacén de las pruebas tiene tope de lectura 1 (`readerPoolMax: 1`): las pruebas corren de
     a una y cada una usa una sola sesión. Antes eran 4, y cada `newStore()` con otros 4.
   - Se quitó la conexión propia del dueño y las dos de las pruebas de ajustes (`new Client`): el
     dueño usa el pool de la base de prueba, que ya tiene sus 4 conexiones, y las de prueba salen
     de ese mismo pool y se descartan al terminar (`release(true)`). Quedan una conexión al final,
     para borrar el rol, y las del pool.
   - Las dos pruebas de "una cuenta con otro valor por defecto" necesitan un almacén nuevo (un
     `alter role` solo vale para conexiones nuevas). Ahora el almacén y su sesión se cierran al
     terminar la prueba (`withFreshSession`) y no al final del archivo.
2. **Propuesta: `maxWorkers: 4` en `platform`, `db` y `connector-postgres`**, como el ADR 0045 ya
   hizo con `apps/web`. No quita el paralelismo entre paquetes de Turbo, no sube ningún plazo ni
   `max_connections`, y no cambia ninguna prueba. La corrida completa tarda entre 85 y 100 s (con
   la máquina cargada por otras corridas), contra unos 90 antes. Solo con el archivo recortado no
   alcanzaba: dos corridas rojas. Solo con el tope alcanzaba, pero el archivo seguía sumando; las
   dos cosas juntas dejan el pico en 84-90.

### Lo que queda abierto

- **El margen sigue siendo corto: 84-90 de 97.** Los picos grandes no son de este PR: un archivo de
  `platform` con 17-22 conexiones de lectura a la vez, otro de `web` con 12 (`query-cache`) y una
  conexión del dueño por cada hilo de cada paquete. Cada archivo con base que se agregue desde
  aquí come de ese margen. Lo robusto es que la corrida no dependa de cuántos archivos hay: un
  tope de conexiones de toda la corrida (por ejemplo, un solo proceso que reparta las bases de
  prueba), o correr los paquetes con base de a uno con `turbo --concurrency`. No cabía aquí.
- Una prueba de `apps/web` (`query-jobs.test.ts`, "con proceso residente también: no se queda
  esperando para siempre") falló una vez de siete corridas con la máquina cargada: un plazo
  corto de 1 s. No es de conexiones y no se tocó.
