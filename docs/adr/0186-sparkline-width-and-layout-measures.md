# 0186. El grosor de la chispa y las medidas de disposición de los widgets, en las escalas del tema

Fecha: 2026-11-27. Estado: aceptada, revisada. Arreglo (N3), antes de la tarea 13. No
toca rutas sensibles: el cambio está en `packages/core/src/theme-scales.ts`,
`apps/web/src/lib/theme-css.ts`, `apps/web/src/lib/token-catalog.ts`, `apps/web/src/app/globals.css`,
`packages/widgets-kit/src/`, `packages/widget-kpi-row/src/`, `packages/widget-kpi-card/src/`, los
textos del catálogo de tokens y sus pruebas. El esquema del tema no cambia.

## Qué pasaba

La tarea 12 (ADR 0173) dejó en los widgets de indicadores medidas que no salían del tema:

- **La chispa** (la línea del minigráfico) iba en 1 px (`--mx-border-thin`): la maqueta Tinta la
  aprobó en 1,25 px (`packages/core/fixtures/theme/tinta-values.md`), y el tema solo tenía grosores de 1 y 2.
- **Dos medidas de disposición escritas en clases:** el ancho mínimo de una columna de la fila de
  indicadores (`minmax(min(100%,10rem),1fr)`) y los anchos de celda desde los que crece la cifra
  dentro del medidor (`@min-[10rem]:` y `@3xs:`, que en Tailwind vale 16 rem).
- **Dos grosores escritos que el ADR 0173 no nombraba** (revisión, K6b): la línea entre
  indicadores de la fila (`w-px`) y el trazo de la flecha de la variación (`stroke-2`). El ADR
  decía «no hay grosor escrito a mano», y no era cierto.

Nada impedía que los widgets de las tareas 13 a 18 escribieran los suyos.

## Decisión

### 1. Van a las escalas del tema, no al documento guardado

El ADR 0141 (punto 1) ya lo decidió: el documento guardado tiene solo lo semántico que un espacio
puede cambiar (colores, radio base, unidad de espacio, densidad y letras); las escalas y las
medidas de componente viven en `packages/core/src/theme-scales.ts` y salen compiladas, con el tema
de cada petición, como variables `--mx-*` (`themeCss`). Los grosores de borde ya estaban ahí. Así
un token de componente nuevo no obliga a una versión nueva del documento: **el tema guardado no
cambia de forma, no hay versión 3 ni conversión**, y `packages/core/schemas/` no se toca. El tema
de fábrica las trae porque toda hoja compilada las trae, guardado o no.

El issue y el encargo decían «tema guardado»; el orquestador aclaró el 27-nov-2026 que eran las
escalas del tema. Si algún día un espacio tiene que poder cambiar el grosor de su chispa, eso es un
cambio del ADR 0141, con su propia versión del esquema y su conversión, no de este arreglo.

### 2. Los nombres y en qué escala va cada uno

| Escala (`theme-scales.ts`)    | Valor       | Px   | Sale como                                    | Se usa con                                          |
| ----------------------------- | ----------- | ---- | -------------------------------------------- | --------------------------------------------------- |
| `strokeScale` (nueva)         | `spark`     | 1,25 | `--mx-stroke-spark: 1.25px`                  | `stroke-(length:--mx-stroke-spark)`                 |
| `strokeScale` (nueva)         | `icon`      | 2    | `--mx-stroke-icon: 2px`                      | `stroke-(length:--mx-stroke-icon)`                  |
| `layoutScale` (nueva)         | `columnMin` | 160  | `--mx-layout-column-min: 10rem`              | `minmax(min(100%,var(--mx-layout-column-min)),1fr)` |
| `cellBreakpointScale` (nueva) | `sm`        | 160  | `--container-cell-sm: 10rem` (`globals.css`) | `@cell-sm:`                                         |
| `cellBreakpointScale` (nueva) | `md`        | 256  | `--container-cell-md: 16rem` (`globals.css`) | `@cell-md:`                                         |
| `borderScale` (ya estaba)     | `thin`      | 1    | `--mx-border-thin: 1px`                      | `before:w-(--mx-border-thin)`                       |

`sizePrimitives` suma 160 y 256. El catálogo de tokens suma dos grupos, «Trazos de dibujo» y
«Disposición dentro de una celda» (claves `settings.appearance.catalog.groups.strokes` y
`.layout`), y su prueba exige que cada valor de cada escala nueva aparezca en los dos modos.

