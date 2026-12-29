# 0193. Widgets de composición y de relación: lo que cada uno lee, sus topes y lo que no dibuja

Fecha: 2026-11-27. Estado: propuesto, en otro cambio. Tarea 15 de F2 (N3). Toca tres rutas
sensibles: `packages/widgets/src/view.ts`, `apps/web/src/server/query-run.ts` y
`apps/web/src/server/page-data.ts`. Las tres solo suman el rótulo de columnas que ya están en el
resultado (punto 10): no cambian qué datos salen ni a quién. Describe la primera tanda (dona, barras al 100 %, mapa de calor, árbol de rectángulos y
dispersión), con su componente sobre el gráfico común del ADR 0194. La sección «Lo que falta» dice
qué queda.

## Qué se construye

La tarea son las dos tandas del catálogo (el registro interno, «Catálogo de widgets de F2»), en dos
PR (decisión del orquestador, 27-nov-2026):

| PR                        | Composición                                 | Relación y distribución                  |
| ------------------------- | ------------------------------------------- | ---------------------------------------- |
| 1, «Parte de otro cambio» | Dona, árbol de rectángulos, barras al 100 % | Dispersión con cuadrantes, mapa de calor |
| 2, «Cierra otro cambio»   | Embudo, diagrama de flujos                  | Histograma, diagrama de caja, radar      |

Los tipos de la primera tanda: `donut`, `treemap`, `percent-bars`, `scatter` y `heatmap`, cada uno
en su `packages/widget-<tipo>` con el molde del ADR 0173 y la pieza común del 0184.

## Decisión

### 1. Cada widget lee su resultado en un modelo, aparte de dibujarlo

Cada paquete tiene `model.ts`: una función pura que recibe el resultado (`WidgetResult`) y las
opciones que cambian la lectura, y devuelve lo que se dibuja y lo que no. El componente no calcula
nada: arma la opción del gráfico con el modelo. Así cada regla de abajo tiene su prueba sin
navegador (`model.test.ts`).

### 2. Las reglas de lectura

| Widget         | Qué es una parte                                          | Lo que no se dibuja, y cómo se dice                                                                  |
| -------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `donut`        | Una fila; su parte del total es valor / suma              | Lo que no es mayor que cero (`skipped`): no tiene tamaño ni entra al total                           |
| `treemap`      | Una fila; con dos campos, grupo y parte                   | Igual que la dona                                                                                    |
| `percent-bars` | Categoría × serie; las filas repetidas se **suman**       | Un negativo no compone (`negatives`); una barra sin total queda vacía                                |
| `scatter`      | Una fila con sus dos medidas                              | Fila sin alguna de las dos (`skipped`); puntos pasado el tope (`hidden`)                             |
| `heatmap`      | El cruce de columna y fila; repetido, **vale el primero** | Fila sin valor (`skipped`), cruce repetido (`repeated`), columnas y filas pasado el tope (`hidden…`) |

- **Sumar o no lo repetido.** Una composición es aditiva, así que `percent-bars` suma. En el mapa de
  calor la medida puede ser un promedio: sumar daría un número que no existe, así que vale el
  primero y el resto se cuenta para decirlo. El motor de forma agrupa por las dos dimensiones, así
  que un cruce repetido solo llega si la página se armó sin agrupar.
- **Las series de `percent-bars`** salen de la ranura `series` (una dimensión, con la primera
  medida) o, sin ella, de cada medida de `values`.
- **Los cuadrantes de `scatter`** salen de una línea por eje: promedio (de fábrica), mediana o un
  valor a mano, calculados **sobre los puntos que se dibujan**. Un punto sobre una línea cuenta
  arriba o a la derecha (`quadrantOf`). Sin las dos líneas no hay cuadrantes.
- **Dos valores son la misma parte** solo si son del mismo tipo y se escriben igual (`partKey`):
  `1` y `"1"` son filas distintas.
