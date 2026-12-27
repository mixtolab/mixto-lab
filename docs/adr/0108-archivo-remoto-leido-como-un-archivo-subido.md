# 0108. Archivo remoto: un enlace, una carpeta en la nube o un almacén de objetos, leído como un archivo subido

Fecha: 2026-11-22. Estado: aceptada, revisada. Tarea 22 de F1 (N4). Toca rutas
sensibles (`packages/connector-*/src/` y `packages/source-kit/src/`: abre conexiones, guarda
credenciales y firma peticiones) y pasó por su revisión propia: cuatro hallazgos graves, todos
arreglados, tres de ellos en el lector de libros (ver "Cambios de la revisión"). Lo marcado como
propuesta no estaba pedido.

Lo pedido: un archivo que vive afuera (en un enlace, en una carpeta en la nube o en un almacén de
objetos) se consulta con SQL y da la misma tabla que el mismo archivo subido. CSV y Excel pasan por
la misma lectura que un archivo subido, no por una copia. Solo lectura y solo sobre lo que eligió
la persona, con el permiso más chico. Un destino interno se rechaza con la validación de la tarea 4,
también después de una redirección, y las direcciones de metadatos siempre. Las credenciales se
guardan como secretos (tarea 3) y no salen nunca.

**Nota (24-nov-2026).** "Destino interno" se lee con la regla de la instalación (decisión del equipo
sobre la revisión de la frontera F1-4, que manda otro cambio). Se rechazan siempre los servicios de la
propia instalación (ADR 0121) y las direcciones de metadatos. El resto de la red privada sigue a
`CONNECTOR_PRIVATE_NETWORKS`, que viene abierta de fábrica. Con eso, un enlace o un almacén sin
credencial lee como tabla lo que sirva un servicio interno sin clave, y quien instala lo cierra con
`deny` o con una lista de rangos. La prueba con la regla de fábrica y la guía de instalación van en
otro cambio.

## Decisión

### 1. Un conector nuevo, no el de archivos

`packages/connector-remote-file` (id `remote-file`, familia `tabular`). El conector de archivos lee
lo que **sube** una persona (`resource.upload`); este lee lo que **nombran las opciones** de un
recurso, sin catálogo (`readsByOptions`, ADR 0091). Son dos caminos distintos de la app: juntarlos
en un conector obligaba a que el de archivos saliera a la red y declarara credenciales que no usa.
Con dos, la pantalla de recursos, la carga, la consulta y el refresco de la tarea 28 sirven sin
tocar la app.

Una conexión es **un lugar** ante un proveedor: un enlace (a un archivo o a una carpeta), un
contenedor y una carpeta de un almacén de objetos, o una carpeta en la nube compartida con una
cuenta de servicio. Lo propio de cada proveedor vive en un adaptador
(`FileProvider`, `provider.ts`), como en el conector de planilla (ADR 0095): cómo se identifica, a
qué servidores llama, cómo encuentra el archivo y qué dice cada error. El resto del conector no sabe
de ningún proveedor. El nombre de cada proveedor solo aparece dentro de la carpeta del conector, que
declara sus plataformas en `package.json`.

### 2. La misma lectura, no una copia

La lectura de un archivo de texto (`csv.ts`, `reader.ts` y las opciones de lectura) pasó de
`connector-files` a `@mixto/source-kit` (`csv`, `file-reader`, `file-options`). Los dos conectores
la llaman igual: el de archivos con lo subido; este, con el archivo remoto visto como el contenido
de una subida (`UploadedContent`, `content.ts`), que se baja mientras se lee. No hay una copia del
lector ni del archivo.

Un libro de Excel también: `readFile` recibe qué es el archivo (`kind`: texto o libro) y, si es un
libro, toma sus filas del lector de libros (punto 9) en vez del de CSV. Desde ahí, la inferencia de
tipos, la conversión de cada valor, los topes y los lotes son los mismos (`readRows`). Qué es lo
dice la extensión del nombre (`fileKindOf`), o el formato que elige el recurso.