**Por qué un grosor aparte y no un paso de `borderScale`.** `borderScale` es una lista cerrada de
bordes de caja (`thin`, `thick`) y del foco, y un borde de caja va en píxeles enteros: con 1,25 px
el navegador lo redondea o lo dibuja borroso. Un trazo de SVG se suaviza y admite fracciones. Un
paso `borderScale.spark` habría dado además `--mx-border-spark`, el nombre de un borde. Por eso
`strokeScale` es otra escala, la de lo que se dibuja con trazo. La flecha de la variación entra ahí
(`icon`) porque su trazo va en unidades del dibujo y crece con el ícono, como el de los íconos de
`@mixto/ui` (`lucide-react`, 2 por defecto): no es un borde de 2 px. Con `stroke-width: 2px` en un
SVG, el píxel de CSS es la unidad del dibujo, así que se ve igual que con `stroke-2`.

**Por qué los anchos de celda no son variables.** Una consulta `@container`, como una `@media`, no
puede leer una variable CSS. Pasa lo mismo que con `breakpointScale` (ADR 0141, punto 7): un tema no
los cambia, `globals.css` los repite como `--container-cell-*` y una prueba compara las dos listas.
Se llaman `cell-*` y no `sm`/`md` sueltos porque Tailwind ya tiene `--container-sm` (24 rem) y los
usa la app para los anchos máximos (`max-w-sm`); estos son los puntos de quiebre de **una celda**.
`--container-*` no se borra: la app usa esos anchos en 26 líneas de 19 archivos
(`git grep -c -E 'max-w-(3xs|2xs|xs|sm|md|lg|xl|[2-7]xl)' -- apps/web/src packages/ui/src`, sumando
la cuenta de cada archivo).

**Por qué `columnMin` y no `indicatorColumn`.** Es la medida de cualquier widget que pone sus
partes lado a lado y las parte en renglones cuando no caben (regla 8 de diseño del ADR 0173); hoy
la usa la fila de indicadores, y una tabla de viñetas o una leyenda podrían usarla igual.

### 3. Lo que no cambia de la medida, y lo que sí

- La cifra del medidor crece en los mismos anchos que antes (10 rem y 16 rem); la columna de la
  fila sigue en 10 rem; la línea entre indicadores sigue en 1 px; la flecha sigue con trazo 2 en su
  dibujo de 14. **Lo único que cambia a la vista es la chispa: de 1 a 1,25 px.**
- El medidor y el punto final de la chispa siguen con la unidad de espacio (`--spacing`, 5 px):
  no se escriben a mano.

### 4. Una regla que mira todo widget, sobre el CSS que compila

La regla no mira nombres de clase sino el CSS que Tailwind compila de ellas, así que vale para
cualquier clase de las familias de medida y de consulta de contenedor de Tailwind. Ningún nombre
se la salta. Vive en `apps/web/src/lib/theme-tailwind.test.ts`, en la prueba «los widgets no
escriben medidas: se mira el CSS que compilan sus clases». Va en la app porque necesita Tailwind y
`globals.css`, que son de la app; `@mixto/widgets-kit` no declara Tailwind.

Toma cada palabra de cada texto entre comillas de `packages/widget-*/src` y de
`packages/widgets-kit/src` (sin las pruebas ni los comentarios) y la compila con un compilador
nuevo, igual al de la app. En lo que sale dentro de `@layer utilities`, da rojo con:

- **un largo escrito** en una declaración, con cualquier unidad de largo de CSS (`px`, `rem`, `em`,
  `lh`, `ch`, `cm`, `mm`, `in`, `pt`, las de ventana con `s`, `l` o `d` delante y las de contenedor
  `cq*`). Lo ven `w-px`, `border-2`, `border-b`, `ring-1`, `ring-offset-2`, `outline-offset-2`,
  `w-[3cqw]` y `minmax(…,10rem)`. Un largo de cero (`m-0`) no es una medida.
- **una variable que no es del tema**: solo valen `--mx-*`, `--tw-*` (las de Tailwind) y `--spacing`.
  Lo ven `max-w-xs`, `basis-xs`, `columns-xs` y `w-(--container-3xs)`, que leen
  `--container-*`.
- **un grosor de trazo que no es una variable** (`stroke-2` da `stroke-width: 2`, sin unidad).
- **una consulta `@container` con un ancho que no es de `cellBreakpointScale`**, o una `@media`
  con uno que no es de `breakpointScale`.

