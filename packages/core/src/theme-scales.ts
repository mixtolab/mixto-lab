/**
 * Las escalas del sistema de diseño (ADR 0141). Hay tres niveles:
 *
 * 1. **Primitivos:** la escala cruda de colores, tamaños y pesos. Ningún componente los lee y no
 *    salen como variables CSS; solo alimentan a los otros dos niveles.
 * 2. **Semánticos:** lo que tiene un papel (texto de cuerpo, capa de un menú, movimiento rápido).
 *    Los de color y los pocos que un tema puede cambiar están en `theme.ts`; los demás, aquí.
 * 3. **De componente:** medidas y colores de una pieza concreta (el alto de una fila de tabla).
 *
 * Los valores son datos, no texto CSS: quien compila arma el texto (`apps/web/src/lib/theme-css.ts`)
 * y la capa de gráficos recibe números.
 *
 * Los valores son los del sistema de diseño aprobado el 26-dic-2026 (ADR 0222): colores crudos,
 * letra, pesos y esquinas. Las alturas de control son las del ADR 0292 y las medidas de los
 * gráficos siguen siendo las del ADR 0214.
 */

export const colorPrimitives = {
  /** Neutros cálidos, de claro a oscuro: la hoja, los velos, las líneas y la tinta. */
  neutral: {
    0: "#ffffff",
    50: "#f4f3f0",
    75: "#f0efec",
    100: "#efeeea",
    125: "#efede8",
    150: "#eeede9",
    175: "#eceae5",
    200: "#e9e7e2",
    300: "#dad7d0",
    350: "#b5b2ab",
    400: "#9a968f",
    450: "#928e86",
    500: "#6d6a64",
    550: "#6b6760",
    600: "#57544e",
    700: "#3a3936",
    750: "#383835",
    775: "#2d2d2b",
    800: "#2c2b29",
    825: "#2a2a28",
    875: "#1d1d1c",
    900: "#1d1c1a",
    925: "#1a1a19",
    950: "#151514",
  },
  /** El acento de fábrica, la serie 1, la rampa de cantidad y el brazo «sobre». */
  indigo: {
    100: "#c3c9f9",
    150: "#c5cbf4",
    250: "#98a2ea",
    300: "#8e9af3",
    350: "#7481ea",
    400: "#5c69d4",
    450: "#5865d0",
    500: "#4b5bd6",
    600: "#414db4",
    700: "#2b3481",
    800: "#2d356f",
  },
  /** El brazo «bajo» de la paleta de dos sentidos, la baja y la falla. */
  red: { 200: "#e2968d", 300: "#e57d70", 600: "#b23c30", 700: "#8f433b" },
  teal: { 450: "#17998c", 500: "#17a596" },
  orange: { 450: "#e0762f", 500: "#de7a33" },
  pink: { 450: "#d2467f", 500: "#c2478a" },
  amber: { 300: "#d8a443", 450: "#d69a12", 500: "#c29418", 700: "#8f5e0e" },
  green: { 300: "#5cba86", 500: "#3b8f3e", 600: "#1f8a4c", 700: "#25754b" },
  /** Colores de sombra: llevan su transparencia. Solo para lo que flota; la hoja no la lleva. */
  shade: { soft: "#1c191429", deep: "#00000080" },
} as const;

/** Tamaños en píxeles. */
export const sizePrimitives = {
  0: 0,
  1: 1,
  2: 2,
  4: 4,
  8: 8,
  12: 12,
  13: 13,
  14: 14,
  15: 15,
  16: 16,
  18: 18,
  20: 20,
  22: 22,
  24: 24,
  26: 26,
  28: 28,
  30: 30,
  32: 32,
  23: 23,
  34: 34,
  36: 36,
  40: 40,
  44: 44,
  48: 48,
  56: 56,
  60: 60,
  64: 64,
  160: 160,
  256: 256,
  448: 448,
} as const;

export const weightPrimitives = { 400: 400, 500: 500, 600: 600 } as const;

const px = sizePrimitives;

/**
 * Texto por su papel: tamaño y alto de línea en píxeles (se compilan a `rem`). `tracking` es el
 * espaciado entre letras en `em`, en los pasos que lo llevan.
 */
