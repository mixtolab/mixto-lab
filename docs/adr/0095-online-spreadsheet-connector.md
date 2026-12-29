# 0095. Conector de planilla en línea: una hoja y su rango como tabla

Fecha: 2026-11-21. Estado: aceptada, revisada. Tarea 23 de F1 (N3). Toca rutas
sensibles (`packages/connector-*/src/`: abre conexiones y guarda una credencial) y pasó por su
revisión propia: dos hallazgos graves, arreglados (el peso de un lote y la dependencia de otros dos
conectores, que ahora es un paquete compartido): ver "Cambios de la revisión". Lo marcado como
propuesta no estaba pedido.

Lo pedido: una hoja de una planilla en línea se consulta con SQL y un cambio en la planilla se ve
al refrescar. La persona elige la planilla, la hoja y el rango, dice si la primera fila trae los
encabezados, y los tipos se infieren como en una tabla de texto (tarea 17). Un proveedor de
verdad, con lo propio de cada uno en un adaptador chico. Solo lectura y sin que la credencial
salga. La carga, la consulta y el refresco son los de la tarea 28 (ADR 0091), sin camino propio.

## Decisión

### 1. El proveedor: Google Sheets, con una cuenta de servicio

El plan nombra dos proveedores (hojas de Google y Excel en línea). Se construyó el primero porque
es el que mejor cumple "permiso mínimo de lectura sobre lo que la persona eligió" sin una
pantalla de autorización interactiva:

- La credencial es una cuenta de servicio. **Solo ve las planillas que alguien comparte con ella**
  (como lectora): elegir qué ve el producto es compartir esa planilla, y el conector no puede
  ver ninguna otra. No hay una persona detrás con todos sus archivos.
- El permiso que se pide es el de solo lectura de planillas
  (`.../auth/spreadsheets.readonly`), el más chico que deja leer valores. Con él el proveedor
  rechaza toda escritura aunque la cuenta sea editora de la planilla.
- No hay ficha de persona que renovar: el pedido firmado con la llave se cambia por una ficha de
  una hora, y se pide otra cuando vence. Es lo que hace el conector de la bodega, y los dos usan
  la misma lectura de la llave y la misma firma, del paquete compartido
  (`@mixto/source-kit/service-account`; ver "Cambios de la revisión", punto 2).

La alternativa, Excel en línea (Microsoft Graph), según su documentación pública pide registrar una
aplicación y que un administrador de la organización le conceda un permiso de aplicación (para
todos los archivos, o para sitios elegidos, que se concede aparte por cada sitio): más ancho o más
pasos que compartir una planilla. No se probó aquí. Queda como el segundo adaptador cuando alguien
lo pida (ver "Para las tareas que siguen").

### 2. Un adaptador por proveedor

`packages/connector-online-spreadsheet` es genérico (id `online-spreadsheet`). Lo propio de un
proveedor cabe en `SheetsProvider` (`provider.ts`):

| Método          | Qué es del proveedor                                                                      |
| --------------- | ----------------------------------------------------------------------------------------- |
| `fields`        | Los campos de la conexión: la llave, y las direcciones de la API y de la ficha.           |
| `spreadsheetOf` | De lo que escribe la persona (una dirección o un identificador) a la planilla.            |
| `targetOf`      | Revisar la hoja y el rango, sin red, y armar qué leer.                                    |
| `open`          | Leer los datos de la conexión y armar la sesión: `authenticate`, `checkRead`, `readGrid`. |

Un adaptador entrega las celdas ya como texto o vacías (`Cell`). Todo el resto (el manifiesto, la
prueba de conexión, la sesión, la inferencia, los tipos, el lote) no sabe de ningún proveedor. El
campo `provider` de la conexión elige el adaptador; hoy tiene una sola opción. El nombre del
proveedor y su dirección pública solo aparecen dentro de la carpeta del conector, y su
`package.json` declara la plataforma (`"platforms": ["googleapis"]`), como pide la regla de
agnosticismo.

**Escribir otro adaptador** es: su archivo en `providers/`, anotarlo en `providers/index.ts`, sumar
su opción al campo `provider` y sus campos (con `visibleWhen` por su id) al manifiesto. Nada del
núcleo ni de la app cambia.

### 3. Sin catálogo: la planilla y la hoja se escriben, y la pantalla de recursos ya sirve

El ADR 0091 pronosticó que la tarea 23 elegiría un recurso de un catálogo, y que eso pediría una
versión 2 del documento `resource-load` y una pantalla nueva. **No se hizo así** (propuesta):

- Listar las planillas de una cuenta pide un permiso más ancho (el de leer archivos del
  almacenamiento) que leer la que la persona eligió, y la cuenta de servicio ve solo lo compartido,
  así que el listado sería además corto y confuso.
- Con las opciones del recurso (`spreadsheet`, `sheet`, `range`, `header`) y sin declarar
  `catalog`, `readsByOptions` da verdadero y la pantalla, las rutas, el refresco y `replaces` de la
  tarea 28 sirven tal cual. Eso es lo que pide el encargo: sin código de interfaz por conector, y
  que sumar el conector cambie solo su carpeta y el lockfile. El documento `resource-load` no
  cambia (sigue en su versión 1).

Costo: la hoja se escribe y no se elige de una lista. Un error de tipeo se ve en la vista previa
(la hoja que no existe es `configuration`) antes de cargar nada.

### 4. Cómo se lee, y por qué así

Se pide `spreadsheets.values.get` con los valores calculados y sin formato
(`valueRenderOption=UNFORMATTED_VALUE`) y las fechas como texto en el formato de la celda
(`dateTimeRenderOption=FORMATTED_STRING`):

- Un número llega como número, sin el símbolo de moneda ni los separadores de miles que dependen
  del idioma de la planilla; un sí o no llega como booleano.
