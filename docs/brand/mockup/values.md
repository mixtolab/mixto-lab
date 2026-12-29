# Valores de cada dirección para el tema de fábrica

Generado por `pnpm exec tsx docs/brand/mockup/comprobar.ts` (2026-11-25). No se edita a mano:
se cambia `direcciones.ts` y se vuelve a generar.

«Hoy» es el tema de fábrica de antes de Tinta: la foto `antes-de-tinta.json`, sacada del commit
`acdd361` de main. La maqueta queda congelada sobre ella como registro de la decisión
(ADR 0149): no cambia cuando cambia el tema del código. Cada valor de «propuesta» es una
diferencia del tema v2 (ADR 0141) con el nombre de token que ya existe: pasarla a la app es
cambiar los valores de fábrica, sin tocar el esquema. Ojo con un nombre: lo que el issue llama
«color de acento» es `primary` (y `ring`); el token `accent` del esquema es el fondo de una fila
o un menú bajo el cursor.

Común a las dos (ya decidido en otro cambio, no es valor de dirección): `fontSans` = `Outfit, system-ui, sans-serif`, `fontHeading` = `Outfit, system-ui, sans-serif`.

**Elegida: Tinta** (revisión, decisión del equipo del 25-nov-2026 en otro cambio). Su
lista, completa, es la de su sección: tokens del tema v2, pasos de texto y escalas del código.
Las razones están en el ADR 0146, «Dirección elegida».

## Tinta (elegida)

Un informe impreso. Sin color de marca: las acciones van en tinta, y el color queda solo para el dato y para lo que pide atención. La jerarquía la hace la letra (cifras grandes, títulos que se leen como frases) y la separan líneas finas, no cajas.

### Tokens del tema v2

| Token           | Hoy         | Propuesta |
| --------------- | ----------- | --------- |
| `radius`        | 8           | **2**     |
| `spacingUnit`   | 4           | **5**     |
| `density`       | comfortable | igual     |
| `chartFontSize` | 12          | igual     |

| Color en claro           | Hoy         | Propuesta                |
| ------------------------ | ----------- | ------------------------ |
| `background`             | `#ffffff`   | **`#faf9f6`**            |
| `foreground`             | `#18181b`   | **`#1d1b18`**            |
| `surface`                | `#fafafa`   | **`#f2f0ea`**            |
| `surfaceForeground`      | `#18181b`   | **`#1d1b18`**            |
| `muted`                  | `#f4f4f5`   | **`#e9e6de`**            |
| `mutedForeground`        | `#52525b`   | **`#59544c`**            |
| `primary`                | `#2563eb`   | **`#1d1b18`**            |
| `primaryForeground`      | `#ffffff`   | **`#faf9f6`**            |
| `accent`                 | `#f4f4f5`   | **`#eeebe4`**            |
| `accentForeground`       | `#18181b`   | **`#1d1b18`**            |
| `border`                 | `#e4e4e7`   | **`#d9d4c9`**            |
| `ring`                   | `#2563eb`   | **`#1d1b18`**            |
| `danger`                 | `#b91c1c`   | **`#a3341f`**            |
| `dangerForeground`       | `#ffffff`   | **`#faf9f6`**            |
| `warning`                | `#b45309`   | **`#865700`**            |
| `success`                | `#15803d`   | **`#2f6a3b`**            |
| `chart1`                 | `#2563eb`   | **`#2d5a84`**            |
| `chart2`                 | `#16a34a`   | **`#ad5a2c`**            |
| `chart3`                 | `#d97706`   | **`#557a35`**            |
| `chart4`                 | `#9333ea`   | **`#7a4e8c`**            |
| `chart5`                 | `#0891b2`   | **`#2c7a74`**            |
| `chart6`                 | `#db2777`   | **`#9a7417`**            |
| `shadow`                 | `#09090b1f` | **`#1d1b1814`**          |
| `chartSequential1`       | `#dbeafe`   | **`#e3eaf0`**            |
| `chartSequential2`       | `#93c5fd`   | **`#a9bfd3`**            |
| `chartSequential3`       | `#3b82f6`   | **`#6d92b4`**            |
| `chartSequential4`       | `#1d4ed8`   | **`#3c6890`**            |
| `chartSequential5`       | `#1e3a8a`   | **`#1e3d5a`**            |
| `chartDiverging1`        | `#b91c1c`   | **`#9a4320`**            |
| `chartDiverging2`        | `#f87171`   | **`#d49a76`**            |
| `chartDiverging3`        | `#e4e4e7`   | **`#e9e6de`**            |
| `chartDiverging4`        | `#60a5fa`   | **`#8fadc8`**            |
| `chartDiverging5`        | `#1d4ed8`   | **`#2d5a84`**            |
| `chartAxis`              | `#e4e4e7`   | `#d9d4c9` (sigue a otro) |
| `chartAxisLabel`         | `#52525b`   | `#59544c` (sigue a otro) |
| `chartGrid`              | `#e4e4e7`   | **`#e9e6de`**            |
| `chartTooltip`           | `#fafafa`   | `#f2f0ea` (sigue a otro) |
| `chartTooltipForeground` | `#18181b`   | `#1d1b18` (sigue a otro) |
| `chartTooltipBorder`     | `#e4e4e7`   | `#d9d4c9` (sigue a otro) |

