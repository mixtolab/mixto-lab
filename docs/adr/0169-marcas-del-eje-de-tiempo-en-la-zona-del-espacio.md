# 0169. Las marcas de un eje de tiempo, en la zona del espacio

Fecha: 2026-11-26. Estado: aceptada, revisada. Arreglo. No toca rutas sensibles.

## Contexto

En un eje de tiempo, ECharts 6.1.0 decide **dónde** van las marcas con la zona del equipo que dibuja
(`createIntervalTicks`, en `echarts/lib/scale/Time.js`, usa `getHours`, `setDate` y compañía). Cada
marca escribía bien la hora en la zona del espacio (ADR 0164), pero un espacio en `America/Santiago`
visto desde otra zona mostraba «21:00» donde debía haber una medianoche.

## Decisión

**1. La capa calcula las marcas** (`packages/charts/src/time-ticks.ts`). La hora de reloj de la zona
la lee un módulo nuevo de `core`, `zone-clock.ts`: `zoneClock(zona)` da, de un instante, la hora de
reloj y el adelanto (`at`), y el primer instante de un día (`startOfDay`). Una zona que no existe y
lo que cae fuera de los años 0001 a 9999 son un `AppError` con su razón.

**Va en `core` y está pensado para ser el único lector** (decisión del orquestador, 26-nov-2026).
En main ya había tres lectores de zona escritos con `Intl` (`query/dates.ts`, `query/cache-expiry.ts`
y `platform/jobs/query-run-prune.ts`), y la tarea 7, que entró antes que este arreglo, sumó un cuarto
(`query/compare-times.ts`).
`charts` no puede importar `query`, así que escribirlo en la capa habría sido el quinto. `core` lo
pueden usar todos, y `format.ts` no es el lugar: escribe texto, no hace cuentas de calendario.
`check-format` le da su excepción a este archivo y la capa no usa `Intl`. **Esta tarea no migra los
otros lectores:** va en un arreglo aparte.

- **Pasos:** milisegundo, segundo, minuto, hora (1, 2, 3, 4, 6, 12), día (1, 2, 4), semana (1, 2),
  mes (1, 2), trimestre (1, 2) y año (de 1 a 5.000). Se toma el primero que no sea más de un décimo
  más corto que lo que la librería calcula entre dos marcas (el tramo dividido por `splitNumber`,
  acotado por `minInterval` y `maxInterval`). **No hay clave nueva de granularidad:** quien quiera
  marcas no más finas que la semana usa `minInterval`.
- **Un día empieza en su primer instante.** Si la medianoche se repite, vale la primera; si no
  existe (`America/Santiago` salta de las 23:59 a la 01:00), el primer instante cuyo reloj ya la
  pasó. Un día que la zona se saltó entero (`Pacific/Apia`, 30-dic-2011) empieza donde el siguiente
  y no da dos marcas.
- **Dentro del día,** las marcas son las horas, minutos o segundos redondos del reloj de la zona. La
  hora que se repite da sus dos marcas y la que no existe, ninguna. Con pasos de horas, cada día
  tiene además la marca de su comienzo, también el que no tiene medianoche.
- **La semana** empieza el día que dice el espacio (`workspace.week_start`, 1 a 7).
- Las de varios días o semanas se cuentan desde una fecha fija, y las de meses y años desde enero y
  desde el año 0: al acercar o correr el eje no cambian de lugar.
- **Tope:** el paso nunca es tan fino que el tramo pida más de 1.000 marcas (`MAX_TIME_TICKS`),
  aunque la opción pida más con `splitNumber`; solo se suman los comienzos de día de un paso de
  horas. Un tramo fuera de los años 0001 a 9999 no lleva marcas: quedan los dos bordes.

**2. Cómo se las entrega: respondiendo `getTicks` de la escala de tiempo** (`time-scale.ts`). Otro
cambio proponía marcas fijas o, si no se podía, un eje de categoría.

