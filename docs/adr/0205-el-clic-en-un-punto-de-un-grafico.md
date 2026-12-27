# 0205. El clic en un punto de un gráfico

Fecha: 2026-11-29. Estado: aceptada. Toca la capa de gráficos (`packages/charts`, ADR 0142 y 0194)
y su pieza de React (`packages/widgets-kit/src/chart.tsx`).

## Qué faltaba

La selección cruzada desde un gráfico (ADR 0195, «Para las tareas que siguen», punto 6) necesita
que el widget emita `select` con `row`: el índice de una fila de `data.main.rows` (ADR 0195, punto
1). La capa no entregaba ningún clic, y el widget no puede escucharlo solo: no ve la librería (ADR
0142). Va antes que los widgets de series de la tarea 14, para que declaren su evento en la versión
1 y no necesiten una versión 2 solo para sumarlo, como les pasó a los indicadores.

## Decisión

### 1. El dato dice su fila

Un punto se puede elegir si la opción le declara su fila: `row`, en el dato (`{ value: 6, row: 3 }`,
también `{ value: [instante, cifra], row }`, un nodo, un flujo o un hijo de un árbol). La capa no
sabe de filas ni de resultados: devuelve la que el widget escribió. Un punto sin `row` no se elige.

`checkChartOption` rechaza un `row` fuera de un dato de una serie (`series[i].data`, `nodes`,
`links`, `edges` y sus `children`) o que no sea un entero desde cero. Dentro de `dataset.source` no
se mira: ahí las claves son los nombres de las columnas que trae el dato, y una columna puede
llamarse «row». Esos puntos no se eligen (la capa solo lee `series[i].data`, y hoy ni registra el
conjunto de datos de la librería).

La fila tiene que llegar a la librería: ninguna etapa de la capa que reescriba `data` la puede
perder. Lo mira la prueba de guarda «la opción que se dibuja conserva la fila de cada dato, en cada
muestra y variante» (`pick.test.ts`), que recorre `FIXTURES` y `VARIANTS`.

**Por qué en el dato y no por su lugar.** El lugar de un punto en la serie no es la fila: los
widgets de series dejan fuera, en un eje de tiempo, las filas sin instante; una proyección es otra
serie con los mismos puntos; y en un árbol o un sankey la librería numera los nodos a su manera. La
fila escrita en el dato vale igual para todos los tipos.

### 2. Lo que entrega

```ts
interface ChartPick {
  readonly row: number; // la fila declarada en el dato
  readonly series: number | null; // su lugar en option.series; null = una categoría entera
}
```

`ChartSettings.onPick` lo recibe en la capa, y `onPick` de `WidgetChart` y `ChartCanvas` en la pieza
de React. Nada de la librería sale: ni sus parámetros de evento ni su instancia.

- **Un clic sobre un punto** entrega su fila y el lugar de su serie en la opción que armó el widget.
  El widget sabe qué columna dibuja cada serie, y con eso arma el `value` del evento (el nombre del
  campo, como los indicadores, ADR 0195, punto 7). Un clic sobre un punto sin fila no entrega nada,
  ni su categoría.
- **Un clic en un gráfico con aviso por eje** (`tooltip.trigger: "axis"`) que no cae sobre un punto
  elige lo que el aviso está mostrando: la categoría bajo el cursor, que la librería ya ubicó al
  moverlo. En el teléfono el toque mueve el cursor antes del clic, así que vale igual. Sin esto, en
  una línea solo se podría tocar un símbolo de pocos píxeles, y la librería los esconde cuando hay
  muchos puntos.
- **La fila de una categoría** es la que comparten los puntos del aviso que tienen fila; va con
  `series: null`. Los puntos sin fila (un tramo de «Otros») no cuentan. **Si traen filas distintas
  no se elige nada**: con una fila por categoría y serie (las barras al 100 % con la ranura de
  series) la categoría no es una fila, y entregar la de una serie escribiría con `from` la
  celda de una serie que nadie eligió. Esa regla es de la capa, no de cada widget. Tampoco tiene
  fila un tramo que suma varias filas: el widget no se la declara.
