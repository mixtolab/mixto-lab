/**
 * The values bars write (ADR 0332): beside their tip or, in a stack, inside each part and at the tip
 * the total. The library writes them wherever they fall, one over another or off the canvas. Here
 * they get the room they need and, once drawn, they are measured: if one touches another or a bar
 * that is not its own, none is written, because some yes and some no read as missing data. Inside a
 * stack each part answers for itself: a thin one says its value in the tooltip.
 *
 * The axis of the values says the same thing less exactly: one that is there only for when they are
 * not written (`unlessWritten`) comes back when they do not fit.
 */
import { chartScale } from "@mixto/core";
import { barsLie } from "./bar-shape";
import { REST, type Rest, UNLESS_WRITTEN, WRITES } from "./declared";

type Dict = Readonly<Record<string, unknown>>;

const isDict = (value: unknown): value is Dict =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

/** Between a bar and its value, as the library leaves it. */
const GAP = 5;
/** Between two values, or a value and the edge of its bar. */
const AIR = 2;
/** With more values than these none fits: it is not tried. */
const MOST = 400;

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
export interface BarValueModels {
  getSeriesByIndex(index: number): { getData(): { getItemLayout(at: number): Box | undefined } };
}

export interface ValueMeasures {
  readonly width: number;
  readonly height: number;
  /** The margin of a chart that writes nothing. */
  readonly margin: number;
  /** The height of a line of text. */
  readonly line: number;
  readonly widthOf: (text: string) => number;
}

interface Written {
  readonly series: number;
  readonly at: number;
  readonly width: number;
  readonly inside: boolean;
  /** The one that gathers the others: without a bar, its figure is all it says. */
  readonly rest: boolean;
  readonly amount: number;
}

/** Any object with text keys: what the library receives. */
type Patch = Record<string, unknown>;

/** How the figure of what gathers the others is written when the others write none. */
type Alone = "level" | "turned" | "hidden";

export interface BarValues {
  /** What is added to the option so that the values are written, with their room, or not. */
  written(yes: boolean, alone?: Alone): Patch;
  /** With them written: whether all fit, and what to add for those inside that do not. */
  check(models: BarValueModels): {
    readonly fit: boolean;
    readonly alone: Alone;
    readonly inside: Patch | null;
  };
}

const amountOf = (item: unknown): number | null => {
  const value = isDict(item) ? item.value : item;
  const one: unknown = Array.isArray(value) ? value.at(-1) : value;
  return typeof one === "number" && Number.isFinite(one) ? one : null;
};

function readWritten(series: readonly Dict[], widthOf: ValueMeasures["widthOf"]): Written[] {
  return series.flatMap((one, index) => {
    const label = isDict(one.label) ? one.label : {};
    if (one[WRITES] === undefined && one[REST] === undefined) return [];
    const { formatter } = label;
    if (typeof formatter !== "function") return [];
    const rest = one[REST] as Rest | undefined;
    return listOf(one.data).flatMap((data, at): Written[] => {
      const amount = amountOf(data);
      const own = isDict(data) && isDict(data.label) ? data.label : {};
      const gathers = rest?.at === at && rest.drawn === "figure";
      if (amount === null || own.show === false) return [];
      if (one[WRITES] === undefined && !gathers) return [];
      const text = String(formatter({ value: isDict(data) ? data.value : data, dataIndex: at }));
      const inside = one[WRITES] === "inside" && !gathers;
      return [{ series: index, at, width: widthOf(text), inside, rest: gathers, amount }];
    });
  });
}

/** A data item with something else in its label. */
function withLabel(item: unknown, label: Dict): Dict {
  const own = isDict(item) ? item : { value: item };
  return { ...own, label: { ...(isDict(own.label) ? own.label : {}), ...label } };
}
/** Read from bottom to top, over the base of its bar. */
const TURNED = { rotate: 90, align: "left", verticalAlign: "middle" };

