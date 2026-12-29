# 0055. Los lotes de archivos se acotan por el valor ya convertido

Fecha: 2026-11-19. Estado: aceptada, revisada (ver "Cambios de la revisión"). Arreglo (dos hallazgos de Codex
sobre la tarea 17: P1 de otro cambio y P2 de otro cambio). Toca `packages/connector-files/src/`, una
ruta sensible. Lo marcado como propuesta no estaba pedido.

## Qué pasaba

1. **El lote se medía con el texto crudo del archivo.** `reader.ts` sumaba el largo de las celdas
   tal como vienen y cortaba el lote a los `MAX_BATCH_CHARS` (8 Mi caracteres). Pero una celda
   `1e999` son cinco caracteres crudos y, ya convertida a `decimal`, mil dígitos. Un CSV de 1,2 MB
   (100 columnas por 2000 filas de `1e999`) sumaba un millón de caracteres crudos, nunca llegaba al
   tope, y entregaba un solo lote de **200 millones de caracteres**. Con 1000 columnas y el lote de
   5000 filas de la carga, un archivo de pocos megas pasa de 1 GB. Medido antes del arreglo: 2000
   filas de 1000 columnas de `1e999` llevaron el montón a **entre 1500 y 2000 MB** (1548 y 1965 en
   dos corridas).
2. **`detectDelimiter` no terminaba de leer la muestra.** Hacía `push` y nunca `end()`: la última
   fila, si el archivo no termina en salto de línea, no se contaba. `"a\tb\tc"` daba coma y se leía
   como una sola columna.

## Decisión

### El lote se corta por lo que pesan los valores ya convertidos

- `createRowConverter` (en `cells.ts`) devuelve, con cada fila, cuánto pesa ya convertida
  (`{ values, chars }`), y `reader.ts` suma eso. El corte sigue donde estaba: después de agregar la
  fila, al llegar a `MAX_BATCH_CHARS` o a las filas del lote. Un lote pesa entonces a lo más
  `MAX_BATCH_CHARS` más una fila.
- `valueChars` dice cuánto pesa un valor, en caracteres, según como viaja:

  | Valor                                                             | Peso                 |
  | ----------------------------------------------------------------- | -------------------- |
  | texto, decimal, fecha, fecha y hora, hora, binario, entero grande | su largo             |
  | número (`integer` chico, `float`)                                 | 24 (`NUMBER_CHARS`)  |
  | booleano                                                          | 5 (`BOOLEAN_CHARS`)  |
  | JSON                                                              | el largo de su texto |
  | nulo                                                              | 0                    |

  Un número escrito nunca pasa de 24 caracteres (`-1.7976931348623157e+308`), así que el peso
  fijo no se queda corto. El peso de un JSON es el de su texto, no el de su forma en memoria: un
  objeto vivo ocupa más que su texto (propuesta: aceptarlo, ver "Lo que cuesta").

### Ninguna conversión crece sin tope

Se revisó cada tipo contra `toCommonValue` (`packages/connectors/src/values.ts`, que no se toca:
es el contrato del ADR 0022). Lo más que pesa una celda ya convertida:

| Tipo       | Máximo                       | Por qué                                                                  |
| ---------- | ---------------------------- | ------------------------------------------------------------------------ |
| `text`     | `MAX_CELL_CHARS` (1.000.000) | es la celda tal cual; el lector no deja pasar más                        |
| `decimal`  | 1002                         | `MAX_NUMBER_DIGITS` (1000) dígitos, el punto y el signo; con más, `null` |
| `integer`  | 1001                         | hasta 1000 dígitos y el signo; con más, `null`. Hasta 2^53 es un número  |
| `float`    | 24                           | un número                                                                |
| `boolean`  | 5                            |                                                                          |
| `date`     | 10                           | `AAAA-MM-DD`                                                             |
| `datetime` | 30                           | `AAAA-MM-DDTHH:mm:ss.fffffffffZ`                                         |
| `time`     | 18                           | `HH:mm:ss.fffffffff`                                                     |
| `binary`   | su celda                     | texto base64 que ya venía así                                            |
| `json`     | ver abajo                    | puede crecer: `1e20` son cuatro caracteres y se guarda con veintiuno     |

Solo el JSON no tenía tope por tipo. Por eso, **en `connector-files`**, un valor que ya convertido
pesa más que `MAX_CELL_CHARS` es un error de `configuration` que nombra la fila y la columna, nunca
el valor (el mismo de un valor que no cabe en su tipo). El control vale para todos los tipos, no solo
el JSON: si mañana alguno creciera, el tope lo atrapa sin que haya que acordarse. La prueba
`cells.test.ts` recorre el peor caso de cada tipo.

### Cuánto puede pesar un lote y una fila

Esta parte quedó como la dejó la revisión (ver "Cambios de la revisión"):

- **Una celda ya convertida**: a lo más `MAX_CELL_CHARS`, 1.000.000 caracteres.
- **Una fila**: a lo más `MAX_ROW_CHARS` (8.388.608, el mismo número de `MAX_BATCH_CHARS`), tanto
  en el archivo (con sus separadores, comillas y salto) como ya convertida. Una fila más larga es
  un error de `configuration`. Lo normal es mucho menos: una fila de 1000 decimales de `1e999`
  pesa 10⁶.
