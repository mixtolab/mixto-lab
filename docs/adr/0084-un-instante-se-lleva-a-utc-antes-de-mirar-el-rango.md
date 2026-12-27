# 0084. Un instante se lleva a UTC antes de mirar si cabe en el rango

Fecha: 2026-11-20. Estado: aceptada, revisada (frontera F1-2; ver "Cambios de la revisión", al final). Arreglo (nivel N2, frontera F1-2). Toca `packages/connectors/src/values.ts` (ruta sensible):
lleva revisión propia.

## Contexto

El contrato de los valores comunes (ADR 0022 y 0066) dice que un `datetime` con zona es un
instante, que viaja en UTC, y que lo que cae fuera de los años 0001 a 9999 llega como `null`.
`toDatetime` miraba si el año **escrito** cabía antes de llevar el instante a UTC. Pero con otra
`timezone` en la sesión Postgres escribe el mismo instante con la hora de ese lugar:
`9999-12-31 23:00:00+00` sale como `10000-01-01 08:00:00+09`, y `0001-01-01 00:00:00+00` como un
año a. C. (`0001-12-31 19:17:14-04:42:46 BC` en Santiago). El conversor entregaba `null`, sin
error, para un instante que sí cabe. Pasaba igual en el conector de Postgres y en el almacén.

## Decisión

- El año se mira **después** de llevar el instante a UTC. Con zona, la fecha escrita se valida como
  calendario (mes, día, año bisiesto) sin límite de año, el desfase se resta y recién entonces
  `formatInstant` comprueba 0001 a 9999.
- Los años a. C. con zona se leen como años astronómicos (1 a. C. = año 0, 2 a. C. = año -1), igual
  que los escribe Postgres, y se llevan a UTC con la misma cuenta. El año `0000` sin `BC` es ese
  mismo año 0, escrito a la manera de ISO 8601 (lo sumó la revisión).
- Sin zona (hora de reloj) no hay a dónde llevar nada: el año escrito tiene que caber, como antes.
- Un año que `Date` no puede representar (más de 275 760) sigue dando `null`: ningún desfase de
  menos de un día lo trae de vuelta. Lo ilegible (zona de más de 23 horas, texto que no calza) sigue
  lanzando el error interno, nunca un `null` en silencio.
- Revisadas las otras dos formas: `date` no lleva zona ni hora, así que no hay desfase que mirar
  (el año escrito es el que cuenta); `time` no acepta zona (`10:15:30+02` es un valor inválido y
  falla). No tienen el hueco.
- Fijar `TimeZone` en las sesiones no es la solución: cualquier consulta puede cambiarla
  (`set_config`), y otras fuentes escriben con su zona.

## Para las tareas que siguen

- Un conector que entregue instantes como texto con zona puede hacerlo con cualquier desfase; el
  conversor común los lleva a UTC. Un conector que entregue `Date` no tiene el problema.
- Si el contrato suma otro tipo con zona (por ejemplo `timetz`), el rango se mira siempre sobre el
  valor ya llevado a UTC, no sobre lo escrito.

## Cambios de la revisión

Revisión propia (2026-11-21), en otra sesión y desde cero. Un hallazgo grave, arreglado
con su prueba. Lo demás se sostiene.

**El grave: el año `0000` con zona seguía llegando nulo**

- El arreglo llevaba a UTC los años de cinco cifras y los que Postgres escribe con `BC`, pero
  cortaba antes cualquier año escrito `0000` ("no existe el año 0"). En ISO 8601 sí existe: es el
  1 a. C., y es como escribe el año anterior al 0001 una fuente que no usa eras (una API, un
  archivo). `0000-12-31T19:00:00-05:00` es el comienzo del año 0001 visto cinco horas al oeste de
  UTC, y llegaba `null` sin aviso: el mismo hueco con otra forma de escribir el año.
- Se reprodujo por el conector de API sin corregir ningún tipo: de tres registros con el mismo
  campo (`2031-03-04T10:15:30Z`, `0000-12-31T19:00:00-05:00`, `0001-01-01T00:00:00Z`) la columna
  sale `datetime` y el segundo valor llega nulo, aunque es el mismo instante que el tercero.
