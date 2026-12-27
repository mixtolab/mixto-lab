# 0187. Un solo lector de la hora de una zona, en core

Fecha: 2026-11-27. Estado: aceptada, revisada. Arreglo. Toca una ruta sensible:
`packages/query/src/` (`dates.ts`, `cache-expiry.ts`, `compare-times.ts`); no cambia SQL ni lo que
llega a una fuente.

## Contexto

Leer qué hora marca el reloj de una zona, o cuánto se adelanta, estaba escrito cinco veces, cada una
con su `Intl.DateTimeFormat`: el lector de `core` que creó otro cambio (`zone-clock.ts`, ADR 0169) y
cuatro copias, cada una con su excepción en `scripts/check-format.mjs`: `calendarDayIn` en
`query/dates.ts`, `wallClockAt` y `offsetAt` en `query/cache-expiry.ts`, `localDay` en
`platform/jobs/query-run-prune.ts` y `offsetFrom` en `query/compare-times.ts`. Una sexta lectura, la
validación de la zona en `apps/web/src/lib/workspace-settings.ts`, armaba otro `DateTimeFormat` con
`timeZone`. No se comportaban igual en los bordes del calendario.

## Decisión

**1. Todos leen con `zoneClock`.** Las cuatro copias y la validación pasan a `@mixto/core`. Lo que una
copia hacía y el lector no, se le sumó al lector:

- `instantsAt(wall)`: los instantes en que el reloj marca una hora de reloj, de menor a mayor. Dos si
  la hora se repite; si no existe, el primer instante que ya la pasó. Es lo que calculaba
  `instantsAtLocalTime` de la caché, y `startOfDay` es ahora su primer instante a medianoche.
- `dateAt(instant)`: la fecha `AAAA-MM-DD` de un instante en la zona. La usan `calendarDayIn` y
  `localDay`. `platform` sigue sin depender de `query`.
- `isKnownTimeZone(zona)`: si el lector puede armarse con esa zona. La usa `isTimeZone` de los
  ajustes, así que la zona que se guarda es la que después se lee.
- **La forma para series** (`zoneClock(zona, { series: true })`): el adelanto se pregunta en los dos
  bordes de cada hora UTC y, si es el mismo, vale para toda la hora. Era lo que hacía
  `compare-times.ts` (ADR 0162) y lo usa ahí. Recuerda cada borde mientras el lector vive, sin
  olvidar ninguno: lo que ocupa crece con lo leído, y se arma uno por serie (ver «Cambios de la
  revisión»). Sin la opción, cada lectura es una sola pregunta a `Intl`, que es lo barato para
  instantes sueltos (`shape-cost.test.ts` cuenta esas preguntas).

**2. Se queda la conducta más estricta,** la de `zoneClock`. Una zona que no existe es un `AppError`
con `invalid_timezone`; un instante, una hora o un día fuera de los años 0001 a 9999 en la zona, o un
instante que `Date` no puede contar, uno con `date_out_of_range`. Lo de alrededor de un instante (un
día antes, la hora siguiente) se mira sin ese tope, así que los bordes del calendario se leen. Lo que
cambió, cada uno con su prueba roja con el código de main:

| Copia                 | Caso                                  | Antes                                             | Ahora                      |
| --------------------- | ------------------------------------- | ------------------------------------------------- | -------------------------- |
| `calendarDayIn`       | `new Date(NaN)`                       | `RangeError` de `Intl`                            | `date_out_of_range`        |
| `instantsAtLocalTime` | `"+05:30"`, `0050-06-15` a las 10:00  | `Date.UTC` lo leía como 1950                      | `0050-06-15T04:30:00.000Z` |
| `instantsAtLocalTime` | `"+05:30"`, `0001-01-01` a las 00:00  | no miraba la era                                  | `0000-12-31T18:30:00.000Z` |
| `timeReader`          | `UTC`, `0001-01-01T00:00:00Z`         | `date_out_of_range` (preguntaba por el día antes) | el punto, `dayStart`       |
| `localDay`            | un instante de 1 a. C. y uno de 10000 | `"0001-12-31"`, `"10000-01-01"`                   | `date_out_of_range`        |
| `localDay`            | una zona que no existe                | `RangeError`                                      | `invalid_timezone`         |

