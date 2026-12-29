# 0116. Auditoría de la limpieza: una fila por día; y el precalentado no corre sin valor

Fecha: 2026-11-23. Estado: aceptada, revisada (frontera F1-3). Arreglo, puntos 1 y 3 (decisión de
el equipo del 22-nov-2026; el punto 2 se cierra con otro cambio y no pide código aquí). N3, frontera F1-3.
Una migración nueva (0035). Sin variables nuevas, sin dependencias nuevas y sin tocar una ruta
sensible. Lo marcado como propuesta no estaba pedido.

## Qué pasaba

1. La limpieza horaria (ADR 0043) dejaba una fila `query_run.pruned` por espacio **en cada lote**
   que borraba algo. Con el historial al día, un espacio con actividad pasa las 24 horas borrando lo
   que vence cada hora: 24 filas por día y por espacio, y hasta 20 más en una hora con atraso.
   Quien audita leía una lista de "se borraron 312", "se borraron 298"...
2. El precalentado (ADR 0043) corre con los valores por defecto de la versión publicada. Un
   parámetro obligatorio sin valor por defecto hacía fallar cada intento, cada 15 minutos para
   siempre: una ejecución fallida en el historial por cada intento, de un dataset que nunca iba a
   funcionar. La pantalla dejaba encenderlo.

## Decisión

### Punto 1: una fila por día y por espacio

**Qué es un día.** La fecha del calendario en la zona horaria del espacio (`workspace.timezone`, que
ya es configuración; nada va fijo en el código), calculada con `Intl` sobre la `now` de la tarea (la
hora de la base cuando la llama `tick`). Es el mismo motor de fechas que valida la zona al guardarse (ajustes del espacio y
primer arranque, `isTimeZone`) y que usa el motor de consultas para sus fechas relativas, así que la
zona que guarda la app siempre la reconoce (no así una escritura directa en la base: ver abajo). Una prueba compara `localDay` con
`calendarDateIn` de `@mixto/query` en seis zonas y seis instantes. Se repite la función (diez líneas)
en vez de importarla para que `platform` no dependa del motor de consultas ni cambie su
`package.json` ni `pnpm-lock.yaml`.

**Una zona que `Intl` no acepta no para la retención de los demás.** La app valida la zona al
guardarla, pero una escritura directa en la base puede dejar una mala. No se le pregunta la zona a
Postgres (`at time zone`): la validación es de `Intl`, y Postgres puede entender distinto un nombre
que `Intl` acepta (un desfase como `+03:00` invierte el signo). Si el cálculo del día lanzara dentro
de la transacción de un lote, el lote se desharía y, como elige `order by id limit 5000`, la hora
siguiente tomaría las mismas filas: la limpieza de **todos** los espacios quedaría parada. Por eso:

- `pruneQueryRuns` deja **fuera de la selección** de cada lote a los espacios cuya zona no acepta
  `Intl` (`workspace_id not in (...)`, calculado dentro del lote). Saltarlos después de elegir no
  sirve: sus filas llenarían el lote. Sus filas **no se borran**: no se pierde nada, y los demás
  espacios siguen.
- `closePruneDays` salta los días de ese espacio (su suma sigue en `query_run_prune_day`) y cierra
  los de los demás.
- **Se informa**, no en silencio: `jobs.housekeeping.workspace_skipped` en el registro, con el paso
  (`query_run.prune` o `query_run.close_days`), el motivo (`invalid_timezone`), cuántos son y, de
  los primeros 50, su id y su zona guardada. Sale una vez por llamada, no en cada lote. No va en el
  resultado de la limpieza (`HousekeepingResult`): sumarle un campo cambiaba una prueba de main que
  lo compara entero.
- No se elige otra zona por él (UTC, la de la base): se espera a que se corrija. Al corregirla, la
  siguiente limpieza borra lo que quedó y el cierre escribe sus días.
- Lo que se supone: que la zona no cambie a una mala _entre_ leer los espacios y borrar, dentro de
  una misma transacción. Si pasara, ese lote falla a la vista y el siguiente ya la deja fuera.

**Cómo se garantiza una sola fila.** La auditoría es solo inserción (migración 0001), así que la fila
del día no se puede ir sumando. Lo que se suma es otra tabla, `query_run_prune_day`
(`workspace_id`, `day`, `runs`, `first_at`, `last_at`, `last_older_than`, `retention_days`; llave
primaria `(workspace_id, day)`):

- **Sumar.** Cada lote de la limpieza borra de `query_run` y suma al día de su espacio con
  `insert ... on conflict (workspace_id, day) do update set runs = runs + excluded.runs`, **en la
  misma transacción del borrado**. La suma la hace la base, no un conteo leído antes de escribir: dos
  limpiezas a la vez suman las dos. Si el lote se deshace, la suma también. Los lotes toman sus filas
  con `for update skip locked` en orden de `id`, y las sumas se hacen en orden de espacio: dos
  limpiezas a la vez se reparten las filas sin esperarse ni trabarse entre sí.
