# 0031. Motor de consultas: los nueve pasos, límites, normalización e historial

Fecha: 2026-11-18. Estado: aceptada, revisada. La revisó el mismo día otra sesión con el modelo
revisor del plan ("Cambios de la revisión"), y el arreglo pasó su revisión propia el
2026-11-19 ("Cambios de la revisión del arreglo"). Tarea 9 de F1. Lo marcado como
propuesta no estaba pedido.

Lo pedido: el motor que ejecuta una consulta en nueve pasos (resolver, validar parámetros,
autorizar, llave de caché, buscar en caché, estimar, ejecutar con límites, normalizar, guardar y
registrar), con los límites de la instalación (filas, bytes leídos, tiempo y tamaño del
resultado) que se pueden bajar y nunca subir, y el historial de ejecuciones. Queda terminada
cuando una consulta suelta corre de punta a punta por la API, con límites. Además, de las
revisiones anteriores: `isCommonValue` antes de `literal` y de mandar un valor (ADR 0023), la
falla de la fuente completa con `toSourceErrorData` en el historial y en el registro (ADR
0022), `OpenedConfig.secrets` a `guardConnector` y cada servidor por `endpoint` (ADR 0024 y
0025, que ya cumple `openConnectionSession`).

## Decisión

El motor queda partido en dos, como el analizador:

- **`@mixto/query`** (sin base ni red): el filtro de solo lectura (`read-only.ts`) y la
  ejecución con límites y la normalización (`execute.ts`). Recibe una sesión ya abierta y una
  consulta ya armada.
- **`apps/web/src/server/query-run.ts`**: los pasos que leen la base. Resolver, el contexto de
  quien pide, autorizar, abrir la sesión con la bóveda, el historial y el registro. Lo usa la
  ruta `POST /api/w/[slug]/queries/run`.

### Los nueve pasos

1. **Resolver.** Una consulta suelta trae en la petición la conexión, el texto y las
   declaraciones de sus parámetros (revisadas con `datasetParameterSchema` y
   `checkDatasetDefinition` de la tarea 12). Un dataset trae su versión publicada o el
   borrador de quien pide (`resolveDataset`, de la tarea 12). La conexión tiene que ser del
   espacio y su conector de la familia `sql`.
2. **Validar parámetros.** `prepareQuery` (tarea 8), con el contexto que arma el servidor: el
   correo de quien pide, los nombres de sus grupos en el espacio, la zona horaria y el inicio de
   semana del espacio, y la hora. Nada de eso viene en la petición. Después, el filtro de solo
   lectura (abajo).
3. **Autorizar.** Va primero de todo, antes de leer nada: `query.edit` sobre la consulta (o el
   dataset). Hoy es la única forma de ejecutar; las páginas (F2) suman la suya con
   `page.view`. Lo que no pasa este paso no deja rastro.
4. **Llave.** La huella de los valores (`normalizedParameters`) y de las variables de contexto
   que la consulta usa (`usedContext`): HMAC-SHA256 con una llave que sale de `AUTH_SECRET`.
   Firmada para que nadie con la base pueda adivinar un valor de pocos casos ("norte") desde
   el historial (propuesta). Cambiar `AUTH_SECRET` cambia las huellas nuevas: solo afecta el
   agrupar ejecuciones viejas con nuevas.
5. **Caché.** Es la tarea 10. Hasta entonces todo sale de la fuente: `origin: "source"`,
   `ageSeconds: null`.
6. **Estimar.** Solo si el conector declara `estimate`. Lo que se pasa del límite de bytes
   leídos no se ejecuta.
7. **Ejecutar con límites.** Ver abajo.
8. **Normalizar.** El conector ya convierte a los diez tipos comunes. El motor comprueba cada
   columna y cada valor con `isCommonValue`: un valor sin su forma única es una falla del
   conector (`internal`, motivo `invalid_result`, sin el valor en el mensaje).
9. **Guardar y registrar.** Una fila en `query_run` por cada ejecución que pasó la
   autorización, salga bien, falle o se cancele, y una línea en el registro (`query.run` o
   `query.run.failed`). Si escribir el historial falla, quien pidió igual recibe su resultado
   y la falla queda en el registro (propuesta).

### Los límites

