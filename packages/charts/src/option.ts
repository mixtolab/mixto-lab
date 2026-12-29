/**
 * Las opciones de un gráfico describen datos y disposición. El estilo es de la capa: una opción
 * que trae un color, una letra o un tamaño de letra se rechaza al dibujarla (ADR 0142). Cómo se
 * escriben los valores, también: la opción no trae funciones ni plantillas, solo dice con
 * `valueFormat` qué forma de la función única usa cada eje, serie o escala (ADR 0164).
 */
import {
  DATASET_COLUMN_MAX_DECIMALS,
  DATASET_COLUMN_UNIT_MAX_LENGTH,
  DATE_STYLES,
  DURATION_UNITS,
  TIME_STYLES,
  VALUE_FORMAT_KINDS,
} from "@mixto/core";
import { type DeclaredTones, drawDeclared } from "./declared";
import { isRow } from "./pick";
import { checkTimeAxes } from "./time-axis";
import { bindValues, type ChartValues } from "./value-format";

/** Los tipos de serie que la capa registra. `lib.ts` los carga y la prueba del dibujo los recorre. */
export const CHART_SERIES_TYPES = [
  "line",
  "bar",
  "scatter",
  "pie",
  "funnel",
  "heatmap",
  "boxplot",
  "radar",
  "treemap",
  "sankey",
  "tree",
] as const;
export type ChartSeriesType = (typeof CHART_SERIES_TYPES)[number];

/** Una opción de gráfico, con la forma de la librería menos todo lo que es estilo. */
export type ChartOption = Readonly<Record<string, unknown>> & {
  readonly series: ReadonlyArray<Readonly<Record<string, unknown>> & { type: ChartSeriesType }>;
};

/** Una opción que la capa no dibuja. `path` dice dónde está lo que sobra. */
export class ChartOptionError extends Error {
  constructor(
    readonly path: string,
    reason: string,
  ) {
    super(`chart option ${path}: ${reason}`);
    this.name = "ChartOptionError";
  }
}

/** Por la forma del nombre: todo lo que la librería usa para colores, letras y sus tamaños. */
const STYLE_KEY = /color|colour|style|font|shadow/i;
const STYLE_KEYS = new Set([
  "rich",
  "fill",
  "stroke",
  "inRange",
  "outOfRange",
  "darkMode",
  "extraCssText",
  "renderMode",
  "className",
]);
/** Otras formas de entregar opciones enteras, que se saltarían lo que la capa fija. */
const ROOT_KEYS = new Set(["baseOption", "media", "options", "timeline", "useUTC"]);
/**
 * Todo lo que en la librería decide cómo se escribe un valor: `formatter`, `valueFormatter`,
 * `labelFormatter`, `pageFormatter`, `itemNameFormatter` y sus decimales (`precision`,
 * `labelPrecision`, `percentPrecision`). Da igual que sea una función o una plantilla de texto.
 */
const FORMATTING_KEY = /formatter|precision/i;
/** Los únicos lugares donde una opción declara una forma. */
const DECLARATION = /^(?:(?:xAxis|yAxis|visualMap)(?:\[\d+\])?|series\[\d+\])\.valueFormat$/;
/** Lo que una serie declara con un sí o un no, y `declared.ts` dibuja (ADR 0194). */
const FLAG =
  /^series\[\d+\]\.(?:projected|compared|muted|goalLine|lastValue|spacer|shareStack|markArea\.filled)$/;
const FLAG_KEYS = new Set([
  "projected",
  "compared",
  "muted",
  "goalLine",
  "lastValue",
  "spacer",
  "shareStack",
  "filled",
]);
/**
 * Lo que dice la etiqueta de cada marca de una serie (ADR 0204): su valor, su parte del todo o
 * solo su nombre. Es la única declaración que no es un sí o un no: son tres cosas distintas. La
 * misma declaración vale para todo módulo que la acepte; cada uno dice de qué todo es parte una
 * marca (`LABEL_SHOWS_BY_TYPE`).
 */
export const LABEL_SHOWS = ["value", "share", "name"] as const;
export type LabelShows = (typeof LABEL_SHOWS)[number];
const LABEL_SHOWS_PATH = /^series\[\d+\]\.labelShows$/;
/**
 * Qué acepta cada módulo. Un rectángulo es parte de la raíz del árbol; un tramo de una barra
 * apilada, de su pila en esa categoría (por eso pide `stack`). Una barra no tiene otro nombre que
 * su categoría, que ya está en el eje: no dice solo el nombre.
 */