| Color en oscuro          | Hoy         | Propuesta                |
| ------------------------ | ----------- | ------------------------ |
| `background`             | `#09090b`   | **`#151412`**            |
| `foreground`             | `#fafafa`   | **`#ebe7de`**            |
| `surface`                | `#18181b`   | **`#1d1c19`**            |
| `surfaceForeground`      | `#fafafa`   | **`#ebe7de`**            |
| `muted`                  | `#27272a`   | **`#282622`**            |
| `mutedForeground`        | `#a1a1aa`   | **`#aaa498`**            |
| `primary`                | `#3b82f6`   | **`#ebe7de`**            |
| `primaryForeground`      | `#09090b`   | **`#151412`**            |
| `accent`                 | `#27272a`   | **`#24221f`**            |
| `accentForeground`       | `#fafafa`   | **`#ebe7de`**            |
| `border`                 | `#27272a`   | **`#38352f`**            |
| `ring`                   | `#3b82f6`   | **`#ebe7de`**            |
| `danger`                 | `#f87171`   | **`#ec8b74`**            |
| `dangerForeground`       | `#09090b`   | **`#151412`**            |
| `warning`                | `#f59e0b`   | **`#d9aa4e`**            |
| `success`                | `#22c55e`   | **`#8dbd7e`**            |
| `chart1`                 | `#60a5fa`   | **`#83abd2`**            |
| `chart2`                 | `#4ade80`   | **`#e2916a`**            |
| `chart3`                 | `#fbbf24`   | **`#a0c276`**            |
| `chart4`                 | `#c084fc`   | **`#bb97cc`**            |
| `chart5`                 | `#22d3ee`   | **`#74c1b9`**            |
| `chart6`                 | `#f472b6`   | **`#d4b25c`**            |
| `shadow`                 | `#00000080` | **`#00000066`**          |
| `chartSequential1`       | `#1e3a8a`   | **`#1f3347`**            |
| `chartSequential2`       | `#1d4ed8`   | **`#2f5577`**            |
| `chartSequential3`       | `#3b82f6`   | **`#4f7ea8`**            |
| `chartSequential4`       | `#93c5fd`   | **`#86abcd`**            |
| `chartSequential5`       | `#dbeafe`   | **`#c9dae9`**            |
| `chartDiverging1`        | `#f87171`   | **`#e2916a`**            |
| `chartDiverging2`        | `#b91c1c`   | **`#8a573d`**            |
| `chartDiverging3`        | `#27272a`   | **`#38352f`**            |
| `chartDiverging4`        | `#1d4ed8`   | **`#4f6f8e`**            |
| `chartDiverging5`        | `#60a5fa`   | **`#83abd2`**            |
| `chartAxis`              | `#27272a`   | `#38352f` (sigue a otro) |
| `chartAxisLabel`         | `#a1a1aa`   | `#aaa498` (sigue a otro) |
| `chartGrid`              | `#27272a`   | **`#282622`**            |
| `chartTooltip`           | `#18181b`   | `#1d1c19` (sigue a otro) |
| `chartTooltipForeground` | `#fafafa`   | `#ebe7de` (sigue a otro) |
| `chartTooltipBorder`     | `#27272a`   | `#38352f` (sigue a otro) |

