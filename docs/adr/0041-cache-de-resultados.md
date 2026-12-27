# 0041. Caché de resultados: llave, políticas, espera compartida y resultados grandes

Fecha: 2026-11-18. Estado: propuesta del constructor, revisada en frío el 2026-11-18 (ver
"Cambios de la revisión", al final), pendiente de que el equipo la apruebe. Tarea 10 de F1. Lo
marcado como propuesta no estaba pedido.

Lo pedido: la caché del motor de consultas, con su llave, cuatro políticas (sin caché, por
duración, hasta una hora del día, manual), espera compartida entre instancias, compresión y
resultados grandes al almacenamiento de archivos. Queda terminada cuando veinte peticiones
simultáneas producen una sola consulta con dos instancias. Y tiene que cumplir las reglas de
caché del contrato de acceso a datos (ADR 0032).

## Decisión

### Dónde vive cada pieza

- **`@mixto/core`:** la política (`cache-policy.ts`): su forma, su validación y cuál rige.
- **`@mixto/query`:** cuándo vence un resultado (`cache-expiry.ts`), porque "hasta una hora del
  día" necesita la zona horaria y el calendario que ya usa el analizador.
- **`@mixto/platform`:** el almacenamiento y la espera (`createResultCache`). No sabe qué es un
  resultado: guarda un valor JSON bajo una llave que arma quien llama. Usa los adaptadores de
  caché y de archivos de F0 (ADR 0012): no suma ninguna dependencia, y sirve con cualquier
  adaptador que pase la suite de conformidad.
- **`apps/web`:** la llave y qué se guarda (`query-cache.ts`), el paso 5 del motor
  (`query-run-cache.ts`) y elegir la política (`cache-settings.ts` y sus rutas).

### La llave (reglas del ADR 0032)

El resumen SHA-256 de: el espacio, la conexión, el dataset, el número de su versión, la huella
de la consulta, los cuatro límites con que corre, el estado de la conexión y las generaciones de
invalidación. Cumple las tres reglas del contrato:

1. **Lleva la huella entera** (`queryFingerprint`: valores, variables de contexto usadas y la
   decisión de acceso de quien pide, por alcance y no por persona), más el dataset y su versión.
   No quita nada ni arma por su cuenta la parte del acceso. Suma lo que sigue:
   - la **conexión**, porque `updateDataset` mueve un dataset sin cambiar su versión;
   - el **estado de la conexión** (conector, versión de sus datos, datos que no son secretos y
     una huella de los secretos sellados, sin abrirlos, que da la bóveda): cambiar a dónde
     apunta una conexión o su credencial cambia la llave, sin enganchar nada en
     `updateConnection`; el nombre no cuenta (los secretos, desde la revisión);
   - los **cuatro límites**: un resultado cortado a menos filas no le sirve a quien pide más;
   - la **generación** de invalidación (abajo).
2. **Se guarda solo lo que devuelve `executeQuery`** con esa misma decisión: columnas (con
   `masked`, que pide el ADR 0038) y filas ya filtradas. Nunca filas crudas.
3. **La decisión se toma en cada pedido, antes de buscar**: `runQuery` calcula la decisión de
   acceso y la huella antes del paso 5. Un cambio de política o de valores cambia la llave en el
   pedido siguiente; no hace falta invalidar para estar correcto.

**Qué entra a la caché:** solo la versión publicada de un dataset. Un borrador y una consulta
suelta (SQL libre) corren como antes, tras `assertFullConnectionAccess` (propuesta): quien edita
quiere ver lo que escribió, y el SQL libre no pasa por una decisión que se pueda compartir.

### Las cuatro políticas

Se eligen por dataset, con un valor por defecto por conexión y otro por instalación
(`QUERY_CACHE_DEFAULT_SECONDS`, por defecto 0). Rige la del dataset; si no tiene, la de su
conexión; si tampoco, la de la instalación. **Sin ninguna, no hay caché: todo como antes.**

| Política   | Vale                                                        |
| ---------- | ----------------------------------------------------------- |
| `none`     | Nunca: siempre consulta la fuente                           |
| `duration` | N segundos desde que se guardó (de 1 segundo a un año)      |
| `daily_at` | Hasta la próxima vez que el reloj del espacio marca `HH:MM` |
| `manual`   | Hasta que alguien la invalide, con un tope de vida          |

- **La política de hoy decide.** Cada resultado guarda cuándo se guardó, y su vigencia se mide al
  leerlo con la política que rige en ese momento. Acortarla vence de inmediato lo que ya no
  valdría; poner "sin caché" deja de servirlo (propuesta).
- **`daily_at` y los cambios de hora.** Una hora que no existe ese día vence cuando termina el
  salto del reloj, en la primera hora que existe después (con un salto de 02:00 a 03:00, las
  02:30 vencen a las 03:00; lo decidió el equipo el 19-nov-2026, y lo hizo el arreglo); una
  que ocurre dos veces vale en la primera si no pasó, y si no en la segunda. La zona es la del
  espacio (`workspace.timezone`); nada va fijo.
- **Tope de vida (`QUERY_CACHE_MAX_AGE_HOURS`, 720 por defecto).** Nada vive más que esto, ni
  con `manual`: lo que nadie invalida no se acumula para siempre (propuesta).
- **Dónde se guarda:** columnas llanas `cache_policy`, `cache_seconds` y `cache_daily_at` en
  `dataset` y en `connection` (migración 0024, antes 0022; ver "Integración con las tareas 11 y 17"), no un documento: son tres datos que la base
  revisa con una restricción, y no hay forma que cambie. Vacías significan "hereda".
- **Cambiarla** deja un `dataset.updated` o `connection.updated` en la auditoría, con su antes y
  su después. Rutas: `GET` y `PUT /api/w/[slug]/datasets/[id]/cache` y `.../connections/[id]/cache`.
  El editor la muestra en la pestaña Caché, con cuál rige y de dónde sale. Pedir cambiarla es
  `query.edit` (dataset) o `connection.manage` (conexión).

