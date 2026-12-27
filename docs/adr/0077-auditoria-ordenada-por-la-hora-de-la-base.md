# 0077. La auditoría se ordena y se pagina por la hora de la base

Fecha: 2026-11-20. Estado: aceptada, revisada. Arreglo (N3; hallazgo P2 de Codex
en otro cambio). Lo marcado como propuesta no estaba pedido.

## Qué pasaba

La lista de auditoría ordenaba por `id` (`desc(auditLog.id)`) y paginaba con `id < cursor`. El
`id` es un UUID v7 hecho con el reloj de cada proceso; la hora que la pantalla muestra es `at`,
la que puso la base. Con dos instancias y relojes desfasados, una fila escrita después por la
instancia atrasada tiene un `id` menor y salía más abajo que otra con `at` anterior: el orden no
seguía la hora que se ve. El comentario de `audit.ts` lo daba por exacto.

## Decisión

1. **Se ordena por `at` y, a igual hora, por `id`, de la más nueva a la más vieja.** `at` no la
   escribe ningún proceso: `recordAudit` no la pasa y la columna es `DEFAULT now()` desde la
   migración 0000 (comprobado: nada del producto inserta en `audit_log` con una hora propia). Es
   la hora del servidor de la base, así que todas las instancias comparten un solo reloj.
   `now()` es el inicio de la **transacción**, no de la sentencia: las filas de una misma
   transacción empatan, y por eso el desempate por `id` es necesario. `id` sirve ahí porque lo hace
   un solo proceso, que lo hace creciente (`createUuidv7Generator`, con contador dentro de un milisegundo).
2. **El cursor es `{ at, id }`, los dos obligatorios.** La página siguiente se pide con la
   comparación de fila `(at, id) < (cursor.at, cursor.id)`, que sigue el orden del índice y no
   pierde a las que empatan en `at`.
3. **`at` viaja en el cursor como texto con microsegundos**, `AAAA-MM-DDTHH:MM:SS.ffffffZ`, que
   escribe la propia base (`to_char(at at time zone 'UTC', …)`, que no depende de la zona de la
   sesión) y que vuelve con `::timestamptz`. No como `Date`: Postgres guarda microsegundos y una
   fecha de JavaScript solo milisegundos. Con un cursor redondeado, una fila en `.123400`
   quedaba fuera después de una en `.123456`, porque `.123400 < .123000` es falso. La prueba lo
   cubre. El cursor sale de la app en la dirección de la pantalla (`?after=<at>_<id>`);
   `encodeAuditCursor` y `parseAuditCursor` (en `@mixto/db`) son su único lector y escritor.
4. **El índice** `audit_log_workspace_at_id_idx` sobre `(workspace_id, at, id)`, en la migración
   `0029_auditoria_por_hora_de_la_base`, reemplaza al de `(workspace_id, at)`, que quedaba como su
   prefijo (cada fila de una tabla de solo inserción pagaba por los dos). Un btree se recorre hacia
   atrás, así que sirve igual a `order by at desc, id desc` con el filtro de espacio y el rango de
   horas; una prueba mira el plan (con la lectura completa apagada, porque la tabla de prueba es
   chica) y exige el índice y ningún `Sort`. Los filtros de acción y de persona siguen aplicándose
   como filtro sobre ese recorrido, como hasta hoy.

## Un cursor viejo, o inventado

Un enlace guardado de antes (`?after=<uuid>`, solo el `id`) **se rechaza, no se entiende**. Razón:
ese `id` fue el último de una página ordenada por `id`; seguir desde ahí con el orden nuevo
(buscar su `at` y continuar) mostraría filas repetidas o saltaría otras, que es justo lo que este
arreglo quita. Un rechazo es lo único que no devuelve filas equivocadas. Lo mismo vale para uno
cortado o inventado.