Además, en lo escrito: **todo punto de quiebre de contenedor** (`@x:`, `@min-x:`, `@max-x:`, también
detrás de otra variante) **tiene que ser `cell-<paso>` con un paso de la escala**. Así da rojo
`@cell-lg:`, que no genera nada y no se vería en el CSS, y también `@max-3xs:`, aunque su ancho
(16 rem) coincida con el de `cell-md`.

La única excepción es `sr-only`: su cuadro de 1 px esconde un texto a la vista y lo deja al lector
de pantalla. No es una medida de la página.

La prueba comprueba primero que ve las clases de los widgets (`@container`, `font-figure`), y
después que las que leen las escalas nuevas salen con su variable o su ancho de celda. Cada forma
escrita a mano tiene su caso, que da rojo: las de antes y las que la revisión vio pasar.
Las del tema tienen otro caso, que pasa. Con los widgets de main da rojo en las cinco medidas
(`10rem` de la fila, `w-px`, `stroke-2`, y `@min-[10rem]` y `@3xs` de la cifra). Un widget nuevo
queda cubierto sin copiar nada.

Lo que no es una clase lo sigue mirando `packages/widgets-kit/src/rules.test.ts`: el grosor o el
tamaño de un dibujo escrito como atributo (`strokeWidth`, `stroke-width`, `width`, `height`), que
no pasa por el CSS.

`apps/web/src/lib/theme-tailwind.test.ts` suma dos pruebas: toda variable `--mx-*` que nombra un
widget o la pieza común la escribe el tema (una clase como `stroke-(length:--mx-stroke-spark)` no
lleva `var(`, así que la prueba de la app no la veía), y los `--container-cell-*` de `globals.css`
son los de `cellBreakpointScale`, cada uno con su variante compilada.

`packages/core/src/theme-tinta.test.ts` ata los valores a la maqueta: `strokeScale.spark` es el
grosor de la fila «Chispa de un indicador» de `values.md`, y `layoutScale.columnMin` es el ancho
de la regla `.kpis` de `tinta.html`. Los anchos de celda de la cifra del medidor no están en la
maqueta (el medidor no está en ella, ADR 0173): son los de antes.

## Qué se supone, y qué pasa si falla

- **Que el navegador dibuja un trazo de SVG de 1,25 px con `vector-effect: non-scaling-stroke`.**
  Las capturas de después lo muestran (ver el PR). Si un navegador lo redondeara, se vería en 1 px
  como antes; no se pierde nada.
- **Que Tailwind compila `@cell-sm:` como `@container (width >= 10rem)`.** Lo comprueba
  `theme-tailwind.test.ts` contra el compilador de verdad.
- **Que las clases de un widget están escritas enteras entre comillas.** La regla compila cada
  palabra de cada texto entre comillas, que es también lo que lee Tailwind. Una clase que se arme
  pegando trozos (`` `stroke-${n}` ``) no la genera Tailwind, y tampoco la ve la regla. Si la regla
  deja de ver las clases de los widgets, su primera comprobación da rojo.

## Para las tareas que siguen

- **Tareas 13 a 18:** un trazo de dibujo va con `strokeScale` (si necesitas otro grosor, súmalo
  ahí con su nombre y su razón, no lo escribas); un borde, con `borderScale`; las partes lado a lado,
  con `--mx-layout-column-min`; lo que cambia con el ancho de la celda, con `@cell-sm:`/`@cell-md:`
  sobre `@container`. Un punto de quiebre de celda nuevo va en `cellBreakpointScale` y en
  `globals.css`, en el mismo PR (la prueba los compara).
- La regla 6 de diseño del ADR 0173 («Grosores del tema») pasa a ser: `--mx-border-thin`,
  `--mx-border-thick`, `--mx-stroke-spark`, `--mx-stroke-icon` o la unidad de espacio.
- **Ideas, no defectos:** el avance del medidor y el punto final de la chispa usan la unidad de
  espacio como grosor, así que cambian si un espacio cambia su unidad (de 3 a 6 px). Si eso no se
  quiere, son dos valores más de `strokeScale` (`gaugeProgress`, `sparkDot`). Los gráficos con
  ejes de la tarea 13 tienen los suyos en `values.md` (2,25 y 1,5 px): van en la capa de gráficos,
  que recibe números, no en estas clases.

## Cambios de la revisión

Revisó: Opus, esfuerzo alto, el 27-nov-2026. Sin graves: el código no cambia con la revisión.