- **Los valores se guardan como llegaron** (`raw`) al lado del número con que se dibujan: se
  escriben desde `raw`, sin pasar por `Number` (ADR 0173, «Qué se supone»). Lo que se calcula (un
  total, la suma de «Otros») sí es un `Number`: con más de 15 dígitos pierde cifras.

### 3. Topes: nunca se dibuja más de lo que la opción dice

| Widget         | Opción (fábrica; mínimo–máximo)                    | Al llegar al tope                                                      |
| -------------- | -------------------------------------------------- | ---------------------------------------------------------------------- |
| `donut`        | `maxSlices` (6; 2–24)                              | Lo que pasa se junta en una parte, «Otros»                             |
| `treemap`      | `maxItems` (30; 2–200)                             | Igual; con dos niveles, «Otros» es un grupo al final                   |
| `percent-bars` | `maxCategories` (12; 2–50) y `maxSeries` (6; 2–12) | Barras y series que pasan se suman en «Otros»                          |
| `scatter`      | `maxPoints` (500; 10–2000) y `maxGroups` (6; 2–12) | Los puntos que siguen no se dibujan y se cuentan; los grupos se juntan |
| `heatmap`      | `maxColumns` (31; 2–60) y `maxRows` (24; 2–40)     | Las que siguen no se dibujan y se cuentan                              |

El «resto» que ya trae el motor de forma (`restRow`) se junta con lo que pasó del tope y ocupa su
lugar: con él tampoco se pasa del tope (`capParts(…, merged)`). Seis series, seis grupos y seis
partes de fábrica porque la paleta del tema tiene seis colores: con más, se repiten.

La dona salía con ocho partes (revisión del contrato, hallazgo 5): la séptima tomaba el color de la
primera y, en el anillo, quedaban pegadas; en la lista había dos muestras iguales. Se miraron dos
caminos. Repartir los colores para que dos vecinas no se repitan arregla el anillo, pero no la
lista: con siete partes y seis colores, dos partes siguen con la misma muestra y el color ya no
nombra una parte. Bajar el tope de fábrica a lo que da la paleta arregla las dos cosas, y es la
misma regla que ya tenían las series y los grupos. Va eso: `maxSlices` de fábrica es
`PALETTE_FILLS.length` (los colores de la paleta, que `legend.test.tsx` compara con los del tema),
con «Otros» incluida, y `model.test.ts` comprueba que con las opciones de fábrica ninguna parte
repite color, tampoco la última con la primera. Quien sube el tope a mano acepta colores repetidos;
la lista sigue diciendo el nombre de cada una. El esquema `donut.v1.json` cambió su valor de
fábrica sin versión nueva porque la dona no ha llegado a main: no hay ninguna página guardada con
ella.

### 4. Lo que sumó la pieza común

`@mixto/widgets-kit/parts` (nuevo, con `parts.test.ts`), porque lo usan los cinco: `slotColumn`,
`slotSize` y `cell` (leer una ranura), `positive`, `partKey`, `capParts`, y la lectura de opciones
que faltaba en `choices` (`intOf`, `numberOf`, `textOf`, `written`).

Un texto de una opción (`totalLabel`, el nombre de un cuadrante) se guarda como llega: la copia
congelada no admite `trim()` (no es un dato llano, `freezeOptionRules`). Un texto vacío o de puro
espacio vale como «sin texto» al dibujar (`written`).

### 5. Lo que se pidió a la capa de gráficos

Va en el PR base de la tarea 14 (ADR 0194), no aquí: los módulos treemap, markLine y markArea (los
cuadrantes y su nombre), sankey, boxplot y radar; que la capa escriba con `valueFormat` las
etiquetas del árbol y de las líneas; la leyenda común en HTML; y `WidgetChart` sin título visible.
El tamaño del punto por una tercera medida no va: el porqué no lo pide.

### 6. Lo que sumó la segunda ronda a la pieza común (29-nov-2026)