- `parseAuditCursor` devuelve nada para todo lo que no sea un cursor completo: `at` con seis
  decimales y una hora real (no un 30 de febrero ni las 25 h), `id` un UUID. Por eso nada de
  lo que llega por la dirección llega al SQL sin validar.
- `parseAuditQuery` marca `staleCursor` y la pantalla parte desde el principio, **con un aviso
  visible** (`settings.audit.staleCursor`, es y en). No es un error 500 ni una lista vacía.
- `listAudit` lanza `TypeError` si se le pasa un cursor mal formado: quien lo llame sin pasar por
  `parseAuditCursor` lo ve, no recibe filas equivocadas.

## Supuestos y qué pasa si fallan

- **La hora de la base solo se compara con ella misma.** Si el reloj del servidor de la base
  retrocede (un ajuste de reloj), dos filas pueden quedar con `at` fuera del orden en que se
  escribieron. La lista sigue siendo un orden total y estable por (`at`, `id`); no se pierde ni
  se repite ninguna fila. Lo que se ve es la hora que la base guardó.
- **Dos transacciones largas.** `now()` es el inicio de la transacción: una que empieza antes y
  confirma después deja su fila "más vieja" que otra ya confirmada. Es la hora que la fila dice
  tener. Si esa hora cae dentro de una página que alguien ya leyó (es más nueva que su cursor), ese
  recorrido no la muestra; si es más vieja que el cursor, sale en la página siguiente (corregido
  en la revisión: decía lo contrario). Es inherente a paginar por hora sobre filas que se confirman
  fuera de orden; la alternativa (paginar por una secuencia de confirmación) no cabe en esta tarea
  y no pierde datos: la fila está, y aparece al volver a abrir la lista.
- **El índice se crea con `CREATE INDEX`, que bloquea las inserciones mientras corre; las
  lecturas siguen.** La migración crea primero el índice nuevo y quita después el viejo (orden
  puesto a mano en la revisión; ver "Cambios de la revisión"). Mientras se construye el índice,
  quien escribe en `audit_log` espera (todo cambio de administración escribe su fila) y la
  pantalla de auditoría se sigue leyendo. Quitar el índice viejo, al final, toma el candado más
  fuerte sobre la tabla hasta que la transacción de migrar confirma: desde ahí esperan también
  las lecturas. Es un instante si la 0029 es la última pendiente; si la instalación trae
  migraciones posteriores pendientes, que van en la misma transacción, dura lo que tarden esas.
  La migración corre bajo el candado de las migraciones, antes de que la app sirva, y `audit_log`
  crece por cambios de administración, no por consultas: la construcción es de segundos incluso
  con millones de filas. Si una instalación futura tuviera una tabla mucho más grande, el cambio
  sería un `CREATE INDEX CONCURRENTLY` fuera de una transacción, que el migrador de hoy no hace.
- **Mientras se migra, ninguna transacción lee `audit_log` y después escribe en ella.** Es el
  costo del orden de la 0029 (crear y después quitar): la migración toma primero un candado
  medio y después pide el fuerte. Si a la vez otra transacción ya leyó `audit_log` y después
  quiere escribirle, las dos quedan esperándose, y la base corta al instante a la que pidió
  segunda (40P01): o la migración, que se deshace entera y se vuelve a correr, o la otra
  transacción, que falla con su error y no deja nada a medias. No se pierde ni se corrompe nada.
  Hoy no pasa: lo único que lee `audit_log` es la pantalla de auditoría, fuera de una
  transacción, y quien escribe una fila no la lee antes (una transacción que solo escribe espera
  y sigue, sin corte). Con el orden de antes ese caso solo esperaba. Quien sume una transacción
  que lea la auditoría y después la escriba tiene que saberlo.
- **Ningún dato cambia.** La migración solo cambia un índice. Se probó sobre una base vacía y
  sobre una con filas de auditoría, aplicada dos veces (`migration-0029.test.ts`).

## Para las tareas que siguen

