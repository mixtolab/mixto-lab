# 0100. El conector declara qué subidas son texto

Fecha: 2026-11-22. Estado: aceptada, revisada (ver "Cambios de la revisión", al final). Otro pendiente
(N4, contrato que aprueba el equipo, aprobado el 2026-11-22 con las elecciones recomendadas), con la
decisión del equipo del 22-nov-2026: **el conector lo declara**. Cambia el contrato del conector
([ADR 0022](0022-contrato-del-conector.md), segunda ronda en el
[ADR 0066](0066-segunda-ronda-del-contrato-del-conector.md)) y la revisión de texto de una subida
([ADR 0079](0079-al-completar-una-subida-el-comienzo-es-texto.md)). Toca rutas sensibles:
`packages/connectors/src/` y el `src/manifest.ts` de cada conector. Va antes de la tarea 22, que
suma Excel. Lo marcado como propuesta no estaba pedido.

## Qué pasaba

Desde el ADR 0079, al completar una subida la plataforma revisa que los primeros 8 KiB sean
texto, y la rechaza con `not_text` si no. Corría para toda conexión cuyo conector declara
`resource.upload`, como si todo lo que se sube fuera texto. El contrato no decía eso: `upload`
declaraba solo las extensiones. Y las codificaciones con que se revisaba salían del campo del
recurso que se llama `encoding`, que es el nombre que usa el conector de archivos; sin ese campo,
solo `utf-8`. Con la primera extensión que no es texto (un `.xlsx`, que es un zip y empieza con
`PK\x03\x04`), todo archivo de esa extensión se habría rechazado con `not_text`.

## Decisión

### 1. El contrato: `resource.upload.text`

`resource.upload` tiene dos partes, las dos obligatorias:

```ts
upload: {
  extensions: ["csv", "xlsx"],
  text: [{ extension: "csv", encodings: ["utf-8", "windows-1252"] }],
},
```

- `extensions` queda como estaba: las aceptadas, sin punto, en minúsculas, sin repetir.
- `text` dice cuáles de esas son texto y en qué codificaciones puede venir cada una. **Una aceptada
  que no está en `text` no es texto.** No hay valor por defecto: si ninguna es texto, `text: []`.
  Es la misma regla que el ADR 0066 usó con los datos nuevos del dialecto: un valor por defecto
  sería una suposición sobre los archivos del conector.
- Es una lista de entradas, una por extensión, y no un objeto con la extensión como clave. En un
  objeto, una extensión repetida desaparece antes de llegar a la revisión (y `checkConnector`
  recibe también conectores que no pasaron por el compilador), y una extensión que se llame como
  algo que tiene todo objeto (`constructor`) leería lo que no es.

### 2. Las codificaciones que la plataforma conoce

`TEXT_ENCODINGS` (en `packages/connectors/src/uploads.ts`): las 39 del estándar de codificación de
la web (WHATWG Encoding), con su nombre, menos `replacement`, que no lee nada. Es lo que lee el
decodificador de texto de la plataforma (`TextDecoder`), y hay una prueba que comprueba que el de
la instalación construye cada una y la llama con ese mismo nombre. Un conector declara sus
codificaciones con esos nombres. Otro nombre de la misma codificación se rechaza, y el error dice
cuál escribir (`"latin1" is another name for "windows-1252": write "windows-1252"`).

### 3. Lo que `defineConnector` y `checkConnector` rechazan

Los dos pasan por `parseManifest`, así que la revisión está una sola vez, en `manifest.ts`. Cada
problema sale con su lugar y un texto que dice qué falta o qué está mal:

| Declaración                                            | Lugar                                | Problema                                                                          |
| ------------------------------------------------------ | ------------------------------------ | --------------------------------------------------------------------------------- |
| Falta `text`                                           | `resource.upload.text`               | `missing: which extensions are text, and in which encodings ([] if none is)`      |
| Una extensión de texto sin codificación                | `resource.upload.text.N.encodings`   | `a text extension needs at least one encoding (see TEXT_ENCODINGS)`               |
| Una entrada sin `encodings`                            | `resource.upload.text.N.encodings`   | `missing: the encodings this text extension can come in (see TEXT_ENCODINGS)`     |
| Una codificación que la plataforma no conoce           | `resource.upload.text.N.encodings.M` | `"x" is not an encoding the platform knows (see TEXT_ENCODINGS)`, o cuál escribir |
| Una codificación repetida                              | `resource.upload.text.N.encodings`   | `repeats an encoding`                                                             |
| Una extensión de texto que no está entre las aceptadas | `resource.upload.text.N.extension`   | `"tsv" is not one of resource.upload.extensions`                                  |
| Una extensión declarada texto dos veces                | `resource.upload.text.N.extension`   | `"csv" is declared as text more than once`                                        |
| Una extensión repetida entre las aceptadas (ya estaba) | `resource.upload.extensions`         | `repeats an extension`                                                            |

