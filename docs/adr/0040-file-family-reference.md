# 0040. Referencia de la familia archivos, con pantalla de carga

Fecha: 2026-11-18. Estado: propuesta del constructor, revisada (ver "Cambios de la revisión", al
final). **La ampliación del ADR 0032 la aprobó el equipo el 18-nov-2026** (ver "Acceso a datos" y "Para
el equipo"). Queda por decidir el resto de "Para el equipo". Tarea 17 de F1. Lo marcado como propuesta no
estaba pedido.

> **Nota (ADR 0064).** La ampliación ya no rige: el equipo eligió después la alternativa.
> Cada conexión de archivos tiene su esquema y su rol en el almacén, su acceso se mide sola y
> `connectionsSharingData` ya no existe. Lo que este ADR dice sobre "una conexión de archivos ve
> las demás" vale para el formato anterior.

Lo pedido: la implementación de referencia de la familia archivos, con su pantalla de carga: subir
un archivo, ver el avance, elegir encabezados y tipos si corresponde y ver errores claros, en es y
en, usable en un teléfono. Queda terminada cuando un archivo de un millón de filas se carga y se
consulta con SQL, con prueba, y cuando la suite de conformidad pasa por comando. Se construye
encima del almacén de materialización (ADR 0033) sin cambiar su contrato.

## Decisión

### Un conector que solo lee, y una app que lo orquesta

`@mixto/connector-files` (`packages/connector-files`, id `files`) es de la familia `tabular`. No
sale a la red, no guarda nada y no ve la base: recibe el contenido en cada lectura (`upload`, del
contrato) y entrega las filas por lotes, con el tipo de cada columna. Se anota en un solo lugar de
la app (`server/connectors.ts`).

| Parte       | Valor                                                                         |
| ----------- | ----------------------------------------------------------------------------- |
| Conexión    | Sin campos: no hay servidor ni credencial. El formulario trae solo el nombre. |
| Recurso     | `delimiter`, `header`, `encoding`, `decimalSeparator`, `nullText`             |
| Subida      | `csv`, `tsv`, `txt`                                                           |
| Capacidades | `streaming`, `cancel`                                                         |
| Requisitos  | Ninguno                                                                       |
| No declara  | `catalog`: las tablas que quedan cargadas las lleva la app, no el conector    |

Quién hace qué:

- **El conector** lee el CSV a medida que llega (sin tener el archivo entero en memoria), averigua
  los tipos y convierte cada valor a la forma única de su tipo.
- **La app** (`server/files.ts`) guarda el archivo, lo carga con `materialize` (ADR 0033) y lleva
  la cuenta. Nada de esto vive en el conector.
- **El motor** consulta la tabla cargada. `runQuery` abre `store.openSession` cuando la conexión
  es de la familia `tabular`, y pasa `store.dialect` y `store.capabilities` a `executeQuery`. Lo
  demás de los nueve pasos queda igual: límites, filtro de solo lectura, decisión de acceso.

### Subir por trozos

Un archivo se sube en trozos de 4 MB, cada uno en su petición (`PUT .../parts/<n>`). Así:

- el avance de la subida es real, byte por byte;
- una petición nunca es grande, y funciona donde una plataforma limita el cuerpo;
- ni el navegador ni el servidor tienen el archivo entero en memoria al subir;
- el almacén de archivos de la instalación (disco o S3, ADR 0012) se usa tal cual, sin tocar su
  contrato.

El orden: `POST .../files` anuncia nombre y tamaño y responde cuántos trozos son; cada trozo tiene
que pesar exactamente lo que toca (así se sabe que no falta nada); `POST .../complete` comprueba
que estén todos, calcula la huella (`sha256`) y deja el archivo listo. Los trozos viven en
`uploads/<espacio>/<subida>/part-000000.bin` y la cuenta en la tabla `file_upload` (migración
0023).

El archivo se conserva mientras exista la tabla que alimentó: así se puede cargar de nuevo con
otras opciones sin subirlo otra vez. Un archivo que no se terminó de subir o no se cargó se borra
a las 24 horas, al subir otro a la misma conexión (la limpieza programada llega con la tarea 19).

### Los tipos se miran en todo el archivo, y la persona los confirma

La vista previa (`POST .../preview`) pide al conector las primeras 20 filas, y para saber el tipo
de cada columna el conector recorre **todo** el archivo, no una muestra: un valor que aparece en
la fila un millón no puede romper la carga después. Un millón de filas de cinco columnas tarda
0,6 segundos.

Lo que se infiere, solo si todos los valores de la columna lo cumplen: `boolean` (`true` o
`false`), `integer` (hasta 18 dígitos, sin ceros a la izquierda), `decimal`, `date`
(`AAAA-MM-DD`), `datetime` (con zona o sin ella, no mezcladas) y `time`; todo lo demás es `text`.
Un código como `007` queda como texto, y un entero de 25 dígitos como decimal: nada se pierde.
`float`, `json` y `binary` no se infieren: los elige una persona.

Un número bien escrito que no cabe como decimal (más de mil cifras, o un exponente que las daría)
queda como texto.

La vista previa es una muestra: un texto de más de 500 caracteres llega recortado, con puntos
suspensivos. Al cargar no se recorta nada.

La persona ve el tipo de cada columna y puede cambiarlo. Al cargar, la pantalla manda el tipo de
**todas** las columnas en `typeOverrides`: el conector ya no infiere nada, recorre el archivo una
sola vez, y se carga exactamente lo que se vio. Si un valor no cabe en su tipo, la carga falla con
la fila y la columna (`row 3, column "monto" cannot be read as integer`, nunca el valor) y la
persona elige otro tipo.

Los valores vacíos: sin comillas y vacío es `null`; entre comillas y vacío (`""`) es un texto
vacío en `text` y `binary`, y `null` en los demás. Un texto que la persona elige (`NA`, `-`) se
lee como vacío en cualquier tipo.

### Nombres

- **Las columnas** se limpian en el conector para que el almacén las acepte: sin caracteres de
  control, sin espacios en los bordes, a lo más 63 bytes sin partir un carácter, y los vacíos y
  repetidos reciben un nombre propio (`column_3`, `ventas_2`). Sin encabezado, se llaman
  `column_1`, `column_2`. Lo que el almacén no admite por ser de la base (`xmin`, `ctid`...) falla
  al cargar con `invalid_columns` y no deja una tabla vacía a la vista.
- **La tabla** se escribe sin comillas: minúsculas, dígitos y guion bajo, sin empezar con un
  número ni con `pg_`, y sin ser una palabra que SQL reserva (`order` daría un error y `user`
  devolvería otra cosa sin avisar). Se propone a partir del nombre del archivo
  (`Ventas de mayo.csv` → `ventas_de_mayo`, `user.csv` → `t_user`). Cada espacio tiene sus
  nombres: otra conexión no puede tomar uno ajeno (`table_taken`).

### Cargar, con su avance

`POST .../load` responde con una línea de JSON por avance (`application/x-ndjson`): `progress`
(fase, bytes leídos del archivo, filas cargadas), y al final `done` con la tabla o `error` con la
clase y el detalle de la fuente. No guarda nada entre peticiones, así que sirve igual con varias
instancias o en serverless. Lo que falla antes de empezar (permiso, nombre, archivo) sale como
cualquier otra ruta, con su código; lo que falla después, como la última línea.

Si quien pide corta la petición, la carga se cancela y la tabla anterior queda como estaba. Una
primera carga que falla no deja una tabla vacía a la vista: el error ya le llegó a quien cargó.
Una carga que falla sobre una tabla con datos los deja, con su error.

### Acceso a datos: una conexión de archivos ve las demás

> Ya no es así desde el ADR 0064: cada conexión ve solo sus tablas y se mide sola.

Una sesión sobre el almacén ve **todas** las tablas del espacio, no solo las de una conexión. Con
el acceso por conexión del ADR 0032, quien ve toda una conexión de archivos sin políticas habría
leído, con SQL libre o con un dataset que publica, la tabla de otra conexión de archivos que sí
las tiene. Se probó: pasaba.

Ahora `connectionAccess` (en `server/data-access.ts`) mide una conexión cuyo conector no es de la
familia `sql` (hoy, las de archivos) contra los datasets de todas las conexiones de ese tipo del
espacio, no solo contra los suyos.
Lo decide la familia del conector y no si hoy tiene tablas: una conexión recién creada también
llega a las demás. Sirve igual para el SQL libre, publicar, mover y borrar, que usan la misma
función. La vista previa de un archivo también lo pide (`assertFullConnectionAccess`): muestra filas,
y administrar conexiones no exime de una política. Cargar un archivo lo pide igual (de la
revisión): un archivo guardado es una copia de las filas de su tabla, y quien lo cargara encima
de otra tabla lo leería por un dataset abierto. Una conexión de la familia `sql` se sigue
midiendo por sí sola. **Esto amplía un contrato que
aprobó el equipo** (ADR 0032): la ampliación la aprobó él mismo el 18-nov-2026 (todas las
conexiones de archivos de un espacio cuentan como una sola para el acceso, y la carga exige ver
todo); el ADR 0032 la anota en "Ampliación aprobada: archivos (tarea 17)".

### La suite de conformidad: sin credencial ni red

La suite exigía una credencial equivocada (`wrongCredential`) y un servidor al que no se llega
(`unreachable`). Un conector de archivos no tiene ninguna de las dos. Ahora la fuente de prueba
puede omitirlas, pero solo si el conector no tiene campos secretos (`wrong_credential`) o no
declara `outbound_network` (`unreachable`); si no, la comprobación falla. Con ella el conector de
archivos pasa 9 comprobaciones y salta 13, cada una con su motivo. Va al ADR 0023 como un cambio
de la suite, sin tocar el contrato del conector.

### Borrar una conexión

`deleteConnection` comprueba primero que ningún dataset la usa y que ninguna tabla se está
cargando; solo entonces quita sus tablas del almacén y los trozos de sus archivos, y al final
borra la conexión. Si algo lo impide, no se quita nada.

## Propuestas (no estaban pedidas)

- Subir por trozos en vez de una sola petición.
- Mirar todo el archivo para inferir tipos, y mandar los tipos confirmados al cargar.
- La respuesta de la carga como líneas de avance.
- Las opciones de lectura `decimalSeparator` (coma decimal) y `nullText`, y la codificación
  `windows-1252`.
- Ampliar el acceso a datos a las conexiones que comparten el almacén.
- Hacer opcionales `wrongCredential` y `unreachable` en la suite, con las dos condiciones.
- Los topes `UPLOAD_MAX_MB` (200) y `MATERIALIZATION_MAX_ROWS` (5.000.000) en la configuración.
- El documento `file-load` (con su versión de esquema): cómo se leyó cada archivo la última vez,
  para cargar de nuevo con lo mismo.

## Lo que cuesta

- **Excel no entra.** El plan lo nombra ("CSV y Excel"), pero leer un `.xlsx` pide abrir un zip,
  leer XML grande y decidir qué es una fecha según el formato de la celda: o una dependencia nueva
  o un lector propio, y esa decisión es del equipo. `upload.extensions` lista solo lo que se lee de
  verdad (`csv`, `tsv`, `txt`).
- **Las fechas son ISO.** `31/12/2031` queda como texto. Un orden día-mes-año como opción del
  recurso cabe sin tocar el contrato.
- **Sin cifrado propio del archivo.** Los trozos quedan en el almacén de archivos de la
  instalación como cualquier otro archivo (el cifrado en reposo es el de ese almacén).
- **Las celdas se guardan tal como vienen.** Una que empiece con `=` o `+` no se toca; quien
  exporte a una planilla (F4) tiene que escaparlas.
- **Un trozo y un lote en memoria a la vez**, no el archivo. Pero el almacén de archivos entrega
  cada trozo entero (`get`): 4 MB por lectura. Un lote son 5.000 filas o 8 MB de texto, lo que
  llegue primero, y una fila trae a lo más 1.000 valores (el ancho de la tabla más ancha).
  Desde otro cambio los 8 MB se miden dos veces, con el valor ya convertido y con el texto del
  archivo, y una fila tampoco pasa de 8 MB
  ([ADR 0055](0055-batches-bounded-by-the-converted-value.md)).
- **La vista previa lee el archivo entero** para inferir. Con 200 MB son unos 3 segundos; con un
  archivo más grande, más. Se hace en cada "Actualizar la vista previa".
- **Una subida que se cortó** deja sus trozos hasta las 24 horas.
- **Un trozo que llega justo mientras la subida se cierra** puede quedar guardado sin entrar en
  la huella, y uno que llega justo mientras se descarta queda sin dueña en el almacén de
  archivos. Sale de leer el código (el estado se mira sin tomar la fila); no se provocó con una
  prueba. Solo lo puede hacer quien administra la conexión, con dos pedidos a la vez. Se arregla
  tomando la fila de la subida mientras se guarda el trozo; va con la limpieza de la tarea 19.
- **Sin tope de subidas por conexión ni por persona** (tarea 24): cada una pesa a lo más
  `UPLOAD_MAX_MB`, pero se pueden anunciar muchas.
- **En la vista previa, el error no trae el detalle de la fuente** (qué probar); en la carga, sí.
- **El error de la fuente va en inglés** (`row 3, column "monto"…`): el contrato dice que el
  mensaje original es de la fuente. La pantalla lo muestra a quien administra la conexión, bajo un
  texto en su idioma que dice qué clase de error es.
- **La tabla propia del almacén** hereda lo de la 16: los nombres y los tamaños de las tablas del
  espacio se ven desde el catálogo de la base, los datos no.

## Para las tareas que siguen

- **22 (archivo remoto) y 23 (planilla en línea):** sacar las filas con su conector y llamar a
  `materialize` igual que `loadUpload`. Si leen de afuera, el conector lleva `outbound_network` y
  pide la red a `context.network`. La pantalla de carga sale del manifiesto: si el conector no
  declara `resource.upload`, hace falta otra (elegir la carpeta o la hoja).
- **19 (retención):** limpiar las subidas viejas por la cola en vez de al subir otra, y el mensaje
  de error de `materialization` guarda el de la fuente (que nombra fila y columna, no valores;
  desde la revisión, tampoco cuando es la base la que rechaza el valor).
- **11 (cola):** una carga de varios minutos hoy es una petición larga con su avance. Con la cola,
  la respuesta sería el número de la carga y el avance se leería de ella.
- **24 (límites):** tope de tablas y de bytes por espacio en el almacén; y de archivos subidos por
  persona.
- **F4 (refresco programado):** el archivo y sus opciones (`file_upload.load`) ya están guardados.
  Un archivo nuevo es otra subida a la misma tabla. Desde la revisión de la tarea 28 (ADR 0091,
  "Cambios de la revisión", punto 4) cargar sobre una tabla que ya existe pide decirlo: la carga
  manda el id de la tabla que reemplaza (`replaces`); sin él, y con el nombre de una tabla ya
  cargada, responde `conflict` con motivo `table_exists` y la pantalla ofrece reemplazarla o
  elegir otro nombre.

## Cómo se prueba

- **La condición de terminada** (`apps/web/src/server/files-million.test.ts`): un CSV inventado
  de un millón de filas y cinco columnas (43,4 MB) se sube por trozos, se mira, se carga al
  almacén con su rol aislado y se consulta con el motor: contar, agrupar con suma por región,
  filtrar por fecha, una fila por id, y el tope de filas de la instalación. Las cuentas se
  comparan con lo calculado por fuera; los tiempos se imprimen. Lo mismo, por HTTP contra la app
  construida, en `e2e/archivos.spec.ts`.
- **La suite de conformidad por comando:**
  `pnpm conformance packages/connector-files/src/testing/harness.ts#filesHarness`, también en el
  CI.
- **El conector** (`packages/connector-files`, 47 pruebas): el lector de CSV cortado en cualquier
  parte, el separador, los tipos de cada caso, los nombres, las codificaciones, los valores que no
  caben, los límites, cancelar, la velocidad y los archivos armados para hacer daño (millones de
  columnas, filas enormes, números que no caben).
- **El servicio** (`files.test.ts`, 31 pruebas, con la base y el almacén de verdad): subir,
  rechazos, permisos, otra conexión u otro espacio, cargas que fallan, reemplazar, cancelar,
  quitar, borrar la conexión, los nombres de tabla, y la respuesta con avance.
- **El acceso** (`files-access.test.ts`, 9 pruebas): una persona que ve el norte no lee la tabla
  protegida por la conexión de al lado, ni publica una consulta que la lea, ni trae una ya
  publicada desde otra conexión, ni borra un dataset de archivos, ni mira ni carga el archivo
  que alimenta la tabla. Sin cada cambio, falla.
- **La pantalla** (`e2e/archivos.spec.ts`): subir, revisar, corregir un tipo, cargar, consultar
  desde el editor, cargar de nuevo, quitar; el avance y la cancelación de la subida y de la carga;
  y un teléfono de 375 px sin desplazamiento horizontal en ningún estado.

## Para el equipo

1. **Excel.** ¿Un lector propio de `.xlsx` (sin dependencia) o una librería? Mientras tanto la
   referencia lee CSV, TSV y TXT.
2. **Acceso a datos entre conexiones de archivos** (amplía el ADR 0032). **Aprobada por el equipo el
   18-nov-2026.** La propuesta de arriba
   las trata como un solo conjunto, también para la vista previa y, desde la revisión, para
   cargar. La salida si no sirve es un esquema y un rol por conexión dentro del mismo almacén,
   que cambia el contrato de la 16. En llano, con lo que cuesta cada camino y la recomendación
   de la revisión: "Cambios de la revisión", al final.
3. **Los topes** `UPLOAD_MAX_MB` (200) y `MATERIALIZATION_MAX_ROWS` (5.000.000) por defecto.
4. **Un cambio a la suite de conformidad** (tarea 2, N4): la credencial equivocada y el servidor
   caído pueden omitirse, con dos condiciones. No toca el contrato del conector.
5. **La regla de "una sola puerta"** (`connection-boundary.test.ts`) ahora deja que
   `server/files.ts` llame a `session.read` (leer el archivo subido) y a `openConnectionSession`.
   La prueba comprueba además que los dos lugares que abren un archivo, la vista previa y la
   carga, pidan antes ver todo el almacén.
6. **`apps/web/.env.example`** no trae los dos topes nuevos: esta sesión no tiene permiso para
   editarlo. Están en `deploy/` y en `docs/installation.md`.

## Cambios de la revisión (2026-11-18)

Otra sesión revisó la tarea desde cero, tratando de romperla: leer filas protegidas por algún
camino del almacén, subir archivos armados para tumbar el proceso, y quitar cada defensa para
ver si alguna prueba lo notaba. Cada arreglo tiene su prueba, escrita antes y vista fallar.

### Lo que resistió

- Con SQL libre, publicando, moviendo o borrando un dataset, una persona con alcance limitado
  no llega a una tabla protegida de otra conexión de archivos ni de la suya. Probado con una
  persona que administra conexiones y ve solo el norte: cada intento se rechaza, y quitando la
  ampliación fallan cuatro pruebas. Mover no tenía prueba sobre archivos: la revisión la sumó
  (publicar en una conexión de SQL una consulta que lee la tabla protegida y mudarla después a
  una de archivos).
- Los trucos dentro de la consulta (esquemas, comillas, mayúsculas, vistas del catálogo,
  `search_path`, nombres adivinados) no se probaron uno por uno, y no hace falta: se leyó el
  código y todos los que deciden por conexión llaman a `connectionAccess` (el motor, publicar,
  mover, borrar, la vista previa y la carga). A quien no ve todo se le rechaza antes de que su
  texto llegue al almacén, y a quien sí ve todo le corre entero, como en cualquier conexión.
- Un trozo no se usa en otra subida, otra conexión ni otro espacio. Los nombres de archivo no
  llegan a ninguna ruta, y los de tabla y de columna no llegan sin comillas a ninguna sentencia.
- La condición: la prueba del millón sube por trozos, mira, carga con el rol aislado y consulta
  por el motor; las cuentas se calculan por fuera de la base, y sin base de pruebas falla en vez
  de saltarse.
- El cambio a la suite: los otros tres conectores siguen pasando `wrong_credential` y
  `unreachable` por comando (no se saltan), y quitar cualquiera de las dos condiciones hace
  fallar una prueba.
- La caché (tarea 10) no está en main: no aplica todavía. Cuando entre, la regla del ADR 0032
  (la decisión va en la llave, y el SQL libre pregunta antes de buscar) vale igual sobre el
  almacén. La tarea 10 ya la integró: la llave de las conexiones de archivos
  suma lo que hay cargado en el espacio (ADR 0041, "Integración con las tareas 11 y 17").

### Graves, arreglados

- **Cargar no pedía ver todo el almacén.** Quien administra conexiones pero ve solo el norte
  tomaba el archivo guardado de la tabla protegida (su número sale en la lista de tablas) y lo
  cargaba encima de otra tabla de la misma conexión que un dataset abierto deja leer: leyó las
  tres filas, las del sur también. Además podía tantear valores sin cargar nada: con la región
  como entero y "norte" como texto vacío, el error dice la primera fila que no es del norte.
  Ahora cargar exige lo mismo que la vista previa, antes de abrir el archivo, y la prueba de una
  sola puerta revisa los dos lugares.
- **Una fila no tenía tope de ancho.** Una línea de 30 MB de puros separadores llevó el proceso
  a 2,4 GB de memoria y lo tuvo diez segundos sin atender a nadie, y terminó con un error sin
  clase. Un archivo de menos de 1 MB (un encabezado de 200.000 columnas y 2.000 filas) lo tuvo
  25 minutos ocupado en la vista previa. Ahora una fila trae a lo más 1.000 valores: lo demás es
  un error de `configuration` que dice que se revise el separador, y sale apenas se pasa el tope.

### Menores, arreglados

- **Con filas muy largas, un lote era el archivo entero**: con 200 MB de filas de 40 KB, 276 MB
  de memoria de una vez. Los lotes se cortan también a los 8 MB.
- **Un número que no cabe como decimal se infería decimal** y la vista previa fallaba sin dejar
  elegir otro tipo. Queda como texto.
- **El detalle del error repetía el valor que la base no aceptó** (un entero de más de 64 bits
  con el tipo `integer` elegido a mano): `value "999…" is out of range`. Ese detalle se guarda en
  la cuenta de la tabla. Se arregló en el almacén (código de la tarea 16): ahora dice la clase de
  la falla por su código, sin el mensaje de la base.
- **El nombre de tabla propuesto podía no servir** (un archivo de nombre largo que empieza con un
  número daba 65 caracteres), y **una palabra reservada se aceptaba como tabla**: `order` no se
  podía consultar sin comillas y `select * from user` devolvía el nombre del rol de la base, no
  la tabla. Ahora la propuesta lleva `t_` y la palabra se rechaza con su mensaje. Una prueba
  compara la lista con las que reserva la base del almacén.
- **La vista previa mandaba los valores enteros**: veinte filas de valores de un mega eran
  decenas de megas. Se recortan a 500 caracteres.
- **La pantalla**: quien administra la conexión pero no ve todas las filas leía "no tienes
  permiso para administrar esta conexión"; ahora lee por qué no puede mirar ni cargar. El campo
  del nombre de tabla no quedaba marcado como inválido para un lector de pantalla. El campo de
  archivo, que no se ve, recibía el foco del teclado antes que el botón.
- **Seis defensas no tenían prueba que las cuidara** (se quitaron de a una, 39 en total, y nada
  fallaba): que una subida sea de su espacio, el número de trozo, el permiso al poner un trozo,
  cerrar o quitar, que la limpieza no se lleve un archivo en uso, que una conexión con una tabla
  cargándose no se borre a medias, y el tope de bytes al leer un trozo. Ahora cada una tiene la
  suya. Al borrar una conexión las tablas se quitan en orden de nombre, para que el resultado
  sea siempre el mismo.

### Anotado, sin cambio

- La carrera de un trozo con el cierre o el descarte de su subida, el tope de subidas y el
  detalle del error en la vista previa: en "Lo que cuesta".
- Si la persona cambia una opción (por ejemplo, quita el encabezado) y carga sin actualizar la
  vista previa, los tipos que confirmó van con los nombres de antes: los que no calzan se
  ignoran y se infieren. No se pierde nada, pero no es "exactamente lo que se vio".
- Qué conexiones comparten el almacén se decide en dos lugares: `data-access.ts` (toda familia
  que no es `sql`, con el registro de la instalación) y `query-run.ts` (la familia `tabular`).
  En una instalación es el mismo registro, y la diferencia solo restringe de más (una conexión
  de la familia `api` entra al conjunto aunque no se consulte). (Ya no hay conjunto: ADR 0064.)
- La suite cuenta como credencial solo los campos `secret`. Un conector que se identifique de
  otra forma (las tareas 22 y 23, con permisos de un proveedor) tiene que entregar igual su
  credencial equivocada: conviene que su revisión lo mire.
- Al borrar un espacio, los trozos de sus archivos quedan en el almacén de archivos (F6).

### La ampliación del ADR 0032, para el equipo

Aprobada por el equipo el 18-nov-2026, tal como la recomendaba la revisión. Después, con otro pendiente,
el equipo eligió la alternativa de abajo (un esquema y un rol por conexión): está hecha en el ADR 0064.

En llano. Todas las tablas de archivos de un espacio viven en un mismo lugar, y una consulta
sobre cualquier conexión de archivos las ve todas. El PR resuelve el acceso tratando a todas las
conexiones de archivos del espacio como una sola: basta que un dataset de archivos tenga una
política para que nadie sin "ver todo" pueda escribir SQL libre, publicar, mirar ni cargar un
archivo en ninguna conexión de archivos de ese espacio. Con el arreglo de la carga, la revisión
no encontró camino por donde se lea de más.

Lo que cuesta: separar archivos en varias conexiones no separa quién los ve (no se puede tener
"archivos de personal" protegidos y "archivos de marketing" abiertos al SQL libre de alguien con
alcance limitado), y las fuentes de las tareas 22 y 23 entran al mismo conjunto. Y la garantía es
de la app, no de la base: cada camino nuevo que abra el almacén tiene que acordarse de preguntar.

La alternativa es un esquema y un rol de base por conexión dentro del mismo almacén: cada
conexión de archivos se comportaría igual que una de SQL, la base misma impediría el cruce y el
ADR 0032 no se tocaría. Cuesta cambiar el contrato de la tarea 16 (abrir la sesión por conexión
y no por espacio), un rol y un grupo de conexiones a la base por cada conexión de archivos, y
una consulta ya no podría juntar tablas de dos conexiones de archivos.

Recomendación de la revisión: aprobar la ampliación para F1. Es correcta, es chica y no toca el
almacén. Si se quiere que dos grupos de archivos de un mismo espacio tengan públicos distintos,
conviene decidirlo antes de que haya instalaciones con datos (pasar tablas de un esquema a otro
después es una conversión), como tarea propia sobre el almacén.

### Comprobado

Sin caché de turbo: `pnpm lint`, `pnpm typecheck`, `pnpm test` (682 pruebas en web, 47 en el
conector, 178 en platform), `pnpm build`, `pnpm check:agnostic` y
`node scripts/check-migrations.mjs`. La suite de conformidad por comando para los cuatro
conectores (archivos: 9 pasan, 13 se saltan, 0 fallan; los otros tres pasan `wrong_credential`
y `unreachable`). Los 30 recorridos, con los cinco de `e2e/archivos.spec.ts`.