- `@mixto/widgets-kit/chart-shape`: `chartShape(columna, forma, mayor)` da el `valueFormat` de una
  medida para la capa, con la misma regla que `writers.value` (abrevia sola desde un millón y,
  abreviada, suelta los decimales de la columna). `shapeOf` es la forma de la columna con un cambio
  encima. La tarea 14 tiene la misma regla privada en `series.ts` (rama `claude/f2-t14`): cuando
  las dos estén en main, conviene que `series.ts` use esta.
- `ChartLegend` acepta `details`: lo que el widget dice de cada parte (la dona, su valor y su
  parte del total), en el mismo orden que los nombres. Sin `details` es la de antes.
- La opción de cada gráfico se arma en `chart.ts` del paquete, una función pura; su prueba la pasa
  por `checkChartOption` de la capa (sin estilo ni formateadores). Por eso cada widget declara
  `@mixto/charts`.

### 7. Las opciones y el porqué de cada valor de fábrica (29-nov-2026)

Los topes van en el punto 3. Lo que todos los que escriben un valor comparten (`format`,
`decimals`, `abbreviate`) va de fábrica como en el ADR 0173: la forma de la columna, sus
decimales y abreviar desde un millón.

| Widget         | Opción                                                  | De fábrica        | Por qué                                                                                               |
| -------------- | ------------------------------------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------- |
| `donut`        | `shape` (`donut`, `pie`)                                | `donut`           | El hueco deja lugar al total, que es lo primero que se pregunta de un reparto.                        |
| `donut`        | `showTotal`                                             | sí                | Sin el total, las partes no dicen de cuánto son.                                                      |
| `donut`        | `totalLabel`                                            | sin texto         | Vale «Total»; un nombre propio solo si el total no se entiende solo.                                  |
| `donut`        | `showLegend`                                            | sí                | El color solo no nombra una parte, y la lista se lee sin pasar el cursor.                             |
| `donut`        | `legendValues` (`both`, `value`, `share`, `none`)       | `both`            | Se pregunta cuánto es y cuánto pesa: los dos sin pasar el cursor.                                     |
| `treemap`      | `labels` (`value`, `share`, `name`)                     | `value`           | Igual que una tabla: el valor como llegó. La parte o solo el nombre, por la capa (ADR 0204).          |
| `percent-bars` | `orientation` (`horizontal`, `vertical`)                | `horizontal`      | Los nombres de las categorías se leen enteros a lo ancho, también en teléfono.                        |
| `percent-bars` | `showLegend`                                            | sí                | Las series se distinguen solo por color: hay que nombrarlas.                                          |
| `percent-bars` | `showLabels`                                            | no                | En tramos angostos la cifra no cabe y tapa el dibujo; el aviso la dice.                               |
| `scatter`      | `xLine`, `yLine` (`average`, `median`, `value`, `none`) | `average`         | Arriba o abajo del promedio es la lectura más común; la mediana y un valor a mano quedan a un cambio. |
| `scatter`      | `xValue`, `yValue`                                      | sin número        | Solo sirven con `value`.                                                                              |
| `scatter`      | `topRight`, `topLeft`, `bottomLeft`, `bottomRight`      | sin nombre        | El nombre depende de qué se mide; sin uno, la cuenta usa el lugar («Arriba a la derecha»).            |
| `scatter`      | `showCounts`                                            | sí                | Cuántos caen en cada cuadrante es lo que el dibujo pregunta, y contar puntos a ojo no se puede.       |
| `scatter`      | `showLegend`                                            | sí                | Solo con la ranura `group`: un color por grupo necesita su nombre.                                    |
| `scatter`      | `xDecimals`, `yDecimals`                                | los de la columna | Cada eje es una medida distinta, cada una con su forma.                                               |
| `heatmap`      | `showValues`                                            | no                | Con 31 columnas la cifra no cabe en la celda; el color y el aviso dicen el valor.                     |
| `heatmap`      | `showScale`                                             | sí                | Sin la escala, un color no dice cuánto es.                                                            |
| `heatmap`      | `scaleFrom` (`min`, `zero`)                             | `min`             | Del menor al mayor se ven las diferencias; desde cero, solo si el cero importa.                       |

