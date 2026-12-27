# 0035. Conector de bodega en la nube con costo por lectura

Fecha: 2026-11-18. Estado: propuesta del constructor, revisada en otra sesión el mismo día (ver
"Cambios de la revisión", al final). Tarea 15 de F1. Lo marcado como propuesta no estaba pedido.

Lo pedido: la implementación de referencia de la familia bodega en la nube con costo por
lectura. Pone a prueba la estimación de costo, los trabajos que se recogen después, una
credencial que es un archivo y el tope de bytes. Queda terminada cuando pasa la suite de
conformidad y una consulta sobre el límite de bytes se rechaza antes de ejecutarse.

No hay credencial real: se prueba contra una fuente simulada que habla el mismo protocolo, con
datos inventados. Nada del contrato del conector cambió.

## Decisión

**Un paquete propio, `@mixto/connector-bigquery`** (`packages/connector-bigquery`), igual que el
de Postgres. Todo lo que nombra a la fuente vive ahí. Se anota en el registro de la app con
`createBigQueryConnector()` (una línea en `server/connectors.ts`, su paquete en `package.json`
y en `next.config.ts`).

**Sin librería de la fuente.** Una librería trae su propia red y se saltaría la puerta que
revisa los destinos (ADR 0025) sin que `check-deps` lo viera. El conector habla REST a mano
sobre `context.network.fetch` y firma el pedido de la ficha de acceso con `node:crypto`. No
suma ninguna dependencia de terceros.

**Qué declara el manifiesto.** Familia `sql`, `settingsVersion` 1.

| Parte       | Valor                                                                                                 |
| ----------- | ----------------------------------------------------------------------------------------------------- |
| Campos      | `credentials` (secreto, varias líneas), `projectId`, `location`, `apiUrl`, `tokenUrl`                 |
| Dialecto    | Nombres con comillas invertidas y barra invertida como escape; parámetros `?`; `LIMIT`                |
| Capacidades | `catalog`, `estimate`, `cancel`, `streaming`, `async_jobs` (sin `read_only_session`, ver la revisión) |
| Requisitos  | `outbound_network`                                                                                    |

**La credencial es el archivo JSON de una cuenta de servicio**, pegado entero en un campo
secreto de varias líneas. Con su llave se firma (RS256) un pedido que la fuente cambia por una
ficha de acceso de una hora. La ficha vive solo en la sesión, se renueva sola cuando faltan
menos de 60 segundos y, si la fuente contesta 401, se pide otra y se repite el pedido una vez.
Un archivo que no se lee sale como error de clase `configuration` con un mensaje fijo: los
errores de lectura de JSON y de llaves repiten lo que se les dio, así que se descartan.

**Los destinos de red son campos legibles, no van dentro del archivo** (ADR 0024). `apiUrl` y
`tokenUrl` (avanzados, vacíos = direcciones públicas del servicio) se piden a la puerta a la
red. El `token_uri` que trae el archivo se ignora: así cambiar un destino obliga a escribir de
nuevo la credencial y una llave guardada nunca se manda a donde otra persona eligió. El pedido
de la ficha va con `redirect: "error"`, igual que todos los demás.

**Cada consulta es un trabajo con un nombre que elegimos nosotros antes de lanzarlo**
(`mixto_<uuid>`). Así se puede cortar en cualquier momento, también si el pedido que lo creó
todavía no volvió. El comprobante de un trabajo es `{ jobId, location }`: sirve desde otra
sesión y no lleva nada secreto. `execute` es `start` más esperar más leer; `start`, `check`,
`collect` y `stop` son los cuatro métodos de `async_jobs`.

**El tope de bytes se hace cumplir en cuatro sitios**, de más lejos a más cerca de la fuente
(el segundo lo sumó la revisión):

1. El motor (ADR 0031, paso 6) llama a `estimate` y rechaza lo que se pasa del tope antes de
   ejecutar. `estimate` es un ensayo (`dryRun`) de la fuente: no cuesta nada ni crea trabajo.
2. `execute` y `start` hacen su propio ensayo (el de la barrera de `SELECT`) y no lanzan el
   trabajo si dice que se pasa del tope, pase o no la consulta por el motor.
3. `execute` y `start` mandan el mismo tope a la fuente (`maximumBytesBilled`), que rechaza por
   su cuenta lo que lo pasaría si el ensayo se quedó corto.