### Invalidar

La caché no borra por prefijo, así que invalidar es cambiar una **generación**: un valor al azar
por alcance (espacio, conexión o dataset) que va dentro de la llave. Lo guardado con la
generación vieja queda sin llave que lo encuentre y se va por su vencimiento. Una consulta que
ya había partido cuando se invalidó guarda con la generación vieja: nadie lo ve. La generación
vive lo que el tope de vida más una hora, así que volver al valor inicial no revive nada.
`invalidateQueryCache` es la función; **sus rutas, su auditoría y su pantalla son de la tarea 19**.

### Espera compartida entre instancias

Quien no encuentra el resultado reclama la llave con `Cache.setIfAbsent` (nuevo en el contrato
de la caché, con su caso en la suite de conformidad): atómico en la base, también entre
instancias (una sola sentencia `insert … on conflict … where vencido`). Quien gana calcula; los
demás esperan **mirando la caché** cada 40 a 250 ms, sin tomar una conexión ni abrir una
transacción (con un candado de la base, veinte esperando agotarían el grupo de conexiones).

- Quien gana **vuelve a mirar la caché** antes de calcular: otro pudo terminar justo antes.
- El reclamo **vence solo** (15 s) y quien calcula lo **renueva**, solo si sigue siendo suyo (ADR
  0075): si su proceso muere, otro lo toma en segundos; uno lento no es robado.
- Si quien calcula **falla**, no se guarda nada (un error no se comparte) y los demás vuelven a
  reclamar: uno calcula y el resto sigue esperando, cada uno con su plazo.
- Cada espera tiene el **plazo de la consulta** (`limits.timeoutMs`, error `timeout` de la
  fuente) y la **señal** de quien pidió (cancelar, 409): esperar a otro cuenta como esperar a la
  fuente, y quien se va no corta al que calcula. Si quien esperaba toma el turno, va a la fuente
  con lo que le queda de ese plazo, no con uno nuevo: ninguna petición pasa de su límite
  (desde la revisión).
- Cada petición **autoriza, anota su propia ejecución** (`from_cache` y sin `bytes_read`) y
  revisa el esquema (ADR 0038) con las columnas guardadas: la caché no esconde un cambio de la
  fuente.
- **Nada del almacenamiento falla una consulta.** Si leer, guardar o reclamar falla, se anota y
  se sigue como si no hubiera caché.

### Compresión y resultados grandes

El resultado se guarda como JSON comprimido con gzip (`node:zlib`, sin dependencias). Hasta
`QUERY_CACHE_INLINE_MAX_KB` (256 por defecto, ya comprimido) va en la entrada de la caché, en
base64; desde ahí va al almacenamiento de archivos (`qres/<espacio>/<huella>.json.gz`) y en la
caché queda solo la referencia, con su tamaño y su SHA-256. Se escribe primero el archivo y
después la entrada: una entrada siempre apunta a algo que existe. Un archivo que falta, cambió
o no se descomprime es **un fallo de caché, no un dato**: se vuelve a calcular. La limpieza
horaria borra los archivos cuya entrada ya no existe (`pruneResultFiles`).

## Propuestas (no estaban pedidas)

- Solo la versión publicada entra a la caché.
- La política de hoy decide la vigencia de lo ya guardado.
- Tope de vida con `QUERY_CACHE_MAX_AGE_HOURS` (720 horas) y `QUERY_CACHE_INLINE_MAX_KB` (256).
- Invalidar por generación en la llave, no por borrado.
- Mejora al contrato de la caché: `setIfAbsent` (y, desde el ADR 0075, `renewIfOwner` y
  `releaseIfOwner`).
- Valor por defecto por instalación como un número de segundos (`QUERY_CACHE_DEFAULT_SECONDS`),
  y no una política completa.
- La respuesta suma `expiresAt` (cuándo vence lo guardado) y el editor lo muestra.

## Lo que no cubre

- **Invalidar a mano** (rutas, auditoría, pantalla) y el **precalentado**: tarea 19. Hoy una
  política manual se renueva cambiando la versión, la conexión o con `invalidateQueryCache`.
- **Servir lo vencido mientras se refresca** (el "servir y refrescar" del plan): no está. Hace
  falta una política de refresco que la tarea 19 o F4 decidan.
- **La interfaz de la política por defecto de una conexión:** la ruta está; la pantalla de
  conexiones no la muestra todavía.
- **Una consulta con `{{now}}` casi no se beneficia:** `now` va en la huella con precisión de
  segundo y cambia la llave.
- **Si quien calcula falla, los demás se turnan** a calcular y fallar. Cada uno tiene su plazo,
  pero una fuente que tarda en fallar hace esperar a quien venga detrás. No se guarda el error.
- **Con `CACHE_DRIVER=memory` la espera es de esa instancia**, porque esa caché es del proceso.
  La configuración ya impide usarla con varias instancias.
- **Un resultado guardado puede vencer su archivo en una ventana de milisegundos** si la limpieza
  corre justo entre escribir el archivo y la entrada: se vuelve a calcular.

## Para la revisión

La llave lleva revisión reforzada (una llave mal armada muestra los datos de una persona a otra).
Qué mirar: que `queryFingerprint` entre entera (`query-cache.ts`, `queryCacheDigest`); que la
decisión de acceso se tome antes de `planCache` (`runQuery`); que no haya otro camino a la caché
sin pasar por `runQuery`; y que lo que se guarda sea `toStored(result)` y nada más.

## Cómo se prueba

- `packages/core/src/cache-policy.test.ts`: forma, validación, columnas y cuál rige.
- `packages/query/src/cache-expiry.test.ts`: las cuatro políticas, la hora del día en cinco
  zonas y los cambios de hora (salto adelante y atrás, en América y en Europa). Desde otro cambio,
  también los bordes del salto adelante, uno de media hora (Lord Howe) y un día entero que no
  existió (Apia, 2011).