### 8. El nombre de una columna (29-nov-2026)

En el dataset, una columna puede no tener rótulo: `label` es `null` de fábrica
(`datasetColumnSchema` en `packages/core/src/datasets.ts`, y `plainColumn` lo deja así). Su
`name` es el nombre técnico que da la fuente (`ventas_netas`): no es una clave de idioma ni lo
eligió la persona para quien mira. Hasta la quinta ronda los widgets dibujaban ese nombre como
encabezado de la raíz del árbol de dos niveles, en el aviso de la dona, del mapa de calor y del
árbol, en la leyenda de las barras al 100 % cuando las series son medidas y en la de la dispersión
sin grupos (revisión del contrato, hallazgo 4).

- **El rótulo viaja con la columna, como el formato y los decimales** (ADR 0038 y 0183):
  `ColumnSettings` lleva `label` (`apps/web/src/server/query-run.ts`), `columnFormats` lo hereda
  con la misma regla que el formato (la columna misma, su suma, promedio, mínimo o máximo y su
  acumulado; un conteo, una parte o una razón no) y `withFormats` lo pone en la columna del
  resultado (`apps/web/src/server/page-data.ts`). `WidgetColumn.label` es opcional. No es un
  contrato guardado: el resultado de una forma viaja en cada petición y no lleva versión de
  esquema, así que no hay conversión.
- **Sin rótulo, nunca el nombre técnico.** `columnLabel(columna, en su lugar)` de
  `@mixto/widgets-kit/name` da el rótulo o lo que se le pase:
  - en un aviso, la clave neutra `widgets.shared.value` («Valor», «Value»);
  - en el encabezado de la raíz del árbol, nada: sin rótulo la raíz no lleva encabezado
    (`levels[0].upperLabel.show: false`). Medido con la capa en Node: con el nombre vacío la
    librería deja igual una franja vacía arriba (el primer grupo bajaba de 61 a 80 píxeles), así
    que no basta con no darle nombre;
  - en una leyenda, que tiene que distinguir series, la serie por su lugar:
    `widgets.shared.seriesNumber` («Serie 2», «Series 2»).
- **Pruebas:** cada `component.test.tsx` de los cinco widgets mira el HTML y la opción que el
  widget le pasa al gráfico con una columna llamada `ventas_netas`: sin rótulo no aparece y sí la
  clave neutra, con rótulo aparece el rótulo. Las cinco caen si `columnLabel` devuelve el nombre
  (lo probé). `page-data.test.ts` pide el rótulo en la columna que sale de la parte de la página,
  también para una columna con rótulo y sin formato.

### 9. La lista de la dona escribe cada valor como su aviso (29-nov-2026)

La forma del gráfico de la dona se abreviaba por el total, que el gráfico no escribe (va en el
hueco, en HTML), y la lista abreviaba cada cifra por su tamaño: con un total de 1,2 millones, una
parte de 300.000 decía «300.000 €» en la lista y «300 mil €» en el aviso (hallazgo 8). Ahora hay
una sola forma para el valor de una parte, por lo mayor que el gráfico escribe (la parte más
grande, como en el árbol), y la lista escribe con esa misma forma (`writers.inShape`, en
`@mixto/widgets-kit/numbers`). El total del hueco es otra cifra y sigue con la suya. La prueba
compara la lista con lo que la función única escribe con la forma de la serie, en los dos casos
(ninguna parte llega al millón; una sí).

### 10. Tres menores de la revisión del contrato (29-nov-2026)