const LABEL_SHOWS_BY_TYPE: Partial<Record<ChartSeriesType, readonly LabelShows[]>> = {
  treemap: LABEL_SHOWS,
  bar: ["value", "share"],
};
/**
 * De dónde sale el valor fijo de una línea de referencia o de una anotación (`xAxis`, `yAxis`):
 * lo puso una persona (`entered`) o salió de una cuenta del widget, como un promedio
 * (`computed`). La capa no lo puede saber mirando el número, y de eso depende cómo lo escribe
 * (`value-format.ts`): lo puesto, como la persona lo puso; lo calculado, como el puntero. Una marca
 * que calcula la librería (`type: "average"`) no lo declara: es una cuenta.
 */
export const MARK_VALUE_IS = ["entered", "computed"] as const;
export type MarkValueIs = (typeof MARK_VALUE_IS)[number];
const MARK_VALUE_IS_PATH = /^series\[\d+\]\.(?:markLine|markPoint)\.data\[\d+\]\.valueIs$/;
/**
 * La fila de un dato (`pick.ts`, ADR 0205): va en un dato de una serie, también en un nodo, un
 * flujo o un hijo de un árbol.
 */
const ROW = /^series\[\d+\]\.(?:data|nodes|links|edges)(?:\[\d+\](?:\.children)?)*\[\d+\]\.row$/;
/** `colorBy` dice cómo se reparte la paleta (por serie o por dato); no es un color. */
const ALLOWED = new Set(["colorBy"]);
/** Una opción es un árbol corto: más hondo que esto es un objeto que se contiene a sí mismo. */
const MAX_DEPTH = 24;
const NUMBER_KEYS = ["kind", "decimals", "compact"];

/** Las claves de cada forma que se pueden dejar fuera. */
const OPTIONAL_KEYS: Partial<Record<(typeof VALUE_FORMAT_KINDS)[number], readonly string[]>> = {
  number: ["signed", "short", "unit", "grouping"],
  percent: ["signed", "short"],
  currency: ["signed", "currency"],
};

/** Las claves de cada forma que van siempre. */
const SHAPE_KEYS: Record<(typeof VALUE_FORMAT_KINDS)[number], readonly string[]> = {
  number: NUMBER_KEYS,
  percent: NUMBER_KEYS,
  currency: NUMBER_KEYS,
  bytes: ["kind"],
  date: ["kind", "dateStyle"],
  datetime: ["kind", "dateStyle", "timeStyle"],
  time: ["kind", "timeStyle"],
  duration: ["kind", "unit"],
};

const among = (list: readonly string[], value: unknown) =>
  typeof value === "string" && list.includes(value);

const SHAPE_VALUES: Record<string, (value: unknown) => boolean> = {
  kind: (value) => among(VALUE_FORMAT_KINDS, value),
  decimals: (value) =>
    value === null ||
    (Number.isInteger(value) &&
      (value as number) >= 0 &&
      (value as number) <= DATASET_COLUMN_MAX_DECIMALS),
  compact: (value) => typeof value === "boolean",
  signed: (value) => value === undefined || typeof value === "boolean",
  short: (value) => value === undefined || typeof value === "boolean",
  dateStyle: (value) => among(DATE_STYLES, value),
  timeStyle: (value) => among(TIME_STYLES, value),
  unit: (value) => among(DURATION_UNITS, value),
  currency: (value) => value === undefined || isCurrencyCode(value),
  grouping: (value) => value === undefined || typeof value === "boolean",
};

const isCurrencyCode = (value: unknown) => typeof value === "string" && /^[A-Z]{3}$/.test(value);

/** La unidad de un número es texto de quien edita el dataset; la de una duración, de una lista. */
const isUnitText = (value: unknown) =>
  value === undefined ||
  (typeof value === "string" && value !== "" && value.length <= DATASET_COLUMN_UNIT_MAX_LENGTH);