La revisión de que un archivo sea texto (la de las subidas, ADR 0100: `looksLikeText` sobre los
primeros 8 KiB, con las codificaciones que declara la lectura) también es la misma: `textChecked`
(`@mixto/source-kit/file-reader`) la aplica al comienzo del contenido antes de entregar un byte.
Un libro no pasa por ella (no es texto): lo revisa su lector, que rechaza lo que no es un libro.

La prueba de que es la misma lectura está en la app: los mismos bytes, subidos por el conector de
archivos y leídos por este, dan la misma tabla consultada con SQL, con los mismos tipos de columna;
para un CSV y para un libro, por enlace, por almacén y por carpeta en la nube. Los mismos bytes que no son texto se rechazan
por los dos caminos. Un recorrido sube un libro de dos hojas por la pantalla de archivos y carga la
segunda. El caso de la imagen (propuesta: el plan pedía solo el caso) carga un CSV y un libro con
las mismas filas dentro de la imagen real, así se ve que las dependencias del lector viajan en ella.

### 3. Las dos descargas de una lectura tienen que dar lo mismo

La lectura de texto recorre el archivo dos veces cuando tiene que inferir los tipos: una para
mirarlos, otra para entregar las filas. Un archivo remoto se baja dos veces, y entre una y otra
puede cambiar. Si no se mirara, la tabla quedaría con los tipos de una versión y las filas de otra.