- **Cerrar.** En cada limpieza, después de borrar, `closePruneDays` abre **una** transacción: lee los
  días pendientes, y por cada uno anterior a hoy (en la zona del espacio) hace
  `delete from query_run_prune_day where (workspace_id, day) = ... returning *` y escribe con esa fila
  devuelta la `query_run.pruned` del día. El `delete ... returning` es lo que toma el día: la segunda
  instancia que llega espera la fila y ya no la encuentra, así que no escribe nada. Si el proceso muere
  a la mitad, la transacción se deshace entera: no se pierde el día (su suma sigue) ni queda escrito
  dos veces. Se leen en orden fijo para que dos cierres a la vez no se traben.
- **La fila del día** lleva, sin autor (lo hizo la tarea): `day`, `runs` (la suma del día), `firstAt` y
  `lastAt` (la primera y la última limpieza que borró algo ese día), `olderThan` (el corte de la
  última) y `retentionDays` (el de la última). Su hora (`at`) la pone la base al cerrar.

**Costo, a la vista.** La fila de un día aparece cuando el día termina, es decir, entre la medianoche
del espacio y la limpieza siguiente (hasta una hora después). Antes aparecía en la hora del borrado.
Si la tarea no corre durante varios días, los cierra todos juntos, cada uno con su fila.

**Un día en que la limpieza no borró nada no deja fila** (no hay fila en `query_run_prune_day`; antes
tampoco la había en una hora sin nada).

**Si el espacio cambia de zona a mitad de día, ninguna suma se pierde.** Cada suma queda en el día de
calendario que correspondía **cuando se borró**, y un día se cierra con lo que tiene. El peor caso es
que, al mover la zona hacia el oeste, un mismo día de calendario salga en dos filas de auditoría (una
con lo borrado con la zona de antes y otra con lo de después), nunca una suma perdida ni repetida. Una
prueba cambia la zona entre dos limpiezas y comprueba que la suma de las filas es lo borrado.

**Las filas que ya existen no se tocan.** Ni migración de datos ni borrado: las `query_run.pruned`
de antes (una por hora, con `{ runs, olderThan, retentionDays }` y sin `day`) quedan como están. La
migración solo crea la tabla. Las filas nuevas llevan `day`, y la pantalla de auditoría (que muestra
la acción y el detalle tal cual) las lee igual.

### Punto 3: un parámetro obligatorio sin valor no se precalienta

**Qué es "sin valor".** Lo decide el motor, no una copia de su regla: `parametersWithoutValue`
(`apps/web/src/server/prewarm-rule.ts`) resuelve cada parámetro obligatorio de la versión publicada
con `resolveParameters`, sin valores de quien pregunta (como corre el precalentado), y cuenta el
problema `required`. Un valor por defecto nulo, una lista vacía o lo que el motor trate hoy como "sin
valor" cuentan igual que en una corrida de verdad. Se resuelve de a uno por parámetro: la lista de
problemas del motor tiene un tope (20) y la regla no lo hereda. Los otros problemas de un valor por
defecto (uno fuera de su rango, por ejemplo) **no los decide esta regla**: siguen fallando en la
corrida, como hoy (ver "Queda abierto").

**Dónde vive: en el servidor, en un solo lugar.** `checkPrewarm` lee la versión publicada de hoy y
devuelve qué falta. La usan los tres caminos que piden precalentar:

1. **Encender** (`setDatasetPrewarm`, también cuando otra persona lo toma sobre uno encendido): si falta
   alguno, `validation_failed` con motivo `prewarm_needs_values` y `details.parameters` (los
   nombres). No cambia nada y no deja fila. Se mira dentro de la transacción que ya tiene el candado del
   dataset. Apagarlo siempre se puede. Sin versión publicada se enciende como hoy: no hay qué mirar, y
   la tarea lo mirará cuando haya una.
2. **La tarea que precalienta** (`prewarm.ts`): antes de llamar al motor mira la misma regla sobre la
   versión publicada **de hoy**. Si falta algo, no hay consulta, no hay ejecución en el historial, se
   cuenta como `skipped` y se vuelve a mirar en 10 minutos. Esto cubre lo que ya estaba encendido
   antes de esta regla y lo que deja de cumplir al **cambiar sus parámetros**: publicar otra versión,
   restaurar una vieja o tocar la base. Publicar no se traba (no se mira al publicar): lo único que
   cambia es que el precalentado no corre hasta que la versión publicada cumpla.
3. **La ficha de la caché** (`GET .../cache`): `prewarm.blocked` trae los nombres, y `active` queda en
   falso mientras falte alguno (antes solo decía si quien lo encendió seguía pudiendo editar).

El motor (`query-run.ts`) no se toca: la tarea es su único llamador con origen `prewarm`.

**Lo que ya estaba encendido y no cumple (o deja de cumplir): queda encendido pero inerte.** No se
apaga solo ni se migra. Apagarlo pediría un autor para la auditoría (no hay actor del sistema,
ADR 0006) y borraría la decisión de quien lo encendió; dejarlo inerte no pierde nada, la pantalla lo
dice y, cuando se publique una versión con valores por defecto, vuelve solo a precalentar.