- Una fecha llega como la muestra la celda. Si la planilla la formatea `AAAA-MM-DD`, la inferencia
  de la tarea 17 la reconoce como `date`; con otro formato (`04/03/2031`) queda como texto, igual
  que en un CSV. Pedir la fecha como número de serie y adivinar cuáles columnas son fechas
  necesitaría el formato de cada celda (otra petición, o una respuesta mucho más pesada).
  **Cambiado por el ADR 0128:** la fecha ya no se lee como la muestra la celda sino como
  número de serie, y qué celda es fecha lo dice su formato; llega como `date`, `datetime` o `time`
  en cualquier idioma. Lo que sigue de este punto vale para lo demás.
- Una celda vacía es nula en todo tipo, también en texto: una planilla no distingue una celda
  vacía de una cadena vacía, y dar `""` a unas y nulo a otras (las del final de la fila no llegan)
  dependería de su lugar en la fila. Por eso el tipo `binary` queda fuera de la suite
  (`unsupportedTypes`): la fila "vacía pero no nula" que ella pide no existe en una planilla. Un
  binario sí se lee, como base64 en texto con el tipo corregido (probado).
- El proveedor omite las celdas vacías del final de cada fila y las filas vacías del final: el
  ancho de la tabla es el de la fila más ancha, lo que falta es nulo, y una fila vacía en el medio
  queda como fila de nulos (nada se omite en silencio).

**Topes.** El ancho de la tabla es el de la fila más ancha, con el tope de la tarea 17 (1.000
columnas, `MAX_ROW_CELLS`): pasarse es `configuration` de la fuente, no un error del almacén. El
ancho se calcula con un bucle: con `Math.max(...)` una hoja de medio millón de filas desbordaba
la pila (probado con ese tamaño). Un lote se corta por filas y también por lo que pesan sus
valores ya convertidos (`MAX_BATCH_CHARS`, 8 MiB, el tope del lector de archivos): lo sumó la
revisión, punto 1. Los topes de una tabla de texto se definen una sola vez, en
`@mixto/source-kit/limits`.

**Una sola lectura por carga.** (El ADR 0128 la matiza: una hoja con números pide además las
celdas de sus columnas con números, con su valor y su formato, y compara cada valor con el de la
lectura; si no caben en una respuesta las pide por trozos. Lo que se entrega sigue siendo una sola
lectura de valores, o un error.) El rango entero llega en una respuesta, y la inferencia mira esas
mismas filas y las entrega: no hay segunda vuelta a la fuente. Una planilla que cambia mientras se
lee no puede dar una tabla cuyos tipos no calcen con sus filas (la tarea 17 lee el archivo dos
veces porque lo recorre por trozos). Lo que se paga: la hoja entera cabe en memoria, con tope de
16 MiB por respuesta y el presupuesto de bytes de la lectura (`maxBytesRead`); pasarse es
`limit_exceeded`, nunca una hoja cortada. Por eso no declara `streaming`. Una hoja más grande se
carga por rangos (el formulario lo permite, y se cargan como tablas aparte).

La inferencia, los nombres de columna (vacíos y repetidos reciben uno propio) y la conversión de
cada valor son los de la tarea 17: se usan desde el paquete compartido (`@mixto/source-kit/cells`)
en vez de escribir otra. Los tipos que la persona corrige valen igual, y un valor que no cabe en su tipo es
`configuration` con la fila y la columna, nunca el valor.

### 5. Solo lectura, y qué dice la prueba de conexión

- Pide un solo permiso, el de lectura, y nunca manda una petición que no sea `GET` (el cambio de
  la firma por la ficha es el único `POST`). La prueba lo comprueba contra el proveedor simulado,
  que cuenta las escrituras que recibe y los permisos que le piden (una vez por ficha).
- La prueba de conexión **no** se queda con ese permiso: pide un segundo, también de solo lectura,
  para advertir si la cuenta puede editar. Es el punto 8 de más abajo (antes de él, `write_check` quedaba
  `skipped` y la prueba decía `unknown`, y el producto no escribía de todos modos porque la ficha
  de la carga no lo permite).

### 6. Secretos

- La llave va en un campo `secret` de varias líneas (el archivo JSON de la cuenta, como el de la
  bodega). Las direcciones de la API y de la ficha son campos legibles y aparte: cambiarlas obliga
  a escribir de nuevo la credencial (ADR 0024), así que una llave guardada no se manda a un destino
  que otro eligió.
- Lo que deriva de la llave (el pedido firmado y la ficha) no lo conoce la bóveda. **Ningún mensaje
  de error repite una respuesta del proveedor ni nada de lo que se le mandó**: los mensajes son
  fijos, el de la fuente trae solo el estado y qué se pedía con palabras fijas, y los errores de
  `fetch` se descartan sin su causa. Se probó dejando que el proveedor repita en sus errores la
  llave, el archivo y una ficha, por la prueba de conexión, la apertura, la lectura, la vista
  previa y el refresco, y buscándolos en cada salida (errores, registro, fila de cuenta,
  auditoría, historial y la página).
- La ficha viaja en una cabecera, nunca en una dirección. Una redirección no se sigue (la
  credencial no sale del proveedor elegido). Con `http` solo si la conexión lo permite.
- Cambiar la dirección de la API, la de la ficha o `allowPlainHttp` de una conexión guardada, sin
  volver a mandar la llave, se rechaza (`secrets_required`): es la regla de la app para todo campo
  legible (`mergeConfig`), probada con este conector. Costo: también `testSpreadsheet` (es legible)
  obliga a escribir la llave de nuevo.
- Los destinos pasan por la puerta a la red (tarea 4): el paso `resolve` pide cada servidor
  (API y ficha) antes de llamar.

### 7. Un refresco que falla deja la carga anterior entera

La garantía es la del almacén (ADR 0091, punto 6). Dos formas de fallar, las dos probadas contra la
base y el almacén de verdad (`resource-load-spreadsheet.test.ts`):

- **Antes de entregar filas** (el proveedor corta la respuesta, responde 5xx o 401/403/404, la
  hoja ya no existe, la planilla dejó de compartirse): el conector lanza al abrir la lectura, antes
  de que el almacén tome el nombre. La tabla, su cuenta y su origen no se tocan, la fila sigue
  `ready`, y el error llega a quien pidió el refresco. Igual que la API con su primera página.
