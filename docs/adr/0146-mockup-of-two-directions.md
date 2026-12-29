# 0146. Maqueta del aspecto: dos direcciones, una sola fuente de valores y contraste medido

Fecha: 2026-11-25. Estado: reemplazada en parte por el [0149](0149-tinta-factory-theme.md).
Revisada. D2 del plan de marca. No toca código de la app ni rutas sensibles: todo
vive en `docs/brand/mockup/`.

Parte reemplazada: la maqueta ya no se monta sobre el tema vivo (el `resolveTheme` del punto 2, el supuesto de que el «hoy» es el de main y la nota), sino sobre la foto congelada `antes-de-tinta.json`; el esquema del tema sigue siendo el de la app.

## Qué se decidió

1. **Dos direcciones distintas en estructura y jerarquía, no solo en color.**
   - **Tinta**: un informe impreso. Sin color de marca (`primary` es la tinta del texto), grises
     cálidos, radio 2, densidad cómoda con unidad de espacio 5. La jerarquía la hace la letra: cifras
     grandes de peso liviano, títulos que se leen como frases, una línea gruesa sobre cada bloque.
     Sin tarjetas: líneas finas. Menú lateral en texto; gráfico sin leyenda, con la etiqueta al
     final de cada línea.
   - **Señal**: un tablero de instrumentos. Un color de marca verde azulado solo para acción, foco y
     selección; grises fríos; radio 10; densidad compacta. Riel de íconos más panel de secciones,
     dato en tarjetas con borde, rótulos en mayúsculas, insignias de variación, gráfico con grilla,
     área, meta escalonada, leyenda y aviso; tabla con filas alternadas y barra de meta.
   - Las dos usan las mismas zonas del armazón de fábrica, los mismos datos inventados
     (`datos.js`) y el mismo trato del analista (superficie propia, esquinas redondas, sombra suave,
     marca y estado), que ya estaba decidido el 17-nov-2026.
2. **Una sola fuente de valores.** `direcciones.ts` tiene, por dirección, las diferencias del tema
   v2 (los tokens que ya existen, ADR 0141), lo que pide a las escalas del código y lo que el
   esquema no tiene. `comprobar.ts` lo valida con `themeTokensV2Schema` de la app, lo combina con
   `resolveTheme` de la app y genera `temas.js` (lo que cargan los HTML) y `values.md` (la lista
   «hoy → propuesta» para el tema de fábrica). Con `--comprobar` falla si lo generado quedó viejo.
3. **El contraste se mide dos veces, con la regla de la app (ADR 0050, 4,5).** Una vez sobre los
   tokens: los pares se leen de `TEXT_BACKGROUND_PAIRS` en `packages/core/src/theme.test.ts` (no de
   una copia) más los que la maqueta usa además. Otra vez sobre lo dibujado: `capturar.mts` abre
   cada pantalla en Chromium y mide cada texto visible contra su fondo real, y da rojo ante un fondo
   translúcido o una opacidad, en vez de adivinar.
4. **Ningún archivo de la maqueta escribe un color.** `comprobar.ts` da rojo ante un hexadecimal,
   `rgb()`, `oklch()` u otro literal en los HTML y JS; todo sale de las variables `--mx-*`, con el
   mismo nombre que les da la app (`chart1` → `--mx-chart-1`).
5. **HTML autónomos, sin servidor.** Se abren con `file://`. La letra Outfit va en
   `letra/Outfit-variable.woff2` con su licencia, bajada del repositorio oficial del proyecto
   (`Outfitio/Outfit-Fonts`, commit `902773808eb372f70fb34e8946dd1ffe604efc79`, SHA-256
   `d7340c446921781adfcf7c8fbffab32867904caa14cf6170533f5a58e2051e1b`; `OFL.txt`
   `c676351bf8576b9aba743cd5eaa8c0e7ee0d51f805d720447b4df4ddb6a2e416`). El logo va copiado en
   `logo.js`, con `currentColor`, para no depender de `docs/brand/logo/`, que otro cambio está
   cambiando. `capturar.mts` da rojo si una pantalla pide algo fuera de la carpeta.
6. **Gráficos dibujados en SVG, no con ECharts.** Así la carpeta pesa poco y no copia la librería
   entera a `docs/`. Cada trato (grilla, área, escalón, etiqueta al final, aviso) es una opción
   que ECharts tiene; la capa sobre la librería lo fija cuando se elija.

