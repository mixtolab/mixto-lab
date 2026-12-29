# 0079. Al completar una subida, el comienzo tiene que ser texto

Fecha: 2026-11-20. Estado: aceptada, revisada (ver "Cambios de la revisión", al final).

Otro pendiente (requisito AR-02 de la lista de control). Toca `apps/web/src/server/files.ts`, que no
es ruta sensible.

**Cambio del 22-nov-2026 (decisión del equipo, otro pendiente, [ADR 0100](0100-the-connector-declares-which-uploads-are-text.md)):**
las codificaciones ya no salen del campo `encoding`: el conector declara en `resource.upload.text`
cuáles de sus extensiones son texto y en qué codificaciones. Una extensión que no declara texto no
pasa por esta revisión. La regla (`looksLikeText`, `HeadCollector`) pasó, sin cambios, de
`files-text.ts` a `packages/connectors/src/uploads.ts`. Lo que sigue describe la revisión como se
decidió el 20-nov-2026.

## Qué pasaba

`completeUpload` guardaba cualquier contenido con tal de que el nombre terminara en `csv`, `tsv`
o `txt`. Un binario llamado `datos.csv` quedaba en el almacén de archivos 24 horas, o más si nadie
lo cargaba, y recién la vista previa o la carga lo rechazaban.

## Decisión

Al completar, mientras ya recorre los trozos para calcular la huella (sin leer nada dos veces),
`completeUpload` junta los primeros **8 KiB** del archivo (`TEXT_SNIFF_BYTES`, en
`files-text.ts`) y decide si son texto.

- **"Es texto" quiere decir: texto en alguna de las codificaciones que el conector ofrece.** Al
  completar todavía no se sabe con cuál se leerá el archivo: la codificación se elige en la vista
  previa, después. La conexión no la guarda (su configuración no tiene campos) y la pantalla no la
  conoce antes de la vista previa. Por eso se prueba cada una, leídas del campo `encoding` del
  manifiesto del conector (`encodingsOf`): una codificación que se agregue mañana queda cubierta
  sin tocar esta regla. Si el conector no declara el campo, vale solo `utf-8`.
- Para cada codificación se decodifica con `fatal` y en modo continuo. Si decodifica, el texto no
  puede traer caracteres de control que ningún texto lleva: U+0000 a U+0008, U+000E a U+0019 y
  U+001C a U+001F. Se permiten tab, LF, VT, FF, CR, ESC y SUB (U+001A, el fin de archivo de DOS).
  Basta con que una codificación pase.
- **Qué separa texto de binario en cada una.** `windows-1252` acepta casi cualquier byte, así que
  ahí lo que decide son los controles, sobre todo los nulos. UTF-8 sí rechaza secuencias inválidas,
  pero un archivo que no es UTF-8 válido y sí `windows-1252` pasa, porque puede estar bien escrito
  en esa codificación. Por eso la condición del issue ("UTF-8 inválido en los primeros KB") no
  rechaza por sí sola: nació de suponer una codificación fija. Rechaza lo que trae nulos o esos
  controles: un binario, una imagen, un PDF, un UTF-16.
- **El comienzo repartido entre trozos** se junta en orden (`HeadCollector`). El último carácter
  de varios bytes cortado donde termina lo que se mira no es una falla: se decodifica en continuo.
- **Cuánto se mira y por qué.** 8 KiB: lo bastante para que un binario muestre sus controles
  (cabeceras, relleno) y poco para no cargar nada de más; lo que sigue lo ve el lector. Un nulo
  perdido después de esos 8 KiB no se detecta aquí.
- **No reemplaza la revisión al cargar.** La vista previa y la carga leen con la codificación
  elegida y `fatal` (`reader.ts`), y siguen rechazando lo que esa codificación no lee. Esta
  revisión solo corta lo evidente antes de guardar días un binario.

## Qué pasa cuando se rechaza

Responde `validation_failed` con `details.reason = "not_text"` (clave de idioma `not_text`, es y
en). La subida se quita con el mismo camino de `discardUpload`: se marca "en descarte" en una
transacción corta, se borran sus trozos y la carpeta fuera de transacción, y se borra su fila, con
la auditoría `file_upload.deleted`.

- Solo se quita si sigue abierta y con los mismos trozos que se miraron; si un `putPart` los
  cambió, responde el conflicto `upload_changed` y no borra nada.
- **Si el almacén de objetos no responde** al borrar, la subida queda `uploading` con
  `discarding_at` puesto, nunca `stored`, y la limpieza (`sweepStaleUploads`) la retoma sin esperar
  las 24 horas porque ya está marcada. Quien la subió recibe igual el motivo `not_text`. Si ni la
  marca se pudo escribir (la base cayó), la subida sigue abierta y vence a las 24 horas como
  cualquiera sin terminar: no se pierde de vista.

## Lo que se supone

Que 8 KiB del comienzo bastan para distinguir un binario de un texto. Si falla, un binario que
empieza con 8 KiB de texto se guarda, pero no se puede leer: la carga lo rechaza con `fatal` o
falla al leerlo, sin perder ni corromper datos.

## Para las tareas que siguen

- La pantalla ya muestra `files.errors.not_text` (mapeo en `file-upload.ts`, con prueba y un caso
  en el recorrido de archivos).
- Si algún día la codificación se fija por conexión, esta revisión puede ceñirse a ella; la
  revisión actual sigue siendo válida como piso.