4. El motor mira lo que informa la fuente (`totalBytesProcessed`) después de cada lote.

**Cancelar** manda el corte del trabajo con una señal propia y un plazo propio (5 segundos),
porque la del llamado ya está cancelada, y espera la respuesta antes de devolver el error. Un
llamado que parte cancelado no llega a la fuente. El plazo del motor viaja además a la fuente
(`jobTimeoutMs`).

**Los resultados** se piden por páginas (`getQueryResults`), con espera larga mientras el
trabajo corre. Los instantes se piden como microsegundos enteros para no perder la fracción.
Un arreglo o un registro llega como `json`; lo que no tiene tipo común (geografía, intervalos)
llega como `text`. Los enteros, los decimales y las fechas llegan como texto de la fuente y se
convierten con `toCommonValue`, sin pasar por un número de máquina.

| Tipo de la fuente                                  | Tipo común                                   |
| -------------------------------------------------- | -------------------------------------------- |
| `INT64`                                            | `integer`                                    |
| `FLOAT64`                                          | `float` (`NaN` e infinitos llegan como nulo) |
| `NUMERIC`, `BIGNUMERIC`                            | `decimal`                                    |
| `BOOL`                                             | `boolean`                                    |
| `DATE`, `TIME`                                     | `date`, `time`                               |
| `DATETIME`, `TIMESTAMP`                            | `datetime` (con `Z` solo el instante)        |
| `JSON`, `ARRAY`, `STRUCT`                          | `json`                                       |
| `BYTES`                                            | `binary`                                     |
| el resto (`STRING`, geografía, intervalos, rangos) | `text`                                       |

Un parámetro viaja con su tipo: `decimal` es `NUMERIC` si cabe (29 enteros y 9 decimales) y
`BIGNUMERIC` si no; `datetime` con `Z` es `TIMESTAMP` y sin ella `DATETIME`.

**El catálogo** sale del catálogo REST de la fuente (sin costo): conjuntos de datos, sus tablas
y la ficha de cada una (columnas, filas, comentario), de a ocho a la vez. Una tabla que la
credencial no puede leer no se lista. La ruta de un recurso es `[conjunto, tabla]`, del proyecto
de la conexión.

**La prueba de conexión.** `resolve` (la puerta a la red revisa la dirección de la API y la de
la ficha), `connect` (pedir la ficha: si no hay respuesta, falla aquí), `authenticate` (la fuente
contestó y rechazó la credencial), `read` (listar datos y ensayar `SELECT 1`, que es poder
lanzar consultas) y `write_check`. Un archivo de credencial que no se lee falla en
`authenticate`; una dirección mal escrita, en `resolve`. Abrir la sesión también pide la ficha:
una credencial mala o un servidor sin nadie fallan al abrir, no en la primera consulta.

**La suite.** `testing/harness.ts` (`bigQueryHarness`) la corre contra la fuente simulada.
Pasan 20 de 22; se saltan `identifier_names`, con su razón a la vista (ver "Lo que cuesta"), y
`read_only_session`, que el conector no declara desde la revisión.
Corre también por la puerta a la red de verdad, con sockets (`bigquery.http.test.ts`).

### La fuente simulada

`testing/simulated-source.ts` es una función `(Request) => Response`: ficha de acceso con
firma, ensayo, trabajos con nombre elegido, esperas largas, cortes, páginas, catálogo y permisos
por tabla. Rechaza lo que la fuente de verdad rechaza (una firma que no es de la cuenta, un
destinatario que no calza, una ficha vencida, una cuenta sin permiso, un proyecto que no existe,
un tope de bytes que se pasa, nombres de tabla con comillas) y cuenta lo que pasa (`stats`) para
afirmar, por ejemplo, que una consulta rechazada por su costo nunca lanzó un trabajo. Entiende
el poco de SQL que arma la suite (`SELECT ... FROM ... WHERE col = ? LIMIT n` y `DELETE`).

Es una función y no un servidor porque los archivos de ayuda de prueba (`testing/`) no pueden
importar `node:http` (regla 5 de `check-deps`, que el ADR 0026 mantuvo para ellos). El arnés
la conecta a una red del proceso; una prueba (`*.test.ts`, que sí puede) la pone detrás de un
servidor local y la alcanza por `createGuardedNetwork`. Las llaves se generan en cada corrida:
no hay ninguna guardada en el repositorio.

