# 0194. Gráficos dentro de un widget: el tema llega por la pieza común y la capa suma marcas y cinco módulos

Fecha: 2026-11-27. Estado: aceptada, revisada. PR base de las tareas 14 y 15 de F2,
pedido por el orquestador el 27-nov-2026. No toca rutas sensibles: cambia `packages/charts/src/`,
`packages/widgets-kit/src/`, cuatro archivos de `apps/web/src/` (los del tema de gráficos),
`apps/web/package.json` y `pnpm-lock.yaml`. Sin migraciones. El contrato de widget
(`WidgetViewProps`) no cambia.

## Qué faltaba

Los widgets con ejes (tareas 13 a 18) dibujan con la capa de gráficos (ADR 0142). Dos cosas lo
impedían:

1. **El tema no le llegaba a un widget.** `createChart` pide el tema activo. El contrato de widget
   no lo trae, y el contexto que lo entrega, la regla del modo y el componente `Chart` vivían en
   `apps/web`, que nadie importa. El ADR 0173 lo había dejado abierto.
2. **La capa no alcanzaba.** Una opción no puede escribir estilo, y la proyección punteada, la base
   de una cascada y una banda sin relleno solo se dicen con estilo en la librería. Tampoco estaban
   registradas las marcas sobre una serie ni los módulos que piden las dos tareas.

## Decisión

### 1. El tema llega por contexto, desde la pieza común

Es el mecanismo del ADR 0142 (punto 8), sin duplicar nada. Pasan a `@mixto/widgets-kit`:

| Entrada                           | Qué trae                                                                |
| --------------------------------- | ----------------------------------------------------------------------- |
| `@mixto/widgets-kit/chart-tokens` | `ChartTokens` (el contexto) y `ChartThemeProvider`. Solo importa React. |
| `@mixto/widgets-kit/chart-theme`  | `useChartTheme`, `effectiveMode` y `DARK_QUERY` (la regla del modo).    |
| `@mixto/widgets-kit/chart`        | `ChartCanvas`, `useChartValues`, `chartLanguage` y `WidgetChart`.       |
| `@mixto/widgets-kit/legend`       | `ChartLegend`, `PALETTE_FILLS` y `paletteFill`.                         |

La app los importa de ahí: el armazón del espacio (`w/[slug]/layout.tsx`) monta
`ChartThemeProvider`, y `components/charts/chart.tsx` y `chart-format.tsx` usan `ChartCanvas` y
`useChartValues`. Se borran `components/charts/chart-theme-provider.tsx`,
`components/charts/chart-theme.tsx` y `lib/chart-mode.ts`. `apps/web` declara
`@mixto/widgets-kit`, y la pieza declara `@mixto/charts`.

**Por qué tres entradas y no una.** El armazón está en la carga inicial de todas las pantallas
(ADR 0166): `chart-tokens` solo trae el contexto, así que ninguna pantalla carga la capa ni lo que
arma el tema si no dibuja un gráfico.

**Por qué no leer las variables `--mx-*` ya compiladas.** No tocaba la app, pero ataba un paquete a
los nombres y las unidades del CSS que escribe `apps/web/src/lib/theme-css.ts`, y pedía vigilar la
etiqueta del tema para enterarse de un cambio. El contexto ya avisa.

**La regla del modo sigue comparada con la hoja del tema.** `apps/web/src/lib/chart-mode.test.ts`
compara `effectiveMode` (ahora en la pieza) con los selectores de `themeCss` (en la app).

### 2. `WidgetChart`: el gráfico de un widget

```tsx
<WidgetChart option={option} label={t("label")} locale={props.locale} format={props.format} />;
```

- **Sin título a la vista**: el de la celda lo pone el visor. `label` es el nombre accesible de la
  figura.
- **Llena la celda y no le pide alto** (regla de diseño 7 del ADR 0173): la figura es
  `relative min-h-32 min-w-0 flex-1` y el dibujo va en una caja `absolute inset-0`. El alto mínimo
  son 32 unidades de espacio del tema.
- **Los valores salen de `props.format`**, no del contexto de la app: `useChartValues` arma el
  formateador con el idioma, la zona, la moneda y el primer día de la semana del espacio.