### 4. La versión del contrato pasa a 3

`text` es obligatorio: un conector escrito para la 2 que declara `upload` no lo trae. El número
existe para decir eso, como en el ADR 0066. `CONNECTOR_CONTRACT_VERSION` pasa a 3, y un conector
escrito para la 2 se rechaza al registrarlo. Los cinco conectores del repo, la plantilla y los de
mentira cambian el número; los que declaran subida (el de archivos y `memory-rows`) suman su
`text`.

### 5. La revisión al completar una subida

`completeUpload` (`apps/web/src/server/files.ts`) ya no lee ningún campo del recurso. Con la
extensión del nombre guardado y la declaración del conector instalado (`uploadKindOf`):

- **Declarada texto:** se revisa como hasta hoy (ADR 0079), con las codificaciones declaradas.
- **Aceptada y no texto:** no se revisa si es texto. Se calcula la huella y se guarda; lo que trae
  queda a cargo del conector, que lo lee en la vista previa y en la carga, y falla con
  `configuration` si no puede.
- **Ya no aceptada** (propuesta): la subida pudo empezar con otra versión del conector, porque
  vive hasta 24 horas y el manifiesto se lee al completar. Si la versión instalada ya no acepta su
  extensión, nadie la va a poder leer: se quita como una que no es texto, con
  `unsupported_extension` (el motivo y la clave de idioma que ya tenía `startUpload`). No cae en
  "no es texto, pasa", que guardaría sin revisar lo que nadie lee.

La extensión de un nombre sale de una sola función (`uploadExtensionOf`: lo que sigue al último
punto, en minúsculas), la misma de `startUpload`, para que las dos miren la misma extensión.
`rejectNotText` pasó a `rejectUpload`, con el motivo como dato: el camino del borrado es el mismo.

### 6. La regla de qué es texto pasa al contrato (propuesta)

`looksLikeText`, `TEXT_SNIFF_BYTES` y `HeadCollector` vivían en `apps/web/src/server/files-text.ts`.
Pasan, sin cambios, a `packages/connectors/src/uploads.ts`, con sus pruebas
(`uploads.test.ts`). Así la usan igual la plataforma y la suite de conformidad (punto 7), sin una
copia, y quien escribe un conector puede leer exactamente qué revisa la plataforma. El costo: "qué
es texto" queda como parte del contrato, y cambiarlo después es un cambio de contrato.

### 7. La suite de conformidad

La comprobación `manifest`, que corre para todo conector, mira además que lo que sube la fuente de
prueba calce con la declaración:

- solo sube si el conector declara `resource.upload`;
- cada archivo tiene una extensión aceptada;
- el comienzo de cada archivo de una extensión de texto es texto en alguna de sus codificaciones,
  con la regla de la plataforma. Si no, la plataforma rechazaría el archivo con que se prueba el
  conector antes de que el conector lo vea.

Y al revés (lo sumó la revisión, como propuesta): **un conector que declara `resource.upload` lo
prueba**. Alguna de las dos tablas que la suite lee de un conector `tabular` o `api` (`types` y
`long`) tiene que llegar como archivo subido. Si no, la suite no leería ninguna subida y lo
declarado pasaría sin que nadie lo mire. La lectura lenta no cuenta, porque no se lee.

Mira las lecturas de las cinco tablas de la suite y la lectura lenta; de la lenta, solo el nombre
(tarda en entregarlo todo y la cuenta `activeWork`). Las dos que la suite lee se miran siempre,
tengan ruta o no; de las otras, solo se salta una de nombres raros que la fuente no pudo crear. De
cada archivo lee solo los 8 KiB que mira la plataforma. Es una ampliación de `manifest` y no una
comprobación nueva: una nueva se saltaría en
todo conector sin subida, cambiaría la lista de comprobaciones pasadas del conector de archivos (y
el encargo pide que ninguna prueba suya cambie) y la cuenta de 26 de la guía y de la plantilla.

### 8. Lo que declara cada conector

