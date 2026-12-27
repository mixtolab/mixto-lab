# 0198. Rediseño de la página y sus widgets: una base nueva para el sistema de diseño

Fecha: 2026-11-28. Estado: aceptada, aprobada por el equipo el 28-nov-2026. No toca
código de la app: la base está en `docs/marca/rediseno/` y se aplica en tareas aparte.

## Qué pasaba

El equipo mira la página de prueba y los widgets que vienen en camino y los ve cuadrados, con huecos y
con aire de los 90. El diagnóstico, con capturas de la app, está en
el registro interno. En corto: la caja
con borde del visor (ADR 0166), el radio de 2 px, el alto fijo de fila de la grilla, los gráficos
con lo que la librería trae de fábrica, la tabla dentro de caja dentro de caja, los controles como
widgets y poca jerarquía de letra.

La primera versión de este ADR proponía «la lámina»: arreglar el marco y los gráficos conservando
la paleta, la letra y la cifra fina de Tinta (ADR 0146, 0149). El equipo la vio el 28-nov-2026 y la
descartó. Lo que pidió, en sus palabras:

> «Todas las piezas visuales tienen que ser construidas a través de tus artifacts, a través de
> cómo tú construyes tablas, cómo construyes tus gráficos, con tus disposiciones, tus letras.
> […] Partirlo de cero y hacerlo bien desde cero, y ese va a ser nuestro sistema de diseño a
> futuro. Partir con unas piezas sólidas. Y esto implica cambiar […] el fondo gris raro que está
> de fondo.»

Es decir: no se trata de retocar Tinta. Se parte de cero y lo que salga es la base del sistema de
diseño.

## Decisión

### 1. Cómo se diseña de aquí en adelante

Cada pieza visual nueva se dibuja primero como un artifact de Claude, en un lienzo, y el equipo la
aprueba ahí. Lo aprobado se guarda en el repo como HTML suelto (sin dependencias, se abre con doble
clic) con sus capturas, y recién entonces se pasa a código en una tarea aparte. El repo es el
registro; el lienzo es donde se dibuja.

### 2. La base

Una base nueva, hecha de cero, que reemplaza a Tinta como tema de fábrica cuando se aplique. Se ve
en tres piezas:

| Pieza                                                                               | Archivo           | Capturas                                       |
| ----------------------------------------------------------------------------------- | ----------------- | ---------------------------------------------- |
| El sistema: color, letra, medidas, controles, la pieza y las reglas de los gráficos | `sistema.html`    | `capturas/sistema-claro.png`, `-oscuro.png`    |
| Página de referencia, escritorio (1440 px)                                          | `escritorio.html` | `capturas/escritorio-claro.png`, `-oscuro.png` |
| Página de referencia, teléfono (390 px)                                             | `telefono.html`   | `capturas/telefono-claro.png`, `-oscuro.png`   |

Los nombres de abajo son los de la base. A qué token del tema guardado corresponde cada uno se
resuelve al aplicarla (ver «Cómo se aplica»).

### Color

El color tiene cuatro trabajos y no se mezclan: sostener la página, escribir, mostrar datos y
avisar un estado. El texto nunca lleva el color de una serie.

| Nombre              | Para qué                          | Claro                                                       | Oscuro                                                      |
| ------------------- | --------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------- |
| Fondo               | la página                         | `#f9f9f7`                                                   | `#0d0d0d`                                                   |
| Hoja                | piezas y controles                | `#ffffff`                                                   | `#1a1a19`                                                   |
| Velo                | carriles y selección              | negro al 5 %                                                | blanco al 7 %                                               |
| Tinta               | títulos y cifras                  | `#0b0b0b`                                                   | `#f0efec`                                                   |
| Tinta 2             | apoyo y etiquetas                 | `#52514e`                                                   | `#c3c2b7`                                                   |
| Tinta 3             | ejes del gráfico                  | `#6b6a65`                                                   | `#a3a29a`                                                   |
| Filo                | borde de la hoja                  | negro al 10 %                                               | blanco al 10 %                                              |
| Grilla              | grilla del gráfico, filas         | `#e8e7e1`                                                   | `#2c2c2a`                                                   |
| Eje                 | eje cero, serie de fondo          | `#c3c2b7`                                                   | `#4a4a46`                                                   |
| Serie 1 a 6         | categorías, en orden fijo         | `#2874d1` `#eb6834` `#1baf7a` `#eda100` `#e87ba4` `#008300` | `#3987e5` `#d95926` `#199e70` `#c98500` `#d55181` `#0ca30c` |
| Paso 1 a 5          | cantidad, un solo tono            | `#86b6ef` `#5598e7` `#256abf` `#184f95` `#0d366b`           | `#184f95` `#256abf` `#5598e7` `#86b6ef` `#b7d3f6`           |
| Dos sentidos, 1 a 5 | bajo y sobre un punto medio       | `#b93432` `#e48482` `#f0efec` `#6da7ec` `#256abf`           | `#da6e6b` `#a13632` `#383835` `#1e5fae` `#5395e4`           |
| Sube / Baja         | variación a favor y en contra     | `#006300` / `#b42a2a`                                       | `#3cc23c` / `#f08080`                                       |
| Aviso / Falla       | ícono de atención, error de carga | `#fab219` / `#d03b3b`                                       | `#fab219` / `#e66767`                                       |

