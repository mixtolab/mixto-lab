# 0066. Segunda ronda del contrato del conector

Fecha: 2026-11-20. Estado: aceptada, revisada (frontera F1-2; ver "Cambios de la revisión"). **Aprobada por el equipo el 2026-11-20**, en dos
respuestas del mismo día: primero las diez decisiones de "Para el equipo" (del 0 al 9), con la salida
recomendada en cada una (la A en el punto 2); después, sobre un caso que la propuesta no traía,
que **las listas van sin tipo** (la salida B de "Punto 2, las listas"). Tarea 26 de F1, contrato que aprueba el equipo. Lo marcado como propuesta no estaba pedido.

Lo pedido: cerrar los huecos del contrato del conector (ADR 0022) que dejaron anotados los ADR
0030, 0031, 0035, 0036 y 0044, más los tres que sumó otro pendiente. Son nueve puntos. Queda
terminada cuando el equipo aprobó cada cambio, la suite de conformidad ampliada prueba cada punto, las
cuatro referencias y la plantilla la pasan, y la guía queda al día.

Se hizo en dos fases: primero la propuesta, sin código (la sección "Para el equipo", al final), y
después de la respuesta del equipo, la construcción.

**Cambio del 21-nov-2026 (decisión del equipo, otro pendiente, ADR 0089):** el `time` acepta `24:00:00` y
el segundo 60 pasa al minuto siguiente, como Postgres. Está en el punto 10 de "Decisión". La
revisión propia corrigió ese punto el mismo día: el segundo 60 lleva su fracción. Y el equipo decidió,
también ese día, que una hora que Postgres rechaza es un error que se ve, nunca un nulo.

**Cambio del 22-nov-2026 (decisión del equipo, otro pendiente, ADR 0106):** el contrato revisa los
límites de cada llamado antes de llegar al conector, como el punto 4 hace con las opciones de
`read`. Un límite que no es un número finito y mayor que 0 se rechaza sin llamar al conector. Está
en el punto 11 de "Decisión", y la suite pasa de 26 a 27 comprobaciones (`limits`). La versión del
contrato no cambia (va en la 3 desde el ADR 0100): el manifiesto es el mismo.

## Decisión

**El contrato pasa a la versión 2** (`contract: 2`). Un conector escrito para la 1 se rechaza al
registrarlo, con un mensaje claro. No hay nada que convertir: el manifiesto no se guarda.

| Punto | Qué cambia en el contrato                                                                                                                                                    |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | El dialecto declara `stringEscape` (`doubled` o `backslash`): cómo se escapa una comilla dentro de un texto entre comillas simples. Obligatorio, sin valor por defecto.      |
| 2     | El dialecto puede declarar `parameterTypes`: cómo se llama en la fuente el tipo de cada parámetro. Con eso `placeholder` escribe la marca con su tipo: `CAST($1 AS bigint)`. |
| 3     | El dialecto declara `statementSeparator` (`semicolon` u `optional`). Obligatorio, sin valor por defecto.                                                                     |
| 4     | `checkConnector` valida y completa las opciones de `read` contra `resource.fields` antes de llamar al conector.                                                              |
| 5     | El arnés de la suite entrega `missingRead(marca)`: una lectura que tiene que fallar.                                                                                         |
| 6     | `read_only_session` promete el efecto, y dice quién decide: la fuente.                                                                                                       |
| 7     | `not_detected` es una revisión completa. Quien miró una parte dice `unknown`.                                                                                                |
| 8     | El tope de 1.000 dígitos vale también para un `bigint` (no cambia el contrato).                                                                                              |
| 9     | Requisito nuevo, `local_files`. Ningún paso nuevo en la prueba de conexión.                                                                                                  |

### 1. Los textos entre comillas simples

- `SqlDialect.stringEscape` se declara mirando la documentación de la fuente, como
  `identifierEscape`. No tienen por qué ser iguales.
- El analizador y el filtro de solo lectura (`@mixto/query`) leen los textos con `stringEscape` y
  los nombres citados con `identifierEscape`. Antes leían los dos con el de los nombres.
- Cuando el texto trae una barra invertida, el filtro y el analizador de una fuente sin
  parámetros siguen comparando varias lecturas. Entre ellas está siempre la del dialecto, exacta.
  Si el dialecto declara barra invertida en los textos y no en los nombres, esa lectura se suma
  aparte: con las de antes no salía, y un `delete` detrás de un nombre terminado en barra pasaba
  por texto (hay prueba, y falla sin esa lectura).
- Para los dialectos de hoy nada cambia: en los cuatro, textos y nombres se escapan igual.
- **Postgres** declara `doubled` y la sesión fija `standard_conforming_strings = on` al abrirse
  (`connection.ts`). Así lo declarado no depende del servidor, de la base ni de la cuenta.
- **La bodega** declara `backslash`. **El almacén de materialización**, `doubled`.

### 2. La marca de parámetro con su tipo

- `parameterTypes` tiene ocho claves: `integer`, `decimal`, `float`, `boolean`, `date`,
  `datetime`, `instant` y `time`. `datetime` se parte en dos porque en la fuente suelen ser dos
  tipos: `instant` es el que termina en `Z`, `datetime` la hora de reloj. Un `datetime` nulo va
  como hora de reloj.
- El texto nunca lleva tipo: así se sigue comparando con columnas como `uuid`.
- **Una lista tampoco** (decisión del equipo del 2026-11-20, salida B). Una lista va siempre junto
  a una columna (`id in ({{ids}})`), que le da tipo. Con tipo, una lista de números viajaría
  como decimal, porque la declaración de una lista no tiene "entero": contra una columna entera
  la base no usaría su índice, y contra una de texto fallaría. Para una lista nada cambia
  respecto de antes. `placeholder` tiene para eso `{ typed: false }`.
- La forma es la estándar, `CAST(<marca> AS <tipo>)`, y el dialecto declara solo el nombre del
  tipo. El nombre va escrito en la consulta, así que el manifiesto lo acepta solo si es un nombre
  de tipo: de una a cinco palabras y, si quiere, su tamaño entre paréntesis.
- `placeholder(dialecto, posición, parámetro)` recibe ahora el parámetro entero, no solo su
  nombre.
- **Postgres** y **el almacén de materialización** lo declaran: reciben los valores como texto.
  El entero es `bigint` y no `integer`, para que un identificador de 19 dígitos no falle según
  el valor; contra una columna entera de cualquier tamaño sigue usando su índice.
- **La bodega** no declara nada: manda el tipo por su protocolo.
- **Cuando la fuente rechaza una consulta con parámetros que viajaron con tipo**, el error lleva
  el nombre de cada uno y el tipo con que viajó (`typedParameters`), nunca su valor, y el editor
  dice qué declarar, en es y en. Va solo a quien puede ver el mensaje de la fuente. Es un aviso:
  aparece con cualquier error de sintaxis de una consulta así, sea o no de tipos.

### 3. Sentencias sin punto y coma

- `SqlDialect.statementSeparator`: `semicolon` si dos sentencias necesitan un punto y coma,
  `optional` si basta un espacio o un salto de línea.