Cuatro, con su variable de entorno y su valor de instalación, que es el techo:
`QUERY_MAX_ROWS` (100000 filas), `QUERY_TIMEOUT_SECONDS` (60), `QUERY_MAX_RESULT_MB` (50) y
`QUERY_MAX_READ_GB` (10). `narrowLimits(techo, ...)` toma el menor de cada uno: lo que pide
subir queda en el techo. Bajarlos por conexión y por dataset ya entra por ahí; dónde se guarda
ese ajuste lo decide la tarea que lo muestre en pantalla (propuesta: la 11, que suma también el
máximo de consultas simultáneas por conexión). Hoy los baja la petición, con `limits`
(propuesta: el editor puede pedir menos filas para una vista previa).

El motor los cuenta aunque el conector no los respete:

- **Filas:** pide las del límite más una. Si llega la de más, corta ahí: `truncated: true`,
  `truncatedBy: "rows"`.
- **Tamaño del resultado:** cuenta los bytes en UTF-8 de cada fila como irá en la respuesta. La
  que no cabe corta el resultado: `truncatedBy: "result_size"`. No viaja al conector.
- **Bytes leídos:** se estima antes (paso 6) y se mira lo que informa la fuente después de cada
  lote. Pasarse es un error de la fuente `limit_exceeded`.
- **Tiempo:** uno solo para abrir la sesión, estimar, ejecutar y leer. Al cumplirse se activa
  la señal del llamado y se deja de esperar al conector, responda o no. Es un error de la
  fuente `timeout`. El conector recibe el tiempo que queda en `timeoutMs`. Una sesión que abre
  cuando ya se respondió se cierra sola (`withinTime`).

Truncar no es un error: el resultado lo informa (propuesta: `truncatedBy` además del
`truncated` acordado con el hilo del editor). Pasarse de tiempo o de bytes sí, y el error dice
cuál fue y cuánto era: `details: { errorClass, limit: "time" | "bytes_read", max }`.

Cerrar el resultado y la sesión espera a lo más dos segundos (`CLOSE_GRACE_MS`): un conector
que no responde al cerrar no detiene la respuesta (propuesta).

Cancelar va antes de cerrar (lo pidió la revisión de la tarea 5, ADR 0026): el motor deja de
esperar un llamado solo cuando se activó su señal, por tiempo o porque quien pidió se fue, y
con eso el conector le pide a la fuente que lo corte. Recién después cierra el resultado y la
sesión. Cerrar sin cancelar terminaría el llamado, pero la fuente seguiría con la consulta.

### Solo lectura, tercera capa

`assertReadOnly(esqueleto, dialecto)`: una sola sentencia, que empieza con `select`, `with` o
`values` (con paréntesis antes, si quiere) y sin ninguna de las palabras que hacen escribir a
una lectura: `insert`, `update`, `delete`, `merge`, `upsert`, `into` y `lock` (propuesta: la
lista). Las demás órdenes que escriben (`drop`, `grant`) solo pueden venir en otra sentencia, y
eso ya se rechaza. Una palabra pegada a `.`, `@`, `:` o `$` es un nombre, no una orden
(`p.update`). Un número no hace nombre a lo que lleva pegado: `1into` y `1.into` se rechazan.

Tampoco pasa una cláusula que toma candados de filas: `for update`,
`for no key update`, `for share` y `for key share`, con o sin `of <tabla>`, `nowait` o
`skip locked`. Las dos primeras caen por `update`. Las otras dos, porque `share` se rechaza
detrás de `for` o de `for key`, con nada más que espacios, comentarios o caracteres de control al
medio (hay fuentes que leen un carácter de control como un espacio); sola, `share` pasa, porque
es un nombre de columna frecuente ("participación"). `for` pegado a un número cuenta igual
(`1for share`, `1.for share`). Un espacio fuera de ASCII (`\u00a0`) no separa: es parte de un
nombre, como para las demás palabras del filtro y para Postgres (comprobado: `for\u00a0share`
corre como el nombre de una columna). Se buscan en toda la sentencia, también dentro de una
subconsulta o de un `with`, y nunca dentro de un texto, un nombre citado o un comentario. El
problema sale como `write_word` con la palabra (`update` o `share`): una fuente que guarda los
candados en la fila misma, como Postgres, escribe al tomarlos (propuesta: no hay un código
aparte, que pediría su texto en es y en en el editor).