El fondo es casi blanco y neutro: se acaba el gris beige. El modo oscuro tiene sus propios valores,
elegidos uno por uno; no es el claro dado vuelta.

Reglas:

- Las series van en orden fijo y no se reciclan. Son seis; de la séptima en adelante se juntan en «Otros».
- El color sigue a la serie, no a su posición: un filtro no repinta las que quedan.
- Los colores de estado están reservados: no se usan como serie y van siempre con signo o ícono.

### Letra

Una sola familia, la del sistema de cada equipo (`system-ui`): no hay que cargar nada y se lee
igual que el resto del aparato. La jerarquía sale del tamaño y del peso.

| Nombre                                | Tamaño / línea | Peso |
| ------------------------------------- | -------------- | ---- |
| Cifra principal (una sola por página) | 56 / 60        | 650  |
| Cifra                                 | 30 / 36        | 650  |
| Título de página                      | 28 / 34        | 650  |
| Título de sección                     | 18 / 26        | 650  |
| Título de pieza                       | 15 / 22        | 600  |
| Texto                                 | 14 / 20        | 400  |
| Apoyo                                 | 13 / 20        | 400  |
| Etiqueta                              | 12 / 16        | 500  |

Los números en columna van con cifras de ancho fijo. Se va la cifra fina de Tinta (peso 300).

### Medidas

- **Espacio**: múltiplos de 4. 4 entre un ícono y su texto, 8 entre controles, 12 entre título y
  gráfico, 16 entre hojas, 20 de margen interior de la hoja, 32 de margen lateral de la página,
  40 entre secciones.
- **Esquinas**: 4 en una marca de dato, 8 en un control, 12 en una hoja, completo en carriles.
- **Hoja**: un paso más clara que el fondo, con un filo de 1 px y sin sombra. La sombra queda solo
  para lo que flota (avisos, menús).
- **Alto**: la hoja mide lo que mide su contenido; las hojas de una misma fila se igualan.

### Controles

36 px de alto en escritorio y 44 en teléfono. Un solo botón lleno por pantalla. Los filtros van en
una fila sobre las piezas, nunca dentro de una hoja: el nombre en tinta 2 y el valor en tinta.
Opciones que se excluyen, en un grupo sobre velo. Pestañas con una raya de 2 px bajo la activa.

### La pieza

Toda pieza se arma igual: título que dice qué se mide (15 / 600), una línea de apoyo con la unidad
y el período, la leyenda arriba a la derecha y el dato ocupando el resto. Sin marco dentro del
marco: la tabla y el gráfico no llevan caja propia.

Estados, los tres con el título de la pieza a la vista: **cargando** muestra la silueta del
gráfico; **sin datos** y **error** dicen qué pasó en una frase y ofrecen un botón («Quitar
filtros», «Reintentar»).

En teléfono la tabla pasa a lista, los indicadores comparten una hoja y el gráfico de línea se lee
tocándolo: los valores de esa semana aparecen sobre el gráfico.

### Reglas de los gráficos

Primero se elige la forma según lo que el dato tiene que decir; el color va al final.

- **Línea**: 2 px, uniones redondas, un punto al final con anillo del color de la hoja y el último
  valor escrito al lado, en tinta. Relleno bajo la línea, si va, al 10 %.
- **Barra**: 24 px de ancho como máximo, la punta del dato redondeada en 4 y la base recta sobre el
  eje. 2 px de aire entre barras vecinas. El eje parte en cero.
