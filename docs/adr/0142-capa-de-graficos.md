# 0142. La capa de gráficos: única puerta a ECharts, con el estilo del tema activo

Fecha: 2026-11-25. Estado: aceptada, revisada (frontera F2-1). Tarea 2 de F2 (N3). No toca rutas sensibles.

## Decisión

1. **Dónde vive:** en un paquete propio, `packages/charts` (`@mixto/charts`). Depende de `core` y de
   `echarts` 6.1.0, la versión que ya estaba en el lockfile. No conoce la app ni React, así que la
   pueden usar la app y los widgets. En `core` no cabe (habría que meterle la librería) y en la app
   tampoco (nadie la importa).
2. **Única puerta.** `pnpm lint` (`scripts/check-deps.mjs`, regla 7) rechaza que otro paquete
   importe o declare `echarts`, `zrender` o una extensión suya. `apps/chart-gallery` queda fuera.
   La capa no entrega la instancia ni los tipos de la librería: da `createChart(caja, { tema,
   opción, idioma, movimiento })` y un manejo con `setOption`, `setTheme`, `resize` y `dispose`.
3. **El estilo sale solo de `chartTheme(tokens, modo)`** (ADR 0141): paletas, fondo, texto, ejes,
   grilla, aviso y letra con su tamaño. No hubo que sumar tokens. La paleta divergente todavía no la
   usa ningún gráfico. Los `oklch()` se entregan en hexadecimal.
4. **Una opción de gráfico no escribe estilo.** `checkChartOption` rechaza, al crear y al cambiar
   datos, toda clave de color, letra, sombra o estilo (en cualquier nivel, también en un dato), los
   símbolos huecos, el aviso en HTML, las formas de entregar opciones enteras (`baseOption`, `media`,
   `timeline`) y los tipos de serie sin registrar. No se mira donde las claves son nombres que
   trae el dato: las filas de `dataset.source` y los nombres de serie de `legend.selected`. La
   única excepción de estilo es `areaStyle: {}`, que es como se pide rellenar bajo una línea. "Tamaño" es el
   de la letra, que es el que guarda el tema; el de un punto o un radio son disposición.
5. **Solo lienzo, y el aviso como texto dibujado** (`richText`). El aviso en HTML y el dibujo
   vectorial escriben atributos `style`, que la política de contenido bloquea (ADR 0058 y 0137). El
   del aviso en HTML se comprobó en el navegador (el recorrido da rojo con él). El del dibujo
   vectorial se vio en su salida; en el navegador lo había mirado la galería.
6. **Resaltado.** La librería aclara por su cuenta el color de lo resaltado. Las marcas con relleno
   piden `inherit` y se destacan con un borde del color del texto. Para el trazo y el área de una
   línea eso no existe: una etapa registrada con `registerVisual` le entrega el color que la propia
   librería le asignó a cada serie.
7. **La letra del aviso se corrige en la librería.** En 6.1.0, `TooltipRichContent.setContent` no
   pasa la letra del tema al texto (sale `sans-serif`, y los espacios del marcador, en 12 px). El
   tema no puede arreglarlo, así que `tooltip-font.ts` envuelve ese método.
8. **Cómo se entera de un cambio, sin recargar.** Los tokens llegan por contexto desde el layout del
   espacio (`ChartThemeProvider`): al pedir la pantalla de nuevo (`router.refresh`, otro espacio)
   llegan los nuevos. El modo se toma de `data-mode` en `<html>` (un `MutationObserver`) y de
   `prefers-color-scheme` (`matchMedia`). La regla del modo está en `chart-mode.ts` y una prueba la
   compara con los selectores de `themeCss`. Si el tema que resulta es el mismo, no se redibuja; si
   cambia, se usa `setTheme`, y una prueba comprueba que queda igual que un gráfico nuevo. El
   gráfico también se redibuja cuando cambia el tamaño de su
   caja, y se arma de nuevo al cambiar de idioma. Con movimiento reducido no se anima.
9. **Pantalla de muestra** (propuesta, el plan no la pedía) en
   `/w/[slug]/settings/appearance/charts`, con el permiso `appearance.edit` y datos inventados.