- `packages/platform`: `setIfAbsent` en la suite de conformidad (también veinte reclamos a la
  vez, un solo ganador, contra Postgres) y `result-cache.test.ts` (29 tras la revisión):
  compresión, lo grande a archivos (disco y un servicio S3 si hay `TEST_S3_*`), un archivo
  dañado, vigencia, tope de vida, veinte peticiones con dos cachés, fallo de quien calcula, un
  reclamo huérfano, plazo, cancelación, fallos del almacenamiento y limpieza de archivos.
- `apps/web/src/server/query-cache.test.ts`, con la base de verdad, dos instancias (dos grupos
  de conexiones, dos cachés) y una fuente de mentira que cuenta consultas:
  - **La condición:** veinte peticiones simultáneas de dos instancias producen una sola consulta
    a la fuente y las veinte reciben el mismo resultado; el control con "sin caché" da veinte.
  - **Las cuatro políticas**, la herencia dataset, conexión, instalación, y acortar la política.
  - **Reglas del ADR 0032:** alcance distinto no comparte (cuatro personas, cuatro alcances); dos
    con el mismo alcance sí; el comodín no es la lista completa; un cambio de valor, de región o
    de clase de columna se ve en el pedido siguiente; lo guardado ya viene filtrado; sin política
    de acceso las personas comparten y la huella no cambia; el SQL libre sigue pidiendo acceso
    completo.
  - La versión nueva, volver a una anterior, mover el dataset, cambiar la conexión, los límites,
    los parámetros, lo grande a archivos, la caché caída y quien deja de esperar.
- `apps/web/src/server/cache-settings.test.ts`, `lib/dataset-client.test.ts` y
  `components/datasets/datasets-ui.test.tsx`: elegir la política, sus permisos y su auditoría.
- `packages/db/src/schema.test.ts`: la restricción de las tres columnas.

## Cambios de la revisión

Revisión en frío en otra sesión (2026-11-18), con el modelo revisor del plan; la llave, con la
revisión reforzada que pedía este ADR. **La llave resistió:** no se encontró una forma de que
dos personas con distinto alcance, o la misma antes y después de un cambio de regla, compartan
una entrada. Se revisó: la huella entra entera y con la decisión de acceso tomada en el mismo
pedido; la llave se arma con `JSON.stringify` de campos fijos (sin choques por cómo se escribe);
un número de parámetro que no es finito no llega a la huella (el analizador lo rechaza); el
número de versión no se reusa (una versión no se cambia ni se borra sola, lo impide la base, y
se va solo con su dataset, cuyo identificador no vuelve);
nada fuera de `runQuery` lee la caché ni los archivos `qres/`. La condición queda demostrada de
verdad (abajo, las defensas quitadas de a una).

Lo que cambió, cada cosa con su prueba escrita antes, que falló sin el arreglo:

1. **La credencial de la conexión entra en la llave.** El estado de la conexión no cambiaba si
   se cambiaba solo un secreto: con la política manual, lo que respondió la cuenta anterior se
   seguía entregando hasta el tope de vida (30 días), y la invalidación a mano no existe hasta
   la tarea 19. Hoy es casi inocuo (en Postgres el usuario, que sí cuenta, es un dato legible),
   pero en una bodega con cuenta de servicio (la tarea 15, ya en main) o en una API con ficha la
   credencial decide qué se ve. Ahora entra una huella (SHA-256) de los secretos tal como están
   sellados, sin abrirlos. La calcula la bóveda (`sealedSecretsStamp` en `connection-vault.ts`),
   que sigue siendo el único módulo que lee esa tabla (lo exige `connection-boundary.test.ts`,
   que la primera versión de este arreglo rompía), y se la pasa `runQuery`, que ya la usa para
   abrir la conexión; se pide solo si la política guarda algo. Como el sellado lleva un
   número al azar, volver a escribir la misma contraseña, o rotar la llave maestra, también
   cambia la llave: se recalcula una vez, que es el lado seguro. Cambia una decisión del
   constructor ("el estado ignora los secretos"). Prueba: cambiar la contraseña con
   `updateConnection` ya no sirve lo guardado (antes lo servía).
2. **Esperar a otra petición cuenta en el tiempo de la consulta.** Quien esperaba y después
   tomaba el turno (porque quien calculaba falló o se fue) volvía a tener su tiempo entero: una
   petición podía durar dos veces `QUERY_TIMEOUT_SECONDS`, y en modo serverless eso puede pasar
   del tiempo de la función. Ahora va a la fuente con lo que le queda; `withinTime` acepta lo ya
   gastado y el error sigue diciendo el límite entero. Prueba con dos instancias: quien calcula
   se va a los 800 ms y la otra, con 1500 ms de límite, respondía a los 1975 ms; ahora se corta
   a tiempo.
3. **Cada llave lee solo su archivo.** La entrada seguía la referencia al archivo que traía
   adentro. La app solo escribe la de su llave, así que no era un camino abierto, pero una
   entrada que apuntara al archivo de otro espacio, con su tamaño y su huella, se habría
   entregado. Ahora tiene que ser el archivo de su llave, o es un fallo de caché.
4. **Pruebas de defensas que nada cubría** (pasaban, pero quitar la defensa no hacía fallar
   nada): un archivo cambiado del mismo largo que se descomprime bien (lo detiene solo el
   SHA-256), el reclamo que pone `serve` vence solo si quien calcula deja de renovarlo (la
   prueba anterior plantaba el reclamo a mano), quien gana el reclamo mira de nuevo antes de
   calcular (armado sin depender del reloj) y bajar el tope de vida vence lo ya guardado.
5. **El salto de reloj dicho como lo hace el código.** Este ADR y el comentario decían que una
   hora que no existe "vale desde que termina el salto" (las 03:00); el código y su prueba la
   corrían lo que dura el salto (las 03:30). La revisión corrigió el texto, no el cálculo, y lo
   dejó para el equipo. El equipo eligió las 03:00 el 19-nov-2026 (decisión 4 de otro cambio), y el arreglo cambió el cálculo y su prueba: ahora vence cuando termina el salto, como decía el texto
   original.