- Ahora, con zona y sin `BC`, el `0000` es el año astronómico 0 y se lleva a UTC como los demás.
  Sigue nulo lo que cae en el año 0000 ya en UTC (`0000-12-31T23:59:59Z`), el `0000` sin zona y el
  `0000 … BC`, que no existe. Postgres nunca escribe `0000` y lo rechaza al leerlo, así que para
  Postgres y el almacén nada cambia.
  Desde la revisión del ADR 0089 hay una salvedad: el `0000` sin zona escrito con
  `24:00:00` o `23:59:60` en su último día llega como `0001-01-01T00:00:00`, que es la hora que
  nombra.
- Prueba en `values.test.ts` ("el año 0000 con zona es el 1 a. C. de ISO 8601…"): falla con el
  código del PR y con el de main.

**Lo que la revisión midió y se sostiene**

Salvo donde se dice otra cosa, cada pasada corrió con el código del PR. El arreglo de la revisión
solo cambia la clase del año `0000`, como muestra la comparación con main, que sí corrió con él.

- **Las pruebas del PR fallan con main como dice:** 3 del conversor, 9 del conector de Postgres y 9
  del almacén, con el `values.ts` de main puesto en su lugar.
- **Lo que ya andaba llega igual.** Tres millones de textos al azar (años de 0000 a seis cifras,
  fechas y horas válidas e inválidas, fracciones, las cinco formas del desfase, con y sin `BC`)
  por el conversor de main y por el nuevo: son idénticos, valor o error, salvo en tres clases, todas
  con zona: año de cinco cifras o más, `BC`, y año `0000`. En esas, el nuevo coincide en todos los
  casos con una cuenta aparte hecha con enteros grandes, y todo lo que entrega tiene la forma común.
- **Contra Postgres de verdad (16.16), por el conector**, ya con el arreglo de la revisión: las 487
  zonas del servidor y cinco zonas POSIX más, con 115 instantes (los dos bordes con microsegundos,
  justo fuera de cada borde, los extremos del tipo, `infinity` y una muestra al azar). Son 56.580
  valores, cada uno comparado con lo que el mismo servidor dice que es ese instante en UTC; 1.754
  de los que caben salieron escritos con cinco cifras o con `BC`. Ninguno llega corrido, redondeado
  ni nulo sin deber.
- **Por el almacén**, las 487 zonas con 24 instantes: 11.688 valores, 1.039 con cinco cifras o
  `BC`, sin fallas. Esta pasada corrió con el código del PR, antes del arreglo del `0000`, que no
  toca ninguna forma que Postgres escriba. El texto que un Postgres 17.12 escribe para esos mismos
  11.688 casos se pasó por el conversor, sin fallas (no por el almacén).
- **`DateStyle`.** Con `ISO` en cualquier orden (`DMY`, `MDY`, `YMD`) el valor llega bien. Con
  `SQL`, `Postgres` y `German` la consulta falla con el error interno del conversor, para
  `timestamptz`, `timestamp` y `date`: nunca llega un valor distinto.
- **`timetz`** llega como texto, tal como lo escribe la fuente (no está en la tabla de tipos del
  conector ni del almacén): no pasa por el rango. Un `timestamptz` dentro de un arreglo o de un
  rango también es texto.
- **API y archivos**, corridos con el arreglo: los dos infieren `datetime` solo con años de cuatro
  cifras, así que un `0000-…` con zona ahora cuenta como `datetime` al inferir el tipo y llega con
  su valor. Un año de cinco cifras deja la columna como texto, sin perder el valor; con el tipo
  corregido a mano, llega el instante. **BigQuery**, leído en el código y sin correr: pide sus
  instantes en microsegundos y no pasa por este camino.

**Precisiones al texto de arriba**

- "Lo ilegible sigue lanzando el error interno" vale para los años de cuatro cifras. Con un año de
  cinco cifras, con `BC` o con `0000`, un desfase ilegible daba `null` en main y ahora lanza el
  error, como en el resto de los años. Es un cambio, y es el correcto: un desfase que no se puede
  leer es una falla de quien entrega, no un dato fuera de rango.
- Postgres sí escribe desfases de más de 23 horas: con una zona POSIX (`XXX+24`, `<+30>-30`, hasta
  167:59) puesta por la consulta con `set_config`. El conversor no los lee y la consulta falla con
  el error interno, para cualquier instante; ya pasaba en main (en el borde, main daba `null`). No
  llega ningún valor equivocado. Por eso sigue valiendo que ningún desfase legible trae de vuelta
  un año que `Date` no representa. "Con cualquier desfase", en "Para las tareas que siguen", quiere
  decir hasta 23:59:59. Queda como menor, para un issue.