- **El idioma de lo que la capa escribe** es el de la pantalla (`props.locale`). La capa sabe `es`
  y `en`; otro idioma se dibuja en `es`.

`ChartLegend` es la leyenda en HTML: cada nombre entero (`PART_NAME`) con la muestra de su color.
Los rellenos van por índice en el orden de la paleta categórica y vuelven a empezar al acabarse,
como la capa; `legend.test.tsx` los compara con `CHART_CATEGORICAL_TOKENS`. Es fija: no enciende ni
apaga series.

### 3. Lo que una opción declara y la capa dibuja

Una opción sigue sin poder escribir estilo. Dice **qué es**, con un sí o un no, y
`packages/charts/src/declared.ts` pone el cómo. Lo que dice la etiqueta de una marca (el valor, la
parte o el nombre) y la pila dibujada en partes son del ADR 0204:

| Declaración                        | Dónde vale                             | Qué dibuja la capa                                                                                          |
| ---------------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `series[i].projected: true`        | Una línea                              | Trazo punteado. Con el mismo `name` que la serie que continúa, lleva su color.                              |
| `series[i].spacer: true`           | Barras apiladas (`stack`) y sin `name` | No se pinta, no responde al cursor y no sale en el aviso, la leyenda ni el resumen para lector de pantalla. |
| `series[i].markArea.filled: false` | La banda de una serie                  | La banda no se rellena y deja solo su nombre.                                                               |

`checkChartOption` rechaza una declaración fuera de su lugar o que no sea un sí o un no (salvo
`labelShows`, que es una de tres, ADR 0204).

**La base de una cascada no se nombra.** El resumen para lector de pantalla lo arma la librería
recorriendo todas las series. Mientras lo arma, el modelo recorre solo las que se nombran
(`spoken-values.ts`), y después vuelve a verlas todas.

### 4. Las marcas sobre una serie

Se registran `markLine`, `markArea` y `markPoint`. Van con la forma de la librería, sin estilo:

- **Líneas de referencia** (`markLine`): un valor fijo (`{ yAxis: 7 }`, `{ xAxis: "Tres" }`) o un
  cálculo (`{ type: "average" }`, `"median"`, `"min"`, `"max"`).
- **Bandas y áreas de referencia** (`markArea`): dos esquinas, con `xAxis`, `yAxis` o `coord`.
- **Anotaciones** (`markPoint`): un punto con `coord` o un cálculo.

El estilo sale del tema: son apoyo y no dato, así que van en los colores de los ejes. La etiqueta
la escribe la capa: el nombre que la opción le dio a la marca y, si sale de un valor, ese valor con
la forma del eje que cruza o con la de la serie. Una banda dice solo su nombre.

Una línea se dibuja en su valor exacto: la librería la ubica redondeada a dos decimales
(`precision: 2` de fábrica), y con una tasa (un promedio de 1,533 %) caía en la marca de 2 % o fuera
del eje. La capa le pone `precision: 20` a cada `markLine`; la opción no puede traer `precision`.
El texto lo escribe la capa, según de dónde sale el valor. Eso no se adivina por el número: el
widget sabe si la línea la puso la persona (un valor a mano) o sale de una cuenta suya (un
promedio), y lo declara en cada valor fijo de una línea o de una anotación con
`valueIs: "entered"` o `valueIs: "computed"`. `checkChartOption` rechaza un valor fijo (`xAxis`,
`yAxis`) sin la declaración, la declaración en otro lugar o con otro valor, y la declaración en una
marca que calcula la librería (`type: "average"`), que siempre es una cuenta. Lo puesto a mano se
escribe como la persona lo puso, en el formato de la columna; lo calculado, redondeado como el
puntero, a dos decimales más que las marcas del eje. La declaración no llega a la librería
(`declared.ts`). La dispersión la pone por su opción de línea: `value` es a mano; `average` y
`median`, cuenta. Los widgets de series (línea y área, barras, combinado; `seriesOption` en
`widgets-kit`) la ponen igual: una línea de referencia `kind: "value"` la escribió la persona en las
opciones y es `entered`; las de cálculo (`average`, `median`, `min`, `max`) van como `type`, que
calcula la librería, y no declaran nada. La proyección es una serie y no una marca. Las bandas
(`markArea`) solo dicen su nombre, así que no declaran (la declaración ahí se rechaza). Las
anotaciones de esos widgets son puntos en `coord`, sobre el valor de un dato, y su etiqueta dice
solo el nombre: no hay valor fijo que escribir. Era el caso dudoso y se decidió por la regla de
arriba, que es sobre cómo se escribe un valor fijo: `checkChartOption` rechaza también `valueIs` en
un dato de `markLine` o `markPoint` sin `xAxis` ni `yAxis`, porque declararía algo que nadie lee.
La opción guardada de esos widgets no cambia (la declaración sale de `kind` al dibujar), así que
siguen en su versión 1. Lo prueban «las marcas de la línea», «de las barras» y «del combinado»
(`component.test.tsx` de cada widget), que caen sin la declaración, y el caso de `coord` en
«un valor fijo dice si lo puso una persona o sale de una cuenta». Lo prueban «una línea de referencia se dibuja en su valor exacto»
(`exact-values.test.ts`), que mira el alto donde se dibuja la línea contra el del valor en el eje,
y «lo que decide cómo se escribe es lo que declara la marca, no el largo del valor», con el mismo
1,234567 escrito entero a mano y como 1,235 calculado; y «un valor fijo dice si lo puso una persona
o sale de una cuenta» (`declared.test.ts`), que cae sin la declaración.

