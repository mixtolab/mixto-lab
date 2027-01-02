/**
 * What an option declares and the layer draws (ADR 0194). An option writes no style, but there are
 * things the library only knows how to say with style: a dotted line, a bar that is not seen, a
 * band without fill. The option says **what it is** and here the how is put on it. `option.ts`
 * checks before where each declaration may go.
 *
 * - `series[i].projected: true`, on a line: it is a projection and goes dotted. It takes the color
 *   of the series it continues: the earlier one with the same `name` (`CONTINUES`,
 *   `series-colors.ts`). Outside that, each series takes its color by its place, even if it is
 *   called like another.
 * - `series[i].compared: true`: it is the period the earlier series is compared with. A line takes
 *   its color (`FOLLOWS`, `series-colors.ts`), muted, without fill and without points. With
 *   `unseen: true` it is not drawn, because the bars already say it with their `pieces`: it is only
 *   named when they are pointed at and in the summary.
 * - `series[i].muted: true`, on a line: what the others are compared against, in a quiet gray.
 * - `series[i].goalLine: true`, on a line: a goal to reach, dashed and gray (ADR 0296).
 * - `series[i].palettePlace: n`, on a line or a bar: the color of the palette it takes, from 0. Without
 *   it, that of its own place (ADR 0329).
 * - `series[i].bySign: true`, on bars without a stack: what is over zero and what is under it take the
 *   colors with which the theme says up and down (ADR 0311). `upIs: "bad"` turns them around: what
 *   grows is not always good (ADR 0336).
 * - `xAxis.rest` or `yAxis.rest`: which category gathers the others, and how it is drawn.
 * - `xAxis.reach` or `yAxis.reach`: how far a value axis goes at least (`reach.ts`, ADR 0336).
 * - `series[i].pieces`, on bars that stand: what each one is measured against and how
 *   strong it goes (`bar-pieces.ts`, ADR 0336).
 * - `series[i].lastValue: true`, on a line: its last value is written at its end.
 * - `series[i].leadName`, on a line of a plot with columns: the name it says on its first stretch,
 *   from the edge to its first point (ADR 0339).
 * - `series[i].weight`, on a line: thinner or thicker than usual. `series[i].dashed: true`: its stroke is
 *   cut. `series[i].everyPoint: true`: all its values have their point. `series[i].areaStrength`: its
 *   fill is seen more (ADR 0339). They are closed lists: how much is each one, the theme says.
 * - `series[i].stems: true`, on a line: its points are not joined, and each one stands on a stem from
 *   zero (`stems.ts`, ADR 0361). `series[i].halo: true`: it goes over bars, and is kept apart from
 *   them (`halo.ts`).
 * - `series[i].spacer: true`, on stacked bars and without a name: it only holds up those that go on
 *   top (the base of a waterfall). It is not painted, does not respond to the cursor, does not
 *   appear in the tooltip, in the legend or in the screen reader summary.
 * - `series[i].markArea.filled: false`: the band is not filled and leaves only its name (the
 *   quadrants of a scatter).
 * - `series[i].labelShows`: what the label of each mark says, the value, the share or the name (ADR
 *   0204). `value-format.ts` writes it; here it is only removed for the library.
 * - `series[i].wholeValue`, on a treemap: its parts do not add up to the whole (an average, ADR 0403).
 *   Each rectangle brings its area and the figure it says (`value: [area, figure]`), and this is the
 *   figure of the one around all of them, `null` if it is not known. `value-format.ts` writes them;
 *   here it is only removed for the library, which would say the sum.
 * - `series[i].markLine.data[j].valueIs` (and in `markPoint`): whether the fixed value was put by a
 *   person or comes from a calculation. `value-format.ts` reads it to write it; here it is only
 *   removed for the library.
 * - `series[i].shareStack: true`, on a stack of bars: it is drawn in shares and each bar reaches
 *   100% (ADR 0204). `value-format.ts` changes the data for its shares; here it is only removed for
 *   the library.
 */

import { chartScale } from "@mixto/core";
import { BACKWARDS, barAmount, DOWN, SIDEWAYS, UP } from "./bar-ends";

type Dict = Record<string, unknown>;

/** The key with which a series tells the summary stage that it is not named (`spoken-values.ts`). */
export const UNSPOKEN = "mxUnspoken";

/**
 * The key with which a projection tells the colors stage that it continues the earlier series with
 * its same name (`series-colors.ts`).
 */
