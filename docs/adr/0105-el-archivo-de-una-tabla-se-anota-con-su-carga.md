# 0105. El archivo de una tabla se anota con su carga

Fecha: 2026-11-22. Estado: aceptada, revisada (ver "Cambios de la revisión", al final). Arreglo (N3), que salió de la
revisión propia. Toca una ruta sensible, `packages/platform/src/materialization/`: va con
su revisión propia. Completa el [ADR 0069](0069-la-baja-con-su-fila-y-cancelar-en-el-servidor.md)
(punto 5, el paso de la cuenta) y cumple lo que promete el
[ADR 0040](0040-referencia-de-archivos.md): el archivo se conserva mientras exista su tabla. Lo
marcado como propuesta no estaba pedido.

## Qué pasaba

Para una tabla de archivos, el origen de la carga no vive en su fila de `materialization` sino en
`file_upload` (ADR 0091, punto 3): `tableName` dice qué tabla alimenta el archivo y `load` dice
con qué opciones se leyó. Desde otro cambio, la fila pasa a `ready` en la misma transacción en que el
almacén cambia la tabla. Pero `loadUpload` (`apps/web/src/server/files.ts`) anotaba el archivo
después, en otra transacción (`linkUpload`). Si el proceso moría entre las dos:

- la tabla y su fila eran las de `b.csv`, y `listFiles` seguía diciendo que venía de `a.csv`;
- `b.csv` quedaba como archivo que espera (`tableName` nulo), y la limpieza lo borraba pasadas 24
  horas: se perdía el archivo de una tabla que existe, lo que el ADR 0040 promete no hacer;
- "cargar de nuevo" con lo que la pantalla muestra (el archivo, sus opciones) volvía a poner los
  datos de `a.csv`, sin avisar.

Pasaba igual con una primera carga: la tabla quedaba lista sin archivo anotado.

## Decisión

### 1. `materialize` recibe un paso más: `onReady`

```ts
type MaterializedStep = (tx: DatabaseExecutor, record: MaterializationRecord) => Promise<void>;
// MaterializeRequest.onReady?: MaterializedStep
```

`materialize` lo corre dentro del paso de la cuenta (`account`, ADR 0069), que el almacén ejecuta
en la misma transacción en que cambia la tabla: después de dejar la fila `ready` y de anotar la
auditoría, con la fila como quedó. Lo que anote se confirma o se deshace junto con la tabla y su
fila. Si el paso falla, el almacén deshace todo, la carga falla con ese error y el `catch` de
`materialize` deja la fila `failed` con lo de antes intacto (la misma ruta que una muerte después
del paso, que ya probaba otro cambio).

- **Es opcional.** Sin él, `materialize` hace lo mismo que antes: la API (ADR 0091) y el refresco
  no lo pasan y no cambia nada para ellos.
