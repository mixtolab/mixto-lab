/**
 * El estilo de un gráfico, armado solo con los tokens de gráficos del tema activo
 * (`chartTheme` de `@mixto/core`). Aquí no hay ningún color, letra ni tamaño de letra escrito:
 * lo que la librería traería por defecto se pisa con un token. `drawn.test.ts` mira el dibujo y
 * da rojo si algo pintado no sale del tema (ADR 0142).
 */
import { type ChartTheme, chartScale, mixedColors } from "@mixto/core";
import { toHex } from "./color";

/** El trazo de una figura de radar resaltada: uno más que en reposo. */
const EMPHASIS_LINE_WIDTH = 3;
/** El aire sobre y bajo el nombre de un grupo del árbol de rectángulos. */
const GROUP_NAME_PADDING = 4;
/** Cuánto deja ver una banda de lo que tiene detrás. */
const BAND_OPACITY = 0.5;
/** El punto de una anotación, en píxeles. */
const MARK_POINT_SIZE = 8;
/** El aire de una etiqueta con fondo: arriba y abajo, y a los lados. */
const CHIP_PADDING = [2, 4];
/** El grosor del contorno de una etiqueta que no puede llevar fondo, en píxeles. */
const HALO_WIDTH = 3;
/**
 * Dónde va la etiqueta de una línea de referencia: dentro del dibujo, sobre su comienzo. Al final
 * es donde terminan las series y van sus marcas (un récord, el último valor): ahí las etiquetas se
 * pisaban, sobre todo en una celda angosta (ADR 0215).
 */
export const MARK_LINE_LABEL_POSITION = "insideStartTop";

/** `color` moved toward `other` by `percent`, both already in hexadecimal. */
function mix(color: string, other: string, percent: number): string {
  const channel = (hex: string, at: number) => Number.parseInt(hex.slice(at, at + 2), 16);
  const mixed = [1, 3, 5].map((at) => {
    const value = channel(color, at) * (1 - percent / 100) + channel(other, at) * (percent / 100);
    return Math.round(value).toString(16).padStart(2, "0");
  });
  return `#${mixed.join("")}`;
}

/** The grays for a muted line and for a target (ADR 0296), from the same colors as the page's. */
export function declaredTones(theme: ChartTheme) {
  return {
    muted: mix(toHex(theme.axis), toHex(theme.text), mixedColors.chartMuted.percent),
    guide: toHex(theme.axisLabel),
  };
}

