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
 *   its color (`FOLLOWS`, `series-colors.ts`), muted, without fill and without points. A bar goes in
 *   a quiet gray and before the bar it follows (`bar-air.ts`).
 * - `series[i].muted: true`, on a line: what the others are compared against, in a quiet gray.
 * - `series[i].goalLine: true`, on a line: a goal to reach, dashed and gray (ADR 0296).
 * - `series[i].palettePlace: n`, on a line or a bar: the color of the palette it takes, from 0. Without
 *   it, that of its own place (ADR 0329).
 * - `series[i].bySign: true`, on bars without a stack: what is over zero and what is under it take the
 *   colors with which the theme says up and down (ADR 0311). `upIs: "bad"` turns them around: what
 *   grows is not always good (ADR 0332).
 * - `series[i].barValues: true`, on bars: each one writes its value, beside its tip or, in a stack,
 *   inside. `bar-values.ts` takes away those that do not fit.
 * - `series[i].stackTotal: true`, on a stack: its data are the totals. It draws no bar: it writes the
 *   total at the tip of the stack and is the last line of its tooltip.
 * - `xAxis.rest` or `yAxis.rest`: which category gathers the others, and how it is drawn.
 * - `yAxis.unlessWritten: true`, on the axis of the values: it is drawn only when the bars do not
 *   write theirs, because they were not asked to or because they do not fit.
 * - `series[i].lastValue: true`, on a line: its last value is written at its end.
 * - `series[i].spacer: true`, on stacked bars and without a name: it only holds up those that go on
 *   top (the base of a waterfall). It is not painted, does not respond to the cursor, does not
 *   appear in the tooltip, in the legend or in the screen reader summary.
 * - `series[i].markArea.filled: false`: the band is not filled and leaves only its name (the
 *   quadrants of a scatter).
 * - `series[i].labelShows`: what the label of each mark says, the value, the share or the name (ADR
 *   0204). `value-format.ts` writes it; here it is only removed for the library.
 * - `series[i].markLine.data[j].valueIs` (and in `markPoint`): whether the fixed value was put by a
 *   person or comes from a calculation. `value-format.ts` reads it to write it; here it is only
 *   removed for the library.
 * - `series[i].shareStack: true`, on a stack of bars: it is drawn in shares and each bar reaches
 *   100% (ADR 0204). `value-format.ts` changes the data for its shares; here it is only removed for
 *   the library.
 */

import { chartScale, fontWeightScale } from "@mixto/core";
import { BACKWARDS, DOWN, SIDEWAYS, UP } from "./bar-ends";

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

/** The key with which a series says which color of the palette it takes. */
export const PLACE = "mxPlace";

/** The key with which a series says that it takes no color of the palette. */
export const UNPLACED = "mxUnplaced";

/** The key with which bars say where they write their values: beside their tip or inside. */
export const WRITES = "mxWrites";

/** The colors to choose from for what is written inside a bar (`series-colors.ts`). */
export const INKS = "mxInks";

/** The category that gathers the others, in the axis and in each of its series. */
export const REST = "mxRest";
export interface Rest {
  readonly at: number;
  readonly drawn: "figure" | "muted" | "bar";
}

/** The key of a value axis that is drawn only when the bars do not write their values. */
export const UNLESS_WRITTEN = "mxUnlessWritten";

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
  /** What is written, and the background it is read on. */
  readonly text: string;
  readonly paper: string;
  readonly up: string;
  readonly down: string;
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
    const given = isDict(item) ? item.value : item;
    // On a time axis the value goes in a pair with its instant.
    const value = Array.isArray(given) ? given[horizontal ? 0 : 1] : given;
    if (typeof value !== "number") return item;
    const under = value < 0;
    const itemStyle = {
      color: under === upIsBad ? tones.up : tones.down,
      borderRadius: horizontal ? (under ? BACKWARDS : SIDEWAYS) : under ? DOWN : UP,
    };
    return isDict(item) ? { ...item, itemStyle } : { value: given, itemStyle };
  });
}

const toneStyle = (color: string, style: Dict) => ({
  lineStyle: { color, ...style },
  itemStyle: { color },
  areaStyle: undefined,
});

/** One style over another, for a line that is two things at once: a gray one and a projection. */
const over = (style: unknown, more: Dict): Dict => ({ ...(isDict(style) ? style : {}), ...more });