## Propuestas (no estaban pedidas)

- **`read_only_session` sin sesión de solo lectura en la fuente** (la revisión no la aceptó:
  la barrera se queda y la capacidad no se declara; ver "Cambios de la revisión"). El ADR 0022 define la
  capacidad como "abre la sesión en solo lectura", y esta fuente no tiene tal cosa: la barrera
  está en el conector, no en la fuente. Es una lectura más amplia del contrato, y la decide la
  revisión. La fuente no la tiene. Antes
  de ejecutar o lanzar, un ensayo dice qué tipo de sentencia es, y solo pasa `SELECT`: un
  `DELETE`, un `CALL`, un script o una respuesta sin tipo se rechazan como `permission`, también
  con una cuenta que puede escribir. Cuesta un ensayo más por consulta (sin costo en bytes, con
  su latencia). Si la revisión prefiere no declararla, se quita de las capacidades y la
  comprobación se salta; la credencial sigue siendo la garantía real y la prueba de conexión
  sigue advirtiendo si puede escribir.
- **Fuente simulada propia, en vez de un emulador con imagen fija.** No se probó ningún
  emulador de terceros. La condición de la tarea pide afirmar que no se lanzó ningún trabajo, y
  eso exige contar lo que llega a la fuente, además de firmas por cuenta, permisos por cuenta,
  un trabajo que sigue corriendo y los bytes de un ensayo: cosas que se escriben y se ven mejor
  en una fuente propia de 700 líneas que en una imagen de la que no se conoce el detalle.
  Si la revisión conoce un emulador fiable que lo cubra, se suma como segunda corrida.
- **Paquete `connector-bigquery` y su carpeta permitida en `agnostic.config.json`.** Las
  direcciones públicas de la fuente (`bigquery.googleapis.com`, `oauth2.googleapis.com`) llevan
  una palabra de la lista de plataformas. El ADR 0022 dice que cada conector nombra su
  plataforma solo dentro de su carpeta, pero la regla solo dejaba `deploy/examples` y `docs`.
  Se suma `packages/connector-bigquery` a `platformAllowedDirs`: es el único cambio fuera de
  la carpeta del conector, además de registrarlo y del ajuste del recorrido de conexiones
  (abajo). Nada de la app, el motor ni la interfaz nombra la plataforma.
- **Un recorrido de punta a punta ajustado** (`e2e/conexiones.spec.ts`). Con dos conectores
  instalados, "Nueva conexión" muestra primero la lista para elegir, y el recorrido suponía un
  solo conector. Ahora elige la tarjeta de Postgres (y comprueba que está la de la bodega) y
  los demás van directo con `?connector=postgres`. Lo mismo le tocará a los recorridos de las
  tareas 17 y 18 al registrarse.
- **Los destinos como campos legibles y el `token_uri` del archivo ignorado** (arriba).
- **Un campo de ubicación y uno de proyecto.** Si el proyecto queda vacío se usa el del archivo.
- **`write_check` con los permisos de una tabla.** Se le pregunta a la fuente qué permisos
  tiene la cuenta sobre la primera tabla que haya (`updateData`, `delete`). Sin tablas, queda
  `unknown`. La suite ve `detected` con una cuenta que escribe y `not_detected` con una que
  solo lee.
- **El mensaje de la fuente se limpia de la ficha, del pedido firmado y de la llave** antes de
  guardarlo en el error (`createScrubber`), además de lo que ya hace la envoltura del ADR 0024:
  la envoltura no conoce la ficha, que la consigue el propio conector.
- **Una prueba de secretos propia** (`bigquery.test.ts`): busca el cuerpo de la llave, el pedido
  firmado y la ficha, en errores, registros y comprobantes, además de lo que ya busca la suite
  (el archivo entero). Un secreto de la suite se busca solo entero; estos, por trozos.

## Lo que cuesta