export const textScale = {
  /** Etiqueta: ejes, encabezados de columna, notas. */
  caption: { size: px[12], line: px[16] },
  /** Apoyo: la línea que acompaña a un título o a una cifra. */
  support: { size: px[13], line: px[20] },
  /** Texto. */
  body: { size: px[14], line: px[20] },
  /** Título de pieza. */
  bodyLarge: { size: px[15], line: px[22] },
  /** Título de sección. */
  subtitle: { size: px[18], line: px[26], tracking: -0.01 },
  heading: { size: px[20], line: px[28], tracking: -0.01 },
  /** Título de página. */
  title: { size: px[23], line: px[28], tracking: -0.022 },
  /** Cifra: la de un indicador. */
  displaySmall: { size: px[28], line: px[34], tracking: -0.025 },
  /** Cifra principal: una sola por página. */
  display: { size: px[44], line: px[48], tracking: -0.035 },
} as const;

export const fontWeightScale = {
  regular: weightPrimitives[400],
  emphasis: weightPrimitives[500],
  strong: weightPrimitives[600],
  /** Las cifras y los títulos de página y de sección. */
  figure: weightPrimitives[600],
} as const;

/** Cómo se dibujan las cifras de una columna de números: todas del mismo ancho. */
export const NUMERIC_VARIANT = "tabular-nums";

/**
 * Pasos de la escala de espaciado, en múltiplos de la unidad del tema (`spacingUnit`). Las clases
 * de espacio y de tamaño (`p-4`, `gap-2`, `h-10`) son múltiplos de esa unidad.
 */
export const spacingSteps = [1, 2, 3, 4, 6, 8, 10, 12, 16] as const;

/** Radios, como múltiplo del radio base del tema. `pill` es fijo: media luna en los extremos. */
export const radiusScale = { small: 0.5, base: 1, large: 1.5 } as const;
// Con el radio de fábrica (6) dan 3 en una marca de dato, 6 en un control y 9 en una hoja.
export const RADIUS_PILL = 9999;
/**
 * El radio del panel del analista y de las hojas. Es fijo: no sigue al radio base del tema, que en
 * el de fábrica es tan chico que no daría esquinas redondas (ADR 0146).
 */
export const RADIUS_PANEL = sizePrimitives[16];

/** Geometría de las sombras en píxeles; el color es el token `shadow` del tema. */
export const shadowScale = {
  raised: { y: px[1], blur: px[4], spread: px[0] },
  floating: { y: px[8], blur: px[24], spread: px[0] },
} as const;

export const borderScale = {
  thin: px[1],
  thick: px[2],
  focusWidth: px[2],
  focusOffset: px[2],
} as const;

/**
 * Grosores de lo que se dibuja con trazo (un SVG), en píxeles. No son pasos de `borderScale`:
 * un borde de caja va en píxeles enteros, y un trazo de SVG se suaviza y admite fracciones
 * (ADR 0186). Salen como `--mx-stroke-*` y se usan con `stroke-(length:--mx-stroke-…)`.
 */
export const strokeScale = {
  /** La línea del minigráfico de un indicador. */
  spark: 1.5,
  /** La línea de un gráfico. */
  line: px[2],
  /**
   * El trazo de un ícono dibujado a mano (la flecha de una variación). Va en unidades del dibujo:
   * sin `vector-effect`, crece con el ícono, como el de los íconos de `@mixto/ui`.
   */
  icon: px[2],
} as const;

/**
 * Medidas de disposición dentro de una celda, en píxeles (se compilan a `rem`). Salen como
 * `--mx-layout-*`.
 */
export const layoutScale = {
  /**
   * El ancho mínimo de una columna cuando un widget pone sus partes lado a lado (los indicadores
   * de una fila): con menos, se parten en renglones. Es el de la maqueta Tinta.
   */
  columnMin: px[160],
} as const;

/**
 * Las medidas de un gráfico (ADR 0198, «Reglas de los gráficos»). Son datos: la capa de gráficos
 * las lee como números, y lo que se dibuja con cajas (la barra de avance) las recibe como
 * variables `--mx-chart-*`.
 */
export const chartScale = {
  /** El grosor de una línea, con uniones redondas. */
  lineWidth: px[2],
  /** El punto al final de una línea: su radio y el anillo del color de la hoja que lo rodea. */
  endPointRadius: px[4],
  endPointRing: px[2],
  /** Cuánto se ve el relleno bajo una línea, de 0 a 1. */
  areaOpacity: 0.1,
  /** La serie del período con que se compara: el mismo color, más apagada y más fina. */
  comparedOpacity: 0.45,
  comparedLineWidth: 1.5,
  /** El ancho máximo de una barra y el radio de la punta del dato; la base va recta sobre el eje. */
  barMaxWidth: px[40],
  barRadius: px[4],
  /** El aire entre barras vecinas y entre las partes de un total. */
  markGap: px[2],
  /** Cuántos tramos busca un eje de valores: unas cinco marcas. */
  valueTicks: 4,
  /** El alto de una barra de avance y de su carril. */
  trackHeight: px[8],
  /** Between the end of a line and the value written there. */
  endLabelGap: px[8],
  /** The most of a chart's width that value may take; a longer one is not written. */
  endLabelShare: 0.3,
} as const;