- Con `optional`, el filtro de solo lectura rechaza además las palabras que abren una sentencia
  (`STATEMENT_START_WORDS`: `drop`, `create`, `alter`, `exec`, `truncate`, `grant`, `set`, `use`
  y otras 37), como `multiple_statements` con la palabra. Las busca en toda la sentencia y nunca
  en un texto, un nombre citado ni un comentario. Pegada a un número cuenta igual (`1drop`).
- Los cuatro conectores y el almacén declaran `semicolon`. La lista se probó con un dialecto
  inventado.

### 4. Las opciones de `read`

- La sesión que entrega un conector `tabular` o `api` revisado valida `request.options` contra
  `resource.fields` y las completa con sus valores por defecto, igual que `test` y `open` con los
  datos de la conexión. Con opciones que no calzan no se llama al conector: falla con
  `validation_failed`, motivo `invalid_fields`, y el problema de cada campo sin su valor.
- La sesión sigue trayendo los métodos que traía, también uno de más: eso lo sigue viendo la
  suite (`session_methods`).
- La plantilla deja de revisar `firstRows` por su cuenta. `0` y `1.5` se rechazan sin leer nada.

### 5. El arnés: una lectura que tiene que fallar

- `ConformanceSource.missingRead(marca)` entrega una lectura de algo que no existe, que la fuente
  rechaza como `configuration`. La marca es de la suite, para buscarla en el mensaje fijo.
- Es obligatoria cuando las lecturas del arnés no traen `resource`. Con un recurso del catálogo,
  la suite sigue armando sola la ruta que no existe.
- `error_classes` y `error_messages` ya no se saltan nunca: sin `missingRead`, fallan.
- En el conector de API es una ruta que el servicio no tiene. En el de archivos, pedir un recurso
  por su nombre sin subir nada.

### 6. Qué promete `read_only_session`

"Aunque la credencial pueda escribir, la sesión rechaza, sin ejecutarla, toda sentencia que no
sea de lectura. Quien decide qué es una lectura es la fuente: o abre la sesión en modo de solo
lectura, o clasifica cada sentencia antes de ejecutarla y el conector rechaza la que no es lectura
(y la que la fuente no clasificó). Un filtro del conector que lee el texto de la consulta no
cuenta."

La bodega la declara: su ensayo dice qué es cada sentencia y la sesión rechaza lo que no es un
`SELECT`. La suite manda un `DELETE` con una cuenta que escribe y pasa.

### 7. Qué promete `not_detected`

- `detected`: se encontró al menos un permiso de escritura.
- `not_detected`: el conector revisó todo lo que su fuente deja revisar y no encontró ninguno.
- `unknown`: no se pudo averiguar, o se revisó solo una parte y ahí no había.

**La bodega** pregunta ahora por todas las tablas del proyecto, de a ocho y hasta 500
(`WRITE_CHECK_MAX_TABLES`). Dice `detected` apenas encuentra una y deja de preguntar;
`not_detected` solo si las miró todas; y `unknown` si hay más tablas que el tope, si la fuente no
dejó preguntar por alguna, si no hay ninguna tabla o si se acabó el tiempo de la revisión
(`WRITE_CHECK_MAX_MS`, 10 segundos; lo sumó la revisión). Postgres ya miraba todo.

El texto de la pantalla pasa a "No se encontró ningún permiso de escritura para esta credencial"
("No write permission was found for this credential"): ni una revisión completa es una garantía.

La suite suma `partialWriter` al arnés: una cuenta que escribe solo en una parte, y no en lo
primero que la fuente lista. Con ella `connection_test` exige que no salga `not_detected`.

### 8. El tope de dígitos

`toInteger` y `toDecimal` aceptaban un `bigint` sin mirar su largo. Ahora `10n ** 1000n` da nulo
en `integer` y en `decimal`, y `10n ** 999n` pasa. El `bigint` se compara con una cota: no se
escribe para contarle los dígitos.

### 9. Una fuente local

- `REQUIREMENTS` suma `local_files`: "leer archivos del servidor donde corre la instalación".
- El contrato ya decía que un conector informa los pasos que le aplican. Ahora lo dice con el
  ejemplo: una fuente local no tiene `resolve`, y una sin credencial no tiene `authenticate`.
- La plantilla admite un driver local (`LocalDriver`: entrega `open` en vez de `resolve` y
  `connect`) y un `SourceLink` sin `authenticate`. Nadie le pide un destino de red.

### 10. El fin del día y el segundo intercalar (21-nov-2026, decisión del equipo)

El contrato decía que lo que un tipo no puede representar llega como nulo, y entre eso estaban
`24:00:00` y el segundo 60: valores que la fuente entrega bien (Postgres escribe
`time '24:00:00'` y `timestamp '… 24:00:00'`) y que se perdían sin aviso. El equipo decidió: **como
Postgres**. Queda así:

- **`time`** acepta `24:00:00`, el fin del día. Es el valor mayor de `time`: ordena y compara
  después de cualquier otra hora, también como texto. El segundo 60 pasa al minuto siguiente, con
  su fracción: `23:59:60` queda `24:00:00`, `12:00:60` queda `12:01:00` y `12:00:60.5` queda
  `12:01:00.5`. `24:00:00` es la única forma que no cabe en 00:00:00 a 23:59:59.999…, y la forma
  única sigue siendo una: `24:00`, `24:00:00.000` y `23:59:60` llegan como `24:00:00`.
- **`datetime`**, con zona o sin ella, con `24:00:00` llega como el comienzo del día siguiente, y
  con el segundo 60, en el minuto siguiente, con su fracción: `2017-01-01T08:59:60.5+09:00` (un
  segundo intercalar escrito con la hora de un lugar) llega como `2017-01-01T00:00:00.5Z`. Es el
  mismo instante. La forma única de un `datetime` no cambia: nunca lleva `24` ni `60`.
- **La hora escrita no pasa de `24:00:00`.** Es la regla de Postgres, en `time`, `timestamp` y
  `timestamptz`: el segundo 60 vale con fracción mientras la hora no pase del fin del día. Por eso
  `24:00:00.5` y `23:59:60.5` no son valores (Postgres los rechaza), igual que `25:00:00`,
  `24:00:60` o `10:61:00`. Una fracción de ceros (`24:00:00.000`) sí vale. Vale para `23:59:60.5`
  también con zona, aunque en UTC caiga a otra hora: Postgres mira la hora escrita.
- **Una hora que Postgres rechaza es un error que se ve, nunca un nulo** (decisión del equipo del
  21-nov-2026, después de la revisión). Antes llegaba nula, también `10:61:00` y `25:00:00`, que
  el contrato contaba entre "lo que el tipo no puede representar". El caso que lo decidió es
  `2016-12-31T23:59:60.5Z`: un segundo intercalar que existió, escrito en UTC y con fracción, que
  Postgres rechaza. Cómo se ve el error:
  - `toCommonValue` lanza el mismo error interno que cuando recibe algo que no corresponde al
    tipo (`invalid_common_value`), sin el valor. La hora se mira antes que la fecha y que el año:
    `2031-02-30T25:00:00` y `10000-01-01T25:00:00` son un error, no un nulo.
  - Por el conector de API y por archivos, ese error sale como error de configuración que nombra
    la columna (y la fila, en archivos), y se arregla leyendo la columna como texto. En la API,
    una hora que no existe sola en su columna la deja como texto, sin error y sin perder el valor.
  - Por un conector que usa `createRowEncoder`, la consulta falla con el error interno: un
    conector cuya fuente tiene horas más anchas que un día (una duración) las declara texto.
    Postgres nunca escribe una hora así, así que por su conector y por el almacén no pasa.
