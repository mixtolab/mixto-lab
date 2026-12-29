# 0181. Las celdas de un lector no retienen su trozo

Fecha: 2026-11-27. Estado: aceptada, revisada. Arreglo (menor de la tercera revisión). Lo marcado como propuesta no lo pedía el issue.

## Contexto

V8 guarda un texto cortado de otro (`slice`, `substring`, `trim`) de 13 caracteres o más como una
vista del texto grande, no como una copia: mientras viva el pedazo, vive el trozo entero. El
lector de CSV de `source-kit` leía el archivo en trozos de 64 KB (`PUSH_CHARS`) y dejaba cada
celda como un `slice` del trozo; el de libros de Excel hacía lo mismo con el XML (`saxes` corta sus
textos del trozo que recibe). Quien guarda pocas filas de un archivo grande (un límite de filas, un
filtro, una agregación, la caché) guardaba sin saberlo el archivo entero.

La cuenta de memoria de las formas (`resultMemoryBytes`, ADR 0175) pesa cada texto como un texto
propio. Con celdas así, el montón tenía de 8 a 18 veces lo contado, y la cola de las formas creía
tener lugar donde no lo tenía (ADR 0175, «Qué se supone, y qué pasa si falla», el primer punto).

## Decisión

**1. `ownText` (`packages/source-kit/src/own-text.ts`) copia un texto a uno propio** y los dos
lectores lo usan en el punto donde arman la celda: `endField` del lector de CSV (`csv.ts`) y, en
`workbook.ts`, `unescapeText` (textos compartidos y textos dentro de la celda) y los demás valores
de celda que salen del XML (booleano que no es `0` ni `1`, error, fecha escrita, número sin
formato de fecha). Lo que hace después `cells.ts` (convertir, inferir el tipo) parte de celdas ya
propias.

**2. La copia es `JSON.parse(JSON.stringify(texto))`, y solo desde 13 caracteres.** Más corto, V8
siempre copia y no hace falta copiar otra vez. Medido, es la copia más barata de las que dan un
texto exacto de cualquier contenido:

| Forma de copiar                          | Montón (200.000 textos de 38 caracteres, de trozos de 80 KB) | 1.000.000 de celdas por el lector (200.000 filas, 5 columnas) |
| ---------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------- |
| sin copiar (el lector de hoy)            | 23,90 MiB                                                    | 255 ms                                                        |
| `JSON.parse(JSON.stringify(t))`          | 12,66 MiB                                                    | 350 ms                                                        |
| `Buffer.from(t).toString()` (`utf8`)     | 12,69 MiB                                                    | 390 ms (con `isWellFormed`)                                   |
| `t.split("").join("")`                   | 12,66 MiB                                                    | 520 ms                                                        |
| `(" " + t).slice(1)`, `"" + t`, `repeat` | 18,76 a 23,90 MiB: siguen siendo vistas                      | —                                                             |

Cómo se produjo (la segunda columna sale de un `node --expose-gc` con el script de abajo, una forma
por corrida; la tercera, de una prueba temporal que lee ese archivo con `readFile` cinco veces, en
un M1 Pro con la máquina en turno):

```js
const methods = { none: (s) => s, json: (s) => JSON.parse(JSON.stringify(s)) /* … */ };
global.gc();
const before = process.memoryUsage().heapUsed;
const keep = [];
for (let i = 0; i < 200; i++) {
  const flat = Buffer.from(
    ("v" + i + "-" + "abcdefghijklmnopqrstuvwxyz0123456789,").repeat(2000),
  ).toString();
  for (let k = 0; k < 1000; k++) keep.push(methods[which](flat.slice(k * 40, k * 40 + 38)));
}
global.gc();
console.log(((process.memoryUsage().heapUsed - before) / 1048576).toFixed(2), "MiB");
```

`Buffer` por `utf8` cambia una mitad de par suelta por `U+FFFD`, y por `utf16le` pasa todo texto
latino a dos bytes por letra (el doble de lo que cuenta `resultMemoryBytes`); la ida y vuelta por
JSON conserva cualquier texto, también uno con mitades de par sueltas.

**3. Qué mide la prueba.** `retention.test.ts` lee un archivo grande (50.000 filas, unos 5 MB, en
trozos de 64 KB), guarda una fila de cada 25, suelta lo demás, limpia el montón y compara lo que
queda con las mismas filas armadas con textos propios (lo que `resultMemoryBytes` cuenta, y cuya
cuenta compara con el montón `result-memory.test.ts`). Tres casos: CSV, libro con textos
compartidos y libro con textos en la celda. No espera ni mide tiempo. `source-kit` no puede importar
`query` (la regla de dependencias lo prohíbe), por eso la referencia son filas de textos propios y
no la función. `own-text.test.ts` prueba que la copia es exacta, que queda a un byte por letra y
que V8 sigue cortando como vista desde 13 caracteres (si lo moviera, esa prueba da rojo).