- **Nada de esto se probó contra la fuente de verdad.** No hay credencial. La forma de los
  pedidos y las respuestas sale de la documentación de la fuente. Lo que debe confirmar quien
  tenga una credencial, corriendo la suite a mano (queda como pendiente: falta un arnés contra
  la fuente real, que cree y borre un conjunto de datos de prueba):
  - **lo primero que hay que probar con una credencial**: que el ensayo de un `SELECT` devuelve
    `statistics.query.statementType` (la documentación dice que las estadísticas se llenan en un
    ensayo). La barrera falla cerrada: si la fuente no lo trae, toda consulta se rechaza como
    `permission`. Lo mismo para un `DELETE` o un script, que deben traer su tipo;
  - que un parámetro nulo se acepta como `{ value: null }`;
  - que `maximumBytesBilled` por debajo del mínimo que la fuente cobra por consulta no
    rechaza consultas pequeñas;
  - que el motivo de un trabajo que pasó su tiempo se reconoce (hoy, cualquier motivo que
    contenga `timeout`);
  - que el permiso `bigquery` (el que piden `jobs.insert` y su corte) es el mínimo, y que
    `testIamPermissions` sobre una tabla trae los permisos que se le piden;
  - que `identifierEscape: "backslash"`, declarado de la documentación léxica de la fuente,
    es el que la fuente aplica. **La suite no lo prueba**: según la documentación de la fuente, un
    nombre de tabla admite solo letras, marcas, números, conectores, guiones y espacios, y uno de
    columna no admite comillas dobles, comillas invertidas, corchetes ni barras invertidas, así
    que `identifier_names` se salta con su razón escrita. Lo único que sustenta el escape es `quoteIdentifier`, que con
    `"backslash"` deja encerrado cualquier nombre.
- Un ensayo más por consulta (la barrera de solo lectura), además del que hace el motor al
  estimar. Si más adelante el contrato deja que `estimate` devuelva también el tipo de
  sentencia, el motor y el conector pueden compartirlo.
- **Huecos del contrato** que esta tarea encontró, sin cambiarlo (los decide el equipo):
  - un conector HTTP no puede separar `resolve` de `connect`: `fetch` hace las dos cosas juntas.
    Se resolvió pidiendo `network.endpoint` antes, como sonda del paso `resolve`, con una
    resolución más por prueba;
  - `estimate` no puede devolver el tipo de sentencia, por eso hay dos ensayos por consulta;
  - si una fuente no admite nombres raros, `identifier_names` se salta y el escape declarado
    queda sin probar (ya anotado en el ADR 0023).
- El catálogo pide una ficha por tabla (de a ocho a la vez): para una fuente con mil tablas son
  mil pedidos. La tarea 7 puede pedir menos si el contrato deja pedir una parte.
- Una tabla de otro proyecto se alcanza escribiendo el nombre completo en la consulta, pero el
  catálogo solo lista el proyecto de la conexión.
- No hay esquema de `settingsVersion` anterior que convertir: es la versión 1.

## Para las tareas que siguen

- **Tarea 6 (formulario).** `credentials` es un secreto de varias líneas: el campo acepta pegar
  el archivo (el formulario lo dibuja como un cuadro de texto, `connection-form.tsx`). Un cuadro
  de varias líneas no enmascara lo escrito, a diferencia del secreto de una línea: mientras se
  pega, la llave se ve en pantalla. No se cambió aquí. `location`, `apiUrl` y `tokenUrl` son avanzados y quedan plegados. Cambiar
  `apiUrl` o `tokenUrl` obliga a escribir de nuevo la credencial (ADR 0024).
- **Tarea 9 (motor), ya en main.** Con `estimate` declarada, un tope de bytes rechaza sin
  ejecutar (recorrido en `bigquery.test.ts`). Con `async_jobs`, la tarea 11 puede mantener una
  consulta de varios minutos fuera de la petición.
- **Tarea 11 (cola y cancelación).** `start` devuelve el comprobante `{ jobId, location }`;
  `stop` es idempotente. Un trabajo que sigue corriendo en la fuente al cortar la espera se
  detiene con `stop`, no cerrando la sesión.
- **Tarea 16, 17 y 18.** Un arnés que necesita un servidor simulado y no puede importar
  `node:http` hace lo mismo: una función `(Request) => Response` detrás de una red del proceso
  para el arnés, y una prueba `*.test.ts` que la pone en un servidor local (`bigquery.http.test.ts`).
- **Tarea 20 (guía).** Este paquete es el ejemplo de un conector HTTP con credencial de archivo:
  `api.ts` (pedidos y ficha), `errors.ts` (traducción a las siete clases), `values.ts` (tipos).

## Cómo se prueba