- **Archivos:** sus tres extensiones son texto, en `utf-8` y `windows-1252`, las que su lector sabe
  leer (`FILE_TEXT_UPLOADS`, sacadas de `ENCODINGS`). Es lo mismo que se revisaba antes, ahora
  declarado: ninguna de sus pruebas cambia.
- **`memory-rows`** (de mentira): `csv`, texto en `utf-8`, que es lo único que lee. Su arnés sube
  la tabla `long` como CSV (desde la revisión): lee del catálogo y además recibe archivos.
- **La plantilla** no declara subida; su manifiesto trae un comentario con el ejemplo.

## Lo que cambia para lo que ya está guardado

**Nada guardado cambia de esquema, y no hay conversión.** El manifiesto no se guarda en ninguna
base (lo arma cada conector al cargarse), y la versión del contrato tampoco: ningún archivo de
`packages/db` ni de `packages/core/schemas` la nombra. Las subidas guardadas (`file_upload`) no
guardan lo que el conector declaraba: se lee al completar. Una subida abierta al actualizar sigue
el punto 5.

## Lo que cuesta

- Un número en cada conector y una lista en los que tienen subida. Lo mismo para quien escriba uno.
- **Una codificación amplia afloja la revisión.** Con `utf-16le` o con una que lee casi cualquier
  byte (`windows-1252`, `x-user-defined`) pasan más archivos que no son texto. La revisión sigue
  siendo un piso (ADR 0079): lo que pasa lo lee el conector con la codificación elegida.
- **Lo que no es texto no lo revisa la plataforma.** Un binario de 200 MB con una extensión no
  texto se guarda entero hasta que la vista previa o la carga lo rechazan, o hasta que vence (24
  horas). Es lo que pidió el equipo: queda a cargo del conector.
- La suite mira que el archivo de prueba sea texto en alguna codificación declarada, no que el
  conector lea todas. Lo dice la guía, en "Lo que la suite no comprueba".

## Lo que se supone, y qué pasa si falla

- **El decodificador de la instalación lee las 39 codificaciones.** Lo comprueba una prueba en el
  Node de las pruebas (24, con ICU completo). Si una instalación corriera sobre uno que no lee
  alguna, `looksLikeText` la salta (no tumba la revisión): un archivo que solo es texto en esa
  codificación se rechaza con `not_text`, visible para quien sube, sin guardar nada y sin tocar
  nada guardado.
- **El manifiesto que se lee al completar es el del conector instalado.** Si cambió desde que la
  subida empezó, manda el de ahora (punto 5): en el peor caso la subida se quita y se vuelve a
  subir. No se pierde nada guardado: una subida sin completar no es todavía una tabla.

## Queda abierto

- Nada del contrato. Lo que otro cambio dejó de la revisión (el texto de `not_text`, que
  nombra "CSV, TSV o de texto"; leer el archivo entero antes de rechazar, y los demás) sigue en ese
  issue: no se tocó aquí.
- Una subida ya guardada cuya extensión el conector instalado dejó de aceptar se sigue pudiendo
  ver y cargar: ya pasaba antes de este cambio, y la extensión solo se mira al completar. Ahora es
  asimétrico con lo que pasa al completar (punto 5), y decidir qué hacer con ella es otra tarea. No
  pierde ni corrompe datos: lo guardado queda como estaba, y lo que se lea de ella lo lee el
  conector, que revisa lo que trae.

## Para las tareas que siguen

- **Tarea 22 (archivo remoto, con Excel).** Declara `xlsx` en `extensions` y no en `text`: la
  plataforma no lo revisa como texto y lo guarda; el lector de Excel revisa lo que trae y falla con
  `configuration` si no es un libro que pueda leer. Si el mismo conector lee CSV, declara `csv` en
  `text` con las codificaciones que su lector sabe leer. Hoy la revisión de texto es solo de lo que
  sube una persona (`completeUpload`): si el archivo remoto pasa por otro camino, ese camino decide
  si la usa, con la misma declaración (`uploadKindOf`).
- **Un conector nuevo con subida.** `contract: 3`, y su `text`. La guía lo explica en la sección 5.
- **Quien cambie qué es texto** (`looksLikeText`): está en el contrato, en `uploads.ts`. Lo usan la
  plataforma y la suite, y cambiarlo es un cambio de contrato.
- **Otro cambio** (límites que no son números finitos) toca `defineConnector`, `checkConnector` y la
  suite: aquí no se tocó `connector.ts` salvo sus pruebas (el número y una prueba nueva).

## Cómo se prueba

