# 0091. Conector de API consultable: cargar un recurso al almacén, consultarlo y refrescarlo a mano

Fecha: 2026-11-21. Estado: aceptada, revisada. Tarea 28 de F1 (N3). Toca rutas
sensibles (`apps/web/src/server/query-run.ts`, `packages/platform/src/materialization/service.ts` y
su prueba, y `packages/core/schemas/`, con el esquema congelado nuevo) y lleva su revisión propia.
Cambia además una prueba que vigila los secretos (`connection-boundary.test.ts`): ver "Secretos".
Trae una migración (la 0032). Lo marcado como propuesta no estaba pedido. La revisión cambió
tres cosas (el origen se revisa antes de cambiar la tabla, un refresco no pisa lo que cambió
mientras esperaba, y toda lectura tiene plazo): ver "Cambios de la revisión".

Lo pedido: un recurso de la referencia API se carga al almacén de materialización por el mismo
camino que ya usa la otra familia (archivos), se consulta con SQL desde un dataset con los mismos
permisos y filtros de filas, y se refresca a mano con su ruta y su botón. Un refresco que falla
deja la carga anterior entera. Los secretos de la conexión no salen. Nada específico de la API en
la pantalla ni en el motor: lo que cambia por conector lo dice el conector. Queda terminada
cuando un recurso de la referencia API se carga, se consulta con SQL desde un dataset y se
refresca a mano, con pruebas contra la fuente simulada y un recorrido de punta a punta.

## Decisión

### 1. El motor no cambia: toda fuente que no es SQL consulta sobre el almacén

`sourceOf` (`query-run.ts`) rechazaba lo que no fuera `sql` o `tabular`. Ahora, toda conexión que
no es de la familia SQL va al almacén de materialización (`kind: "store"`), sin nombrar `api`. De
ahí en adelante es lo de siempre: el mismo motor, los mismos límites, la decisión de acceso por
dataset, la huella de la caché (`storeStamp`, que se calcula por `kind === "store"`, no por la
familia) y la sesión aislada de solo lectura (ADR 0033 y 0064). Sin almacén, una fuente que no es
SQL sigue respondiendo `not_a_query_source`.

`store-conversion.ts` (la conversión del formato anterior, ADR 0064) sigue mirando solo la familia
`tabular`: una conexión de API llegó cuando cada conexión ya tenía sus tablas y nunca tuvo tablas
en el lugar del espacio. Solo cambió su comentario.

### 2. Qué conectores cargan recursos (`readsByOptions`)

Una conexión carga recursos por la pantalla y las rutas nuevas si su conector **no es de SQL, no
recibe archivos subidos (`resource.upload`) y no declara `catalog`**: lo que se lee lo dicen las
opciones de `read` (`manifest.resource.fields`), como la ruta de una API. Un conector con catálogo
necesita elegir un recurso de él; esa pantalla es de otra tarea (la 23, planillas), y esta no se
ofrece a medias. Sale solo del manifiesto: no hubo que agregarle un campo, el contrato del
conector no cambia.

### 3. Dónde queda anotado cómo se leyó: `materialization.resource_load`

Para refrescar a mano hay que saber con qué opciones y tipos se cargó la tabla. Una tabla de
archivos lo guarda en `file_upload.load` (su origen es el archivo subido); una de API no tiene esa
fila. Se agregó la columna `materialization.resource_load` (migración 0032, `jsonb`, vacía por
defecto) con el documento `resource-load` (versión 1, ADR 0005): `{ settingsVersion, options,
typeOverrides }`.

- **Va con los datos que describe, salvo en una ventana.** `materialize` la escribe en el mismo
  `update` que deja la fila `ready` con sus columnas, su cuenta de filas y su hora. Una carga que
  falla no la toca: la tabla anterior sigue con su origen de antes. Una constraint de la base exige
  que haya una carga terminada que describir (`materialization_resource_load_check`). La ventana
  está en "Lo que esto supone" y se cerró en otro cambio (ADR 0069, "El paso de la cuenta al cargar"):
  la fila pasa a `ready` en la transacción en que el almacén cambia la tabla.