/** What a bar writes: its value stands out, and what it is compared with stays behind. */
const barText = (tones: DeclaredTones, quiet: boolean): Dict => ({
  show: true,
  color: quiet ? tones.guide : tones.text,
  fontWeight: quiet ? fontWeightScale.regular : fontWeightScale.emphasis,
});

/** Where the total of a stack is written: at its tip, by the side it grows to. */
function totalAt(item: unknown, horizontal: boolean): unknown {
  const drawn = isDict(item) ? item.value : item;
  const value = Array.isArray(drawn) ? drawn[1] : drawn;
  const under = typeof value === "number" && value < 0;
  const position = horizontal ? (under ? "left" : "right") : under ? "bottom" : "top";
  return { ...(isDict(item) ? item : { value: drawn }), label: { position } };
}

/** The values bars write and how the category that gathers the others is drawn. */
function drawnBars(series: Dict, tones: DeclaredTones, horizontal: boolean, asked: Dict): Dict {
  const { barValues, stackTotal, compared } = asked;
  const rest = series[REST] as Rest | undefined;
  const stacked = typeof series.stack === "string" && series.stack !== "";
  const inside = stacked && stackTotal !== true;
  const writes = barValues === true || stackTotal === true;
  let data = series.data;
  if (stackTotal === true && Array.isArray(data))
    data = data.map((one) => totalAt(one, horizontal));
  if (rest && rest.drawn !== "bar" && Array.isArray(data)) {
    data = data.map((item: unknown, index) => {
      if (index !== rest.at) return item;
      const one = isDict(item) ? item : { value: item };
      const label = { ...(isDict(one.label) ? one.label : {}) };
      // Without a bar only its figure says it: it is written even if the others are not.
      if (rest.drawn === "figure") {
        const beside = { ...barText(tones, true), ...(stackTotal ? {} : { position: "outside" }) };
        return { ...one, label: inside ? { show: false } : { ...label, ...beside } };
      }
      const color = inside ? tones.text : tones.guide;
      if (stackTotal === true) return { ...one, label: { ...label, color } };
      const itemStyle = { ...(isDict(one.itemStyle) ? one.itemStyle : {}), color: tones.muted };
      return { ...one, itemStyle, label: { ...label, color } };
    });
  }
  return {
    data,
    ...(compared === true ? { itemStyle: { color: tones.muted }, [FOLLOWS]: true } : {}),
    ...(stackTotal === true
      ? { itemStyle: { color: "transparent" }, silent: true, [UNPLACED]: true }
      : {}),
    ...(writes
      ? {
          label: {
            ...(isDict(series.label) ? series.label : {}),
            ...barText(tones, compared === true),
            ...(stackTotal === true ? {} : { position: inside ? "inside" : "outside" }),
          },
          [WRITES]: inside ? "inside" : "beside",
          ...(inside ? { [INKS]: [tones.text, tones.paper] } : {}),
        }
      : {}),
  };
}

/**
 * The series as the library receives it: without the declarations and with what each one asks for.
 */
export function drawDeclared(series: Dict, tones?: DeclaredTones, horizontal = false): Dict {
  const {
    projected,
    compared,
    muted,
    goalLine,
    palettePlace,
    bySign,
    upIs,
    barValues,
    stackTotal,
    lastValue,
    spacer,
    labelShows: _written,
    shareStack: _drawn,
    ...rest
  } = series;
  // A gray line stays gray in its projection and in what it is compared with.
  const toned =
    muted === true && tones
      ? toneStyle(tones.muted, {})
      : goalLine === true && tones
        ? toneStyle(tones.guide, { type: "dashed", width: chartScale.comparedLineWidth })
        : null;
  const bar = rest.type === "bar";
  if (bySign === true && tones) rest.data = signed(rest.data, tones, horizontal, upIs === "bad");
  return {
    ...rest,
    ...(bar && tones
      ? drawnBars(rest, tones, horizontal, { barValues, stackTotal, compared })
      : {}),
    ...(palettePlace === undefined ? {} : { [PLACE]: palettePlace }),
    ...toned,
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
      ? { lineStyle: over(toned?.lineStyle, { type: "dashed" }), [CONTINUES]: true }
      : {}),
    ...(compared === true && !bar
      ? {
          lineStyle: over(toned?.lineStyle, {
            width: chartScale.comparedLineWidth,
            opacity: chartScale.comparedOpacity,
          }),
          itemStyle: over(toned?.itemStyle, { opacity: chartScale.comparedOpacity }),
          showSymbol: false,
          [FOLLOWS]: true,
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