- **A mitad de la entrega** (un valor de una fila posterior no cabe en el tipo que la persona
  confirmó): el almacén ya cargó a una tabla aparte, la cambia solo si termina, y la fila queda
  `failed` con el error. La tabla anterior queda entera. La prueba usa una hoja de 12.000 filas
  con el valor malo en el tercer lote de 5.000 y mira el avance: pasaron al almacén al menos un
  lote entero de filas antes de la falla (con una hoja chica el error saltaba al armar el primer
  lote, antes de que el almacén recibiera nada).

**Lo que esto supone, y qué pasa si falla:**

- Que una respuesta cortada no se confunda con una completa: un cuerpo cortado nunca se entrega
  (falla como `unavailable`), y el JSON cortado tampoco se lee. Si el proveedor entregara una
  respuesta bien formada pero incompleta (un rango recortado sin avisar), el conector no puede
  saberlo: la tabla sería esa lectura. No se pierde ni se corrompe lo que había; la tabla nueva es
  lo que el proveedor dijo.
- Que la planilla no cambie mientras se lee: con una sola respuesta, lo que se lee es una foto
  consistente del rango (lo que garantiza el proveedor por petición).
- Que `valueRenderOption`/`dateTimeRenderOption` se comporten como dice la documentación pública
  del proveedor. **No se comprobó contra una planilla de verdad** (la pone el equipo, ver el PR): el
  proveedor simulado se escribió de esa documentación. Si la combinación diera otra forma de
  fechas o números, se ve en la comprobación final y el cambio cabe en el adaptador.

## Para las tareas que siguen

- **Otro proveedor (Excel en línea).** Escribir su adaptador; ver el punto 2. Cuidado con lo que
  asume hoy el conector: que el proveedor entrega el rango entero en una respuesta
  (`readGrid` devuelve `Grid`). Un proveedor que solo pagina necesita juntar las páginas dentro de
  su adaptador (con el mismo tope de bytes) o que `readGrid` entregue por trozos y el lector deje
  de tener todas las filas en memoria. Eso cambiaría `reader.ts`, no el contrato.
- **Elegir la hoja de una lista.** Hoy se escribe. Una lista pediría un campo de recurso con
  opciones que vienen de la fuente (otro tipo de campo en el contrato del conector, que aprueba
  el equipo) o un catálogo con su pantalla (ADR 0091). Va a un issue si se pide.
- **Fechas con otro formato.** Resuelto en el ADR 0128: se reconocen por el formato de la celda.
- **Cliente HTTP común.** `http.ts` repite lo esencial de `connector-api/src/service.ts` (tope del
  cuerpo, espera ante un 429, clases por estado). Conviene extraerlo a un solo lugar cuando haya un
  tercer conector HTTP, con la revisión que pida tocar `packages/connectors/src/`.
- **Lo que dos conectores comparten va en `packages/source-kit`**, nunca en un conector: ningún
  conector depende de otro (lo comprueba `scripts/conectores-independientes.test.mjs`). Hoy tiene
  la inferencia y la conversión de celdas (`./cells`), los topes de una tabla de texto (`./limits`)
  y la llave de una cuenta de servicio (`./service-account`). La tarea 22 (archivo remoto) va a
  necesitar además el lector de texto separado que hoy vive en `connector-files` (`csv.ts`,
  `reader.ts`): se mueve allí, no se le abre un `exports` al conector. Ver "Cambios de la
  revisión", punto 2.

## Cómo se prueba (de la tarea 23; lo del punto 8 va en su sección)

- `packages/connector-online-spreadsheet`: la suite de conformidad (16 pasan, 10 se saltan con su
  razón: las diez que solo valen para SQL o para capacidades que no declara) y 52 pruebas propias:
  encabezados, tipos, filas desparejas, fechas, el rango y los nombres con comilla, los tipos
  corregidos, un cambio en la planilla, solo lectura (permiso pedido, cero escrituras, ficha en
  cabecera), cada estado del proveedor con su clase, la cuota, el 429 que cede y el que no, la
  ficha rechazada a mitad de camino, la respuesta cortada, las respuestas mal formadas, la
  redirección, el tope de bytes, la cancelación, la sesión cerrada, la credencial y los secretos.
- `apps/web/src/server/resource-load-spreadsheet.test.ts` (22 pruebas, base y almacén de verdad):
  cargar, consultar con SQL desde un dataset, refrescar y ver el cambio, la caché, las dos formas de
  fallar, los permisos, la vista previa y los secretos en todas las salidas.
- Recorrido `e2e/planilla.spec.ts`: la conexión, la hoja, la vista previa con sus tipos, la carga,
  el dataset en el editor, un cambio en la planilla y el refresco, una falla del proveedor y la
  tabla que queda, la llave que no vuelve y que no se escribió nada.
- `imagen/caso.mjs`: dentro de la imagen real, prueba y guarda la conexión, carga la hoja y la
  consulta (fuente simulada sin imports en `imagen/fuente-simulada.mjs`, que revisa quién emite el
  pedido, a quién va y que pida solo lectura, pero no la firma).

## Cambios de la revisión

Revisión propia (2026-11-21), en otra sesión y desde cero, con Fable 5.2 y esfuerzo
alto. Dos hallazgos graves, los dos de la fase, arreglados en el PR de revisión, cada uno con una
prueba que falla sin el arreglo. Los menores van a un issue.