- **Al refrescar se convierte o falla cerrado.** Se lee con `readStoredResourceOptions` (el
  contrato del conector, ADR 0066): una `settingsVersion` más nueva que la del conector, una
  conversión rota u opciones que ya no calzan con los campos dan `validation_failed` con su motivo
  (`newer_version`, `missing_version`, `invalid_fields`), una conversión que falla es un error
  `internal` con motivo `upgrade_failed` (es del conector, no de lo escrito), y un documento de una
  versión de esquema que esta versión no conoce, `unreadable_resource_load`. La pantalla dice lo
  mismo de todos ("cárgala de nuevo"). En ningún caso se pide algo a la fuente ni se toca la tabla. Tras un refresco que sale bien, lo anotado queda en la versión de hoy.
- Las opciones del recurso **no son secretas** (el manifiesto marca qué es secreto, y solo lo es
  un campo de la conexión): se guardan legibles y la pantalla las muestra para "Cambiar y cargar
  de nuevo". El campo "Parámetros fijos" de la API ya avisa que ahí no va una clave.

### 4. Rutas y servicio (`apps/web/src/server/resource-load.ts`)

Mismas reglas que los archivos, sin camino propio para la API:

| Ruta                                 | Qué hace                                                                                                                                                 |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET .../connections/[id]/resources` | Las tablas de la conexión, con cómo se leyó cada una, y los topes.                                                                                       |
| `POST .../resources/preview`         | Cómo se leería con unas opciones: columnas con su tipo y las primeras 20 filas. No carga nada.                                                           |
| `POST .../resources/load`            | Carga el recurso en la tabla que se eligió (nombre, opciones, tipos). Respuesta por líneas (`application/x-ndjson`), la misma de la carga de un archivo. |
| `POST .../tables/[tableId]/refresh`  | Refresca a mano con lo anotado. No recibe nada más. Misma respuesta por líneas.                                                                          |
| `DELETE .../tables/[tableId]`        | La ruta que ya existía; ahora sirve a toda conexión que guarda tablas en el almacén, no solo a las de archivos.                                          |

Desde la revisión, `POST .../resources/load` reemplaza una tabla que ya existe solo si el cuerpo
dice cuál (`replaces`): ver "Cambios de la revisión", punto 4.

`file-load-stream.ts` se partió en `loadAsStream` (archivos) y `streamLoad` (cualquier carga que
avise su avance); las dos rutas nuevas usan la segunda. El avance de una API no sabe cuánto falta:
`total: 0`, y la barra de la pantalla es indeterminada, con las filas que lleva leídas.

**Permisos.** Todo pide `connection.manage` y, además, ver todas las filas
(`assertFullConnectionAccess`, ADR 0032), igual que la vista previa y la carga de un archivo:
administrar conexiones no exime de las políticas. La vista previa devuelve filas; cargar y
refrescar copian a una tabla que un dataset con política puede estar leyendo, y su error dice qué
trajo la fuente. Refrescar también lo pide aunque no reciba opciones nuevas: lo que cambia es el
contenido de la tabla que los datasets leen. Lo que se consulta después pasa por `runQuery` y su
decisión de acceso, sin nada propio. Una conexión que se está quitando (ADR 0056) no carga ni
refresca (`not_found`); la base lo impide también.

### 5. Topes y vencimiento

- **Filas:** `MATERIALIZATION_MAX_ROWS`, pidiendo una fila más (`maxRows + 1`) para que el almacén
  sepa que se pasó y no que justo llegó. Pasarse es `limit_exceeded` y no deja una tabla cortada.
- **Bytes leídos de la fuente (propuesta):** `UPLOAD_MAX_MB`, el techo de un archivo. Una fuente
  que no ejecuta consultas no cobra por lectura, y lo que se copia pesa lo mismo que un archivo con
  las mismas filas; no se agregó una variable de configuración nueva. El conector de API cuenta los
  bytes de cada respuesta y se detiene con un error (`limit_exceeded`), nunca con una tabla a
  medias. Dejarlo sin tope no era una opción: un servicio que ignora la paginación leería sin fin.
- **Peticiones y tamaño de cada respuesta:** las del conector (`maxPages` de las opciones del
  recurso, 16 MiB por respuesta); pasarse de ellas es un error, no un corte silencioso.
- **Plazo:** `MATERIALIZATION_MAX_LOAD_MS` (50 minutos), y el relevo de una carga abandonada a la
  hora (ADR 0033), tal cual en archivos. Desde la revisión corre desde que se abre la fuente, y la
  vista previa tiene el suyo (60 segundos): ver "Cambios de la revisión", punto 3.
- **Vencimiento de lo cargado:** hoy ninguna materialización vence sola (el plazo de vida de las
  copias de datos es S15 y lo comprueba la tarea 21; ver "Para las tareas que siguen"). La tabla
  de una API es una fila de `materialization` como cualquier otra: lo que se haga con las demás
  (vencerlas con `removeMaterialization`) le sirve sin cambios. Lo que sí vence aquí es la carga
  en curso, con su plazo.

### 6. Un refresco que falla deja la carga anterior entera

La garantía es del almacén, no del servicio: `replaceTable` carga a una tabla aparte y la cambia
por la anterior en una transacción (ADR 0033), de modo que quien consulta ve la anterior o la
nueva. Una lectura que se corta en cualquier punto (el servicio responde 500 en la segunda página,
un valor no cabe en el tipo que la persona confirmó, se pasa un tope, quien pidió corta la
petición) hace fallar `replaceTable` y la tabla anterior queda con sus filas, sus columnas, su
hora, su cuenta y su origen. La fila de cuenta queda `failed` con el error (el de la fuente, sin
secretos) y sin tocar `refreshed_at`: la pantalla dice "se sigue consultando lo que se había
cargado antes". Una **primera** carga que falla no deja una tabla vacía a la vista
(`dropEmptyFailure`, el mismo de archivos, ahora exportado). El refresco siguiente, con el servicio
arreglado, deja todo y limpia el error. Dos refrescos a la vez: el segundo recibe `conflict` con
motivo `loading` y el primero sigue. Y un refresco que leyó sus opciones antes de que otra carga
tomara la tabla, o de que se quitara, no sigue (`conflict` con motivo `changed`, o `not_found`):
ver "Cambios de la revisión", punto 2.

**Lo que esto supone, y qué pasa si falla:**

- **(Cerrado por otro cambio: la fila pasa a `ready` dentro de la transacción del cambio de tabla,
  ADR 0069, punto 5. Lo que sigue es como estaba al escribirse.)** Que el proceso no muera justo
  entre que el almacén cambia la tabla (`replaceTable`) y la fila de
  cuenta pasa a `ready` (dos transacciones, una de cada lado: el almacén guarda sus tablas aparte
  de la cuenta). Si pasa tras un "Cambiar y cargar de nuevo", la tabla ya es la nueva y
  `resource_load` sigue siendo el viejo, y la fila queda `loading` hasta el relevo de la hora (ADR
  0033). No se pierde ni se corrompe nada: un refresco siguiente vuelve a leer con las opciones de
  antes y deja tabla y origen de acuerdo. La ventana es del almacén (`postgres.ts`) y no se cierra
  aquí; un almacén que cambie la tabla y la cuenta en una sola transacción la cerraría. **La
  revisión lo clasificó grave y queda abierto:** la fila describe otra carga que la tabla, y el
  cambio pedido se revierte sin aviso. Ver "Cambios de la revisión", al final. (Hoy está
  arreglado.)
- Que el servicio no repita la clave de la conexión en los datos que entrega. Las filas son datos
  de la fuente y no se tocan (ADR 0024): lo que la bóveda limpia son los errores, los mensajes, el
  registro y los informes. Si un servicio devolviera la clave en un campo, quedaría en la tabla
  como cualquier otro valor, y la vería quien ve todas las filas. Es la misma regla de una fuente
  de SQL.
- Que el servicio dé lo mismo mientras se lee. Una API que cambia entre página y página puede dar
  una tabla que nunca existió en el servicio (una fila repetida, una saltada). No se pierde ni se
  corrompe lo que había; la tabla nueva es la lectura completa que se hizo. El conector ya corta
  páginas repetidas y ciclos de cursor. Una lectura consistente es del servicio.
- Que el conector no devuelva menos filas sin avisar. Los topes (filas, bytes, peticiones) son
  errores. Un conector que corta en silencio dejaría una tabla incompleta con su origen intacto;
  la suite de conformidad ya exige lo contrario y se mira en la revisión de cada conector.
- Que las columnas se infieren de la primera página (lo hace el conector de API). Un campo que
  aparece solo después es un error del conector y no una columna nula. Por eso la pantalla pide
  ver cómo se leería y confirmar los tipos antes de cargar, y el refresco repite esos tipos. Si
  el servicio deja de mandar un campo que se había confirmado, la columna sigue con nulos y nada
  falla: un dataset que la nombra recibe nulos en vez de romperse (probado).

### 7. Secretos

La carga y la vista previa abren la sesión por `openConnectionSession` (la bóveda, ADR 0024):
el conector llega envuelto y todo lo que dice se limpia de los secretos de la conexión. La
clave no sale por una ruta, un error, la fila de cuenta (`materialization.error`), la auditoría, el
historial ni el registro. Se probó con la API de referencia (el servicio repite la credencial en el
cuerpo de sus errores) y con un conector de mentira que repite su clave en el mensaje, el mensaje
de la fuente y la causa de lo que falla, con el control de que sin la bóveda sí la repite. Lo que la bóveda no toca son las filas y los
nombres de las columnas: son datos de la fuente (ADR 0024), y aquí vale lo mismo (ver "Lo que esto
supone").
`connection-boundary.test.ts` suma `resource-load.ts` a los módulos que abren la bóveda y leen un
cursor, y comprueba leyendo el código que cada punto donde abre la fuente viene después de
`assertFullConnectionAccess` (la vista previa) o de quien lo llama (`copyResource`, que no se
exporta).

### 8. Pantalla

Una conexión cuyo conector carga recursos por opciones muestra `ResourcesPanel`: sus tablas (con
estado, filas, columnas, hora, y los botones Refrescar, Cambiar y cargar de nuevo, Ver columnas y
Quitar) y el formulario para cargar otra (nombre, las opciones del manifiesto, ver cómo se leería
con las columnas y sus tipos, y cargar con su avance y su botón de cancelar). Cambiar una opción
invalida lo que se vio: no se carga algo que no se previsualizó con esas opciones. Ningún texto va
escrito en un componente (claves `resources.*` en es y en) y los colores salen del tema. Se
extrajeron de `file-preview.tsx` las dos piezas que comparten (`OptionField` y `PreviewTables`); la
pantalla de archivos se ve y se prueba igual.

## Propuestas (no estaban pedidas)

- Pedir `connection.manage` y ver todas las filas también para refrescar.
- Topar los bytes leídos con `UPLOAD_MAX_MB` y no agregar una variable nueva.
- Que una conexión con catálogo no ofrezca esta pantalla (`readsByOptions`).
- Una vista previa de 20 filas antes de cargar, y exigirla: el botón de cargar espera a que se haya
  visto con las opciones de ahora.
- Que el nombre de una tabla ya cargada no se cambie desde "Cambiar y cargar de nuevo".
- `source_fingerprint` queda vacío: lo cambiante de una API es su contenido, y la caché ya se
  invalida con `load_id` y `refreshed_at`. Un resumen del contenido costaría serializar todas las
  filas y no hace falta hoy.

## Para las tareas que siguen

- **Refresco programado (F4):** llamar a `refreshResource` con el actor de quien lo programó, vuelto
  a leer en cada corrida, como el precalentado (ADR 0043). Ya hace todo lo que hay que cuidar
  (acceso completo, tope, conflicto con otra carga, tabla anterior intacta si falla). Una carga
  larga en un despliegue sin servidor propio (serverless) vive lo que dure la petición, igual que
  una de archivos: para cargas de minutos hace falta lanzarla como trabajo en segundo plano.
- **22 y 23 (archivo remoto, planilla en línea):** la 23 necesita elegir un recurso de un catálogo;
  `readsByOptions` es falso para ella a propósito. Su camino es el de aquí (`materialize` con
  `resourceLoad`), sumando el recurso a lo anotado en una versión 2 del documento
  `resource-load` (con su conversión y su prueba).
- **21 (vencimiento, S15):** vencer una tabla es `removeMaterialization`; sirve para las de API sin
  cambios. Comprobar también que quitar una conexión de API con tablas las lleva (probado aquí).
- **Quien agregue un conector que lee por opciones:** no escribe pantalla ni ruta. Declara sus
  `resource.fields`, no declara `catalog` ni `upload`, y pasa la suite de conformidad.
- **Un conector con `resource.upload` y `catalog` a la vez** no lo cubre ninguna pantalla hoy.

## Cómo se prueba

- `apps/web/src/server/resource-load.test.ts` (28 pruebas, contra la fuente simulada de la
  referencia API, la base y el almacén de verdad): cargar, columnas aplanadas, consulta con SQL
  desde un dataset, avance, vista previa, permisos (quien no administra, quien no ve todas las
  filas, una conexión de archivos), filtros de fila antes y después de refrescar, la caché del
  dataset tras refrescar, un 500 en la segunda página, un tipo que no calza en una página
  posterior, cancelar a mitad, dos refrescos a la vez, pasarse del tope de filas y de bytes, más
  páginas que el máximo, lo anotado que no se puede leer (sin tocar la fuente), el origen que no
  existe, la respuesta por líneas, los secretos en todas las salidas, y quitar la tabla y la
  conexión. Cada defensa se quitó a mano de a una y falló alguna prueba.
- `packages/platform/src/materialization/service.test.ts`: el origen va con los datos que describe.
- `packages/core`: el documento `resource-load` (esquema congelado, ejemplo).
- `connection-boundary.test.ts`, `connector-form.test.ts` y `lib/resource-api.test.ts`.
- Recorrido `e2e/recurso-api.spec.ts`: cargar con el formulario, consultar desde el editor, cambiar
  los datos del servicio y refrescar, romper una página y ver que la tabla queda, cambiar la
  carga, no ver la clave, teléfono y quitar.

## Cambios de la revisión (2026-11-21)

Otra sesión revisó la tarea desde cero, antes de entrar a main, buscando fallas. Encontró cinco
graves. Arregló cuatro, cada uno con pruebas que fallan sin el arreglo (el cuarto lo había dado
por menor; el orquestador lo subió a grave). El quinto, la ventana que este ADR dejaba como
supuesto, quedó abierto entonces: está al final de esta sección, y ya está cerrado.

1. **El origen se revisaba después de cambiar la tabla (grave).** `materialize` armaba el
   documento `resource-load` cuando el almacén ya había puesto la tabla nueva. Si el documento no
   se podía guardar, la carga fallaba ahí: la tabla ya era la nueva y la fila quedaba `loading`
   una hora, con las columnas, la cuenta y el origen de la tabla anterior, sin poder refrescarse
   ni quitarse. Era entrar a la ventana de "Lo que esto supone" sin que muriera ningún proceso.
   Con la API de referencia no se alcanza (sus campos de texto tienen el tope por defecto, mil
   caracteres, el mismo del documento), pero el contrato deja a un conector declarar `maxLength`
   de hasta 100 000, y con él cualquier ruta de más de mil caracteres rompía la carga a mitad de
   camino. Ahora `materialize` revisa el documento antes de tomar el nombre, y `copyResource`
   antes de pedirle nada a la fuente: se rechaza con `validation_failed` (`kind: resource-load`),
   la pantalla dice que las opciones no sirven, y la tabla y su fila no cambian. Un conector con
   campos más largos que mil caracteres todavía no puede cargar con ellos: queda como menor
   (subir el tope del documento en una versión 2, o topar `maxLength` en los campos de recurso).

2. **Un refresco pisaba lo que cambió mientras esperaba a la fuente (grave).** `refreshResource`
   leía de la fila con qué opciones cargar y recién tomaba el nombre después de abrir la fuente y
   recibir la primera página. Entre las dos cosas cabe una carga entera. La prueba de "dos
   refrescos a la vez" cruzaba el segundo cuando el primero ya tenía el nombre; el cruce de antes
   no estaba cubierto:
   - Un "Cambiar y cargar de nuevo" que terminaba en ese rato quedaba revertido: el refresco
     cargaba con las opciones de antes y dejaba la tabla y el origen como estaban, sin avisar a
     nadie. Quien cambió la carga había visto su cambio terminar bien.
   - Quitar la tabla en ese rato no servía: el refresco la volvía a crear, con otra fila.

   Era un arreglo que solo funcionaba si dos cosas no pasaban a la vez. Ahora quien refresca le
   dice a `materialize` qué fila leyó (`replaces: { id, loadId }`), y tomar el nombre lo
   comprueba con la fila bloqueada: si la fila ya no está, `not_found`; si otra carga la tomó
   desde entonces (toda carga le cambia el número al tomarla, también la que falla), `conflict`
   con motivo `changed`. Una carga con `replaces` nunca crea la fila. La pantalla dice que la
   tabla cambió y vuelve a leerla (`resources.errors.changed`, es y en). Cargar con el formulario
   no lo usa: ahí la persona da las opciones que quiere, no las lee de la fila.

3. **Antes de tomar el nombre no había plazo, y la vista previa no tenía ninguno (grave).** El
   plazo de una carga (`MATERIALIZATION_MAX_LOAD_MS`) lo pone `materialize` y solo llega al
   almacén; abrir la fuente y pedir la primera página pasan antes. La vista previa no pasa por
   `materialize`. El `timeoutMs` que se le entrega al conector lo hace cumplir quien llama, cortando
   la señal (contrato), y nadie la cortaba. El plazo de la puerta a la red es de inactividad: un
   servicio que manda sus cabeceras y después gotea el cuerpo no lo dispara nunca. Con un servicio
   así, la vista previa y la carga esperaban sin fin, con la conexión al servicio abierta,
   mientras alguien siguiera esperando la respuesta; un refresco sin petición detrás (el
   programado de F4, que este ADR manda a llamar a `refreshResource`) no terminaba nunca. Ahora:
   - La vista previa tiene `RESOURCE_PREVIEW_TIMEOUT_MS` (60 s, como leer un catálogo).
   - Una carga tiene `MATERIALIZATION_MAX_LOAD_MS` desde que abre la fuente, no desde que toma el
     nombre.
   - El plazo no depende de que el conector haga caso de la cancelación: al cumplirse se deja de
     esperar, y la sesión o el resultado que llegue tarde se cierra.
   - Vence con un error de la fuente de clase `timeout`. Si vence a mitad de una carga, la fila
     queda `failed` y la tabla anterior entera, como con cualquier otra falla.

   Los plazos y su reloj se pueden cambiar en `ResourceDeps.timeouts`, para las pruebas: vencen el
   plazo cuando la fuente ya dejó de contestar, sin competir contra milisegundos.

4. **Una carga nueva reemplazaba sin aviso una tabla que ya existía (grave).** Cargar un recurso
   con el nombre de una tabla ya cargada la reemplazaba por coincidir en el nombre: se iban la
   tabla y su origen, y los datasets que la leían pasaban a leer otra cosa. El formulario de una
   carga nueva no avisaba. La revisión lo había dejado como menor; es pérdida de datos sin que
   nadie la pida. La carga de archivos tenía el mismo hueco (ahí, además, se borraba el archivo
   que alimentaba la tabla), y el arreglo cabe en el mismo camino, así que se cerró en las dos:
   - El que decide es el servidor, al tomar el nombre. Una carga es de una tabla nueva
     (`onlyNew`) o dice qué tabla reemplaza (`replaces`, su id); nunca se reemplaza por coincidir.
     Si la carga es nueva y el nombre ya es de una tabla cargada de la conexión, `materialize`
     responde `conflict` con motivo `table_exists` y cuál es (`tableId`), con la fila bloqueada:
     dos cargas nuevas que se cruzan no se pisan.
   - `loadTargetOf` (`files.ts`), que usan `loadUpload` y `loadResource`, lo revisa además antes
     de leer nada: no se le pide una página a la fuente ni se lee el archivo para después decir
     que no. Con `replaces`, la tabla tiene que existir en la conexión (`not_found`) y llamarse
     como la que se carga (`other_table`): una carga no le cambia el nombre a una tabla.
   - Una fila que nunca terminó una carga (una primera que falló o quedó abandonada) no tiene
     tabla que perder, y una carga nueva la toma como antes.
   - Las rutas `POST .../resources/load` y `POST .../files/[uploadId]/load` aceptan `replaces` en
     el cuerpo. Sin él, la carga es de una tabla nueva.
   - La pantalla (las dos) muestra el choque y ofrece "Reemplazar la tabla" o "Elegir otro
     nombre". "Cambiar y cargar de nuevo" y "Cargar de nuevo" ya dicen qué tabla reemplazan: la
     persona eligió esa tabla. En archivos, si en "Cargar de nuevo" se cambia el nombre, la carga
     es de una tabla nueva.

   Cambia lo que el punto 4 de la decisión y el ADR 0040 decían ("si la tabla existe, la
   reemplaza"): la reemplaza de una vez, pero solo si la petición dice cuál.

Propuestas de la revisión (nadie las pidió): los 60 segundos de la vista previa; el motivo
`changed` y su texto en la pantalla; que una carga con `replaces` responda `not_found` si la
tabla se quitó, en vez de volver a crearla; y que una fila que nunca terminó una carga no cuente
como tabla que ya existe.

**Lo que resistió.** Se atacó y no se pudo romper:

- Los permisos (quien no administra, quien no ve todas las filas, antes de pedir nada a la
  fuente) y los filtros de filas del dataset antes y después de refrescar. Se quitó a mano el
  acceso completo de `refreshResource` y la fila de más del tope, y cayeron sus pruebas.
- La estimación y el historial (tarea 30) sobre un dataset de API: el almacén no estima, así que
  nadie recibe números; en el historial, a quien el filtro le quita filas no se le entregan las
  cifras de las ejecuciones de otra persona. Quedó una prueba.
- Los secretos: el conector nunca copia el cuerpo de una respuesta a un error, y lo que dice pasa
  por la bóveda. No se encontró salida.
- La migración 0032: corre sobre una base con materializaciones en cada estado (cargando, lista,
  fallida con y sin datos), el esquema no deriva de ella y la constraint rechaza un origen sin
  carga terminada, uno que no es un documento y uno sin versión.
- Los topes (filas, bytes, peticiones, 16 MiB por respuesta) y la paginación que da vueltas.
- Nada nombra la API en el motor ni en la pantalla.

**La ventana se cerró en otro cambio** (ADR 0069, "El paso de la cuenta al cargar"); lo que sigue es
lo que se vio al revisar la tarea 28.

**La ventana seguía abierta, y era grave (un grave abierto).** Es de antes: pasa igual en main
con las tablas de archivos, y esta tarea la extiende a las de API y le suma el origen
(`resource_load`). Se provocó haciendo que la segunda transacción de `materialize` no corra, tras
un "Cambiar y cargar de nuevo", y queda así:

1. La tabla del almacén es la nueva, completa (otro recurso, otras columnas). Nunca a medias ni
   mezclada, y no se pierde ninguna fila.
2. La fila queda `loading` con las columnas, la cuenta, la hora y el origen de la anterior:
   describe otra carga que la que se consulta.
3. Durante una hora no se puede refrescar ni quitar (`conflict`, `loading`), y la caché de la
   conexión no se usa.
4. Pasada la hora, el refresco vuelve a leer con el origen anotado, el de antes: el cambio que
   pidió la persona se revierte sin aviso.

Quien consulta no recibe valores equivocados: la sesión del almacén saca las columnas y sus tipos
de la tabla de verdad (el catálogo de la base y el resultado de la consulta), no de la fila. Lo que
queda mal es lo que dice la cuenta (la pantalla de la conexión: columnas, filas, hora y origen) y
lo que hace el refresco siguiente.

El arreglo robusto es marcar la fila `ready` dentro de la transacción en que `replaceTable` cambia
la tabla, con un paso de la cuenta como el que ya tiene `dropTable` (ADR 0069). Toca `postgres.ts`
(hoy de otro cambio, y no van dos hilos en el mismo archivo), `types.ts` y `service.ts`: no se hizo aquí
por decisión del orquestador, y va a otro pendiente (arreglado después: ver la nota del final de este
párrafo). La reproducción quedó en
`service.test.ts`, saltada (`it.skip`: "si lo que sigue al cambio de tabla no corre, la fila y la
tabla dicen lo mismo"): hoy falla, y se le quita el `skip` con el arreglo.

**Nota del 27-dic-2026:** ya está arreglado: la fila se marca lista dentro de la transacción que cambia la
tabla, y la prueba de `service.test.ts` ya no está saltada.