- **Lo que no cabe.** El comienzo del día siguiente al 9999-12-31 es el año 10000: llega nulo,
  como cualquier año fuera de 0001 a 9999 (no hay dónde llevarlo). El año se mira después de
  pasar de día: sin zona, el fin del último día antes del año 0001 (`0001-12-31 24:00:00 BC`, o
  `0000-12-31T24:00:00` en ISO 8601) llega como `0001-01-01T00:00:00`. La forma con `BC` es la de
  Postgres. La forma `0000` Postgres la rechaza siempre, con cualquier hora: el conversor la lee
  como ISO 8601, igual que ya hacía con zona (ADR 0084).
- **`isCommonValue`** acepta `24:00:00` como `time` y nada más con hora 24 ni segundo 60.
- **`timetz`** no es parte del contrato: sigue llegando como texto, tal como lo escribe la base.
- **El almacén guarda hasta el microsegundo y redondea.** Un `time` de `23:59:59.9999995` queda
  `24:00:00` (antes volvía nulo). Un `datetime` desde `9999-12-31T23:59:59.9999995` se
  redondearía al año 10000, que el tipo común no tiene: la carga lo rechaza con un error de
  configuración que se ve, y no lo guarda para que vuelva nulo.
- **La diferencia con Postgres.** Postgres guarda hasta el microsegundo: con una fracción de hasta
  medio microsegundo (`24:00:00.0000001`, `23:59:60.0000005`) la redondea a cero y acepta. El
  conversor guarda hasta nueve cifras y no redondea: para él esa hora pasa de `24:00:00`, y da el
  error. Es más estricto: donde Postgres entrega `24:00:00`, aquí hay un error que se ve (antes
  de la decisión del equipo, un nulo). Es la única diferencia en la hora, y es propuesta del
  constructor, no parte de lo que decidió el equipo.
- **Lo que sigue llegando nulo.** La decisión es sobre la hora escrita. No cambian los años fuera
  de 0001 a 9999 (el equipo, 21-nov-2026: siguen como dice el ADR 0022), ni las fechas que no existen
  (`2031-02-30`, `0000-00-00`), que Postgres también rechaza y que por el conector de API llegan
  nulas entre otras fechas por decisión escrita (ADR 0036). Tampoco el año `0000` con la hora bien
  escrita (`0000-06-15T10:00:00`, `0000-01-01 10:00:00 BC`): Postgres lo rechaza, y aquí es un
  año fuera de rango, que llega nulo.

Comprobado contra Postgres 16.16 y 17.12, con fracciones de hasta seis cifras y años que
Postgres escribe (sin el `0000` de ISO 8601): el conversor entrega lo mismo que la base para todo
lo que ella acepta, y un error para todo lo que rechaza. Lo comprueba una prueba contra la base
(`postgres.fin-del-dia.test.ts`).

### 11. Los límites de cada llamado (22-nov-2026, decisión del equipo)

El contrato no revisaba los límites que recibe un conector, y uno que no se defendía perdía su
tope con un `NaN`: el conector de API leyó 40 MiB (ADR 0072, revisión). El equipo decidió que el
contrato los rechaza. El detalle está en el [ADR 0106](0106-el-contrato-revisa-los-limites.md):

- La sesión que entrega `checkConnector` (y `defineConnector`) revisa los límites de `execute`,
  `read`, `start` y `collect`, y el `maxResources` de `introspect`, antes de llamar al conector.
  Vale para toda familia: la sesión de un conector `sql` también se envuelve.
- Un límite es un número finito y mayor que 0. Un `NaN`, un infinito, un 0, un negativo o algo que
  no es un número falla con un error interno, motivo `invalid_limits`, que dice qué límite y por
  qué. No se exigen enteros. Cada rechazo deja además una línea en el registro del contexto
  (`connector.invalid_limits`), porque un error interno llega sin detalle a quien pidió.
- Al conector le llega una copia congelada de los límites, con solo los del contrato.
- Igual que en el punto 4, las opciones de `read` se siguen revisando, después de los límites.
- La comprobación nueva `limits` lo exige a todo conector. Ningún conector puede romperla: la hace
  cumplir el contrato, como `read_options`.

### La suite de conformidad

Pasa de 22 a 26 comprobaciones:

| Comprobación       | Qué exige                                                                                                                                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `read_options`     | Una lectura con una opción que el manifiesto no admite se rechaza como `invalid_fields`, y una que deja fuera las que tienen valor por defecto corre igual. Las opciones que no calzan salen del manifiesto. |
| `parameter_types`  | Dos parámetros sin columna al lado se comparan con su tipo: 9 es menor que 10, como entero, decimal y flotante.                                                                                              |
| `string_escape`    | Un valor con comillas y barras invertidas, escrito como texto con el `stringEscape` declarado, trae su fila y ninguna otra.                                                                                  |
| `single_statement` | Si el dialecto declara `semicolon`, dos sentencias seguidas sin él fallan como `syntax`.                                                                                                                     |

Además: `connection_test` mira `partialWriter`, y `error_classes` y `error_messages` usan
`missingRead`.

| Conector  | Pasan | Se saltan                                                   |
| --------- | ----- | ----------------------------------------------------------- |
| Postgres  | 24    | `read_options`, `async_jobs`                                |
| Bodega    | 24    | `read_options`, `identifier_names`                          |
| Archivos  | 12    | 14: lo que es de `sql`, de credencial, de red y de catálogo |
| API       | 16    | 10: lo que es de `sql` y de catálogo                        |
| Plantilla | 17    | 9: lo que es de `sql`                                       |

Desde otro cambio (22-nov-2026, ADR 0106) son 27: `limits` (punto 11) pasa en todo conector, así que
cada uno pasa una más y salta las mismas.

## Lo que cambia para lo que ya está guardado

**Ningún documento guardado cambia de esquema.** La declaración de un parámetro
(`dataset-definition`) queda igual, y nada guarda el manifiesto ni la consulta armada. Ningún
dataset se borra ni se toca.

Lo que cambia es cómo corre lo guardado, y solo en las conexiones cuyo dialecto declara
`parameterTypes`: **las de Postgres y las de archivos** (el almacén). En la bodega nada cambia.

| Declaración guardada                                                                                             | Cómo viaja ahora           |
| ---------------------------------------------------------------------------------------------------------------- | -------------------------- |
| `text`, `choice`, `list` (de textos o de números), `{{user.email}}`, `{{user.groups}}`, `{{workspace.timezone}}` | Igual que antes: sin tipo. |
| `number` con "entero"                                                                                            | Como `bigint`.             |
| `number` sin "entero"                                                                                            | Como `numeric`.            |
| `boolean`                                                                                                        | Como `boolean`.            |
| `date`, `date_range`                                                                                             | Como `date`.               |
| `{{now}}`                                                                                                        | Como `timestamptz`.        |