- **Partes de un total**: barra segmentada, no torta ni dona. 2 px de aire entre partes y el valor
  escrito dentro.
- **Avance contra una meta**: barra de 8 px sobre su carril con el porcentaje al lado. Reemplaza al
  medidor de arco.
- **Cantidad en color** (mapa de calor): un solo tono en cinco pasos, con la escala «menos / más» a
  la vista.
- **Grilla** tenue y continua; el eje cero, un paso más marcado. La línea de apoyo dice la unidad,
  así el eje no lleva título.
- **Leyenda** siempre que haya dos series o más. Un solo eje vertical por gráfico.
- **Al pasar el cursor**: una línea vertical y un aviso flotante con los valores de ese punto.
- **Tabla**: encabezado sin fondo, filas de 44 px, una barra fina por fila para comparar, la
  variación con signo y un ícono cuando la fila va bajo la meta.

## Lo que se midió

Paleta de series, con el validador de paletas (separación para daltonismo, separación en visión
normal, banda de claridad, saturación y contraste contra la hoja):

| Modo   | Resultado | Par más cercano                                                                     |
| ------ | --------- | ----------------------------------------------------------------------------------- |
| Claro  | pasa      | serie 4 y serie 3: 9,1 con protanopia (mínimo 8), 22,9 en visión normal (mínimo 15) |
| Oscuro | pasa      | serie 4 y serie 3: 8,4 con protanopia, 19,8 en visión normal                        |

En claro, la serie 3 (2,74:1) y la serie 4 (2,11:1) quedan bajo 3:1 contra la hoja. Por eso esas
series nunca van solas: llevan el valor escrito o una tabla al lado.

Contraste del texto (WCAG; el mínimo es 4,5:1):

| Texto   | Claro, sobre hoja / fondo | Oscuro, sobre hoja / fondo |
| ------- | ------------------------- | -------------------------- |
| Tinta   | 19,68 / 18,67             | 15,15 / 16,90              |
| Tinta 2 | 7,94 / 7,53               | 9,72 / 10,85               |
| Tinta 3 | 5,42 / 5,14               | 6,79 / 7,58                |
| Sube    | 7,54 / 7,15               | 7,44 / 8,31                |
| Baja    | 6,35 / 6,03               | 6,72 / 7,50                |
| Falla   | 4,80 / 4,56               | 5,39 / 6,02                |

Número escrito dentro de un segmento: negro sobre las series 2, 3 y 4 en los dos modos (el blanco
daba 3,20 y 2,82 sobre las series 2 y 3 en claro, y se cambió). Sobre la serie 1: blanco en claro,
4,66:1 desde otro cambio (daba 4,42 con el azul anterior); negro en oscuro, 5,41:1.

## Lo que no se probó

- Que la librería de gráficos de la app pueda dibujar cada regla. Las piezas usan SVG propio.
- El toque del gráfico en un teléfono real. Se miró en el navegador, a 390 px.
- La tableta se dibujó en otro cambio, pero solo en el navegador: no en una tableta real.
- En `escritorio.html` el aviso del gráfico está fijo en la semana 42 para que se vea en la
  captura; el que sigue al cursor se probó en el lienzo.
- No se levantó la app: nada de esto está en código.

## Lo que se agregó a la base

El tema guardado pide cosas que la base aprobada no tenía. Se dibujaron en el lienzo y están en
`docs/marca/rediseno/faltantes.html`; la tableta, en `capturas/tableta-*.png`.

- **Series 5 y 6**: un rosa y un verde, en ese orden. Las seis pasan el validador en los dos modos.
- **El azul de la serie 1, en claro, pasa de `#2a78d6` a `#2874d1`.** Con el anterior, ni el blanco
  (4,42:1) ni la tinta (4,46:1) pasaban dentro del segmento. Con el nuevo el blanco da 4,66:1. La
  paleta se validó de nuevo completa.
- **Cantidad en cinco pasos, no seis**: el tema guarda cinco. Se eligieron para que el paso más
  claro se vea sobre la hoja (2,11:1 en claro, 2,15:1 en oscuro; pide 2:1) y para que todo paso
  pueda llevar su número a 4,5:1 o más. Por eso ningún paso cae en la claridad media, donde no
  pasan ni el blanco ni la tinta.