- Un conector nuevo de la familia de archivos sube sus codificaciones por el campo `encoding` de
  su manifiesto; sin él, solo `utf-8`.

## Cambios de la revisión

Revisión propia (2026-11-20), en otra sesión y desde cero. Sin hallazgos graves: la
revisión no cambió código. Los menores quedaron en el informe de la revisión, para un issue.

**Lo que la revisión midió y se sostiene**

- **La regla, contra archivos de verdad.** De 4.706 binarios del sistema (comprimidos, imágenes,
  PDF, fuentes, bibliotecas, audio, zip, tar) ninguno pasa. De unos 4.100 archivos `.csv`, `.tsv`
  y `.txt` rechaza 8, todos con razón: un gzip con nombre `.txt`, textos en una codificación que
  Mixto Lab no lee (ISO-2022-KR, que cambia de juego con U+000E) y archivos de prueba que traen
  controles a propósito.
- **Por `completeUpload`, con la base y el disco.** Pasan UTF-8 con BOM, fines de línea de
  Windows, un archivo que termina en SUB, windows-1252 con tildes y con el signo del euro, y un
  carácter de tres bytes partido entre el trozo 0 y el 1 (el borde de 4 MiB), en sus dos cortes. No
  pasa UTF-16, con BOM ni sin él.
- **Carreras, forzando el orden con compuertas en el almacén.**
  - Dos `completeUpload` que ya leyeron antes de que ninguno tome la fila: uno responde
    `not_text` y el otro el conflicto `upload_changed`. No queda fila ni objeto, y el reintento
    responde `not_found`.
  - Un `putPart` confirmado entre la lectura y el rechazo: conflicto `upload_changed`, nada se
    borra, y con el trozo nuevo la subida se cierra.
  - Un `putPart` que ya escribió su objeto cuando llega el rechazo: el rechazo borra la carpeta
    entera y el `putPart` responde `not_found`. Uno que llega con el borrado a medias ve la marca
    y responde `not_found` sin escribir.
  - Otro `completeUpload`, un `discardUpload` y `sweepStaleUploads` con el borrado a medias: los
    dos primeros responden `not_found` y la limpieza no la toca, porque el reclamo está vivo.
  - En ningún caso quedó una subida `stored` sin sus trozos, un objeto sin fila ni entrada en
    `file_upload_gc`, ni un error `internal`.
- **El almacén y la base que fallan.**
  - Falla `list`, o falla `delete` con un trozo ya borrado y otro no: la subida queda `uploading`
    con `discarding_at` y sin reclamo, no sale en la lista de pendientes, no se puede cerrar, y la
    limpieza siguiente la termina sin esperar ningún plazo.
  - Falla la base al marcar: la subida sigue abierta y sin marca, y sí sale en pendientes, como
    cualquier subida a medias. Un reintento la vuelve a rechazar y la quita. Es lo que dice "Qué
    pasa cuando se rechaza".
  - Falla la base al borrar la fila, con los objetos ya borrados: queda marcada y con el reclamo
    puesto, y la limpieza la toma cuando el reclamo vence (10 minutos). Es el mismo camino que ya
    tenían `discardUpload` y la limpieza (ADR 0052), no uno nuevo.
- **La auditoría.** El rechazo deja `file_upload.deleted` con la persona que subió. Cuando el
  almacén falla y el borrado lo termina la limpieza, queda `file_upload.expired`, sin persona:
  ahí "Qué pasa cuando se rechaza" dice más de lo que pasa.
- **Lo que ya estaba.** La única prueba que cambió (el trozo de ceros) comprueba lo mismo que
  antes. La suite de `apps/web` pasa entera (77 archivos, 1.138 pruebas), y también `pnpm lint`,
  `pnpm typecheck`, `pnpm check:agnostic`, `pnpm build` y el recorrido de archivos (5 de 5, con el
  binario de nombre `.csv` rechazado en pantalla y el archivo bueno cargado después).

**Dos piezas del arreglo no tienen prueba.** Quitando cada una a propósito, todas las pruebas
siguen en verde:

- La condición "sigue abierta y con los mismos trozos" de `rejectNotText`. Se midió sin ella: un
  `putPart` cambia el trozo por texto mientras se completa, y la subida responde `not_text` y se
  borra con el trozo recién subido.
- La lectura en continuo (`stream: true`) de `looksLikeText`. Las pruebas del carácter partido
  pasan igual sin ella, porque `windows-1252` acepta cualquier byte que no sea un control. Solo se
  nota con un conector que ofrezca nada más que `utf-8`.

**Para las tareas que siguen**

- Esta revisión corre para toda conexión cuyo conector declara `resource.upload`, y da por hecho
  que lo que se sube es texto. El contrato del conector no dice eso: `upload` declara solo las
  extensiones, y el contenido llega como bytes. Tampoco define que el campo se llame `encoding`:
  es el nombre que usa el conector de archivos. Hoy no rompe nada, porque el único conector con
  subida lee solo texto.
- **Antes de sumar una extensión que no es texto** (Excel entra con la tarea 22), hay que decidir
  cómo dice el conector cuáles de sus subidas son texto y en qué codificaciones. Es un cambio al
  contrato del conector y lo aprueba el equipo. Sin eso, todo `.xlsx` se rechazaría con `not_text`,
  porque un zip empieza con controles.
