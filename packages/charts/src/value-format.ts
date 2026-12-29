/**
 * Cómo se escriben los números y las fechas de un gráfico (ADR 0164). La librería los escribe a su
 * manera, así que la capa le pone sus propias funciones en **todos** los lugares donde dibuja uno,
 * con la función única de `@mixto/core`. La opción sigue siendo solo datos: cada eje, serie o
 * escala dice con `valueFormat` qué forma usa, y lo que no dice nada se escribe como número (o
 * como fecha y hora en un eje de tiempo). Este es el único lugar que le da formateadores a la
 * librería: `option.ts` rechaza los que traiga una opción y `scripts/check-format.mjs`, los que
 * se escriban en otro archivo.
 */
import type { FormatReason, Formatter, ValueFormat } from "@mixto/core";
import type { ChartOption, LabelShows } from "./option";
import { SHARE_SHAPE, shownShare } from "./share";
import { calendarOption } from "./time-scale";

/** Lo que la capa necesita para escribir valores. */
export interface ChartValues {
  /** `createFormatter` con el idioma, la zona horaria y la moneda del espacio. */
  readonly format: Formatter;
  /** El texto de cada razón por la que no hay texto, de las claves `format.reasons`. */
  readonly reasonText: (reason: FormatReason) => string;
  /**
   * Primer día de la semana del espacio: 1 lunes ... 7 domingo. Con él y la zona del formateador se
   * calculan las marcas de un eje de tiempo (ADR 0169).
   */
  readonly weekStart: number;
}

type Dict = Record<string, unknown>;
type Write = (value: unknown) => string;
type AxisDim = "x" | "y";

const NUMBER: ValueFormat = { kind: "number", decimals: null, compact: false };
const INSTANT: ValueFormat = { kind: "datetime", dateStyle: "short", timeStyle: "short" };
/** Cifras de un valor continuo cuando no hay marcas de las que sacar los decimales. */
const LOOSE_DIGITS = 4;
const MAX_ROUNDING = 20;
/** Entre los pasos de una escala continua, cuántos se distinguen. */
const SCALE_STEPS = 1_000;