10. **No se mide con una letra que no cargó** (`fonts.ts`). La librería de dibujo guarda las medidas
    del texto por cada cadena de letra (`ensureFontMeasureInfo`, en `zrender/lib/contain/text.js`) y
    no ofrece borrarlas: una sola medida tomada con la letra de reemplazo dejaba leyendas, ejes y
    aviso mal repartidos hasta recargar, aunque después se redibujara con la letra buena.
    - Antes del primer dibujo y de cada cambio de letra, la capa pide las caras que `document.fonts`
      declara para las familias del tema y las espera. Pide **todas** las de cada familia
      (`face.load()`), no solo las que `document.fonts.load` elegiría para un texto: otro grosor u
      otro tramo de caracteres que llegara después dejaría medidas tomadas sin él. Una letra del
      sistema no declara caras y no se espera.
    - Si hay que dibujar sin una familia, se dibuja con la lista **sin ella** (la genérica
      `sans-serif` si no queda ninguna). Es otra cadena: sus medidas son las de lo que se ve, y la
      cadena del tema queda sin medir.
    - **Si la carga falla**, esa familia queda fuera: una cara con error no vuelve a cargar en el
      documento, así que nunca se mide ni se dibuja con ella. La página siguiente lo intenta de
      nuevo.
    - **Si la carga no termina**, a los 3 s (`FONT_WAIT_MS`) la capa deja de esperar y dibuja sin
      esa familia: ningún gráfico queda sin dibujar. Cada letra tiene un solo plazo; cambiar de
      tema o de modo con la misma letra no lo vuelve a empezar. Si el archivo llega **después**, el
      gráfico se redibuja con él: su cadena nunca se midió, así que las medidas salen bien. Por eso
      nada de esto depende de que algo tarde menos que el plazo: el plazo solo decide cuánto puede
      estar la caja vacía.
    - En un cambio de letra con un gráfico en pantalla, sigue el dibujo anterior mientras se espera
      (también sus colores, hasta 3 s). Datos nuevos se ven al instante.
    - **Con la letra de fábrica** (Outfit, `font-display: optional`, ADR 0144): si su archivo llega
      tarde, Chrome da la cara por cargada pero no la usa en ese documento, tampoco en un lienzo
      (medir con ella da lo mismo que con la de reemplazo). El gráfico se redibuja y queda igual,
      con las medidas de lo que se ve. La página siguiente ya la tiene. El recorrido "la letra de
      fábrica retenida" lo comprueba en el Chromium de Playwright; que otros navegadores hagan lo
      mismo no se miró, y si uno usara la letra tardía en el lienzo, la cadena del tema se mediría
      al redibujar, con ella ya puesta.
    - Reemplaza al redibujo por el aviso `loadingdone` del navegador, que cambiaba las letras sin
      volver a medirlas.
11. **Dar de nuevo los mismos datos no redibuja** (`same-option.ts`). Una pantalla que se pide
    otra vez (elegir un modo lo hace, después de cambiar los colores) vuelve a armar la misma
    opción, y la librería, al recibirla, cerraba el aviso y olvidaba lo elegido en la leyenda.
    `setOption` compara con una copia de lo dibujado; una función nueva cuenta como cambio. Un
    widget con funciones en su opción tiene que dar las mismas mientras los datos no cambien.

## Cómo se comprueba

`drawn.test.ts` dibuja en Node, como dibujo vectorial, un gráfico por cada tipo de serie registrado,
con el tema de fábrica y con uno absurdo, en claro y en oscuro. Mira lo **dibujado** (no el estilo
que arma la capa) en reposo, con cada serie y cada dato resaltados, con el aviso abierto y con el
cursor sobre cada pieza que responde. Todo color, letra y tamaño de letra tiene que ser del tema
activo. Además pasan por lo mismo las variantes de `testing/variants.ts`: interruptores que no
escriben estilo y encienden piezas con colores propios (elegir, fondo de barras, torta sin datos,
botones de la leyenda, marco de la grilla, divisiones menores, etiqueta al final de una línea,
manija del puntero, eje de tiempo). Seis de ellas fugaban y se cerraron con un token. En un gráfico con escala continua se admiten además mezclas de dos pasos seguidos de la
paleta secuencial (el degradado de la escala y su indicador). El tema absurdo no repite colores
entre modos, usa un tamaño lejos del de fábrica (21) y trae dos `oklch()`.

Para que eso se vea en Node la prueba hace dos cosas: dice a la librería que no está en Node y que
tiene una caja (sin eso no arma el aviso), y da un cuadro de animación antes de dibujar (sin eso
**ningún resaltado llega al dibujo** y la prueba pasaba en verde sin mirarlo).

En el navegador, `e2e/graficos*.spec.ts` lee los píxeles del lienzo en escritorio y en teléfono.

Para la letra, `fonts.test.ts` usa caras y reloj de mentira, y `e2e/graficos.spec.ts` una letra de
archivo inventada (`e2e/letra-de-prueba.ts`) cuyo pedido atiende con `page.route`: retenido hasta
que la página lo pidió, respondido con 404, o sin respuesta hasta ver el gráfico dibujado. Compara
lo dibujado (hasta dónde llega la leyenda, y la imagen entera) con el mismo gráfico hecho con la
letra ya cargada, o con la de reemplazo sola. Con la letra de fábrica retenida compara con la de
reemplazo y comprueba, midiendo en un lienzo, que el documento no la usa.

## Qué se supone, y qué pasa si falla

- Que `TooltipRichContent.setContent` y la etapa de `registerVisual` siguen como en 6.1.0, la
  versión exacta del `package.json`. Si otra versión los cambia, `drawn.test.ts` da rojo (o la capa
  falla al cargar, si el método desaparece). Lo que se vería mal es la letra del aviso o el color de
  una línea resaltada; no hay datos en juego.