### Escalas del código (no cambian el esquema)

| Qué                                                                          | Hoy                                                           | Propuesta                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pesos (`weightPrimitives` y `fontWeightScale`)                               | 400, 500, 600                                                 | sumar 300 (`light`), solo para la cifra de un indicador                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Radio del analista, de las hojas y de la burbuja de pregunta (`radiusScale`) | múltiplo del radio base (2 × 1,5 = 3)                         | un paso fijo `panel` de 16, que no siga al radio base; la burbuja lleva 4 en la esquina de quien habla                                                                                                                                                                                                                                                                                                                                                                              |
| Bloque de una página (widget de gráfico o de tabla)                          | sin fijar                                                     | sin caja: raya superior de 2 px (`borderScale.thick`) en `foreground`, título en `heading` peso 500 y bajada en `mutedForeground`; entre indicadores, una línea de 1 px en `border`                                                                                                                                                                                                                                                                                                 |
| Gráfico de series (capa sobre ECharts)                                       | sin fijar                                                     | grilla horizontal en `chartGrid`, sin grilla vertical, línea base en `chartAxis`; serie actual en `chart1` de 2,25 px con punto final de radio 3,5; serie de comparación (año anterior) en `chartAxisLabel` de 1,5 px continua; meta en `chart2` de 1,5 px punteada 4/4; etiqueta al final de cada línea (nombre en su color, peso 600, y valor en `foreground`) en vez de leyenda. Con más de 4 series, leyenda arriba en vez de etiquetas (propuesta de la revisión, no dibujada) |
| Chispa de un indicador                                                       | sin fijar                                                     | línea de 1,25 px en `mutedForeground` y punto final de radio 2,5 en `chart1`; sin área                                                                                                                                                                                                                                                                                                                                                                                              |
| Tabla (`componentSizes.tableRowHeight`)                                      | encabezado sobre `muted`; fila de 32 (cómoda) o 28 (compacta) | encabezado sin fondo, en `caption` peso 600, con línea inferior de 2 px en `foreground`; filas de `tableRowHeight` + 12 (44 cómoda, 40 compacta) con línea de 1 px en `border`. En teléfono, lista sin cajas (D4, tarjetas)                                                                                                                                                                                                                                                         |
| Armazón en teléfono (`componentSizes`)                                       | `navBarHeight` 64                                             | barra de arriba de 56 y barra de abajo de 60 con la sección actual marcada por una raya de 2 px; botón del analista de 56; todo lo que se toca, 44 o más (regla 9)                                                                                                                                                                                                                                                                                                                  |
| Sugerencias del analista y filtros, desde 768 px                             | sin fijar                                                     | sugerencia en píldora de 36 de alto (44 en teléfono) con borde en `border`; filtro de `controlHeight` (40) con el valor subrayado en `foreground`                                                                                                                                                                                                                                                                                                                                   |

### Pasos de texto nuevos (`textScale`)

| Paso           | Tamaño / línea | Para qué                                                                                                           |
| -------------- | -------------- | ------------------------------------------------------------------------------------------------------------------ |
| `display`      | 40/44          | título de una página en escritorio (peso 500) y cifra de un indicador en escritorio (peso 300); espaciado −0,01 em |
| `displaySmall` | 32/36          | título de una página en teléfono y de una aprobación (peso 500); cifra de un indicador en teléfono (peso 300)      |

