/**
 * Bars measured against something (ADR 0336). A bar against another amount leaves a piece: what it
 * has over it or what it lacks to get there. That piece is what is painted; what both have in common
 * goes soft, and full color is kept for the bar of now or the one someone chose.
 *
 * A series of bars that stand says it with `pieces`. The color of each bar is still that of its series: here it only gets lighter. What is not part of the bar (what is
 * missing, the level it is measured against, the line of zero) is in `bar-around.ts`.
 */
import { barAmount, DOWN, UP } from "./bar-ends";
import { PLOT_TOP, type PlotColumns } from "./columns";
import { UNSPOKEN } from "./declared";
import { endsOf } from "./reach";

type Dict = Record<string, unknown>;

/**
 * What a bar is measured against, by how it is drawn:
 * - `compared`: another amount of the same thing. Its level goes on the bar, and what is missing, in
 *   gray up to it.
 * - `goal`: the level each bar has to reach, a mark that goes past its sides.
 * - `limit`: one level for all, a dashed line.
 * - `peer`: the bar beside it: only what one has over the other is told apart.
 */
export const PIECE_KINDS = ["compared", "goal", "limit", "peer"] as const;
export type PieceKind = (typeof PIECE_KINDS)[number];

export interface BarPieces {
  /** The amount each bar is measured against, one per category. */
  readonly against?: readonly (number | null)[] | undefined;
  readonly kind?: PieceKind | undefined;
  /** The color of the palette of that level and of what is missing, from 0; without it, gray. */
  readonly place?: number | undefined;
  /** The categories whose bar goes in full color; `true`, all of them. */
  readonly full?: true | readonly number[] | undefined;
  /** How strong the others are: `part` for those of a stack, which are told apart by their color. */
  readonly strength?: "soft" | "part" | "behind" | undefined;
  /** What is under zero goes in gray: with a single series its side already says it. */
  readonly quietUnder?: boolean | undefined;
  /** What a bar lacks is bad: it goes in the color of going down, and not in gray. */
  readonly bad?: boolean | undefined;
  /** The categories that are not over: what they lack is still to come, and goes in dashes. */
  readonly open?: readonly number[] | undefined;
}

/** The key with which a series takes its pieces to the stages of the library. */
export const PIECES = "mxPieces";

/** How visible each piece is, from 0 to 1: what is in common and what goes over it. */
const STRENGTH = {
  soft: [0.22, 0.5],
  /** Measured against nothing: there is no second piece to tell it from. */
  alone: [0.34, 0.34],
  part: [0.42, 0.42],
  behind: [0.24, 0.3],
  full: [0.88, 1],
} as const;
/** Of each side, how much of a column is left without bar. */
const COLUMN_AIR = "26%";
const PAIR_AIR = "4%";
/** The widest a bar gets when there are very few. */
const WIDEST = 120;
const IN_COLUMNS = { barMaxWidth: WIDEST, barCategoryGap: COLUMN_AIR, barGap: PAIR_AIR };
/** The room beyond the longest bar of each side. */
const ROOM = 8;

interface Shade {
  /** Up to what part of the bar it has in common with what it is measured against. */
  readonly common: number;
  readonly strength: keyof typeof STRENGTH;
}
export interface Resolved extends BarPieces {
  readonly shades: readonly Shade[];
}

const isDict = (value: unknown): value is Dict =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** How much of a bar it has in common with `against`: all of it if it does not go over. */
export function commonShare(value: number, against: number | null | undefined): number {
  if (against === null || against === undefined || value === 0) return 1;
  return Math.min(1, Math.max(0, against / value));
}

/** Whether a bar stops short of what it is measured against, on its same side of zero. */
const fallsShort = (value: number, against: number | null | undefined) =>
  against !== null &&
  against !== undefined &&
  (value === 0 ? against !== 0 : against / value > 1 && value * against > 0);

/** The series with its pieces resolved: how strong each bar is, and which tips stay round. */
export function drawPieces(
  series: Dict,
  tones: { readonly muted: string },
  inColumns: boolean,
): Dict {
  const { pieces, ...rest } = series;
  if (!isDict(pieces)) return series;
  const { against, kind, full, quietUnder } = pieces as BarPieces;
  const { strength = against ? "soft" : "alone" } = pieces as BarPieces;
  const items: readonly unknown[] = Array.isArray(rest.data) ? rest.data : [];
  const stacked = rest.stack !== undefined;
  const goesOn = (value: number, at: number) => kind !== "peer" && fallsShort(value, against?.[at]);
  const data = items.map((item, at) => {
    const value = barAmount(item, false);
    if (value === null) return item;
    const one = isDict(item) ? item : { value: item };
    const itemStyle = {
      ...(isDict(one.itemStyle) ? one.itemStyle : {}),
      ...(quietUnder && value < 0 ? { color: tones.muted } : {}),
      // What is missing goes on from the bar: only one of the two has the round tip.
      ...(stacked ? {} : { borderRadius: goesOn(value, at) ? 0 : value < 0 ? DOWN : UP }),
    };
    return { ...one, itemStyle };
  });
  const shades = items.map((item, at): Shade => {
    const lit = full === true || full?.includes(at) === true;
    const value = barAmount(item, false) ?? 0;
    // Chosen and measured against nothing, all of it is what matters.
    const common = lit && !against ? 0 : commonShare(value, against?.[at]);
    return { common, strength: lit ? "full" : strength };
  });
  return {
    ...rest,
    data,
    ...(inColumns ? IN_COLUMNS : {}),
    emphasis: { disabled: true },
    [PIECES]: { ...(pieces as BarPieces), shades } satisfies Resolved,
  };
}