- La librería tiene marcas fijas públicas (`axisLabel.customValues` y `axisTick.customValues`), pero
  son una lista quieta, y el tramo del eje lo decide ella: cambia con el zoom (`dataZoom` está
  registrado), al esconder una serie desde la leyenda y cuando unas barras ensanchan el eje. Las de
  la lista que caen fuera se descartan (`parseTickLabelCustomValues`, en
  `coord/axisTickLabelBuilder.js`), así que al acercar podía quedar sin ninguna. Rehacer la lista
  pedía escuchar cada causa, leer el tramo de una pieza interna y volver a dibujar.
- Un eje de categoría perdería la escala de tiempo: distancias proporcionales, zoom por instante y
  puntos sin dato.
- `getTicks` es donde la librería pide las marcas (rótulos, rayas, grilla y marcas menores), con el
  tramo que el eje tiene en ese momento. No hay estado que se atrase.

**3. El calendario viaja en `useUTC`.** Es la única clave de la opción que la librería le entrega a
la escala tal como viene, así que cada gráfico lleva el suyo (nada global). La capa pone ahí
`{ mxCalendar: { timeZone, weekStart } }`. Una opción sigue sin poder escribir `useUTC`. Para el
resto de la librería es un valor verdadero, que pide UTC. Quién lo lee en 6.1.0
(`grep -rnE "useUTC|isUTC" node_modules/.pnpm/echarts@6.1.0/node_modules/echarts/lib`): la escala de
tiempo, para sus marcas (las que se reemplazan) y sus rótulos de fábrica, y el aviso, para escribir un
valor de tiempo sin `valueFormatter` y para un `formatter` dado como texto. La capa pone sus rótulos y
su `valueFormatter` y rechaza el `formatter` de una opción (ADR 0164); `written-values.test.ts` falla
con una cifra dibujada que no haya escrito el formateador.

**4. Una sola zona.** `Formatter` de `@mixto/core` dice ahora su `timeZone`, y las marcas usan esa:
no se pueden escribir las horas en una zona y poner las marcas en otra. El primer día de la semana
entra en `ChartValues.weekStart`, y en la app baja del espacio por `ChartFormatProvider`. No cambia
ningún documento guardado.

**5. Sin zona** (el navegador no conoce la del espacio, ADR 0164, punto 3) quedan las marcas de la
librería: ningún rótulo dice una hora, todos dicen que no hay zona.

**6. Una opción no fija marcas** en un eje de tiempo: `customValues` se rechaza.

## Cómo se comprueba

- `packages/charts/src/time-ticks.test.ts`, sin navegador: lee las marcas del gráfico armado por la
  capa, con un caso por cada una de `GRANULARITIES`, los dos cambios de hora de `America/Santiago`,
  el día saltado de Apia, las semanas desde el lunes y desde el domingo, zoom, datos nuevos, tema,
  barras, `minInterval`, tope y años fuera de rango. Cada caso pide dos zonas lejanas, así que da
  rojo sin el arreglo sea cual sea la zona de la máquina.
- `packages/core/src/zone-clock.test.ts`: los dos cambios de hora, la medianoche que no existe y la
  que se repite, el día saltado, la zona que no existe y los años fuera de rango.
- `e2e/graficos-marcas.spec.ts`, en escritorio y teléfono: navegador en `Asia/Kolkata`, espacio en
  `America/Santiago`, y cada rótulo pintado es una medianoche del espacio.

La muestra de gráficos suma un eje de tiempo (propuesta: el plan no la pedía; hacía falta para
usarlo y recorrerlo). La galería de librerías (`apps/chart-gallery`) no usa la capa: no cambia.

## Qué se supone, y qué pasa si falla

En ningún caso se pierde ni se cambia un dato: una marca es dónde se traza una raya.

- Que `TimeScale.getTicks`, `_useUTC`, `_interval` y `_approxInterval` siguen como en 6.1.0, la
  versión exacta del `package.json`. Si el método desaparece, la capa falla al cargar; si cambia lo
  demás, `time-ticks.test.ts` da rojo.