1. **Un lote no tenía tope de peso (criterio "Límites").** `reader.ts` cortaba el lote solo por
   filas (`maxBatchRows`, 5.000 en una carga). Una celda de texto `1e999` son cinco caracteres en
   la hoja y, como decimal, mil cifras; la inferencia le pone ese tipo sola. Medido contra la
   fuente simulada: una hoja de 2.050 filas por 1.000 columnas pesa 16,4 MB (cabe en el tope de
   16 MiB de la respuesta) y salía en **un solo lote de 2.050 millones de caracteres, con 2 GB de
   memoria**. Cabe en una planilla de verdad (dos millones de celdas), y la arma quien pueda
   editar la hoja, sin administrar la conexión, si el proveedor entrega esa celda como texto (no
   se probó contra el de verdad). Aunque no lo hiciera: un número grande de verdad (hasta
   1,8e308) llega como número, se escribe `1e+308` y pesa 309 cifras como decimal, unas 40 veces
   lo leído. Es el caso de otro cambio, que el lector de archivos ya tenía resuelto y aquí no pasaba
   por ese lector. _Arreglo:_ el lote se
   cierra también al llegar a `MAX_BATCH_CHARS` (8 MiB) de valores convertidos; `convert()` ya
   decía cuánto pesa cada fila y se descartaba. _Prueba:_ "un lote se corta también por lo que
   pesan sus valores ya convertidos" (`connector.test.ts`); sin el arreglo da un lote de 40
   millones de caracteres donde el tope es 8 MiB más una fila.

2. **El conector dependía de otros dos conectores (criterio "Universal de verdad").** El PR
   importaba `@mixto/connector-files/cells` y `@mixto/connector-bigquery/credentials`, y para eso
   sumó una línea de `exports` al `package.json` de cada uno. Eso incumple el criterio (fuera de
   la carpeta solo cambia `pnpm-lock.yaml`, guía de conectores, sección 4) y deja tres cosas
   rotas: (a) quitar un conector ya no es borrar su carpeta (ADR 0081): en una copia, sin
   `packages/connector-bigquery` o sin `packages/connector-files`, `pnpm install` falla con
   `ERR_PNPM_WORKSPACE_PKG_NOT_FOUND`; (b) el conector siguiente que reuse algo (la tarea 22)
   tendría que volver a tocar otros conectores; (c) el `package.json` de un conector no es ruta
   sensible, y esas líneas deciden qué código de un conector carga otro. _Arreglo:_ un paquete
   compartido, `packages/source-kit` (`@mixto/source-kit`), que declara solo `@mixto/connectors`
   y no depende de ningún conector ni de la app. Se **movieron** ahí, con su historia y sin
   cambiar su lógica, `cells.ts` y su prueba (desde `connector-files`) y `credentials.ts` (desde
   `connector-bigquery`, ahora `service-account.ts`). Los topes que `cells.ts` leía de `csv.ts`
   (`Cell`, `MAX_CELL_CHARS`, `MAX_ROW_CELLS`, `MAX_ROW_CHARS`) y `MAX_BATCH_CHARS` (de
   `reader.ts`) pasaron a `limits.ts` con los mismos valores; `connector-files` los vuelve a
   exportar desde donde estaban, así que ninguna de sus pruebas cambió. Los tres conectores
   declaran el paquete, y se quitaron los dos `exports`. `packages/source-kit/src/` entró a las
   rutas sensibles: lo cargan los conectores igual que su `src/`, y lee una llave.
   _Prueba:_ `scripts/conectores-independientes.test.mjs` (corre en `pnpm test`): ningún conector
   declara un `@mixto/connector-*`, y en una copia del repo borra la carpeta de cada conector, de
   a uno, y `pnpm install` tiene que pasar con los demás. Sin el arreglo fallan las dos.

   **Por qué un paquete aparte y no subrutas de `@mixto/connectors`** (habría evitado un paquete
   nuevo y ya está en las rutas sensibles): el paquete del contrato lleva solo contrato. La
   inferencia de celdas y, sobre todo, la llave de una cuenta de servicio (la credencial de una
   familia de proveedores) son piezas de conectores, no lo que el equipo aprobó como contrato. Lo
   decidió el orquestador el 21-nov-2026.

   **Lo que queda fuera de este arreglo.** La regla 5 de `scripts/check-deps.mjs` (el código de
   un conector no sale a la red por su cuenta) vale para `@mixto/connectors` y `@mixto/connector-*`,
   no todavía para `@mixto/source-kit`; hoy el paquete no abre ninguna conexión. Ese archivo lo
   cambia otro cambio y la regla se suma en su revisión. La guía de conectores
   (`docs/connectors/guide.md`, también de otro cambio) todavía no nombra el paquete compartido.
   La prueba de la imagen: en la rama de la tarea, `scripts/imagen-afectada.mjs` todavía corre
   solo cuando cambia `packages/connector-*`, y el código movido ya no está ahí. En main la regla
   va al revés desde otro cambio (corre salvo que todo lo que cambió esté exento), y con ella un
   cambio en `packages/source-kit/src/` sí corre la imagen (comprobado con el guion de main). El
   hueco se cierra al juntar la rama con main, que es lo que prueba el control local. La prueba
   de la imagen se corrió con el paquete nuevo: 7 pasan, y el código compartido queda dentro del
   servidor armado aunque la app no declare el paquete.

**Lo que se miró y está bien.** La red, los topes y las esperas, con reproducciones propias
contra la fuente simulada y un servidor crudo; los secretos, los permisos y el contrato, leyendo
el código y corriendo las pruebas del constructor y la suite, sin una sonda nueva:

- **Red.** Un destino de metadatos en la dirección de la API o de la ficha se rechaza en el paso
  `resolve`; una redirección del proveedor a un destino interno no se sigue (`configuration`). La
  planilla, la hoja y el rango no arman otra dirección: la planilla tiene que ser un identificador
  o una dirección del proveedor, el rango calza con una forma fija, y el nombre de la hoja viaja
  siempre entre comillas y codificado (`..`, `/`, `?`, `#`, `%2e` llegan como texto del rango).
- **Topes y esperas.** Una respuesta que gotea sin fin se corta con el plazo de quien llama (clase
  `timeout`) o al cerrar la sesión, y no deja petición viva. Un tamaño declarado menor que lo que
  llega, o mayor, nunca da una tabla (`unavailable`). Sin tamaño declarado y más grande que el
  tope, corta en `limit_exceeded` sin leerla entera (el servidor alcanzó a mandar 20 MiB de 400).
  La puerta a la red no pide compresión, así que el tope cuenta los bytes que viajan.