Mira el **esqueleto** de la consulta (`PreparedQuery.skeleton`, propuesta): el texto final con
cada valor cambiado por `0` en una fuente sin parámetros, o con sus marcas en las demás. Así un
valor no cambia lo que ve el filtro ni sale en su mensaje. Lo lee con todas las variantes de
comillas y comentarios que el texto activa, como el analizador, y rechaza si alguna encuentra un
problema: lo que una fuente lee como comentario otra lo lee como consulta (`/*! ... */`).

Es una red contra errores, no la garantía: una función que escribe (`nextval`, una propia)
pasa. La garantía es la credencial, y la sesión de solo lectura donde la fuente la tiene.

Con los candados de filas es al revés: el filtro es la defensa que vale para todas las fuentes, y
la sesión es la segunda donde existe. El conector de Postgres corre cada consulta en una
transacción de solo lectura (`begin read only`), y ahí Postgres rechaza las cuatro cláusulas: la
prueba "solo lectura" de `connector-postgres/src/postgres.test.ts` lo comprueba con una
credencial que sí puede escribir, también dentro de una subconsulta y de un `with`, y la fuente
responde `permission`. El almacén de materialización, donde se consultan los archivos (ADR 0040),
abre también cada consulta con `begin read only`, y su prueba ya comprueba `for update`. La
bodega no tiene sesión de solo lectura (ADR 0035): ahí no hay segunda defensa en la sesión.

### Errores y quién ve qué

- Validación: 400 `validation_failed` con `reason` (`invalid_template`, `invalid_parameters`,
  `invalid_declarations`, `not_read_only`, `invalid_limits`, `not_a_query_source`,
  `unknown_connector`).
- Fuente: 424 `source_error` con `errorClass`, y `limit` y `max` si fue un límite del motor.
- Todo error de una ejecución autorizada lleva su `runId`.
- El mensaje original de la fuente va en `details.sourceError` (`toSourceErrorData`) solo si
  quien pide puede editar la consulta (`can`). Hoy siempre es así; con las páginas no lo será.
- Cancelar (quien pidió cortó la conexión): 409 `conflict` con `reason: "cancelled"`, que nadie
  lee; en el historial queda como `cancelled`.

### El historial: `query_run` (migración 0011)

Quién (`user_id`), desde dónde (`origin`: `editor`, `page`, `agent`, `prewarm`), qué
(`connection_id`, y `dataset_id` con `dataset_version`, vacía si corrió un borrador), la huella
(`params_hash`), estado (`succeeded`, `failed`, `cancelled`), `from_cache`, `duration_ms`,
`row_count`, `truncated_by`, `result_bytes`, `bytes_read`, y del error su código, su clase y el
error completo (`error`, jsonb). Nunca los valores ni las filas. La conexión y el dataset quedan
vacíos si se borran (el historial no se pierde, y conserva el número de la versión que corrió)
y solo se anotan cuando se sabe que son del espacio. Se borra con el espacio. La retención de 90 días es la tarea 19.

### La ruta

`POST /api/w/[slug]/queries/run`, acordada con el hilo del editor (tarea 13). Dos cuerpos:
`{ connectionId, text, parameters, params, limits? }` (suelta) o
`{ datasetId, source: "draft" | "published", params, limits? }`. Respuesta
`{ runId, columns: [{ name, type }], rows, truncated, truncatedBy, origin, ageSeconds,
durationMs }`, con las filas por posición y cada valor en su forma común. `durationMs` cuenta
todo el pedido, no solo la fuente. Usa lo común de las rutas (`handleApi`, `readBody` con su
tope de 1 MB, y `respond` con un esquema de salida estricto: la respuesta no lleva nada más).

### El editor de datasets

Lo pidió la revisión de la tarea 13, para cuando la ruta existiera:

- Cada motivo del motor tiene su texto en es y en (`ERROR_KEYS` de `lib/dataset-client.ts`).
  Un error de la fuente se dice por su clase (`source_syntax`, `source_timeout`...) o por el
  límite del motor que cortó (`limit_time`, `limit_bytes_read`).
- Debajo del aviso van los detalles que manda el motor (`RunFailureList`): la línea y la
  columna de cada problema del texto, el parámetro que falla y por qué, lo que encontró el
  filtro de solo lectura, el tope que se pasó y el mensaje original de la fuente (que solo
  llega a quien edita). Nunca un valor: el motor no los manda. Un código que la pantalla no
  conoce sale como "hay un problema", con su lugar.
- Ejecutar "la versión publicada" pide y usa los parámetros de esa versión (se leen una vez por
  versión), no los del borrador.