- `conformance.test.ts` y `pnpm conformance packages/connector-bigquery/src/testing/harness.ts#bigQueryHarness`:
  21 comprobaciones pasan y se salta `identifier_names`, con la razón en el informe (20 y dos
  saltadas desde la revisión).
- `bigquery.http.test.ts` (2): la misma suite por `createGuardedNetwork` y sockets; un destino
  que la instalación no permite falla en `resolve` como `configuration`.
- `bigquery.test.ts` (24):
  - **La condición de la tarea**: con `executeQuery` del motor y una sesión real contra la
    fuente simulada, una consulta que leería 50 MB con un tope de 1 MB se rechaza con
    `limit_exceeded` y `limit: "bytes_read"`, el contador de la fuente muestra uno o más
    ensayos y **cero trabajos lanzados**; con el tope por encima corre y lanza uno.
  - El tope viaja a la fuente: `execute` y `start` sin pasar por el motor se rechazan
    (`limit_exceeded`).
  - Solo lectura: un `DELETE` por `execute` y por `start`, con una cuenta que puede escribir,
    se rechaza antes de lanzarse y ninguna fila cambia.
  - Cortar: a medio camino el trabajo deja de correr en la fuente; un llamado que parte
    cancelado no hace ni un pedido; detener dos veces no falla; el plazo del motor corta por
    tiempo; un comprobante dañado se rechaza sin llegar a la fuente.
  - La ficha: se renueva cuando está por vencer, se repite el pedido si la fuente la revoca y
    una sola sirve a varias consultas.
  - La credencial: archivos que no se leen no repiten nada de lo escrito; sin proyecto en la
    conexión se usa el del archivo; direcciones mal escritas salen como paso fallido.
  - Secretos: ni el cuerpo de la llave, ni el pedido firmado, ni la ficha aparecen en errores,
    registros ni resultados, y un error de la fuente que repite la ficha no la deja pasar.
- `values.test.ts` (14) y `errors.test.ts` (5): cada tipo, los nulos, lo anidado, los
  parámetros, y cada motivo de error a su clase.
- Cada prueba clave se comprobó rompiendo el código: sin la barrera de `SELECT`, sin el tope en
  la fuente o sin limpiar la ficha del mensaje, la prueba correspondiente falla.

## Cambios de la revisión (2026-11-18)

Revisión en frío, en otra sesión, con el modelo revisor del nivel. Se corrió todo en local sin
la caché de turbo y se rompió el código a propósito para ver qué prueba fallaba. No hubo
hallazgos graves: ninguna consulta corre sobre el tope, no se puede escribir, ningún secreto
sale por errores, registros ni resultados, y ningún destino interno se alcanza. La condición de
la tarea se cumple y su prueba la defiende: si `estimate` no devuelve los bytes, la prueba de
50 MB falla (la fuente lanza un trabajo).

### Las dos decisiones que pidió el constructor

- **`read_only_session` ya no se declara; la barrera se queda.** La barrera es buena: la
  fuente misma dice qué es la sentencia (su analizador, no un texto que leemos nosotros), solo
  pasa lo que dice exactamente `SELECT` y falla cerrada (sin tipo, otro tipo, otras mayúsculas
  o un guion de varias sentencias se rechazan sin lanzar nada). Pero declararla como esta
  capacidad cambia lo que el contrato aprobado por el equipo promete: el ADR 0022 y `manifest.ts`
  dicen "abre cada sesión en modo de solo lectura en la fuente", y el plan pone la sesión de
  solo lectura en la referencia de Postgres, no en la de la bodega. La comprobación de la suite
  (un `DELETE` con una cuenta que escribe) no distingue una sesión de la fuente de un filtro
  del conector, y este paquete es el molde de la tarea 20: si una barrera propia basta para
  declararla, el próximo conector puede declararla con un filtro de texto. Lo que la capacidad
  prometa lo decide el equipo. Mientras tanto, la suite se salta `read_only_session` para este
  conector (pasan 20, se saltan 2) y la barrera tiene sus propias pruebas.
  - **Propuesta para el equipo** (contrato, sin cambiarlo aquí): que la capacidad diga "la sesión no
    ejecuta nada que no sea lectura: la fuente la abre en solo lectura, o la fuente clasifica
    cada sentencia y el conector rechaza, sin lanzarla, la que no es lectura", o una capacidad
    aparte para lo segundo. Con eso esta barrera se puede declarar.
  - Qué no cubre la barrera, de la documentación pública de la fuente: una consulta federada
    (`EXTERNAL_QUERY`) es de solo lectura según la fuente, pero una función remota llamada
    dentro de un `SELECT` puede tener efectos fuera de la bodega. Es el mismo caso que una
    función propia en Postgres (ADR 0026): la credencial es la garantía real.