**Elección:** la hizo la revisión del PR (decisión del equipo, comentario en otro cambio). Ver «Dirección
elegida».

## Dirección elegida: Tinta, con cambios

La revisión (Opus 5.5, esfuerzo alto, 25-nov-2026) elige **Tinta**. Se eligió con las reglas, no
con el gusto. Señal falla dos reglas y una decisión del equipo. Tinta tiene costos, pero se pagan
dentro del esquema v2.

**Contra las reglas del registro interno:**

- **Regla 3: el dato manda y el armazón es callado.**
  - En Tinta, ningún color del armazón compite con el dato. `primary` es la tinta del texto, y el
    color queda para las series, las variaciones y los avisos.
  - En Señal, `chart1` es el mismo verde azulado que `primary`, en claro y en oscuro. La serie
    principal tiene el color del botón, del menú elegido, del avatar, de la burbuja de pregunta y
    de los contadores. El color del dato no se distingue del color de la acción.
- **Regla 4: un solo sistema.**
  - Tinta no pide ningún token nuevo.
  - Señal quedaría mejor con `navigation` y `navigationForeground`, que serían la versión 3 del
    tema.
- **Regla 7: claro, oscuro y accesible.**
  - Las dos pasan el contraste en los dos modos.
  - Al 150 % de la letra, en teléfono, ninguna de las dos se sale de ancho.
  - Al 200 % fallaban las dos: Tinta se salía de ancho y Señal corta cifras. A Tinta lo arregla un
    cambio de grilla, que la revisión hizo. Ver «Cambios de la revisión», punto 4.
- **Regla 8: pantalla chica primero.**
  - Las dos dan 44 a todo lo que se toca en teléfono. La diferencia está desde 768 px, donde una
    tableta también es táctil (regla 9).
  - Tinta es cómoda: su menú, sus botones y la barra de arriba miden 44. Quedan dos piezas más
    bajas: los filtros (40, `controlHeight`) y las sugerencias del analista (36).
  - Señal es compacta: tiene que forzar 44 en teléfono, y desde 768 px deja la mayoría de los
    controles entre 28 y 36.
- **Regla 12: nada parecido a otro producto de análisis.**
  - Señal se parece al tablero genérico de cualquier producto de análisis: riel de íconos, panel
    de secciones, tarjetas en grilla de 12, rótulos en mayúsculas e insignias.
  - Tinta se lee como un informe. No se parece a ninguno.

**Contra las decisiones del equipo:**

- **El logo va en negro o blanco, sin color de marca.** Tinta tampoco tiene color de marca.
  Señal agregaría uno que el logo no tiene, y eso es una decisión de marca que no le toca a un tema
  de fábrica (reglas 2 y 13).
- **La letra Outfit.** Las dos la usan. Tinta pide además el peso 300 para la cifra grande.
  Outfit lo trae en el archivo variable, sin otro archivo.
- **La densidad (respuesta 6 del registro interno).** Tinta es cómoda, así que la
  respuesta no cambia: cómoda de fábrica y compacta por usuario. La compacta toma las medidas de
  `componentSizes` (`compact`), con la misma unidad de espacio 5. **La compacta no está dibujada en
  la maqueta.** Señal habría cambiado la respuesta.

**Contra lo que construye F2 encima** (widgets, tablas, series, la capa de gráficos del ADR 0141):

- Tinta cabe en el esquema v2 sin tokens nuevos.
- Sus pedidos son escalas del código: dos pasos de texto, el peso 300 y un radio fijo `panel`.
  La tarea que pasa el tema a la app los suma a `theme-scales.ts`.
- Sus tratos de gráfico son opciones de ECharts: etiqueta al final (`endLabel`), línea punteada y
  grilla horizontal.

**Lo que cuesta Tinta, y cómo se paga:**

- **El radio fijo de 16 del analista y de las hojas no sigue al tema (regla 5).** Un cliente que
  cambie `radius` no lo mueve. Se acepta porque el trato del analista ya estaba decidido el 17-nov
  (esquinas redondas en todas las direcciones). Con el radio base de 2, ese trato no se puede
  lograr de otra forma.
- **Un widget sin caja no tiene borde en la grilla de la tarea 25.** Se delimita con la raya de
  2 px sobre el bloque y la línea entre indicadores. En el modo de edición del constructor, el
  borde lo pone el editor, no el widget.
