# 0128. Las fechas de una planilla se leen por el formato de la celda, no por cómo se muestra

Fecha: 2026-11-23. Estado: aceptada, revisada. Arreglo, N3, de F1. Toca rutas
sensibles (`packages/connector-*/src/`) y pasó por su revisión propia: cuatro hallazgos graves,
arreglados (ver "Cambios de la revisión"). Lo marcado como propuesta no estaba pedido. La decisión
(a) de más abajo la tomó el orquestador el 23-nov-2026. La decisión (b) del mismo día (valores,
formatos y una segunda lectura de valores) **quedó reemplazada** por el apartado 4, también por
decisión del orquestador, después de la revisión.

## Qué pasaba

El ADR 0095 pedía los valores con `valueRenderOption=UNFORMATTED_VALUE` y
`dateTimeRenderOption=FORMATTED_STRING`: una fecha llegaba como la muestra la celda. La prueba contra una planilla de verdad lo mostró: en una planilla `es_ES` una columna de fechas con el
formato que el proveedor pone solo llega como texto `04/03/2031`, la columna se infiere `text` y
la fecha queda ambigua (¿4 de marzo o 3 de abril?). El tipo dependía del idioma de la planilla y de
cómo la persona formateó la celda.

## Decisión

### 1. Los valores, como número de serie

`spreadsheets.values.get` pide `valueRenderOption=UNFORMATTED_VALUE` y
`dateTimeRenderOption=SERIAL_NUMBER`. Según la documentación pública del proveedor (documento de
descubrimiento de la API v4 y guía "Date and Number Formats"), con eso una fecha, una hora, una
fecha con hora o una duración llega como número: los días desde el 30 de diciembre de 1899 (el
año 1900 cuenta como común, así que la época es esa), con la hora como fracción del día. El
número **no guarda zona**: "se basan en la zona horaria de la planilla" y no en su idioma. Es lo
que hace que la fecha salga igual en `es_ES`, `en_US` y `de_DE`.

### 2. Qué celda es fecha: su formato, que llega junto a su valor

Un número de serie es un número como cualquier otro. Lo que dice que la celda es una fecha es
`effectiveFormat.numberFormat.type` (`DATE`, `TIME`, `DATE_TIME`). Se pide con
`spreadsheets.get`, con el mismo permiso de solo lectura (`spreadsheets.readonly`: el
descubrimiento lo lista para ese método y la prueba de conexión ya lo usa). Ese pedido, el
**pedido de celdas**, lleva:

- `ranges`: las celdas que llegaron en la lectura de valores, **solo de las columnas que traen
  algún número** (una columna solo de texto no puede tener una fecha: una fecha llega como
  número). Va un rango por cada tramo de columnas seguidas (`'Hoja'!A1:A500` y `'Hoja'!D1:E500`),
  desde la esquina del rango pedido y con tantas filas como llegaron. No el rango pedido: una hoja
  entera con una cuadrícula grande y casi vacía traería una fila por cada fila de la cuadrícula.
  Si los tramos son más de 12, o su texto pasa de 2.000 caracteres en la dirección, se juntan los
  más cercanos; las columnas de texto que quedan adentro se piden igual.
- `fields=sheets(properties(gridProperties(rowCount,columnCount)),data(startRow,startColumn,rowData(values(effectiveValue(numberValue,stringValue,boolValue,errorValue/type),effectiveFormat/numberFormat/type))))`:
  de cada celda, su valor y el tipo de su formato, nada más (ni el patrón del formato ni el mensaje
  de un error), y de la hoja, el tamaño de su cuadrícula (apartado 4). Con una máscara `fields` el
  proveedor ignora `includeGridData` (su documentación).
  Una celda con el formato por defecto no trae `effectiveFormat`; una fórmula trae el formato
  calculado. `effectiveValue` es un `ExtendedValue`: "las fechas, horas y fechas con hora se
  representan como números en formato `SERIAL_NUMBER`", y sin ningún campo "la celda no tiene
  dato".
- `prettyPrint=false`, igual que la lectura de valores (ver "Lo que pesa").
- Se piden las celdas de **todas** las filas, no de una muestra de las primeras (como proponía el
  issue): con una muestra, una celda de abajo con otro formato se leería mal en silencio. Hay una
  prueba con la diferencia en la fila 5.001.
- La respuesta trae un bloque por rango (documentación de `Sheet.data`), y cada bloque dice dónde
  empieza (`startRow` y `startColumn`, que valen cero cuando no se escriben). Tiene que haber
  exactamente un bloque por rango pedido, cada uno en su esquina, sin más filas ni más celdas que
  las pedidas: si no, `unavailable`.
