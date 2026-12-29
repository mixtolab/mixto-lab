# 0192. Widgets de series: línea y área, barras y combinado de dos ejes

Fecha: 2026-11-27. Estado: propuesto, sin revisar. Tarea 14 de F2, primera tanda de Series.
Va sobre el PR base otro cambio (ADR 0194), ya en main. No toca rutas sensibles ni agrega migraciones. Cambia
`pnpm-lock.yaml` (tres paquetes nuevos, y la pieza común declara `zod`).

## Qué se hizo

Tres tipos de widget, cada uno en su paquete, que se descubren al instalar (ADR 0166):

| Tipo          | Paquete                       | Ranuras                                                           |
| ------------- | ----------------------------- | ----------------------------------------------------------------- |
| `line-chart`  | `packages/widget-line-chart`  | `axis` (1), `values` (1 a 6), `projection` (0 a 6)                |
| `bar-chart`   | `packages/widget-bar-chart`   | `axis` (1), `values` (1 a 6)                                      |
| `combo-chart` | `packages/widget-combo-chart` | `axis` (1), `bars` (1 a 6), `lines` (1 a 6), `projection` (0 a 6) |

El eje admite `date`, `datetime`, `text` e `integer`. La proyección, las líneas de referencia, las
bandas y las anotaciones son **capacidades** de cada tipo, no tipos aparte (el registro interno,
«Catálogo de widgets de F2»).

## Decisión

### 1. Lo común va a la pieza (`@mixto/widgets-kit/series` y `series-schema`)

Los tres widgets leen el resultado igual y arman la misma clase de opción: cambia qué series van y
de qué tipo. Eso vive en la pieza común, no copiado en tres paquetes (ADR 0184):

- `series.ts` (lo lee el navegador, sin Zod): `seriesOption(result, plan)` arma la opción del
  gráfico desde un `SeriesPlan` (qué ranura es el eje, qué series van, en qué eje de valores, si
  se apilan o rellenan, si van de lado y qué marcas llevan). También `partsOf`, `readNames`,
  `readMarks` y los topes.
- `series-schema.ts` (solo la definición, con Zod): `MARK_OPTIONS`, `NAMES`, `FORM_FIELDS`,
  `AXIS_SLOT`, `measuresSlot`, `SERIES_SIZE` y las etiquetas de las opciones.

Cada widget queda en su plan (`linePlan`, `barPlan`, `comboPlan`) y su componente.

### 2. Cómo va el eje

- **`date`**: eje de categorías con la forma `date` del ADR 0164. La capa escribe cada fecha como
  viene, sin pasarla por una zona.
- **`datetime`**: eje de tiempo. Cada punto va en milisegundos (`Date.parse` del texto ISO): la
  capa no admite un texto que se pueda leer de dos maneras (`time-axis.ts`), y las marcas del eje
  las pone la capa en la zona del espacio (ADR 0169 y 0187).
- **`text` e `integer`**: categorías, como vienen. Un año (`2026`) no se escribe «2.026».
- **Una fila sin valor en el eje** va como «sin dato» (`-`, que la capa escribe con la razón
  `missing`). No se pierde.
- **El orden** es el de las filas: lo decide la forma (`sort`), no el widget.

### 3. Los números

- El eje de valores toma la forma de la primera columna de su ranura, con lo que la persona fije
  (`format`, `decimals`). Se abrevia como la cifra de un indicador (`writers.value`): con `auto`,
  desde un millón; y abreviado, sin los decimales de la columna salvo que la persona los fije.
- El aviso de cada serie va con la forma de su columna, entera, sin abreviar.
- En el combinado cada eje tiene su forma (`leftFormat`…, `rightFormat`…).

### 4. La proyección

Una columna de `projection` continúa la de `values` (o `lines`) que ocupa su mismo lugar. Es la
receta del ADR 0194: dos series con el mismo nombre, la real y la proyectada con `projected: true`,
que empieza en el último punto real para que el trazo no se corte. Un valor sin pareja va sin
proyección. Como el punteado no se lee sin ver el trazo, el widget lo dice con texto sobre el
gráfico («Punteada: proyección.»).

### 5. Las marcas

Cuatro listas en las opciones, de hasta seis cada una (`MAX_MARKS`):