- **Secretos, permisos, contrato.** Los mensajes son fijos; no hay ruta, pantalla ni documento
  nuevos; `packages/connectors/src/` no cambió. La suite da 16 pasan y 10 se saltan, cada una con
  una razón verdadera.
- **Lo que queda como menor: el bucle de eventos.** La inferencia recorre la hoja entera de una
  vez, sin soltar el hilo. Con la peor respuesta que cabe en 16 MiB (una fila de 1.000 columnas y
  5,6 millones de filas vacías) abrir la lectura bloqueó el proceso 5,9 segundos (medido); en ese
  tramo ni el plazo ni la cancelación cortan, y terminado el tramo sí. Una planilla de verdad no
  llega ahí (su tope de celdas da, a lo más, decenas de milisegundos): hace falta un proveedor
  que mienta, y la dirección del proveedor la fija quien administra la conexión y conoce la
  llave. Por eso es menor y no "se cuelga": está acotado por el tope de bytes y no lo alcanza
  quien solo edita una hoja. El arreglo es soltar el hilo cada tantas filas al inferir.
- **Agnosticismo.** El nombre del proveedor está solo en la carpeta del conector. La prueba de la
  app y el recorrido viven fuera de la carpeta, como los de la tarea 28: son archivos nuevos, no
  cambian ninguno, y usan la pantalla y las rutas genéricas.

**`write_check` quedó en `unknown` al entrar la tarea, y el equipo decidió advertir de verdad (22-nov-2026): ver el punto 8, más abajo.** Lo que decía la revisión: según la
documentación pública del proveedor, con el permiso de lectura de planillas no hay forma completa
de saber si la cuenta puede editar: el dato está en la API de archivos (`capabilities.canEdit`),
que no acepta ese permiso, y la API de planillas solo lo dice para los rangos protegidos. `unknown`
es lo que pide el punto 7 del ADR 0066 ("no se pudo averiguar"), y la pantalla lo dice ("No se
pudo comprobar si la credencial puede escribir"). El criterio de F1 pide advertir cuando la
credencial puede escribir: aquí la ficha que usa el producto no puede escribir nunca, pero la
llave sí podría pedir otra más ancha si la cuenta es editora. Saberlo exige pedir un segundo
permiso (el de leer los datos de los archivos) solo para la prueba de conexión. Queda para el equipo.

**Lo que no está demostrado hasta la comprobación con la planilla del equipo.** La fuente simulada
se comparó con la documentación pública del proveedor (la ruta y los parámetros de la lectura, las
dos opciones de valores y fechas, la notación A1, el cambio del pedido firmado, los permisos
aceptados) y calza en lo que el conector usa. No se puede comprobar sin el proveedor de verdad:

- Que un nombre de hoja con comilla simple se escriba doblando la comilla. La documentación solo
  muestra el nombre entre comillas, sin decir cómo se escapa una comilla de adentro; el simulador
  acepta lo que el conector manda.
- Que la hoja entera, pedida solo con su nombre entre comillas, sea la hoja y no un rango con
  nombre igual. La documentación dice que entre comillas es la hoja; no se probó.
- La forma exacta de las fechas con `FORMATTED_STRING` (depende del idioma de la planilla) y los
  estados de error (la documentación de errores nombra 400, 500 y 503; la de cuotas, 429; los 403
  y 404 del simulador salen de la forma general de la API). Una celda con error de fórmula llega
  como texto (`#DIV/0!`) y deja la columna como texto; no está simulado.
- Que una hoja grande responda dentro del plazo del proveedor (corta a los 180 segundos y
  recomienda respuestas de 2 MB): el conector lee hasta 16 MiB en una petición.

## Punto 8: la prueba de conexión advierte si la cuenta puede editar

Estado de esta sección: aceptada, revisada (dos hallazgos graves, arreglados: ver "Cambios de la
revisión del punto 8", al final). Decisión del equipo del 22-nov-2026 sobre el criterio
"Solo lectura" de F1: la prueba de conexión tiene que **advertir** cuando la credencial puede
escribir. Según la revisión del punto de arriba, con el permiso de leer planillas no hay forma
completa de saberlo: el dato está en la API de archivos del proveedor, que no acepta ese permiso.

### Qué se hace

- **Un segundo permiso, solo para la prueba de conexión.** `drive.metadata.readonly` (`FILES_SCOPE`):
  ver los datos de los archivos compartidos con la cuenta, no su contenido. Es de solo lectura y el
  más chico que entrega `capabilities.canEdit`. Va con **su propia ficha**: el pedido firmado se
  cambia dos veces, una por cada permiso, y las fichas no se mezclan. La que usan la carga, la
  vista previa y el refresco sigue pidiendo solo `spreadsheets.readonly`, y la prueba de conexión
  es el único camino que llega a la ficha del segundo permiso. El proveedor simulado rechaza con
  403 la ficha que no corresponde a cada API (la de planillas con la ficha de archivos y al revés),
  así que la separación no es solo una promesa del conector.
- **Qué mira.** `not_detected` es la revisión completa del ADR 0066, punto 7, no "la planilla de
  prueba no se edita". Primero la planilla de prueba, si la hay (`files.get` con
  `fields=capabilities/canEdit`: es lo que la persona eligió, y se revisa aunque la cuenta vea más
  archivos que el tope), y después **todas las planillas que la cuenta ve** (`files.list`, solo las
  de tipo planilla, por páginas, también las de unidades compartidas y las que están en la
  papelera, que siguen compartidas con la cuenta; esto último lo sumó la revisión):
  - alguna se puede editar: `detected`, y no se sigue preguntando;
  - se vieron todas y ninguna se edita: `not_detected`;
  - cualquier otra cosa: `unknown` con su motivo (abajo).
    Sirve también sin planilla de prueba. Una cuenta que no ve **ninguna** planilla da `unknown`
    (sin motivo), no `not_detected`: no se miró nada (igual que la bodega sin tablas).
    Por eso una cuenta lectora de la planilla de prueba que es editora de otra planilla sale como
    `detected`: es la cuenta la que puede escribir, y el producto no puede asegurar que no vaya a usar
    la otra.
- **Nada de lo que se ve sale.** La petición pide solo `capabilities/canEdit` (con
  `nextPageToken` e `incompleteSearch` en el listado): ni el nombre, ni el identificador, ni la
  dirección de ninguna planilla se piden, y menos se guardan. En el resultado, el registro, el
  historial y la auditoría solo sale `detected`, `not_detected` o `unknown` con su clase de error.
  Hay una prueba que busca el identificador y el nombre de las planillas en todo eso.
- **El tope y el plazo son de la conexión, no están fijos en el código.** Dos campos legibles y
  avanzados: `writeCheckMaxFiles` (cuántas planillas mira; por defecto 500, de 1 a 5.000) y
  `writeCheckMaxSeconds` (cuánto dura la revisión; por defecto 10, de 1 a 20: el máximo era 60 y
  lo bajó la revisión, para que quepa en el plazo de la prueba en la app). Los valores por
  defecto son constantes del manifiesto (`WRITE_CHECK_MAX_FILES`, `WRITE_CHECK_MAX_SECONDS`) y el
  contrato rechaza un valor fuera de su rango antes de llegar al conector. Más planillas que el tope
  sin ninguna editable es `unknown` (`limit_exceeded`), nunca `not_detected`. El plazo es de la
  revisión, aparte del de la prueba entera: si vence, `unknown` (`timeout`) y la prueba sigue.
  Cancelar la prueba, en cambio, sale cancelada, como en cualquier otro paso. Se hicieron campos
  (y no una opción de la fábrica, como el plazo de la bodega) porque la app crea la fábrica sin
  opciones, y así una instalación con muchas planillas lo ajusta sin tocar código. Costo: como todo
  campo legible, cambiarlos en una conexión guardada obliga a escribir de nuevo la llave (ADR 0024).

### Cuando no se averigua

`unknown`, `ok: true` y el paso `write_check` en `skipped` **con su motivo** (la clase de error y su
mensaje original en `error`). Pasa si el segundo permiso no se concede (`permission`; el cambio de la
ficha rechazado), si la API de archivos no está habilitada en el proyecto de la cuenta (403,
`permission`: es el caso realista de una cuenta de servicio), si no responde o responde mal
(`unavailable`, `timeout`), si pide esperar sin fin, si la dirección no se permite
(`configuration`), si la cuenta no ve ninguna planilla (sin motivo), si el dato de edición no es sí o no, si el proveedor no dice que la búsqueda fue
completa (dice que quedó incompleta, no lo dice o dice otra cosa) o si hay más planillas que el tope. En ningún caso se dice `not_detected` sin haber visto,
y ninguna de estas fallas tumba la prueba ni la conexión: se puede abrir y leer igual.

El motivo va en el `error` de un paso que no falló (`skipped`). La forma de `TestStepResult` lo
permite y la pantalla ya lo muestra, pero el comentario del contrato dice "por qué falló, cuando
falló". **Es una propuesta** y queda para la próxima ronda del contrato, que aprueba el equipo (ver
"Para las tareas que siguen").