### Tokens que el esquema no tiene

- Ninguno.

### Contraste (regla del ADR 0050: 4,5 para texto)

| Par                                       | Claro | Oscuro |
| ----------------------------------------- | ----- | ------ |
| `foreground` / `background`               | 16,32 | 14,92  |
| `foreground` / `surface`                  | 15,08 | 13,81  |
| `foreground` / `muted`                    | 13,78 | 12,24  |
| `surfaceForeground` / `surface`           | 15,08 | 13,81  |
| `mutedForeground` / `background`          | 7,13  | 7,43   |
| `mutedForeground` / `surface`             | 6,59  | 6,88   |
| `mutedForeground` / `muted`               | 6,02  | 6,09   |
| `mutedForeground` / `accent`              | 6,31  | 6,40   |
| `primaryForeground` / `primary`           | 16,32 | 14,92  |
| `accentForeground` / `accent`             | 14,43 | 12,86  |
| `dangerForeground` / `danger`             | 6,50  | 7,46   |
| `primary` / `background`                  | 16,32 | 14,92  |
| `primary` / `surface`                     | 15,08 | 13,81  |
| `danger` / `background`                   | 6,50  | 7,46   |
| `danger` / `surface`                      | 6,01  | 6,91   |
| `danger` / `accent`                       | 5,75  | 6,43   |
| `warning` / `background`                  | 5,91  | 8,60   |
| `warning` / `surface`                     | 5,46  | 7,96   |
| `success` / `background`                  | 6,15  | 8,51   |
| `success` / `surface`                     | 5,68  | 7,88   |
| `success` / `accent`                      | 5,43  | 7,34   |
| `chartAxisLabel` / `background`           | 7,13  | 7,43   |
| `chartAxisLabel` / `surface`              | 6,59  | 6,88   |
| `chartTooltipForeground` / `chartTooltip` | 15,08 | 13,81  |
| `foreground` / `accent` (de la maqueta)   | 14,43 | 12,86  |
| `chart1` / `background` (de la maqueta)   | 6,86  | 7,65   |
| `chart2` / `background` (de la maqueta)   | 4,66  | 7,44   |
| `chart1` / `surface` (de la maqueta)      | 6,34  | 7,08   |
| `warning` / `muted` (de la maqueta)       | 4,99  | 7,05   |
| `danger` / `muted` (de la maqueta)        | 5,49  | 6,12   |
| `success` / `muted` (de la maqueta)       | 5,19  | 6,98   |
| `warning` / `accent` (de la maqueta)      | 5,22  | 7,41   |

Lo que no es texto (umbral 3, propuesta): cada color de serie y el anillo de foco.

| Color    | Sobre        | Claro | Oscuro |
| -------- | ------------ | ----- | ------ |
| `chart1` | `background` | 6,86  | 7,65   |
| `chart1` | `surface`    | 6,34  | 7,08   |
| `chart2` | `background` | 4,66  | 7,44   |
| `chart2` | `surface`    | 4,31  | 6,89   |
| `chart3` | `background` | 4,72  | 9,18   |
| `chart3` | `surface`    | 4,37  | 8,50   |
| `chart4` | `background` | 6,05  | 7,37   |
| `chart4` | `surface`    | 5,59  | 6,83   |
| `chart5` | `background` | 4,81  | 8,83   |
| `chart5` | `surface`    | 4,45  | 8,17   |
| `chart6` | `background` | 4,08  | 9,05   |
| `chart6` | `surface`    | 3,77  | 8,38   |
| `ring`   | `background` | 16,32 | 14,92  |
| `ring`   | `surface`    | 15,08 | 13,81  |

## Señal

Un tablero de instrumentos. Un solo color de marca, verde azulado, para acción, foco y selección; el armazón es gris frío y el dato vive en tarjetas con su borde. Densa y ordenada en grilla: más dato por pantalla, y la jerarquía la dan las tarjetas y los rótulos.