- **Dos sentidos, cinco pasos**: rojo bajo, azul sobre y un gris neutro al centro. Los dos brazos
  tienen la misma claridad. El paso del centro casi no se distingue de la hoja a propósito: es
  «nada». El sentido lo dicen el signo y el número; el color lo refuerza.
- **El texto sobre un color de dato** no se guarda: se calcula. Va en blanco o en tinta
  (`#0b0b0b`), el que dé más contraste. Con esa regla, el peor caso de las tres paletas da 4,66:1
  en claro y 4,99:1 en oscuro.
- **Tableta**: la página de referencia no necesita un diseño aparte. Sus piezas tienen un ancho
  base (300, 340, 480, 560 o 600 px) y se acomodan solas: entre 768 y 1023 px quedan en una o dos
  columnas. Se midió en 768, 834 y 1023 px, en claro y oscuro, y no desborda a lo ancho.

### Qué valor de la base va en cada token del tema

| Token del tema           | Valor de la base                                                         | Claro       | Oscuro      |
| ------------------------ | ------------------------------------------------------------------------ | ----------- | ----------- |
| `background`             | Fondo                                                                    | `#f9f9f7`   | `#0d0d0d`   |
| `foreground`             | Tinta                                                                    | `#0b0b0b`   | `#f0efec`   |
| `surface`                | Hoja                                                                     | `#ffffff`   | `#1a1a19`   |
| `surfaceForeground`      | Tinta                                                                    | `#0b0b0b`   | `#f0efec`   |
| `muted`                  | Velo, ya mezclado sobre el fondo                                         | `#ededeb`   | `#2a2a29`   |
| `mutedForeground`        | Tinta 2                                                                  | `#52514e`   | `#c3c2b7`   |
| `primary`                | Tinta: el botón lleno                                                    | `#0b0b0b`   | `#f0efec`   |
| `primaryForeground`      | Fondo                                                                    | `#f9f9f7`   | `#0d0d0d`   |
| `accent`                 | Velo, mezclado sobre la hoja: lo que está bajo el cursor o seleccionado  | `#f3f3f3`   | `#2a2a29`   |
| `accentForeground`       | Tinta                                                                    | `#0b0b0b`   | `#f0efec`   |
| `border`                 | Filo, ya mezclado sobre la hoja                                          | `#e7e7e7`   | `#313130`   |
| `ring`                   | Foco: serie 1 en claro, un paso más claro en oscuro                      | `#2874d1`   | `#6da7ec`   |
| `danger`                 | Baja en claro: se usa como texto, y el rojo de falla no pasa (ADR 0213)  | `#b42a2a`   | `#f08080`   |
| `dangerForeground`       | El de más contraste                                                      | `#ffffff`   | `#0b0b0b`   |
| `warning`                | Un ámbar oscuro en claro, por lo mismo; el de aviso en oscuro (ADR 0213) | `#7b5600`   | `#fab219`   |
| `success`                | Sube                                                                     | `#006300`   | `#3cc23c`   |
| `chart1` a `chart6`      | Serie 1 a 6                                                              | como arriba | como arriba |
| `chartSequential1` a `5` | Paso 1 a 5                                                               | como arriba | como arriba |
| `chartDiverging1` a `5`  | Dos sentidos, 1 a 5                                                      | como arriba | como arriba |
| `chartGrid`              | Grilla                                                                   | `#e8e7e1`   | `#2c2c2a`   |
| `chartAxis`              | Eje                                                                      | `#c3c2b7`   | `#4a4a46`   |
| `chartAxisLabel`         | Tinta 3                                                                  | `#6b6a65`   | `#a3a29a`   |
| `chartTooltip`           | Hoja                                                                     | `#ffffff`   | `#1a1a19`   |
| `chartTooltipForeground` | Tinta                                                                    | `#0b0b0b`   | `#f0efec`   |
| `chartTooltipBorder`     | Filo, igual que `border`                                                 | `#e7e7e7`   | `#313130`   |
| `shadow`                 | Negro: solo para lo que flota, la hoja no lleva sombra                   | `#000000`   | `#000000`   |

`accent` no es el color de marca: en la app es el fondo de lo que está bajo el cursor o
seleccionado, y por eso toma el velo. El azul del interruptor encendido es de los controles.

`chartGrid`, `chartAxis` y `chartAxisLabel` hoy siguen a otro color (`muted`, `border`,
`mutedForeground`). En la base no coinciden con esos, así que el tema de fábrica los fija.