`remoteContent` lleva la huella (SHA-256) de cada bloque de 256 KiB. La primera descarga que cierra
un bloque fija su huella, y dónde termina el archivo si llega al final. Una descarga que pasa por un
bloque que ya tiene huella lo retiene hasta tenerlo entero, lo compara y solo entonces lo entrega;
si no coincide, si trae más o termina antes, falla con `unavailable` ("The file changed while it was
being read") sin entregar ese bloque. Así lo que recibe la lectura es siempre lo de la primera
descarga, también cuando la segunda se corta antes del final porque ya tiene las filas pedidas.

Quien carga recibe el error y la tabla anterior queda entera: la carga cambia la tabla solo si
termina (ADR 0091, ADR 0069). Lo prueba la app con un archivo de varios bloques que cambia en un
bloque posterior, mirando la tabla con SQL después del fallo.

Lo que se supone: que un archivo que no cambió entrega los mismos bytes en dos descargas. Si un
servidor entrega bytes distintos para el mismo archivo (por ejemplo, un CSV que se arma en cada
pedido), la carga falla siempre con ese mensaje; nunca se pierde ni se mezcla nada.

### 4. El enlace es un secreto, y la carpeta la elige la conexión

Un enlace compartido es una credencial: quien lo tiene lee el archivo. Las opciones de un recurso
se guardan en claro y se muestran (`resource-load`, `listResourceTables`), así que el enlace no
puede ser una opción: es un campo secreto de la conexión (`link`, cifrado como todo secreto,
tarea 3). Una conexión por enlace.

- **Enlace a un archivo**: el recurso no nombra ninguno.
- **Enlace a una carpeta**: un enlace que termina en `/` y no trae parámetros. El recurso nombra el
  archivo dentro de ella (`ventas.csv`, `2031/ventas.csv`).

El nombre que escribe un recurso se revisa sin tocar la red (`paths.ts`): partes separadas por `/`,
ninguna vacía, ninguna `.` ni `..`, sin `\` ni caracteres de control, sin `/` al comienzo y a lo
más 1024 bytes. Cada parte se codifica entera (`encodePart`, que también codifica `! ' ( ) *`), y
la dirección que resulta tiene que quedar dentro de la carpeta del enlace, en el mismo servidor.

**Con un enlace a una carpeta, el archivo de prueba es la única señal de que el enlace sirve.** La
carpeta no se lista (un servidor que comparte por enlace no tiene por qué dejar), así que
identificarse lee el primer byte del archivo de prueba de la conexión, y eso hace también cada
lectura al abrir. Si ese archivo ya no está, cada lectura falla como `authentication`, con un
mensaje que dice que el enlace puede estar mal, vencido o ya no compartido, o que el archivo de
prueba ya no está en la carpeta. Sin archivo de prueba, identificarse solo mira que el servidor
responda. Es una decisión que el plan no fijaba; si falla, lo que pasa es que no se lee, nunca que
se lea otra cosa ni que se pierda una tabla.

Ningún error, registro ni resultado repite la ruta ni los parámetros del enlace, que es donde va lo
secreto. De él se nombra, a lo más, el nombre del archivo y el servidor: la puerta a la red dice qué
servidor rechazó cuando no deja llegar a un destino.

### 5. Una redirección se sigue por la puerta, salto por salto

La puerta a la red (ADR 0025) sigue redirecciones por su cuenta, revisando cada destino. Este
conector igual las pide sin seguir (`redirect: "manual"`) y sigue cada salto él mismo, con una
petición nueva por la puerta, por dos razones: revisar que cada salto use `https` (o `http` solo si
la conexión lo permite) y no lleve usuario ni contraseña, y contar los saltos (a lo más cinco). Un
salto a una red interna o a una dirección de metadatos lo rechaza la puerta como el primero:
`configuration`, "That destination is not allowed". Las direcciones de metadatos y de enlace local
se rechazan siempre, aunque la instalación permita su red interna.

Una respuesta comprimida (`content-encoding` que no sea `identity`) se rechaza: la puerta no la
descomprime ni la pide, y leerla sería leer bytes que no son el archivo. Un archivo más grande que
`maxBytesRead` falla antes de leerlo si lo anuncia, o al pasarse si no; nunca se entrega cortado.

### 6. El almacén de objetos: firma propia, solo `GET`, contenedor y carpeta fijos

Un almacén de objetos con la interfaz S3 (la de varios almacenes además del que le dio el nombre).
La conexión guarda la dirección del servicio (sin valor por defecto: la escribe la persona), la
región, el contenedor, la carpeta y la llave de acceso con su secreto, los dos como secretos.

- **La firma es código propio** (`sigv4.ts`, versión 4 de la firma, con `node:crypto`), no el SDK
  del proveedor: el SDK abre sus propias conexiones y se saltaría la puerta a la red. Es código de
  seguridad, así que `sigv4.test.ts` lo prueba contra **los ejemplos publicados** (los de la
  documentación del almacén y el juego de pruebas público de la firma), no solo contra la fuente
  simulada. La fuente simulada, además, revisa la firma con una implementación aparte, armada
  desde lo que llega por la red: así se ve que lo firmado sea lo que se mandó.
- **Solo `GET`**, y nunca un listado: identificarse pide el primer byte de un nombre fijo de la
  carpeta (`.mixto-connection-check`, `Range: bytes=0-0`), y que no exista o no se pueda leer dice
  igual que la llave sirve. El archivo de prueba de la conexión se lee igual, un byte.
- **El contenedor y la carpeta los fija la conexión.** El nombre que pide un recurso se revisa
  (punto 4) y se busca siempre dentro de la carpeta; una carpeta con `..`, partes vacías o
  caracteres de control no se acepta.
- **El permiso mínimo es `s3:GetObject` sobre `contenedor/carpeta/*`.** Con él solo, un archivo que
  no existe responde "acceso denegado" (el almacén no dice si existe a quien no puede listar), y el
  error lo explica. Con `s3:ListBucket` restringido a esa carpeta, además, un archivo que falta se
  informa como tal. La política más chica:

  ```json
  {
    "Version": "2012-10-17",
    "Statement": [
      {
        "Effect": "Allow",
        "Action": "s3:GetObject",
        "Resource": "arn:aws:s3:::contenedor/carpeta/*"
      }
    ]
  }
  ```

- **Una redirección del almacén no se sigue**: la firma es para un servidor.
- **De una respuesta de error se mira solo su código** (`<Code>`), contra una lista fija; el resto
  (el mensaje, la clave pedida) no sale en ningún error.

### 7. La advertencia de escritura dice `unknown` con un enlace y con un almacén

Ni un enlace ni la interfaz S3 tienen una pregunta de solo lectura para saber si la credencial
puede escribir: habría que intentarlo. Un enlace puede ser de los que dejan editar en el sitio del
proveedor, y una llave puede tener más permisos que los que se usan. La prueba de conexión salta
`write_check` y dice `writeAccess: "unknown"`, y la interfaz advierte como en todo `unknown`. El
conector, igual, nunca manda una petición que escriba.

### 8. La carpeta en la nube: `drive.readonly` y sus dos límites

Decisión del equipo (22-nov-2026): una carpeta de Google Drive, leída con una cuenta de servicio y el
permiso `drive.readonly`, con dos límites. El adaptador es `providers/drive.ts`.

- **La cuenta ve solo lo que se le comparte.** Una cuenta de servicio no ve los archivos de nadie:
  la persona le comparte la carpeta. La ayuda del campo de la llave le dice que comparta solo esa
  carpeta, como lectora. Una carpeta que no se le compartió responde que no existe, y el error lo
  dice así: `permission`, "The folder is not shared with the account".
- **La conexión fija la carpeta y lee solo lo que está directamente en ella.** La conexión guarda
  el identificador de la carpeta. El nombre que pide un recurso es de una sola parte (sin `/`): no
  hay subcarpetas. Se busca entre los archivos cuyo padre es esa carpeta (`'carpeta' in parents and
  name = '…' and trashed = false`), así un archivo con el mismo nombre en otra carpeta que la cuenta
  también vea no se encuentra. Una subcarpeta, un acceso directo (lleva a cualquier parte) y un
  documento propio del servicio (no es un archivo que se baje) se rechazan con su mensaje; dos
  archivos con el mismo nombre en la carpeta, también, en vez de elegir uno.
- **La búsqueda recorre todas sus páginas.** El proveedor puede entregar páginas cortas o vacías
  antes del final, así que no basta con la primera: se sigue `nextPageToken` (hasta 50 páginas) y se
  para al segundo archivo con ese nombre. Solo se confía en una búsqueda que el proveedor da por
  completa (`incompleteSearch: false`); si no, la lectura falla como `unavailable` en vez de decir
  que el archivo falta o de tomar uno de dos repetidos.
- **Cómo se identifica**: la llave de la cuenta firma un pedido (JWT, RS256) que el proveedor cambia
  por una ficha de acceso de corta vida, con la misma credencial que el conector de planillas y el de
  la bodega (`@mixto/source-kit/service-account`). Con `drive.readonly` el proveedor rechaza toda
  escritura aunque la cuenta sea editora.
- **La advertencia de escritura sí se puede saber aquí**: con la misma ficha de lectura, la prueba de
  conexión mira si la cuenta puede editar la carpeta y, si no, cada archivo que ve, hasta 1000
  (`MAX_WRITE_CHECK_FILES`, como el conector de planillas). Si puede editar alguno, `detected`; si
  el proveedor no dice que la lista está completa, o la cuenta ve más archivos que el tope, el paso
  falla y la advertencia queda en `unknown`.
- **Las direcciones de la API y de la ficha** son campos avanzados, con la pública por omisión, como
  en el conector de planillas y el de la bodega (propuesta: el plan no las pedía; son la vía de la
  fuente simulada y de un proxy propio). Pasan por la puerta a la red como cualquier otra: una de
  metadatos se rechaza siempre, y una de la red interna si la instalación no la permite. Ni el
  cambio de ficha, ni la API, ni la descarga siguen una redirección: el pedido firmado va solo a la
  dirección de la ficha, y la ficha solo a la de la API. Cambiar una de las dos en una conexión
  guardada pide escribir de nuevo la llave (la regla de la app para todo dato legible,
  `mergeConfig` en `apps/web/src/server/connections.ts`): una llave guardada no se usa contra otro
  destino.

La fuente simulada (`testing/simulated-drive.ts`) revisa la firma de cada pedido, entrega fichas
con el permiso pedido y responde a cada cuenta solo con lo que se le compartió, con cuentas,
carpetas y archivos inventados. Las pruebas (`drive.test.ts`) muestran los dos límites contra ella:
una carpeta no compartida, un archivo de otra carpeta con el mismo nombre, uno de una subcarpeta,
un acceso directo y un documento propio del servicio no se leen, y ninguno se baja; un nombre con
carpetas ni llega al proveedor. También que el permiso pedido es siempre `drive.readonly`, que
nunca sale un método que no sea `GET` (salvo el `POST` del cambio de la ficha), y que ni la llave,
ni la firma de un pedido, ni una ficha salen en un error, un informe, un resultado o el registro,
tampoco cuando una ficha vence y se pide otra. Y los destinos: una dirección de metadatos o de la
red interna no pasa de `resolve`, una redirección del cambio de ficha, de la API o del contenido no
se sigue (un destino que cuenta lo que le llega no recibe nada), y una lista en páginas cortas o
vacías, o que el proveedor no da por completa, no hace que un archivo que está parezca que falta.
La conformidad corre también contra ella.

### 9. Excel: un lector propio en `source-kit`

Decisión del equipo (22-nov-2026, opción A): el lector de libros (`.xlsx`) es propio, en
`@mixto/source-kit/workbook`, sobre dos dependencias chicas: `fflate@0.8.3` (descomprimir) y
`saxes@6.0.0` (leer XML en continuo), con `xmlchars@2.2.0`, que trae `saxes`. **Es un desvío
aprobado del plan**, que pedía "una librería conocida" para leer Excel. Por qué, de lo que se miró
el 22-nov-2026:

- `read-excel-file@9.3.14`, la única que cumplía el plan y pasaba `pnpm check:supply`, lee el libro
  entero a memoria sin tope de lo que descomprime: un archivo chico y malicioso se expande a
  gigabytes, y para evitarlo habría que revisar el zip por fuera antes de pasárselo. Además saca
  versiones casi a diario.
- `exceljs@4.4.0` no pasa `pnpm check:supply` (licencias sin declarar en sus dependencias y un aviso
  de seguridad; son 193 paquetes), y `xlsx@0.18.5` tiene un aviso alto sin arreglo en el registro.
- Con un lector propio, los topes (de lo descomprimido, de los textos compartidos y de las
  columnas) quedan en nuestras manos, y son tres paquetes en total, sin archivos temporales.

El zip y el XML sí van con librerías conocidas; lo propio es lo que es del formato: qué partes se
leen y cómo se escribe cada celda. El riesgo es ese código nuestro; para no probarlo solo contra
libros armados por las pruebas, una de ellas lee un libro hecho con LibreOffice con datos
inventados (`testing/fixtures/libro-de-ventas.xlsx`, con su fuente `.fods` al lado).

- **El zip** (`zip.ts`) se lee desde su índice, al final del archivo, por eso el libro está entero
  en memoria, con tope (`MAX_WORKBOOK_BYTES`, 100 MiB). Se rechazan zip64, varios discos, cifrado,
  métodos que no sean guardar o comprimir, nombres repetidos y partes que se salen del archivo. Lo
  que se descomprime no se guarda: se descomprime de a 4 KiB de lo comprimido (que dan, a lo
  más, unos 4 MiB) y se cuenta contra lo que la parte declara y contra su tope; al final se revisa
  su CRC-32, también el de la hoja, que se recorre hasta el final aunque sus celdas terminen antes
  (revisión). Un libro que dice pesar poco y descomprime mucho falla al pasarse, nunca después.
- **El XML** se recorre en continuo, dos veces (inferir y entregar), como un CSV. Se rechaza un
  `DOCTYPE` (sin entidades, sin expansión). Todo lo que el lector de XML guarda tiene tope
  (revisión): lo que junta antes de entregarlo, contado desde su última entrega y no por los `<`;
  cuán hondo se anidan los elementos (100 niveles); y lo que suman los nombres y atributos de los
  elementos abiertos a la vez.
- **Los topes**: descomprimido, 1 GiB por hoja, 16 MiB por parte que describe el libro y 256 MiB de
  textos compartidos; 1.000.000 de textos compartidos y 32 Mi caracteres entre todos; 100.000
  formatos de celda; y los de cada fila y valor, los mismos que en un CSV (1000 columnas, 1.000.000
  de caracteres por valor, 8 MiB por fila).
- **Cada celda** da el texto que daría la hoja guardada como CSV: un texto tal cual, un número con
  punto (el separador decimal de las opciones no aplica a un libro), `true` o `false`, un error de
  fórmula como su texto. Una fórmula vale lo que la planilla guardó como resultado: no se calcula
  nada. Un número con formato de fecha u hora se escribe como fecha, fecha y hora u hora, **sin
  zona** (la planilla no la guarda), contando desde 1900 o 1904 según el libro, con el 29 de febrero
  de 1900 que no existió. Una fila sin ningún valor no es una fila, como una línea en blanco.
- **Cuál hoja**: la que nombra la opción `sheet`, o la primera visible.
- **Cede el turno** cada 512 KiB de XML: todo es trabajo de memoria, y sin eso una hoja grande no
  dejaría correr nada más, ni la cancelación.

El conector de archivos suma `.xlsx` a lo que acepta y el campo `sheet` a sus opciones: su versión
de opciones guardadas pasa a 2, con la conversión desde la 1 (suma un campo optativo) y su prueba.
Lo declara binario (no está entre sus subidas de texto), así la plataforma no lo revisa como texto.
Se cambió `pnpm-lock.yaml` solo para esas tres dependencias y la entrada del conector nuevo;
`pnpm check:supply` y `pnpm sbom` pasan.

### 10. Un cliente HTTP común en `source-kit` (propuesta)

No estaba pedido: el cliente podía vivir dentro del conector. `@mixto/source-kit/http` reúne lo esencial del cliente que ya tenían el conector de API y el de
planilla en línea (ADR 0095, "Cliente HTTP común"): pedir por `network.fetch` sin seguir
redirecciones, esperar cuando la fuente lo pide (hasta tres veces, diez segundos cada una), leer el
cuerpo con tope (entero o por trozos, sin entregar nunca uno cortado), rechazar uno comprimido y
llevar cada estado a su clase de error. Lo usa este conector; los otros dos siguen con el suyo
(ver "Para las tareas que siguen").

### 11. Los datos de las pruebas

Todo dato de prueba es inventado, salvo los ejemplos publicados de la firma (punto 6), que se
copian como datos citando de dónde salen: sus llaves son las de ejemplo que publican, no sirven
para nada, y el sentido de la prueba es justamente dar el mismo resultado que ellos. Por eso la
prueba de la firma nombra al proveedor, y el conector lo declara entre sus plataformas.

## Cambios de la revisión

Revisión propia (Fable 5.2, esfuerzo alto, 22-nov-2026), en un PR sobre la rama de la tarea. Cuatro
hallazgos graves, cada uno arreglado con una prueba que falla sin el arreglo. Los destinos, los
secretos y los límites de cada lugar resistieron las sondas: ninguno abre un acceso (el detalle,
con la tabla de mutantes, está en el PR de la revisión).

Si son de la fase o de mantenimiento ("La salida de una fase", el registro interno): por la lectura
llana de esa regla los cuatro son de mantenimiento, porque Mixto Lab no pierde ni daña un dato que
tenía y no se abre un acceso. Dos rozan la fase y lo decide el orquestador: el 1 deja pasar como
tabla un archivo que ya venía dañado, y el 2 va contra el criterio "Límites" de F1 (un tamaño que
no corta ni se informa: tumba el proceso).

1. **La hoja nunca se revisaba contra su índice.** La lectura cortaba al ver el final de las
   celdas (`</sheetData>`), y el tamaño y el CRC-32 de una parte solo se miran al terminarla. Toda
   hoja de una planilla trae algo después de sus celdas, así que la revisión no corría nunca para
   la hoja, que es la parte que importa: una hoja guardada sin comprimir con un dígito cambiado
   daba una tabla, con el dígito cambiado. Ahora la parte se recorre hasta el final (lo que sigue
   a las celdas no se le da al lector de XML) y una hoja dañada falla antes de su último lote.
   Quien corta la lectura antes (una vista previa de pocas filas) no llega a esa revisión: no se
   puede saber el CRC-32 de lo que no se leyó.
2. **Los topes de memoria del lector de libros se podían pasar con un libro de pocos kilobytes.**
   Tres caminos, los tres cerrados en `xmlReader` y `sheetRows`:
   - _El tope de un trecho contaba por los `<`._ Dentro de un comentario, de una sección CDATA o
     de una instrucción un `<` no corta nada, y el lector los junta enteros: uno del doble del tope
     pasaba sin rechazo, y lo mismo uno más largo. Ahora se cuenta lo escrito desde la última vez que el lector entregó un
     elemento o un texto, y se mira antes de escribirle cada pedazo de 64 KiB: nunca llega a tener
     junto más que el tope. Se probó escuchar también el final de comentarios e instrucciones para
     reiniciar la cuenta: hacía al lector 2,3 veces más lento (862 ms contra 2000 ms por vuelta en
     una hoja de 200.000 filas) y no hace falta, así que no se escuchan.
   - _Los elementos abiertos no tenían tope._ El lector guarda cada elemento abierto hasta que se
     cierra. Una hoja de tres millones de `<a>` sin cerrar, 11 KB comprimida, ocupó 1,1 GB medidos
     (unos 350 bytes por elemento). A ese paso, y esto es una cuenta y no una corrida, una hoja de
     100 MiB pediría unos 12 GB: el proceso se queda sin memoria. Ahora hay tope de hondura
     (`MAX_XML_DEPTH`, 100 niveles; una planilla usa una decena) y de lo que suman los nombres y
     atributos de los elementos abiertos (el mismo de un trecho).
   - _Un lote de filas se miraba una vez por empuje del descompresor_, que puede entregar
     megabytes, y una fila pesaba solo por sus valores. Un libro de 43 KB con filas de un valor en
     la columna mil juntó 40.000 filas de mil lugares en un lote (1,6 GB medidos). Ahora el XML se
     le da al lector de a pedazos y entre uno y otro se mira si hay un lote, como hace el lector de
     CSV, y una fila pesa también por sus lugares vacíos, como la línea de un CSV.

   Darle el XML al lector de a pedazos trae un cuidado que antes no hacía falta: el corte cae en
   cualquier parte, y puede separar las dos mitades de un carácter de fuera del plano básico, o un
   retorno de carro de su salto de línea. Antes el lector recibía lo que entregaba el
   decodificador, que no las separa. El lector de XML se guarda la primera mitad para la escritura
   siguiente, y una prueba lo fija: mira que el corte caiga de verdad entre las dos mitades, y da
   rojo si el corte pierde un lugar.
3. **Reglas y topes sin una prueba que los cuidara.** Se rompió a propósito cada regla: 85
   mutantes en una sola corrida, y cuatro más sobre la lectura del camino remoto, contra la prueba
   de la app de que los mismos bytes dan la misma tabla. Sobrevivían doce que no eran
   equivalentes: que la advertencia de escritura quede en `unknown` si el proveedor no da la lista
   por completa o si la cuenta ve más archivos que el tope (lo afirma el punto 8, y toca el
   criterio "Solo lectura"); la revisión del identificador de la carpeta y de que sea una carpeta;
   que de un archivo que creció entre dos descargas no se entregue el bloque nuevo (lo afirma el
   punto 3); que una dirección no lleve usuario ni contraseña (punto 5); y, en el lector de
   libros, el tope de una fila, el de lo que suman los textos compartidos, el de formatos de
   celda, una referencia de celda que no existe y un texto que el libro no tiene. El duodécimo es
   de la prueba central de la tarea: sus datos eran todos ASCII, donde las dos codificaciones dan
   lo mismo, así que leer el archivo remoto con otra codificación no la ponía roja. Por la app los
   dos caminos ya daban la misma tabla y el mismo error con un archivo con tildes; faltaba la
   prueba. Cada uno tiene ahora la suya, y su mutante da rojo.

   El de la dirección con usuario se había dado por equivalente, porque la puerta a la red
   rechaza igual una dirección así. Corrido con el mutante, eso vale para el enlace y para la API
   y la ficha de la carpeta en la nube, pero no para el almacén: su adaptador arma la dirección
   desde el origen, que ya no trae el usuario, así que la puerta no ve nada que rechazar y salía
   una petición firmada. La clave escrita en la dirección no viajaba. Para ese campo, la revisión
   del conector es la única que hay.
4. **Una prueba dependía de cuánto tarda la máquina** (ADR 0042). La de "cede el turno" cancelaba
   a los 50 ms y pedía que la lectura fallara antes de 2 s. Ahora la cancelación queda para el
   primer turno que la lectura ceda: si no cediera ninguno, terminaría entera y la prueba
   fallaría. No mira el reloj.

Lo que la revisión dio por bueno sin cambiarlo: los mutantes que sobreviven por ser equivalentes,
cada uno con su razón en la tabla del PR, que dice además si la razón se corrió o solo se leyó en
el código. Son segundas revisiones que cuidan lo mismo que otra (la dirección dentro de la carpeta
del enlace, que `nameParts` ya garantiza; resolver los destinos al abrir, que la puerta repite en
cada petición; el largo de un valor, que se mira al juntarlo y al cerrar la celda: quitadas las
cuatro revisiones a la vez, dos pruebas dan rojo) o cortes que solo adelantan uno que igual llega
(el tamaño anunciado sobre el tope, antes de leer). La lista de menores va al issue de
mantenimiento de esta revisión.

## Consecuencias

- Una conexión de enlace guarda un secreto por enlace. Diez archivos en diez enlaces son diez
  conexiones; diez archivos en una carpeta compartida son una.
- Un archivo de texto remoto se baja dos veces por carga cuando hay que inferir algún tipo; con
  todos los tipos elegidos, una.
- `connector-files` queda más chico: sus opciones de lectura, su lector y su armador de CSV de
  prueba viven en `source-kit` (`connector-files/testing` lo vuelve a exportar, con el armador de
  libros de prueba).
- Un libro se tiene entero en memoria mientras se lee, hasta 100 MiB comprimido; uno remoto se baja
  una vez por carga, aunque haya que inferir tipos.
- Las opciones guardadas del conector de archivos van en la versión 2.
- Una conexión de carpeta en la nube por carpeta: la cuenta puede ver más, pero la conexión lee
  solo esa.

## Para las tareas que siguen

- **Pasar el conector de API y el de planilla a `@mixto/source-kit/http`.** Hoy cada uno tiene su
  cliente; el común ya está probado aquí. Cambiar uno es quitar su `http.ts` y correr sus pruebas.
- **Otro proveedor** es un adaptador (`FileProvider`) en `providers/`, anotado en
  `providers/index.ts`, con su opción en el campo `provider` y sus campos con `visibleWhen`.
- **Un enlace que no dice el formato** (sin extensión, como `/descargar?id=…`) pide elegirlo en el
  recurso. Mirar el `content-type` de la respuesta para decidirlo queda por hacer, si alguien lo
  pide.
- **Credenciales temporales del almacén** (`x-amz-security-token`): la firma ya las soporta y está
  probada, pero la conexión no tiene el campo. Se suma cuando alguien lo necesite.
- **Otros libros**: `.xlsm` es el mismo formato con macros (que no se correrían) y se podría sumar
  a la lista; `.xls` (el formato viejo, binario) y `.ods` piden otro lector. Tampoco se elige desde
  qué fila empieza la tabla: hoy la primera fila con valores es el encabezado, si se pide.
- **Una planilla propia del servicio** (un documento, no un archivo) la lee el conector de
  planillas en línea, no este. El rechazo pide exportarla como CSV o xlsx a la carpeta; podría
  nombrar ese otro conector.