Para la limpieza no cambia nada visible: la hora es la de la base, y quien llama atrapaba cualquier
error y saltaba el espacio. Las demás coinciden en todo lo de 0001 a 9999 lejos de los bordes (la
revisión lo midió en 22 zonas).

**3. `compare-times.ts`** saca del lector la segunda vuelta de una hora repetida (`instantsAt`: hay un
instante anterior con la misma hora) y el comienzo del día (`startOfDay`, uno por día seguido). El
texto de la fecha y la hora lo sigue armando él. _(Cambió en la segunda ronda: lee cada punto con
`point`, que también escribe la fecha y la hora. Ver «Segunda ronda de la revisión».)_

**4. Sin excepciones.** Se borran de `check-format.mjs` las cuatro de las copias y la de
`workspace-settings.ts`, que ya no usa `Intl.DateTimeFormat`.

**5. La regla** (`scripts/check-zone-reader.mjs`, corre en `check-zone-reader.test.mjs` con
`pnpm test`): en el código del producto, fuera de `zone-clock.ts` y de `format.ts`, da rojo cualquier
`DateTimeFormat` que no sea `Intl.DateTimeFormat().resolvedOptions()` sin nada entre los paréntesis
(lee la zona del equipo; lo usan `i18n/request.ts` y el formulario del espacio), y cualquier
`Temporal`. _(Cambió en la segunda ronda: tampoco deja pasar esa forma; la zona del equipo es
`deviceTimeZone`, del lector.)_ No tiene excepciones. Es más estricta que «un `DateTimeFormat` con `timeZone`» porque
las opciones pueden llegar en una variable. **Propuesta:** `Temporal` no lo pedía el issue; Node 24
no lo trae, pero cuando lo traiga también lee zonas.

## Cómo se comprueba

- `packages/core/src/zone-clock.test.ts`: la hora repetida y la que no existe en `Europe/Madrid` y en
  `America/Santiago`, el día saltado de Apia, los bordes del calendario, `dateAt`,
  `isKnownTimeZone`; la forma para series lee lo mismo que la suelta en siete zonas (un año entero,
  cada 53 minutos, y cada comienzo de día), pregunta menos de una vez cada 20 instantes en una serie
  de un minuto, y no vuelve a preguntar lo que ya leyó en una serie revuelta de 22.000 horas (con el
  tope de 10.000 de la primera versión, esa prueba da rojo).
- Las pruebas de cada copia: `dates.test.ts`, `cache-expiry.test.ts` (suma la hora repetida y la
  medianoche que no existe en Santiago), `compare-times.test.ts` y `query-run-prune.test.ts`. Las de
  la tabla de arriba dan rojo con las cuatro copias de main.
- `scripts/check-zone-reader.test.mjs`: el repo pasa, y con la copia de `dates.ts` de main de vuelta
  da rojo (`git show origin/main:packages/query/src/dates.ts > packages/query/src/dates.ts && node
  scripts/check-zone-reader.mjs`: dos líneas, salida 1).
- Costo de la comparación, con el arnés del ADR 0162 (`pnpm exec tsx
  packages/query/src/measure/compare-measure.ts America/Santiago`, 100.000 filas, mediana de 5, en el
  turno, carga de 7 a 13): «un instante distinto por fila» da 851 ms con main y 780 ms con la rama;
  los otros tres casos, iguales (27/28, 388/377 y 79/81 ms).

## Qué se supone, y qué pasa si falla

Ningún dato se pierde ni se cambia: el lector solo responde, y lo que guarda una tarea (el día de la
limpieza, cuándo vence la caché) sigue igual que antes en los años 0001 a 9999 lejos de los bordes.

- Que una zona no cambia de adelanto dos veces entre dos días seguidos (ADR 0169). Si pasara, una
  hora o un comienzo de día de esos podría salir corrido.
- La forma para series supone además que no cambia dos veces en una misma hora UTC (ADR 0162). Es
  más débil que la anterior. Si pasara, un instante de esa hora se leería con el adelanto de sus
  bordes.

## Para las tareas que siguen

- **Tarea 14 (series):** quien lea muchos instantes cercanos usa `zoneClock(zona, { series: true })`,
  uno por serie, y lo suelta con ella: recuerda todo lo que lee mientras vive. Para unos pocos
  sueltos, sin la opción. La fecha de un instante es `dateAt`; con la hora, la vuelta y el comienzo
  del día, `point`, que es lo barato para una serie: `instantsAt` y `startOfDay` buscan desde la hora
  de reloj y miran horas que la serie no toca.