Un dataset guardado con esas declaraciones puede cambiar así (medido contra Postgres 16, en
`postgres.dialect.test.ts`):

- **Empieza a dar el resultado correcto**: `{{a}} < {{b}}` y `select {{n}}`, que comparaban como
  textos o fallaban.
- **Deja de fallar**: un número con decimales contra una columna entera ya no es un error; no
  encuentra filas.
- **Deja de correr, con un error de la fuente**: un número, una fecha o un sí o no comparado con
  una columna de **texto**; y un número donde la base pide un entero chico (`left(x, {{n}})`,
  `round(x, {{n}})`). Se arregla declarando el parámetro como texto, o escribiendo la conversión
  (`{{n}}::int`), que sigue funcionando. El error le dice a quien edita con qué tipo viajó cada
  parámetro y qué declarar.
- **Corre más lento**: un número no declarado entero contra una columna entera con índice. Se
  arregla marcándolo como entero.
- **Cambia el tipo de una columna de su resultado**: una columna que repite un parámetro
  (`select {{n}} as n`) salía como texto y ahora sale con el tipo declarado (medido en la misma
  prueba). El dataset publicado guarda el tipo de cada columna, y ante un tipo distinto la tarea
  14 deja el aviso de cambio de esquema (su prueba: "un tipo distinto nombra la columna con el
  antes y el después", en `apps/web/src/server/dataset-schema.test.ts`). El caso entero, con un
  dataset publicado antes de este cambio, lo corrió la revisión
  (`apps/web/src/server/query-typed-published.test.ts`): corre, la columna sale con el tipo
  declarado y queda el aviso, que es cierto, porque el tipo cambió.

Lo que **no** cambia: un dataset con una lista. `id in ({{ids}})` sigue usando el índice de una
columna entera y `codigo in ({{ids}})` sigue funcionando contra una de texto
(`apps/web/src/server/query-lists.test.ts`, con el motor y un Postgres de verdad).

**La caché de resultados.** Un resultado guardado con el motor anterior puede no ser el que da
el de ahora. La versión de la llave (`KEY_VERSION`, en `apps/web/src/server/query-cache.ts`) sube
a 2: lo guardado antes no se sirve y vence solo.

## Propuestas (no estaban pedidas)

- **La versión 2 del contrato** (punto 0 de "Para el equipo", aprobado).
- **`partialWriter` en el arnés**, para que la suite vea una revisión de permisos a medias.
- **Postgres fija `standard_conforming_strings`** al abrir la sesión, y **el almacén** al abrir
  cada lectura (`beginRead`): lo que declaran sus dialectos no depende de cómo esté la base.
- **El almacén de materialización declara lo mismo que Postgres**, también `parameterTypes`: un
  dataset de archivos se comporta igual que uno de una base.
- **El aviso de "qué declarar"** en el error, pedido por el orquestador al aprobar el punto 2.
- **La versión de la llave de la caché sube a 2.**
- **La forma `CAST(marca AS tipo)`** en vez de una plantilla libre por tipo: es SQL estándar y no
  deja escribir en la consulta nada que no sea un nombre de tipo.
- **`planMemoryQuery`**, exportado de `@mixto/connectors/testing`: el lector de las consultas de
  la suite de la fuente en memoria, para que el arnés de un conector `sql` sin una base de verdad
  no escriba el suyo.
- **La receta de la guía para pasar la plantilla a `sql` es ahora una prueba**
  (`verificacion/conversion-a-sql.test.ts`). Antes era una medición a mano.
- **El tope de 500 tablas** de la revisión de permisos de la bodega, y de a ocho.
- **Un recorrido nuevo** (`e2e/consultas.spec.ts`): por la API y contra Postgres, dos parámetros
  sin columna al lado se comparan como números, y un número contra una columna de texto falla
  diciendo con qué tipo viajó.

## Lo que cuesta

- **La marca con tipo**, en Postgres y en los archivos: lo de "Lo que cambia para lo que ya está
  guardado".
- **Una lista sin columna al lado sigue leyéndose como textos** (`{{ids}}` suelto, raro en una
  lista). Es lo que se dejó como estaba para no perder el índice en `id in ({{ids}})`.
- **El aviso de tipos no distingue**: sale con cualquier error de sintaxis de una consulta con
  parámetros con tipo, aunque el error sea otro (una columna que no existe). Las siete clases de
  error no dicen "los tipos no calzan", y sumar una es otro cambio de contrato.
- **La bodega pregunta por cada tabla** en la prueba de conexión: con 500 tablas son 500
  pedidos, de a ocho. Con más, dice `unknown` aunque la cuenta no pueda escribir en ninguna. Y
  también si no termina en 10 segundos: una bodega grande o una red lenta dan `unknown`.
- **Una cuenta de la bodega que puede crear tablas y no escribir en ninguna** sale como
  `not_detected`: la fuente no deja preguntar por ese permiso tabla por tabla. Ya pasaba.
- **Cada fuente de mentira entiende más consultas**: un texto entre comillas, dos valores
  comparados y dos sentencias seguidas. Con una base de verdad no cuesta nada.
- **La suite no distingue** una sesión de solo lectura de la fuente de un filtro de texto bien
  hecho. Queda en la guía y lo mira quien revisa cada conector.
- **Con un dialecto que escapa distinto textos y nombres**, un texto con barra invertida se lee
  de una forma más (12 lecturas donde antes 8). Una consulta larga con muchos signos llega antes
  al tope de trabajo (`too_complex`). Ningún dialecto de hoy es así.
- **En una fuente `optional`**, una columna que se llame como una orden (`set`, `use`, `open`)
  hay que citarla, y un segundo `select` detrás del primero no se distingue de una subconsulta.
- **Nada de la bodega se probó contra la fuente de verdad** (ADR 0035): tampoco esto.

## Lo que se supone, y qué pasa si falla

- **La revisión de permisos de la bodega alcanza a mirar todas las tablas.** Si no alcanza (más
  de 500, una tabla por la que la fuente no deja preguntar, o no termina en su tiempo), dice
  `unknown`. Hay prueba de los tres casos.
- **Las palabras que abren una sentencia son las de la lista.** Si una fuente `optional` tiene
  otra, pasa el filtro. El filtro es una red: la garantía es la credencial y, donde existe, la
  sesión de solo lectura. El conector de una fuente así suma sus palabras con su prueba.

## Queda abierto

- **La puerta a los archivos de una fuente local.** `local_files` solo declara. Falta que la
  instalación diga qué carpetas se pueden leer, como hace la red con los destinos. El primer
  conector local no entra a main sin ella.
- **Nadie lee `requirements`.** La app no se niega a registrar un conector que pide algo que la
  instalación no ofrece.
- **"Entero" en la declaración de una lista** (la salida C de "Punto 2, las listas"). Con eso
  una lista de números podría llevar su tipo sin perder el índice. Cambia el esquema guardado del
  dataset, con su versión y su conversión, y el editor.
- **El editor no avisa** cuando un número no se declaró entero (propuesta del punto 2).
- **Lo demás que el analizador deduce del dialecto**: qué abre un comentario y los textos con
  `$$` o tres comillas siguen saliendo de cómo cita los nombres.
- **Los tres huecos de la guía que no eran de esta ronda**: `fetch` no separa `resolve` de
  `connect`, `estimate` no devuelve el tipo de sentencia e `introspect` no deja pedir una parte.
- **Otro cambio** (la cola de menores del filtro de solo lectura) no se hizo aquí.

## Para las tareas que siguen

- **22 y 23 (archivo remoto, planilla en línea).** Parten del contrato 2 y de la plantilla. Sus
  arneses entregan `missingRead`, y `partialWriter` si la fuente da permisos por recurso. Sus
  `read` no revisan las opciones: llegan validadas.
- **27 (la app descubre sola los conectores).** `contract: 2`. Es buen lugar para que la app lea
  `requirements` y se niegue si falta alguno.
- **28 (conector de API consultable).** Las opciones de `read` llegan validadas y completas.
- **Un conector `sql` nuevo.** Declara `stringEscape` y `statementSeparator` mirando la
  documentación de su fuente. Si recibe los valores como texto, declara `parameterTypes`. Si su
  fuente es `optional`, suma sus palabras a `STATEMENT_START_WORDS` con su prueba.
- **Quien toque el filtro o el analizador.** La lectura del dialecto tiene que estar siempre
  entre las que se comparan (`profilesFor`). Hay una prueba que lo exige. Lo que una fuente lee
  distinto de un trozo al siguiente (un texto que sigue en otra línea con los escapes del
  primero) no sale de combinar variantes que valen para todo el texto: es una variante propia
  (`continuedEscapes`, de la revisión). Antes de dar por bueno un cambio, se compara con la fuente
  de verdad (`apps/web/src/server/query-filter-postgres.test.ts`).
- **Quien toque el almacén de materialización**: su dialecto declara
  `parameterTypes` y `beginRead` fija `standard_conforming_strings`. Hay prueba de las dos cosas
  en `materialization/postgres.test.ts`.
- **Quien sume "entero" a las listas**: entonces la lista puede llevar su tipo. Hoy `compile.ts`
  la escribe siempre con la marca sola (`isList`).
- **F2 (páginas).** `typedParameters` va solo a quien puede ver el mensaje de la fuente. Quien
  solo mira una página no lo recibe.
- **El registro interno** dice que quien escribe una consulta con un parámetro sin tipo pone la
  conversión (`{{n}}::int`). Ya no hace falta en Postgres ni en los archivos. Lo actualiza el
  orquestador.

## Cómo se prueba

- **El contrato** (`packages/connectors`): `manifest.test.ts` (la versión 2, los datos nuevos del
  dialecto, la marca con su tipo y lo que el nombre de un tipo no admite), `connector.test.ts`
  (las opciones de `read`: llegan validadas, lo demás del pedido pasa tal cual, y con opciones
  que no calzan no se llama al conector), `contract.types.test.ts` y `values.test.ts` (el tope de
  dígitos).
- **La suite** (`conformance.test.ts`): los conectores de mentira la pasan, también uno sin
  catálogo y una fuente local. Cada comprobación nueva tiene su versión rota, que falla ahí y
  solo ahí: un dialecto sin el nombre de sus tipos, o sin el de los decimales; el escape de los
  textos equivocado en los dos sentidos; una fuente que corre dos sentencias sin punto y coma;
  una prueba de conexión que mira solo la primera tabla; un mensaje fijo que repite lo que se
  pidió leer. `read_options` no tiene versión rota en la suite: las opciones las valida el
  contrato antes de llamar al conector, así que ningún conector puede romperlo.
- **El motor** (`packages/query`): `template.test.ts`, `read-only.test.ts` y `compile.test.ts`.
  Entre ellas, el `delete` detrás de un nombre terminado en barra invertida, y cada palabra que
  abre una sentencia.
- **Postgres** (`postgres.dialect.test.ts`, contra un Postgres de verdad): la marca con tipo, lo
  que cuesta (el índice, la columna de texto, `left`) y que los textos se leen igual con
  `standard_conforming_strings = off` en la cuenta.
- **La bodega** (`bigquery.test.ts`): la cuenta que escribe solo en una tabla que no es la
  primera, todas las tablas de todos los conjuntos, dejar de preguntar al encontrar una, más
  tablas que el tope, justo en el tope, una tabla por la que no se puede preguntar, ninguna
  tabla, y una prueba cancelada a mitad.
- **La plantilla** (`verificacion/`): `firstRows` en 0 y en 1,5, el driver local, el mínimo de
  comprobaciones y la conversión a `sql`.
- **Las listas** (`apps/web/src/server/query-lists.test.ts`): el motor arma la consulta con el
  dialecto de Postgres y un Postgres de verdad dice qué hace con ella. `id in ({{ids}})` usa el
  índice, `codigo in ({{ids}})` funciona, y con el tipo en la marca habría sido al revés.
- **El almacén** (`materialization/postgres.test.ts`): los parámetros van con su tipo, y los
  textos se leen igual con la base puesta en `standard_conforming_strings = off`.
- **La app**: `query-run.test.ts` (el aviso de tipos, sin el valor), `dataset-client.test.ts`,
  `datasets-ui.test.tsx` (el texto en es y en) y `e2e/consultas.spec.ts`.
- **Comprobado rompiendo a propósito**, sin dejar nada en el repo: ver la bitácora.

## Para el equipo (la propuesta de la fase 1, como se aprobó)

**El equipo aprobó el 2026-11-20 la salida recomendada de cada punto, del 0 al 9, con la A en el
punto 2.** Esta sección queda como estaba cuando se le llevó: qué prometía el contrato, las
salidas con su costo y cuál se recomendó. "Hoy" es antes de este cambio.

### 0. La versión del contrato (propuesta: no estaba en la lista, sale de los puntos 1 y 3)

- **Hoy.** Cada conector dice para qué versión del contrato fue escrito (`contract: 1`), y uno
  escrito para otra versión se rechaza al registrarlo, con un mensaje claro.
- **Salidas.**
  - **A. Pasa a 2.** Los puntos 1 y 3 piden a todo conector `sql` dos datos nuevos, obligatorios.
    Un conector escrito para la versión 1 no los trae, y el número existe para decir eso. Cuesta
    cambiar un número en los cuatro conectores de referencia, la plantilla y los de mentira. No
    hay conectores fuera del repo ni nada instalado, y el manifiesto no se guarda en ninguna base:
    no hay nada que convertir.
  - **B. Sigue en 1, con los datos nuevos opcionales.** No cambia ningún número, pero cada dato
    nuevo necesita un valor por defecto, y ese valor es una suposición sobre la fuente. Es el mismo
    error que el ADR 0022 corrigió con el escape de los nombres ("sin valor por defecto").
- **Recomiendo A.**

### 1. Cómo se escapan los textos entre comillas simples

- **Hoy.** El dialecto dice cómo se escapa una comilla dentro de un **nombre** citado
  (`identifierEscape`). De los **textos** no dice nada: el analizador supone que es igual que en
  los nombres. Hay fuentes donde no lo es (nombres que repiten la comilla, textos con barra
  invertida). Ahí una consulta bien escrita con `'O\'Brien'` antes de un parámetro se rechaza.
- **Salidas.**
  - **A. El dialecto lo declara** (`stringEscape`: `doubled` o `backslash`), obligatorio y sin
    valor por defecto, mirando la documentación de la fuente. El analizador y el filtro de solo
    lectura leen los textos con eso. La suite lo comprueba contra la fuente: busca un valor con
    comillas y barras invertidas escrito como texto, y tiene que volver esa fila y ninguna otra.
    Cuesta una línea por conector `sql`, y que cada fuente de mentira entienda un texto entre
    comillas en la consulta.
  - **B. Dejarlo deducido.** No cuesta nada hoy; el primer conector con reglas distintas para
    nombres y textos rechaza consultas correctas.
- **Recomiendo A.**

### 2. La marca de parámetro con su tipo

- **Hoy.** El contrato dice que cada parámetro viaja con su tipo, pero la marca que va en el texto
  (`$1`) no lo lleva. En Postgres el valor llega como texto y la base adivina su tipo por el lugar
  donde está. Donde no hay lugar que lo diga, sale mal: `{{a}} < {{b}}` con 9 y 10 da falso (los
  compara como textos) y `select {{n}}` falla. Por eso hoy se escribe `{{n}}::int`. En la bodega no
  pasa: su protocolo manda el tipo aparte.
- **Salidas.**
  - **A. El dialecto dice cómo se llama cada tipo en su fuente y el motor escribe siempre la marca
    con su tipo**, con la forma estándar `CAST($1 AS bigint)`. Vale para número, sí o no, fecha,
    fecha y hora, y hora. El texto sigue sin tipo, para no romper la comparación con columnas como
    `uuid`. Una fuente que recibe el tipo por su protocolo (la bodega) no declara nada. La suite
    lo comprueba con una consulta donde el parámetro no tiene columna al lado. Con esto un
    parámetro declarado número es un número en toda fuente, no lo que cada base adivine. Lo que
    cuesta, comprobado contra Postgres 16:
    - Un parámetro número que **no se declaró entero** viaja como decimal. Comparado con una
      columna entera, la base convierte la columna y **no usa su índice**: en una tabla grande la
      consulta es más lenta. Se arregla marcando el parámetro como entero (ahí sí lo usa).
    - Un número comparado con una columna de **texto** deja de funcionar (hoy la base lo toma
      como texto). Hay que declarar el parámetro como texto.
    - Donde la base pide un entero chico (`left(nombre, {{n}})`, `round(x, {{n}})`) hoy funciona
      sin nada y pasaría a pedir `{{n}}::int`. Sumar días a una fecha ya lo pide hoy.
  - **B. Dejarlo como está** y que quien escribe la consulta ponga la conversión. No cuesta nada
    y no rompe nada, pero el hueco queda: una comparación entre dos parámetros da un resultado
    equivocado sin avisar.
- **Recomiendo A.** Un resultado equivocado sin aviso es peor que una consulta lenta o un error
  que dice qué falta, y los tres costos se arreglan en la declaración del parámetro. Queda como
  propuesta aparte que el editor avise cuando un número no se declaró entero.
- **Lo que esta propuesta no vio.** Esa última frase no vale para una lista de números, que no
  se puede declarar entera. Se le llevó al equipo aparte: ver "Punto 2, las listas", más abajo.

### 3. Sentencias sin punto y coma

- **Hoy.** El filtro de solo lectura supone que una segunda sentencia necesita `;`. En una fuente
  donde basta un espacio, `select 1 drop table t` pasa el filtro. Ninguno de los cuatro
  conectores de hoy es así.
- **Salidas.**
  - **A. El dialecto lo declara** (`statementSeparator`: `semicolon` u `optional`), obligatorio y
    sin valor por defecto. Para una fuente `optional` el filtro rechaza además las palabras que
    abren una sentencia (`drop`, `create`, `alter`, `exec`, `truncate`, `grant` y otras). La suite
    comprueba la declaración contra la fuente: si dice `semicolon`, dos sentencias seguidas sin
    `;` tienen que fallar como consulta mal escrita. Cuesta una línea por conector `sql`, y en una
    fuente `optional` una columna que se llame como una de esas órdenes hay que citarla.
  - **B. No declararlo** y dejarlo como advertencia en la guía. El filtro queda con ese agujero
    para el primer conector de esa clase.
- **Recomiendo A.** El filtro sigue siendo una red, no la garantía: la garantía es la credencial.

### 4. Validar y completar las opciones de `read`

- **Hoy.** El contrato dice que `read` recibe las opciones "ya validadas contra los campos del
  manifiesto", con sus valores por defecto. Nadie lo hace: la sesión las recibe tal cual. Por eso
  la plantilla acepta `firstRows: 0` (entrega una fila) y `1.5` (puede entregar dos), aunque su
  manifiesto pide un entero de 1 o más.
- **Salidas.**
  - **A. Lo hace el contrato**, igual que ya hace con los datos de la conexión: antes de llamar a
    `read`, las opciones se validan y se completan contra los campos del manifiesto. Con opciones
    que no calzan ni siquiera se llama al conector: falla con `validation_failed` y el problema de
    cada campo, sin su valor. No le veo costo: cada conector deja de revisarlas por su cuenta.
  - **B. Que cada conector las revise.** Es lo de hoy, y es como se coló el defecto de la
    plantilla, que es el molde de todo conector nuevo.
- **Recomiendo A.**

### 5. Provocar "un recurso que no existe" sin catálogo

- **Hoy.** La suite solo sabe pedir algo que no existe si el conector tiene catálogo. En los que
  definen lo que leen por opciones (API, archivos), dos comprobaciones se saltan: que el error
  caiga en su clase y que el mensaje fijo no repita lo que se mandó.
- **Salidas.**
  - **A. El arnés entrega una lectura que tiene que fallar** (`missingRead`), armada con una marca
    que le da la suite, para poder buscarla en el mensaje. Es obligatoria en un conector sin
    catálogo: esas dos comprobaciones dejan de saltarse. Cuesta una función en el arnés de API y
    en el de archivos.
  - **B. Dejarlo en las pruebas propias de cada conector**, como hoy.
- **Recomiendo A.** Es de la suite (ADR 0023), no del contrato aprobado; va aquí porque el issue
  lo pide.

### 6. Qué promete `read_only_session`

- **Hoy.** "Abre cada sesión en modo de solo lectura en la fuente." Postgres lo cumple. La bodega
  no tiene tal modo: antes de cada consulta le pregunta a la fuente qué clase de sentencia es y
  solo deja pasar una lectura. Esa barrera es buena, pero no calza con la frase, así que la bodega
  no declara la capacidad.
- **Salidas.**
  - **A. La capacidad promete el efecto, y dice quién decide.** "Aunque la credencial pueda
    escribir, la sesión rechaza, sin ejecutarla, toda sentencia que no sea de lectura. Quien
    decide qué es lectura es la fuente: o abre la sesión en solo lectura, o clasifica cada
    sentencia antes de ejecutarla. Un filtro del conector que lee el texto no cuenta." La bodega
    pasa a declararla. Cuesta que la suite no distingue una barrera de la fuente de un filtro de
    texto bien hecho: eso queda escrito en la guía y lo mira la revisión de cada conector.
  - **B. Una capacidad aparte** para la segunda forma. Más preciso, pero son dos nombres para lo
    mismo que le importa a quien usa el producto, y dos comprobaciones iguales.
  - **C. Dejar la frase como está.** La bodega sigue sin declararla y su barrera no cuenta.
- **Recomiendo A.**

### 7. Qué promete `write_check` cuando dice `not_detected`

- **Hoy.** La prueba de conexión dice si la credencial puede escribir: `detected`, `not_detected`
  o `unknown`. El contrato no dice cuánto hay que mirar para decir `not_detected`, y la pantalla lo
  muestra como "La credencial no puede escribir". Postgres mira todo lo que puede; la bodega mira
  **solo la primera tabla**: una cuenta que escribe en otra sale como "no puede escribir".
- **Salidas.**
  - **A. `not_detected` quiere decir "revisé todo lo que esta fuente deja revisar y no encontré
    permiso de escritura".** Quien revisó solo una parte dice `unknown`. La bodega pasa a mirar
    todas las tablas, con un tope: si encuentra una donde puede escribir dice `detected`; si las
    miró todas y en ninguna, `not_detected`; si no alcanzó a mirarlas todas, `unknown`. La suite
    suma una cuenta que escribe solo en una parte y exige que nunca salga `not_detected`
    (propuesta). El texto de la pantalla cambia a "No se encontró ningún permiso de escritura para
    esta credencial" ("No write permission was found for this credential"), porque ni la revisión
    completa es una garantía (una función de la fuente puede escribir). Cuesta que la prueba de
    conexión de la bodega haga un pedido por tabla, hasta el tope.
  - **B. `not_detected` quiere decir solo "no vi nada en lo que miré".** La bodega no cambia y
    solo cambia el texto. No cumple lo que pide el issue: la persona sigue sin saber cuánto se
    miró.
- **Recomiendo A.**

### 8. El tope de dígitos (no cambia el contrato)

El contrato ya dice que un número de más de 1.000 dígitos llega como nulo. Un `bigint` se lo
saltaba. Se arregla sin esperar: `10n ** 1000n` da nulo en `integer` y en `decimal`, y
`10n ** 999n` pasa.

### 9. Una fuente local, sin red ni credencial (hueco 12 de la guía)

- **Hoy.** Mirándolo bien son tres cosas distintas:
  - **Los pasos.** El contrato ya dice que un conector informa solo los pasos de la prueba que le
    aplican: el de archivos informa solo `read` y pasa la suite. No falta nada, salvo decirlo en
    la guía.
  - **El `NetworkEndpoint`.** No lo pide el contrato: lo pide la plantilla, que obliga a su
    `resolve` a devolver un destino de red.
  - **El requisito.** Hay tres (`outbound_network`, `native_binaries`, `local_disk`) y ninguno
    dice "lee archivos del servidor": `local_disk` es un disco para archivos temporales. Hoy,
    además, nada en la app lee los requisitos: son solo una declaración.
- **Salidas.**
  - **A. Un requisito nuevo, `local_files`** ("lee archivos del servidor donde corre la
    instalación"), ningún paso nuevo, y la plantilla deja de exigir un destino de red a una fuente
    que no tiene red. Cuesta poco. Lo que no hace: no impide que un conector así lea cualquier
    archivo del servidor. Para eso hace falta una puerta a los archivos, como la de la red, y que
    la instalación decida qué carpetas se pueden leer. No hay ningún conector local en el plan,
    así que eso queda para cuando llegue el primero.
  - **B. A más la puerta a los archivos ahora.** Es lo robusto si mañana hay un conector local,
    pero es una pieza de seguridad nueva sin nadie que la use ni con qué probarla de verdad.
  - **C. No tocar el contrato:** solo arreglar la plantilla y la guía.
- **Recomiendo A.** Deja el contrato diciendo la verdad sin construir una pieza que nadie usa.
  El primer conector local no entra a main sin la puerta a los archivos: queda como issue.

### Punto 2, las listas (decidido el 2026-11-20, después de la propuesta)

La propuesta decía que los tres costos de la marca con tipo "se arreglan en la declaración del
parámetro". Al construir se vio que para una lista de números no es así, y se le llevó al equipo
antes de abrir el PR.

- **El caso.** La declaración de una lista no tiene "entero": una lista de números viaja siempre
  como decimal. Medido contra Postgres 16: `id in ({{ids}})` sobre una columna entera con índice
  deja de usarlo, sin arreglo en la declaración (solo reescribiendo la consulta:
  `id = any(array[{{ids}}]::bigint[])`); y `codigo in ({{ids}})` sobre una columna de texto pasa
  a fallar.
- **Salidas.**
  - **A. Como se aprobó**: la lista de números va con tipo. Parejo con los demás números, pero
    `id in ({{ids}})` pierde el índice.
  - **B. Las listas van sin tipo, como hasta hoy**; todo lo demás, con tipo. Para las listas no
    cambia nada. Queda como estaba el caso raro de una lista sin columna al lado, que la base
    toma por textos.
  - **C. Sumar "entero" a la declaración de una lista**, y entonces darle tipo. Cambia el esquema
    guardado del dataset y el editor: no cabe en esta tarea.
- **Se recomendó B ahora y C como issue. El equipo eligió B el 2026-11-20.** La C queda abierta.

## Lo que no se decidió aquí

- El resto de lo que el analizador deduce del dialecto por parecido (qué abre un comentario, los
  textos con `$$`). No lo pedía el issue. Con parámetros aparte una lectura equivocada solo
  rechaza o hace fallar la consulta, y sin parámetros el analizador ya lee todas las variantes.
- Otro cambio (la cola de menores del filtro de solo lectura).

## Cambios de la revisión (2026-11-20)

Revisó Fable 5.2, esfuerzo alto, contra Postgres 16 y con las fuentes de prueba del repo. Dos
hallazgos graves, cada uno arreglado con su prueba, que falla sin el arreglo. Ninguno cambia una
decisión del equipo. Lo demás se reprodujo sin encontrar falla, o va en la lista de menores del
informe (PR de revisión).

### Grave 1: un texto con escapes que sigue en la línea siguiente pasaba el filtro

- **Qué pasaba.** En Postgres un texto sigue en el trozo entre comillas de la línea siguiente, y
  ese trozo se lee como el primero: detrás de `E'x'`, en `'\''` la barra escapa la comilla,
  aunque `standard_conforming_strings` esté prendido. El analizador leía cada trozo por
  separado, como un texto suelto. Las lecturas que el filtro compara son variantes que valen
  para todo el texto, y ninguna combinación daba la de Postgres, que cambia de un trozo al
  siguiente.
- **El caso.** `select E'x'⏎'\'' as a, 'a\' as b; delete from t --'` y
  `select E'x'⏎'\'' as a, 'a\' as b into t2` pasaban el filtro sin ningún problema, con el
  dialecto de Postgres y con el del almacén. Medido contra Postgres 16 con una cuenta que
  escribe, fuera de la sesión del conector: el primero borra las filas y el segundo crea la tabla.
- **Hasta dónde llegaba.** No llegaba a escribir desde la app: la consulta viaja en una
  sentencia preparada (una sola sentencia) y dentro de una transacción de solo lectura, y la
  garantía sigue siendo la credencial. Pero el filtro es la red que esta tarea declara y cambia,
  y tenía un hoyo. Con parámetros, además, el analizador ponía la marca donde Postgres lee un
  texto (la consulta fallaba en la fuente) o la veía en un texto donde Postgres lee consulta.
  Venía de antes de esta tarea (tareas 8 y 9).
- **El arreglo.** Una variante más de lectura, `continuedEscapes`: un texto `E'...'` sigue en el
  trozo siguiente si entre los dos solo hay espacios y comentarios de línea, con al menos un
  salto de línea, y cada trozo que sigue lleva los escapes del primero. Es la lectura de base de
  un dialecto que cita con comillas dobles, y para los demás se compara cuando el texto la puede
  cambiar (trae una barra, una `E` con comilla y un salto de línea). En el filtro, como las
  otras variantes, solo puede rechazar de más.
- **Las pruebas.** `read-only.test.ts` y `template.test.ts` ("un texto con escapes que sigue en
  la línea siguiente") y, contra un Postgres de verdad,
  `apps/web/src/server/query-filter-postgres.test.ts`: cada caso se corre primero en la base, para
  comprobar que escribe, y después por el filtro, con los dos dialectos.
- **Cómo se buscó más.** Con un comparador al azar, que no queda en el repo: consultas armadas
  con trozos de comillas, barras, prefijos, comentarios y `$$`, más una escritura; las que pasan
  el filtro se corren en Postgres y se mira si escribieron. Antes del arreglo encontró este caso
  y ningún otro. Después, en 2.000.000 de consultas (928.281 pasaron el filtro y 35.991 corrieron
  en la base), ninguna escribió.

### Grave 2: la revisión de permisos de la bodega no tenía tiempo propio

- **Qué pasaba.** La revisión lista todos los conjuntos de datos y pregunta tabla por tabla. El
  tope de 500 tablas acota las preguntas, pero no los pedidos para listar (un proyecto con miles
  de conjuntos casi vacíos) ni el tiempo. Lo que cortaba era el plazo de la prueba de conexión
  entera (30 segundos en la app), y entonces la prueba no decía `unknown`: fallaba completa, con
  "tardó demasiado", aunque conectar, presentarse y leer hubieran pasado. El ADR decía que una
  revisión a medias da `unknown`.
- **Reproducido.** Con la fuente simulada, 104 tablas, 40 ms por pregunta y un plazo de 300 ms,
  la prueba lanza `TimeoutError` en vez de entregar su informe.
- **El arreglo.** La revisión tiene su propio tiempo, `WRITE_CHECK_MAX_MS` (10 segundos,
  propuesta). Al cumplirse, deja de pedir y dice `unknown`, y la prueba de conexión entrega su
  informe con los demás pasos. Lo que encuentra antes lo dice igual (`detected`). Si quien pidió
  la prueba la corta, sale su motivo, como antes.
- **Las pruebas.** `bigquery.test.ts`, "la revisión tiene su propio tiempo": no alcanza a
  preguntar por todas, no termina de listar, encuentra antes de que se acabe, con tiempo de sobra
  y cortada por quien la pidió. Las pruebas que cuentan preguntas usan un conector con tiempo de
  sobra, para no depender de la máquina.

### Lo que se corrió y no dio falla

Cada punto tiene su corrida. Las pruebas que quedan en el repo van nombradas.

- **El dataset publicado antes del cambio** cuya columna repite un parámetro: de punta a punta,
  con el motor, el conector y un Postgres de verdad
  (`apps/web/src/server/query-typed-published.test.ts`). "Antes" es el mismo conector sin
  `parameterTypes`, que arma la consulta como el motor anterior. La columna pasa de `text` a
  `integer`, la ejecución entrega su resultado y queda el aviso de la tarea 14 (`retyped`).
  De paso: con el motor anterior `select {{n}}` no fallaba en Postgres, salía como texto.
- **La zona horaria.** En la misma prueba, con la base puesta en una zona que no es UTC:
  `{{now}}` contra una columna de hora de reloj y una fecha contra un instante encuentran la
  misma fila antes y después del cambio, y `select {{now}}` devuelve el mismo instante. Un
  control en la prueba muestra que con la zona de la base no la encontrarían. No toman la zona
  del servidor porque las dos sesiones fijan la suya al abrirse; eso ya era así.
- **`standard_conforming_strings`.** La consulta no lo puede dejar cambiado. Una lectura que
  llama a `set_config(..., false)` lo ve en `off`, y la lectura siguiente de la misma sesión lo
  ve en `on`: cada lectura corre en una transacción que se deshace. Probado en el conector
  (`postgres.dialect.test.ts`) y en el almacén (`materialization/postgres.test.ts`).
- **El tope de dígitos** vale antes de la fuente también para un parámetro. Por el motor
  (`prepareQuery`, con el dialecto de Postgres), un entero y un decimal de 1.001 dígitos,
  `1e99999` y `1e-99999` se rechazan como `wrong_type`; uno de 1.000 dígitos pasa. Fue una
  corrida suelta: el paquete ya tiene sus pruebas del tope.
- **El aviso de tipos** no le llega a quien no puede ver el mensaje de la fuente, lleva nombres
  y tipos y nunca el valor, y no queda en el historial
  (`apps/web/src/server/data-access.test.ts`, "con qué tipo viajó un parámetro").
- **La suite.** Las tablas del PR se reprodujeron: 8 arneses, 0 con falla, y cada comprobación
  que se salta dice por qué. Las pruebas de los ocho paquetes que toca el PR pasaron sobre su
  punta (en el conector de Postgres, 149 y 3 saltadas, como declara).
- **La versión de la llave de la caché.** Con `KEY_VERSION` de vuelta en 1, las pruebas de la
  caché pasan igual: ninguna la fija. Va en la lista de menores.

### Lo que se comprobó leyendo, sin una corrida propia

- **Las opciones de `read`.** La única ruta de la app que lee recursos es `readUpload`
  (`apps/web/src/server/files.ts`), y la sesión sale del conector del registro, que
  `registry.register` pasa por `checkConnector`; `guardConnector` llama al `open` de ese
  conector. El conector de API todavía no se lee desde la app (tarea 28).
- **`local_files`.** La plantilla no es dependencia de la app, el registro nombra solo los cuatro
  conectores, y ni la plantilla ni el contrato leen archivos del servidor.
- **Lo guardado.** El PR no toca `packages/core` ni `packages/db`: ningún documento cambia de
  forma. La versión de la llave entra en la única función que arma la llave de la caché de
  resultados (`queryCacheDigest`).
- **El aviso de tipos y la auditoría.** El motor no escribe en la auditoría al correr una
  consulta, y el aviso se arma solo en el error que se le responde a quien pidió.
- **`memory-sql-connector.ts`** no se leyó entero: se miró por lo que hace fallar a cada versión
  rota de la suite y por sus pruebas.

### Lo que la revisión deja dicho

- **Los 10 segundos de la revisión de permisos son una propuesta.** Con una red lenta, una
  bodega con menos de 500 tablas también puede quedar en `unknown`. Es el costo de que la prueba
  de conexión siempre entregue su informe. Si se prefiere otra cosa (más tiempo, o más preguntas
  a la vez), se cambia `WRITE_CHECK_MAX_MS` o `WRITE_CHECK_PARALLEL`.