- **Contrato del paso**, escrito en el tipo: corre dentro de la transacción del almacén, así que
  debe ser corto, tocar solo la base de la app (por `tx`) y no esperar a nada de afuera; lo lento
  va después de que `materialize` vuelve. Los candados: el de `files.ts` toca solo
  filas de `file_upload` y `file_upload_gc`. Las demás operaciones que toman filas de
  `file_upload` con candado (`holdStoredUpload`, `renewUploadHold`, `releaseUploadHold`, `putPart`,
  `discardUpload`, `deleteUpload` y la limpieza) las toman cada una en su transacción y no piden
  `materialization` ni el candado del almacén dentro de ella; `removeTable` quitaba la tabla en una
  transacción y los archivos en otras (desde la revisión los suelta en la de la baja: ver "Cambios
  de la revisión", grave 2). Si algún día se cruzaran, Postgres corta una de las dos; si
  fuera esta, la carga se deshace entera, sin perder ni corromper nada.

### 2. `files.ts` anota el archivo ahí

`linkUpload` ahora recibe la transacción y solo toca la base: borra las filas de los archivos
anteriores de esa tabla (de esta conexión, ADR 0064), deja anotada la carpeta de cada uno en
`file_upload_gc` y anota `tableName` y `load` en el archivo nuevo. Los archivos anteriores se leen **con candado**
(`for update`, en orden de id) y, ya tomados, solo cuentan los que siguen siendo de esa tabla: si
otra carga acaba de pasar uno a otra tabla, esta espera a que termine y no lo borra (el archivo
de una tabla que existe). Los objetos de los archivos
sueltos se borran después, con la carga ya confirmada (`deleteReplacedUploads`). Si eso falla o el
proceso cae, la cola de `file_upload_gc`, ya anotada en la misma transacción, los recoge: no se
pierde nada de lo que debe quedar, solo tarda en irse lo que debe irse.

### 3. Si el archivo ya no se puede anotar, la carga no cambia la tabla (propuesta)

Antes, el `update` del archivo nuevo no revisaba que hubiera tocado una fila: si el archivo ya no
estaba, la tabla cambiaba igual y quedaba sin archivo. Ahora el `update` exige que el archivo
exista y no esté en descarte (`discardingAt` nulo) y falla con `not_found` si no: la carga se
deshace entera. No debería pasar (la subida está tomada por la carga mientras corre, con su
arriendo renovado), pero la suposición ya no se apoya en callar: si falla, la tabla sigue siendo
la de antes, con su archivo.

## Qué se supone y qué pasa si falla

- **Se supone** que el paso de la cuenta corre una sola vez y dentro de la transacción del
  almacén (ADR 0069, comprobado por la suite de conformidad). Si un almacén corriera el paso fuera
  de la transacción o sin ella, `materialize` ya lo dice (`internal`); el paso de `files.ts` no
  agrega suposiciones.
- **Se supone** que el arriendo de la subida impide que la limpieza o un descarte la toquen
  mientras se carga. Si falla, el `update` con `discardingAt` nulo lo detecta antes de confirmar.
- **Si la respuesta de la confirmación se pierde**, `materialize` ya revisa que la fila quedó
  `ready` con este número de carga y la da por terminada: como el archivo se anotó en la
  misma transacción, también quedó anotado.
- Nunca queda la tabla de una carga con la anotación de otra, ni se borra el archivo que alimenta
  una tabla que existe, en ningún punto de muerte: antes de confirmar, todo es lo de antes; después,
  todo es lo nuevo. Lo único que puede quedar a medias es el borrado de los objetos del archivo
  anterior, que la cola termina.

## Alternativas vistas

- **Anotar el archivo antes del cambio de tabla.** Mueve la ventana al otro lado: si el proceso
  muere, el archivo nuevo dice alimentar una tabla que sigue siendo la anterior, y "cargar de
  nuevo" cargaría un archivo que la tabla no tiene. No cierra nada.
- **Pasar el origen a la fila de `materialization`** (una columna con el archivo). Haría que la
  tabla y su origen siempre se confirmen juntos sin paso extra, pero cambia el ADR 0091 (punto 3),
  pide una migración y mueve la limpieza y `listFiles` a leer de otro lado. Es más grande que este
  arreglo y no da más que el paso; si más conectores guardan origen fuera de `materialization`, se
  puede volver a mirar.
- **Un paso de reparación al arrancar** que vuelva a anotar los archivos. Arregla el síntoma
  después de que ya pasó, y entre medio la limpieza puede borrar el archivo.

## Para las tareas que siguen

- Quien sume otra cosa que deba confirmarse junto con la tabla (otro origen, un índice) la pone en
  `onReady`, no después de `materialize`. Si no cabe en una transacción corta, no es de este paso.
  Lo que deba irse junto con la tabla va en `onRemoved`, el paso espejo de la baja (revisión).
- Las dos cosas que el constructor dejó aquí como abiertas (quitar una tabla en dos tiempos, y
  cargar en otra tabla un archivo ya anotado) las reprodujo y las cerró la revisión: ver "Cambios
  de la revisión".

## Cambios de la revisión

Revisión propia (2026-11-22), en otra sesión y desde cero, con Fable 5.2
(`claude-fable-5-2`) y esfuerzo alto. La condición de terminada se cumple: sus tres
pruebas fallan con el código de antes (6 de las 8 de `files.test.ts` fallan contra `files.ts` y
`service.ts` de main) y cada rotura a propósito da rojo. El paso corre de verdad en la transacción
del almacén, con su misma conexión. Las dos cosas que el PR dejó en "Queda abierto" se reprodujeron
y son hallazgos graves: rompen la misma promesa del ADR 0040 que el issue. Se arreglaron en el PR
de revisión, dentro de los dos archivos que el PR ya tocaba, cada una con pruebas que fallan sin el
arreglo.

**Grave 1, de la fase: un archivo ya anotado se cargaba en otra tabla, y después se borraba el
archivo de una tabla que existe.** `loadUpload` no miraba `tableName`. No hacía falta que muriera
nada, y se llegaba desde la pantalla: "Cargar de nuevo" con el nombre cambiado manda el mismo
archivo, otra tabla y sin `replaces` (`components/files/file-preview.tsx`).

- _Reproducción:_ cargar `a.csv` en `pedidos`; cargar `a.csv` en `otra`. `pedidos` queda sin
  archivo (`listFiles` la muestra sin él y ya no ofrece "Cargar de nuevo") y `a.csv` dice alimentar
  `otra`. Quitar `otra`, o reemplazarla con `b.csv`, borra `a.csv`: `pedidos` existe y su archivo
  ya no.
- _Clasificación:_ de la fase, por el criterio con que se clasificó otro cambio (se borra el archivo
  que el ADR 0040 promete conservar mientras exista su tabla). Si solo cuentan como datos las filas
  que se consultan, es de mantenimiento: ninguna fila se pierde. Decide el orquestador.
- _Arreglo_ (`files.ts`), **propuesta de la revisión** (rechazar no estaba pedido; es lo que
  cabe sin cambiar la forma de `file_upload`): un archivo alimenta una sola tabla, así que uno que
  ya alimenta una solo se vuelve a cargar en esa. Cargarlo en otra responde `conflict` con motivo `in_use` y la tabla
  (el mismo motivo con que `discardUpload` rechaza descartarlo). Lo decide el `update` de
  `linkUpload`, **dentro de la transacción de la carga** y con la fila tomada (`table_name` nulo o
  igual a la tabla): vale también si otra carga anotó el archivo mientras esta lo leía. `loadUpload`
  lo dice además antes de leer nada, para no recorrer el archivo en vano; quitando esa revisión de
  entrada las pruebas siguen en verde, porque la que decide es la de la transacción.
- _Pruebas_ (`files.test.ts`): "cargarlo con otro nombre se rechaza, y la primera tabla sigue con su
  archivo" y "si otra carga lo anota mientras esta lo lee, esta no se lo lleva". Sin la condición
  del `update`, la segunda da rojo; sin el arreglo, las dos.
- _Qué cambia para la persona:_ en "Cargar de nuevo", cambiar el nombre ya no crea una segunda
  tabla del mismo archivo; la carga se rechaza. La pantalla todavía no tiene un texto propio para
  ese rechazo (menor 1). Para tener dos tablas del mismo contenido se sube el archivo otra vez.
  Permitirlo de verdad pide que un archivo pueda alimentar varias tablas (otra forma de
  `file_upload`, con migración): no es de este arreglo.

**Grave 2: quitar una tabla soltaba su archivo en otro tiempo.** `removeTable` quitaba la tabla y
su fila (una transacción) y después buscaba y borraba los archivos que la alimentaban.

- _Reproducción y clasificación:_
  - Si el proceso muere en medio, o si el almacén de archivos no responde justo entonces (ahí no
    muere nada), el archivo queda con el `tableName` de una tabla que no existe: `listFiles` no lo
    muestra, `discardUpload` lo rechaza (`in_use`) y la limpieza no lo recoge nunca, tampoco si ya
    quedó marcado "en descarte", porque solo mira los que no tienen tabla. Corrido a 30 días: sigue
    ahí, con sus trozos. No pierde datos ni abre un acceso: **de mantenimiento** (lo que la persona
    pidió borrar queda guardado sin plazo).
  - Si entre los dos tiempos otra petición carga el mismo archivo como tabla nueva, la baja sigue y
    borra el archivo de esa tabla nueva, que existe. Es la promesa del ADR 0040: **de la fase** por
    el mismo criterio, aunque la carrera es estrecha y pide llamar a la API a mano (la pantalla no
    ofrece ese archivo).
- _Arreglo:_ el espejo de `onReady`. `removeMaterialization` recibe un paso opcional
  `onRemoved(tx, fila)` (`RemovedStep`, `service.ts`) que corre dentro del paso de la cuenta de la
  baja, en la transacción en que el almacén quita la tabla, después de borrar la fila y de anotar la
  auditoría. Si falla, la tabla y la fila vuelven. Sin él, la baja es la de siempre: los demás que
  la llaman (`dropEmptyFailure`, `removeConnectionFiles`) no lo pasan. `removeTable` suelta ahí los
  archivos de la tabla (`releaseTableUploads`, `files.ts`): quedan sin tabla y "en descarte"
  (`table_name` y `load` nulos, `discarding_at` puesto, arriendo en cero). Desde que eso se
  confirma, ninguna vista previa ni carga los toma (`holdStoredUpload` y el `update` de `linkUpload`
  rechazan un archivo en descarte) y la limpieza de siempre los termina en su vuelta siguiente,
  sin esperar las 24 horas. El borrado de los objetos sigue después, fuera de la transacción, con
  `deleteUpload`, que anota quién lo pidió.
- _Candados:_ el paso toma filas de `file_upload` dentro de la transacción de la baja, que ya
  tiene el candado de la conexión, igual que `linkUpload` en la de la carga. Las dos van en serie
  por ese candado, y nadie que tome una fila de `file_upload` pide después la fila de la cuenta ni
  el candado del almacén. La espera tiene el plazo de la transacción del almacén (`lock_timeout`).
- _Pruebas:_ en `files.test.ts`, "si el proceso muere justo después de quitar la tabla...", "si el
  almacén de archivos no responde al quitar la tabla...", "una carga del mismo archivo entre la
  baja y el borrado no deja una tabla sin su archivo" y "si la baja se deshace después de soltar el
  archivo, la tabla y su archivo siguen como estaban"; en `service.test.ts`, tres del paso (corre
  con la fila ya quitada y se confirma con la baja; si falla, todo vuelve; una baja que no quita
  nada no lo corre). Con `removeTable` como antes fallan las cuatro; sin llamar al paso, esas cuatro
  y dos de las tres.