- `timeTicks` de la capa de gráficos arma un lector suelto cada vez que la librería pide las marcas
  (ADR 0169). Podría usar la forma para series; no se midió si hace falta.
- La regla lee texto, como `check-format`: no ve `Intl` guardado en otra variable
  (`const I = Intl`). Eso ya lo marca `check-format` (un `Intl` suelto es un uso sin excepción).

## Cambios de la revisión

Revisó: Opus, esfuerzo alto (27-nov-2026).

**El tope de 10.000 bordes de la forma para series se quitó (grave, de mantenimiento).** Era un
número fijo sin razón escrita y, al pasarlo, el lector olvidaba el borde más viejo y lo volvía a
preguntar. Eso solo es barato si la serie se lee en orden y toca menos de 10.000 horas. Una
comparación de período lee las filas en el orden en que las entrega la consulta, que puede no estar
ordenada, y el tope de filas de fábrica (100.000) deja pasar series de años. Medido en el turno,
`timeReader` en `America/Santiago`, 100.000 instantes, mediana de 3, contra main y contra la rama
sin el tope:

| Serie                                     | Main     | Con el tope | Sin el tope |
| ----------------------------------------- | -------- | ----------- | ----------- |
| Una por minuto, en orden                  | 157 ms   | 131 ms      | 127 ms      |
| Una por minuto, revuelta                  | 193 ms   | 213 ms      | 193 ms      |
| Una por hora, 11 años, en orden           | 629 ms   | 1.324 ms    | 529 ms      |
| Una por hora, 11 años, de la última atrás | 634 ms   | 1.312 ms    | 534 ms      |
| Una por hora, 11 años, revuelta           | 718 ms   | 23.671 ms   | 628 ms      |
| Una por día, 274 años, revuelta           | 1.684 ms | 30.246 ms   | 3.477 ms    |

La comparación corre en el proceso del servidor web, de una sola vez: con el tope, esos 24 s
bloqueaban el proceso entero. Sin el tope, la memoria que ocupa el lector al terminar fue de 4 MB en
las series por hora y 29 MB en la de 274 años (main: 5 y 20 MB). Crece con lo leído, como la serie
misma, que ya está en memoria, y se suelta con el lector, que se arma uno por comparación. Es lo que
hacía `compare-times.ts` en main (ADR 0162).

La prueba nueva de `zone-clock.test.ts`, «recuerda lo que leyó mientras vive…», lee 22.000 horas de
Santiago revueltas con semilla fija, como lo hace `compare-times.ts`, y cuenta las preguntas a
`Intl`. Con el tope daba rojo: 189.625 preguntas, con un límite de 44.000. Se borró la prueba
«recuerda a lo más 10.000 bordes…», que fijaba justo el olvido.

El arnés del ADR 0162 se reproduce: «un instante distinto por fila», 823 ms con main y 754 ms con
la rama. Solo mide una serie por minuto en orden (unas 1.700 horas), que nunca llegaba al tope.

**Lo demás se comprobó y queda igual.** Comparé las copias de main con la rama en 22 zonas (Santiago,
Madrid, Nueva York, Lord Howe, Chatham, Katmandú, La Habana, Asunción, Beirut, El Cairo, Troll, St.
John's, Apia, São Paulo, Teherán, Kiritimati, Scoresbysund, Dublín, Casablanca, `UTC`, `Etc/GMT+3`
y `+05:30`), alrededor de cada cambio de hora de 1994, 2011, 2016, 2018, 2025, 2026 y 2031:

- `timeReader`: 237.944 puntos cada 10 minutos, en orden y revueltos. Las únicas diferencias son las
  44 del primer día del calendario de la tabla de arriba.
- `instantsAtLocalTime` y `cacheExpiresAt` (`daily_at` cada 30 minutos): 771.264 casos, sin
  diferencias.
- `localDay` contra `calendarDayIn`: 593.486 minutos, sin diferencias.

## Segunda ronda de la revisión

Construyó: Opus, esfuerzo alto (27-nov-2026). Cuatro puntos del orquestador.

