/**
 * What goes around the bars measured against something (`bar-pieces.ts`, ADR 0336): what they lack,
 * the level they are measured against and the line of zero. None of it is part of a bar, so it is
 * drawn beside it and follows it frame by frame, also while it grows.
 */
import { chartScale } from "@mixto/core";
import {
  type BarData,
  type BarSeries,
  clear,
  PIECES,
  type PieceModels,
  type Resolved,
} from "./bar-pieces";
import { block, type Drawing, type Loose, level, words } from "./lib";

/** How visible what is missing is: in gray, and in a color, be it chosen or the one of going down. */
const MISSING = 0.42;
const TINTED = 0.2;
const MISSING_LEVEL = 0.7;
/** The level on a bar that goes over it, and the mark of a goal. */
const LEVEL_WIDTH = 1.5;
const GOAL_WIDTH = 2;
const GOAL_REACH = 3;
const DASHED = { lineWidth: 1.25, lineDash: [3, 3] };
const ZERO_WIDTH = 1.25;
/** Between the line of zero and its figure. */
const ZERO_GAP = 10;

/** What is used of the library's chart. */
export interface PiecesChart {
  getModel(): PieceModels;
  convertToPixel(finder: { xAxisIndex: number } | { yAxisIndex: number }, value: number): number;
  getWidth(): number;
}
export interface PiecesLook {
  readonly muted: string;
  readonly guide: string;
  readonly down: string;
  /** The colors of the series, in their order. */
  readonly palette: readonly string[];
  readonly font: { readonly family: string; readonly size: number };
  readonly text: string;
  /** Where the columns start; `null`, the plot has its axis. */
  readonly start: number | null;
  /** How zero is written, as the axis writes it. */
  readonly zero: string;
}

const finite = (value: number | undefined): value is number =>
  value !== undefined && Number.isFinite(value);

/** A bar as it is drawn right now: where it goes, and how much of it has already grown. */
interface Grown {
  readonly left: number;
  readonly right: number;
  readonly share: number;
}

function grownBars(chart: PiecesChart, data: BarData, count: number): (Grown | null)[] {
  const places = Array.from({ length: count }, (_, at): Grown | null => {
    const box = data.getItemLayout(at);
    if (!box || !finite(box.x) || !finite(box.width) || !finite(box.height)) return null;
    const now = data.getItemGraphicEl(at)?.shape?.height;
    const share = box.height === 0 || !finite(now) ? 1 : now / box.height;
    return { left: box.x, right: box.x + box.width, share };
  });
  // A category without a bar still has its goal: it goes where its bar would.
  const known = places.findIndex((one) => one !== null);
  const model = places[known];
  if (!model) return places;
  const middle = (at: number) => chart.convertToPixel({ xAxisIndex: 0 }, at);
  const from = model.left - middle(known);
  return places.map(
    (one, at) =>
      one ?? {
        left: middle(at) + from,
        right: middle(at) + from + (model.right - model.left),
        share: 1,
      },
  );
}

