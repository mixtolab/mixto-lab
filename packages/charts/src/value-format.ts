/**
 * How the numbers and dates of a chart are written (ADR 0164). The library writes them its own way,
 * so the layer puts its own functions on it in **all** the places where it draws one, with the
 * single function of `@mixto/core`. The option is still only data: each axis, series or scale says
 * with `valueFormat` which shape it uses, and what says nothing is written as a number (or as date
 * and time on a time axis). This is the only place that gives formatters to the library:
 * `option.ts` rejects those an option brings and `scripts/check-format.mjs`, those written in
 * another file.
 */
import type { AxisMark, FormatReason, Formatter, ValueFormat } from "@mixto/core";
import { REST, type Rest, UNLESS_WRITTEN, UNSPOKEN } from "./declared";
import type { ChartOption, LabelShows } from "./option";
import { SHARE_SHAPE, shownShare } from "./share";
import { calendarOption } from "./time-scale";

/** What the layer needs to write values. */
export interface ChartValues {
  /** `createFormatter` with the language, time zone and currency of the workspace. */
  readonly format: Formatter;
  /** The text of each reason why there is no text, from the `format.reasons` keys. */
  readonly reasonText: (reason: FormatReason) => string;
  /**
   * First day of the week of the workspace: 1 Monday ... 7 Sunday. With it and the formatter's zone
   * the marks of a time axis are calculated (ADR 0169).
   */
  readonly weekStart: number;
}

type Dict = Record<string, unknown>;
type Write = (value: unknown) => string;
type AxisDim = "x" | "y";

const NUMBER: ValueFormat = { kind: "number", decimals: null, compact: false };
const INSTANT: ValueFormat = { kind: "datetime", dateStyle: "short", timeStyle: "short" };
/** Digits of a continuous value when there are no marks to take the decimals from. */
const LOOSE_DIGITS = 4;
const MAX_ROUNDING = 20;
/** Between the steps of a continuous scale, how many are told apart. */
const SCALE_STEPS = 1_000;