- **Dos trazos usan tokens que no son de la paleta de series.**
  - La serie de comparación va en `chartAxisLabel`.
  - La chispa va en `mutedForeground`.
  - Son colores del tema, no valores sueltos. La capa de gráficos necesita una opción «serie de
    comparación en neutro». Eso no es un token nuevo.
- **La etiqueta al final no sirve con muchas series.**
  - Con más de 4 series, leyenda arriba.
  - Esto es propuesta de la revisión y no está dibujado.

**La lista final para el tema de fábrica** es la sección «Tinta (elegida)» de
[`values.md`](../../packages/core/fixtures/theme/tinta-values.md), generada desde `direcciones.ts`. Esa sección es la
lista; lo que sigue es solo un resumen y le faltan tokens (por ejemplo `ring`, `shadow` y los de
oscuro que no se nombran):

- **Tokens del tema v2 (resumen):**
  - claro: `background #faf9f6`, `foreground #1d1b18`, `surface #f2f0ea`, `muted #e9e6de`,
    `mutedForeground #59544c`, `primary #1d1b18`, `accent #eeebe4`, `border #d9d4c9`,
    `danger #a3341f`, `warning #865700`, `success #2f6a3b`;
  - oscuro: `background #151412`, `foreground #ebe7de`, `surface #1d1c19`, `muted #282622`,
    `mutedForeground #aaa498`, `primary #ebe7de`, `border #38352f`, `danger #ec8b74`,
    `warning #d9aa4e`, `success #8dbd7e`;
  - las paletas de gráficos completas, en `values.md`;
  - `radius 2`, `spacingUnit 5`, `density comfortable`, `chartFontSize 12`.
- **Escalas del código:**
  - pasos de texto `display` 40/44 y `displaySmall` 32/36;
  - peso 300;
  - radio `panel` 16;
  - fila de tabla de `tableRowHeight` + 12;
  - el armazón en teléfono;
  - el trato del bloque, del gráfico y de la chispa.

## Cambios de la revisión

1. **El lector de pares ya no salta un par sin decirlo.**
   - **Antes:** `comprobar.ts` leía `TEXT_BACKGROUND_PAIRS` con una expresión que solo reconocía
     `["a", "b"]` en una línea, y pedía al menos 10. Un par nuevo partido en líneas, o con un
     comentario adentro, quedaba fuera, y el control seguía en verde con 24 pares.
   - **Ahora:** lo lee `pares.ts`. Quita los comentarios, acepta el par partido y falla si queda
     algo que no pudo leer como par (un `...OTROS`, una variable).
   - **Prueba:** `pares.test.ts` (`pnpm exec tsx --test docs/brand/mockup/pares.test.ts`). Con el
     lector de antes, 3 de sus 5 pruebas fallan. Ninguna compuerta la corre: es de la maqueta.
2. **La lista de la elegida dice lo que dibuja.** `values.md` decía de Tinta algo distinto de lo
   que mostraba. La comprobación nueva cuida solo el tamaño de letra. Las medidas (fila, barras,
   sugerencias) se anotaron a mano en `escalas`, y ninguna prueba las ata.
   - **Lo que faltaba en la lista:**
     - el título de 40, 32 y 28;
     - la cifra de 32 en teléfono;
     - la fila de 44;
     - el contador de 11 px;
     - la barra de teléfono.
   - **Lo que la lista describía mal:** el gráfico. Decía «año anterior punteada» y la punteada
     es la meta.
   - **El arreglo:**
     - `direcciones.ts` tiene ahora `pasosDeTexto`, que salen como variables `--mx-t-*` como los
       de la app, y `elegida`.
     - `tinta.html` usa solo esas variables.
     - `comprobar.ts` da rojo ante cualquier `font-size` de la elegida que no salga de ellas. Con
       el HTML de antes, dio 7 rojos.
   - **Lo que cambió en el dibujo:**
     - el título de una aprobación en teléfono pasa de 28 a 32;
     - el contador de la barra de teléfono pasa de 11 a 12;
     - el alto de línea de los títulos pasa de 1,1 a 36/44.
   - Las capturas se regeneraron.
3. **`values.md` marca la elegida.** El generador la anota arriba y en su sección, y da rojo si
   hay más de una.