function isDict(value: unknown): value is Dict {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const dict = (value: unknown): Dict => (isDict(value) ? value : {});

/** Un componente que la opción puede dar suelto o en lista. */
function listOf(value: unknown): Dict[] {
  if (Array.isArray(value)) return value.map(dict);
  return isDict(value) ? [value] : [];
}

/** Aplica `change` a cada componente y devuelve la misma forma, suelto o lista. */
function mapComponent(value: unknown, change: (item: Dict, index: number) => Dict): unknown {
  if (Array.isArray(value)) return value.map((item, index) => change(dict(item), index));
  return isDict(value) ? change(value, 0) : value;
}

function without(item: Dict): Dict {
  const { valueFormat: _declared, ...rest } = item;
  return rest;
}

const declared = (item: Dict | undefined): ValueFormat | undefined =>
  item?.valueFormat as ValueFormat | undefined;

/** `-`, el vacío y lo ausente son, para la librería, un dato que falta. */
const missing = (value: unknown): unknown => (value === "-" || value === "" ? null : value);

/** Cuántos decimales trae un número ya redondeado, como las marcas de un eje. */
function decimalsOf(value: number): number {
  for (let digits = 0; digits < MAX_ROUNDING; digits += 1) {
    const scale = 10 ** digits;
    if (Math.abs(Math.round(value * scale) / scale - value) <= Math.abs(value) * 1e-12)
      return digits;
  }
  return MAX_ROUNDING;
}

function roundTo(value: number, digits: number): number {
  const scale = 10 ** Math.min(digits, MAX_ROUNDING);
  const rounded = Math.round(value * scale) / scale;
  return Number.isFinite(rounded) ? rounded : value;
}

/**
 * Un valor continuo (donde está el cursor, la manija de una escala) llega sin redondear. Solo
 * hace falta redondearlo cuando la forma escribe «los decimales que traiga».
 */
function takesDigitsAsTheyCome(shape: ValueFormat): boolean {
  return (
    (shape.kind === "number" || shape.kind === "percent" || shape.kind === "currency") &&
    shape.decimals === null
  );
}

/**
 * La forma sin acortar (ADR 0261), para lo que se lee sobre una escala: ahí las cifras que hacen
 * falta las dice la escala. Cortas, dos marcas de 1,075 y 1,08 dirían las dos «1,08».
 */
function unshortened(shape: ValueFormat): ValueFormat {
  if ((shape.kind !== "number" && shape.kind !== "percent") || !shape.short) return shape;
  const { short: _short, ...rest } = shape;
  return rest;
}

interface Axis {
  readonly category: boolean;
  /** La forma declarada o la de su tipo. `null`: una categoría sin forma se escribe como viene. */
  readonly shape: ValueFormat | null;
  readonly names: readonly unknown[];
  /** Un dato con la forma del eje: un punto, o el nombre de una categoría. */
  readonly write: Write;
  /** Lo que se lee sobre el eje (marcas, puntero y líneas). En uno de categorías, como `write`. */
  readonly ruler: { readonly shape: ValueFormat | null; readonly write: Write };
  /** Los decimales de las marcas dibujadas, para redondear lo que señala el puntero. */
  tickDecimals: number | null;
}

/** El tipo de un eje, con las mismas reglas por defecto de la librería. */
function axisType(axis: Dict): string {
  if (typeof axis.type === "string") return axis.type;
  return axis.data === undefined ? "value" : "category";
}

interface Writers {
  of(shape: ValueFormat): Write;
}

/** Una función preparada por forma: armarla es lo caro. A lo más una por eje, serie y escala. */
function writers({ format, reasonText }: ChartValues): Writers {
  return {
    of(shape) {
      const prepared = format.of(shape);
      // La librería cuenta un instante en milisegundos, y la función lo recibe como fecha.
      const instant = shape.kind === "date" || shape.kind === "datetime";
      return (value) => {
        const read = missing(value);
        const result = prepared(instant && typeof read === "number" ? new Date(read) : read);
        return result.ok ? result.text : reasonText(result.reason);
      };
    },
  };
}

function readAxis(raw: Dict, write: Writers): Axis {
  const type = axisType(raw);
  const category = type === "category";
  const shape = declared(raw) ?? (category ? null : type === "time" ? INSTANT : NUMBER);
  const own: Write = shape ? write.of(shape) : (value) => String(value);
  const read = shape && !category ? unshortened(shape) : shape;
  return {
    category,
    shape,
    names: Array.isArray(raw.data) ? raw.data : [],
    write: own,
    ruler: { shape: read, write: read && read !== shape ? write.of(read) : own },
    tickDecimals: null,
  };
}

/** Lo que se escribe con una forma y se lee sobre un eje: con los decimales que el eje deja leer. */
interface Reading {
  readonly shape: ValueFormat;
  readonly write: Write;
  readonly axis: Axis;
}

function roundedText({ shape, write, axis }: Reading, value: number): string {
  if (!takesDigitsAsTheyCome(shape) || value === 0 || !Number.isFinite(value)) return write(value);
  // Como la librería: dos decimales más que las marcas. Sin marcas a la vista, cifras que se lean.
  const digits =
    axis.tickDecimals === null
      ? Math.max(0, LOOSE_DIGITS - 1 - Math.floor(Math.log10(Math.abs(value))))
      : axis.tickDecimals + 2;
  return write(roundTo(value, digits));
}

function pointerText(axis: Axis, value: unknown): string {
  const { shape, write } = axis.ruler;
  if (typeof value !== "number" || !shape || axis.category) return write(value);
  return roundedText({ shape, write, axis }, value);
}

/**
 * El valor de una línea de referencia o de una anotación, según de dónde sale (`valueIs`, que
 * declara la opción y revisa `option.ts`). Lo que puso una persona se escribe como lo puso, con la
 * forma de su columna; lo que sale de una cuenta (un promedio), redondeado como el puntero. La
 * librería ubica la línea en su valor exacto (`precision` en `bindSeries`): el texto no la mueve.
 */
function markValueText(reading: Reading, value: unknown, entered: boolean): string {
  if (typeof value !== "number" || entered) return reading.write(value);
  return roundedText(reading, value);
}

/**
 * El dato que corresponde a una dimensión: un valor suelto, la posición de una fila en lista o la
 * columna de una fila de un conjunto de datos.
 */
function pick(params: Dict, dim: string, fallback: number): unknown {
  const value = params.value;
  if (!Array.isArray(value) && !(isDict(value) && !(value instanceof Date))) return value;
  const encoded = dict(params.encode)[dim];
  const index = Array.isArray(encoded) && typeof encoded[0] === "number" ? encoded[0] : fallback;
  if (Array.isArray(value)) return value[index];
  const names = params.dimensionNames;
  return Array.isArray(names) ? (value as Dict)[String(names[index])] : undefined;
}

/** Las columnas de una caja que son valores: la primera es su categoría. */
const BOX_VALUES = [1, 2, 3, 4, 5];
const CARTESIAN = new Set(["line", "bar", "scatter", "heatmap"]);

/** El número de un dato suelto o de `{ value }`; lo demás no cuenta. */
function plainNumber(item: unknown): number | null {
  const value = isDict(item) ? item.value : item;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * El todo de cada pila de barras, por categoría: la suma de lo que sus tramos ponen. Es de lo que
 * un tramo es parte (ADR 0204). Una base que sostiene a otra (`spacer`) no es un tramo y no
 * compone. En una pila que dice partes `option.ts` deja solo números que no son negativos.
 */
function stackTotals(series: ChartOption["series"]): Map<string, number[]> {
  const totals = new Map<string, number[]>();
  for (const one of series) {
    if (one.type !== "bar" || typeof one.stack !== "string" || one.stack === "") continue;
    if (one.spacer === true) continue;
    const sums = totals.get(one.stack) ?? [];
    const data: unknown = one.data;
    if (Array.isArray(data)) {
      data.forEach((item, index) => {
        sums[index] = (sums[index] ?? 0) + (plainNumber(item) ?? 0);
      });
    }
    totals.set(one.stack, sums);
  }
  return totals;
}

/**
 * La opción con las funciones puestas y sin las declaraciones. Se arma de nuevo con cada opción:
 * nada se guarda entre una y otra.
 */
export function bindValues(option: ChartOption, values: ChartValues): Dict {
  const write = writers(values);
  const axes: Record<AxisDim, Axis[]> = {
    x: listOf(option.xAxis).map((axis) => readAxis(axis, write)),
    y: listOf(option.yAxis).map((axis) => readAxis(axis, write)),
  };

  /** Lo que señala un puntero, también el encabezado de un aviso por eje. */
  const pointer = (params: Dict) => {
    const axis = axes[params.axisDimension as AxisDim]?.[params.axisIndex as number];
    return axis ? pointerText(axis, params.value) : String(params.value);
  };
  const bindAxis = (dim: AxisDim) => (raw: Dict, index: number) => {
    const axis = axes[dim][index];
    if (!axis) return raw;
    const bound = without(raw);
    if (!axis.shape) return bound;
    // Un eje de fechas no repite en cada rótulo lo que ya se sabe: el año, o el día del mes.
    const dates =
      axis.category && axis.shape.kind === "date" && axis.shape.dateStyle === "medium"
        ? values.format.dateAxis(axis.names)
        : null;
    const formatter = (value: unknown) => {
      if (!axis.category && typeof value === "number") {
        axis.tickDecimals = Math.max(axis.tickDecimals ?? 0, decimalsOf(value));
      }
      return dates ? dates(value) : axis.ruler.write(value);
    };
    return { ...bound, axisLabel: { ...dict(raw.axisLabel), formatter } };
  };

  const stacks = stackTotals(option.series);
  const shareWriter = write.of(SHARE_SHAPE);
  /** La parte escrita, o `undefined` si no hay parte que decir: un todo vacío o un dato sin número. */
  const shareOf = (value: unknown, whole: unknown): string | undefined =>
    typeof value === "number" &&
    typeof whole === "number" &&
    value >= 0 &&
    whole > 0 &&
    Number.isFinite(value / whole)
      ? shareWriter(shownShare(value / whole))
      : undefined;

  const scales = listOf(option.visualMap);
  const heatmap = option.series.find((series) => series.type === "heatmap");
  const heatmapShape = declared(heatmap) ?? declared(scales[0]) ?? NUMBER;

  const bindSeries = (series: ChartOption["series"][number]) => {
    const raw: Dict = series;
    const x = axes.x[(raw.xAxisIndex as number | undefined) ?? 0];
    const y = axes.y[(raw.yAxisIndex as number | undefined) ?? 0];
    const cartesian = CARTESIAN.has(series.type) && x !== undefined && y !== undefined;
    // El eje que lleva el valor: el que no reparte categorías. Con ninguno de categoría, el vertical.
    const valueDim: AxisDim = cartesian && !x.category ? (y.category ? "x" : "y") : "y";
    const valueAxis = cartesian ? (valueDim === "x" ? x : y) : undefined;
    /** En una pila dibujada en partes, el dato dibujado es la parte: el valor es el de la opción. */
    const realValues =
      raw.shareStack === true && Array.isArray(raw.data) ? raw.data.map(plainNumber) : null;
    // En una pila en partes el eje va en partes y el dato en unidades: su forma no es la del eje.
    const axisShape = valueAxis && !valueAxis.category && !realValues ? valueAxis.shape : null;
    const shape =
      series.type === "heatmap"
        ? (declared(raw) ?? heatmapShape)
        : (declared(raw) ?? axisShape ?? NUMBER);
    const own = write.of(shape);
    const says = raw.labelShows as LabelShows | undefined;
    const stack = series.type === "bar" && typeof raw.stack === "string" ? raw.stack : "";
    const whole = stacks.get(stack);
    const real = (params: Dict, drawn: unknown): unknown =>
      realValues ? realValues[params.dataIndex as number] : drawn;
    /** Dos ejes numéricos o de tiempo: el dato es un par y cada parte va con su eje. */
    const pair = cartesian && series.type !== "heatmap" && !x.category && !y.category;

    const label = (params: Dict) => {
      if (series.type === "heatmap") return own(pick(params, "value", 2));
      const value = real(params, pick(params, valueDim, valueDim === "x" ? 0 : 1));
      // Un tramo de una pila es parte del todo de su pila en esa categoría. Sin todo que repartir
      // (en cero) no hay parte, y la etiqueta no dice otra cosa en su lugar.
      if (says === "share") return shareOf(value, whole?.[params.dataIndex as number]) ?? "";
      return own(value);
    };

    /** Las partes de un valor que llega entero, sin saber de qué dimensión es cada una. */
    const parts = (value: unknown): string[] => {
      if (!Array.isArray(value)) return [own(value)];
      if (value.length === 1) return [own(value[0])];
      if (pair) return value.map((part, i) => (i === 0 ? x.write(part) : own(part)));
      return value.map((part) => own(part));
    };

    /** Lo que dice de cada dato el resumen para lector de pantalla. */
    const spoken = (value: unknown, index: number): string[] => {
      if (realValues) return [own(realValues[index])];
      if (!Array.isArray(value)) return [own(value)];
      if (series.type === "heatmap" && cartesian) {
        const name = (axis: Axis, part: unknown) =>
          axis.write(typeof part === "number" ? (axis.names[part] ?? part) : part);
        return [name(x, value[0]), name(y, value[1]), own(value[2])];
      }
      if (pair) return parts(value);
      return [own(value[valueDim === "x" ? 0 : 1])];
    };
    const spokenName = (name: string): string => {
      const category = x?.category ? x : y?.category ? y : undefined;
      return cartesian && name !== "" && category ? category.write(name) : name;
    };

    /**
     * La etiqueta de una línea de referencia o de una anotación: su nombre y, si la marca sale de
     * un valor, ese valor escrito con la forma del eje que cruza o con la de la serie.
     */
    const markText = (kind: "markLine" | "markPoint") => {
      const items = dict(raw[kind]).data;
      return (params: Dict) => {
        const item = Array.isArray(items) ? items[params.dataIndex as number] : undefined;
        // El nombre que la opción le dio: sin uno, la librería pone de nombre el valor como viene.
        const name = isDict(item) && typeof item.name === "string" ? item.name : "";
        let value = "";
        if (isDict(item)) {
          // Un valor fijo dice si lo puso una persona o sale de una cuenta (un promedio); el que
          // calcula la librería es siempre una cuenta. Sobre un eje de categorías, la categoría
          // como la escribe su eje.
          const entered = item.valueIs === "entered";
          const onAxis = (axis: Axis, at: unknown) =>
            axis.ruler.shape && !axis.category
              ? markValueText(
                  { shape: axis.ruler.shape, write: axis.ruler.write, axis },
                  at,
                  entered,
                )
              : axis.write(at);
          if (item.xAxis !== undefined && x) value = onAxis(x, item.xAxis);
          else if (item.yAxis !== undefined && y) value = onAxis(y, item.yAxis);
          else if (item.type !== undefined) {
            // Un cálculo sobre el eje horizontal de una dispersión va con la forma de ese eje.
            const onX = item.valueDim === "x" || item.valueIndex === 0;
            if (pair && onX && x) value = onAxis(x, params.value);
            // Lo calculado va escrito como el eje que cruza, igual que el puntero: con el eje
            // abreviado, la etiqueta no lleva las diez cifras de la serie.
            else if (valueAxis && !valueAxis.category) value = onAxis(valueAxis, params.value);
            else value = own(params.value);
          }
        }
        return [name, value].filter((part) => part !== "").join(" ");
      };
    };
    const mark = (kind: "markLine" | "markArea" | "markPoint", formatter: unknown) =>
      isDict(raw[kind])
        ? {
            [kind]: {
              ...raw[kind],
              // La librería ubica una línea en su valor redondeado a dos decimales: con una tasa
              // (1,533 %) quedaba en otra marca o fuera del eje. Se ubica en su valor exacto.
              ...(kind === "markLine" ? { precision: MAX_ROUNDING } : {}),
              label: { ...dict(raw[kind].label), formatter },
            },
          }
        : {};
    const named = (params: Dict) => (typeof params.name === "string" ? params.name : "");
    /** El nombre de un nodo y, si lo tiene, su valor. */
    const nameAndValue = (separator: string) => (params: Dict) => {
      const value = Array.isArray(params.value) ? params.value[0] : params.value;
      const has = typeof value === "number" && Number.isFinite(value);
      return has ? `${named(params)}${separator}${own(value)}` : named(params);
    };
    /**
     * La etiqueta de un rectángulo, con lo que la opción declara (ADR 0204): el nombre y el valor
     * (de fábrica), el nombre y su parte del todo, o solo el nombre. El aviso no cambia: siempre
     * dice el valor. El todo de un rectángulo es la raíz del árbol, el primer paso de su camino.
     */
    const tileText = () => {
      if (says === "name") return named;
      const both = nameAndValue("\n");
      if (says !== "share") return both;
      return (params: Dict) => {
        const value = Array.isArray(params.value) ? params.value[0] : params.value;
        const path = params.treePathInfo;
        const root: unknown = Array.isArray(path) ? dict(path[0]).value : undefined;
        const part = shareOf(value, Array.isArray(root) ? root[0] : root);
        // Sin todo que repartir no hay parte, y no se dice el valor en su lugar: solo el nombre.
        return part === undefined ? named(params) : `${named(params)}\n${part}`;
      };
    };

    return {
      ...without(raw),
      ...mark("markLine", markText("markLine")),
      // Una banda solo dice su nombre, que va en su primera esquina.
      ...mark("markArea", (params: Dict) => {
        const items = dict(raw.markArea).data;
        const item: unknown = Array.isArray(items) ? items[params.dataIndex as number] : undefined;
        const corner: unknown = Array.isArray(item) ? item[0] : undefined;
        return isDict(corner) && typeof corner.name === "string" ? corner.name : "";
      }),
      ...mark("markPoint", markText("markPoint")),
      ...(realValues && whole
        ? {
            // Se cambia el valor por su parte y se deja lo demás del dato: su fila (ADR 0205).
            data: realValues.map((value, index) => {
              const all = whole[index] ?? 0;
              const part = value === null ? null : all > 0 ? value / all : 0;
              const item: unknown = (raw.data as unknown[])[index];
              return isDict(item) ? { ...item, value: part } : part;
            }),
          }
        : {}),
      // Con nombres propios, la librería deja de saber cuáles son los valores del aviso de una caja.
      ...(series.type === "boxplot"
        ? { encode: { ...dict(raw.encode), tooltip: BOX_VALUES } }
        : {}),
      ...(series.type === "treemap"
        ? {
            label: { ...dict(raw.label), formatter: tileText() },
            upperLabel: { ...dict(raw.upperLabel), formatter: named },
          }
        : {}),
      ...(series.type === "tree"
        ? { label: { ...dict(raw.label), formatter: nameAndValue("  ") } }
        : {}),
      // Cada figura de un radar, como objeto propio: la capa le escribe su color de resaltado.
      ...(series.type === "radar" && Array.isArray(raw.data)
        ? { data: raw.data.map((item) => (isDict(item) ? { ...item } : { value: item })) }
        : {}),
      // La etiqueta de cada valor de un radar, que va sobre su símbolo: la librería le pasa el
      // valor de ese eje.
      ...(series.type === "radar"
        ? { label: { ...dict(raw.label), formatter: (params: Dict) => own(params.value) } }
        : {}),
      // En una torta y un embudo la etiqueta de fábrica es el nombre: ahí no hay número.
      ...(CARTESIAN.has(series.type) ? { label: { ...dict(raw.label), formatter: label } } : {}),
      ...(series.type === "line"
        ? {
            endLabel: {
              ...dict(raw.endLabel),
              // A value asked for at the end of a line is written short, as its axis writes it.
              formatter:
                raw.lastValue === true && valueAxis
                  ? (params: Dict) =>
                      valueAxis.ruler.write(pick(params, valueDim, valueDim === "x" ? 0 : 1))
                  : label,
            },
          }
        : {}),
      tooltip: {
        ...dict(raw.tooltip),
        valueFormatter: (value: unknown, dataIndex?: number) =>
          realValues && typeof dataIndex === "number"
            ? own(realValues[dataIndex])
            : parts(value).join("  "),
      },
      [SPOKEN]: { values: spoken, name: spokenName } satisfies Spoken,
    };
  };

  const bindScale = (raw: Dict) => {
    const column = declared(raw) ?? heatmapShape;
    const span = Number(raw.max) - Number(raw.min);
    const digits =
      Number.isFinite(span) && span !== 0
        ? Math.max(0, Math.ceil(-Math.log10(Math.abs(span) / SCALE_STEPS)))
        : null;
    // Con un tramo que repartir, las cifras las dice la escala, como en un eje.
    const shape = digits === null ? column : unshortened(column);
    const own = write.of(shape);
    const one = (value: unknown) =>
      typeof value === "number" && digits !== null && takesDigitsAsTheyCome(shape)
        ? own(roundTo(value, digits))
        : own(value);
    // Una escala continua sin tiradores no dice ninguna cifra: sin sus dos puntas no se puede leer
    // qué valor es cada tono. Las puntas van escritas como los valores del dibujo, con la forma de
    // la columna y sin redondear (la primera es la de arriba o la de la derecha, como la pide la
    // librería). Con tiradores (`calculable`) las cifras las dicen ellos, con `formatter`.
    const ends =
      raw.type !== "piecewise" &&
      raw.calculable !== true &&
      raw.text === undefined &&
      typeof raw.min === "number" &&
      typeof raw.max === "number"
        ? // Las puntas de una forma corta van redondeadas como los tiradores: enteras serían largas.
          { text: [raw.max, raw.min].map(shape === column ? own : one) }
        : {};
    return {
      ...without(raw),
      ...ends,
      formatter: (from: unknown, to?: unknown) =>
        typeof to === "number" ? `${one(from)} – ${one(to)}` : one(from),
    };
  };

  // La misma zona con que se escriben las horas es la que dice dónde van las marcas.
  const { timeZone } = values.format;

  return {
    ...option,
    ...(timeZone === undefined
      ? {}
      : { useUTC: calendarOption({ timeZone, weekStart: values.weekStart }) }),
    ...(option.xAxis === undefined ? {} : { xAxis: mapComponent(option.xAxis, bindAxis("x")) }),
    ...(option.yAxis === undefined ? {} : { yAxis: mapComponent(option.yAxis, bindAxis("y")) }),
    ...(option.visualMap === undefined
      ? {}
      : { visualMap: mapComponent(option.visualMap, bindScale) }),
    // El puntero de cada eje, y el que arma el aviso aparte, toman el formateador de este.
    axisPointer: {
      ...dict(option.axisPointer),
      label: { ...dict(dict(option.axisPointer).label), formatter: pointer },
    },
    series: option.series.map(bindSeries),
  };
}

/** La clave con que cada serie lleva a la etapa del resumen sus funciones (`spoken-values.ts`). */
export const SPOKEN = "mxSpoken";

export interface Spoken {
  /** Lo que se dice de un dato: su valor como viene y su lugar en la serie. */
  values(value: unknown, index: number): string[];
  name(name: string): string;
}