En la novena ronda la capa lo decidía por el largo (hasta seis cifras se escribía entero). Era
adivinar: un valor a mano con siete cifras salía redondeado y una cuenta que diera corta salía como
puesta. Se cambió en la décima ronda. Las marcas no
responden al cursor ni abren aviso: lo que dicen va en su etiqueta, que no depende de pasar el
cursor.

### 5. Cinco módulos más

`boxplot`, `radar`, `treemap`, `sankey` y `tree` entran a `CHART_SERIES_TYPES`, cada uno con su
muestra en `testing/fixtures.ts`. Las pruebas del dibujo y de los valores escritos recorren esa
lista, así que cada módulo queda mirado en reposo, resaltado, con el aviso y con el cursor encima.

| Módulo    | Lo que hubo que resolver                                                                                                                                                                                                                                                 |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `boxplot` | La caja va del color del fondo y el borde, del de la serie. Los nombres de fábrica de sus cinco valores van en inglés fijo: la opción los trae en `dimensions` (el de la categoría y los cinco), y sin ellos se rechaza.                                                 |
| `radar`   | Va sin símbolos salvo que la opción pida una figura con relleno; la etapa de `series-colors.ts` le conserva el color al resaltar (también a los símbolos). La etiqueta de cada valor va sobre su símbolo y se escribe con la forma de la serie; sin símbolo, se rechaza. |
| `treemap` | La etiqueta es el nombre y el valor, con la forma de la serie. Borde y separación, del fondo. El nombre de un grupo va sobre su marco, que crece con la letra del tema. La opción puede apagar `breadcrumb`, `roam` y `nodeClick`.                                       |
| `sankey`  | La librería pinta cada nodo con una mezcla de colores de la paleta según su valor. Ahora cada nodo toma un color de la paleta por su orden. Cada flujo lleva el color del nodo del que sale.                                                                             |
| `tree`    | La etiqueta es el nombre y, si lo tiene, el valor. La librería no abre el aviso de un nodo por índice: la prueba lo abre con el cursor.                                                                                                                                  |

Tres cambios más que salieron de ahí:

- **La etiqueta sobre un color de dato lleva su propio fondo.** La de una celda del mapa de calor y
  la de un rectángulo del árbol van sobre una caja del color del fondo de la página. Se leen sobre
  cualquier color de la paleta y en los dos extremos de la escala, en claro y en oscuro. Cambia
  cómo se ve la etiqueta del mapa de calor que ya estaba.
- **Sin movimiento, ninguna serie se anima.** El árbol de rectángulos trae la animación encendida
  en la serie, y eso le ganaba a lo que dijera la opción entera.
- **El resaltado de un radar conserva su color**, con una etapa como la de las líneas.

## Qué se supone, y qué pasa si falla