4. **Texto agrandado al 200 % en teléfono (regla 7): Tinta se salía de ancho.**
   - **Lo que pasaba:** con sus propios datos y la letra raíz al 200 %, la página de Tinta se salía
     86 px. La causa era la segunda columna de indicadores: la cifra «182.430» en `displaySmall` no
     cabe en media pantalla, y `1fr 1fr` no baja del ancho del contenido.
   - **Señal, para comparar:** no se sale, pero corta las cifras de dos indicadores (22 y 12 px)
     sin aviso, por el `overflow: hidden` de su tarjeta.
   - **Al 150 %**, aun con una cifra de 10 caracteres, ninguna de las dos falla.
   - **El arreglo en Tinta:** en teléfono, la grilla de indicadores es
     `repeat(auto-fit, minmax(min(100%, 10rem), 1fr))`. Con letra normal quedan dos columnas, como
     antes. Cuando no caben dos, pasa a una.
   - **La prueba:** `capturar.mts` agranda el texto al 200 % en cada pantalla de teléfono de la
     elegida. Da rojo si la página se sale de ancho o si algo con `overflow` oculto corta un texto.
     No cuenta como corte el texto con puntos suspensivos: el resumen de filtros corta así a
     propósito, también al 100 %, y se lee entero en su hoja. En la primera corrida, antes de esta
     excepción, ese resumen dio el único rojo; el ancho ya pasaba.
   - **Lo que no se corrió:** la comprobación no se corrió con el HTML de antes. El rojo de antes
     es la misma medida (`scrollWidth − clientWidth` al 200 %), tomada con un guion suelto sobre
     ese HTML: 86 px.

## Qué se supone, y qué pasa si falla

- **Que `TEXT_BACKGROUND_PAIRS` sigue escrito como lista de pares literales.** Si cambia de forma,
  `pares.ts` falla y dice qué no pudo leer (revisión); no sigue con una lista incompleta.
- **Que el tema de fábrica de main es el «hoy».** Si otro cambio u otra tarea cambia el de fábrica, la
  columna «hoy» de `values.md` se vuelve vieja y `--comprobar` lo dice; se regenera.
- **Que Outfit dibuja cifras del mismo ancho** con `font-variant-numeric: tabular-nums`. Se
  comprobó a mano en Chromium midiendo dos filas de cifras distintas; `capturar.mts` no lo repite.
  Si fallara, las columnas de números quedarían desalineadas, sin perder ningún dato.
- **La letra está dos veces** cuando entre otro cambio: aquí y en la app. Es a propósito: la maqueta
  es un documento que se abre suelto. Si alguna difiere, solo cambia cómo se ve la maqueta.

## Para las tareas que siguen

- **Pasar la elegida a la app**: cambiar `factoryColors` y `factorySettings` en
  `packages/core/src/theme.ts` por los valores de `values.md`. No cambia el esquema. La foto de la
  versión 1 no se toca.
- **Escalas del código que pide cada una** (cajón propio en `values.md`): Tinta pide dos pasos de
  texto, `display` (40/44) y `displaySmall` (32/36), el peso 300 y un radio fijo de 16 para el
  analista y las hojas, porque su radio base de 2 daría 3 (lista completa tras la revisión). Señal pide un rótulo de 11/16 en mayúsculas y que el alto
  táctil no baje de 44 en teléfono aunque el tema sea compacto (regla 9).
- **La densidad compacta de Señal cambia la respuesta 6** del registro interno
  (por defecto cómoda). Si se elige Señal, eso se aprueba aparte.
- **Señal quedaría mejor con un fondo propio para la barra lateral** (`navigation` y
  `navigationForeground`); sin él usa `surface` con borde. Pedirlo sería la versión 3 del tema.
- **No hay una regla de paletas distinguibles** en la app. La maqueta mide, como propuesta, cada
  color de serie y el anillo de foco contra el fondo y la superficie con umbral 3 (WCAG 1.4.11);
  no inventa una cifra de distancia entre colores.
- **El velo bajo una hoja** usa `foreground` con opacidad; no hay un token para él. Si el editor de
  tema lo necesita, sería otro token de la versión 3.

## Nota del 25-nov-2026

Tinta ya es el tema de fábrica, con sus escalas. La columna «Hoy» de `values.md` se compara con el
tema del código, así que `comprobar.ts --comprobar` pide volver a generar. Ver el
[ADR 0149](0149-tinta-factory-theme.md).