## Medido

Con una copia temporal de `retention.test.ts` dentro de `packages/query` que además imprimía
`resultMemoryBytes({ rows })` de las filas guardadas (2.000 filas; no queda en el repo por lo dicho
arriba), tres corridas:

| Caso                      | Contado (`resultMemoryBytes`) | Retenido con el lector de hoy | Retenido con el arreglo |
| ------------------------- | ----------------------------- | ----------------------------- | ----------------------- |
| CSV                       | 0,89 MiB                      | 7,49 MiB (8,5 veces)          | 0,58 MiB (0,66)         |
| libro, textos compartidos | 0,89 MiB                      | 8,29 MiB (9,4 veces)          | 0,67 MiB (0,76)         |
| libro, textos en la celda | 0,89 MiB                      | 16,13 MiB (18,2 veces)        | 0,57 MiB (0,64)         |

Con el arreglo lo retenido queda por debajo de lo contado (la cuenta es un techo, ADR 0175); con el
lector de hoy, de 8,5 a 18 veces por encima. La prueba del repo da rojo en los tres casos sin la
copia (`AssertionError: expected 7854392 to be less than or equal to 1041410`, y los otros dos) y
verde con ella.

## Lo que se supone, y qué pasa si falla

- **Que V8 corte como vista desde 13 caracteres** (`SLICED_MIN_CHARS`). Se comprobó con
  `own-text.test.ts` contra el Node 24 de este repo. Si otro V8 la corta desde menos, un texto de
  unos pocos caracteres retiene su trozo: la memoria queda por encima de lo contado, sin perder
  ni corromper datos, y la prueba da rojo para que se ajuste el número.
- **Que el costo de copiar sea aceptable.** El lector de CSV tarda 37 % más en 1.000.000 de celdas
  (350 contra 255 ms; el lector solo, 146 contra 98 ms). Es un costo por celda de 13 caracteres o más.
  Cada copia deja un texto intermedio de basura (el JSON), que el recolector junta. Si fuera
  demasiado, no se pierde ni se corrompe nada: el lector solo tarda más.
- **Que los demás lectores del kit ya entreguen textos propios.** Se revisaron leyendo el código:
  `source-kit` tiene dos lectores de texto, el de CSV y el de libros, y los dos pasan ahora por
  `ownText`. Las columnas `json` salen de `JSON.parse`, que da textos nuevos, no vistas (la fila
  `JSON.parse(JSON.stringify(t))` de la tabla, 12,66 MiB, es la misma copia); `serialText` arma
  textos nuevos, y `cells.ts` solo convierte. Lo que una celda JSON retiene, si algún día un lector
  suma otro formato, lo cubre la regla de abajo.

## Para las tareas que siguen

- Todo lector nuevo que corte celdas de un texto más grande (otro formato, otro conector que
  decodifique por trozos) pasa cada celda por `ownText`. La prueba de `retention.test.ts` se
  extiende sumándole su caso.

## Cambios de la revisión

La revisión (27-nov-2026) encontró dos caminos del lector de libros que seguían entregando la celda
cortada del trozo del XML. Medido con las mismas 50.000 filas de `retention.test.ts`:

- **Un texto con `_x` que no es un escape** (`cliente_x-0000001`). `unescapeText` copiaba solo los
  textos sin `_x`; con `_x`, devolvía lo que da `replace`, y si ningún escape calza `replace`
  devuelve el mismo texto, todavía una vista del trozo. Retenía de 11 a 21 veces lo contado (textos
  compartidos, textos en la celda y resultados de fórmula). Ahora `unescapeText` copia siempre.
- **Una celda `inlineStr` con `<v>` en lugar de `<is>`.** Su valor salía tal como venía, sin
  copiar: 18,6 veces lo contado. Ahora pasa por `ownText` como los demás.

La prueba suma «ninguna forma de celda de un libro retiene su trozo»: cada camino por el que una
celda del libro da un texto (compartido, en la celda, fórmula, error, `inlineStr` sin `<is>`, fecha
escrita, booleano que no es 0 ni 1, número que no es número), con un `_x` que no es escape en los
nombres. Con el código anterior dan rojo los cuatro primeros que retenían (`expected 9771664 to be
less than or equal to 1032260` y tres más); con el arreglo, 11 de 11 en verde. Un camino nuevo de
`cellValue` se suma a esa lista.

También se midió el costo, con los textos de la tabla de arriba (una forma por corrida, tres
corridas): para 210.000 textos de 38 caracteres, la ida y vuelta por JSON tarda 32 ms y `Buffer`
por `latin1` (solo para ASCII, con su comprobación) 55 ms; para 20.000 de 400, 12 y 10 ms. Con
textos cortos, los que más se repiten, la ida y vuelta por JSON sigue siendo la copia exacta más
barata; en textos largos y solo ASCII `latin1` gana poco, y deja otro camino para el resto.