### Tokens del tema v2

| Token           | Hoy         | Propuesta   |
| --------------- | ----------- | ----------- |
| `radius`        | 8           | **10**      |
| `spacingUnit`   | 4           | igual       |
| `density`       | comfortable | **compact** |
| `chartFontSize` | 12          | **11**      |

| Color en claro           | Hoy         | Propuesta                |
| ------------------------ | ----------- | ------------------------ |
| `background`             | `#ffffff`   | **`#f1f4f6`**            |
| `foreground`             | `#18181b`   | **`#101820`**            |
| `surface`                | `#fafafa`   | **`#ffffff`**            |
| `surfaceForeground`      | `#18181b`   | **`#101820`**            |
| `muted`                  | `#f4f4f5`   | **`#e6ebef`**            |
| `mutedForeground`        | `#52525b`   | **`#48535f`**            |
| `primary`                | `#2563eb`   | **`#0a7369`**            |
| `primaryForeground`      | `#ffffff`   | igual                    |
| `accent`                 | `#f4f4f5`   | **`#e1f0ee`**            |
| `accentForeground`       | `#18181b`   | **`#0a4a44`**            |
| `border`                 | `#e4e4e7`   | **`#d3dae0`**            |
| `ring`                   | `#2563eb`   | **`#0a7369`**            |
| `danger`                 | `#b91c1c`   | **`#b4232c`**            |
| `dangerForeground`       | `#ffffff`   | igual                    |
| `warning`                | `#b45309`   | **`#975400`**            |
| `success`                | `#15803d`   | **`#2b7230`**            |
| `chart1`                 | `#2563eb`   | **`#0a7369`**            |
| `chart2`                 | `#16a34a`   | **`#bb6915`**            |
| `chart3`                 | `#d97706`   | **`#3d63b8`**            |
| `chart4`                 | `#9333ea`   | **`#a13d6f`**            |
| `chart5`                 | `#0891b2`   | **`#6e8a1f`**            |
| `chart6`                 | `#db2777`   | **`#6a5aa8`**            |
| `shadow`                 | `#09090b1f` | **`#10182014`**          |
| `chartSequential1`       | `#dbeafe`   | **`#dcefec`**            |
| `chartSequential2`       | `#93c5fd`   | **`#9fd3cc`**            |
| `chartSequential3`       | `#3b82f6`   | **`#4fab9f`**            |
| `chartSequential4`       | `#1d4ed8`   | **`#0f7f74`**            |
| `chartSequential5`       | `#1e3a8a`   | **`#064640`**            |
| `chartDiverging1`        | `#b91c1c`   | **`#a8541a`**            |
| `chartDiverging2`        | `#f87171`   | **`#e2ab78`**            |
| `chartDiverging3`        | `#e4e4e7`   | **`#e6ebef`**            |
| `chartDiverging4`        | `#60a5fa`   | **`#79c0b6`**            |
| `chartDiverging5`        | `#1d4ed8`   | **`#0a7369`**            |
| `chartAxis`              | `#e4e4e7`   | `#d3dae0` (sigue a otro) |
| `chartAxisLabel`         | `#52525b`   | `#48535f` (sigue a otro) |
| `chartGrid`              | `#e4e4e7`   | `#d3dae0` (sigue a otro) |
| `chartTooltip`           | `#fafafa`   | `#ffffff` (sigue a otro) |
| `chartTooltipForeground` | `#18181b`   | `#101820` (sigue a otro) |
| `chartTooltipBorder`     | `#e4e4e7`   | `#d3dae0` (sigue a otro) |