- **Mapa de calor, sin filas ni columnas vacías.** Una columna o una fila toma su lugar solo con
  una celda cuyo cruce cabe en los dos ejes: una fila que solo cruza columnas ocultas (o al revés)
  ya no ocupa un lugar vacío y cuenta como oculta solo si no cupo en su eje (`Axis` en
  `model.ts`). Una celda sin valor sí deja su fila y su columna, como antes: eso se dice debajo.
- **Mapa de calor, sin píxeles fijos.** El lugar de la escala sale del tema (`ChartTheme.space` y
  `font.size`, por `useChartTheme`): va a una unidad del borde de abajo, tan gruesa como la letra,
  y la grilla le deja `3 × unidad + letra`. Los otros márgenes los pone la capa con su unidad.
  Medido con la capa en Node: con la letra de fábrica (12) y con la absurda de las pruebas (21), la
  escala queda dos unidades bajo los rótulos del eje y no los pisa.
- **Dispersión, una línea a mano fuera de los puntos.** Con `scale: true` el eje solo llegaba a
  los puntos y la línea no se veía, aunque la cuenta por cuadrante hablara de ella. Ahora el eje
  llega hasta la línea y un poco más, en una cifra redonda de la escala de los datos
  (`axisReach` en `chart.ts`); dentro de los puntos, el eje queda como lo arma la librería. Así la
  cuenta habla de una línea que se ve. No lo miré en el navegador.

Lo de la escala y el eje de este punto lo reemplaza el punto 11: medido en el navegador, no
alcanzaba.

### 11. La escala y el eje, medidos en la app (29-nov-2026, séptima ronda)

Las capturas mostraron lo que la medida en Node no vio: en teléfono la barra de la escala tapaba
el rótulo «Tienda», la escala no decía ninguna cifra, y en la dispersión los puntos menor y mayor
caían en la esquina, encima de las cifras de los ejes.

- **La escala va arriba.** Abajo van los rótulos de las columnas y su alto real no se conoce al
  armar la opción (la librería los estima, y con rótulos largos o un lienzo angosto la estimación
  no alcanzó). Arriba no hay ningún rótulo: la escala va a una unidad del borde, tan gruesa como la
  letra, sin el relleno de fábrica de la librería (`padding: 0`), y la grilla empieza en
  `2 × unidad + letra`. Es la misma franja de la leyenda de las barras.
- **La escala dice sus dos puntas.** Lo hace la capa (`bindScale` en `value-format.ts`), no el
  widget: toda escala continua sin tiradores lleva su mínimo y su máximo escritos con la forma de
  la columna, como cada valor del dibujo (ADR 0194). Con tiradores no, porque las cifras ya las
  dicen ellos. Las puntas van a una unidad de la barra (`textGap`).
- **El eje de la dispersión deja aire, con una regla.** `axisScale` en `chart.ts` arma el eje con
  el paso que la librería elegiría para esos datos (1, 2, 3, 5 o 10 por una potencia de diez, para
  cinco tramos) y lo cierra en la primera marca que deja al menos medio paso entre el dato y el
  borde. La línea puesta a mano entra en el alcance como un dato más, así que el caso del punto 10
  queda en la misma regla. Reemplaza a `axisReach`.
- **Medido en el navegador.** El recorrido anota lo pintado en cada lienzo (`anotarDibujo` en
  `graficos-textos.ts`: la caja de tinta de cada texto, la de cada relleno, y si es un degradado)
  y comprueba que la barra de la escala tiene una punta a cada lado y nada encima, que ningún texto
  pisa a otro y que ningún punto pisa un texto. Suma un mapa de calor con rótulos largos y montos,
  y una dispersión con la línea a mano fuera de los puntos, con sus capturas.