**Qué se supone y qué pasa si falla** (de la revisión). Que un almacén corre el paso de la cuenta
de la baja dentro de su transacción (ADR 0069). Uno que no lo corriera ya falla (`internal`). No
hay instalaciones, así que no quedan archivos anotados a tablas que no existen de antes del
arreglo; si los hubiera, cargar una tabla nueva con ese nombre los suelta (`linkUpload`), y
borrar la conexión también.

**Lo que se comprobó y no cambió.**

- _La espera con plazo._ Con la fila de `a.csv` tomada por otra transacción que no la suelta y un
  almacén con `lockTimeoutMs` de 400 ms, la carga falló a los 665 ms, la tabla, su fila y su archivo
  quedaron como antes, y la carga siguiente pasó.
- _La limpieza a la vez que la carga._ Corrida entera justo antes del paso (archivo viejo, arriendo
  vencido): borra el archivo, el paso lo detecta y la carga se deshace (`not_found`). Corrida
  después del paso y antes de confirmar: se salta la fila tomada y no borra nada.
- _Los otros que llaman a `materialize`_ (la API, el refresco) no pasan el paso, y ninguna prueba
  suya cambió. El PR solo suma pruebas: no afloja ninguna.
- _Codex_ falló al revisar la punta (límite de uso) y no dejó hilos.