### La dirección nueva: `driveUrl`

La API de archivos es otro servidor que el de planillas, así que la conexión suma un campo legible
y avanzado, `driveUrl` (vacío: la dirección pública). Como todo campo legible, cambiarla en una
conexión guardada obliga a escribir de nuevo la llave (ADR 0024, `mergeConfig`). Por ser una
dirección a la que viaja la credencial:

- Pasa por la puerta a la red (tarea 4) **antes de pedir la ficha**: una dirección que la instalación
  no permite (una red privada, los metadatos) no recibe nada, ni la ficha. Solo `https`, o `http` si
  la conexión permite direcciones sin cifrado; sin usuario, sin parámetros; una redirección no se
  sigue. Todo igual que la dirección de la API y la de la ficha, con la misma función.
- No va en `session.targets`: esos destinos se resuelven en el paso `resolve` y un servidor de
  archivos que no se alcanza no puede tumbar la prueba ni la carga. Se revisa solo al usarla.
- Una dirección mal escrita solo estropea la revisión (`unknown`), no la lectura.
- **Versión de lo guardado: sube a 2.** Los campos de la conexión cambiaron, así que la regla pide
  versión y conversión. La conversión de 1 a 2 no cambia nada (`{ 1: {} }`): `driveUrl` es opcional
  y sin valor usa la dirección pública. El arnés trae un ejemplo guardado de la versión 1 y la
  prueba lee lo guardado con la 1 y con la 2. La versión de lo guardado se anota también en el
  origen de las tablas cargadas desde ahora (`settingsVersion: 2`); las que ya estaban se
  convierten al leerse, como siempre.

### El texto del aviso

Sin tocar el contrato, el aviso es el texto genérico `connections.test.write.detected` de la app
(es y en), que **cambió** para que sea cierto para todos los conectores que hoy dicen `detected`:
"Esta credencial puede escribir en la fuente. Mixto Lab solo lee, pero la credencial es la única
garantía: usa una de solo lectura (crea otra o, si la fuente se comparte con la cuenta, compártela
solo como lectora)." Se revisó contra cada uno: Postgres (el rol puede escribir: crear otro de solo
lectura), la bodega (la cuenta puede escribir en una tabla: crear otra), la API consultable (el
servicio anuncia métodos que escriben: otra credencial de solo lectura) y la planilla en línea
(la cuenta es editora: compartirla solo como lectora). La ayuda del campo de la planilla de prueba,
que sí es del conector (es y en), dice que la prueba pide el segundo permiso y por qué. Un texto
propio de la planilla ("esta cuenta puede editar la planilla: compártela como lectora") necesitaría
un lugar en el contrato para un texto por conector; queda para la próxima ronda.

### Lo que esto supone, y qué pasa si falla

- Que, con `drive.metadata.readonly`, la API de archivos entregue `capabilities.canEdit` y deje
  listar con `corpora=allDrives`. Según su documentación pública es así; **no se comprobó contra
  una planilla de verdad** (el simulador se escribió de esa documentación). Si no fuera así, la
  respuesta no trae el dato, y eso es `unknown`, nunca `not_detected`.