- **La carpeta del conector en `platformAllowedDirs` se queda.** Es lo que dice el ADR 0022
  (cada conector nombra su plataforma solo en su carpeta) y no abre la puerta afuera: la regla
  compara con la carpeta más `/`, y una prueba nueva con la configuración de verdad
  (`check-agnostic.test.mjs`) lo comprueba con una carpeta de nombre parecido, la app, el motor
  y otro conector. Lo que cuesta, para la tarea 20: libera todas las plataformas de la lista
  dentro de toda la carpeta, cuando solo `manifest.ts` necesita `googleapis`; y cada conector
  nuevo que nombre una plataforma tiene que tocar este archivo, contra el criterio de "agregar
  un conector no modifica ningún archivo fuera de su carpeta". Una salida: que cada carpeta
  declare la palabra que necesita y la regla la lea de ahí.

### Arreglos (cada uno con una prueba que falla con el código de antes)

- **`execute` y `start` no lanzan un trabajo que el ensayo dice que se pasa del tope.** Antes
  solo el motor lo rechazaba antes de lanzar; `start` (el camino de la tarea 11) lanzaba el
  trabajo y lo frenaba la fuente. Ahora el ensayo que ya se hacía para la barrera compara los
  bytes con el tope y corta con `limit_exceeded`. El tope sigue viajando a la fuente, por si el
  ensayo se queda corto (prueba con una tabla cuyo ensayo dice cero, como una externa).
- **Cancelar mientras se lanza corta el trabajo también en una región sola.** Si la conexión no
  dice la ubicación, el corte salía sin ella, y la documentación del corte dice que hay que
  darla para un trabajo de una sola región o fuera de `US` y `EU`. El corte no llegaba al
  trabajo (la fuente simulada contesta que no existe, y el conector lo callaba) y el trabajo
  seguía hasta su plazo. Ahora se usa la ubicación que trae el ensayo.
- **Un corte que la fuente no acepta queda en el registro** (`warn`, con el trabajo y la clase
  del error, sin el mensaje). Antes se perdía en silencio.
- **Un comprobante tiene que nombrar un trabajo del producto** (prefijo `mixto_`) y una
  ubicación bien formada. Antes `check`, `collect` y `stop` aceptaban cualquier nombre: con un
  comprobante armado se podía leer o cortar un trabajo que el producto no lanzó.
- **La ficha compartida:** si el llamado que la pidió se cancela, los demás la piden de nuevo
  con su señal. El comentario lo decía; el código les pasaba la cancelación del otro (con un
  corte a la vez, el corte podía fallar).
- **Una tabla o un conjunto de datos que se llama `Project`** ya no se toma por un proyecto que
  no existe: se mira el comienzo del mensaje (`Not found: Project`).
- El tipo de sentencia que dice la fuente se copiaba tal cual al mensaje de la fuente: ahora se
  limpia de la ficha y se corta a 64 caracteres.

### Pruebas nuevas de lo que ya funcionaba

- La barrera falla cerrada con lo que la fuente diga que no es exactamente `SELECT`: `SCRIPT`,
  `CALL`, `CREATE_TABLE_AS_SELECT`, `CREATE_TABLE`, `INSERT`, `MERGE`, `UPDATE`,
  `EXPORT_DATA`, `select`, ` SELECT`, vacío y sin tipo; y un guion `SELECT 1; DELETE ...` con
  una cuenta que escribe no borra nada ni lanza trabajo.
- Por la puerta a la red de verdad: una dirección de metadatos (IPv4 e IPv6) en `tokenUrl` o en
  `apiUrl` falla en `resolve` al probar y como `configuration` al abrir o consultar, con las
  redes privadas abiertas, y el motivo es que es de metadatos (no un nombre que no se pudo
  resolver: la puerta quita los corchetes de la IPv6); y una redirección de la ficha o de la API no se sigue: el otro
  servidor no recibe nada (si se cambia `redirect: "error"` por seguirla, la prueba falla).