- **El aviso se abre al mover el cursor y al hacer clic** (`TOOLTIP_TRIGGER`, `"mousemove|click"`):
  la capa lo fija y rechaza `triggerOn` en la opción. Así la categoría es la del lugar del clic
  aunque el cursor no se haya movido después de un cambio de datos. Con `"mousemove"` solo, ese
  clic elegía la categoría de antes.
- **Sin `onPick`** la capa no escucha clics: ni en `createChart` ni en `ChartCanvas`. Mientras
  tiene uno, `ChartCanvas` le entrega el clic a lo último que recibió (`canvasSettings`); si el
  widget gana o pierde su `onPick` (cambian sus interacciones), el gráfico se arma de nuevo.
- **Después de un cambio de datos** la fila es la de los datos nuevos: el aviso por eje se lee de la
  opción que se está dibujando.
- Las marcas (`markLine`, `markArea`, `markPoint`) y la base de una cascada (`spacer`) no responden
  al cursor (ADR 0194), así que tampoco se eligen.

### 3. Cómo lo usa un widget

```tsx
const selection = pointSelection(props.interactions); // ADR 0195, punto 7
<WidgetChart
  option={option} // cada dato con su `row`
  onPick={
    selection
      ? (pick) =>
          pick.series === null
            ? selection.pick(pick.row) // una categoría: solo la fila, sin `value`
            : selection.pick(pick.row, fieldOf(pick.series))
      : undefined
  }
  …
/>;
```

**Qué `value` va con `series: null`: ninguno.** Se eligió una categoría, no una medida, así que el
evento lleva solo `row`; `pointSelection.pick` acepta el valor como opcional y entonces no lo manda
(ni vacío). El visor ya trata un `value` que no viene como nada que escribir desde el valor (ADR
0195, punto 2): `set_variable` con `from` sigue leyendo la celda de la fila.

El tipo declara `select` en sus eventos con `SELECT_EVENT_DECLARATION`, como los indicadores. Sin
interacciones para `select`, el widget no pasa `onPick`.

## Qué se supone, y qué pasa si falla

- **La librería devuelve el dato tal como llegó** en el clic sobre un punto (`params.data`, de su
  interfaz pública). Un aviso por eje nombra cada punto por su lugar en la serie, y el dato se lee
  de la opción que se está dibujando, la del widget. Si algo de eso cambia, `pick.test.ts` da rojo y
  en pantalla el clic no elige nada; no se escribe una fila equivocada.
- **Una pieza interna de la librería (echarts 6.1.0):** la forma con que avisa qué puntos muestra un
  aviso por eje (`dataByCoordSys[].dataByAxis[].seriesDataIndices`, en el evento `showTip`). La
  prueba «elige la categoría bajo el cursor» la mira; si cambia, da rojo ahí. En pantalla solo se
  perdería el clic por categoría, no el clic sobre un punto.
- **La leyenda dibujada en Node.** Con la superficie SVG de las pruebas (`ssr: true`) la librería le
  pone a la leyenda el dato de su serie, y un clic ahí sale como un clic en un punto. En el
  navegador no pasa. Por eso la guarda de `componentType` se prueba sobre `pointPick`, no tocando
  el dibujo.
- **Un clic sobre un punto no elige además su categoría.** La superficie avisa del clic antes que
  la librería diga si cayó sobre un punto, así que la categoría espera a que termine el clic (una
  microtarea, sin plazos) y un punto la reemplaza. Lo mira «sobre un punto entrega el punto, una
  sola vez», que con la categoría entregada al instante da rojo.

## Topes

No hay colas ni cachés nuevas. La capa recuerda solo los puntos del aviso abierto (a lo más uno por
serie), y los suelta al cerrarse. La categoría de un clic espera solo hasta que el clic termina.

## Cómo se comprueba