**Dos correcciones a lo que dice este ADR.**

- _Contra quién protege el candado de los archivos anteriores_ (punto 2). La carrera que nombra,
  "otra carga acaba de pasar uno a otra tabla", no se da entre dos cargas: las dos son de la misma
  conexión, y el almacén de Postgres hace en serie sus cambios de tabla con el candado de la
  conexión. Además, desde la revisión, un archivo anotado ya no pasa a otra tabla. El candado se
  queda: ordena la carga con quien toma esas filas por fuera de un cambio de tabla (un arriendo, un
  borrado), y no cuesta nada. Su prueba simula la carrera con una transacción a mano.
- _Las roturas a propósito._ Sin llamar a `onReady` fallan las 8 de `files.test.ts` y 2 de las 5 de
  `service.test.ts` (el PR y la bitácora dicen 6 de 7). Las demás dan lo que dicen: con
  `linkUpload` sobre `deps.db`, 4 de 8; sin el candado, 1 de 8; con el paso después del cambio de
  tabla en una transacción propia, 6 de 8 y 1 de 5.

**Menores (van a un issue, no se arreglan aquí).**

1. La pantalla no tiene texto propio para el rechazo `in_use` de una carga: "Cargar de nuevo" con
   el nombre cambiado muestra el error genérico. Falta la clave de idioma (es, en) y su caso en
   `lib/file-upload.ts`, o dejar fijo el nombre al cargar de nuevo, como hace la pantalla de
   recursos.
2. Si el paso de `files.ts` espera un candado más que el plazo, la carga falla con el error crudo
   del controlador (`internal`, un 500) y no con uno que invite a reintentar. No pierde nada.
3. `removeTable` responde con error cuando el almacén de archivos no contesta, aunque la tabla ya
   se quitó y el archivo quedó para la limpieza; y lo que termina la limpieza se anota como
   `file_upload.expired`, sin persona, no como `file_upload.deleted` de quien quitó la tabla.
4. Al reemplazar una tabla, `linkUpload` suelta el archivo anterior aunque una vista previa lo esté
   leyendo (no mira su arriendo): esa vista previa falla con `internal`. Es de antes.
5. La prueba de la carrera del candado espera en un bucle sin plazo propio: si la carga terminara
   sin esperar el candado, da rojo recién por el plazo de la prueba, con una transacción abierta.
6. El PR y la bitácora dicen "6 de 7" para la rotura "sin llamar a `onReady`"; son 8 de 8.