- **Abierto: rótulos de columna que no caben.** Con rótulos más anchos que su columna (el caso
  `calor-largo`, en media celda de escritorio y en teléfono) la librería no pinta ninguno: su
  intervalo automático los esconde. En un mapa de calor cada columna es un dato y su nombre tiene
  que verse. Lo correcto es que la capa ajuste el rótulo al ancho de su banda (partirlo en líneas
  con `overflow: "break"` y el ancho de la banda, que solo se sabe después de armar la grilla, y
  el nombre entero en el aviso), con `interval: 0` en el eje de las columnas. Es de la capa y
  sirve a todo eje de categorías, así que no lo tapé aquí con un corte por cantidad de letras.
  Reproducido en Node con un lienzo de 400 px. Queda en otro pendiente, en la capa; entra a main
  abierto.

### 12. El clic en un punto (29-nov-2026, octava ronda)

Los cinco declaran `select` en su versión 1 con `SELECT_EVENT_DECLARATION` (ADR 0195) y pasan
`onPick` a su gráfico solo si `pointSelection` dice que hay interacciones (ADR 0205). La versión 1
cambia sin una 2 porque ninguno está publicado todavía: sus copias congeladas se escribieron de
nuevo. Lo común está en `chartPicks` (`widgets-kit/src/control.ts`): un punto emite su fila y,
como valor, el campo que dibuja su serie; una categoría entera, solo su fila.

Qué se elige en cada uno, y por qué:

- **Dona:** cada parte de una sola fila. **«Otros» no se elige:** junta varias filas (o es el
  «resto» del motor, que no es un valor de la dimensión), así que no tiene una celda que escribir.
  Esto vale también cuando «Otros» junta una sola fila pasada del tope: se dibuja como «Otros», y
  elegir esa fila escribiría un nombre que no se ve. El valor es el campo de la ranura `value`.
- **Árbol de rectángulos:** solo las hojas llevan `row`. Un grupo no es una fila y su clic saldría
  igual que el de su primera hoja (ADR 0205, «Lo que no hace»), así que no se elige; «Otros»
  tampoco. `nodeClick` ya iba apagado: el clic elige, no acerca.
- **Barras al 100 %:** un tramo lleva `row` solo si lo dibuja **una sola fila** con valor mayor que
  cero (`Series.rows` en el modelo). Un tramo que suma filas repetidas de categoría y serie, uno de
  la barra o de la serie de «Otros», y uno vacío no tienen fila. El valor es el campo de su medida
  (sin la ranura de series, la medida de esa serie; con ella, la primera). Para la categoría
  entera (el clic en el hueco o sobre la barra fuera de un tramo, con el aviso por eje): **sin la
  ranura de series** todos los tramos de una barra son de la misma fila, la capa la encuentra
  (ADR 0205) y se elige esa fila, sin valor. **Con la ranura de series el widget no emite el clic
  de categoría** (`percentBarsPicks` en `component.tsx`). La capa entrega la fila que comparten
  los tramos que declaran una, y con series eso no basta: un tramo sin fila puede sumar varias
  filas o ser «Otros», y la capa no lo distingue de uno en cero. Medido en la segunda revisión del
  contrato: Norte con Web (una fila) y Tienda (dos filas) entregaba la fila de Web; con tope de dos
  series, todas las barras entregaban la de Web aunque «Otros» fuera 50 de 60. Con `from` sobre la
  serie se escribía «Web» sin que nadie tocara Web, que es lo que el ADR 0205 pone como ejemplo de
  lo que no debe pasar. Solo el widget sabe si hay ranura de series, así que el arreglo es suyo y
  la regla de la capa no cambia. Lo prueba «con la ranura de series, tocar la categoría no entrega
  la fila de una serie que nadie tocó» (`component.test.tsx`), con los tres casos medidos; da rojo
  sin el arreglo (comprobado).
- **Mapa de calor:** cada celda lleva la fila que la dibuja (la primera que llega a ese cruce; las
  repetidas no se dibujan). El valor es el campo de la ranura `value`.