**Las defensas quitadas de a una**, sin dejarlas en el repo: 34 cambios al código (31 sueltos y
3 de a pares), corriendo las pruebas de la caché de `platform`, de `query` y de la app. 28 hacen
fallar alguna prueba. La condición cae con cada una de las suyas: si el reclamo siempre gana, si
`setIfAbsent` pisa un reclamo vigente en Postgres o si quien calcula no lo suelta, la prueba de
las veinte peticiones con dos instancias falla. También caen las partes de la llave (la huella,
la decisión de acceso, los límites, el estado de la conexión y sus secretos, la versión, las
generaciones), el vencimiento y la renovación del reclamo, la segunda mirada, el plazo y la
señal de quien espera, el SHA-256, la política de hoy, el tope de vida, lo nacido vencido,
dejar fuera los borradores, `from_cache` sin bytes leídos y el descuento del tiempo esperado
(la de los secretos se repitió después de pasar su lectura a la bóveda: sin la huella, cae la
prueba del cambio de credencial).
Las 6 que sobreviven son capas dobles: las dos miradas a la señal (sobreviven sueltas, caen
juntas), fijar el archivo a su llave y leer `names.file` (lo mismo), el largo del archivo y el
tamaño descomprimido (los cubren el SHA-256 y el control del gzip) y que quien espera vuelva a
mirar la caché (lo cubren el reclamo y la segunda mirada). La conexión y el espacio en la llave
solo los detecta la prueba de la llave por partes: los cubren el estado de la conexión, cuyos
secretos sellados son únicos, y el dataset, cuyo identificador no se repite entre espacios.

Lo que la revisión deja anotado y no cambió:

- **Almacén de archivos caído.** Si guardar un resultado grande falla, quien calcula entrega lo
  suyo y suelta el reclamo sin dejar entrada; los que esperaban se turnan a calcular uno por uno
  (más lento que sin caché, y con una fuente lenta algunos se quedan sin tiempo). No se cambió a
  guardarlo en la caché, que pondría resultados de hasta `QUERY_MAX_RESULT_MB` en `cache_entry`.
- **El reclamo no mira quién es su dueño** (arreglado, ya no es lo aceptado). Renovar escribía
  encima y soltar borraba sin comparar: si el reclamo de quien calcula vencía, otro lo tomaba, y
  al terminar el primero borraba el reclamo del segundo. El [ADR 0075](0075-reclamo-de-la-cache-con-dueno.md)
  (decisión 5 del equipo en otro cambio) suma al contrato `renewIfOwner` y `releaseIfOwner`,
  atómicas, y la caché de resultados renueva y suelta solo si el reclamo sigue siendo suyo.
- **Una entrada que la app no sabe leer** (`fromStored` devuelve `null`, por ejemplo escrita por
  otra versión) se ignora pero no se reemplaza: hasta que venza, esa llave va a la fuente sin
  coordinar.
- **Con `CACHE_DRIVER=memory` la generación de invalidación puede salir del tope de 10 000
  entradas** antes que un resultado guardado después de invalidar; ese resultado volvería a
  verse. Solo cambia qué tan nuevo es lo que se entrega, nunca a quién.
- **La política manual responde `expiresAt: null`** ("no vence por tiempo"), aunque el tope de
  vida la vence; y una duración más larga que el tope responde la fecha de la duración. Es lo
  que este ADR propone; la vigencia real la manda el tope.
- **La conexión de la llave sale de `resolve` y su estado de otra lectura**: si el dataset se
  mueve justo entre las dos, esa llave mezcla las dos conexiones. Solo esa carrera la produce,
  y lo calculado sale igual de la conexión de `resolve`.
- **El estado de la conexión se lee antes de abrirla.** Si alguien cambia la conexión mientras
  una petición está en curso, lo que trae la conexión nueva queda bajo la llave del estado
  anterior. Con secretos no vuelve a verse: cada vez que se guarda la conexión se vuelven a
  sellar (número al azar) y la llave ya no se repite. Sin ningún secreto, volver exactamente a
  los datos anteriores antes de que venza la entrada la serviría. Ya pasaba antes de la
  revisión (y más, porque los secretos no contaban); se anota, no se cambió.

### Para la tarea 11 (cola de consultas largas), al juntarse con esta

(Resuelto: ver "Integración con las tareas 11 y 17", más abajo.)

Otro cambio también reescribe el bloque de `runQuery` que toca esta tarea. Lo que tiene que respetar:

- **Su objetivo `stored` no dice si es la versión publicada.** Tal como está, cae en la rama del
  SQL libre: pide acceso completo (ADR 0032) y nunca entra a la caché. Tiene que llevar si es la
  publicada, tomar la decisión de acceso al ejecutar (con el actor vuelto a leer) y usar la
  misma llave, con `planCache`.
- **El lugar de la conexión va dentro de `fromSource`**, después de la caché: solo lo toma
  quien calcula. Si se toma antes, veinte peticiones iguales ocupan veinte lugares, y con un
  lugar traído por quien llama (`request.slot`) una petición que espera a otra puede tener
  ocupado el lugar que la otra necesita para calcular.
- **`QuerySuspended` dentro del cálculo suelta el reclamo** como si hubiera fallado: los que
  esperaban arrancarían otra consulta igual. Una consulta suspendida no debería pasar por la
  espera compartida, o debería guardar su resultado con la misma llave al terminar.
- **El tiempo de una consulta larga es otro**, y `timeoutMs` va en la llave: lo que calcula la
  cola no se comparte con lo que se pide en línea. Es seguro; si se quiere compartir, se puede
  sacar `timeoutMs` de la llave (un corte por tiempo es un error, nunca un resultado a medias),
  pero esa decisión es de la tarea 11.