- **La librería reparte la paleta por nombre de serie.** Por eso una proyección con el mismo `name`
  lleva el color de su serie. Lo comprueba `declared.test.ts` («va punteada y con el color de la
  serie que continúa»). Si una versión nueva lo cambia, la prueba da rojo; en pantalla la
  proyección saldría de otro color, sin perder datos.
- **Cinco piezas internas de la librería (echarts 6.1.0).** La capa toca el reparto de color del
  sankey, el dato crudo de cada figura del radar, `eachSeries` y `getSeriesCount` del modelo
  mientras se arma el resumen, las columnas del aviso de una caja y el orden de las etapas
  (`PRIORITY.VISUAL`). Cada una tiene su prueba sobre el dibujo. Si una cambia al subir de versión,
  da rojo ahí.
- **Un widget fuera de un espacio no tiene tema.** `useChartTheme` lanza
  `useChartTheme needs a ChartThemeProvider`. El visor aísla el error en esa celda (ADR 0166).

## Topes

No hay colas, listas ni cachés nuevas en memoria. `hiding` (`spoken-values.ts`) es un `WeakSet` que
guarda el modelo de un gráfico solo entre las dos etapas del resumen. No hay esperas nuevas: la de
la letra del tema es la del ADR 0142 (3 s).

## Cómo se comprueba

- `packages/charts/src/drawn.test.ts`: todo lo dibujado sale del tema, por módulo y por variante.
- `packages/charts/src/written-values.test.ts`: ninguna cifra dibujada ni dicha sale sin la función
  de formato.
- `packages/charts/src/declared.test.ts`: las declaraciones, las marcas y lo propio de cada módulo.
- `packages/widgets-kit/src/chart.test.tsx` y `legend.test.tsx`.
- `apps/web/src/lib/chart-mode.test.ts`: la regla del modo contra la hoja del tema.

## Cambios de la revisión

La revisión propia (28-nov-2026) arregló seis cosas. Las dos primeras las encontró; las tres
siguientes las vio la tarea 14 en sus capturas; la del radar, el relevo de la revisión.

- **Una figura hueca o de imagen no pasa en lista.** La línea de referencia lleva sus extremos en
  lista, y la revisión de la figura solo miraba texto: `["emptyCircle", "none"]` pasaba y dibujaba
  un relleno blanco fijo. `option.ts` revisa cada figura de la lista y rechaza también la de imagen
  (`image://`, trae sus colores) y la que elige una función. Prueba en `option.test.ts`.
- **La etiqueta del árbol de rectángulos no tapa su rectángulo.** La librería estira la caja de la
  etiqueta a todo el rectángulo, y su fondo lo tapaba entero. Lleva un contorno del color del fondo.
  `drawn.test.ts` mide el contraste de cada etiqueta con lo que tiene detrás y que ningún fondo de
  etiqueta tape la marca que nombra.
- **El lienzo toma el fondo de su celda.** Tomaba el de la página, y la celda es una tarjeta
  (`bg-card`): el dibujo se veía como un rectángulo de otro color. Un gráfico se dibuja en lienzo y
  no ve la clase, así que quien pinta el fondo declara la superficie: `CHART_SURFACES` en
  `@mixto/core` (`page` y `card`, cada una con su fondo y su letra), `chartTheme(tokens, modo,
  superficie)`, y `ChartSurfaceProvider` en `@mixto/widgets-kit/chart-tokens`, que la celda
  (`widget-cell.tsx`) pone junto a su clase (`CELL_SURFACE`, `CELL_CLASS`). Sin declarar, la página.
  Pruebas: `widget-cell.test.tsx` (la celda y su clase dicen lo mismo, y el gráfico de adentro
  toma la tarjeta), `chart.test.tsx` y `theme.test.ts`.
- **La capa fija la grilla.** Quedaban los márgenes de fábrica de la librería (15 % a la izquierda,
  65 px arriba, 80 px abajo): un hueco bajo el dibujo. El tema del gráfico (`style.ts`) pone la
  grilla a `ChartTheme.space` del borde, que es la unidad de espacio del tema, con los nombres de
  los ejes dentro (`outerBoundsMode: "same"`). Una opción todavía puede dar su grilla (una
  composición con varias).