- `packages/charts/src/pick.test.ts`: se toca el dibujo como lo toca una persona (el cursor llega,
  aprieta y suelta). Barras, dos series, torta (cada porción con su fila), árbol de rectángulos,
  línea con aviso por eje (con categorías, en un eje de tiempo y acercada), un cambio de datos, un
  clic fuera de la grilla, la fila compartida y las filas distintas, el gráfico soltado antes de
  terminar el clic, un punto sin fila, sin oyente, dónde puede ir `row`, `triggerOn`, y la guarda
  de que la fila llega a la librería. Los casos que miran que no se elija nada tocan también un
  punto que sí se elige. Cada pieza del clic se rompió a propósito una por una, y cada rotura da
  rojo (la revisión del 29-nov nombró nueve que quedaban en verde).
- `packages/widgets-kit/src/chart.test.tsx`: el clic llega a lo último que recibió el gráfico, y
  sin `onPick` la capa no escucha. `control.test.ts`: `pick` sin valor manda solo la fila.
- El paso por React (`WidgetChart` le pasa `onPick` a `ChartCanvas`) no tiene prueba aquí: no hay
  entorno de DOM. Lo cubre el recorrido de la tarea 14, que tiene que hacer clic en un punto y en
  una categoría, en escritorio y en teléfono, y mirar que el evento llegó.

## Lo que no hace

- **No se elige con el teclado: queda para la tarea 22**, que pide todo operable con teclado
  y una alternativa en tabla para cada gráfico (el registro interno). La capa no tiene foco por
  punto: dibuja en un lienzo, y su resumen para lector de pantalla es un texto. Las dos salidas usan
  este mismo contrato: un recorrido por los puntos dentro de la capa llamaría al mismo `onPick`, y
  una tabla fuera del lienzo llamaría a `selection.pick(row, value)`. Hasta entonces la selección
  desde un gráfico es solo con ratón o toque, y el widget lo dice.
- **No se marca el punto elegido.** Un indicador dice con `aria-pressed` y con el subrayado si está
  elegido; un gráfico todavía no. No toca `ChartPick`, pero para marcar la categoría elegida el
  widget tiene que saber qué columna alimenta cada variable, y `WidgetEventUse.selects` solo trae
  nombres (`packages/widgets/src/view.ts`); `isChosen` solo sabe de variables de campo. Va a pedir
  un cambio del ADR 0195 en `view.ts`, que es ruta sensible.
- **Un grupo y una hoja de un árbol no se distinguen** (lo mismo un nodo y un flujo de un sankey):
  si los dos llevan `row`, el clic en el encabezado del grupo sale igual que el de una hoja. Hoy
  alcanza con no declararle fila al grupo, que entonces no se elige. Si se quiere elegir un grupo,
  `ChartPick` suma un campo; es sumar, no cambiar.
- **Clics que se pierden o hacen dos cosas** (medidos en la revisión del 29-nov):
  - Un clic en un nombre de la leyenda de la librería que cae sobre la grilla apaga la serie y
    además entrega una categoría. Los widgets usan `ChartLegend` (HTML), así que hoy no pasa.
  - Un punto sin fila en un gráfico con aviso por eje no entrega nada, y dos píxeles al lado sí se
    entrega la categoría. Con `triggerLineEvent: true` todo el relleno de un área queda sordo.
  - Un toque de 300 ms o más no elige nada: la superficie solo arma el clic de un toque corto. Sirve
    para apretar y leer el aviso sin elegir.
  - Un doble clic son dos clics: el visor elige y quita (ADR 0195, punto 2), como en un indicador.
  - Si el gráfico se suelta antes de terminar el clic, la categoría no se entrega.
- **El cursor de mano** lo pone la librería sobre cada punto, se pueda elegir o no. No se tocó: va
  con el rediseño.

## Para las tareas que siguen

- Los widgets de series (tarea 14) escriben `row` en cada dato y en el de su proyección, declaran
  `select` en la versión 1 y pasan `onPick` solo si hay interacciones.
- Un árbol de rectángulos que se elige apaga `nodeClick`: si no, el clic además acerca el nodo.
- **Las barras al 100 %**: una pila en partes acepta `{ value, row }` (`checkStacks`) y, al
  cambiar el valor por su parte, conserva el objeto y su fila (hecho en otro cambio). La prueba de guarda
  de aquí da rojo si una muestra o variante de la capa con `row` lo pierde.