export function chartStyle(theme: ChartTheme) {
  const categorical = theme.categorical.map(toHex);
  const sequential = theme.sequential.map(toHex);
  const background = toHex(theme.background);
  const text = toHex(theme.text);
  const axisColor = toHex(theme.axis);
  const axisLabel = toHex(theme.axisLabel);
  const grid = toHex(theme.grid);
  const tooltip = {
    background: toHex(theme.tooltip.background),
    text: toHex(theme.tooltip.text),
    border: toHex(theme.tooltip.border),
  };
  const font = { fontFamily: theme.font.family, fontSize: theme.font.size };
  const body = { ...font, color: text };
  const muted = { ...font, color: axisLabel };
  /** La librería no pone sombra donde el desenfoque es cero. */
  const noShadow = { shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0 };
  /** La manija con que se arrastra el puntero de un eje, que se enciende sin escribir estilo. */
  const handle = { color: axisColor, ...noShadow };
  const axis = {
    axisPointer: { handle },
    axisLine: { lineStyle: { color: axisColor } },
    axisTick: { lineStyle: { color: axisColor } },
    minorTick: { lineStyle: { color: axisColor } },
    axisLabel: muted,
    nameTextStyle: muted,
    splitLine: { lineStyle: { color: grid } },
    minorSplitLine: { lineStyle: { color: grid } },
    splitArea: { areaStyle: { color: [background, background] } },
  };
  /**
   * Con el cursor encima la librería aclara por su cuenta el color de la marca, y el aclarado no
   * está en el tema. `inherit` deja el relleno como está; lo resaltado se marca con un borde del
   * color del texto, y en una línea con su grosor.
   */
  const highlight = {
    itemStyle: { color: "inherit", borderColor: text, ...noShadow },
    label: body,
  };
  /** Lo elegido se marca con el borde: de fábrica la librería le pone un borde de grosor cero. */
  const select = { itemStyle: { borderColor: text, borderWidth: 2 }, label: body };
  /**
   * Una etiqueta que va encima de un color de dato (una celda del mapa de calor, un rectángulo del
   * árbol): lleva su propio fondo, el de la página, así se lee sobre cualquier color de la paleta
   * y en los dos extremos de la escala, en claro y en oscuro.
   */
  const chip = { ...body, backgroundColor: background, padding: CHIP_PADDING };
  /**
   * La misma idea donde el fondo no sirve. La librería estira la caja de la etiqueta de un
   * rectángulo del árbol a todo el rectángulo, así que un fondo lo taparía entero y no se vería
   * su color. Ahí la letra lleva un contorno del color de la página: se lee
   * sobre cualquier color de la paleta y el rectángulo conserva el suyo.
   */
  const haloed = { ...body, textBorderColor: background, textBorderWidth: HALO_WIDTH };
  const marks = {
    label: body,
    labelLine: { lineStyle: { color: axisColor } },
    emphasis: highlight,
    select,
  };
  return {
    color: categorical,
    backgroundColor: background,
    textStyle: body,
    legend: {
      textStyle: body,
      inactiveColor: grid,
      inactiveBorderColor: grid,
      lineStyle: { inactiveColor: grid },
      selectorLabel: { ...body, borderColor: axisColor },
      emphasis: { selectorLabel: { ...body, backgroundColor: background } },
    },
    // La grilla la fija la capa: sin esto quedan los márgenes de fábrica de la librería (un
    // sexto del ancho a la izquierda y 80 px abajo), que dejan un hueco bajo el dibujo. El dibujo,
    // con los nombres de sus ejes, cabe a una unidad de espacio del tema del borde del lienzo.
    grid: {
      borderColor: grid,
      left: theme.space,
      right: theme.space,
      top: theme.space,
      bottom: theme.space,
      outerBoundsMode: "same",
    },
    tooltip: {
      ...noShadow,
      backgroundColor: tooltip.background,
      borderColor: tooltip.border,
      textStyle: { ...font, color: tooltip.text },
      axisPointer: {
        lineStyle: { color: axisColor },
        crossStyle: { color: axisColor },
        shadowStyle: { color: grid, opacity: 0.35 },
        label: { ...font, color: tooltip.text, backgroundColor: tooltip.background, ...noShadow },
      },
    },
    axisPointer: {
      lineStyle: { color: axisColor },
      label: { ...font, color: tooltip.text, backgroundColor: tooltip.background, ...noShadow },
      handle,
    },
    categoryAxis: axis,
    // Unas cinco marcas, no las diez que la librería busca: la cifra exacta la dice el aviso, y el
    // eje solo da la escala.
    valueAxis: { ...axis, splitNumber: chartScale.valueTicks },
    timeAxis: axis,
    logAxis: axis,
    visualMap: {
      textStyle: muted,
      inRange: { color: sequential },
      inactiveColor: grid,
      outOfRange: { color: [grid] },
      handleStyle: { color: background, borderColor: axisColor },
      indicatorStyle: { color: background, borderColor: axisColor, ...noShadow },
      emphasis: { handleStyle: { borderColor: text } },
    },
    line: {
      ...marks,
      // El símbolo por defecto es hueco y su relleno es un blanco fijo. De los puntos solo se ve el
      // último, con su anillo del color del fondo (`line-end.ts`); los demás están para poder
      // elegirlos y aparecen bajo el cursor.
      symbol: "circle",
      symbolSize: 2 * chartScale.endPointRadius,
      lineStyle: { width: chartScale.lineWidth, join: "round", cap: "round" },
      // El relleno bajo una línea no va aquí: para la librería, que el tema traiga `areaStyle`
      // es pedirlo, y todas las líneas saldrían con relleno. Lo aclara `line-end.ts`, solo en la
      // serie que lo pidió.
      endLabel: body,
      emphasis: { ...highlight, itemStyle: { ...highlight.itemStyle, opacity: 1 } },
    },
    bar: {
      ...marks,
      barMaxWidth: chartScale.barMaxWidth,
      // Las barras de una misma categoría van pegadas: el aire entre ellas, y entre las partes de
      // una pila, es su borde, del color del fondo. La punta redondeada la pone `bar-shape.ts`,
      // que sabe hacia dónde crece cada barra.
      barGap: 0,
      itemStyle: { borderColor: background, borderWidth: chartScale.markGap / 2 },
      backgroundStyle: { color: grid },
    },
    scatter: marks,
    pie: {
      ...marks,
      itemStyle: { borderColor: background, borderWidth: 1 },
      emphasis: { ...highlight, scale: true },
      // El círculo que queda cuando no hay datos.
      emptyCircleStyle: { color: grid },
    },
    funnel: { ...marks, itemStyle: { borderColor: background, borderWidth: 1 } },
    heatmap: { ...marks, label: chip, itemStyle: { borderColor: background, borderWidth: 1 } },
    // La caja va del color del fondo y su borde, del de la serie.
    boxplot: { ...marks, itemStyle: { color: background, borderWidth: 1 } },
    // La librería busca con el mismo nombre el estilo del componente (los ejes del radar) y el de
    // la serie, así que van juntos. La serie va sin símbolos salvo que la opción pida una figura
    // con relleno, que necesita para llevar la etiqueta de cada valor (`option.ts`). Resaltada,
    // la figura conserva su color por la etapa de `series-colors.ts`. Lo resaltado se ve en el
    // grosor del trazo.
    radar: {
      ...marks,
      axisName: muted,
      axisLabel: muted,
      axisLine: { lineStyle: { color: axisColor } },
      axisTick: { lineStyle: { color: axisColor } },
      splitLine: { lineStyle: { color: grid } },
      splitArea: { areaStyle: { color: [background, background] } },
      symbol: "none",
      emphasis: { ...highlight, lineStyle: { width: EMPHASIS_LINE_WIDTH } },
    },
    treemap: {
      ...marks,
      label: haloed,
      // El nombre de un grupo va sobre su marco, que crece con la letra del tema.
      upperLabel: { ...body, height: theme.font.size + 2 * GROUP_NAME_PADDING },
      // El marco de un grupo y la separación entre rectángulos son el fondo de la página.
      itemStyle: { borderColor: background, borderWidth: 1, gapWidth: 1 },
      // Resaltado, el marco de un grupo toma el color del borde, que es el del texto: su nombre
      // lleva el mismo contorno para no perderse en él.
      emphasis: { ...highlight, label: haloed, upperLabel: haloed },
      breadcrumb: {
        itemStyle: { color: grid, borderColor: axisColor, ...noShadow, textStyle: body },
        emphasis: { itemStyle: { color: background, borderColor: axisColor, textStyle: body } },
      },
    },
    sankey: {
      ...marks,
      edgeLabel: body,
      // Cada flujo lleva el color del nodo del que sale.
      lineStyle: { color: "source" },
      emphasis: { ...highlight, lineStyle: { color: "source" } },
    },
    tree: {
      ...marks,
      symbol: "circle",
      itemStyle: { color: categorical[0], borderColor: background, borderWidth: 1 },
      lineStyle: { color: axisColor },
      emphasis: { ...highlight, lineStyle: { color: axisColor } },
    },
    // Las marcas sobre una serie (ADR 0194): apoyo, no dato. Van en los colores de los ejes.
    // La etiqueta va dentro del dibujo, sobre el final de la línea: la de fábrica va después del
    // final, fuera de la grilla, donde nadie le guarda lugar y el borde del lienzo la corta.
    markLine: {
      symbol: "none",
      lineStyle: { color: axisLabel, width: 1 },
      label: { ...muted, position: MARK_LINE_LABEL_POSITION },
      emphasis: { lineStyle: { color: text, width: 1 }, label: body },
    },
    markArea: {
      itemStyle: { color: grid, opacity: BAND_OPACITY, borderColor: axisColor },
      // El nombre de una banda va dentro de ella, arriba: el de fábrica va encima, fuera de la
      // grilla, donde el borde del lienzo lo corta.
      label: { ...muted, position: "insideTop" },
      emphasis: { itemStyle: { color: grid, opacity: BAND_OPACITY }, label: body },
    },
    markPoint: {
      symbol: "circle",
      symbolSize: MARK_POINT_SIZE,
      itemStyle: { color: text, borderColor: background, borderWidth: 1 },
      label: { ...body, position: "top" },
      emphasis: { itemStyle: { color: text, borderColor: background }, label: body },
    },
  };
}