Lo que se comprobó y se sostiene:

- **La regla da rojo con el código de main** en las cuatro líneas con las cinco medidas, devolviendo
  a main solo `figure.tsx`, `delta.tsx` y los dos `component.tsx` («1 failed | 6 passed»).
- **Las dos listas de los anchos de celda están atadas en los dos sentidos:** cambiar solo
  `--container-cell-md` en `globals.css` (a 15 rem) o solo `cellBreakpointScale.md` (a 160) da
  rojo en «los puntos de quiebre de la celda son los de la escala».
- **Todo tema guardado trae las variables nuevas:** un tema de versión 2 con colores, radio y unidad
  propios, uno de versión 1, uno vacío y uno con un color ilegible compilan con
  `--mx-stroke-spark: 1.25px`, `--mx-stroke-icon: 2px` y `--mx-layout-column-min: 10rem`, y el
  catálogo muestra los dos grupos en claro y en oscuro. No dependen de lo guardado: salen de
  `theme-scales.ts`.
- **Las capturas:** las ocho de main contra las del PR dan las mismas cifras de píxeles distintos
  (2028, 2002, 1604 y 1589, iguales en es y en en), todas en la franja de los minigráficos; la
  fila, la flecha y los medidores no cambian.

Lo que quedó como menor (no se arregla aquí; el orquestador lo vuelve issue):

- La regla de medidas es una lista de nombres y se le escapan formas que Tailwind compila a una
  medida propia: `@max-3xs:`, `@max-sm:` y `@min-xs:` (puntos de quiebre de contenedor de
  Tailwind, no de la celda), `basis-xs`, `columns-xs` y `w-(--container-3xs)` (anchos de
  contenedor), `ring-offset-2` y `outline-offset-2`, y largos en `cqw`, `dvh`, `svh`, `lh`, `cm`,
  `mm` o `in`. Lo de arriba («un punto de quiebre de celda que no es del tema») no es del todo
  cierto hasta que la regla mire el CSS compilado y no los nombres.
- Un `@cell-lg:` que no está en `cellBreakpointScale` no genera nada y ninguna prueba lo ve.
- El README de las capturas dice que el guion de la comparación está en el PR, y el PR solo lo
  describe.

Lo que vuelve cuando la compuerta deje de tomar `auto-fit` por una prueba aislada: las dos líneas
de `rules.test.ts` con `repeat(4,…)` vuelven a `repeat(auto-fit,…)`, la forma que usan los
widgets, y la expresión de `theme-tinta.test.ts` vuelve a pedir `repeat(auto-fit,` en la regla
`.kpis` de la maqueta en lugar de aceptar cualquier cosa antes de `minmax`.

### Los tres menores, arreglados en el mismo PR (27-nov-2026)

El orquestador los dejó en este PR y no en un issue, porque son defectos de él.

1. **La regla era una lista de nombres.** Ahora mira el CSS compilado (punto 4). Cada ejemplo que la
   revisión vio pasar tiene su caso, y cada uno da rojo: `@max-3xs:`, `@max-sm:`, `@min-xs:`,
   `md:@max-3xs:`, `basis-xs`, `columns-xs`, `w-(--container-3xs)`, `ring-offset-2`,
   `outline-offset-2`, `w-[3cqw]`, `h-[10dvh]`, `mt-[2lh]` y `w-[5mm]`. `LITERAL_LENGTH` y
   `HAND_MEASURE` se borraron de `rules.test.ts`.
2. **`@cell-lg:` no se veía.** Un punto de quiebre de contenedor con un nombre que no es de
   `cellBreakpointScale` da rojo, aunque no genere nada (`@cell-lg:block` y `@max-cell-xl:hidden`).
3. **El guion de la comparación no estaba en el PR.** Ahora van enteros en el cuerpo el
   recorrido temporal que guarda la caja de cada minigráfico y los dos guiones con `sharp`, y el
   README de las capturas dice eso.

**`auto-fit` volvió (27-nov-2026).** Otro cambio arregló la compuerta, que ya no toma `auto-fit` por una
prueba aislada. Los casos de `apps/web/src/lib/theme-tailwind.test.ts` vuelven a escribir
`repeat(auto-fit,…)`, la forma que usan los widgets: ahí fueron a parar las dos líneas de
`rules.test.ts`. La expresión de `theme-tinta.test.ts` vuelve a pedir `repeat(auto-fit,` en la
regla `.kpis` de la maqueta.