/** Whether some bar is measured against something: then something goes around it. */
export const hasPieces = (option: Dict): boolean =>
  Array.isArray(option.series) && option.series.some((one) => isDict(one) && isDict(one[PIECES]));

/** What the bars are measured against is always in view, also when it is over all of them. */
export function levelsInView(series: readonly Dict[]): Dict[] {
  return series.flatMap((one): Dict[] => {
    const { against } = (one[PIECES] as Resolved | undefined) ?? {};
    const data = against?.flatMap((value, at) => (value === null ? [] : [[at, value]])) ?? [];
    return data.length === 0
      ? []
      : [
          {
            type: "scatter",
            data,
            symbolSize: 0,
            silent: true,
            animation: false,
            [UNSPOKEN]: true,
            ...(one.yAxisIndex === undefined ? {} : { yAxisIndex: one.yAxisIndex }),
          },
        ];
  });
}

/**
 * The option of a plot with columns when what it draws are bars: they take all its height.
 */
export function inBarColumns(option: Dict, { scale: scaled = false }: PlotColumns): Dict {
  const series = option.series as readonly Dict[];
  if (!series.some((one) => one.type === "bar")) return option;
  const [axis] = [option.xAxis].flat() as Dict[];
  const scale = option.yAxis as Dict;
  const under = series.some((one) => {
    const { against } = (one[PIECES] as Resolved | undefined) ?? {};
    const own = Array.isArray(one.data) ? one.data.map((item) => barAmount(item, false)) : [];
    return [...own, ...(against ?? [])].some((value) => value !== null && value < 0);
  });
  return {
    ...option,
    // What a scale is called goes over it.
    grid: {
      ...(option.grid as Dict),
      top: scaled && scale.name ? PLOT_TOP : ROOM,
      bottom: under ? ROOM : 0,
    },
    // A column is lit from behind by whoever writes its figures: over a bar no line is needed.
    xAxis: { ...axis, axisPointer: { show: true, type: "none", label: { show: false } } },
    // Without a scale to read there are no round numbers to reach, and what is at the bottom needs
    // no saying: bars always start at zero.
    yAxis: scaled
      ? scale
      : {
          ...scale,
          show: false,
          reach: undefined,
          min: (ends: { min: number; max: number }) => endsOf(scale, ends).min,
          max: (ends: { min: number; max: number }) => endsOf(scale, ends).max,
        },
  };
}

/** `share` of 1 as the two figures a color carries at its end. */
export const clear = (color: string, share: number) =>
  `${color}${Math.round(share * 255)
    .toString(16)
    .padStart(2, "0")}`;

/** The color of a bar with its two strengths, one after the other without a blur between them. */
export function shadeOf(color: string, { common, strength }: Shade, under: boolean): unknown {
  const [soft, strong] = STRENGTH[strength];
  if (common >= 1) return clear(color, soft);
  if (common <= 0) return clear(color, strong);
  // From top to bottom: a bar over zero starts by its tip, and one under it, by its base.
  const [first, second, edge] = under ? [soft, strong, common] : [strong, soft, 1 - common];
  return {
    type: "linear",
    x: 0,
    y: 0,
    x2: 0,
    y2: 1,
    colorStops: [
      { offset: 0, color: clear(color, first) },
      { offset: edge, color: clear(color, first) },
      { offset: edge, color: clear(color, second) },
      { offset: 1, color: clear(color, second) },
    ],
  };
}

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
export interface BarData {
  count(): number;
  getItemLayout(at: number): Box | undefined;
  getItemVisual(at: number, key: "style"): { fill?: unknown } | undefined;
  setItemVisual(at: number, key: "style", value: object): void;
  getItemGraphicEl(at: number): { readonly shape?: Partial<Box> } | null | undefined;
}
export interface BarSeries {
  get(key: typeof PIECES | "yAxisIndex"): unknown;
  getData(): BarData;
}
/** What is used of the library's model. */
export interface PieceModels {
  eachSeriesByType(type: "bar", each: (series: BarSeries) => void): void;
}

/** Each bar with its color as strong as it goes, once the library knows which one it is. */
export function shadeBars(models: PieceModels): void {
  models.eachSeriesByType("bar", (series) => {
    const pieces = series.get(PIECES) as Resolved | undefined;
    if (!pieces) return;
    const data = series.getData();
    for (let at = 0; at < data.count(); at += 1) {
      const style = data.getItemVisual(at, "style");
      const shade = pieces.shades[at];
      if (!shade || typeof style?.fill !== "string") continue;
      const under = (data.getItemLayout(at)?.height ?? 0) > 0;
      data.setItemVisual(at, "style", { ...style, fill: shadeOf(style.fill, shade, under) });
    }
  });
}