export const CONTINUES = "mxContinues";

/** The key with which a comparison series asks for the color of the series right before. */
export const FOLLOWS = "mxFollows";

/** The background of a chart that does not paint it: the ring of a point is of its color. */
export const GROUND = "mxGround";

/** The name a line says on its first stretch, in a plot with columns (`columns.ts`). */
export const LEAD_NAME = "mxLeadName";

/** The key with which a series says which color of the palette it takes. */
export const PLACE = "mxPlace";

/** The category that gathers the others, in the axis and in each of its series. */
export const REST = "mxRest";
export interface Rest {
  readonly at: number;
  readonly drawn: "muted" | "bar";
}

/** The key with which a line says that all its values have their point (`line-end.ts`). */
export const EVERY_POINT = "mxEveryPoint";

/** The key with which a line says that its points stand on stems and are not joined (`stems.ts`). */
export const STEMS = "mxStems";

/** The key with which a line says how much its fill is seen (`line-end.ts`). */
export const AREA_STRENGTH = "mxAreaStrength";

/** The width of a line that is not the usual one. */
export const LINE_WEIGHTS = {
  thin: chartScale.thinLineWidth,
  thick: chartScale.thickLineWidth,
} as const;
export type LineWeight = keyof typeof LINE_WEIGHTS;

/** How much a fill is seen when it is not the usual. */
export const AREA_STRENGTHS = {
  medium: chartScale.mediumAreaOpacity,
  strong: chartScale.strongAreaOpacity,
} as const;
export type AreaStrength = keyof typeof AREA_STRENGTHS;

/**
 * The marks are support: they do not respond to the cursor or open a tooltip. What they say goes in
 * their label.
 */
const QUIET = { silent: true, tooltip: { show: false } };