- **El resultado que guarda la cola para su trabajo** (fuera de esta caché) es de la llave de
  acceso de quien lo pidió: lo recoge solo esa persona, o quien pase por la misma decisión. Si
  además se guarda en esta caché, que sea con `planCache`, nunca con una llave armada aparte.
- **El descuento del tiempo esperado** (punto 2) usa `fromSource(since)`; el bloque nuevo tiene
  que conservarlo.

### Para el equipo

- El punto 1 cambia una decisión del constructor: la credencial ahora cuenta en la llave.
- El salto de reloj: ¿vence a las 03:00 (cuando termina el salto) o a las 03:30? Respondida: el equipo
  eligió las 03:00 el 19-nov-2026 (decisión 4 de otro cambio), y el arreglo lo hizo. La hora
  que se repite en otoño quedó como estaba.
- Sigue en pie lo que el constructor dejó para el equipo: `setIfAbsent` en el contrato de la caché,
  "manual" sin invalidación de cara a la persona hasta la tarea 19 (pasar a "sin caché" y
  volver sirve la misma entrada), y las propuestas sin pedir.

## Integración con las tareas 11 y 17 (2026-11-18)

Desde que se armó esta rama entraron a `main` la cola de consultas largas (tarea 11, otro cambio,
ADR 0034) y los archivos sobre el almacén de materialización (tarea 17, otro cambio, ADR 0040). Las
tres tocan la ejecución de consultas. Al juntarlas quedó **una sola caché y una sola llave**
(`planCache` y `queryCacheDigest`), sea cual sea el camino. Las pruebas de las tres tareas
siguen pasando; abajo, lo que se decidió y lo nuevo.

### El lugar de la conexión, dentro de `fromSource`

El motor toma el lugar de la conexión (ADR 0034) **dentro de `fromSource`, después de mirar la
caché**: solo lo toma quien calcula. Un resultado de la caché no ocupa lugar, y veinte
peticiones iguales ocupan uno, no veinte (sigue siendo lo último antes de abrir la sesión). Lo
que se espera por un lugar **no cuenta** en el tiempo de la consulta, como pide el ADR 0034; lo
que se espera a otra petición que calcula lo mismo **sí cuenta** (revisión de esta tarea). Los
dos descuentos se suman en `fromSource(since)`. Con `request.slot` (un lugar que ya trae quien
llama, la cola) no se toma otro. Como el lugar se toma después de esperar a quien calcula, el
plazo de quien espera ahora incluye lo que quien calcula esperó por su lugar.

### La cola: lee la caché al correr y guarda al terminar, con la misma llave