- **El contrato** (`packages/connectors`): `manifest.test.ts` (la versión 3, una subida de la 2 que
  se rechaza, y cada declaración sin sentido con su lugar y su mensaje), `connector.test.ts` (que
  `defineConnector` y `checkConnector` la rechacen) y `uploads.test.ts` (la regla de texto, que vino
  de la app; que la plataforma lea cada codificación con ese nombre; la extensión de un nombre;
  qué es un archivo para su conector).
- **La suite** (`conformance.test.ts`, "lo que sube la fuente de prueba calza con lo declarado"):
  una versión rota por cada falla nueva (una extensión no aceptada, un archivo que no es texto en
  una extensión de texto, otra codificación, un conector sin subida que recibe archivos, la lectura
  lenta con otra extensión), lo mismo que no es texto con una extensión no texto, que de la lectura
  lenta no se lee el contenido, que de un archivo largo se leen solo 8 KiB y que una tabla que la
  fuente no pudo crear (la de nombres raros) no se lee. De la revisión: un conector que declara
  subidas y cuya fuente de prueba no sube ninguna de las dos tablas que la suite lee no pasa, y lo
  subido para una de esas dos se mira aunque la fuente no le dé ruta. La pasan los cinco
  conectores del repo, la plantilla y los tres de mentira (`pnpm conformance:connectors`, 9 arneses).
- **La app** (`apps/web/src/server/files-upload-text.test.ts`, con la base y el disco, y conectores
  inventados): un `.xlsx` declarado no texto se guarda, de uno y de dos trozos, y los mismos bytes
  como `.csv` dan `not_text`; con solo UTF-8 declarado, un CSV en windows-1252 se rechaza aunque el
  campo `encoding` lo ofrezca; sin campo `encoding` y con windows-1252 declarado, pasa; y una
  extensión que el conector instalado ya no acepta se quita con `unsupported_extension`, mientras
  que una ya guardada se devuelve tal cual.
- **Fallan con el código de antes** (medido, devolviendo el código y corriendo las pruebas): con el
  código de antes entero, el conector inventado de la app ni se registra (el esquema de la 2 no
  tenía `text`). Con solo la revisión de `files.ts` devuelta a la de antes (las codificaciones del
  campo `encoding` del recurso, o `utf-8` si no lo hay, y revisar todo lo subido), fallan siete de
  las ocho de la app; pasa la de los bytes de un zip con nombre `.csv`, que también se rechazaba
  antes. Sin la ampliación de `manifest` en la suite, fallan cinco de las ocho del `describe`
  nuevo; pasan las tres en que lo subido calza, que no esperan una falla.
- **El conector de archivos sigue igual:** sus pruebas no cambian, y las de `files.test.ts` sobre
  texto pasan sin tocarlas.

## Para el equipo

El contrato nuevo, en llano:

1. **Un conector que recibe archivos dice, de cada tipo de archivo que acepta, si es texto y en qué
   codificaciones puede venir.** Lo que acepta y no dice que es texto, no es texto. No hay nada por
   defecto: si ninguno es texto, lo dice con una lista vacía.
2. **Las codificaciones son las del estándar de la web**, con su nombre: 39, las que sabe leer la
   plataforma. Un nombre que no es ese se rechaza, y el error dice cuál escribir.
3. **Al registrar el conector, se rechaza lo que no tiene sentido**, con un error que dice qué falta
   y dónde: un tipo de texto sin codificación, una codificación que no se conoce o repetida, un tipo
   repetido o que no está entre los aceptados, o que falte la lista.
4. **Al completar una subida**, lo que el conector dice que es texto se revisa como hoy, con sus
   codificaciones. Lo que no, pasa sin esa revisión y lo revisa el conector al leerlo. Un `.xlsx`
   ya no se rechaza como "no es texto".
5. **La suite de conformidad** comprueba, para todo conector, que lo que sube su prueba calce con
   lo que declara.
6. **El contrato pasa a la versión 3.** Un conector escrito para la 2 no se registra. No hay nada
   guardado que convertir.

Lo que el plan no fijaba y elegí, cada uno con su alternativa:

- **Una lista por tipo de archivo** (recomiendo). La alternativa, un objeto `{ csv: [...] }`, se
  lee más corto, pero un tipo repetido desaparece sin aviso.
- **Las 39 codificaciones del estándar** (recomiendo). La alternativa es una lista corta
  (`utf-8`, `utf-16le`, `utf-16be`, `windows-1252`): menos que mantener, pero la plataforma elegiría
  por el conector, y sumar una después es otro cambio. Agregar no rompe a nadie; quitar sí.