- **Dispersión:** cada punto es una fila, también los del grupo «Otros» (ahí se junta el color, no
  las filas). Emite **solo la fila, sin valor**: un punto son dos medidas y ninguna es «lo
  elegido»; mandar el campo de una sería inventar cuál.

Ninguno queda sin elegir: en los cinco la selección cruzada tiene sentido.

Para que las barras pudieran declarar `row`, la capa ahora acepta `{ value, row }` en una pila en
partes (`checkStacks`) y, al cambiar el valor por su parte, conserva el objeto (`value-format.ts`):
antes rechazaba el objeto y dejaba números sueltos. Lo miran «una pila en partes acepta un dato con
su fila» (`declared.test.ts`) y la guarda del ADR 0205 (`pick.test.ts`); las dos dan rojo sin el
arreglo (comprobado).

El recorrido «un clic en un punto cambia la variable de la página» (`composicion.ts`, en
escritorio y teléfono) hace clic en la dona, el mapa de calor, las barras y la dispersión de una
página con tres variables y mira la dirección (`v.canal`, `v.zona`, `v.tienda`). En teléfono los
clics son de ratón sobre un lienzo de 390 px, no toques.

Como pide el ADR 0205 («Lo que no hace»), hasta la tarea 22 la selección desde estos cinco
gráficos es solo con ratón o toque: no hay foco por punto ni tabla alternativa. El gráfico lo dice
en su nombre accesible, no en texto en pantalla: con interacciones en `select`, la figura suma
«Se elige un punto o una categoría con un clic o un toque; con el teclado, todavía no». Es la
misma clave que usa la tarea 14 (`widgets.shared.pickByPointer`, ADR 0192), con el mismo texto;
al juntar main con la tarea 14 (undécima ronda) quedó una sola vez en es.json y en.json, con el
texto de main, que era igual. Lo prueba cada `component.test.tsx`, en es y en en.

## Lo que falta (para la sesión que siga)

Hecho en la segunda ronda: la mezcla con main y `component.tsx` de la dona,
el mapa de calor y las barras al 100 %, con `component.test.tsx` en es y en en, sus textos y
«Otros» en `widgets.shared`.

Hecho en la tercera ronda: la declaración de la etiqueta en la capa (ADR 0204), `component.tsx` del
árbol de rectángulos y de la dispersión, los recorridos (`composicion.spec.ts` y `-telefono`), la
receta en `verificar-mixto` y la tabla de opciones (punto 7).

1. Las capturas en `docs/brand/widgets/composicion/` y `relacion/`.
2. `series.ts` de la tarea 14 repite la regla de `chart-shape` (punto 6): se unifica cuando las dos
   estén en main, no antes.
3. Otro cambio, con la segunda tanda.

Hecho en la cuarta ronda: la declaración del ADR 0204 dejó de ser solo del árbol (`labelShows`,
con el todo de cada módulo) y las barras al 100 % dejaron el parche: su dato es el valor, la capa
dibuja la parte (`shareStack`), la etiqueta dice la parte y el aviso el valor. El modelo del árbol
ya no calcula una parte que nadie dibujaba, y la dona escribe la parte con la misma regla que la
capa (`write.share`).

## Qué se supone, y qué pasa si falla

- **Que el motor de forma entrega una fila por parte.** Si no (una página sin agrupar), la dona y el
  árbol dibujan una parte por fila aunque repitan nombre, las barras suman y el mapa de calor
  cuenta lo repetido. No se pierde ni se corrompe nada: se ve.

## Para las tareas que siguen

- Un widget con gráfico nuevo separa `model.ts` (leer) de `component.tsx` (dibujar) y toma de
  `@mixto/widgets-kit/parts` la lectura de ranuras y el tope.
- **Ideas, no defectos:** la paleta divergente para el mapa de calor (la capa hoy ofrece la
  secuencial); el tamaño del punto de la dispersión por una tercera medida; pintar «Otros» en un
  color neutro del tema en vez del siguiente de la paleta.