function isDict(value: unknown): value is Dict {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function quietMark(series: Dict, kind: "markLine" | "markArea" | "markPoint"): Dict {
  const mark = series[kind];
  if (!isDict(mark)) return {};
  const { filled, ...rest } = mark;
  const data = Array.isArray(rest.data)
    ? rest.data.map((item: unknown) => {
        if (!isDict(item)) return item;
        const { valueIs: _written, ...drawn } = item;
        return drawn;
      })
    : rest.data;
  return {
    [kind]: {
      ...rest,
      ...(data === undefined ? {} : { data }),
      ...QUIET,
      ...(kind === "markArea" && filled === false ? { itemStyle: { opacity: 0 } } : {}),
    },
  };
}

/** What the theme gives to a muted line, to a target and to what is over or under zero. */
export interface DeclaredTones {
  readonly muted: string;
  readonly guide: string;
  readonly up: string;
  readonly down: string;
  /** The background the chart goes on. */
  readonly ground: string;
  /** The color of the text. */
  readonly ink: string;
}

/** Each bar with the color of its side of zero, and its tip rounded on that side. */
function signed(
  data: unknown,
  tones: DeclaredTones,
  horizontal: boolean,
  upIsBad: boolean,
): unknown {
  if (!Array.isArray(data)) return data;
  return data.map((item: unknown) => {
    const value = barAmount(item, horizontal);
    if (value === null) return item;
    const under = value < 0;
    const itemStyle = {
      color: under === upIsBad ? tones.up : tones.down,
      borderRadius: horizontal ? (under ? BACKWARDS : SIDEWAYS) : under ? DOWN : UP,
    };
    return isDict(item) ? { ...item, itemStyle } : { value: item, itemStyle };
  });
}

/** Without a color, that of its place of the palette. */
const toneStyle = (color: string | null, style: Dict) => ({
  lineStyle: { ...(color === null ? {} : { color }), ...style },
  itemStyle: color === null ? {} : { color },
  areaStyle: undefined,
});

/** One style over another, for a line that is two things at once: a gray one and a projection. */
const over = (style: unknown, more: Dict): Dict => ({ ...(isDict(style) ? style : {}), ...more });

/** The bar of the category that gathers the others: gray, it is not one more of them. */
function quietRest(series: Dict, tones: DeclaredTones): Dict {
  const rest = series[REST] as Rest | undefined;
  if (rest?.drawn !== "muted" || !Array.isArray(series.data)) return {};
  const data = series.data.map((item: unknown, index) => {
    if (index !== rest.at) return item;
    const one = isDict(item) ? item : { value: item };
    return { ...one, itemStyle: over(one.itemStyle, { color: tones.muted }) };
  });
  return { data };
}

/**
 * The series as the library receives it: without the declarations and with what each one asks for.
 */
export function drawDeclared(series: Dict, tones?: DeclaredTones, horizontal = false): Dict {
  const {
    projected,
    compared,
    unseen,
    muted,
    goalLine,
    palettePlace,
    bySign,
    upIs,
    lastValue,
    leadName,
    weight,
    dashed,
    everyPoint,
    areaStrength,
    stems,
    halo: _drawnApart,
    spacer,
    labelShows: _written,
    wholeValue: _said,
    shareStack: _drawn,
    ...rest
  } = series;
  const width = LINE_WEIGHTS[weight as LineWeight] ?? chartScale.lineWidth;
  // What goes with a line is never thicker than it.
  const besideWidth = Math.min(width, chartScale.comparedLineWidth);
  // A gray line stays gray in its projection and in what it is compared with.
  const toned =
    muted === true && tones
      ? toneStyle(tones.muted, {})
      : goalLine === true && tones
        ? toneStyle(palettePlace === undefined ? tones.guide : null, {
            type: "dashed",
            width: besideWidth,
          })
        : null;
  /** What was chosen for its stroke. A goal keeps its own. */
  const stroke = {
    ...(weight === undefined || goalLine === true ? {} : { width }),
    ...(dashed === true ? { type: "dashed" } : {}),
  };
  const bar = rest.type === "bar";
  // The color chosen for a comparison is seen as it was chosen. One that is not seen is only said.
  const faint =
    unseen === true
      ? { opacity: 0 }
      : palettePlace === undefined
        ? { opacity: chartScale.comparedOpacity }
        : {};
  if (bySign === true && tones) rest.data = signed(rest.data, tones, horizontal, upIs === "bad");
  return {
    ...rest,
    ...(bar && tones ? quietRest(rest, tones) : {}),
    ...(palettePlace === undefined ? {} : { [PLACE]: palettePlace }),
    ...toned,
    ...(Object.keys(stroke).length === 0 ? {} : { lineStyle: over(toned?.lineStyle, stroke) }),
    ...(everyPoint === true ? { [EVERY_POINT]: true, symbolSize: 2 * chartScale.pointRadius } : {}),
    ...(areaStrength === undefined ? {} : { [AREA_STRENGTH]: areaStrength }),
    ...(leadName === undefined ? {} : { [LEAD_NAME]: leadName }),
    ...(goalLine === true && tones ? { showSymbol: false } : {}),
    ...(lastValue === true
      ? {
          endLabel: { ...(isDict(rest.endLabel) ? rest.endLabel : {}), show: true },
          // Lines that end close together push their values apart instead of writing over.
          labelLayout: { moveOverlap: "shiftY" },
        }
      : {}),
    ...quietMark(rest, "markLine"),
    ...quietMark(rest, "markArea"),
    ...quietMark(rest, "markPoint"),
    ...(projected === true
      ? { lineStyle: over(toned?.lineStyle, { ...stroke, type: "dashed" }), [CONTINUES]: true }
      : {}),
    ...(compared === true
      ? {
          lineStyle: over(toned?.lineStyle, {
            ...stroke,
            width: besideWidth,
            ...faint,
          }),
          itemStyle: over(toned?.itemStyle, faint),
          // Pointing at its column lights every point there, also of what does not answer to it.
          ...(unseen === true
            ? { silent: true, emphasis: { disabled: true, itemStyle: { opacity: 0 } } }
            : {}),
          showSymbol: false,
          // Gray, it still fills if it asked to: the two fills tell which one is over the other.
          ...(rest.areaStyle === undefined ? {} : { areaStyle: rest.areaStyle }),
          [FOLLOWS]: true,
        }
      : {}),
    ...(stems === true
      ? {
          [STEMS]: true,
          [EVERY_POINT]: true,
          lineStyle: { opacity: 0 },
          areaStyle: undefined,
          smooth: false,
          ...(projected === true ? { [CONTINUES]: true } : {}),
        }
      : {}),
    ...(spacer === true
      ? {
          itemStyle: { opacity: 0 },
          label: { show: false },
          emphasis: { disabled: true },
          ...QUIET,
          [UNSPOKEN]: true,
        }
      : {}),
  };
}