- Que una zona no cambia de adelanto dos veces entre dos días seguidos. Si pasara, una marca de
  ese día podría quedar corrida o faltar; cada una seguiría diciendo la hora que señala.
- Que el navegador y el servidor tienen datos de zonas parecidos. Un navegador con reglas viejas
  pone las marcas y escribe las horas con las suyas: coinciden entre sí.

## Para las tareas que siguen

- `timeTicks` arma un lector de zona cada vez que la librería pide las marcas, y los pide varias
  veces por dibujo. No se midió su costo. Si pesa, el lector puede guardarse uno por gráfico.
- **El arreglo de los lectores de zona:** pasar a `zoneClock` los de `query` y `platform`. Quien
  necesite saber el día de un instante divide `at(instante).wall` por un día.
- **Tarea 14 (series):** con datos por período, pasar en `minInterval` el largo del período, para
  que el eje no marque horas entre dos semanas. Si una serie tiene datos por semana y se quiere una
  marca por cada punto, sin elegir el paso por el tramo, eso sería una clave declarativa nueva.
- Los rótulos de un eje de tiempo dicen siempre fecha y hora cortas (ADR 0164, punto 12). En una
  caja angosta se enciman si el widget no pide `axisLabel.hideOverlap`. Una forma que según la marca
  diga solo la fecha o el mes es una decisión de diseño para esa tarea.
- Las marcas menores (`minorTick`) parten en tramos iguales lo que hay entre dos marcas: entre dos
  comienzos de mes no caen en días enteros.

## Cambios de la revisión

- **Un tramo con fracción de milisegundo se dibuja.** El eje empieza y termina donde los datos, y un
  instante en milisegundos puede traer decimales (un dato con microsegundos, una cuenta con
  segundos), también al acercar con el zoom sobre él. `zoneClock().at` solo lee milisegundos
  enteros y lanzaba `date_out_of_range`: el gráfico entero dejaba de dibujarse, cuando con la capa
  de main se dibujaba. `timeTicks` hace ahora sus cuentas con el primer y el último milisegundo
  entero del tramo, que es donde puede caer una marca. El contrato de `zone-clock` no cambia.
- **Pruebas:** `time-ticks.test.ts` suma datos con fracción (de días y de horas), fracción antes de
  1970, zoom por porcentaje sobre un tramo con fracción, un tramo sin ningún milisegundo entero y
  una serie vacía o sin datos. Y una prueba con tramos generados con semilla fija (400 tramos, la
  mitad cerca de hoy y la otra en cualquier parte de los años 0001 a 9999, de un milisegundo a unos
  10.000 años, en diez zonas, con cualquier primer día de la semana): ninguno lanza, y cada marca
  es un milisegundo entero del tramo, sin repetir, en una hora redonda de la zona o en el comienzo
  de un día. Sin el arreglo, las seis daban rojo.
- **Medido en la revisión:** con la capa de main y la app de la rama, `graficos-marcas.spec.ts` da
  rojo en escritorio y teléfono. `zone-clock` coincide con los lectores de `query`, de `platform` y
  con `compare-times.ts` de la tarea 7 en 22 zonas (bitácora de F2). Ninguna zona de
  `Intl.supportedValuesOf("timeZone")` cambia de adelanto dos veces en menos de 48 horas entre 1850
  y 2040, mirada cada 6 horas: el supuesto de arriba no se pudo provocar.

## Nota del 27-nov-2026: el lector único (ADR 0187)

El arreglo pasó a `zoneClock` los cuatro lectores de `query` y `platform`, y la validación
de la zona de los ajustes. El lector suma `instantsAt`, `dateAt`, `isKnownTimeZone` y una forma para
series; `startOfDay` es ahora el primer instante de `instantsAt` a medianoche, con la misma conducta.
`zone-clock.ts` sigue siendo la única excepción de lectura de zona en `check-format` (también lee
la zona del equipo, `deviceTimeZone`), y la regla nueva `check-zone-reader` da rojo con cualquier
otra.