- Que los módulos que registra `lib.ts` son los únicos que pintan. Uno nuevo trae colores propios:
  un tipo de serie nuevo no pasa sin su muestra (la prueba recorre `CHART_SERIES_TYPES`, y el tipo
  de `FIXTURES` la exige); un componente nuevo (zoom con barra, leyenda con páginas, escala por
  tramos, marcas) hay que sumarlo a una muestra a mano. Lo mismo un interruptor de un componente
  ya registrado: lo que no está en una muestra o en una variante no se mira.
- Que el filtro de claves cubre las formas de escribir estilo. Va por la forma del nombre. Si una se
  escapa, ese gráfico tendría un color propio; la prueba del dibujo lo ve solo en las muestras.

- Que las caras de la letra del tema ya están declaradas cuando se crea el gráfico, como las de una
  hoja de estilo de la cabecera. Si una cara se declarara **después** del primer dibujo con una
  cadena que la nombra, esa cadena ya tendría las medidas de reemplazo: el texto quedaría mal
  repartido hasta recargar. Hoy ninguna pantalla declara caras tarde. No hay datos en juego.

## Para las tareas que siguen

- **Tarea 4 (contrato de widget):** un widget arma un `ChartOption` y usa la capa; no importa la
  librería. Los formateadores que necesite son texto o funciones sin partes `rich`.
- **Formato de números y fechas:** los ejes y el aviso muestran los números como los escribe la
  librería. El formato del producto entra por `formatter` y `valueFormatter`.
- **Tarea 25 (componentes):** `Chart` (`apps/web/src/components/charts/chart.tsx`) es el
  componente de la app. El nombre del gráfico va visible; el resumen para lector de pantalla es el
  de la librería (ADR 0137) y habrá que mejorarlo. `Chart` usa el modo de la **página**: dentro de
  un panel con `data-mx-scope` (como los del catálogo) se dibujaría con el modo de la persona, no
  con el del panel. Si el catálogo vivo muestra gráficos en los dos modos, `useChartTheme` tiene
  que aceptar el modo.
- **Tarea 19:** los gráficos de la paleta divergente necesitan que `chartStyle` la ofrezca.
- Un módulo nuevo de la librería (brush, zoom con barra, leyenda con páginas) se registra en
  `lib.ts` junto con su caso en la prueba del dibujo.

## Nota del 26-nov-2026

El catálogo de componentes (tarea 25) se dibuja en el modo de la persona y no muestra gráficos: `Chart` no cambia. Ver el
[ADR 0161](0161-componentes-base-y-catalogo-vivo.md).

## Nota del 26-nov-2026

Cambia lo que dicen el punto 11 y «Para las tareas que siguen» sobre los formateadores. Una opción
de gráfico **ya no trae funciones ni plantillas**: la capa rechaza cualquier `formatter`,
`valueFormatter` y sus parientes, igual que el estilo, y pone los suyos con la función de formato
única. Cada eje, serie o escala dice qué forma usa con `valueFormat`, y `createChart` recibe con
qué escribir (`values`). Un eje de tiempo solo acepta instantes sin ambigüedad. Ver el
[ADR 0164](0164-funcion-de-formato-unica.md), puntos 9 a 13.

## Nota del 2026-11-26 (tarea 9 de F2)

`ChartThemeProvider` está ahora en `components/charts/chart-theme-provider.tsx` y `useChartTheme`
sigue en `chart-theme.tsx`, para que el armazón no cargue Zod en el navegador (ADR 0166).

## Nota del 26-nov-2026

La capa toca otra pieza interna de la librería, además de las dos de "Qué se supone": `getTicks` de su
escala de tiempo, para poner las marcas en la zona del espacio. Ver el
[ADR 0169](0169-marcas-del-eje-de-tiempo-en-la-zona-del-espacio.md).

## Nota del 27-nov-2026 (ADR 0194)

`ChartThemeProvider`, `useChartTheme` y la regla del modo (`chart-mode.ts`) ya no viven en
`apps/web`: pasaron a `@mixto/widgets-kit` (`chart-tokens`, `chart-theme`), junto con el dibujo de
`Chart` (`ChartCanvas`), para que un widget también pueda dibujar. Donde este ADR nombra
`components/charts/chart-theme-provider.tsx`, `chart-theme.tsx` o `lib/chart-mode.ts`, vale la
pieza común. La capa suma las marcas sobre una serie, cinco módulos (`boxplot`, `radar`, `treemap`,
`sankey`, `tree`) y tres declaraciones (`projected`, `spacer`, `markArea.filled`), que siguen sin
ser estilo en la opción. La etiqueta de una celda del mapa de calor lleva ahora su propio fondo.
Ver el [ADR 0194](0194-graficos-dentro-de-un-widget.md).