- **La regla de qué es texto pasa al contrato** (propuesta, recomiendo), para que la suite use la
  misma de la plataforma. La alternativa es dejarla en la app y que la suite no mire el contenido.
- **Un archivo cuyo tipo el conector instalado ya no acepta, al completarlo, se quita** con "este
  tipo de archivo no se acepta" (propuesta, recomiendo). La alternativa es dejarlo pasar sin revisar.
- **La comprobación va dentro de `manifest`** y no como una comprobación nueva, para que ninguna
  prueba del conector de archivos cambie.

## Cambios de la revisión

Revisión propia (2026-11-22), en otra sesión y desde cero, con Fable 5.2
(`claude-fable-5-2`) y esfuerzo alto. La condición de terminada se cumple. Un hallazgo grave, **de
mantenimiento** (es de la suite: no pierde ni corrompe datos ni abre un acceso), arreglado en el PR
de revisión con dos pruebas que fallan sin el arreglo. No cambia ninguna de las cinco elecciones
que aprobó el equipo. Los menores van a un issue.

**El grave: la comprobación de la suite se pasaba sin mirar nada, por dos caminos.**

1. **Un conector que declara subidas y cuyo arnés no sube nada.** `assertUploadsFit` miraba solo lo
   que el arnés subía (`checks.ts:297` antes de la revisión, `if (upload === undefined) continue`):
   si no subía nada, `manifest` pasaba en silencio. Era el caso de `memory-rows`, que declara
   `upload` y cuyo arnés leía todo de su catálogo. De los 9 arneses de
   `pnpm conformance:connectors`, solo el del conector de archivos ejercitaba la comprobación. La
   guía ya decía que "una omisión sin razón no pasa".
2. **Lo subido para una tabla sin ruta no se miraba.** Para no leer una tabla de nombres raros que
   la fuente no pudo crear, se saltaba toda tabla cuyo `path` diera `undefined` (`checks.ts:286`
   antes de la revisión). Eso saltaba también lo que el conector sí lee. Medido con el conector de
   archivos: con el arnés sin ruta para `long` y esa tabla subida como `long.json`, una extensión
   que el conector no acepta, la suite entera pasaba (12 pasadas, 0 fallas).

_Arreglo_ (`packages/connectors/src/conformance/checks.ts`):

- Las dos tablas que la suite lee de un conector `tabular` o `api` (`types` y `long`,
  `READ_TABLE_KEYS`) se miran siempre, tengan ruta o no. El salto por "sin ruta" queda solo para las
  dos de nombres raros, que son las únicas que el arnés puede no crear.
- Si el manifiesto declara `upload` y ninguna de esas dos llega subida, `manifest` falla y dice qué
  hacer. La lectura lenta no cuenta: de ella no se lee el contenido.
- El arnés de memoria sube `long` como CSV cuando su conector declara subidas
  (`packages/connectors/src/testing/memory-harness.ts`). Con eso `memory-rows` pasa las mismas
  comprobaciones que antes, ahora con una lectura por archivo subido.

_Pruebas_ (`conformance.test.ts`): "un conector que declara subidas y cuya fuente de prueba no sube
nada no pasa" y "lo que se sube para una tabla que la suite lee se mira aunque no tenga ruta". Las
dos fallan con el código de antes. Quitando cada línea del arreglo, alguna prueba da rojo.

**Es una obligación nueva del arnés, y es propuesta de la revisión.** Quien declara `upload` sube al
menos una de las dos tablas que la suite lee. No estaba en lo que aprobó el equipo. Hoy solo cambia al
conector de mentira; el de archivos ya subía las cinco. La guía lo dice en el paso 4 y en la
sección 5.

**Lo que la revisión midió y se sostiene**

- **Las cuatro cuentas del PR se reproducen.** Con el `manifest.ts` de antes fallan las 8 pruebas
  de la app; con la revisión de `files.ts` devuelta a la de antes, 7 de las 8; sin la ampliación de
  `manifest`, 5 de las 8 del `describe` nuevo; y `pnpm conformance:connectors` da 9 arneses y 0 con
  falla.