/** Una forma entera y sin claves de más: por ella no se puede colar nada a la librería. */
function checkShape(shape: unknown, path: string): void {
  if (!isRecord(shape) || !among(VALUE_FORMAT_KINDS, shape.kind)) {
    throw new ChartOptionError(path, "is not a value format");
  }
  const keys = SHAPE_KEYS[shape.kind as keyof typeof SHAPE_KEYS];
  const optional = OPTIONAL_KEYS[shape.kind as keyof typeof SHAPE_KEYS] ?? [];
  for (const key of Object.keys(shape)) {
    if (!keys.includes(key) && !optional.includes(key)) {
      throw new ChartOptionError(`${path}.${key}`, "is not part of this value format");
    }
  }
  for (const key of [...keys, ...optional]) {
    const valid = key === "unit" && shape.kind === "number" ? isUnitText : SHAPE_VALUES[key];
    if (!valid?.(shape[key])) {
      throw new ChartOptionError(`${path}.${key}`, "is not a valid value");
    }
  }
  if (shape.kind === "datetime" && shape.dateStyle === "weekday") {
    throw new ChartOptionError(`${path}.dateStyle`, "a weekday format has no time");
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Lugares donde las claves son nombres que trae el dato y no opciones de la librería: las filas
 * de un conjunto de datos, con las columnas de la fuente, y la selección de la leyenda, con los
 * nombres de las series. Ahí no se mira.
 */
const DATA_KEYED = /^(dataset(\[\d+\])?\.source|legend(\[\d+\])?\.selected)$/;

/**
 * Las claves que eligen la figura de una marca: `symbol` (también la de una línea de referencia,
 * que va en lista, un extremo por cada lado), `itemSymbol` e `icon` (leyenda, manija del puntero).
 */
const SYMBOL_KEY = /(?:symbol|icon)$/i;
/** Las posiciones de la etiqueta de una línea de referencia que quedan fuera de la grilla. */
const OUTSIDE_LINE = new Set(["start", "end"]);

/**
 * Una figura es el nombre de una de la librería o un trazo (`path://`), y se pinta con el tema.
 * Una hueca lleva un relleno fijo de la librería, una imagen (`image://`) trae sus propios colores,
 * y una función podría devolver cualquiera de las dos (revisión, ADR 0194).
 */
function checkSymbol(value: unknown, path: string): void {
  const shapes = Array.isArray(value) ? value : [value];
  for (const shape of shapes) {
    if (typeof shape === "function") {
      throw new ChartOptionError(path, "a symbol is named with text");
    }
    // Un sí o un no (`showSymbol`) no elige figura.
    if (typeof shape !== "string") continue;
    if (shape.startsWith("empty")) {
      throw new ChartOptionError(path, "hollow symbols have a fixed fill");
    }
    if (/^image:\/\//i.test(shape)) {
      throw new ChartOptionError(path, "an image symbol brings its own colors");
    }
  }
}

function walk(value: unknown, path: string, depth: number): void {
  if (depth > MAX_DEPTH) throw new ChartOptionError(path, "too deep");
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) walk(item, `${path}[${index}]`, depth + 1);
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, inner] of Object.entries(value)) {
    const here = path === "" ? key : `${path}.${key}`;
    if (DATA_KEYED.test(here)) continue;
    if (key === "valueFormat") {
      if (!DECLARATION.test(here)) {
        throw new ChartOptionError(here, "goes on an axis, a series or a visual map");
      }
      checkShape(inner, here);
      continue;
    }
    // El clic elige la categoría que el aviso ubicó (`pick.ts`): el aviso tiene que seguir al
    // cursor y al clic, y eso lo fija la capa.
    if (key === "triggerOn") {
      throw new ChartOptionError(here, "the layer opens the tooltip on move and on click");
    }
    if (key === "row") {
      if (!ROW.test(here)) throw new ChartOptionError(here, "a row goes on a data point");
      if (!isRow(inner)) throw new ChartOptionError(here, "is a row index from zero");
      continue;
    }
    if (FLAG_KEYS.has(key)) {
      if (!FLAG.test(here)) {
        throw new ChartOptionError(
          here,
          "goes on a series (projected, compared, muted, goalLine, lastValue, spacer, shareStack) or on its markArea",
        );
      }
      if (typeof inner !== "boolean") throw new ChartOptionError(here, "is true or false");
      continue;
    }
    if (key === "valueIs") {
      if (!MARK_VALUE_IS_PATH.test(here)) {
        throw new ChartOptionError(here, "goes on a reference line or an annotation");
      }
      if (!among(MARK_VALUE_IS, inner)) {
        throw new ChartOptionError(here, `is one of ${MARK_VALUE_IS.join(", ")}`);
      }
      continue;
    }
    if (key === "labelShows") {
      if (!LABEL_SHOWS_PATH.test(here)) throw new ChartOptionError(here, "goes on a series");
      if (!among(LABEL_SHOWS, inner)) {
        throw new ChartOptionError(here, `is one of ${LABEL_SHOWS.join(", ")}`);
      }
      continue;
    }
    if (FORMATTING_KEY.test(key)) {
      throw new ChartOptionError(here, "values are written by the layer: declare a valueFormat");
    }
    // `areaStyle: {}` es como la librería pide rellenar bajo una línea; vacío no estila nada.
    if (key === "areaStyle" && isRecord(inner) && Object.keys(inner).length === 0) continue;
    if (!ALLOWED.has(key) && (STYLE_KEY.test(key) || STYLE_KEYS.has(key))) {
      throw new ChartOptionError(here, "colors, fonts and text sizes come from the theme");
    }
    // Fuera de la grilla nadie le guarda lugar a la etiqueta de una línea de referencia: el borde
    // del lienzo la corta. Va dentro (`style.ts`), y una opción no la puede sacar.
    if (key === "position" && OUTSIDE_LINE.has(String(inner)) && /(^|\.)markLine\./.test(here)) {
      throw new ChartOptionError(here, "a reference line label goes inside the plot");
    }
    // La figura se revisa y, como cualquier otra clave, también lo que cuelga de ella.
    if (SYMBOL_KEY.test(key)) checkSymbol(inner, here);
    walk(inner, here, depth + 1);
  }
}