/** What goes around the bars of a series, as they are drawn right now. */
function around(chart: PiecesChart, series: BarSeries, look: PiecesLook): Loose[] {
  const pieces = series.get(PIECES) as Resolved | undefined;
  if (!pieces?.against) return [];
  const { against, kind = "compared", place, open = [], bad = false } = pieces;
  const chosen = place === undefined ? undefined : look.palette[place % look.palette.length];
  /** What is measured against has the color somebody chose or, if nobody did, a gray. */
  const tint = bad ? look.down : chosen;
  const mark = chosen ?? look.text;
  const data = series.getData();
  const yAxisIndex = Number(series.get("yAxisIndex") ?? 0);
  const heightOf = (value: number) => chart.convertToPixel({ yAxisIndex }, value);
  const zero = heightOf(0);
  const made: Loose[] = [];
  const line = (from: number, to: number, y: number, color: string, width: number, more = {}) =>
    made.push(level({ from, to, y }, { stroke: color, lineWidth: width, ...more }, 3));
  grownBars(chart, data, against.length).forEach((bar, at) => {
    const base = against[at];
    if (!bar || base === null || base === undefined) return;
    const box = data.getItemLayout(at);
    const has = box !== undefined && finite(box.height);
    const short = has ? Math.abs(heightOf(base) - zero) > Math.abs(box.height) + 0.5 : false;
    const same =
      !has || box.height === 0 || Math.sign(heightOf(base) - zero) === Math.sign(box.height);
    const now = zero + (heightOf(base) - zero) * bar.share;
    if (kind === "level") {
      line(bar.left - GOAL_REACH, bar.right + GOAL_REACH, now, chosen ?? look.guide, LEVEL_WIDTH);
      return;
    }
    if (has && short && same && kind !== "peer") {
      const tip = zero + box.height * bar.share;
      const shape = { left: bar.left, right: bar.right, from: tip, to: now };
      const still = open.includes(at);
      const round = kind === "compared" ? chartScale.barRadius : 0;
      made.push(
        still
          ? block(shape, { fill: "none", stroke: chosen ?? look.guide, ...DASHED }, 1)
          : block(
              shape,
              { fill: tint ? clear(tint, TINTED) : clear(look.muted, MISSING) },
              1,
              round,
            ),
      );
      if (kind === "compared") {
        const color = chosen ?? clear(look.guide, MISSING_LEVEL);
        line(bar.left + round / 2, bar.right - round / 2, now, color, LEVEL_WIDTH);
      }
    } else if (kind === "compared") {
      line(bar.left, bar.right, now, chosen ?? look.guide, LEVEL_WIDTH);
    }
    if (kind === "goal") {
      line(bar.left - GOAL_REACH, bar.right + GOAL_REACH, now, mark, GOAL_WIDTH);
    }
  });
  if (kind === "limit" && look.start !== null) {
    const limit = against.find((one) => one !== null);
    if (limit !== undefined && limit !== null) {
      line(look.start, chart.getWidth(), heightOf(limit), look.text, DASHED.lineWidth, DASHED);
    }
  }
  return made;
}

/** The line of zero with its figure, when something goes under it: with an axis, that says it. */
function zeroLine(chart: PiecesChart, look: PiecesLook): Loose[] {
  const { start } = look;
  if (start === null) return [];
  let under = false;
  chart.getModel().eachSeriesByType("bar", (series) => {
    const pieces = series.get(PIECES) as Resolved | undefined;
    if (!pieces) return;
    const data = series.getData();
    for (let at = 0; at < data.count(); at += 1) {
      if ((data.getItemLayout(at)?.height ?? 0) > 0) under = true;
    }
    if (pieces.against?.some((one) => one !== null && one < 0)) under = true;
  });
  if (!under) return [];
  const y = chart.convertToPixel({ yAxisIndex: 0 }, 0);
  const { size, family } = look.font;
  return [
    level(
      { from: start, to: chart.getWidth(), y },
      { stroke: look.text, lineWidth: ZERO_WIDTH },
      4,
    ),
    words(look.zero, {
      x: start - ZERO_GAP,
      y: y - size / 2,
      width: Math.max(0, start - ZERO_GAP),
      align: "right",
      fill: look.guide,
      fontFamily: family,
      fontSize: size,
    }),
  ];
}

/** A drawing said in words, to know whether anything moved. */
const said = (pieces: readonly Loose[]) =>
  JSON.stringify(pieces.map((one) => [one.type, "shape" in one ? one.shape : null, one.style]));

/**
 * Keeps what goes around the bars next to what the library draws. `sync` is called on each frame:
 * nothing is touched if nothing moved.
 */
export function barPieces(chart: PiecesChart, drawing: Drawing) {
  let pieces: Loose[] = [];
  let before = "";
  return (look: PiecesLook) => {
    const made: Loose[] = [];
    chart.getModel().eachSeriesByType("bar", (series) => {
      made.push(...around(chart, series, look));
    });
    made.push(...zeroLine(chart, look));
    const now = said(made);
    if (now === before || (made.length === 0 && pieces.length === 0)) return;
    before = now;
    for (const piece of pieces) drawing.remove(piece);
    pieces = made;
    for (const piece of pieces) drawing.add(piece);
  };
}