- **Cualquier lista paginada por una hora** (el historial de ejecuciones de la tarea 30, por
  ejemplo) debe ordenar por la columna que puso la base y desempatar por una columna única, con
  la comparación de fila y un índice que siga ese orden. Y el cursor lleva la hora **como texto
  con microsegundos**, no como `Date`. No ordenar por un `id` hecho por un proceso.
- La prueba de paginación de `audit.test.ts` (filas al mismo microsegundo, al mismo milisegundo y
  en otro día, con páginas de 1, 2, 3 y 4) es el molde de esa prueba.
- Los enlaces de la pantalla de auditoría de antes dejan de servir (se avisa y se parte
  del principio). No hace falta convertirlos.

## Cambios de la revisión

Revisión propia (2026-11-20), en otra sesión y desde cero. **Sin hallazgos graves.**
La primera pasada no cambió código, pruebas ni la migración; la segunda (más abajo, "El
orden de la migración") cambió el orden de las dos sentencias de la 0029 y le sumó una prueba,
porque era un menor que solo se podía arreglar antes de entrar a main. Codex no revisó este PR
(falló por el límite de uso de la cuenta), así que no había hilos que leer. Los demás menores
quedaron en el informe de la revisión, para un issue. Lo que se comprobó, con reproducciones
propias que no se suben:

- **La condición de terminada.** Las pruebas del PR pasan, y fallan si se quita el arreglo: con el
  orden por `id`, con el cursor a milisegundos, con la comparación sin el `id` y con `<=` en vez
  de `<`.
- **La pantalla de verdad.** Un recorrido temporal con 130 filas sembradas (60 en el mismo
  microsegundo, 40 en el mismo milisegundo y 30 de otros días) más la del primer arranque las
  mostró todas, una vez cada una y en el orden de la base, siguiendo el enlace "Ver más
  antiguas". Un cursor de antes (solo el `id`), uno con una fecha imposible, uno con otra zona
  horaria, uno con SQL pegado, uno repetido y uno de 5.000 letras dan la lista desde el principio
  con el aviso, sin error. Ningún recorrido del repo cubre esto (queda como menor).
- **El cursor contra la base.** Los extremos que el lector acepta (años 1000 y 2999, un 29 de
  febrero, el `id` en mayúsculas) no dan error en Postgres. Un cursor tomado de otro espacio solo
  fija una posición: las filas salen siempre del espacio de quien pregunta. El recorrido no
  cambia con otra zona horaria ni otro estilo de fecha en la sesión (probado con tres); eso no lo
  cubre ninguna prueba del PR: quitar `at time zone 'UTC'` las deja en verde (menor).
- **El plan de la consulta de verdad** (la que arma `listAudit`, con su `left join`), sobre
  300.000 filas en cinco espacios y sin tocar el planificador: recorre
  `audit_log_workspace_at_id_idx` hacia atrás, con el espacio, el rango y la comparación de fila
  dentro de la condición del índice, sin ordenar aparte. La prueba del PR mira una consulta
  escrita a mano y con la lectura completa apagada (menor). Con el filtro de una acción poco
  frecuente el planificador prefiere leer las filas del espacio y ordenar las que calzan (3 ms
  sobre 60.000): es lo que ya dice la decisión 4, los filtros de acción y de persona no están en
  el índice.
- **La migración.** Todos los caminos que aplican migraciones pasan por `runMigrations`, que va en
  una sola transacción: si crear el índice nuevo falla, el viejo sigue y el diario no avanza
  (provocado con otra relación de ese nombre; al quitarla, repetir la deja bien). El diario de
  main termina en la 0028.

**La transacción que confirma tarde: no es grave, y por qué.** Se provocó con dos conexiones. Una
fila cuya transacción empezó antes y confirmó después de que alguien leyera la página donde cae
no aparece en ese recorrido; al abrir la lista de nuevo está, en su lugar por hora (no arriba). Si
su hora es más vieja que el cursor, sale en la página siguiente. Tres razones para no tratarlo
como una falla de este arreglo:

1. No lo crea este PR. Antes, el `id` se hacía al insertar y la fila se veía recién al confirmar:
   el mismo caso, con una ventana de la inserción a la confirmación. Ahora la ventana va del
   inicio de la transacción a la confirmación, algo más ancha.
2. Solo la pantalla lee la lista (`listAudit` no tiene otro uso: nada exporta ni lleva una marca
   de avance sobre ella), cada página es una consulta nueva y la fila nunca falta en la tabla.
   Es un supuesto dicho en el PR, y lo que pasa si falla no pierde ni corrompe datos.
3. Lo robusto no cabía: ordenar por confirmación pide una secuencia que Postgres no da sin poner
   en fila a todas las transacciones que escriben auditoría, y mostraría horas desordenadas.

Queda abierto, como ya decía el PR, para el día en que algo lea la auditoría por tramos y necesite
no saltarse nada (una exportación, un envío a otro sistema): eso no debe hacerse con este cursor.

**El orden de la migración (menor con fecha, arreglado en la revisión).** La 0029 salió de
`db:generate` quitando primero el índice viejo y creando después el nuevo. Quitar un índice toma
el candado más fuerte sobre `audit_log` hasta que la transacción de migrar confirma: mientras se
construía el índice nuevo quedaban esperando también las lecturas (la pantalla de auditoría), no
solo las inserciones, que era lo único que decía este ADR. Se midió con una segunda sesión. Era
un menor (con las instancias viejas detenidas al actualizar, como decidió el equipo para esta versión,
nadie lo nota), pero con fecha: una migración que ya está en main no se edita (ADR 0048). Por eso
se arregló aquí, en su lugar, antes de que la 0029 entrara a main:

- La 0029 crea primero el índice nuevo y quita después el viejo. El orden va a mano y el archivo
  lo dice, para que nadie lo invierta al regenerar. El esquema y su foto no cambian:
  `db:generate` no saca nada nuevo, y `check-migrations` y `check-migrations-fixed` pasan.
- `migration-0029.test.ts` suma una prueba: aplica las sentencias de la migración en su orden,
  con el lector del migrador y dentro de una transacción que queda abierta, y después de cada
  una, hasta la que crea el índice, otra sesión lee la lista con `listAudit`. Con el orden de
  antes falla (la lectura queda esperando, 55P03). El plazo de la lectura solo acota esa falla:
  sin un candado en contra no hay espera.
- No promete más de lo que hace: las inserciones siguen esperando mientras se construye el
  índice, y desde que se quita el viejo hasta que la transacción confirma esperan también las
  lecturas ("Supuestos y qué pasa si fallan" lo dice entero).
- Tiene un costo, que quedó como supuesto: la migración ahora sube de candado a mitad de camino.
  Provocado con dos sesiones: una transacción que lee `audit_log` y después le escribe, a la vez
  que la migración, termina en un interbloqueo que la base corta al instante (40P01) en la que
  pidió segunda; se vio caer a la migración (queda deshecha entera) y, con el otro orden de
  llegada, a la otra transacción. Con el orden de antes la migración solo esperaba. Una
  transacción que solo escribe no se corta en ninguno de los dos órdenes. Hoy ninguna transacción
  del producto lee y después escribe la auditoría.
- Si la 0029 se vuelve a generar por un cruce con otra migración (ADR 0062), `db:generate`
  devuelve el orden de drizzle-kit y borra el comentario: la prueba nueva se pone roja, y es por
  el orden, no una falla intermitente. Hay que volver a poner primero el `CREATE INDEX`.
- Cambia la huella de la 0029. Una base que aplicó la versión anterior de esta rama (la de una
  copia de trabajo, nunca una de main) queda rechazada por el migrador y hay que recrearla.