/** Lanza `ChartOptionError` si la opción trae algo que la capa no dibuja. */
export function checkChartOption(option: ChartOption): void {
  for (const key of Object.keys(option)) {
    if (ROOT_KEYS.has(key)) throw new ChartOptionError(key, "is not supported");
  }
  if (option.tooltip !== undefined && !isRecord(option.tooltip)) {
    throw new ChartOptionError("tooltip", "must be an object");
  }
  const known: readonly string[] = CHART_SERIES_TYPES;
  for (const [index, series] of option.series.entries()) {
    if (!known.includes(series.type)) {
      throw new ChartOptionError(`series[${index}].type`, `unknown type ${String(series.type)}`);
    }
  }
  walk(option, "", 0);
  for (const [index, series] of option.series.entries()) checkDeclared(series, `series[${index}]`);
  checkStacks(option);
  checkTimeAxes(option);
}

type Series = ChartOption["series"][number];

/** Un dato que se puede repartir: un número que no es negativo, o un dato que falta. */
const partable = (value: unknown) =>
  value === null ||
  value === undefined ||
  value === "-" ||
  (typeof value === "number" && Number.isFinite(value) && value >= 0);

/** Los nodos de un árbol cuyo valor no se puede repartir, con su camino. */
function unpartableNode(nodes: unknown, path: string): string | null {
  if (!Array.isArray(nodes)) return null;
  for (const [index, node] of nodes.entries()) {
    const here = `${path}[${index}]`;
    const value: unknown = isRecord(node) ? node.value : node;
    const first: unknown = Array.isArray(value) ? value[0] : value;
    if (!partable(first)) return `${here}.value`;
    const below = isRecord(node) ? unpartableNode(node.children, `${here}.children`) : null;
    if (below) return below;
  }
  return null;
}

/**
 * La etiqueta dice lo que el módulo acepta. Con la parte, cada dato tiene que poder ser parte de
 * un todo: un número que no es negativo. Un texto («60») dejaría al todo sin cuenta y ninguna
 * marca diría su parte, sin aviso.
 */
function checkLabelShows(series: Series, path: string): void {
  const says = series.labelShows;
  if (says === undefined) return;
  const accepted = LABEL_SHOWS_BY_TYPE[series.type];
  if (!accepted || !among(accepted, says)) {
    throw new ChartOptionError(
      `${path}.labelShows`,
      `a ${series.type} label cannot show ${String(says)}`,
    );
  }
  if (says !== "share") return;
  if (series.type === "bar" && (typeof series.stack !== "string" || series.stack === "")) {
    throw new ChartOptionError(`${path}.labelShows`, "a bar is a share of its stack: it needs one");
  }
  if (series.type === "treemap") {
    const bad = unpartableNode(series.data, `${path}.data`);
    if (bad) throw new ChartOptionError(bad, "a share is of a number that is not negative");
  }
  // Los tramos de una barra los revisa `checkStacks`, con toda su pila.
}

