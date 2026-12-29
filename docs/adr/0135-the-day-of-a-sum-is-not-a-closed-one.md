# 0135. El día de una suma de la limpieza no puede ser uno ya cerrado

Fecha: 2026-11-24. Estado: en main, sin revisar. Arreglo (N3), grave 2 de la
frontera F1-3. Sigue al [ADR 0116](0116-one-row-per-day-and-no-prewarming-without-a-value.md). No toca rutas sensibles.

## El problema

Cada lote de la limpieza sumaba lo borrado al día que sale de `now`, la hora con que arrancó la
corrida. Una corrida larga, o un proceso detenido que despierta, trae la hora de ayer: si otra
corrida ya cerró ese día, la suma lo recreaba y el cierre siguiente escribía una segunda
`query_run.pruned` para el mismo día y espacio. Además la tarea no miraba la señal de corte: dada por
fallida, seguía borrando.

## Qué se decidió

1. **El día de una suma sale de la hora de la base, leída dentro del lote y después de tomar un
   candado.** El día es `localDay(zona, max(now, clock_timestamp()))`: nunca anterior al de la base.
   No se usa `now()` (es la hora de inicio de la transacción, anterior al candado).
2. **Un turno por espacio que toman las dos cosas**: la fila del espacio en `workspace`, con
   `select ... for no key update` (`lockPruneDays`), tomado por la suma (en orden de espacio, tras
   borrar) y por el cierre (antes de tomar cada día). Se suelta al terminar la transacción. No es
   un `pg_advisory_*`: el [ADR 0067](0067-first-start-takes-turns.md) los prohíbe, porque un
   número suelto no es de nadie. La fila es algo que la base nombra. Elegí `no key update` y no
   `update`: solo choca con otra suma, otro cierre o un cambio de los ajustes del mismo espacio;
   insertar historial o auditoría del espacio (que toma `for key share` sobre la fila) no espera, y
   dos espacios distintos tampoco. Los dos toman las filas en orden de espacio, así que no se
   traban entre sí. Así una
   suma o ya terminó antes del cierre (y su total entra al día) o llega después y ve la hora de la
   base, que ya no es la de un día cerrado. Nada depende de que la corrida termine antes de
   medianoche.
3. **La señal de corte llega a los lotes.** `housekeeping` recibe la señal del programador y
   `pruneQueryRuns` y `closePruneDays` la miran antes de cada lote y al abrir su transacción: dada
   por fallida, la tarea no borra otro lote.
4. Una suma que llega con la base ya en otro día **va al día abierto** (el de la base), sin perderse.

Sin migración: no hace falta una marca de días cerrados, porque el día de una suma sale de la base y
el cierre solo cierra días anteriores a su `now`.

## Lo que se supone, y qué pasa si falla

- **`now` del cierre no va por delante de la base** (`tick` lo saca de la base). Si fallara, un día
  se cierra antes de tiempo y una suma de ese día abre otra fila que se cierra aparte: dos filas de
  auditoría, ninguna suma perdida.
- **El reloj de la base avanza** (`clock_timestamp()`). Si retrocediera, ocurre lo mismo que arriba.
- **Quien tenga la fila del espacio tomada por fuera** (un cambio de ajustes, quien opera la base)
  hace esperar a la suma o al cierre de ese espacio hasta que termine su transacción. Quien puede
  tomar esa fila ya puede escribir en el espacio. Un espacio borrado a mitad de lote no tiene fila:
  la suma falla por la llave foránea, el lote se deshace entero (borrado y suma) y lo toma la hora
  siguiente; no se pierde nada.
- **Parada tras el lote**: un lote en curso termina (borrado y suma son una transacción); lo que
  quede lo toma la hora siguiente.

## Propuestas (no estaban pedidas)

- El parámetro `clock` de `pruneQueryRuns`, solo para que las pruebas muevan la hora de la base.

## Para las tareas que siguen

- Si se agrega otra suma o cierre sobre `query_run_prune_day`, debe tomar `lockPruneDays`.
- Ningún turno nuevo va sobre un `pg_advisory_*` (ADR 0067, `pnpm check:locks`).
- Una tabla o columna de "último día cerrado" por espacio permitiría eliminar la suposición del
  `now` del cierre; requiere migración y no se hizo aquí.