| Opción        | Qué es                                                                                             | Cómo se dibuja                                            |
| ------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `references`  | Línea de referencia: un valor escrito o el promedio, la mediana, el mínimo o el máximo de la serie | `markLine` sobre la primera serie del eje de la izquierda |
| `valueBands`  | Banda sobre los valores (`from`, `to`)                                                             | `markArea` con `yAxis` (o `xAxis` de lado)                |
| `periodBands` | Banda sobre el eje (`from`, `to`, como vienen en el resultado)                                     | `markArea` con el valor del eje de su fila                |
| `annotations` | Un texto sobre el punto de una serie (`at`, `series` por lugar)                                    | `markPoint` con `coord`                                   |

**En una pila** (el área apilada, las barras apiladas), la anotación va donde termina el tramo de
su serie, no a la altura de su valor: la suma que arma la librería (`samesign`, cada valor sobre la
serie anterior de su pila cuyo total tiene su signo). Lo mismo decide si el eje se abrevia: lo que
alcanza la pila, no una serie sola. Y las proyecciones de una pila se apilan entre ellas, en una
pila aparte (`<pila>:projection`): sobre la real, el último punto se contaba dos veces.

Una banda o una anotación que nombra un valor del eje que el resultado no trae **no se dibuja**:
no se inventa dónde iría. Las marcas nunca van sobre la proyección. El estilo y la etiqueta los pone
la capa (ADR 0194, punto 4).

### 6. Opciones y su valor de fábrica

| Opción                           | De fábrica     | Por qué                                                                 |
| -------------------------------- | -------------- | ----------------------------------------------------------------------- |
| `area` (línea)                   | `none`         | La línea sola es la de Tinta; el área se pide (`filled`, `stacked`).    |
| `stacked` (barras, combinado)    | `false`        | Agrupadas se comparan entre sí; apiladas, solo el total.                |
| `horizontal` (barras)            | `false`        | De lado es para un ranking con nombres largos: se pide.                 |
| `names`, `barNames`, `lineNames` | `[]`           | Vacío es el nombre de la columna, como en la fila de indicadores.       |
| `showLegend`                     | `true`         | Con una sola serie la leyenda no se pone igual: el título ya la nombra. |
| `format`, `decimals`             | `auto`, `null` | Los de la columna (ADR 0038).                                           |
| `abbreviate`                     | `auto`         | Desde un millón, como los indicadores.                                  |
| Las cuatro listas de marcas      | `[]`           | Ninguna marca es de fábrica.                                            |

### 7. La comparación de período: lo que necesitan estos widgets (para otro cambio)

Hoy no llega: `WidgetData` no tiene dónde llevarla (ADR 0183, punto 9), y cambiarlo es del contrato
de widget y de `page-data.ts`, que entran en otro cambio después de la tarea 17 (decisión del
orquestador, 27-nov-2026). Los tres tipos declaran `compare: false` en su versión 1. Lo que van a
necesitar:

- **Qué reciben.** Junto a `main`, por cada fila de `main` y cada columna de `values`, `bars` o
  `lines`: el valor de comparación y la variación (`ComparedRow` de `@mixto/query`: `comparedWith`
  y `values[]` con `comparison` y `variation`). También las filas que solo están en el período de
  comparación (`comparisonOnly`), con la fecha actual con que se emparejan.
- **Cómo lo dibujan.** Cada serie suma una serie de comparación, con el nombre
  «<serie> (comparación)» desde las claves de idioma y una declaración nueva de la capa
  (`series[i].compared: true`) que la pinta como dice Tinta: `chartAxisLabel`, 1,5 px, continua.
  En las barras, una barra apagada al lado. El aviso de cada punto suma la variación con
  `writers.change`. Un punto de `comparisonOnly` va en la categoría de su fecha actual, con la serie
  actual vacía ahí.
- **Cómo entra.** La versión 2 de cada tipo con `compare: true` y su conversión
  (`upgrades[1]`, sin cambiar las opciones). `seriesOption` suma la serie de comparación; los planes
  de cada widget no cambian.

### 8. El clic en un punto o en una categoría (ADR 0205), en la versión 1

Los tres tipos declaran `select` en su versión 1 con `SELECT_EVENT_DECLARATION` (ADR 0195, punto
7): el clic entró a la capa antes que estos tipos a main, así que no necesitan una versión 2 solo
para sumarlo. Las copias congeladas de la versión 1 lo llevan.

- **Cada dato lleva su fila** (`{ value, row }`; en un eje de tiempo `{ value: [instante, cifra],
  row }`), también los de la proyección y los que no tienen valor. La fila es su lugar en
  `data.main.rows`: en un eje de tiempo una fila sin instante no se dibuja, y el lugar del punto ya
  no es la fila. Cada categoría tiene una sola fila (una por valor del eje), así que la categoría
  entera también se elige.