/**
 * Anchos de una celda (su contenedor) donde cambia lo de adentro, en píxeles: los puntos de
 * quiebre de la celda, no de la ventana. Una consulta `@container` tampoco puede leer una
 * variable CSS, así que `globals.css` los repite como `--container-cell-*` (una prueba compara) y
 * se usan con `@cell-sm:`, `@cell-md:` y `@cell-lg:`. La cifra dentro del medidor usa `title` por
 * debajo de `sm`, `displaySmall` desde `sm` y `display` desde `md`; la dona pone su lista al lado
 * desde `lg`, donde caben el anillo y los nombres enteros con su cifra.
 */
export const cellBreakpointScale = { sm: px[160], md: px[256], lg: px[448] } as const;

/** Duraciones en milisegundos. Con movimiento reducido todas valen cero. */
export const durationScale = { fast: 100, base: 150, slow: 300, pulse: 2000 } as const;

/** Curvas, como los cuatro puntos de una Bézier cúbica. */
export const easingScale = {
  standard: [0.4, 0, 0.2, 1],
  enter: [0, 0, 0.2, 1],
  exit: [0.4, 0, 1, 1],
  pulse: [0.4, 0, 0.6, 1],
} as const;

/**
 * Anchos de ventana en píxeles donde cambia la disposición. Una consulta `@media` no puede leer
 * una variable CSS, así que un tema no los cambia y `globals.css` los repite (una prueba compara).
 */
export const breakpointScale = { sm: 640, md: 768, lg: 1024, xl: 1280 } as const;

/** Capas, de abajo arriba. */
export const layerScale = { base: 0, sticky: 10, nav: 20, overlay: 30, popover: 50 } as const;

export const DENSITIES = ["comfortable", "compact"] as const;
export type Density = (typeof DENSITIES)[number];

/**
 * Medidas de componente en píxeles, por densidad. Los controles toman las alturas de la muestra
 * aprobada (ADR 0292): 32 el de un formulario, una acción o un filtro y 28 el chico de una barra
 * («Nuevo», «Columnas»). Con la densidad compacta, cada uno baja un paso de 4 (28 y 24).
 */
export const componentSizes = {
  controlHeight: { comfortable: px[32], compact: px[28] },
  /** El control chico: botones de una barra de herramientas. */
  controlSmallHeight: { comfortable: px[28], compact: px[24] },
  controlPaddingX: { comfortable: px[12], compact: px[8] },
  /** Lo que se toca con el dedo en el armazón: menús, selector de espacio, navegación. */
  touchHeight: { comfortable: px[44], compact: px[36] },
  navBarHeight: { comfortable: px[64], compact: px[64] },
  /** Una pestaña de una barra en escritorio; en teléfono, lo que se toca con el dedo. */
  tabHeight: { comfortable: px[36], compact: px[32] },
  tableRowHeight: { comfortable: px[44], compact: px[40] },
  tableCellPaddingX: { comfortable: px[12], compact: px[8] },
  cardPadding: { comfortable: px[20], compact: px[16] },
} as const satisfies Record<string, Record<Density, number>>;

export type ComponentSizeToken = keyof typeof componentSizes;

/**
 * Colores de componente: cada uno sigue a un color semántico, así que al cambiar el semántico
 * cambian con él. Un componente nuevo agrega aquí los suyos, no al tema guardado.
 */
export const componentColors = {
  tableHeader: "surface",
  tableHeaderForeground: "mutedForeground",
  menu: "surface",
  menuForeground: "surfaceForeground",
  card: "surface",
  cardForeground: "surfaceForeground",
} as const;

export type ComponentColorToken = keyof typeof componentColors;

/**
 * Colores de componente que no son ninguno del tema, sino uno corrido hacia otro: salen de los dos
 * y cambian con ellos, sin que un tema guardado tenga que nombrarlos. `percent` es cuánto se corre.
 *
 * `borderStrong` es el borde de un botón secundario o de la ficha de un filtro: algo más marcado
 * que el filo de una tarjeta (ADR 0292).
 */
export const mixedColors = {
  borderStrong: { from: "border", toward: "foreground", percent: 8 },
  // What a chart compares against (the earlier period, a sparkline's past): a quiet gray. Charts
  // drawn on canvas mix the same two colors by the same share.
  chartMuted: { from: "chartAxis", toward: "foreground", percent: 9 },
} as const;