- Con `ranges`, la respuesta trae solo las hojas que tocan esos rangos (referencia de
  `spreadsheets.get`: "limiting the range returns only the portions of the spreadsheet that
  intersect the requested ranges"). Tiene que venir una sola hoja, con su tamaño: si no,
  `unavailable`.

La conversión (`providers/serial-dates.ts`) deja la celda como texto ISO y de ahí sigue la
inferencia de siempre (`@mixto/source-kit/cells`, sin cambios):

| Formato de la celda      | Texto                                 | Tipo de la columna |
| ------------------------ | ------------------------------------- | ------------------ |
| `DATE`, día entero       | `2031-03-04`                          | `date`             |
| `DATE_TIME`              | `2031-03-04T08:15:30`                 | `datetime`         |
| `TIME`, de 00:00 a 24:00 | `08:15:30`                            | `time`             |
| `DATE` con hora          | `2031-03-04T12:00:00` (no se pierde)  | `datetime`         |
| `TIME` fuera del día     | `36:00:00` (una duración), como antes | `text`             |
| día fuera de 1 a 9999    | el número tal cual                    | el del número      |

La fracción se redondea al milisegundo (08:15:30 no es exacto en un número de punto flotante) y se
escribe sin ceros al final. Lo que queda a menos de medio milisegundo de la medianoche pasa al
día siguiente, a propósito.

### 3. Decisión (a) del orquestador: la hora es de reloj, sin zona

Una fecha con hora llega **sin `Z`**: `2031-03-04T08:15:30`. Es la misma forma con que llega a
Mixto Lab un `timestamp` sin zona de otra fuente (el conector de Postgres da `datetime` para el tipo
`timestamp` sin zona, y el contrato de valores comunes dice que sin `Z` es "una hora de reloj sin
zona: se muestra tal cual, sin convertir"). No se inventó una forma nueva.

Por qué: la celda no guarda zona. Convertirla a un instante exigiría decidir qué hora es una que
no existe o se repite en el cambio de hora, y cualquier regla ahí es inventar un dato. Con esto la
zona de la planilla (`properties.timeZone`) no hace falta y no se pide. Nada de zona ni de moneda
va fijo en el código. La alternativa descartada es un instante en UTC con esa zona; si se
quisiera, el cambio cabe en `serial-dates.ts` y sus pruebas.

### 4. Valor y formato en la misma respuesta, comparados celda por celda

Reemplaza la decisión (b) del orquestador del 23-nov-2026, por decisión suya del mismo día después
de la revisión. La (b) leía los valores, después los formatos y, solo si algún número caía en una
celda de fecha, los valores otra vez, y comparaba las dos lecturas de valores. La revisión mostró
que eso no alcanza (ver "Cambios de la revisión", graves 1 y 2): lo que decide si hay una fecha es
justamente lo que se lee en el otro pedido, y dos lecturas de valores iguales no dicen qué pasó
entre medio.

**La condición que manda: ningún valor puede salir con el formato de otro valor.** Para eso el
formato de una celda solo se usa si llegó, en la misma respuesta, junto al mismo valor que trajo
la lectura de valores en ese lugar:

1. Se pide **el tamaño de la cuadrícula** de la hoja, solo (`spreadsheets.get` con
   `fields=sheets(properties(gridProperties(rowCount,columnCount)))` y el mismo rango): cuántas
   filas y columnas tiene, con datos o sin ellos (`GridProperties` de la referencia: "the number of
   rows in the grid"). Va antes que los valores para atar también esa lectura.
2. Se leen los valores. **Sin ningún número** en la hoja, es todo: **2 pedidos** (una fecha llega
   como número, así que no hay fecha posible).
3. Con números, se piden las celdas (apartado 2): **3 pedidos**, tenga fechas o no, y más si van
   por trozos. Cada pedido de celdas trae otra vez el tamaño de la cuadrícula, que tiene que ser el
   del paso 1: insertar o borrar una fila o una columna lo cambia siempre, aunque las celdas
   corridas sean idénticas a sus vecinas. Y de cada celda pedida se compara su valor con el de la
   lectura:
   - un número, un texto y un sí o no tienen que ser idénticos;
   - una celda vacía en una tiene que estar vacía en la otra (o ser un texto vacío, que es lo que
     da una fórmula que no muestra nada);
   - un error de fórmula se compara por lo que es: texto en la lectura de valores y `errorValue`
     en la de celdas (ver "Casos abiertos").
4. Si **cualquier** celda difiere, o el tamaño de la cuadrícula no es el mismo, la planilla
   cambió en medio: se anota en el registro (`The spreadsheet changed while it was read`) y se
   repite todo desde el paso 1. El aviso lleva el número de intento y en qué se notó: el tamaño
   (`changed: "size"`) o una celda, con su fila y su columna dentro de lo leído y la clase de
   valor de cada lado (`read: "number"`, `answered: "empty"`). Nunca un valor de la planilla. Sirve
   para saber cuál de los supuestos de más abajo falló sin mirar la planilla. A los **3
   intentos**, `unavailable` (`The spreadsheet kept changing while it was read`). No hay otra
   lectura de valores.

Lo que se entrega son los valores de la primera lectura (una sola respuesta) con los formatos que
acompañaban a esos mismos valores. Las celdas se piden **aunque todos los tipos vengan
corregidos** (`typeOverrides`): si no, una columna `date` recibiría el número de serie.

Una respuesta de celdas que no tiene la forma pedida (falta un bloque, sobra, empieza en otra
esquina, trae más filas o celdas, algo que no es una celda, otra cantidad de hojas, o no trae el
tamaño de la cuadrícula) es `unavailable` de inmediato y no cuenta como cambio. Una que sí tiene
la forma pero no trae los valores de la lectura (filas más cortas, un formato sin su valor, otro
número) cuenta como cambio: se repite y termina en `unavailable`. Antes de la revisión, una
respuesta sin celdas dejaba las fechas como números, en silencio.

**Si solo cambia el formato** (alguien pasa una columna de número a fecha mientras se lee), ningún
valor cambia y no hay nada que repetir: cada celda sale por el formato que tenía cuando se pidió.
En una lectura de un solo pedido de celdas sale la hoja de ese momento. En una por trozos (más
abajo), las filas de los trozos ya pedidos salen como número (`47911`) y las demás como fecha
(`2031-03-04`): la columna queda mezclada y es `text`, y el texto de cada celda es el mismo que
daría la hoja antes o después del cambio. No se corrompe nada; el refresco siguiente la deja toda
como fecha.

#### Casos abiertos, con su ejemplo

- **Un error de fórmula se compara por lo que es, no por su texto.** La lectura de valores lo
  entrega como texto (`#DIV/0! (Function DIVIDE parameter 2 cannot be zero.)`, visto en otro cambio) y
  el pedido de celdas como `errorValue` con su tipo. La documentación no dice que el texto se pueda
  armar del tipo, así que no se compara: dos errores distintos, o un error donde la lectura trajo
  un texto, no se distinguen. No cambia ningún dato: un texto nunca depende de su formato, y lo que
  se entrega es el texto de la lectura de valores.
- **Las columnas sin ningún número no se piden ni se comparan.** Si alguien cambia un texto de la
  columna `cliente` entre los dos pedidos, no se ve. Lo que sale es la lectura de valores, que es
  una sola respuesta: el texto de antes, entero.
- **Dos filas idénticas en todo lo que se compara no se distinguen por sus valores.** Si entre
  dos pedidos se inserta o se borra una fila o una columna, lo dice el tamaño de la cuadrícula,
  aunque las celdas corridas sean iguales a sus vecinas: se repite todo.

#### Excepción con fecha: mover filas idénticas entre dos trozos

Lo que el tamaño de la cuadrícula no ve es un cambio que no la agranda ni la achica: **mover**
filas (cortar y pegar, u ordenar por una columna de texto). Si las filas movidas son iguales a sus
vecinas en todas las columnas pedidas, tampoco lo ven los valores. Dentro de un pedido de celdas no
importa, porque valor y formato vienen juntos. Solo importa en una lectura **por trozos** (las
celdas pesan más de unos 8 MiB), y solo si esas filas iguales tienen formatos distintos.

- **El ejemplo.** Una hoja de 60.000 filas con el mismo `47911` en todas sus columnas, y una sola
  fila con formato de fecha. Mientras se lee, después del primer trozo, alguien mueve esa fila de
  arriba (ya pedida) hacia abajo (todavía no pedida).
- **Lo que sale.** La fila de fecha sale dos veces (`2031-03-04` arriba, donde estaba, y abajo,
  donde quedó) y una fila de número falta. Movida al revés, la fecha no sale y hay un número de
  más. Los valores son los de la lectura; lo que cambia es que una celda sale con el formato de
  una vecina de igual valor. No hay aviso.
- **Por qué no se puede todavía.** Haría falta un número de versión de la planilla que cambie con
  cualquier edición. El permiso de solo lectura de planillas no lo da, y pedir el de los datos de
  los archivos ampliaría lo que la conexión puede ver a todos los archivos de la cuenta, no solo a
  lo que la persona eligió.
- **Qué lo acota.** Hace falta todo junto: una hoja que se lea por trozos, un bloque de filas
  iguales en todas las columnas con números (sin un identificador que cambie), formatos distintos
  dentro de ese bloque, y un movimiento justo entre dos trozos. El refresco siguiente lo corrige.
- **La prueba** fija lo que sale hoy ("excepción con fecha: mover una fila entre dos trozos…"),
  para que un arreglo se vea. Su issue queda abierto.

### 5. Lo que pesa: sin sangría, solo columnas con números y por trozos

Los bytes de cada pedido cuentan en el presupuesto de la lectura (`maxBytesRead`): lo leído es la
suma del tamaño de la cuadrícula (unos 70 bytes), los valores y todas las celdas, también lo de un
intento que se descartó y lo de un trozo que no cupo. Aparte, cada respuesta tiene su tope (16
MiB, `MAX_RESPONSE_BYTES`).

Antes de la revisión, el pedido de formatos era uno solo y de todas las columnas: su respuesta
alcanzaba sola el tope de 16 MiB mucho antes que los valores, y una hoja que main carga dejaba de
cargar (ver "Cambios de la revisión", grave 3). Ahora:

- **`prettyPrint=false` en todos los pedidos.** El proveedor responde con sangría y saltos de línea
  salvo que se le pida que no (parámetro común del documento de descubrimiento, por defecto
  verdadero). Medido contra el simulador, que ahora hace lo mismo, con la hoja corriente: los
  valores bajan de 149,8 a 69,7 bytes por fila, y el pedido de formatos de antes de la revisión,
  de 1.147 a 305.
- **Solo las columnas con algún número** (apartado 2).
- **Por trozos de filas, si hace falta.** El primer trozo se calcula por lo más que puede pesar
  cada fila; los siguientes, por lo que pesaron de verdad las filas del anterior, buscando 8 MiB
  por respuesta (la mitad del tope). Si un trozo igual no cabe en el tope de una respuesta, se
  parte en dos y se pide de nuevo; una sola fila que no cabe es `limit_exceeded`. Cada trozo trae
  sus valores y se compara igual, así que un cambio entre dos trozos se detecta y se repite todo.

**Hasta cuántas filas carga, medido contra el simulador** (que pone sangría por defecto, como el
proveedor; presupuesto por defecto de 200 MB, `UPLOAD_MAX_MB`). "Corriente" es una hoja de pedidos
de 10 columnas con cuatro de fechas o con formato; "todo fechas", cuatro columnas de fechas;
"rala", 30 columnas con formato de moneda y casi todas vacías; "llana", tres columnas sin formato.

| Hoja        | main    | El PR antes de la revisión | Con la revisión | Lo leído por fila (main → revisión) |
| ----------- | ------- | -------------------------- | --------------- | ----------------------------------- |
| Corriente   | 94.383  | 14.624                     | 240.681         | 178 → 622 bytes                     |
| Todo fechas | 182.235 | 19.922                     | 491.144         | 92 → 407 bytes                      |
| Rala        | 53.240  | 2.981                      | 110.879         | 315 → 1.804 bytes                   |
| Llana       | 337.743 | 128.935                    | 899.534         | 50 → 124 bytes                      |

Con el presupuesto por defecto la revisión carga más que main en las cuatro, porque los valores
van sin sangría y las celdas ya no tienen que caber en una respuesta. Lo que sí cuesta más es lo
leído: entre 2,5 y 5,7 veces lo que lee main por fila. Por eso, **con un presupuesto chico la
revisión carga menos que main**: con `UPLOAD_MAX_MB=16`, main carga la hoja corriente hasta unas
90.000 filas y la revisión hasta unas 25.700. Pasa cuando el presupuesto es menor que 16 MiB por
esa proporción (de 42 a 96 MB según la hoja); queda como issue (ver "Para las tareas que siguen").
Las cifras son del simulador: su sangría es la de `JSON.stringify` con dos espacios, y la del
proveedor de verdad puede pesar distinto.

Una hoja en el límite hace hasta unos 24 pedidos de celdas (200 MB en trozos de 8 MiB). La cuota
pública del proveedor es de 60 lecturas por minuto por usuario; un 429 se espera y se reintenta
como en cualquier pedido.

## El rango que escribe la persona

La esquina desde la que se piden las celdas sale del rango. Para que no dependa de cómo lea el
proveedor un rango escrito al revés, el rango **se ordena antes de pedir nada** (`D10:A1` se pide
como `A1:D10`, `20:3` como `3:20`, `D5:B` como `B5:D`), y el que no se puede ubicar se rechaza
como `configuration` sin llegar al proveedor: una fila cero, o un primer lado sin fila con un
segundo con fila (`A:D5`, que tanto puede ser `A1:D5` como `A5:D`). Además, como cada celda pedida
se compara con la lectura de valores, una esquina mal calculada ya no daría una fecha mal puesta
sino un error.

## Lo que cambia en lo ya cargado

- Al refrescar, una tabla conserva sus tipos (ADR 0091). Una columna que quedó `text` con
  `04/03/2031` pasa a traer `2031-03-04`: no falla, pero cambia el dato visible, y una consulta que
  partía ese texto se rompe. Una columna `date` de antes sigue igual. Para tener `date` hay que
  "Cambiar y cargar de nuevo".
- Un encabezado que es una fecha da su nombre en ISO (`2031-03-04`, antes `04/03/2031`): al
  refrescar, esa columna cambia de nombre.
- Un recurso guardado con un rango que ya no vale (`A:D5`) falla al refrescar con `configuration`,
  y se corrige escribiendo el rango entero.
- Hoy no hay instalaciones con usuarios, así que no hace falta conversión: no cambia ningún
  documento guardado ni la versión de la conexión.
- En una columna **mezclada** (fechas con texto, con números, o `DATE` con `DATE_TIME`) el tipo
  sigue siendo texto, como hoy. Lo único que cambia es lo que se ve: la celda de fecha llega como
  `2031-03-04` y no como `04/03/2031`.

## Qué se supone y qué pasa si falla

Nada de esto se pudo comprobar contra el proveedor de verdad: va a la comprobación con la planilla
de otro cambio. En ningún caso lo que pasa es un dato cambiado.

- **Que una fecha escrita en una celda de formato automático trae `effectiveFormat` de fecha.** Si
  el proveedor no lo trajera, la columna llega como número de serie (`integer` o `decimal`): no se
  pierde ni se corrompe nada, y se ve a simple vista.
- **Que `SERIAL_NUMBER` valga con `UNFORMATTED_VALUE`.** Lo dice la documentación (la guía:
  "when you call `spreadsheets.values.get` with `valueRenderOption` set to `UNFORMATTED_VALUE`…
  `SERIAL_NUMBER` (the default) returns them as decimal serial numbers"). Si no fuera así, las
  fechas llegarían como texto y la columna sería `text`, como antes.
- **Que los dos pedidos escriban igual el valor de una celda**: el mismo número, el mismo texto y
  el mismo sí o no. Se comparan ya leídos, no como texto de la respuesta, así que no importa cómo
  escriba cada uno un carácter. Si el proveedor los escribiera distinto (un número con menos
  cifras en uno), la hoja no cargaría nunca: tres intentos y `unavailable`, con el aviso en el
  registro (que dice la celda y la clase de valor de cada lado). Es un error visible, no un dato
  malo.
- **Que un cero, un `FALSE` y un texto vacío vengan escritos en `effectiveValue`.** La
  documentación dice que sin ningún campo la celda no tiene dato. Si el proveedor omitiera un cero,
  una hoja con un cero no cargaría (`unavailable`).
- **Que un error de fórmula llegue como texto en la lectura de valores y como `errorValue` en la
  de celdas.** Lo primero se vio en otro cambio; lo segundo lo dice la documentación. Si no, una hoja
  con un error en una columna con números no carga (`unavailable`).
- **Que la respuesta traiga un bloque por rango, con su esquina.** Lo dice la documentación de
  `Sheet.data`. Si no, `unavailable`.
- **Que con `ranges` venga solo la hoja pedida, con el tamaño de su cuadrícula.** Lo dicen la
  referencia de `spreadsheets.get` y la de `GridProperties`. Si vinieran todas las hojas, o
  ninguna, o sin el tamaño, ninguna hoja cargaría (`unavailable`): se ve en la primera carga.
- **Que insertar o borrar una fila o una columna cambie siempre ese tamaño.** Es lo que mide. Si
  no, queda el caso de las filas idénticas corridas, que es el de la excepción con fecha.
- **Que `prettyPrint=false` se respete.** Si no, las respuestas pesan más: los trozos se parten
  solos y lo leído sube. No corrompe.
- **Que los valores de un rango ya ordenado empiecen en su primera celda.** Si no, las celdas
  pedidas no traen los valores de la lectura y sale `unavailable`.
- **Que el simulador muestre las fechas como la planilla de verdad.** Se escribió de la
  documentación pública. `es_ES` (`04/03/2031`) lo vio la planilla real; `en_US` sale de los
  ejemplos de la documentación (`9/26/2008`, `3:59:00 PM`, `9/26/08 15:59:00`); `de_DE`
  (`04.03.2031`) es del idioma de esa región y no se comprobó. No importa para la corrección del
  conector (que no lee el texto de la fecha), solo para que la prueba muestre que antes fallaba.
- **Un `TIME` de más de un día es una duración** (`[h]:mm`): sale como texto, como antes. Se
  supone que el proveedor las marca `TIME`; si las marcara con otro tipo, llegarían como número.
  Una fecha con hora guardada en una celda con formato de hora sale por eso como horas desde la
  época (`1149872:15:00`), en texto.
- **Una fórmula que cambia sola** (`NOW()`) puede dar otro valor entre los dos pedidos y forzar un
  reintento: es un error claro, nunca un dato malo.

## Cómo se prueba

- `providers/serial-dates.test.ts`: la época y los ejemplos de la documentación (2,5 es el 1 de
  enero de 1900 a mediodía, 33,625 es el 1 de febrero a las 15:00), el redondeo, la medianoche, las
  duraciones, los años 1 y 9999, el rectángulo A1, y el rango ordenado o rechazado.
- `dates.test.ts`, contra el simulador:
  - una columna de fechas en `es_ES`, `en_US` y `de_DE` llega como `date` con la fecha correcta
    (y la premisa: el simulador las muestra de tres formas distintas);
  - fecha con hora (con tres zonas distintas, igual), hora, `DATE` con hora, duración, fuera de
    rango, moneda, porcentaje y científico;
  - columnas mezcladas, y una fecha o un número en la fila 5.001 (no una muestra);
  - **2 pedidos** sin números (el tamaño y los valores) y **3** con números, con fechas o sin
    ellas, en ese orden; las celdas aunque los tipos vengan corregidos; solo las columnas con números, un rango por tramo, y los tramos que se
    juntan; el rango ordenado y el rechazado; la máscara, `prettyPrint=false`, el permiso y cero
    escrituras;
  - la planilla que cambia: una celda que cambia una vez (el segundo intento carga), una fila
    insertada antes de las celdas, **un cambio que se deshace** (una fila borrada y repuesta), **una
    columna insertada a la izquierda**, una fila insertada con la única fecha en la última fila, un
    texto, una casilla o una celda vacía que cambian, un cambio solo de formato, un error de
    fórmula, y una celda que cambia en cada lectura (tres intentos, `unavailable`, y el registro
    sin valores);
  - lo que pesa: lo leído suma los valores y las celdas (un byte menos es `limit_exceeded`), sin
    sangría pesa menos de la mitad, la proporción de la hoja corriente, una hoja de 60.000 filas
    que se pide por trozos y carga entera, un cambio entre dos trozos, y un trozo que no cabe y se
    parte;
  - el registro: dice el intento y en qué se notó el cambio (el tamaño, o la celda y la clase de
    valor de cada lado), y nunca un valor ni el mensaje de un error;
  - el tamaño de la cuadrícula: una fila insertada entre la lectura de valores y el pedido de
    celdas, entre el pedido del tamaño y los valores, y entre dos trozos, siempre en un bloque de
    filas idénticas con formatos distintos; una fila borrada y una columna insertada; y la
    excepción con fecha (una fila movida entre dos trozos: sale repetida o falta);
  - respuestas de celdas mal formadas (veinte formas: `unavailable` sin reintento), las que no
    son la hoja de la lectura (seis: reintento y `unavailable`), el proveedor que no trae el
    tamaño de la cuadrícula (cuatro formas: `unavailable` sin leer nada) y los errores del
    proveedor al pedir el tamaño o las celdas.
- Cada regla se probó rompiéndola a propósito (ver "Cambios de la revisión").
- La suite de conformidad y el recorrido `planilla.spec.ts`, sin cambios.

## Para las tareas que siguen

- **Medir contra la planilla de verdad:** cuánto pesan las celdas contra los valores con y
  sin sangría, que una fecha automática trae su formato, cómo se marca una duración, y lo de "Qué
  se supone": que los dos pedidos escriben igual un número, que un cero viene escrito, cómo llega
  un error, un bloque por rango y qué hace el proveedor con un rango escrito al revés.
- **La excepción con fecha** (apartado 4): mover filas idénticas con formatos distintos entre dos
  trozos. Su issue queda abierto hasta que haya cómo saber que la planilla cambió.
- **Con un presupuesto chico la revisión carga menos que main** (apartado 5). Lo leído se puede
  bajar comparando solo lo necesario, o subiendo el presupuesto por defecto de una planilla; va a
  un issue.
- **Los intentos descartados cuentan en el presupuesto.** Una hoja que ocupa más de la mitad del
  presupuesto y cambia una vez mientras se lee da `limit_exceeded` en vez de cargar al segundo
  intento.
- **Si se quisiera el instante** de una fecha con hora, la zona está en `properties.timeZone` y
  falta una regla para las horas que no existen o se repiten.
- **Otro proveedor de planillas:** su adaptador entrega las fechas como texto ISO, igual que este,
  y cumple la misma condición: ningún valor con el formato de otro.

## Cambios de la revisión

Revisión propia (2026-11-23), en otra sesión y desde cero, con Fable 5.2 y esfuerzo
alto. No pasaba sin graves: cuatro, los cuatro arreglados en el PR de revisión, cada uno con
pruebas que fallan sin su arreglo. Los tres primeros tocaban la decisión (b): se le llevaron al
orquestador, que la reemplazó por el apartado 4 y pidió el apartado 5.

**Grave 1 (de la fase): con números y sin celdas de fecha, una fecha salía como su número.**

- **Qué pasaba.** El camino de 2 pedidos (valores y formatos, sin segunda lectura) se apoyaba en
  que "sin celdas de fecha no se convierte nada, la carrera no puede corromper". Pero si entre los
  dos pedidos se corrían las celdas, los formatos de fecha dejaban de caer sobre los números, no
  se veía ninguna fecha, y la lectura terminaba ahí, sin aviso.
- **Reproducido.** Hoja `cliente, fecha`: una columna insertada a la izquierda justo antes del
  pedido de formatos. `fecha` llegaba como `47911`: `integer` en una carga nueva, `"47911"` en
  silencio si la columna guardada era `text`, y error si era `date`. Lo mismo con una fila
  insertada arriba cuando la única fecha estaba en la última fila. Bastaba un solo cambio.
- **Pruebas.** "una columna insertada a la izquierda antes de las celdas no deja una fecha como su
  número" y "una fila insertada arriba, con la única fecha en la última fila, tampoco".

**Grave 2 (de la fase): un cambio que se deshace dejaba un número como fecha.**

- **Qué pasaba.** La segunda lectura de valores comparaba valores con valores. Un cambio que se
  deshace dentro de la ventana (borrar una fila y reponerla, insertar y deshacer) deja las dos
  lecturas iguales con los formatos leídos en medio, corridos.
- **Reproducido.** Una fila borrada antes del pedido de formatos y repuesta antes de la segunda
  lectura: un `500` salía como `1901-05-14` y una fecha como `47912`, sin aviso y sin reintento.
- **Prueba.** "un cambio que se deshace (una fila borrada y repuesta) no deja un valor con el
  formato de otro": ahora cada intento ve que las celdas no traen los valores de la lectura.

**El arreglo de los graves 1 y 2** es el apartado 4: el formato llega junto al valor de su celda y
solo se usa si ese valor es el de la lectura. Al escribirlo apareció un rincón que la comparación
de valores no cierra: una fila insertada entre dos pedidos en un bloque de filas idénticas con
formatos distintos. El orquestador decidió cerrarlo con el tamaño de la cuadrícula, pedido antes
de los valores y en cada pedido de celdas, y dejar como excepción con fecha lo que ni eso ve
(mover filas idénticas entre dos trozos).

**Grave 3 (de mantenimiento): una hoja que main carga dejaba de cargar.**

- **Qué pasaba.** El pedido de formatos era uno solo, de todas las columnas y con sangría: su
  respuesta llegaba sola al tope de 16 MiB por respuesta, aunque el presupuesto sobrara. El PR lo
  decía como "una hoja que hoy cabe justo", con una proporción fija de 4,4 veces.
- **Medido.** La proporción dependía de la hoja: 4,4 en la corriente, 8,6 con todo fechas y 17 en
  una hoja rala con columnas con formato (sin sangría). Con 60.000 filas de la hoja corriente, el
  adaptador de main cargaba y el del PR daba `limit_exceeded`. Con sangría, como el proveedor, la
  tabla del apartado 5: de 94.383 filas a 14.624 en la corriente, y de 53.240 a 2.981 en la rala.
- **El arreglo.** El apartado 5: sin sangría, solo columnas con números y por trozos. Con el
  presupuesto por defecto carga más que main en las cuatro hojas medidas.
- **Pruebas.** "una hoja cuyas celdas no caben en una respuesta se pide por trozos de filas, y
  carga entera", "si un trozo pesa más de lo calculado y no cabe, se parte en dos y carga igual" y
  "las celdas se piden solo de las columnas que traen algún número".
- **Lo que queda.** Con un presupuesto chico carga menos que main: va a un issue.

**Grave 4 (de la fase, sin poder comprobarlo contra el proveedor): la esquina de un rango escrito
al revés.**

- **Qué pasaba.** La esquina desde la que se pedían los formatos salía del primer lado del rango
  tal como lo escribió la persona, y la comprobación del bloque la comparaba con ese mismo cálculo.
  Con `D10:A1`, si el proveedor ordena el rango, los valores llegan desde `A1` y los formatos se
  pedían desde `D10`: un número se leería como fecha sin aviso. El supuesto no estaba en "Qué se
  supone". No se pudo comprobar qué hace el proveedor de verdad; el simulador no devuelve nada con
  un rango al revés.
- **El arreglo.** "El rango que escribe la persona", más arriba: el rango se ordena antes de
  pedir, y el que no se puede ubicar se rechaza. Y desde el apartado 4, una esquina mal calculada
  daría un error y no una fecha mal puesta.
- **Pruebas.** "un rango escrito al revés se pide ordenado" y "un rango que no se puede ubicar se
  rechaza sin pedir nada al proveedor" (`dates.test.ts`), y las de `canonicalRange`
  (`serial-dates.test.ts`).

**Lo que se corrió y no dio falla.**

- La conversión del número de serie contra Postgres: 20.039 instantes del año 1 al 9999
  (`timestamp '1899-12-30'` más los días y los milisegundos), sin ninguna diferencia. Bordes: el 29
  de febrero de 1900 no existe (60 es el 28 de febrero y 61 el 1 de marzo), un número negativo con
  fracción sigue la línea del tiempo (`-1,25` es el 28 de diciembre de 1899 a las 18:00), y fuera
  de los años 1 a 9999 queda el número.
- La compuerta sobre el PR sin declaraciones marcó exactamente lo que el PR declaraba (la suite de
  conformidad, cinco pruebas de `connector.test.ts` y las dos renombradas), con sus mismas cifras.
- Con la revisión, la compuerta marca más pruebas de main de `connector.test.ts`: todas las que
  leen una hoja, porque el simulador de main no responde el pedido del tamaño de la cuadrícula. La
  declaración por archivo las cubre todas, así que se separó a mano: las pruebas de main de
  `connector.test.ts` y `conformance.test.ts`, corridas contra el código y el simulador de la
  revisión, pasan 93 de 96; las tres que fallan son las que cambiaron a propósito (dos miraban el
  último pedido y una fijaba los parámetros de la lectura).
- Tres reglas del PR rotas a propósito dieron el número de pruebas en rojo que el PR decía (sin
  segunda lectura, 5; sin comprobar la esquina, 2; leerla siempre, 4).
- Secretos y permiso: el pedido de celdas usa la misma ficha de solo lectura, va por `GET`, y sus
  errores no repiten nada del proveedor.

**Cada regla nueva, rota a propósito, dio rojo** (37 reglas; pruebas en rojo entre paréntesis, de
las 200 de `dates.test.ts`, `connector.test.ts` y `serial-dates.test.ts`):

- La comparación: no comparar los números (8), los textos (1), las casillas (1) o las celdas vacías
  (1); no aceptar un error como texto (2); no comparar nada (12); comparar solo las celdas con
  formato de fecha (9); los formatos corridos una fila (37).
- Los intentos y el registro: un solo intento (19); seguir con lo que haya sin leer de nuevo (10);
  el valor de la celda en el registro (2).
- Lo que pesa: no contar las celdas en el presupuesto (4) ni el trozo que no cupo (1); pedir con
  sangría los valores (3) o las celdas (4); pedir todas las columnas (2); no juntar los tramos
  (1); no pedir por trozos (3); no partir el trozo que no cabe (1); una máscara más ancha (1).
- La forma de la respuesta: no mirar la esquina del bloque (2); no contar los bloques (1); aceptar
  un bloque repetido (1), más filas (1) o más celdas (1) que las pedidas, o una esquina que no es
  un número (1).
- El tamaño de la cuadrícula: no mirarlo (5); tomarlo del primer pedido de celdas y no de antes de
  los valores (4); aceptar que no venga (4) o que vengan dos hojas (2); pedirlo después de los
  valores (11) o con sangría (1).
- El rango: sin ordenar (6); una fila cero (2) y `A:D5` (2) aceptados.

Dos no dieron rojo a la primera (las celdas vacías y el trozo que no cupo): se sumaron sus pruebas
y se repitieron todas contra el código final. Con el adaptador del PR antes de la revisión, 52 de
las 90 pruebas de `dates.test.ts` fallan, entre ellas las de los graves 1, 2 y 4 y las del tamaño
de la cuadrícula.

**Menores, sin arreglar aquí** (van a un issue):

- Una hora a menos de medio milisegundo de las 24:00 sale `24:00:00` y se infiere `time`; una
  duración de exactamente 24 horas, igual.
- Una fecha con hora en una celda con formato de hora sale como horas desde la época
  (`1149872:15:00`), en texto. Pedir el patrón del formato dejaría distinguir una hora de una
  duración.
- Un día fuera de los años 1 a 9999 llega como el número y no como nulo, que es lo que hacen los
  demás conectores (ADR 0022). Es una decisión del PR, marcada como propuesta.
- El convenio del proveedor para un número de serie negativo con fracción no está en su
  documentación: se sigue la línea del tiempo.
- Los intentos descartados cuentan en el presupuesto (ver "Para las tareas que siguen").
- El simulador no modela celdas combinadas, filas ocultas ni rangos con nombre: el adaptador no
  los trata distinto, y la comparación celda por celda da un error si no calzaran.
- Una hoja sin ningún número hace ahora 2 pedidos y no 1: el tamaño de la cuadrícula se pide antes
  de saber si hay números. Pedirlo solo cuando hacen falta las celdas obligaría a leer los valores
  dos veces en las hojas con números, que son las más.
- La bitácora del PR contaba "cuatro" pruebas de main cambiadas y su declaración "5": las dos
  cifras eran ciertas (cuatro editadas, cinco que fallan con el simulador de main), pero se
  prestaban a confusión.