- **Un lote**: se corta cuando llega a `MAX_BATCH_CHARS` lo que pesan sus valores ya convertidos
  **o** lo que ocupan sus filas en el archivo, lo que pase primero, y a las filas que pide el
  llamador (`maxBatchRows`; la carga pide 5000). Pesa entonces a lo más `MAX_BATCH_CHARS` más una
  fila: menos de dos veces `MAX_BATCH_CHARS`, de las dos formas.
- **Lo que espera sin convertir** (el texto crudo): un lote crudo sale a las 2000 filas o a los
  `MAX_BATCH_CHARS` de texto leído, y eso se mira cada 64 KB de texto (`PUSH_CHARS`), no cada
  trozo. Espera a lo más ese tope más un pedazo de 64 KB y una fila, llegue el archivo en trozos
  del tamaño que sea.

Comprobado con el archivo del issue: con 100 columnas por 2000 filas de `1e999`, el lote más grande
bajó de 200.000.000 caracteres a 8,4 millones, y con 1000 columnas por 2000 filas el pico del
montón bajó de 1500 a 2000 MB a **215 MB** (el pico incluye lo que el recolector aún no soltó: son
cadenas de mil caracteres que se crean y se botan sin parar).

### El delimitador cuenta la última fila

`detectDelimiter(sample, complete = true)` termina de leer la muestra (`end()`) antes de decidir,
así que `"a\tb\tc"` da tabulador. Dos cuidados:

- `end()` va en su propio `try`, aparte del de `push`. Si el archivo termina con comillas sin cerrar,
  `end()` lanza, y eso no descarta el separador: las filas anteriores ya hablaron. Mezclados, un
  archivo con `;` cuyo final tiene una comilla suelta habría pasado a coma.
- Si la muestra es solo el comienzo del archivo (cortada a los 64 KB), `reader.ts` pasa
  `complete = false`: su último trozo puede estar a medias y no cuenta, igual que antes. Con una
  excepción: si la muestra no trae ninguna fila entera (una primera fila más larga que 64 KB, de
  una sola línea), la fila a medias es lo único con que decidir, y se cuenta. Sin esa excepción, el
  defecto del issue seguía en un archivo de una fila de más de 64 KB.

**Lo que supone, y qué pasa si falla.** Supone que las primeras filas del archivo (hasta 30, de los
primeros 64 KB) dicen el separador de todo. Si no lo dicen, el archivo se lee con el separador
equivocado: casi siempre una sola columna ancha, o un valor que no cabe en su tipo, y la carga
falla con un error de `configuration` que pide revisar el separador. La persona lo elige a mano en
la vista previa. No se pierde ni se corrompe nada: no se guarda tabla hasta que la carga termina.

## Propuestas (no estaban pedidas)

- Que el control del tope valga para todos los tipos, no solo para el JSON.
- Pesos fijos para número (24) y booleano (5), en vez de medir el texto.
- De la revisión: que el tope de una fila sea el mismo número que el de un lote (8.388.608). Una
  fila de más de 8 MB deja de cargarse; antes se cargaba.

## Lo que cuesta

- **El peso de un JSON es el de su texto.** Un objeto vivo ocupa varias veces su texto
  (`[{},{},…]`: tres caracteres por objeto, decenas de bytes de montón). Un lote de JSON de 8 Mi
  caracteres puede ocupar unos cientos de MB. Es el único tipo cuyo peso en memoria no es el de su
  texto; los demás son cadenas o números.
- **Los lotes salen más chicos con muchas columnas de números.** Un número pesa 24 aunque se escriba
  con tres cifras, así que con 1000 columnas de números un lote es de unas 350 filas y no de 5000.
  Son más lotes, no más memoria.
- **Un valor ya convertido de más de un millón de caracteres falla la carga** (antes solo fallaba
  la celda cruda de más de un millón). Solo puede pasar con JSON.
- **La carga a la base no cambia**: `server/files.ts` sigue pidiendo 5000 filas por lote, y el
  conector corta antes si pesan demasiado.

## Para las tareas que siguen

- **22 (archivo remoto) y 23 (planilla en línea):** si leen filas con su propio lector, miden el lote
  por el valor ya convertido, no por el texto de la fuente. `valueChars` y `createRowConverter`
  de `cells.ts` sirven tal cual.
- **Un conector nuevo con valores que crecen al convertir** (decimales con exponente, JSON) pone su
  propio tope por celda y por lote: el contrato (`toCommonValue`) acota los números a mil dígitos,
  pero no un JSON.
- **Quien cambie `MAX_ROW_CHARS`** cambia lo más que pesa un lote: es `MAX_BATCH_CHARS` más una
  fila. (Antes de la revisión el tope de una fila salía de `MAX_CELL_CHARS` por `MAX_ROW_CELLS`.)

## Cambios de la revisión