### Un parámetro sin lugar que le dé tipo (abierto, para el equipo)

Lo dejó la revisión de la tarea 5: en Postgres, un valor que no se compara con una columna ni
con un literal (`{{a}} < {{b}}`, `select {{n}}`) llega como texto, y 10 y 9 se comparan como
textos. Sin leer el SQL el motor no sabe cuándo un parámetro está en ese lugar. Hoy quien
escribe la consulta pone la conversión (`{{n}}::int`), que el analizador y el filtro aceptan
(hay prueba).

Propuesta, que toca el contrato del conector (ADR 0022) y por eso la decide el equipo: que el
dialecto declare cómo se escribe una marca con su tipo para cada tipo común que no es texto
(en Postgres, `$1::bigint`, `$1::numeric`, `$1::date`, `$1::boolean`, `$1::timestamptz`), y
que el motor la escriba siempre para esos tipos. El texto queda sin tipo, para no romper la
comparación con columnas como `uuid`. Lo que cuesta: un número declarado decimal contra una
columna entera hace que la fuente convierta la columna, y ahí no usa su índice.

## Propuestas (no estaban pedidas)

- La huella firmada con una llave del servidor, y no un hash llano.
- `truncatedBy`, y `limit` y `max` en el error de un límite.
- `limits` en la petición, solo para bajar.
- El esqueleto y la lista de palabras del filtro; rechazar si alguna lectura encuentra algo.
- Autorizar antes de resolver, y no anotar lo que no pasa la autorización.
- No perder el resultado si falla escribir el historial.
- Esperar a lo más dos segundos al cerrar.
- 409 para la cancelación.
- Guardar el ajuste de límites por conexión en la tarea 11.
- En el editor, a lo más ocho líneas de detalle bajo el aviso, y el resto contado.

## Lo que cuesta

- El filtro rechaza de más: `--delete` sin espacio es comentario en unas fuentes y no en otras;
  con espacio pasa. Una columna llamada `lock` o `into` hay que citarla o calificarla. Una
  columna llamada `share` justo después de `for` (`substring(x from 1 for share)`), también
  (`t.share` o `"share"`).
- Un texto muy largo con muchos signos que cambian la lectura se rechaza por `too_complex`.
- El resultado entero queda en memoria hasta responder; el tope de tamaño lo acota.

## Para las tareas que siguen

- **10 (caché):** la llave parte de la huella (`paramsHash` usa la misma forma estable) más el
  dataset y su versión. `origin` y `ageSeconds` ya están en la respuesta; `from_cache` en el
  historial.
- **11 (cola y concurrencia):** `executeQuery` ya recibe la señal de quien pide. El ajuste de
  límites por conexión entra en `narrowLimits`.
- **13 (editor):** hecho aquí (arriba). Queda abierto: llevar el cursor del editor a la línea
  y la columna del problema.
- **19 (retención):** borrar de `query_run` lo de más de 90 días por `created_at` (tiene
  índice con el espacio).
- **F2 (páginas):** sumar la autorización con `page.view` y no mandar `sourceError` a quien
  solo mira.

## Cómo se prueba

- `packages/query`: `read-only.test.ts` (42 desde otro cambio, con cada cláusula de candados de
  filas) y `execute.test.ts` (35), con la fuente SQL de
  mentira y con sesiones hechas a mano que entregan de más, no responden, informan bytes,
  devuelven valores sin su forma o anotan que el corte llega antes del cierre.
- `apps/web/src/server/query-run.test.ts` (20), con la base de verdad: la consulta de punta a
  punta, la huella, el contexto del servidor, una fuente sin parámetros, cada límite, lo que
  se rechaza, un dataset publicado y un borrador, cancelar, una sesión que tarda en abrir, y la
  prueba del secreto filtrado con `createLeakyConnector` (el motor está en la lista de
  `connection-boundary.test.ts`).
- `apps/web/e2e/consultas.spec.ts`: por la API de la app construida, contra Postgres con el
  conector de verdad y una cuenta que solo lee: filas truncadas por la petición y por el techo
  de la instalación, tiempo, tamaño, una escritura rechazada, un error de la fuente con su
  mensaje, y el historial.