/**
 * Cada valor fijo de una línea o de una anotación dice de dónde sale (`valueIs`), y una marca que
 * calcula la librería no dice otra cosa: ya es una cuenta. Lo que no es un valor fijo (un punto en
 * `coord`) tampoco: su etiqueta no escribe un valor (ADR 0194, punto 4).
 */
function checkMarkValues(series: Series, path: string): void {
  for (const kind of ["markLine", "markPoint"] as const) {
    const items: unknown = isRecord(series[kind]) ? series[kind].data : undefined;
    if (!Array.isArray(items)) continue;
    for (const [at, item] of items.entries()) {
      if (!isRecord(item)) continue;
      const here = `${path}.${kind}.data[${at}]`;
      if (item.type !== undefined) {
        if (item.valueIs !== undefined) {
          throw new ChartOptionError(`${here}.valueIs`, "the library computes this mark");
        }
        continue;
      }
      const fixed = item.xAxis !== undefined || item.yAxis !== undefined;
      // Un punto en `coord` va sobre un dato y su etiqueta no escribe el valor: no hay qué declarar.
      if (!fixed && item.valueIs !== undefined) {
        throw new ChartOptionError(
          `${here}.valueIs`,
          "only a fixed value (xAxis, yAxis) says this",
        );
      }
      if (fixed && item.valueIs === undefined) {
        throw new ChartOptionError(
          `${here}.valueIs`,
          "a fixed value says whether it was entered or computed",
        );
      }
    }
  }
}

/** Una marca que calcula la librería (`type: "average"`) sobre los datos de una serie. */
function computedMark(series: Series): string | null {
  for (const kind of ["markLine", "markPoint"] as const) {
    const items: unknown = isRecord(series[kind]) ? series[kind].data : undefined;
    if (!Array.isArray(items)) continue;
    for (const [at, item] of items.entries()) {
      if (isRecord(item) && item.type !== undefined) return `${kind}.data[${at}].type`;
    }
  }
  return null;
}

/**
 * Las pilas de barras que dicen partes: la que una serie etiqueta con su parte
 * (`labelShows: "share"`) y la que se dibuja en partes (`shareStack`, cada barra llega al 100 % y
 * el dato sigue siendo el valor). El todo de un tramo es su pila entera, así que la revisión es de
 * la pila entera: en cada una de sus series, cada dato es un número que no es negativo, suelto o
 * con su fila (`{ value, row }`, ADR 0205); un texto o un par contaría cero en el todo y un tramo
 * diría un 100 % falso. `shareStack` lo declaran todas las series de la pila o ninguna, no lleva
 * base (`spacer`) y no calcula marcas: las calcularía sobre las partes dibujadas.
 */
function checkStacks(option: ChartOption): void {
  const stacks = new Map<string, Array<{ series: Series; path: string }>>();
  for (const [index, series] of option.series.entries()) {
    const path = `series[${index}]`;
    const stack = series.type === "bar" && typeof series.stack === "string" ? series.stack : "";
    if (series.shareStack === true && stack === "") {
      throw new ChartOptionError(`${path}.shareStack`, "only stacked bars are drawn in shares");
    }
    if (stack === "") continue;
    stacks.set(stack, [...(stacks.get(stack) ?? []), { series, path }]);
  }
  for (const members of stacks.values()) {
    const drawnInShares = members.some(({ series }) => series.shareStack === true);
    const saysShares = members.some(({ series }) => series.labelShows === "share");
    for (const { series, path } of members) {
      if (drawnInShares && series.shareStack !== true) {
        throw new ChartOptionError(`${path}.shareStack`, "every series of a stack says the same");
      }
    }
    if (!drawnInShares && !saysShares) continue;
    for (const { series, path } of members) {
      if (drawnInShares && series.spacer === true) {
        throw new ChartOptionError(`${path}.spacer`, "a stack drawn in shares holds nothing up");
      }
      const computed = drawnInShares ? computedMark(series) : null;
      if (computed) {
        throw new ChartOptionError(
          `${path}.${computed}`,
          "a stack drawn in shares computes no mark",
        );
      }
      // Una base no es un tramo: no compone el todo (`value-format.ts`).
      if (series.spacer === true) continue;
      const data: unknown = series.data;
      const items: readonly unknown[] = Array.isArray(data) ? data : [];
      for (const [at, item] of items.entries()) {
        if (!partable(isRecord(item) ? item.value : item)) {
          throw new ChartOptionError(
            `${path}.data[${at}]`,
            "a stack that shows shares takes numbers that are not negative",
          );
        }
      }
    }
  }
}