- La fuente simulada suma lo que hacía falta para eso: la ubicación de una sola región (pide la
  ubicación como la de verdad), los bytes del ensayo aparte, lo que dice que es cada consulta y
  los guiones de varias sentencias.

### Lo que quedó abierto

- **El campo secreto de varias líneas se ve en pantalla.** Confirmado: `connection-form.tsx`
  (tarea 6, formulario común) dibuja un secreto `multiline` como `<textarea>` sin enmascarar,
  mientras que el de una línea va como contraseña. Mientras se pega el archivo, la llave se ve
  entera. No viaja a ninguna parte (no se guarda en el navegador ni se corrige la ortografía),
  pero es de todos los conectores: queda para el orquestador, fuera de esta tarea.
- **Huecos del contrato que anotó el constructor, confirmados:** `fetch` no separa `resolve` de
  `connect` (la sonda con `endpoint` funciona); `estimate` no puede devolver el tipo de
  sentencia, así que hay dos ensayos por consulta cuando la pide el motor (se podría reusar el
  del motor dentro de la sesión; no se hizo); con `identifier_names` saltada, el escape
  declarado queda sin probar. Se suman: lo que promete `read_only_session` (arriba), y que
  registrar un conector toca tres archivos de la app, la regla de agnosticismo y un recorrido,
  contra el criterio de la fase (el patrón viene de Postgres; para la tarea 20).
- **Para confirmar con una credencial**, además de la lista de "Lo que cuesta": que el ensayo
  trae `jobReference.location` (si no, el corte durante el lanzamiento vuelve a depender del
  campo de ubicación); y si un `maximumBytesBilled` por debajo del mínimo que cobra la fuente
  por consulta rechaza toda consulta que lea una tabla (de memoria, no confirmado en la
  documentación): si es así, un tope de la instalación bajo ese mínimo deja la conexión sin
  poder leer.
- `apiUrl` y `tokenUrl` aceptan `http`: la ficha y el pedido firmado viajarían sin cifrar si
  quien administra lo escribe así. Se dejó para poder probar contra un servidor local; una
  regla que exija `https` fuera de las redes privadas es una propuesta para el equipo.
- `write_check` pregunta por los permisos de una tabla. Una cuenta que puede crear tablas en un
  conjunto de datos sin tablas queda como `unknown`.

### Cómo se probó

- `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` y `pnpm check:agnostic` en verde, sin
  la caché de turbo; `pnpm conformance ...#bigQueryHarness`: 20 pasan, 0 fallan, 2 se saltan; y
  los recorridos con `e2e-con-turno.sh`.
- El paquete pasa de 46 a 57 pruebas: siete en `bigquery.test.ts` (tope en `execute` y `start`,
  tope en la fuente con un ensayo corto, barrera que falla cerrada, guion, capacidad no
  declarada, corte en una región sola, corte que falla anotado, tipo de sentencia limpio y
  corto; una se reescribió), dos en
  `api.test.ts` (la ficha compartida) y dos en `bigquery.http.test.ts` (metadatos y
  redirecciones). `errors.test.ts` y la prueba de comprobantes suman casos. Una más en
  `scripts/check-agnostic.test.mjs`. Cada arreglo se comprobó volviendo al código de antes:
  su prueba falla.

## Cambio de la tarea 26 (ADR 0066, 2026-11-20)

- **`read_only_session` se declara.** El equipo aprobó que la capacidad prometa el efecto y que
  decida la fuente, de una de dos formas. La barrera de este conector es la segunda: la fuente
  clasifica cada sentencia y la sesión rechaza lo que no es un `SELECT`. La suite pasa 24
  comprobaciones y salta 2 (`read_options` e `identifier_names`).
- **`write_check` mira todas las tablas.** Antes miraba la primera, y una cuenta que escribía en
  otra salía `not_detected`. Ahora pregunta por todas, de a ocho y hasta 500: `detected` apenas
  encuentra una, `not_detected` solo si las miró todas, `unknown` si quedó a medias.
- El dialecto declara `stringEscape: "backslash"` y `statementSeparator: "semicolon"`, de la
  documentación léxica de la fuente. No declara `parameterTypes`: el tipo viaja por el protocolo.

El detalle, en el [ADR 0066](0066-segunda-ronda-del-contrato-del-conector.md).