- `apps/web/e2e/datasets.spec.ts` ahora ejecuta de verdad desde el editor, contra la misma
  clase de fuente (`e2e/fuente.ts`): el borrador con el valor por defecto, un bloque sin cerrar
  con su línea y columna, una columna que no existe con el mensaje de la fuente, y la versión
  publicada con su propio parámetro.
- `lib/dataset-client.test.ts` y `components/datasets/datasets-ui.test.tsx`: leer los detalles
  de cada rechazo y mostrarlos en los dos idiomas.

## Cambios de la revisión (2026-11-18)

Otra sesión revisó el motor desde cero, contra la condición de terminada y los ADR 0022, 0026,
0029 y 0030. Las pruebas y los siete controles del repositorio pasaban. El recorrido de la
condición de terminada (`e2e/consultas.spec.ts`) se corrió de nuevo y pasa: la consulta suelta
corre de punta a punta por la API, con los cuatro límites. Además se le mandaron por la API 25
pedidos armados para romperla (sin sesión, identificadores que no lo son, cuerpos con claves de
más, resultados con valores sin forma común, una fila más grande que el tope); todos
respondieron lo que debían. Lo que sigue se encontró atacando; cada arreglo quedó con su prueba.

- **Un dataset que ya se había ejecutado no se podía borrar.** `query_run` exigía que una fila
  con número de versión tuviera su dataset. Al borrar el dataset la base deja esa columna vacía,
  la regla fallaba y el borrado entero se devolvía con un error interno. Le pasaba a cualquier
  dataset publicado que alguien hubiera corrido una vez. Ahora la regla solo pide que el número
  sea desde 1: la fila queda sin dataset y conserva la versión que corrió. Se corrigió la
  migración 0011 en su lugar, porque todavía no está en `main`.
- **El filtro de solo lectura dejaba pasar una palabra que escribe pegada a un número.**
  `select 1into copia` y `select 1.into copia` pasaban: el filtro leía `1into` como un nombre y
  tomaba el punto de `1.` como el de `tabla.columna`. Hay fuentes que leen ahí el número y
  después la palabra, y crean la tabla. En Postgres lo acepta hasta la versión 14; la sesión de
  solo lectura del conector lo habría detenido igual, pero el filtro es la capa que no depende
  de la fuente. Ahora una palabra que empieza con un dígito o con `$` y termina en una palabra
  que escribe se rechaza, y el punto después de un número no hace nombre a lo que sigue.
- **Un resultado que el conector entregaba tarde quedaba sin cerrar.** Si el tiempo se cumplía
  mientras el conector abría el resultado, el motor dejaba de esperarlo y nadie llamaba a su
  `close`, que el contrato pide siempre (ADR 0022). Ahora se cierra cuando llega, sin esperarlo,
  igual que la sesión que abre tarde.

Anotado, sin cambio:

- **Fuentes que separan sentencias sin punto y coma.** El filtro supone que una segunda
  sentencia necesita `;`. En las fuentes donde basta un espacio, `select 1 drop table t` pasa.
  Ningún conector de hoy es así. Propuesta de la revisión: el conector de una fuente así lo
  declara en su dialecto, y el filtro suma para ella las órdenes que abren una sentencia
  (`drop`, `create`, `alter`, `exec`...). Toca el contrato del conector (ADR 0022) y va en la
  guía de la tarea 20.
- **`for share` pasa el filtro**, a diferencia de `for update`. Toma candados de lectura. No se
  suma `share` a la lista porque es un nombre de columna frecuente ("participación"); lo
  detienen la sesión de solo lectura y la credencial (comprobado contra Postgres: responde
  `permission`). Ya no pasa: el arreglo (2026-11-19) rechaza `share` detrás de `for` o
  de `for key`, sin sumarla sola a la lista. Ver "Solo lectura, tercera capa".
- **El mensaje original de la fuente puede repetir un valor** ("no es un número: norte"). Va
  completo al historial y al registro porque lo pide el ADR 0022, y a la respuesta solo para
  quien edita. Es la única vía por la que un valor puede quedar guardado; quien dé permiso
  para ver el historial (tarea 19) tiene que saberlo.
- **Las funciones de la fuente que cambian algo pasan**, como dice la decisión. Se comprobó
  con `set_config`: corre, y no deja nada porque cada consulta abre y cierra su sesión.

## Arreglo (2026-11-19)

Lo que cambió en este ADR: los candados de filas en "Solo lectura, tercera capa" (el filtro, y la
sesión de Postgres como segunda defensa, comprobada con su prueba), su costo en "Lo que cuesta"
y la viñeta de "Anotado, sin cambio" que decía que `for share` pasaba.