- **La etiqueta de una línea de referencia va dentro del dibujo**, sobre el final de la línea
  (`insideEndTop`). La de fábrica va después del final, fuera de la grilla, y el borde del lienzo
  la cortaba («Meta 2…»). `option.ts` rechaza `start` y `end` en la etiqueta de una línea. En una
  línea vertical la etiqueta va a lo largo de la línea.
- **Un radar puede llevar símbolos, y con ellos la etiqueta de cada valor** (relevo de la
  revisión). La capa rechazaba todo símbolo porque la librería aclara su relleno al resaltar, pero
  la etapa de `series-colors.ts` ya lo corrige: con símbolos, nada de lo dibujado sale del tema en
  reposo, con el cursor encima ni resaltado; sin la etapa sí aparecen colores aclarados. Y sin
  símbolo la librería no dibuja ninguna etiqueta de valor, así que los valores de un radar solo se
  leían con el cursor (la fase pide que nada dependa de él). Ahora una opción pide una figura con
  relleno, `value-format.ts` escribe la etiqueta con la forma de la serie, y `option.ts` rechaza
  una etiqueta sin símbolo (`series[i].label`), que antes no salía sin aviso. Pruebas:
  `declared.test.ts` y la variante «un radar con sus valores» de `drawn.test.ts`, en rojo sin el
  arreglo.
- `fit.test.ts` mide las cajas de lo dibujado, texto incluido: el dibujo llega a dos unidades del
  borde y ningún texto se sale (7 de sus 9 casos en rojo sin el arreglo).

**Lo que queda:** un gráfico con la leyenda de la librería (`legend`) y sin grilla propia dibuja la
leyenda sobre el dibujo, porque la grilla ya no deja 65 px arriba. Ningún widget de las tareas 14 y
15 la usa (usan `ChartLegend`), y la muestra de la app da su grilla. Va como menor en el informe de
la revisión, sin parche.

**Control local (28-nov-2026).** Con la grilla nueva, el recorrido de números de los gráficos
(`e2e/graficos-numeros.ts`) ponía el cursor en el centro del lienzo esperando el tercer período,
y caía en el segundo: los rótulos del eje de montos ahora van dentro del lienzo y corren el dibujo
a la derecha. Con los márgenes de fábrica (iguales a los dos lados) el centro del lienzo coincidía
con el del dibujo por casualidad. La grilla está bien; lo que suponía la prueba, no. El recorrido
anota dónde se pinta cada texto (`graficos-textos.ts`) y pone el cursor sobre el rótulo del
período que lee, así no depende de los márgenes. Tres pruebas de la revisión pasan también con
main y son guardas a propósito (que los rechazos nuevos no rechacen de más): van declaradas en el
bloque `compuerta` del PR.

## Para las tareas que siguen

- **Un widget con gráfico** declara `@mixto/widgets-kit` y arma un `ChartOption` con `useMemo`. Lo
  dibuja con `WidgetChart`. No importa `@mixto/charts` salvo sus tipos, ni la librería.
- **La leyenda**, con `ChartLegend` y los nombres en el orden de las series. Si el widget usa la
  leyenda de la librería, no pone las dos.
- **Una proyección** son dos series con el mismo `name`: la real, y la proyectada con
  `projected: true`, que empieza en el último punto real para que el trazo no se corte.
- **Una cascada** son dos series de barras con el mismo `stack`: la base, sin nombre y con
  `spacer: true`, y la que se ve.
- **Los cuadrantes de una dispersión**: dos `markLine` (`xAxis` y `yAxis`, o `type: "average"`) y
  un `markArea` con `filled: false` y `label.position` por cuadrante.
- **Un diagrama de caja** trae en `dimensions` los seis nombres, de las claves de idioma del widget.
  Los atípicos van como una serie `scatter` aparte.
- **Si falta un módulo o una declaración**, se suma aquí (`lib.ts`, `option.ts`, `style.ts`,
  `declared.ts`) con su muestra y su caso, no en el widget.
- **Ideas, no defectos:**
  - La pantalla de muestra (`settings/appearance/charts`) no muestra los módulos nuevos.
  - `ChartLegend` no enciende ni apaga series. Si hace falta, es un estado del widget que arma la
    opción sin la serie apagada.
  - La paleta divergente sigue sin uso en `chartStyle` (ADR 0142).