**El aviso del registro.** Cada vuelta mira el dataset, pero `query.prewarm.skipped` (con
`reason: "needs_values"` y los nombres) sale **una vez por versión publicada** y por proceso: la tarea
recuerda `dataset:versión` ya avisadas (hasta 10.000; pasado el tope olvida todas, así que a lo más se
repite un aviso por versión, y la memoria no crece sin fin). Tras un reinicio sale otra vez, una por
versión. Una versión nueva que sigue sin cumplir avisa de nuevo, una vez.

**La pantalla.** En el bloque Precalentado de la pestaña Caché: si falta algún valor, la casilla queda
desactivada (si ya estaba encendida se puede apagar) y un aviso dice qué parámetros: "Para precalentar,
cada parámetro obligatorio necesita un valor por defecto en la versión publicada. Falta en: a, b." o,
si ya estaba encendido, "Está encendido, pero no se está precalentando...". Los textos van por las
claves `datasets.cache.policy.prewarm.needsValues` y `.blocked` y el motivo `prewarm_needs_values`,
en es y en. La regla no depende de la pantalla: el servidor rechaza lo mismo si alguien llama a la ruta
(el agente, un script).

## Lo que se supone, y qué pasa si falla

- **Dos limpiezas a la vez** se reparten las filas (`skip locked`) y suman las dos al mismo día. Si
  falla `skip locked` (no lo hace en Postgres), un lote espera al otro: más lento, no distinto.
- **El reloj** que decide el día es el de la base (el que pasa `tick`). Si una instancia llamara a
  `housekeeping` con otra hora, el día saldría de esa hora: en el peor caso un día se cierra antes o
  después de lo esperado, sin perder una suma.
- **La zona es válida.** Si no, ese espacio se salta y se informa (arriba); los demás siguen.
- **Publicar justo después de encender.** Entre mirar la regla al encender y publicar una versión que la
  rompe pasa un instante en que está encendido y no cumple: lo cubre la tarea (siguiente vuelta). No
  hay datos en juego.
- **La memoria del aviso** se pierde al reiniciar: a lo más se repite el aviso, una vez por versión.

> **Nota (24-nov-2026):** lo de "El reloj" quedó atrás: el día de una suma sale ahora de la
> hora de la base, leída dentro del lote bajo un candado que también toma el cierre, y la tarea
> respeta la señal de corte. Lo que se supone ahora está en el
> [ADR 0135](0135-the-day-of-a-sum-is-not-a-closed-one.md).

## Propuestas (no estaban pedidas)

- La suma en `query_run_prune_day` y el cierre al terminar el día (la decisión pedía una fila por día
  y no decía cómo; la auditoría solo inserción obliga a cerrar el día para escribirla con el total).
- Que lo encendido sin cumplir quede encendido e inerte.
- Espera de 10 minutos para un dataset sin valores, y el aviso una vez por versión.
- `localDay` repetido en `platform` en vez de importar el motor de consultas.
- Que `active` en la ficha pase a ser falso con un valor por defecto que falta.

## Cambia pruebas que ya estaban en main

Se listan una por una en el PR. En corto: `retention-and-audit.test.ts` (cuatro pruebas esperaban la
fila apenas corre la limpieza: ahora la fila sale al cerrar el día), `cache-operations.test.ts` (la
ficha trae `blocked`), `dataset-client.test.ts` (su ficha de ejemplo trae `blocked`) y
`schema.test.ts` (una tabla y una migración más).

## Para las tareas que siguen

- **Quien lea la auditoría** (una pantalla de seguridad, otro cambio, una exportación) debe saber que
  `query_run.pruned` tiene dos formas: la vieja, una por hora, sin `day`, y la nueva, una por día, con
  `day`, `firstAt` y `lastAt`. Las viejas no se migran.
- **Un valor por defecto que no pasa su propia validación** (fuera de rango, una fecha mínima) sigue
  fallando en cada intento del precalentado. La misma regla (`resolveParameters` sobre los valores por
  defecto) lo cubre cambiando una línea de `parametersWithoutValue`; queda decidir si es "sin valor".
- **Otra tarea que calcule por la cola con los valores por defecto** (los refrescos programados de F4)
  debe usar `checkPrewarm`, no copiar la regla.
- **Otra acción de auditoría diaria o por lote** puede usar el mismo molde (tabla de sumas por día y
  cierre con `delete ... returning` en una transacción).
- **`pruneQueryRuns` cambió de firma**: ahora recibe la hora de la tarea y la retención, no el corte.

## Cómo se prueba

Ver el PR: cada regla tiene su prueba y se rompió a propósito para comprobar que da rojo.

## Nota del 27-nov-2026: el día lo lee el lector de core (ADR 0187)

`localDay` ya no repite la función de `@mixto/query`: lee el día con `zoneClock` de `@mixto/core`,
el mismo lector que usan `calendarDateIn` y la validación de la zona (`isTimeZone`). `platform`
sigue sin depender de `query`. Una zona que no existe es ahora un `AppError` con
`invalid_timezone`, y un instante fuera de los años 0001 a 9999, `date_out_of_range`; quien llama
sigue saltando el espacio ante cualquiera de los dos.