Revisión propia (Fable 5.2, esfuerzo alto, 2026-11-19). Tres hallazgos graves, los
tres arreglados con su prueba; lo medido es memoria viva después de recolectar.

1. **Una fila no tenía tope.** Podía pesar `MAX_ROW_CELLS` por `MAX_CELL_CHARS`, 10⁹ caracteres, y
   "el tope más una fila" no acotaba nada: lo único que la paraba era `UPLOAD_MAX_MB`, que vale
   200 pero la instalación puede subir hasta 10.240. Con el valor por omisión ya alcanzaba: una
   fila de celdas JSON `[{},{},…]` ocupa unas 20 veces su texto (medido: 205 MB con 10 celdas de
   un millón, 613 MB con 30): por esa cuenta, un archivo de 200 MB de una sola fila pasaría de
   4 GB.
   **Arreglo:** `MAX_ROW_CHARS`. El lector de CSV cuenta lo que ocupa la línea en curso y falla
   apenas pasa del tope, sin terminar de juntarla (las líneas en blanco no cuentan); y
   `createRowConverter` falla si la fila ya convertida pasa del mismo tope, que puede pasar aunque
   en el archivo quepa (diez listas de `1e20` son 2 millones crudas y 8,8 millones convertidas).
   Los dos son errores de `configuration`; el segundo nombra la fila. Comprobado en la app con la
   falla en el tercer lote: una tabla nueva no queda, y una tabla con datos los conserva.
2. **El lote crudo dependía del tamaño de los trozos.** Si ya había lote se miraba después de
   leer cada trozo entero, y el contrato (`stream()`) no dice de qué tamaño es un trozo. Un trozo
   de 4 MB de filas de un carácter son dos millones de filas en un solo lote, y el primero
   quedaba retenido toda la lectura: un archivo de 8 MB así dejó **901 MB** vivos (el PR decía
   "acotado" y 76 MB). **Arreglo:** el texto se le da al lector en pedazos de 64 KB
   (`PUSH_CHARS`) y entre uno y otro se mira si hay lote. El mismo archivo deja menos de 1 MB
   vivo.
3. **El peso por lo convertido dejó de mirar el texto del archivo.** En main el lote se cortaba
   por el texto crudo; el PR lo cambió por lo convertido, y quitó la única cota de lo que un lote
   retiene del archivo. Un valor de texto que no sea muy corto es un pedazo del trozo leído y lo
   mantiene vivo entero (medido: uno de 20 caracteres sí, uno de 5 no). Con filas de un texto corto y un JSON de un millón de espacios (22
   caracteres convertidas, un millón en el archivo), main entregaba lotes de 9 filas y el PR uno
   solo de 100 que retuvo 95 de los 100 MB del archivo. **Arreglo:** el lector de CSV dice cuánto
   texto ocupó cada fila (con las líneas en blanco de antes) y el lote lleva dos cuentas, lo
   convertido y lo crudo, y se corta con la primera que llega al tope.

**Qué queda acotado y cómo.** Un lote retiene a lo más `MAX_BATCH_CHARS` más una fila de valores
convertidos, y del archivo ese mismo tramo más los trozos de sus dos bordes (un valor retiene su
trozo entero, y el tamaño del trozo lo pone quien entrega el archivo: 4 MB en la app).

**Lo que supone, y qué pasa si falla.** Que una fila de verdad no ocupa más de 8 MB. Si alguna
los pasa, la carga falla con un error de `configuration` que lo dice; no se guarda nada a medias.

**Menores que quedan** (van a un issue, no se arreglaron aquí):

- El peso de un JSON es el largo de su texto, y vivo ocupa unas 20 veces más: un lote de JSON al
  tope (16 Mi caracteres) llegó a **383 MB** vivos. Está acotado y no depende del archivo ni de
  la configuración, pero es lo más pesado que queda. Propuesta: sumarle un costo por nodo al peso
  del lote, sin tocar el tope de la celda.
- Un nulo pesa 0, y una fila más corta que el encabezado se rellena hasta su ancho: un lote de
  filas vacías lo acota solo `maxBatchRows` por el ancho (5000 por 1000 valores, unos 40 MB con
  la carga de hoy; medido 57 MB). Propuesta: que cada valor pese al menos 1.
- El separador, con la primera fila cortada dentro de unas comillas: `a;b;"…` sin ninguna fila
  entera en la muestra da coma, y el archivo se lee en una sola columna sin avisar. Depende de
  cómo llegue partido (en un solo trozo se lee bien). Se ve en la vista previa y se elige a mano.
- La muestra no son 64 KB: es todo lo leído hasta pasar 64 KB, o sea el primer trozo entero (4 MB
  en la app), y `detectDelimiter` lo recorre cuatro veces aunque solo cuente 30 filas.
- La prueba de memoria del PR (1000 columnas de `1e999`, menos de 300 MB) mide el montón sin
  forzar el recolector: su resultado depende de cuándo recolecte. Hoy pasa con margen (215 MB).
- El PR dice que sin el arreglo falla `cells.test.ts` entera (23 pruebas); fallan 22, y 30 en
  total, no 31.