Decisión, con lo que dicen los ADR 0034 ("la caché se mira dentro de `runQuery` como siempre, al
correr") y 0041 ("tomar la decisión de acceso al ejecutar y usar la misma llave, con
`planCache`"): **la cola usa la caché**, y lo hace por `runQuery`, el único camino que ejecuta.

- La consulta guardada ahora dice si es la versión publicada (`StoredTarget.dataset.source`,
  ADR 0034, "Integración con el contrato de acceso"), así que entra con su dataset y su versión.
  La decisión de acceso se toma al correr, con quien pidió vuelto a leer (`prepareRun`), y entra
  en la llave por la huella, igual que por el camino directo. Un borrador o una consulta suelta
  por la cola no entra, como por el directo.
- **No se une a la espera compartida.** La cola llega a `runQuery` con su lugar ya tomado
  (`request.slot`): esperar a otra que calcula con un lugar ocupado podría tener ocupado el lugar
  que la otra necesita. Además, una consulta de una fuente con `async_jobs` cruza llamadas y
  soltaría el reclamo al suspenderse (`QuerySuspended`). Entonces la cola **mira la caché antes
  de ir a la fuente** (`peekCache`) y **guarda lo que calculó al terminar** (`storeInCache`, con
  `put` de `createResultCache`), con la misma llave. Costo: N consultas largas idénticas a la vez
  pueden calcular las N (cada una dentro del tope de su conexión); la que llega después de que
  otra terminó la sirve de la caché. Una servida de la caché tuvo un lugar un instante.
- **La que ya lanzó su trabajo en la fuente en otra llamada queda fuera de la caché**
  (`request.cache: "off"`, que pone la cola cuando la consulta ya tiene comprobante). Servir de
  la caché dejaría ese trabajo corriendo (y cobrando) sin dueño, y guardar lo que recoja lo
  ataría a la generación de invalidación de ahora cuando el trabajo salió antes. Consecuencia:
  contra una fuente con `async_jobs` en serverless, la consulta mira la caché en la llamada que
  la lanza y **nunca guarda** (la que recoge es otra llamada). En modo servidor, que espera en el
  mismo proceso, sí guarda.
- **El resultado que guarda la cola para su trabajo** sigue siendo suyo (almacén de archivos,
  `QUERY_JOB_RESULT_HOURS`, solo quien lo pidió, con `access`); la caché es otra cosa. El archivo
  del trabajo **no lleva `expiresAt`** (hasta cuándo vale la caché no es de ese resultado) y la
  vista del trabajo lo da como `null`: así el archivo no cambia de forma y no hay que subir
  `QUERY_JOB_RESULT_VERSION`.
- **El tiempo va en la llave** (`timeoutMs`, como en este ADR). Una consulta larga corre con
  `QUERY_JOB_TIMEOUT_SECONDS` y una directa con `QUERY_TIMEOUT_SECONDS`: **no se comparten entre
  sí por defecto**, pero dos consultas largas iguales sí, y la cola y el camino directo sí si
  piden el mismo `limits.timeoutMs` (hay prueba de los tres casos). Sacar `timeoutMs` de la llave
  (un corte por tiempo es un error, nunca un resultado a medias) haría que se compartan siempre;
  **no se hizo: lo decide el equipo.**

### Archivos: la llave lleva lo que hay cargado en el espacio

> Desde el ADR 0064 la huella (`storeStamp`) cuenta solo las filas de la conexión: una sesión del
> almacén ya no ve las tablas de otra, y cargar en una no vuelve a calcular lo de las demás.

Una conexión de archivos consulta el almacén de materialización, y una sesión del almacén ve
**todas** las tablas del espacio (ADR 0040): todas las conexiones de archivos cuentan como una
sola para el acceso (ADR 0032, ampliación aprobada). Recargar una tabla no cambia ni la versión
del dataset, ni la conexión, ni su estado. Por eso la llave suma, solo para las conexiones que
corren sobre el almacén, una huella de **todas las filas de `materialization` del espacio**
(`storeStamp`): cuál tabla, de qué conexión, su estado, el número de su última carga (`load_id`,
nuevo en cada carga), cuándo terminó, sus filas y la huella del archivo. Sale de la base, no de
un aviso: no depende de que alguien recuerde invalidar ni de que la caché esté arriba. La fila
cambia al empezar la carga y al terminar; lo calculado en medio queda bajo una llave que ya no se
arma. Quitar una tabla también cambia la huella. (Desde la revisión de la integración: con una
carga en curso la caché no se usa, y lo calculado se guarda solo si la huella sigue igual al
terminar, porque quitar una tabla puede volver a armar una huella anterior. Ver abajo.)

- Cuesta: **cualquier carga o quitada de una tabla del espacio vuelve a calcular lo guardado de
  todas sus conexiones de archivos**, aunque no toque la tabla que consulta un dataset. Es lo
  prudente: una consulta puede leer cualquier tabla del espacio. Las conexiones de una fuente
  SQL no cambian.
- Un hueco que queda dicho: si un proceso muere entre el cambio de la tabla y el `ready` de su
  fila, la fila queda en `loading` hasta que se vence la carga y otra la toma, y la huella no
  cambia entretanto. Lo guardado antes de empezar esa carga ya no se entrega (la fila cambió al
  tomarla); lo calculado durante la ventana, con la tabla vieja, puede seguir entregándose hasta
  que la fila vuelva a cambiar. **(Cerrado en la revisión de la integración, abajo: con una fila
  en `loading` en el espacio la caché no se usa.)**
- Se probó de punta a punta: cargar, consultar, consultar (sale de la caché), recargar con otros
  datos, consultar (salen los nuevos); lo mismo cuando el dataset está en una conexión y la tabla
  la cargó otra; quitar la tabla; y que el acceso a datos siga mandando (quien ve el norte no
  recibe lo que guardó quien lo ve todo, tampoco tras recargar).

### Migración

La de esta rama era `0022_cache_policy`; en `main` ya estaban `0021_query_jobs` (posición 16) y
`0023_file_upload` (17). Queda en la **posición 18** del diario, con fecha mayor que la 0023, con
el mismo SQL, y su snapshot incluye todas las tablas (`prevId` = el de la 0023). **Se llama
`0024_cache_policy`, no `0022`:** `drizzle-kit` toma como base el snapshot de número más alto, y
con un `0022` puesto después de la `0023` volvía a generar la migración (deriva).
`MIGRATION_COUNT` pasa a 19. Una base con las 18 migraciones de `main` aplica la nueva y no la
repite.

### Pruebas nuevas

Se escribieron con el código ya integrado (lo de `main` y lo de esta rama llegaron juntos), no
antes; por eso cada una se comprobó **quitando su defensa** y viendo que falla:

- `query-cache-files.test.ts` (6): los casos de arriba. Sin la huella del almacén, 5 fallan.
- `query-jobs-cache.test.ts` (14), por los dos caminos de la cola (fuente con trabajos y fuente
  que corre entera): la segunda consulta larga igual sale de la caché con una sola consulta a la
  fuente; otro alcance no comparte y el mismo sí; la decisión es la de al correr (la regla cambia
  entre pedir y correr); un borrador no toca la caché; cola y directo no comparten con los topes
  de siempre y sí con el mismo tiempo; la consulta que ya lanzó su trabajo ni sirve de la caché ni
  guarda. Sin `cache: "off"` fallan 2; con la cola fuera de la caché, 8.
- `query-cache.test.ts` (+3): lo de la caché se entrega con la conexión llena; veinte peticiones
  iguales ocupan un solo lugar (el máximo de filas en `query_slot` es 1, con tope 1 y sin cola);
  esperar un lugar no cuenta en el tiempo. Con el lugar tomado antes de la caché fallan las dos
  primeras; sin descontar la espera, la tercera. Se tocó el accesorio de esa prueba (de la tarea
  10): el tope y la cola de la conexión pasaron a 4 y 64, para que veinte peticiones sin caché
  quepan (el control "sin la espera compartida serían veinte").
- `result-cache.test.ts` (+6): `put` guarda, no toma el reclamo, no guarda lo nacido vencido,
  manda lo grande al almacén de archivos, no lanza si el almacenamiento falla y respeta la
  vigencia.
- `query-cache.test.ts`: `store` entra a la prueba de la llave por partes.

### Para el equipo

- ¿Sacar `timeoutMs` de la llave, para que la cola y el camino directo compartan siempre? Hoy no
  comparten por defecto.
- Una consulta larga contra una fuente con `async_jobs` en serverless lee la caché pero no guarda:
  las dos llamadas son distintas y no se puede atar el resultado a la invalidación de ahora. Si
  importa guardar, hay que guardar la generación en la fila de la consulta larga.
- El archivo del resultado de una consulta larga no lleva `expiresAt` (no se sube
  `QUERY_JOB_RESULT_VERSION`). Si se prefiere llevarlo, es una versión 3 con su conversión.
- Cualquier carga de archivos del espacio vuelve a calcular lo guardado de todas las conexiones de
  archivos del espacio.

## Revisión de la integración (2026-11-18)

Revisión en frío en otra sesión, acotada a lo que cambió al juntar esta rama con `main` (la fusión
y el commit de pruebas, migración y documentos). La pregunta: ¿puede la caché, por alguno de los
tres caminos (directo, cola, archivos), entregar a alguien un resultado que no debe ver, o uno
viejo que ya no corresponde? PR de la revisión: otro cambio, hacia `claude/f1-t10-cache`.

### Lo que resistió

- **La llave en los tres caminos.** Uno solo, `planCache`, con la huella entera. La cola decide al
  correr (`prepareRun`, con quien pidió vuelto a leer), así que un cambio de regla entre pedir y
  correr cambia la llave. Lo que guarda la cola es `toStored` de lo que devolvió `executeQuery`
  con esa decisión: ya filtrado. `put` usa la misma llave que `serve`; pisar es reemplazar una
  entrada por otra de la misma llave (misma huella, mismo alcance, misma generación). Si dos
  escriben a la vez un resultado grande, a lo más queda una entrada cuyo SHA-256 no calza con el
  archivo, y eso se lee como fallo de caché.
- **Dos espacios no comparten:** el espacio va en la llave, `storeStamp` es del espacio y la sesión
  del almacén solo ve ese espacio. **Dos conexiones de archivos tampoco:** la conexión y el dataset
  van en la llave, y la decisión de acceso es la del dataset.
- **El lugar de la conexión.** Solo `fromSource` llega a la fuente, y siempre con lugar (el suyo, o
  el que trae la cola). Nadie espera a otro teniendo un lugar: la cola no reclama ni espera;
  quien espera en el camino directo no tiene lugar todavía; quien calcula espera su lugar con el
  reclamo puesto, pero nadie que tenga un lugar lo espera a él. No hay ciclo. Hoy la cola es la
  única que pasa `slot`, y siempre junto con `background`.
- **`cache: "off"`.** Sin plan no se llama ni a `peekCache` ni a `put`, y no hay otro camino a la
  caché.
- **Migración `0024_cache_policy` (posición 18).** `check-migrations` en verde. Una base con las 18
  migraciones de `main` aplica la nueva (seis columnas), y volver a correrlas no hace nada.

### Arreglado, cada cosa con su prueba escrita antes, que falló sin el arreglo

1. **Archivos: una carga que no llega a marcarse lista dejaba servir lo viejo.** `materialize`
   pasa la fila a `loading`, cambia la tabla y la marca `ready` en otra transacción. Si esa última
   falla (no hace falta que el proceso muera: basta un error de la base o de la auditoría), la
   fila queda en `loading`, la huella no cambia y nadie la retoma: por una hora nadie puede
   recargar ni quitar esa tabla, y después solo si alguien lo hace a mano. Lo calculado en ese
   estado con la tabla vieja se seguía entregando después del cambio, hasta que venciera (con la
   política manual, 30 días). **No es aceptable.** Ahora `storeStamp` no da huella mientras alguna
   fila del espacio está en `loading`, y `planCache` no usa la caché: ni lee, ni reclama, ni
   guarda. Prueba: `query-cache-files.test.ts`, la fila a `loading`, consultar, cambiar la tabla
   sin marcarla lista y consultar (antes salía lo viejo desde la caché).
2. **La cola fechaba lo que guardaba al terminar.** Una consulta larga (900 s por defecto, hasta
   86 400) lee al empezar, y quedaba como recién hecha: con una duración se entregaba más vieja de
   lo que permite la política, y con "hasta una hora del día" una consulta que cruzaba esa hora
   dejaba lo anterior vigente hasta el día siguiente. Ahora `put` recibe `startedAt` (el reloj de
   la caché antes de ir a la fuente): vale desde ahí, y no guarda lo que venció mientras se
   calculaba ni lo que pasó el tope de vida. Pruebas: tres en `result-cache.test.ts` (reloj
   manual) y una por cada camino de la cola (fuente lenta, política de un segundo: no queda nada
   guardado).
3. **Defensas sin prueba.** Los dos chequeos de vigencia de `peekCache` (la política de hoy y el
   tope de vida) sobrevivían quitados: ahora dos pruebas por la cola con el reloj de la caché en la
   mano. Y que la cola no se una a la espera compartida solo lo notaba de rebote la prueba de la
   fecha: ahora se cuentan los reclamos (la cola, ninguno; el camino directo, uno).
4. **La fusión borró `meta/0018_snapshot.json`**, que es de `main` (igual en los dos lados). Se
   devolvió; fusionar otro cambio lo habría borrado de `main`.
5. **Archivos: quitar una tabla podía revivir lo calculado con ella.** La huella del almacén se
   lee antes que los datos, y la llave se apoyaba en que una huella no vuelve a armarse. Recargar
   lo cumple (la fila sigue, con otro `load_id`), pero quitar no: la fila desaparece y la huella
   vuelve a la de antes. Si una carga entera cae entre leer la huella y leer los datos, lo
   calculado ve la tabla nueva y queda bajo la huella de antes; al quitar esa tabla, esa huella
   vuelve y lo guardado (las filas de la tabla quitada) se entregaba desde la caché. Ahora el
   plan de las conexiones de archivos lleva `keep`: al terminar se vuelve a leer la huella y se
   guarda solo si es la misma. En el camino directo va a `serve` (nuevo `keep` en
   `createResultCache`: si dice que no, o falla, se entrega sin guardar y se suelta el reclamo);
   en la cola, `storeInCache` no llama a `put`. Prueba, por los dos caminos: el espacio vacío,
   una carga de `ventas` justo antes de abrir la sesión del almacén, consultar, quitar `ventas`
   y consultar (antes salía de la caché; ahora falla como sin caché). Y tres en `platform`.

### Las defensas de la integración, quitadas de a una

Sin dejarlas en el repo. Todas hacen fallar alguna prueba:

| Defensa quitada                                 | Pruebas que fallan |
| ----------------------------------------------- | ------------------ |
| La huella del almacén en la llave               | 6                  |
| Sin caché con una carga en curso (`planCache`)  | 1                  |
| Sin caché con una carga en curso (`storeStamp`) | 1                  |
| `cache: "off"` en `runQuery`                    | 2                  |
| `cache: "off"` que pide la cola                 | 2                  |
| El lugar tomado después de la caché             | 2                  |
| Descontar la espera por un lugar                | 1                  |
| Contar la espera a quien calcula                | 1                  |
| La cola con `peekCache` y `put`, no con `serve` | 4                  |
| `peekCache`: la política de hoy                 | 2 (antes, 0)       |
| `peekCache`: el tope de vida                    | 2 (antes, 0)       |
| `put`: el tope de vida                          | 1                  |
| `put`: la fecha de inicio (antes del arreglo)   | 3 + 2              |
| `keep` en el camino directo                     | 1                  |
| `keep` en la cola                               | 1                  |
| `keep` que siempre dice que sí                  | 2                  |
| `serve` que no pregunta `keep`                  | 2                  |

### Queda anotado, no se cambió

- **Quitar una tabla** son dos pasos: borrar la tabla del almacén y después su fila. Si se corta en
  medio, la fila queda `ready` sin tabla y lo guardado de antes se sigue entregando hasta que se
  vuelva a quitar. Es aceptable: quien quitó recibe un error, y reintentar cambia la huella.
  Cerrarlo exige cambiar el orden de la tarea 17.
- **Cargar y quitar la misma tabla dentro de una sola consulta**: si las dos cosas terminan entre
  que la consulta lee la huella y la vuelve a leer, y la consulta leyó la tabla mientras
  existía, la huella sale igual y lo calculado se guarda. Hace falta una carga y una quitada
  enteras dentro de una consulta; se deja dicho.
- **`put` puede reemplazar una entrada más nueva por una más vieja** de la misma llave (dos
  consultas largas iguales). Lo que queda vale desde que empezó su cálculo, así que nunca pasa de
  su política. Se deja.
- **El camino directo también fecha al terminar** (`computeAndStore`), acotado por
  `QUERY_TIMEOUT_SECONDS` (60 s por defecto, hasta 3600). Es de la tarea 10, ya revisada: va a
  "Para el equipo". **Respondido el 22-nov-2026: se fecha al empezar** (ver "Decisión del equipo sobre el
  camino directo", al final, y el ADR 0109).
- **`cacheContextOf` lee la conexión de hoy del dataset; la cola corre la que guardó al pedir.** Si
  el dataset se mueve mientras una consulta larga espera, la llave mezcla las dos. Es la carrera
  que ya anotó la revisión de la tarea 10, ahora con la ventana de la cola y no de un instante.
  No se encontró cómo llega a otro alcance, y con secretos editar la conexión vieja cambia la
  llave igual (se vuelven a sellar). Se deja.
- **`slot` y `background` viajan juntos solo por costumbre.** Si alguien pasara `slot` sin
  `background`, esa petición esperaría a otra con un lugar tomado.

### Para el equipo

- No hay caché de archivos en un espacio mientras dura una carga, ni mientras una fila quede
  trabada en `loading` (hasta que alguien recargue o quite esa tabla, pasada la hora).
- ¿El camino directo también debería fechar al empezar? Hoy una consulta que cruza la hora de
  "hasta una hora del día" deja lo anterior vigente hasta el día siguiente, si tarda lo bastante.
  **Respondido por el equipo el 22-nov-2026: sí, fecha al empezar** (ver abajo).
- `createResultCache` suma dos cosas a su contrato: `startedAt` en `put` (obligatorio) y `keep`
  en `serve` (opcional).

## Decisión del equipo sobre el camino directo (2026-11-22)

**Lo que se guarda en la caché lleva la fecha de cuando se empezó a leer la fuente, como ya hacía
`put`, y no la de cuando se terminó de calcular. Si al volver el resultado ya venció según la
política, no se guarda: se entrega a quien lo pidió, pero no queda en la caché.** Ningún camino
guarda un resultado más viejo que su política.

Lo que pasaba, con política de 60 segundos: A lee la fuente en t0 y se detiene 100 s; su reclamo
vence; B toma el reclamo, calcula y guarda lo nuevo; A vuelve y guarda encima lo que leyó en t0,
fechado después que lo de B; a los 156 s de t0 la caché entregaba lo de A. Pasaba igual sin perder
ningún reclamo (A sola, detenida el mismo rato) y no lo había traído otro cambio: la causa era que
`computeAndStore` ponía `storedAt` con el reloj de cuando terminaba (revisión propia).

Cómo quedó, en `result-cache.ts`:

- `put` y el camino directo (`serve`, también cuando no se pudo reclamar y cada uno calcula lo
  suyo) pasan por una sola función, `store`, con una sola regla de fechado (`datingOf`): `storedAt`
  es el momento en que empezó el cálculo; no se guarda lo que ya pasó su política ni el tope de
  vida de la instalación; el plazo de la entrada en el adaptador es lo que le queda a la política
  desde ahora, no desde `storedAt` completo. Con dos funciones no podía volver a divergir.
- Quien calcula toma la hora justo antes de llamar a `compute`: la lectura de la fuente ocurre
  adentro.
- `keep` se pregunta solo si lo calculado todavía vale, y la vigencia se mide otra vez después de
  preguntar, porque la pregunta puede tardar.
- El `ServedResult` de lo `computed` trae `storedAt` desde el inicio del cálculo y su `expiresAt`
  puede estar ya en el pasado: se entregó, pero no se guardó. Quien llama (`serveFromCache`) no lo
  usa en ese caso; solo lee estos campos cuando lo entrega la caché.
- Los otros dos "no se pisa" de este ADR no cambian: una entrada más vieja puede reemplazar a una
  más nueva de la misma llave (`put`), pero nunca pasa de su política.

Pruebas: `testing/result-cache-dating.ts`, una suite que corre contra la caché en memoria, en
Postgres y en Redis, con el reloj de la prueba (ADR 0042). Reproduce los cuatro pasos, A sola, el
cruce de la hora, y comprueba que un cálculo que termina dentro de su política se guarda y se
sirve hasta `inicio + política`, no hasta `fin + política`.