Propuestas (no estaban pedidas):

- Rechazar `share` solo detrás de `for` o de `for key`, y no sola.
- Que el problema salga como `write_word` y no con un código propio.

Para las tareas que siguen:

- **Un conector nuevo** cuya fuente tome candados con otra forma de escribir (una sugerencia de
  tabla junto al nombre, por ejemplo) suma esas palabras al filtro con su prueba, y dice en su
  ADR si su sesión es de solo lectura y si esa sesión rechaza los candados.
- **El almacén de materialización:** su prueba de lo que se rechaza comprueba hoy solo
  `for update`. Sumar las otras tres cláusulas queda para cuando entre otro cambio, que cambia esa
  misma prueba.

## Cambios de la revisión del arreglo (2026-11-19)

Revisó otra sesión, desde cero (Fable 5.2, esfuerzo alto). No encontró hallazgos graves, así que
el código no cambió: esta sección anota qué se comprobó y qué queda como menor.

Lo que se comprobó, con corridas propias:

- **El filtro contra un Postgres de verdad (16.16).** Se tomaron doce lecturas con candado y se
  deformaron al azar (comentarios, comentarios anidados, textos con `$$`, `E'...'`, barras
  invertidas, nombres citados, números pegados, espacios fuera de ASCII, caracteres de control,
  marcas de parámetro): 480 000 consultas, 120 000 de ellas con las barras invertidas como
  escape (`standard_conforming_strings = off`). La base leyó un candado en 19 570 (responde
  "no se puede en una transacción de solo lectura") y el filtro rechazó todas.
- **Qué separa dos palabras para Postgres.** Cada carácter del plano básico de Unicode se puso
  como separador en seis lugares de la cláusula (`for▯share`, `for▯update`, `for key▯share`,
  antes de `for`, después de un número y antes de `nowait`). Postgres 16.16 solo separa con
  tabulación, salto de línea, salto de página, retorno de carro y espacio; el filtro los cuenta
  todos. Un espacio fuera de ASCII es para Postgres parte de un nombre, como dice la decisión.
- **Los casos sueltos:** después de `limit` y de `offset`, entre paréntesis, en una unión, con
  una función de tabla, con `values`, con `table`, con comentarios anidados y con textos de `$$`
  o de `E'...'` antes de la cláusula. En todos los que Postgres lee un candado, el filtro
  rechaza.
- **La segunda defensa.** La sesión del conector de Postgres es de solo lectura por dos capas: la
  conexión se abre con `default_transaction_read_only=on` y cada consulta va en `begin read only`.
  La prueba "solo lectura" sigue pasando si se quita una sola de las dos (se probó quitando cada
  una) y falla si se quitan las dos: lo que rechaza los candados es la sesión, no la falta de
  permisos de la credencial. En la bodega, el ensayo que va antes de cada consulta solo deja
  pasar un `SELECT`; ahí no se pudo probar nada contra un servidor.
- **La hora que no existe (ADR 0041).** El vencimiento se comparó con un cálculo hecho aparte,
  que lee el adelanto de cada zona por otra vía: las 418 zonas horarias que conoce la máquina,
  cada cambio de hora de 2023 a 2034, los días de alrededor y las horas de los bordes. Son
  315 242 casos, 13 932 de ellos dentro de un salto (de 30, 60 y 120 minutos) y 18 123 de una
  hora que se repite: ninguno distinto. Otra corrida, de once zonas entre 2005 y 2036, cubrió
  además el día entero que una zona se saltó. Casos mirados de a uno: un salto a medianoche (el
  reloj pasa de las 24:00 a la 01:00, y las 00:30 y las 00:00 vencen a la 01:00), el hemisferio
  sur (las 02:30 vencen a las 03:00 en septiembre y en octubre), un salto de 02:45 a 03:45 y uno
  de dos horas. Las pruebas del paquete pasan igual con la máquina puesta en cinco zonas
  horarias distintas.
- **Dos cambios de hora en dos días**, lo que el cálculo supone que no pasa. No se pudo provocar
  con zonas de verdad: entre 1900 y 2038 ninguna de las 418 tiene dos cambios a menos de 62
  horas. Con un reloj de mentira (seis formas de poner dos cambios entre veinte minutos y un día
  aparte), toda hora que no existe dio el primer instante en que el reloj la salta, sin colgarse.
  Con tres cambios en dos horas, una hora que sí existe puede vencer en un salto anterior: es la
  falla que el PR declara, y no pierde nada.