function isDict(value: unknown): value is Dict {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const dict = (value: unknown): Dict => (isDict(value) ? value : {});

/** A component the option may give loose or in a list. */
function listOf(value: unknown): Dict[] {
  if (Array.isArray(value)) return value.map(dict);
  return isDict(value) ? [value] : [];
}

/** Applies `change` to each component and returns the same shape, loose or list. */
function mapComponent(value: unknown, change: (item: Dict, index: number) => Dict): unknown {
  if (Array.isArray(value)) return value.map((item, index) => change(dict(item), index));
  return isDict(value) ? change(value, 0) : value;
}

function without(item: Dict): Dict {
  const { valueFormat: _declared, rest: _gathers, unlessWritten, ...own } = item;
  return unlessWritten === true ? { ...own, [UNLESS_WRITTEN]: true } : own;
}

const declared = (item: Dict | undefined): ValueFormat | undefined =>
  item?.valueFormat as ValueFormat | undefined;

/** `-`, the empty and the absent are, for the library, a missing piece of data. */
const missing = (value: unknown): unknown => (value === "-" || value === "" ? null : value);

/** How many decimals an already rounded number brings, like the marks of an axis. */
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
 * A continuous value (where the cursor is, the handle of a scale) arrives unrounded. It only needs
 * rounding when the shape writes "the decimals it brings".
 */
function takesDigitsAsTheyCome(shape: ValueFormat): boolean {
  return (
    (shape.kind === "number" || shape.kind === "percent" || shape.kind === "currency") &&
    shape.decimals === null
  );
}

/**
 * The shape without shortening (ADR 0261), for what is read on a scale: there the scale says how
 * many digits are needed. Short, two marks of 1.075 and 1.08 would both say "1,08".
 */
function unshortened(shape: ValueFormat): ValueFormat {
  if ((shape.kind !== "number" && shape.kind !== "percent") || !shape.short) return shape;
  const { short: _short, ...rest } = shape;
  return rest;
}

interface Axis {
  readonly category: boolean;
  /**
   * The declared shape or that of its type. `null`: a category without a shape is written as it
   * comes.
   */
  readonly shape: ValueFormat | null;
  readonly names: readonly unknown[];
  /** The category that gathers the others: its name is a word, not a value of the axis. */
  readonly rest: Rest | null;
  /** A data item with the axis shape: a point, or the name of a category. */
  readonly write: Write;
  /** What is read on the axis (marks, pointer and lines). On a category one, like `write`. */
  readonly ruler: { readonly shape: ValueFormat | null; readonly write: Write };
  /** The decimals of the drawn marks, to round what the pointer points at. */
  tickDecimals: number | null;
}

/** The type of an axis, with the same default rules as the library. */
function axisType(axis: Dict): string {
  if (typeof axis.type === "string") return axis.type;
  return axis.data === undefined ? "value" : "category";
}

interface Writers {
  of(shape: ValueFormat): Write;
}

/**
 * A prepared function per shape: building it is the expensive part. At most one per axis, series
 * and scale.
 */
function writers({ format, reasonText }: ChartValues): Writers {
  return {
    of(shape) {
      const prepared = format.of(shape);
      // The library counts an instant in milliseconds, and the function receives it as a date.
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
  const names: readonly unknown[] = Array.isArray(raw.data) ? raw.data : [];
  const rest = category && isDict(raw.rest) ? (raw.rest as unknown as Rest) : null;
  const written: Write = shape ? write.of(shape) : (value) => String(value);
  const own: Write =
    rest && shape
      ? (value) => (value === names[rest.at] ? String(value) : written(value))
      : written;
  const read = shape && !category ? unshortened(shape) : shape;
  return {
    category,
    shape,
    names,
    rest,
    write: own,
    ruler: { shape: read, write: read && read !== shape ? write.of(read) : own },
    tickDecimals: null,
  };
}

/** What is written with a shape and read on an axis: with the decimals the axis lets one read. */
interface Reading {
  readonly shape: ValueFormat;
  readonly write: Write;
  readonly axis: Axis;
}

function roundedText({ shape, write, axis }: Reading, value: number): string {
  if (!takesDigitsAsTheyCome(shape) || value === 0 || !Number.isFinite(value)) return write(value);
  // Like the library: two decimals more than the marks. Without marks in view, digits that can be
  // read.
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
 * The value of a reference line or an annotation, according to where it comes from (`valueIs`,
 * which the option declares and `option.ts` checks). What a person put is written as they put it,
 * with the shape of its column; what comes from a calculation (an average), rounded like the
 * pointer. The library places the line at its exact value (`precision` in `bindSeries`): the text
 * does not move it.
 */
function markValueText(reading: Reading, value: unknown, entered: boolean): string {
  if (typeof value !== "number" || entered) return reading.write(value);
  return roundedText(reading, value);
}

/**
 * The data item that corresponds to a dimension: a loose value, the position of a row in a list or
 * the column of a row of a dataset.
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

/** The columns of a box that are values: the first is its category. */
const BOX_VALUES = [1, 2, 3, 4, 5];
const CARTESIAN = new Set(["line", "bar", "scatter", "heatmap"]);

/** The number of a data item, also of a pair with its instant or its category. */
function amountOf(item: unknown, at: number): number | null {
  const value = isDict(item) ? item.value : item;
  return plainNumber(Array.isArray(value) ? value[at] : value);
}

/** The same data item with another number. */
function withAmount(item: unknown, at: number, amount: number | null): unknown {
  const value = isDict(item) ? item.value : item;
  const drawn = Array.isArray(value)
    ? value.map((part: unknown, i) => (i === at ? amount : part))
    : amount;
  return isDict(item) ? { ...item, value: drawn } : drawn;
}

/**
 * What the total of a stack measures: nothing that is seen, but with a sign, so that the library
 * puts it at that end of the stack.
 */
const NOTHING = 1e-300;

/** The number of a loose data item or of `{ value }`; the rest does not count. */
function plainNumber(item: unknown): number | null {
  const value = isDict(item) ? item.value : item;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * The whole of each stack of bars, by category: the sum of what its segments put. It is what a
 * segment is a part of (ADR 0204). A base that holds up another (`spacer`) is not a segment and
 * does not make it up. In a stack that says shares `option.ts` leaves only numbers that are not
 * negative.
 */
function stackTotals(series: ChartOption["series"]): Map<string, number[]> {
  const totals = new Map<string, number[]>();
  for (const one of series) {
    if (one.type !== "bar" || typeof one.stack !== "string" || one.stack === "") continue;
    if (one.spacer === true || one.stackTotal === true) continue;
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
 * The option with the functions put and without the declarations. It is built again with each
 * option: nothing is kept between one and another.
 */
export function bindValues(option: ChartOption, values: ChartValues): Dict {
  const write = writers(values);
  const axes: Record<AxisDim, Axis[]> = {
    x: listOf(option.xAxis).map((axis) => readAxis(axis, write)),
    y: listOf(option.yAxis).map((axis) => readAxis(axis, write)),
  };

  /** What a pointer points at, also the header of an axis tooltip. */
  const pointer = (params: Dict) => {
    const axis = axes[params.axisDimension as AxisDim]?.[params.axisIndex as number];
    return axis ? pointerText(axis, params.value) : String(params.value);
  };
  const bare = listOf(option.yAxis).every((axis) => axis.show === false);
  const bindAxis = (dim: AxisDim) => (raw: Dict, index: number) => {
    const axis = axes[dim][index];
    if (!axis) return raw;
    const gathers = axis.rest?.drawn === "figure" && axis.rest.at > 0 ? axis.rest.at : null;
    const bound = {
      ...without(raw),
      ...(axis.rest ? { [REST]: axis.rest } : {}),
      // A line parts what has a bar from what only says its figure. On an axis that goes backwards
      // the library puts the line of a category at its end instead of at its start.
      ...(gathers === null
        ? {}
        : {
            splitLine: {
              show: true,
              showMinLine: raw.inverse === true && gathers === 1,
              showMaxLine: false,
              interval: (at: number) => at === (raw.inverse === true ? gathers - 1 : gathers),
            },
          }),
    };
    if (!axis.shape) return bound;
    // A date axis does not repeat in each label what is already known: the year, or the day of the
    // month. A chart without the axis of its values is one to see at a glance, on a page that says
    // its period: it does not say the year, and the tooltip does (ADR 0311).
    const days = axis.names.filter((_, index) => index !== axis.rest?.at);
    const dated =
      axis.category && axis.shape.kind === "date" && axis.shape.dateStyle === "medium"
        ? (first: readonly unknown[], known: boolean) =>
            values.format.dateAxis([...first, ...days], known)
        : null;
    const dates = dated?.([], bare) ?? null;
    /** The labels that do not go first: what the first one says is not repeated. */
    const following = dates && dated ? dated([], true) : null;
    // A mark of a time axis says once what repeats, like a date axis.
    const moments =
      raw.type === "time" && axis.shape.kind === "datetime" && axis.shape.dateStyle === "medium";
    // `leads`: this one is the first that is written, and says what the others leave out.
    const formatter = (
      value: unknown,
      index?: number,
      extra?: { time?: { mark?: AxisMark }; leads?: boolean },
    ) => {
      if (axis.rest && index === axis.rest.at) return axis.write(value);
      const mark = moments ? extra?.time?.mark : undefined;
      const said = mark ? values.format.markLabel(value, mark) : null;
      if (said !== null) return said;
      if (!axis.category && typeof value === "number") {
        axis.tickDecimals = Math.max(axis.tickDecimals ?? 0, decimalsOf(value));
      }
      if (!dates) return axis.ruler.write(value);
      // The first date of the axis may not be written: another one leads, and says the year.
      const leader = extra?.leads === true ? dated?.([value], bare) : null;
      return (leader ?? (extra?.leads === false ? following : null) ?? dates)(value);
    };
    return { ...bound, axisLabel: { ...dict(raw.axisLabel), formatter } };
  };

  const stacks = stackTotals(option.series);
  /** On which side of zero the total of a stack is written: above, unless it all goes below. */
  const sideOf = (stack: string, index: number, place: number) => {
    const parts = option.series.flatMap((one) =>
      one.type === "bar" && one.stack === stack && one.stackTotal !== true && one.spacer !== true
        ? [amountOf((one.data as unknown[] | undefined)?.[index], place) ?? 0]
        : [],
    );
    return parts.some((part) => part > 0) || parts.every((part) => part === 0) ? 1 : -1;
  };
  const shareWriter = write.of(SHARE_SHAPE);
  /**
   * The written share, or `undefined` if there is no share to say: an empty whole or a data item
   * without a number.
   */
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
    // The axis that carries the value: the one that does not hand out categories. With neither of
    // category, the vertical one.
    const valueDim: AxisDim = cartesian && !x.category ? (y.category ? "x" : "y") : "y";
    const valueAxis = cartesian ? (valueDim === "x" ? x : y) : undefined;
    const inShares = raw.shareStack === true;
    /** Where the number goes in a data item that is a pair. */
    const place = valueDim === "x" ? 0 : 1;
    const rest = series.type === "bar" && !inShares ? (x?.rest ?? y?.rest ?? null) : null;
    /**
     * What is drawn is not always what is said: in a stack in shares it is the share, the total of a
     * stack draws no bar, and neither does the category that gathers the others when only its figure
     * is wanted. What is said is always the value of the option.
     */
    const realValues =
      (inShares || raw.stackTotal === true || rest?.drawn === "figure") && Array.isArray(raw.data)
        ? raw.data.map((item) => amountOf(item, place))
        : null;
    // In a stack in shares the axis goes in shares and the data in units: its shape is not that of
    // the axis.
    const axisShape = valueAxis && !valueAxis.category && !inShares ? valueAxis.shape : null;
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
    const drawnFor = (value: number | null, index: number): number | null => {
      if (value === null) return null;
      if (inShares) {
        const all = whole?.[index] ?? 0;
        return all > 0 ? value / all : 0;
      }
      if (raw.stackTotal !== true) return index === rest?.at ? 0 : value;
      return index === rest?.at && rest.drawn === "figure"
        ? 0
        : sideOf(stack, index, place) * NOTHING;
    };
    /** Two numeric or time axes: the data item is a pair and each part goes with its axis. */
    const pair = cartesian && series.type !== "heatmap" && !x.category && !y.category;

    const label = (params: Dict) => {
      if (series.type === "heatmap") return own(pick(params, "value", 2));
      const value = real(params, pick(params, valueDim, valueDim === "x" ? 0 : 1));
      // A segment of a stack is part of the whole of its stack in that category. Without a whole to
      // share out (at zero) there is no share, and the label says nothing else in its place.
      if (says === "share") return shareOf(value, whole?.[params.dataIndex as number]) ?? "";
      return own(value);
    };

    /** The parts of a value that arrives whole, without knowing which dimension each one is of. */
    const parts = (value: unknown): string[] => {
      if (!Array.isArray(value)) return [own(value)];
      if (value.length === 1) return [own(value[0])];
      if (pair) return value.map((part, i) => (i === 0 ? x.write(part) : own(part)));
      return value.map((part) => own(part));
    };

    /** What the screen reader summary says of each data item. */
    const spoken = (value: unknown, index: number): string[] => {
      if (realValues) {
        const said = own(realValues[index]);
        return pair && Array.isArray(value) ? [x.write(value[0]), said] : [said];
      }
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
     * The label of a reference line or an annotation: its name and, if the mark comes out of a
     * value, that value written with the shape of the axis it crosses or with that of the series.
     */
    const markText = (kind: "markLine" | "markPoint") => {
      const items = dict(raw[kind]).data;
      return (params: Dict) => {
        const item = Array.isArray(items) ? items[params.dataIndex as number] : undefined;
        // The name the option gave it: without one, the library puts as name the value as it comes.
        const name = isDict(item) && typeof item.name === "string" ? item.name : "";
        let value = "";
        if (isDict(item)) {
          // A fixed value says whether a person put it or it comes from a calculation (an average);
          // the one the library calculates is always a calculation. On a category axis, the
          // category as its axis writes it.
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
            // A calculation on the horizontal axis of a scatter goes with the shape of that axis.
            const onX = item.valueDim === "x" || item.valueIndex === 0;
            if (pair && onX && x) value = onAxis(x, params.value);
            // What is calculated is written like the axis it crosses, the same as the pointer: with
            // the axis abbreviated, the label does not carry the ten digits of the series.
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
              // The library places a line at its value rounded to two decimals: with a rate
              // (1.533%) it ended up at another mark or off the axis. It is placed at its exact
              // value.
              ...(kind === "markLine" ? { precision: MAX_ROUNDING } : {}),
              label: { ...dict(raw[kind].label), formatter },
            },
          }
        : {};
    const named = (params: Dict) => (typeof params.name === "string" ? params.name : "");
    /** The name of a node and, if it has one, its value. */
    const nameAndValue = (separator: string) => (params: Dict) => {
      const value = Array.isArray(params.value) ? params.value[0] : params.value;
      const has = typeof value === "number" && Number.isFinite(value);
      return has ? `${named(params)}${separator}${own(value)}` : named(params);
    };
    /**
     * The label of a rectangle, with what the option declares (ADR 0204): the name and the value
     * (the default), the name and its share of the whole, or only the name. The tooltip does not
     * change: it always says the value. The whole of a rectangle is the root of the tree, the first
     * step of its path.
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
        // Without a whole to share out there is no share, and the value is not said in its place:
        // only the name.
        return part === undefined ? named(params) : `${named(params)}\n${part}`;
      };
    };

    return {
      ...without(raw),
      ...mark("markLine", markText("markLine")),
      // A band only says its name, which goes in its first corner.
      ...mark("markArea", (params: Dict) => {
        const items = dict(raw.markArea).data;
        const item: unknown = Array.isArray(items) ? items[params.dataIndex as number] : undefined;
        const corner: unknown = Array.isArray(item) ? item[0] : undefined;
        return isDict(corner) && typeof corner.name === "string" ? corner.name : "";
      }),
      ...mark("markPoint", markText("markPoint")),
      ...(rest ? { [REST]: rest } : {}),
      ...(realValues
        ? {
            // Only the value changes, and the rest of the data item is left: its row (ADR 0205).
            data: realValues.map((value, index) =>
              withAmount((raw.data as unknown[])[index], place, drawnFor(value, index)),
            ),
          }
        : {}),
      // With its own names, the library no longer knows which are the values of a box tooltip.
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
      // Each figure of a radar, as an object of its own: the layer writes its highlight color on
      // it.
      ...(series.type === "radar" && Array.isArray(raw.data)
        ? { data: raw.data.map((item) => (isDict(item) ? { ...item } : { value: item })) }
        : {}),
      // The label of each value of a radar, which goes over its symbol: the library passes it the
      // value of that axis.
      ...(series.type === "radar"
        ? { label: { ...dict(raw.label), formatter: (params: Dict) => own(params.value) } }
        : {}),
      // In a pie and a funnel the default label is the name: there is no number there.
      ...(CARTESIAN.has(series.type) ? { label: { ...dict(raw.label), formatter: label } } : {}),
      ...(series.type === "line"
        ? {
            endLabel: {
              ...dict(raw.endLabel),
              // A value asked for at the end of a line is abbreviated like its axis, and of a
              // calculation it says the same digits as the tooltip: it is not read on a scale.
              formatter:
                raw.lastValue === true && valueAxis
                  ? (params: Dict) =>
                      valueAxis.write(pick(params, valueDim, valueDim === "x" ? 0 : 1))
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
    // With a stretch to share out, the scale says the digits, as on an axis.
    const shape = digits === null ? column : unshortened(column);
    const own = write.of(shape);
    const one = (value: unknown) =>
      typeof value === "number" && digits !== null && takesDigitsAsTheyCome(shape)
        ? own(roundTo(value, digits))
        : own(value);
    // A continuous scale without handles says no figure: without its two ends one cannot read which
    // value each shade is. The ends are written like the values of the drawing, with the column's
    // shape and unrounded (the first is the top one or the right one, as the library asks). With
    // handles (`calculable`) they say the figures, with `formatter`.
    const ends =
      raw.type !== "piecewise" &&
      raw.calculable !== true &&
      raw.text === undefined &&
      typeof raw.min === "number" &&
      typeof raw.max === "number"
        ? // The ends of a short shape are rounded like the handles: whole they would be long.
          { text: [raw.max, raw.min].map(shape === column ? own : one) }
        : {};
    return {
      ...without(raw),
      ...ends,
      formatter: (from: unknown, to?: unknown) =>
        typeof to === "number" ? `${one(from)} – ${one(to)}` : one(from),
    };
  };

  // The same zone the times are written with is the one that says where the marks go.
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
    // The pointer of each axis, and the one that builds the tooltip apart, take this one's
    // formatter.
    axisPointer: {
      ...dict(option.axisPointer),
      label: { ...dict(dict(option.axisPointer).label), formatter: pointer },
    },
    series: [...option.series.map(bindSeries), ...goalsInView(option)],
  };
}

/**
 * The library makes an axis as long as its data, and a goal over the largest value was not seen
 * (ADR 0332). Each line a person put goes too as a point that is not painted, at the first category:
 * the axis reaches it.
 */
function goalsInView(option: ChartOption): Dict[] {
  const [across, up] = [option.xAxis, option.yAxis].map((axis) => [axis].flat().map(dict));
  /** Only an axis of values is as long as its data: a mark on a category is already on it. */
  const ofValues = (axes: Dict[] | undefined, index: unknown) =>
    axes?.[typeof index === "number" ? index : 0]?.type === "value";
  return option.series.flatMap((series) => {
    const items = dict(series.markLine).data;
    const [first] = Array.isArray(series.data) ? series.data : [];
    if (first === undefined || !Array.isArray(items)) return [];
    const start = isDict(first) ? first.value : first;
    return items.flatMap((item: unknown) => {
      if (!isDict(item) || item.valueIs !== "entered") return [];
      const lies = item.xAxis !== undefined;
      const goal = lies ? item.xAxis : item.yAxis;
      if (typeof goal !== "number") return [];
      if (!(lies ? ofValues(across, series.xAxisIndex) : ofValues(up, series.yAxisIndex)))
        return [];
      const other = Array.isArray(start) ? start[lies ? 1 : 0] : 0;
      return [
        {
          type: "scatter",
          data: [lies ? [goal, other] : [other, goal]],
          symbolSize: 0,
          silent: true,
          tooltip: { show: false },
          ...(series.xAxisIndex === undefined ? {} : { xAxisIndex: series.xAxisIndex }),
          ...(series.yAxisIndex === undefined ? {} : { yAxisIndex: series.yAxisIndex }),
          [UNSPOKEN]: true,
        },
      ];
    });
  });
}

/** The names of an axis already cut to their room, by their place on it (`category-labels.ts`). */
export const writtenNames = (texts: readonly string[]) => ({
  formatter: (_value: unknown, index: number) => texts[index] ?? "",
});

/** The key with which each series takes its functions to the summary stage (`spoken-values.ts`). */
export const SPOKEN = "mxSpoken";

export interface Spoken {
  /** What is said of a data item: its value as it comes and its place in the series. */
  values(value: unknown, index: number): string[];
  name(name: string): string;
}