interface Rect {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

const rectOf = ({ x, y, width, height }: Box): Rect => ({
  left: Math.min(x, x + width),
  right: Math.max(x, x + width),
  top: Math.min(y, y + height),
  bottom: Math.max(y, y + height),
});
const touch = (a: Rect, b: Rect) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** Where the text of a bar ends up, with the air around it. */
function textRect(bar: Rect, one: Written, line: number, lying: boolean, turned = false): Rect {
  if (turned) {
    const middle = (bar.left + bar.right) / 2;
    const bottom = bar.top - GAP;
    return { left: middle - line / 2, right: middle + line / 2, top: bottom - one.width, bottom };
  }
  const [wide, high] = [one.width / 2 + AIR / 2, line / 2];
  const under = one.amount < 0;
  if (lying) {
    const middle = (bar.top + bar.bottom) / 2;
    const [top, bottom] = [middle - high, middle + high];
    return under
      ? { left: bar.left - GAP - one.width, right: bar.left - GAP, top, bottom }
      : { left: bar.right + GAP, right: bar.right + GAP + one.width, top, bottom };
  }
  const middle = (bar.left + bar.right) / 2;
  const [left, right] = [middle - wide, middle + wide];
  return under
    ? { left, right, top: bar.bottom + GAP, bottom: bar.bottom + GAP + line }
    : { left, right, top: bar.top - GAP - line, bottom: bar.top - GAP };
}

/** `null` if no bar writes its value. */
export function barValues(option: Dict, measures: ValueMeasures): BarValues | null {
  const { width, margin, line, widthOf } = measures;
  const series = listOf(option.series).map((one) => (isDict(one) ? one : {}));
  const texts = readWritten(series, widthOf);
  if (texts.length === 0) return null;
  const lying = barsLie(option);
  const beside = texts.filter((one) => !one.inside);
  const widest = (under: boolean) =>
    Math.max(0, ...beside.filter((one) => one.amount < 0 === under).map((one) => one.width));
  // What the values take away from the plot on each side of zero.
  const room = (under: boolean) => {
    const some = beside.some((one) => one.amount < 0 === under);
    return some ? GAP + Math.ceil(lying ? widest(under) : line) + AIR : 0;
  };
  const few =
    texts.length <= MOST &&
    (!lying || room(false) + room(true) <= width * chartScale.endLabelShare);
  const [valueKey, categoryKey] = lying
    ? (["xAxis", "yAxis"] as const)
    : (["yAxis", "xAxis"] as const);
  const [valueAxis] = [option[valueKey]].flat();
  const yields = isDict(valueAxis) && valueAxis[UNLESS_WRITTEN] === true;
  return {
    written(asked, alone = "level") {
      const yes = asked && few;
      const [after, before] = yes ? [room(false), room(true)] : [0, 0];
      return {
        grid: lying ? { right: margin + after } : { top: margin + after },
        // The names go past the values of what falls under zero.
        [categoryKey]: { axisLabel: { margin: NAME_MARGIN + before } },
        ...(yields
          ? {
              [valueKey]: {
                show: !yes,
                // With no axis to read there are no round numbers to reach: the bars take it all.
                min: yes ? ({ min }: { min: number }) => Math.min(0, min) : null,
                max: yes ? ({ max }: { max: number }) => Math.max(0, max) : null,
              },
            }
          : {}),
        series: series.map((one) => {
          const rest = one[REST] as Rest | undefined;
          const gathers = rest?.drawn === "figure";
          return {
            ...(one[WRITES] === undefined ? {} : { label: { show: yes } }),
            // Whole: what was taken away from it for another size comes back.
            ...(gathers || one[WRITES] === "inside"
              ? {
                  data: listOf(one.data).map((item, at) =>
                    gathers && at === rest?.at && alone !== "level"
                      ? withLabel(item, alone === "turned" ? TURNED : { show: false })
                      : item,
                  ),
                }
              : {}),
          };
        }),
      };
    },
    check(models) {
      const bars = series.map((one, index) =>
        one.type === "bar"
          ? listOf(one.data).map((_, at) => {
              const box = models.getSeriesByIndex(index).getData().getItemLayout(at);
              return box && Number.isFinite(box.width) && Number.isFinite(box.height)
                ? rectOf(box)
                : null;
            })
          : [],
      );
      const thin = new Map<number, Set<number>>();
      const placed: { rect: Rect; one: Written }[] = [];
      for (const one of texts) {
        const bar = bars[one.series]?.[one.at];
        if (!bar) continue;
        if (!one.inside) {
          placed.push({ rect: textRect(bar, one, line, lying), one });
          continue;
        }
        const holds =
          bar.right - bar.left >= one.width + 2 * AIR && bar.bottom - bar.top >= line + AIR;
        if (!holds) thin.set(one.series, (thin.get(one.series) ?? new Set<number>()).add(one.at));
      }
      const free = (rect: Rect, one: Written) =>
        rect.left >= 0 &&
        rect.right <= width &&
        bars.every((list, at) =>
          list.every(
            (bar, item) => !bar || (at === one.series && item === one.at) || !touch(rect, bar),
          ),
        );
      const fit =
        few &&
        placed.every(
          ({ rect, one }, index) =>
            free(rect, one) && placed.every((other, at) => at <= index || !touch(rect, other.rect)),
        );
      const gathered = texts.filter((one) => one.rest);
      const stands = (turned: boolean) =>
        gathered.every((one) => {
          const bar = bars[one.series]?.[one.at];
          return !bar || free(textRect(bar, one, line, lying, turned), one);
        });
      const inside =
        thin.size === 0
          ? null
          : {
              series: series.map((one, index) => {
                const hidden = thin.get(index);
                if (!hidden) return {};
                const data = listOf(one.data).map((item, at) =>
                  hidden.has(at) ? withLabel(item, { show: false }) : item,
                );
                return { data };
              }),
            };
      return {
        fit,
        alone: stands(false) ? "level" : !lying && stands(true) ? "turned" : "hidden",
        inside,
      };
    },
  };
}

/** Between the axis and its names, as the library leaves it. */
const NAME_MARGIN = 8;