- **El `value` del evento.** Sobre un punto, el campo de su serie (`seriesFields`, en el orden de
  la opción): el nombre de la columna que dibuja, como los indicadores. Una proyección dice el de
  la serie que continúa: la persona ve una sola serie con su tramo punteado, y lo que elige es esa
  medida. Sobre una categoría (`series: null`), ninguno: solo la fila (ADR 0205, punto 3).
- **Solo con interacciones.** `seriesPick` devuelve `undefined` si el documento no le da
  interacciones a `select`, y entonces la capa no escucha. Una serie que no está en la lista no
  elige nada: no se escribe un campo que no se sabe.
- **El nombre del gráfico lo dice.** Con interacciones, la figura suma «Se elige un punto o una
  categoría con un clic o un toque; con el teclado, todavía no» (`widgets.shared.pickByPointer`).
  El teclado y la tabla son de la tarea 22; la marca del elegido queda pendiente (ADR 0205,
  «Lo que no hace»).

## Qué se supone, y qué pasa si falla

- **Un punto del gráfico es un número de la librería.** `toNumber` pasa el valor a doble: un valor
  por encima de 2^53 se dibuja y se escribe en el aviso redondeado a ese doble. La cifra exacta es
  la de la tabla (la alternativa en tabla es de la tarea 22). No se pierde ni se guarda nada.
- **La librería reparte la paleta por nombre de serie.** La leyenda HTML (`ChartLegend`) pinta por
  el lugar de cada nombre. Si dos series se llaman igual, la librería les da un color y la leyenda
  dos. Lo dice el ADR 0194; aquí solo se repite el nombre si la persona lo escribe igual.

## Topes

No hay colas, listas ni cachés en memoria nuevas. Las listas de la opción tienen tope en el
esquema y en la lectura (seis series, seis marcas por lista, 40 letras por nombre de marca y 60
por nombre de serie); al pasarlo, el esquema rechaza y la lectura deja las primeras. No hay
esperas nuevas.

## Cómo se comprueba

- `packages/widgets-kit/src/series.test.ts`: el eje (fecha, instante, categoría, sin dato), la
  proyección, dos ejes, de lado, el abreviado y las marcas; cada opción armada pasa
  `checkChartOption` de la capa. Y la lectura de las marcas contra el esquema.
- Por widget: `widget.test.ts` (la suite del contrato), `options.test.ts` (la lectura contra el
  esquema) y `component.test.tsx` (en es y en en, con los textos reales).
- Las reglas del código de un widget las mira `packages/widgets-kit/src/rules.test.ts`.
- `apps/web/e2e/series.spec.ts` y `series-telefono.spec.ts`: la página con los tres widgets, con
  datos que llegan por la ruta de datos de verdad, en es y en en, en claro y en oscuro; sacan las
  capturas de `docs/brand/widgets/series/`.
- `apps/web/e2e/series-clic.spec.ts` (ratón) y `series-clic-telefono.spec.ts` (toques): en las
  barras, la línea y el combinado, un punto escribe la variable de su celda y la medida de su
  serie, y una categoría solo la de su celda; elegir otra vez la región la quita. Es la prueba del
  paso por React (`WidgetChart` le pasa `onPick` a `ChartCanvas`) que el ADR 0205 dejó para aquí.
  Las barras y las categorías se ubican leyendo los píxeles del lienzo.
- `series.test.ts`, «el clic en un widget de series»: la fila en un eje de tiempo con una fila sin
  instante, el campo de cada serie (la proyección, el de la suya) y lo que emite cada clic.

## Para las tareas que siguen

- **La segunda tanda (cascada y calendario de calor)** va en el PR que cierra otro cambio. La cascada
  usa `spacer` (ADR 0194). El calendario pide registrar el sistema de coordenadas de calendario en
  la capa, con su tema y los nombres de mes y de día desde la función de formato con la zona y el
  primer día de semana del espacio (habilitado por el orquestador, 27-nov-2026).
- **Desglose por una dimensión** (una serie por cada región, en vez de una por columna): no lo pide
  el plan. Es una ranura `split` y armar las series desde las filas en `seriesOption`.
- **Etiqueta al final de cada línea en vez de leyenda** (Tinta, «Gráfico de series»): pide que la
  capa dibuje `endLabel` con su estilo; hoy va la leyenda arriba.
- **Elegir una banda o una anotación con un control** (y no escribiendo el valor del eje) es del
  editor (tarea 21).