- **Lo que afirma el PR.** Las once pruebas nuevas (cinco del filtro, seis del salto de hora)
  fallan con el código de main y pasan con el arreglo. `pnpm typecheck` pasa sin el tipo copiado.

Menores, sin arreglar aquí (van a un issue):

- **Rechazos de más que no estaban anotados.** En un dialecto con `pivot` o `unpivot`, una columna
  llamada `share` (`pivot(sum(v) for share in (...))`) se rechaza aunque esa fuente no tenga
  candados: hay que citarla. Y `for share` dentro de un texto o de un comentario se rechaza cuando
  no todas las lecturas lo ven como texto o comentario: `$$ for share $$`, un comentario con `#`,
  un comentario anidado (`/* /* */ for share */`) o un texto que sigue a otro terminado en barra
  invertida. Es el mismo costo que ya tenía `delete` (comprobado: se rechaza en esas mismas
  cuatro formas), pero "Lo que cuesta" no lo dice. Roza la letra de la condición de terminada
  ("acepta esas palabras en textos y comentarios"); queda en menor porque no lo trajo este
  arreglo: es cómo lee el filtro desde la tarea 9, con todas las variantes a la vez.
- **La prueba de la segunda defensa no distingue sus dos capas** (ver arriba).
- **El almacén de materialización.** "Arreglo" dice que sumar las otras tres
  cláusulas a su prueba espera a otro cambio. Otro cambio ya está en main: se puede hacer.
- **Otras versiones de Postgres.** La comparación corrió solo contra la 16, que rechaza
  `1for share` por su cuenta. El filtro lo rechaza igual, para las fuentes que leen el número y
  después la palabra, y tiene su prueba; no se comprobó contra un servidor que lo lea así.
- **El texto del problema.** Sale "tiene una palabra que escribe: share", que no dice que el
  problema es el candado.
- **Un espacio fuera de ASCII** sigue siendo parte de un nombre para todo el filtro (ya estaba en
  "Queda abierto" del PR). Hay que mirarlo con cada conector SQL nuevo.
- **Los caracteres de control de U+0080 a U+009F** no separan, aunque la decisión diga
  "caracteres de control": el filtro los lee como parte de una palabra, y para Postgres tampoco
  separan (comprobado).
- **La hora que se repite, con dos cambios de hora en dos días** (solo con el reloj de mentira):
  el cálculo da una sola de las dos veces. Es de antes de este arreglo.

## Cambio de la tarea 26 (ADR 0066, 2026-11-20)

Dos cosas que este ADR dejó para el equipo quedaron cerradas en el
[ADR 0066](0066-segunda-ronda-del-contrato-del-conector.md):

- **"Un parámetro sin lugar que le dé tipo".** El dialecto declara cómo se llama cada tipo en su
  fuente (`parameterTypes`) y el motor escribe la marca con él: `CAST($1 AS bigint)`. En Postgres
  y en el almacén ya no hace falta escribir `{{n}}::int`. Lo que cuesta está en el 0066.
- **"Fuentes que separan sentencias sin punto y coma".** El dialecto lo declara
  (`statementSeparator`) y, para esas fuentes, el filtro rechaza además las palabras que abren
  una sentencia.

Y una que cambió: la bodega declara ahora `read_only_session`, porque la capacidad admite que la
fuente clasifique cada sentencia. Ahí sí hay una segunda defensa en la sesión.

## Nota del 26-nov-2026 (ADR 0176)

Las declaraciones de una consulta suelta se revisan ahora con `queryParameterSchema` y
`checkQueryParameters`: el parámetro como lo lee el motor, sin la columna del rango que suma la
versión 3 de `dataset-definition`. Lo que se revisa es lo mismo que antes.

## Nota del 27-nov-2026 (ADR 0183)

El paso 3 suma la autorización de las páginas: con `QueryRunRequest.page`, a quien no tiene
`query.edit` le alcanza `page.view` sobre la página, si su versión publicada declara el dataset y
lo que corre es la versión publicada de ese dataset. El mensaje de la fuente sigue yendo solo a
quien tiene `query.edit`. Así se cierra lo anotado para F2 en «Para las tareas que siguen».