**1. La comparación ya no es más lenta que main.** Con la revisión, una serie revuelta de 100.000 días
tardaba el doble que main. La causa: `timeReader` preguntaba, por cada punto, `instantsAt` (cinco
miradas a un día o dos del instante y sus candidatos) y `startOfDay` (otras tantas alrededor de la
medianoche, una vez por día seguido). En una serie por día revuelta, esas miradas caen en horas que
la serie no toca, así que casi todas eran preguntas nuevas a `Intl`, y el último día recordado nunca
servía. Ahora el lector tiene `point(instante)`, que hace las miradas de main: un día antes (si el
reloj iba más adelantado, se atrasó entre medio, y es la segunda vuelta si el instante de ese atraso
marcaba la misma hora) y un milisegundo antes (empieza el día si ese ya era del día anterior). Las
dos miradas caen casi siempre en horas que la serie ya preguntó. Una prueba nueva compara `point` con
`instantsAt` y `startOfDay` en seis zonas cada 15 minutos de un año: la regla vive en los dos lados.
Quitando cada guarda de `point` da rojo (7 y 4 fallas).

Medido con un arnés nuevo, que repite los casos de la revisión (`pnpm exec tsx
packages/query/src/measure/time-reader-measure.ts America/Santiago`: 100.000 instantes, mediana de
3, revueltas con semilla fija). Las tres columnas, una detrás de otra en el mismo turno, con
`compare-times.ts` de main, de la rama tras la revisión (`0941f227`) y de ahora. La máquina estaba
cargada (`uptime`: 17,58 20,42 17,34): valen las proporciones.

| Serie                            | Main     | Tras la revisión | Ahora    |
| -------------------------------- | -------- | ---------------- | -------- |
| Una por minuto, en orden         | 156 ms   | 130 ms           | 113 ms   |
| Una por minuto, revuelta         | 180 ms   | 194 ms           | 147 ms   |
| Una por hora, en orden           | 641 ms   | 572 ms           | 550 ms   |
| Una por hora, de la última atrás | 634 ms   | 567 ms           | 547 ms   |
| Una por hora, revuelta           | 711 ms   | 669 ms           | 556 ms   |
| Una por día, revuelta            | 1.706 ms | 3.070 ms         | 1.457 ms |

El arnés del ADR 0162 (`pnpm exec tsx packages/query/src/measure/compare-measure.ts
America/Santiago`, columna «Comparar», mediana de 5, main y ahora en el mismo turno, carga de 11 a
18): 28/28, 389/388, 81/81 y, en «un instante distinto por fila», 847 ms con main y 772 ms ahora.

**2. La zona del equipo también va por el lector.** La nota del ADR 0164 decía que `zone-clock.ts` era
la única excepción de lectura de zona de `check-format`, pero `apps/web/src/i18n/request.ts` y
`workspace-fields.tsx` conservaban la suya de `Intl.DateTimeFormat`: leían la zona del servidor y la
del navegador con `Intl.DateTimeFormat().resolvedOptions()`. Ahora usan `deviceTimeZone()`, del
lector. Se borró la excepción de `request.ts`, y la del formulario quedó solo con
`Intl.DisplayNames`, que nombra monedas e idiomas. La regla `check-zone-reader` ya no deja pasar
ningún `DateTimeFormat` fuera del lector y de `format.ts`, y su prueba lo dice. La nota del ADR 0164
ahora es cierta.

**3. El texto de la fecha y la hora.** `core` no tenía una forma pública de escribir una fecha
`AAAA-MM-DD`: `format.ts` escribe para personas, según el idioma, y `dateAt` la armaba adentro. Ahora
`point` devuelve la fecha y la hora escritas con la misma función que usa `dateAt`, y
`compare-times.ts` ya no tiene su propio relleno de ceros. Solo les suma la fracción que trae el
texto. `dates.ts` (`fromDayNumber`) sigue escribiendo fechas de calendario sin zona con la suya: no
lee una zona, y pasarla a `core` es otro cambio.

**4. `isTimeZone` tiene su prueba** en `apps/web/src/lib/workspace-settings.test.ts`: acepta un
nombre IANA, un alias y un desfase fijo; rechaza una zona que no existe, una vacía, una con espacio
y una de más de 64 letras; cada zona que lista `Intl.supportedValuesOf("timeZone")` la acepta y la
puede leer el lector (`isKnownTimeZone` y `dateAt`), y el esquema de los ajustes devuelve la clave
`timezone`.
