# 0089. El fin del día y el segundo intercalar llegan, y el borde del almacén no vuelve nulo

Fecha: 2026-11-21. Estado: aceptada, revisada (frontera F1-2; ver "Cambios de la revisión" y "Decisiones del equipo
después de la revisión", al final). Otro pendiente
(nivel N2, frontera F1-2). Cambia el contrato del conector (ADR 0066, punto 10) por decisión de
el equipo del 21-nov-2026. Toca `packages/connectors/src/values.ts` (ruta sensible): lleva revisión
propia.

## Contexto

La revisión propia encontró valores que la fuente entrega bien y que el conversor común
descartaba sin aviso:

- `time '24:00:00'` (el fin del día) y `timestamp`/`timestamptz` escritos con `24:00:00`.
- El segundo intercalar, `23:59:60`.
- En el almacén, un instante que la base redondea al año 10000, que el tipo común no tiene.

## Decisión

**Como Postgres** (el equipo, 21-nov-2026). Se comprobó contra Postgres 16.16 y 17: en `time`,
`24:00:00` vale; `23:59:60` queda `24:00:00` y `12:00:60` queda `12:01:00`; en `timestamp` y
`timestamptz`, `24:00:00` es el comienzo del día siguiente y el segundo 60 pasa al minuto
siguiente, con su fracción (`12:00:60.5` queda `12:01:00.5`); `24:00:00.5` y `23:59:60.5` son un
error, porque la hora escrita no puede pasar de `24:00:00`. `timetz` no es del contrato y llega
como texto.

1. `toCommonValue("time", …)` acepta `24:00:00` y pasa el segundo 60 al minuto siguiente.
2. `toCommonValue("datetime", …)`, con zona o sin ella, lleva el `24:00:00` y el segundo 60 al
   día o al minuto siguiente. Se resuelve con `Date`, que ya sabe pasar de día, de mes y de año.
   Sin zona, el año se mira después de pasar de día: si cae en el año 10000, llega nulo (no cabe).
3. La hora escrita no pasa de `24:00:00` (como Postgres): el segundo 60 lleva su fracción salvo
   en `23:59:60`, y `24:00:00` no lleva ninguna. Una hora que Postgres rechaza es un error, no un
   nulo (ver "Decisiones del equipo después de la revisión"). Los años fuera de 0001 a 9999 siguen
   llegando nulos.
4. `isCommonValue("time", "24:00:00")` es verdadero. Un `datetime` nunca lleva `24` ni `60`.
5. **El almacén.** Un `time` redondeado al borde ya vuelve como `24:00:00` (antes, nulo). Un
   `datetime` que desde `9999-12-31T23:59:59.9999995` se redondearía al año 10000 se **rechaza al
   cargar** (`storageText`, error de configuración, sin el valor), porque la lectura no puede
   devolverlo. Se rechaza y no se recorta: el almacén redondea la séptima cifra en todo el rango, y
   recortarla solo en ese borde sería tratarla de dos maneras.

Ordenar, filtrar y comparar un `time` con `24:00:00` funciona porque es el mayor y su texto ordena
igual que su valor; el almacén lo guarda en `time without time zone`, que lo admite.

## Lo que se supone, y qué pasa si falla

- **Que la base redondea a microsegundos con 7 cifras o más.** Si otra versión redondeara distinto,
  el rechazo del borde seguiría siendo un error visible (no un nulo) en lo que cruce, y lo que no
  se rechazó volvería como valor o como nulo por el año fuera de rango: se vería en la prueba de
  carga y lectura del almacén, que corre contra la base de cada versión.
- **Que una fuente acepta `24:00:00` como parámetro `time`.** Si no (otra bodega), la fuente falla
  con su error y el valor no se cambia.

## Lo que cambia para lo que ya está guardado

Nada. Un documento guardado con un `time` o un `datetime` ya cumplía la forma única; esta decisión
solo **suma** una forma válida (`24:00:00` en `time`). No cambia ningún esquema ni hay conversión.

## Para las tareas que siguen

- Un conector nuevo no normaliza a mano estos valores: los pasa por `createRowEncoder`.
- Quien dibuje o formatee un `time` debe aceptar `24:00:00` (hoy nada en la app lo interpreta).
- Si una fuente tiene un `time` sin `24:00:00` (por ejemplo, un parámetro de bodega), la suite de
  conformidad podría pedir un caso de borde; queda como propuesta.
- El comienzo del año 10000 no cabe en el tipo común: si el equipo quisiera ampliar el rango, es otra
  decisión del contrato.

## Cambios de la revisión

Revisión propia (2026-11-21), en otra sesión y desde cero, contra Postgres 16.16 y
17.12. Un hallazgo grave, arreglado con sus pruebas. Lo demás se sostiene.

**El grave: el segundo 60 con fracción llegaba nulo, y Postgres lo acepta**

- El arreglo pedía que `24:00:00` y el segundo 60 vinieran sin fracción, y el punto 10 del ADR
  0066 lo daba como la regla de Postgres. No lo es. Postgres pide que la hora escrita no pase de
  `24:00:00`: rechaza `24:00:00.5` y `23:59:60.5`, pero acepta `12:00:60.5` (queda `12:01:00.5`) en
  `time`, `timestamp` y `timestamptz`.
- Lo que se perdía: un segundo intercalar con fracción escrito con la hora de un lugar. El del
  31-dic-2016 en Tokio es `2017-01-01T08:59:60.5+09:00`; Postgres lo lee como
  `2017-01-01 00:00:00.5+00`, y el conversor entregaba `null`. Por el conector de API, en una
  columna con otras fechas, llegaba nulo sin aviso. En un archivo era un error que se ve, y por el
  conector de Postgres no pasa, porque la base ya lo entrega normalizado.
- El arreglo (`isWrittenClockTime`): el segundo 60 pasa al minuto siguiente con su fracción,
  salvo en `23:59:60`, donde la fracción lo dejaría más allá del fin del día.
- De paso, el mismo camino sin zona miraba el año antes de pasar de día: `0001-12-31 24:00:00 BC`
  (que Postgres lee como `0001-01-01 00:00:00`) y `0000-12-31T24:00:00` llegaban nulos. Ahora el
  año se mira después. La forma con `BC` es paridad con Postgres. La forma `0000` no: Postgres
  rechaza ese año con cualquier hora, y el conversor lo lee como ISO 8601, igual que ya hacía con
  zona (ADR 0084, que decía que el `0000` sin zona seguía nulo: ahora llega cuando el fin del día
  lo lleva al año 0001).
- Pruebas que fallan sin el arreglo: dos en `values.test.ts` (una tercera fija lo que sigue
  llegando nulo), una en el conector de API (`records.test.ts`), una en archivos (`cells.test.ts`)
  y dos contra la base en `postgres.fin-del-dia.test.ts`. Una de estas pregunta a la base por 400
  horas escritas en cinco formas (`time`, `timestamp` y `timestamptz`, y el último día del
  calendario) y pide que el conversor entregue lo mismo que ella acepta y nulo lo que rechaza.

**Lo que se comprobó y se sostiene**

- Las 10 pruebas del arreglo fallan con el `values.ts` y el `postgres-values.ts` de main (4, 2, 1
  y 3), como dice el PR.
- Contra Postgres 16.16 y 17.12, 48.495 textos de `time`, `timetz`, `timestamp` y `timestamptz`:
  las dos versiones dan lo mismo en todos, y el conversor no acepta nada que la base rechace. Esa
  muestra no trae el año `0000`, que es la única forma que el conversor acepta y Postgres no.
  `date` no cambia: el tipo común solo lee `AAAA-MM-DD`.
- Lo que ya andaba llega igual: tres millones de textos al azar por el conversor de main y por el
  nuevo, idénticos salvo donde main daba nulo por la hora 24 o el segundo 60. Todo lo que sale
  tiene la forma común.
- El almacén: 7.500 valores con siete a nueve cifras de fracción, cargados y leídos. Ninguno
  vuelve nulo ni corrido en más de medio microsegundo, y solo se rechaza lo que cruza al año 10000.
- No hay documento guardado que convertir: solo se suma una forma válida de `time`.

**Quedó abierto** (lo resolvió el equipo el mismo día: ver la sección que sigue)

- Para el equipo: `2016-12-31T23:59:60.5Z`, un segundo intercalar de verdad en UTC y con fracción,
  llegaba nulo porque Postgres lo rechaza.
- Los años fuera de 0001 a 9999 llegan nulos sin aviso (`9999-12-31 24:00:00` sin zona, y lo que
  una consulta calcula en el almacén): es la regla del contrato desde el ADR 0022, no algo de este
  arreglo.
- Los menores están en el informe del PR de la revisión.

## Decisiones del equipo después de la revisión (2026-11-21)

**1. Una hora que Postgres rechaza es un error que se ve, como en Postgres. Nunca llega nula sin
aviso.** Vale para `2016-12-31T23:59:60.5Z` y para toda hora escrita que Postgres rechaza.

- La regla entera, medida contra Postgres 16.16 y 17.12: es un error todo lo que pasa de
  `24:00:00` (`24:00:00.5`, `23:59:60.5`, `24:00:60`, `24:01:00`) y todo lo que no es una hora
  (hora 25, minuto 60, segundo 61), en `time` y en `datetime`, con zona o sin ella. Antes todo eso
  llegaba nulo; `10:61:00` y `25:00:00`, desde el ADR 0022.
- `toCommonValue` lanza el error interno de siempre (`invalid_common_value`, sin el valor). No se
  creó un error nuevo a propósito: el conector de API y el de archivos ya lo llevan a un error de
  configuración que nombra la columna, y otro error habría salido por la API sin decir cuál.
- La hora se mira antes que la fecha y que el año, porque Postgres rechaza igual (medido en el
  16.16): `2031-02-30T25:00:00`, `10000-01-01T25:00:00` y `0044-03-15 25:00:00 BC` son un error.
- Por el conector de API: una columna con otras fechas y una hora que no existe ya no entrega un
  nulo; la lectura falla con "A column cannot be read as its type" y el nombre de la columna. Sola
  en su columna, la deja como texto, sin error. Por archivos ya era un error. Por el conector de
  Postgres y por el almacén no pasa: la base nunca escribe una hora así.
- Los 30.525 textos que Postgres 16 y 17 rechazaron en la medición de la revisión (555 de `time`,
  4.995 de `timestamp` y 24.975 de `timestamptz`) dan error. Los 12.870 que acepta y que el
  conversor ya entregaba llegan igual. Tres millones de textos al azar contra el conversor
  anterior: la única diferencia es "antes nulo, ahora error", y solo con una hora que no existe.
- Pruebas que fallan sin el cambio: tres en `values.test.ts` (las dos listas de lo que no
  corresponde al tipo y la de la regla), una en el conector de API y la de paridad contra la base,
  que ahora pide un error para lo que la base rechaza. Las horas que pasaron de la lista "llega
  nulo" a la lista "es un error" no son pruebas aflojadas: es lo que la decisión cambia.
- **Una diferencia con Postgres que queda, y ahora se ve.** Una fracción de hasta medio
  microsegundo sobre el fin del día (`24:00:00.0000001`, `23:59:60.0000004`): Postgres la redondea
  y entrega `24:00:00`; el conversor no redondea y da el error (antes, nulo). 330 de los textos
  medidos. Es propuesta del constructor, no decisión del equipo.
- **Lo que esta decisión no toca.** Las fechas que no existen (`2031-02-30`, `0000-00-00`):
  Postgres también las rechaza, y por el conector de API siguen llegando nulas entre otras fechas,
  por decisión escrita en el ADR 0036 y con sus pruebas. Lo mismo el año `0000` con la hora bien
  escrita (`0000-06-15T10:00:00`, `0000-01-01 10:00:00 BC`): Postgres lo rechaza y aquí llega
  nulo, como año fuera de rango. La decisión del equipo se tomó sobre la hora escrita; si la quiere
  igual para las fechas, es otro cambio.

**2. Los años fuera de 0001 a 9999 siguen como dice el ADR 0022: llegan nulos.** Decidido por el equipo:
no se toca. Vale para `9999-12-31 24:00:00` sin zona, que es el año 10000, y para lo que una
consulta calcula en el almacén y cae fuera del rango.