| Color en oscuro          | Hoy         | Propuesta                |
| ------------------------ | ----------- | ------------------------ |
| `background`             | `#09090b`   | **`#0b1015`**            |
| `foreground`             | `#fafafa`   | **`#e4ebf1`**            |
| `surface`                | `#18181b`   | **`#131b22`**            |
| `surfaceForeground`      | `#fafafa`   | **`#e4ebf1`**            |
| `muted`                  | `#27272a`   | **`#1c262f`**            |
| `mutedForeground`        | `#a1a1aa`   | **`#9eabb7`**            |
| `primary`                | `#3b82f6`   | **`#34c2b1`**            |
| `primaryForeground`      | `#09090b`   | **`#04201c`**            |
| `accent`                 | `#27272a`   | **`#10302c`**            |
| `accentForeground`       | `#fafafa`   | **`#c6f1ea`**            |
| `border`                 | `#27272a`   | **`#25313b`**            |
| `ring`                   | `#3b82f6`   | **`#34c2b1`**            |
| `danger`                 | `#f87171`   | **`#ff8a85`**            |
| `dangerForeground`       | `#09090b`   | **`#2a0608`**            |
| `warning`                | `#f59e0b`   | **`#f0b552`**            |
| `success`                | `#22c55e`   | **`#73cd7c`**            |
| `chart1`                 | `#60a5fa`   | **`#34c2b1`**            |
| `chart2`                 | `#4ade80`   | **`#f0a052`**            |
| `chart3`                 | `#fbbf24`   | **`#7f9ff0`**            |
| `chart4`                 | `#c084fc`   | **`#e47fb0`**            |
| `chart5`                 | `#22d3ee`   | **`#a9c74f`**            |
| `chart6`                 | `#f472b6`   | **`#ab9cf0`**            |
| `shadow`                 | `#00000080` | igual                    |
| `chartSequential1`       | `#1e3a8a`   | **`#0e2e2a`**            |
| `chartSequential2`       | `#1d4ed8`   | **`#145a52`**            |
| `chartSequential3`       | `#3b82f6`   | **`#1f8c7f`**            |
| `chartSequential4`       | `#93c5fd`   | **`#4fc2b4`**            |
| `chartSequential5`       | `#dbeafe`   | **`#b4ece4`**            |
| `chartDiverging1`        | `#f87171`   | **`#f0a052`**            |
| `chartDiverging2`        | `#b91c1c`   | **`#8a5a2c`**            |
| `chartDiverging3`        | `#27272a`   | **`#25313b`**            |
| `chartDiverging4`        | `#1d4ed8`   | **`#1f7f74`**            |
| `chartDiverging5`        | `#60a5fa`   | **`#34c2b1`**            |
| `chartAxis`              | `#27272a`   | `#25313b` (sigue a otro) |
| `chartAxisLabel`         | `#a1a1aa`   | `#9eabb7` (sigue a otro) |
| `chartGrid`              | `#27272a`   | `#25313b` (sigue a otro) |
| `chartTooltip`           | `#18181b`   | `#131b22` (sigue a otro) |
| `chartTooltipForeground` | `#fafafa`   | `#e4ebf1` (sigue a otro) |
| `chartTooltipBorder`     | `#27272a`   | `#25313b` (sigue a otro) |

### Escalas del código (no cambian el esquema)

| Qué                                                    | Hoy                                  | Propuesta                                                                                                                                                        |
| ------------------------------------------------------ | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Alto táctil en teléfono (`componentSizes.touchHeight`) | sigue a la densidad: 36 en compacta  | 44 en teléfono aunque el tema sea compacto (regla 9); la densidad compacta vale de tableta para arriba                                                           |
| Sombra de tarjeta (`shadowScale.raised`)               | y 1, desenfoque 4                    | y 1, desenfoque 2, más el borde de 1 px                                                                                                                          |
| Rótulo de tarjeta (`textScale`, paso nuevo `label`)    | no hay; el menor es `caption`, 12/16 | 11/16, peso 600, en mayúsculas con espaciado 0,04 em                                                                                                             |
| Gráfico de series (capa sobre ECharts)                 | sin fijar                            | grilla horizontal en `chartGrid`, área bajo la serie actual (relleno de `chart1` al 12 %), meta como línea escalonada en `chart2`, leyenda arriba a la izquierda |
| Tabla                                                  | encabezado sobre `muted`             | encabezado fijo sobre `muted`, filas alternadas sobre `background`, barra de cumplimiento en la celda                                                            |