/** El nombre de la categoría y los de los cinco valores de una caja, del mínimo al máximo. */
const BOX_NAMES = 6;

/** Cada declaración va donde la capa sabe dibujarla, y lo que la capa no sabe corregir no pasa. */
function checkDeclared(series: Series, path: string): void {
  if (series.projected === true && series.type !== "line") {
    throw new ChartOptionError(`${path}.projected`, "only a line can be a projection");
  }
  if (series.compared === true && (series.type !== "line" || series.projected === true)) {
    throw new ChartOptionError(`${path}.compared`, "only a line that is not a projection");
  }
  for (const flag of ["muted", "goalLine", "lastValue"] as const) {
    if (series[flag] === true && series.type !== "line") {
      throw new ChartOptionError(`${path}.${flag}`, "only a line takes this");
    }
  }
  checkLabelShows(series, path);
  checkMarkValues(series, path);
  if (series.spacer === true) {
    if (series.type !== "bar" || typeof series.stack !== "string" || series.stack === "") {
      throw new ChartOptionError(`${path}.spacer`, "only stacked bars can hold up another series");
    }
    // Con nombre saldría en la leyenda, y ahí no se puede apagar sin escribir la lista entera.
    if (series.name !== undefined) {
      throw new ChartOptionError(`${path}.name`, "a spacer has no name");
    }
  }
  // Un radar va sin símbolos si la opción no pide uno (`style.ts`), y la librería dibuja la
  // etiqueta de cada valor sobre su símbolo: sin él, la etiqueta no sale y nada lo diría.
  if (series.type === "radar") {
    const symbol = series.symbol ?? "none";
    for (const [key, label] of [
      ["label", series.label],
      ["emphasis.label", (series.emphasis as { label?: unknown } | undefined)?.label],
    ] as const) {
      const shown = (label as { show?: unknown } | undefined)?.show === true;
      if (shown && symbol === "none") {
        throw new ChartOptionError(`${path}.${key}`, "a radar label sits on its symbol");
      }
    }
  }
  // Los nombres de fábrica de los cinco valores de una caja van en inglés fijo.
  if (series.type === "boxplot") {
    const names = series.dimensions;
    const named =
      Array.isArray(names) &&
      names.length === BOX_NAMES &&
      names.every((name) => typeof name === "string" && name !== "");
    if (!named) {
      throw new ChartOptionError(
        `${path}.dimensions`,
        "a boxplot names its category and its five values",
      );
    }
  }
}

/**
 * Cuándo se abre el aviso: al mover el cursor y al hacer clic. El clic en una categoría elige la
 * que el aviso ubicó en ese mismo clic (`pick.ts`, ADR 0205); no se deja a lo que traiga de
 * fábrica la librería.
 */
export const TOOLTIP_TRIGGER = "mousemove|click";

/**
 * La opción que recibe la librería. El aviso va siempre como texto dibujado (`richText`): el de
 * HTML escribe atributos `style`, que la política de contenido de la app bloquea.
 */
export function drawableOption(
  option: ChartOption,
  motion: boolean,
  values: ChartValues,
  tones?: DeclaredTones,
): Record<string, unknown> {
  checkChartOption(option);
  const written = bindValues(option, values);
  const bound: Record<string, unknown> & { series: Record<string, unknown>[] } = {
    ...written,
    series: (written.series as Record<string, unknown>[]).map((one) => drawDeclared(one, tones)),
  };
  const tooltip = bound.tooltip as Record<string, unknown> | undefined;
  return {
    ...bound,
    // Entre un valor y otro del resumen va un punto y coma: la coma es el decimal de muchos idiomas.
    aria: { enabled: true, label: { data: { separator: { middle: "; " } } } },
    // Sin movimiento, tampoco en una serie: el árbol de rectángulos trae la animación encendida
    // de fábrica en la serie, y eso le gana a lo que diga la opción entera.
    ...(motion
      ? {}
      : {
          animation: false,
          series: bound.series.map((series) => ({
            ...series,
            animation: false,
          })),
        }),
    ...(tooltip === undefined
      ? {}
      : { tooltip: { ...tooltip, renderMode: "richText", triggerOn: TOOLTIP_TRIGGER } }),
  };
}