- **Rompiendo a propósito cada regla, da rojo.** 34 cambios, uno por vez: la extensión de un
  nombre (primer punto en vez del último, sin minúsculas), la regla de texto (`fatal`, la lectura en
  continuo, los controles, saltar una codificación desconocida, los 8 KiB), `uploadKindOf`, cada
  rechazo de la declaración, que `text` tenga valor por defecto, que `parseManifest` pierda `text`,
  cada falla de la suite, y en `files.ts` revisar todo como texto, fijar las codificaciones, dejar
  pasar una extensión no aceptada y rechazar sin quitar la subida. Sobrevivieron dos, que van como
  menores (abajo, el 1 y el 3).
- **Nombres engañosos, por `startUpload` y `completeUpload` con la base y el disco.** Un zip
  llamado `a.xlsx.csv` o `.csv` da `not_text`; llamado `a.csv.xlsx` se guarda sin revisar, que es
  lo que el conector declaró. Sin extensión, terminado en punto, o con un espacio de ancho cero
  después de la extensión, `unsupported_extension`. Las mayúsculas valen, y un espacio al final
  (también el duro) se recorta antes de mirar.
- **Nada fuera del conector lee lo guardado como texto.** En `apps/web` y `packages/platform` no
  hay otra lectura de los bytes de una subida: la vista previa y la carga se los pasan al conector.
- **La declaración no tiene atajo.** `defineConnector` es `checkConnector`; los dos pasan por
  `parseManifest`, que devuelve una copia congelada, y `uploadSourceOf` lee esa copia.
- **Nada guardado depende de la versión.** Ni `packages/db` ni `packages/core` la nombran, y
  `file_upload` no guarda nada de la declaración.

**Las subidas ya guardadas: de mantenimiento, no grave.** Medido con la base y el disco, con un
conector que deja de aceptar `xlsx` después de guardada la subida: la vista previa y la carga le
pasan el archivo al conector igual. Si es un zip, el conector lo rechaza con `configuration`; si su
contenido es texto, se carga como tabla. No pierde ni corrompe datos y no cruza un permiso: lo que
se lee lo lee el conector de la misma conexión. Queda como menor, con lo que dice "Queda abierto".

**Menores, para un issue**

1. **Ninguna prueba fija la lista de las 39 codificaciones** (`uploads.ts:18`,
   `uploads.test.ts:84`). Se reproduce quitando `x-user-defined` de `TEXT_ENCODINGS`: todo queda
   en verde. Quitar una es lo que rompe a un conector que la declara.
2. **Una aserción se compara consigo misma** (`manifest.test.ts:306`). "Lo declarado queda tal
   cual" compara `ROWS.resource.upload` con `ROWS.resource.upload`, no con lo que devuelve
   `parseManifest`. Lo cubre otra prueba ("acepta un manifiesto de cada familia y lo devuelve
   igual"), que es la que da rojo si `parseManifest` pierde `text`.
3. **La condición "sigue abierta y con los mismos trozos" de `rejectUpload` sigue sin prueba**
   (`apps/web/src/server/files.ts:1098`). Quitando `if (!same) throw changedWhileCompleting()`,
   `files-upload-text.test.ts` y `files.test.ts` quedan en verde. Viene del ADR 0079 y
   ahora la comparte el rechazo por extensión.
4. **El error de un conector de la versión 2 dice poco** (`manifest.ts:299`,
   `apps/web/src/server/connectors.ts:36`). Medido con `buildConnectorRegistry` y un conector
   inventado con `contract: 2`: el error es `Invalid connector manifest: contract: Invalid input:
   expected 3`. No dice que el conector se escribió para otra versión, ni su `id`, ni su paquete.
5. **Las subidas ya guardadas** (arriba; `previewUpload` y `loadUpload`, `files.ts:1460` y
   `:1543`, no miran la declaración). Además, la guía (`guia.md:626`) dice "tu conector no ve ese
   archivo" de lo que la revisión de texto rechaza: vale para lo que se completa con la declaración
   de hoy, no para lo que se guardó antes.
6. **La suite mira solo las extensiones que el arnés sube.** El conector de archivos declara tres
   (`packages/connector-files/src/manifest.ts:24`) y su arnés sube solo `.csv`
   (`testing/harness.ts:40`): de `tsv` y `txt` no mira nada. La guía lo dice ahora en la sección 6.
7. **Dos textos quedaron en la versión 2.** El comentario de `contract.types.test.ts:236` ("El
   contrato es la versión 2") y el ADR 0022, línea 248, que dice que la versión es la 2 sin una
   nota que lleve a este ADR.
8. **Codex no revisó la punta**: su revisión falló (`~/.mixto/codex-estado.sh 364`) y
   no dejó hilos, ni abiertos ni cerrados.