Filo y velo son transparentes en la base (negro al 10 % y al 5 %; blanco al 10 % y al 7 %). El
tema guarda colores sin transparencia, así que van ya mezclados. El texto de apoyo sobre el velo
mezclado da 6,77:1 en claro y 8,02:1 en oscuro. Si en otro cambio se decide que el tema admita
transparencia, van tal cual.

### Tokens que faltan

Los agrega otro cambio, con su subida de versión del esquema, su conversión y su prueba:

| Token nuevo | Para qué                       | Claro     | Oscuro    | Hoy                                                     |
| ----------- | ------------------------------ | --------- | --------- | ------------------------------------------------------- |
| Sube        | la variación a favor           | `#006300` | `#3cc23c` | usa `success`; el valor es el mismo                     |
| Baja        | la variación en contra         | `#b42a2a` | `#f08080` | usa `danger`, que es otro rojo (`#d03b3b`): el de falla |
| Carril      | el fondo de la barra de avance | `#cde2fb` | `#0d366b` | no existe                                               |

Sube y Baja son una variación; `success` y `danger` son un estado. Por eso van aparte aunque uno
coincida: un tema puede querer el rojo de falla distinto del de una baja.

No hace falta token para el texto sobre un color de dato (se calcula) ni para Tinta 3 (es
`chartAxisLabel`).

### Lo que se midió en otro cambio

Con el validador de paletas, en claro sobre `#ffffff` y en oscuro sobre `#1a1a19`:

| Qué                                               | Claro  | Oscuro | Pide        |
| ------------------------------------------------- | ------ | ------ | ----------- |
| Seis series, vecinas, con daltonismo              | 9,1    | 8,4    | 8 o más     |
| Seis series, vecinas, vista normal                | 19,6   | 19,3   | 15 o más    |
| Dos sentidos, todos contra todos, con daltonismo  | 15,4   | 17,4   | 8 o más     |
| Dos sentidos, todos contra todos, vista normal    | 19,2   | 17,3   | 15 o más    |
| Cantidad: claridad en orden y pasos de 0,06 o más | pasa   | pasa   | pasa        |
| Cantidad: el paso más claro contra la hoja        | 2,11:1 | 2,15:1 | 2:1 o más   |
| Texto sobre un color de dato, el peor caso        | 4,66:1 | 4,99:1 | 4,5:1 o más |
| Foco contra la hoja                               | 4,66:1 | 6,96:1 | 3:1 o más   |

En claro, las series 3, 4 y 5 no llegan a 3:1 contra la hoja (2,82, 2,17 y 2,69). Vale lo mismo
que para las 3 y 4: toda serie lleva su rótulo o su leyenda, y hay vista en tabla.

**Tope de tres series donde todas se comparan con todas.** En barras, líneas y partes de un total
cada serie tiene dos vecinas, y las seis pasan. En un gráfico de dispersión o un mapa cualquier
serie puede quedar junto a cualquiera: ahí se midió que las tres primeras pasan en los dos modos
(9,2 y 9,4 con daltonismo) y que con cuatro ya no (naranja y amarillo dan 13,7 en claro; en oscuro,
4,8 con daltonismo). Con más de tres, esos gráficos se parten en paneles.

Lo que no se probó: la tableta en un equipo real, y que el tema guardado acepte estos valores, que
es otro cambio.

## Cómo se aplica

Nada de esto se hace en este PR. Son tareas aparte, en este orden:

1. **Tema**: la base pasa a ser el tema de fábrica en lugar de Tinta. Hay que decidir qué valor de
   la base va en cada token del tema guardado. Si falta un token, el esquema del tema sube de
   versión, con su conversión y su prueba. Los temas que un usuario ya guardó no se tocan.
2. **Escalas del código** (`packages/core/src/theme-scales.ts`): letra, espacio, esquinas, alturas
   de control y una escala nueva para los gráficos con los valores de «Reglas de los gráficos».
3. **Visor** (ADR 0166): la celda pasa a ser la hoja de esta base y la grilla deja el alto fijo de
   fila.
4. **Gráficos, tablas y controles**: cada tipo de widget, contra su pieza de referencia.

Este ADR reemplaza, cuando se aplique, lo que los ADR 0146 y 0149 dicen sobre la paleta, la letra
y la cifra de Tinta.