- Que lo que la API lista esté al día: una planilla que se compartió como editora hace segundos
  podría no aparecer todavía. Es la salvedad de siempre del ADR 0066: `not_detected` es una
  revisión completa, no una garantía.
- Que el proveedor no limite la lista en silencio. Solo `incompleteSearch: false` cuenta como una
  lista completa; sin el dato, o con cualquier otro valor, es `unknown`. Si la API de verdad no
  mandara el dato cuando la búsqueda fue completa, la prueba diría siempre `unknown` de una cuenta
  lectora (nunca `not_detected` de más): se ve en la comprobación.
- Que la lista traiga todo lo que la cuenta puede editar. No está comprobado para una planilla que
  la cuenta solo alcanza **por un enlace** ("cualquiera con el enlace puede editar") o **por un
  grupo**: según la documentación, una compartida por enlace no aparece en la lista hasta que la
  cuenta la abre. La planilla de prueba sí se pregunta una por una, así que esa se ve; otra que se
  cargue después como recurso, no. Si falla, la prueba dice `not_detected` de una cuenta que podría
  editar esa planilla; el producto no escribe igual, porque la ficha de la carga no lo permite. Lo
  anotó la revisión y va a la comprobación.
- Que `capabilities.canEdit` diga la verdad de una planilla en la papelera. La revisión la mira
  (antes se dejaba fuera); si el proveedor la marcara editable sin serlo, el costo es un aviso de
  más, nunca uno de menos.
- No se pierde ni se corrompe nada: la revisión solo lee, y si falla la conexión sigue como estaba.

### Qué tiene que hacer el equipo en la comprobación con la planilla de verdad

1. En la consola del proyecto de la cuenta de servicio, **habilitar la API de archivos** (Google
   Drive API). Si no, la prueba da `unknown` con `permission`, y es el caso que se espera ver.
2. Con una planilla compartida **solo como lectora** con la cuenta de servicio: crear la conexión
   con la llave y esa planilla como "Planilla con que probar", y probar. Debe salir "No se encontró
   ningún permiso de escritura para esta credencial" (`not_detected`).
3. Cambiar el permiso de esa planilla a **editora** (o compartir otra como editora) y probar de
   nuevo: debe salir "Esta credencial puede escribir en la fuente…" con el consejo de compartirla
   solo como lectora (`detected`).
4. Quitar a la cuenta de la lista de planillas, o dejar la API de archivos sin habilitar: debe salir
   "No se pudo comprobar si la credencial puede escribir" con el motivo, y la conexión debe poder
   cargar igual.
5. Mirar que en la lista de la cuenta de servicio no haya muchas planillas ajenas: la revisión mira
   hasta 500 y, si hay más sin ninguna editable, dice `unknown`.
6. De paso, dejar en un registro qué devolvió `files.list` con `corpora=allDrives` y
   `supportsAllDrives=true` (solo si trae `capabilities.canEdit` e `incompleteSearch`, sin
   nombres), porque es lo que más depende de la API de verdad.
7. (De la revisión.) Compartir una planilla como editora **por enlace** y otra **con un grupo** al
   que pertenezca la cuenta, sin abrirlas, y probar: anotar si sale `detected`. Y mandar a la
   papelera una planilla compartida como editora: debe seguir saliendo `detected`.

### Para las tareas que siguen

- **Contrato (próxima ronda, lo aprueba el equipo).** Dos cosas que este arreglo no pudo hacer sin
  tocarlo: un lugar para el motivo de un `unknown` (hoy va en el `error` de un paso `skipped`,
  contra el comentario de `TestStepResult.error`), y un texto de la advertencia por conector (hoy
  es el genérico de la app).
- **Otro proveedor.** `checkWrite` es parte de `ProviderSession`: un adaptador nuevo lo implementa
  con lo suyo (devuelve `detected` o `not_detected`, o lanza un `SourceError`) y el conector sigue
  igual. Un proveedor que no pueda saberlo lanza `configuration` o `unavailable`.
- **El plazo de la app.** La prueba de conexión tiene su propio plazo (`CONNECTION_TEST_TIMEOUT_MS`,
  30 s). Los pasos de antes más los 10 s de la revisión caben, pero si una fuente lenta los gasta
  casi todos, el plazo de la app corta la prueba entera (`timeout`) en vez de dejar la revisión en
  `unknown`: no se pierde ni se corrompe nada, es el mismo corte de cualquier otro paso. El máximo
  del campo (20 s, `WRITE_CHECK_SECONDS_CEILING`) deja un tercio de ese plazo para los pasos de
  antes, y una prueba de la app lo compara con `CONNECTION_TEST_TIMEOUT_MS`: quien cambie uno de los
  dos números la ve en rojo. **Para la próxima ronda del contrato:** que el contexto de la prueba
  lleve su plazo, y el conector acote la revisión con lo que queda en vez de con un número propio.
- **El arnés.** Entrega una cuenta editora (`writer`) y una que lee la planilla de la suite y
  edita otra (`partialWriter`): la suite comprueba que la prueba nunca diga `not_detected` de ellas.

### Cambios de la revisión del punto 8

Revisión propia, el 2026-11-22, en otra sesión y desde cero, con Fable 5.2 y
esfuerzo alto. Salió con dos hallazgos graves, arreglados aquí, cada uno con una prueba que falla
sin su arreglo.

**Grave 1 (de la fase): el plazo de la revisión no cubría la pregunta por el nombre del servidor de
archivos.**

- **Qué pasaba.** Antes de pedir la ficha del segundo permiso, el adaptador pasa `driveUrl` por la
  puerta a la red (`network.endpoint`). Esa llamada no recibe la señal, y se esperaba tal cual: ni
  el plazo de la revisión (`writeCheckMaxSeconds`) ni la cancelación la cortaban. Con un nombre que
  no se resuelve, lo que cortaba era el plazo de la puerta (30 s), que es el mismo de la prueba de
  conexión en la app: la prueba entera fallaba con "tardó demasiado" y la conexión quedaba marcada
  como probada con falla, aunque conectar, presentarse y leer hubieran pasado. La condición dice que, si el proveedor no responde, la prueba dice `unknown` y la conexión se usa igual.
  Es el mismo grave de la bodega en el ADR 0066 ("la revisión no tenía tiempo propio"), por otro
  camino.