### Pasos de texto nuevos (`textScale`)

- Ninguno anotado.

### Tokens que el esquema no tiene

- Ninguno obligatorio. Señal quedaría mejor con un fondo propio para la barra lateral (`navigation` y `navigationForeground`), distinto de `surface`; sin él usa `surface` con borde. Pedirlo sería la versión 3 del tema.

### Contraste (regla del ADR 0050: 4,5 para texto)

| Par                                       | Claro | Oscuro |
| ----------------------------------------- | ----- | ------ |
| `foreground` / `background`               | 16,20 | 15,88  |
| `foreground` / `surface`                  | 17,89 | 14,45  |
| `foreground` / `muted`                    | 14,91 | 12,76  |
| `surfaceForeground` / `surface`           | 17,89 | 14,45  |
| `mutedForeground` / `background`          | 7,10  | 8,15   |
| `mutedForeground` / `surface`             | 7,84  | 7,42   |
| `mutedForeground` / `muted`               | 6,53  | 6,55   |
| `mutedForeground` / `accent`              | 6,68  | 6,05   |
| `primaryForeground` / `primary`           | 5,72  | 7,73   |
| `accentForeground` / `accent`             | 8,62  | 11,59  |
| `dangerForeground` / `danger`             | 6,53  | 8,18   |
| `primary` / `background`                  | 5,18  | 8,64   |
| `primary` / `surface`                     | 5,72  | 7,87   |
| `danger` / `background`                   | 5,91  | 8,39   |
| `danger` / `surface`                      | 6,53  | 7,64   |
| `danger` / `accent`                       | 5,56  | 6,23   |
| `warning` / `background`                  | 5,30  | 10,40  |
| `warning` / `surface`                     | 5,86  | 9,47   |
| `success` / `background`                  | 5,35  | 9,78   |
| `success` / `surface`                     | 5,91  | 8,90   |
| `success` / `accent`                      | 5,04  | 7,26   |
| `chartAxisLabel` / `background`           | 7,10  | 8,15   |
| `chartAxisLabel` / `surface`              | 7,84  | 7,42   |
| `chartTooltipForeground` / `chartTooltip` | 17,89 | 14,45  |
| `primary` / `accent` (de la maqueta)      | 4,88  | 6,41   |
| `foreground` / `accent` (de la maqueta)   | 15,25 | 11,78  |
| `chart1` / `surface` (de la maqueta)      | 5,72  | 7,87   |
| `warning` / `muted` (de la maqueta)       | 4,88  | 8,36   |
| `danger` / `muted` (de la maqueta)        | 5,44  | 6,75   |
| `success` / `muted` (de la maqueta)       | 4,92  | 7,86   |
| `warning` / `accent` (de la maqueta)      | 4,99  | 7,72   |

Lo que no es texto (umbral 3, propuesta): cada color de serie y el anillo de foco.

| Color    | Sobre        | Claro | Oscuro |
| -------- | ------------ | ----- | ------ |
| `chart1` | `background` | 5,18  | 8,64   |
| `chart1` | `surface`    | 5,72  | 7,87   |
| `chart2` | `background` | 3,70  | 8,97   |
| `chart2` | `surface`    | 4,08  | 8,16   |
| `chart3` | `background` | 5,17  | 7,39   |
| `chart3` | `surface`    | 5,71  | 6,72   |
| `chart4` | `background` | 5,57  | 7,24   |
| `chart4` | `surface`    | 6,15  | 6,59   |
| `chart5` | `background` | 3,57  | 9,98   |
| `chart5` | `surface`    | 3,95  | 9,08   |
| `chart6` | `background` | 5,22  | 7,96   |
| `chart6` | `surface`    | 5,77  | 7,24   |
| `ring`   | `background` | 5,18  | 8,64   |
| `ring`   | `surface`    | 5,72  | 7,87   |