- **Reproducido.** En el conector, con la puerta de verdad y un resolvedor que no contesta: la
  prueba no vuelve (ni con `writeCheckMaxSeconds: 1`, ni al cancelar). En la app, con un plazo de
  prueba de 3 s: `testConnection` lanza `timeout` y deja `lastTestOk` en falso.
- **El arreglo.** La espera de `network.endpoint` no pasa del plazo de la revisión ni de la
  cancelación (`untilAborted`, la misma espera que ya usaba el paso `resolve`, ahora en `http.ts`
  para los dos). De paso, esa espera ya no deja un rechazo sin atender si la señal venía cortada.
  Lo que supone: la pregunta por el nombre sigue viva hasta el plazo de la puerta, sin que nadie la
  espere; no guarda nada y lo que entregue se descarta. Cortarla de verdad pide que
  `ConnectorNetwork.endpoint` reciba la señal, que es cambiar el contrato.
- **Las pruebas.** `connector.test.ts`, "el nombre del servidor de archivos no se resuelve nunca":
  sale `unknown` con `timeout` y el informe entero, y quien cancela recibe su motivo. La
  cancelación se dispara cuando el resolvedor recibe la pregunta, no con un reloj.

**Grave 2 (de la fase): `not_detected` sin mirar las planillas de la papelera.**

- **Qué pasaba.** La lista se pedía con `trashed=false`. Una planilla en la papelera sigue
  compartida con la cuenta hasta que se borra del todo, y la lista la entrega si no se la excluye.
  Una cuenta lectora de una planilla y editora de otra que está en la papelera salía
  `not_detected`: se decía "no se encontró ningún permiso de escritura" sin haber mirado todo lo
  que la fuente deja mirar (ADR 0066, punto 7, y lo que decidió el orquestador para este arreglo:
  `not_detected` es una revisión completa de lo que la cuenta ve).
- **El arreglo.** La búsqueda ya no excluye la papelera. El proveedor simulado aprendió lo mismo
  que la interfaz pública: sin `trashed` en la búsqueda trae también lo de la papelera, y con
  `trashed=false` lo deja fuera.
- **La prueba.** `connector.test.ts`, "una planilla que la cuenta edita y está en la papelera
  también cuenta". Sin el arreglo da `not_detected`.
- **Lo que supone.** Que una cuenta editora puede escribir en una planilla que está en la papelera
  (no se comprobó contra el proveedor de verdad). Si no pudiera, el aviso sobra, y sobrar es el lado
  seguro. Va a la comprobación.

**Lo que se corrió y no dio falla.** Una redirección desde la API de archivos (301, 302, 303, 307 y
308 hacia otro servidor: no recibe ninguna petición y sale `unknown`); un cuerpo que se queda a la
mitad sin cortar (lo corta el plazo de la revisión); cambiar solo `driveUrl` en una conexión
guardada sin escribir la llave (se rechaza); una conexión guardada con la versión 1 y sin los
campos nuevos (se prueba, carga y refresca); y las mutaciones del adaptador (sin tope, sin
`incompleteSearch`, aceptar un dato de edición que falta, la ficha equivocada, sin la puerta a la
red, solo la primera página, sin el plazo): cada una da rojo.

**Menores, sin arreglar aquí** (van a un issue; dos se arreglaron después, abajo): ninguna prueba
vigila los parámetros de unidades compartidas ni una redirección de la API de
archivos; la prueba de cancelar usa un reloj de 150 ms y la de "no responde" mide el tiempo; el
motivo de un paso omitido se ve en rojo; y este ADR decía `configuration` donde la cuenta sin
planillas no da motivo (corregido arriba).

**Dos menores que se sumaron después de la revisión** (pedido del orquestador, el mismo día, antes
del control), cada uno con una prueba que falla sin el cambio:

- **El plazo máximo del campo cabía mal en el de la prueba.** `writeCheckMaxSeconds` aceptaba hasta
  60 s y la prueba de conexión de la app se corta a los 30 (`CONNECTION_TEST_TIMEOUT_MS`). Con 30 o
  más y la API de archivos sin responder, la prueba entera fallaba por plazo y la conexión quedaba
  marcada con falla, en vez de decir `unknown` (reproducido a escala: 3 s de revisión contra 1,5 s
  de prueba). El máximo baja a 20 s (`WRITE_CHECK_SECONDS_CEILING`). El plazo de la app no se
  configura (es una constante de `connections.ts`; `testTimeoutMs` es solo para pruebas) y el
  conector no puede leerlo sin que vaya en el contrato, así que el número queda escrito en el
  manifiesto y lo ata una prueba de la app (`resource-load-spreadsheet.test.ts`): el máximo del
  campo no pasa de dos tercios del plazo de la prueba. Lo que supone: que resolver, conectar,
  presentarse y leer quepan en el tercio que queda; si no, corta el plazo de la app, sin perder
  nada. No había conexiones guardadas con más de 20: el campo todavía no está en main.
- **`incompleteSearch` falla cerrado.** Antes solo `true` contaba como incompleta, y una respuesta
  sin el dato se tomaba como completa. Ahora solo `false` cuenta como completa: sin el dato, o con
  cualquier otro valor, es `unknown` (`unavailable`), nunca `not_detected`. Es la misma regla que ya
  valía para el dato de edición. Pruebas en `connector.test.ts` (sin el dato, con un texto y vacío);
  las pruebas del dato de edición y de la página siguiente llevan ahora `incompleteSearch: false`
  para seguir vigilando lo suyo. Queda como estaba que una lista incompleta con una planilla
  editable dé `unknown` y no `detected`: mirar primero las planillas y después si la lista está
  entera daría el aviso también en ese caso, y va con los menores.
