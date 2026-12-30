/**
 * What a chart really painted, in pixels: the bars, with their border already taken away, and the
 * texts. A bar can be in the drawing and not be seen (ADR 0335).
 */
import type { ChartTheme } from "@mixto/core";
import { openChart } from "../chart";
import type { ChartOption } from "../option";
import type { ChartValues } from "../value-format";
import { SVG_SURFACE, svgOf } from "./draw";
import { SETTINGS } from "./pieces";

interface Style {
  readonly fill?: unknown;
  readonly stroke?: unknown;
  readonly lineWidth?: number;
  readonly text?: string;
}
interface Piece {
  readonly type: string;
  readonly style: Style;
  readonly parent?: { readonly type: string } | null;
  readonly invisible?: boolean;
  readonly transform?: number[] | null;
  getBoundingRect(): {
    clone(): {
      x: number;
      y: number;
      width: number;
      height: number;
      applyTransform(m: number[]): void;
    };
  };
}

export interface PaintedBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly fill: string;
}
export interface PaintedBar extends PaintedBox {
  /** The radius of its corners, from the top left one and clockwise. */
  readonly round: readonly number[];
}
export interface PaintedText extends PaintedBox {
  readonly text: string;
}
export interface Painted {
  /** The bars that are seen, by series, each with what its border leaves. */
  readonly bars: readonly (readonly PaintedBar[])[];
  readonly texts: readonly PaintedText[];
}

export interface Paper {
  readonly width?: number;
  readonly height?: number;
  readonly theme?: ChartTheme;
  readonly values?: ChartValues;
}

type Chart = ReturnType<typeof openChart>["chart"];
interface Models {
  getModel(): {
    getSeriesByIndex(index: number): {
      getData(): {
        count(): number;
        getItemGraphicEl(at: number): Piece | undefined;
      };
    };
  };
}

function boxOf(piece: Piece): PaintedBox {
  const rect = piece.getBoundingRect().clone();
  if (piece.transform) rect.applyTransform(piece.transform);
  const fill = typeof piece.style.fill === "string" ? piece.style.fill : "none";
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, fill };
}

function boxesOf(chart: Chart, option: ChartOption): Painted {
  svgOf(chart);
  const models = (chart as unknown as Models).getModel();
  const bars = option.series.map((series, index) => {
    if (series.type !== "bar") return [];
    const data = models.getSeriesByIndex(index).getData();
    return Array.from({ length: data.count() }, (_, at): PaintedBar => {
      const piece = data.getItemGraphicEl(at) as
        | (Piece & { shape: PaintedBox & { r?: number | number[] } })
        | undefined;
      if (!piece) return { x: 0, y: 0, width: 0, height: 0, fill: "none", round: [] };
      const { x, y, width, height } = piece.shape;
      const border = piece.style.stroke ? (piece.style.lineWidth ?? 0) : 0;
      const [left, right] = [Math.min(x, x + width), Math.max(x, x + width)];
      const [top, bottom] = [Math.min(y, y + height), Math.max(y, y + height)];
      return {
        x: left + border / 2,
        y: top + border / 2,
        width: Math.max(0, right - left - border),
        height: Math.max(0, bottom - top - border),
        fill: typeof piece.style.fill === "string" ? piece.style.fill : "none",
        round: [piece.shape.r ?? 0].flat(),
      };
    });
  });
  const pieces = chart.getZr().storage.getDisplayList(true) as unknown as readonly Piece[];
  const texts = pieces.flatMap((piece): PaintedText[] =>
    piece.type === "tspan" && !piece.invisible && piece.style.text
      ? [{ ...boxOf(piece), text: piece.style.text }]
      : [],
  );
  return { bars, texts };
}

/** A chart of that size, at rest. */
export function drawnBoxes(option: ChartOption, paper: Paper = {}): Painted {
  const { width = SVG_SURFACE.width, height = SVG_SURFACE.height, theme, values } = paper;
  const settings = {
    ...SETTINGS,
    ...(theme ? { theme } : {}),
    ...(values ? { values } : {}),
    option,
  };
  const { chart } = openChart(null, settings, { ...SVG_SURFACE, width, height });
  const all = boxesOf(chart, option);
  chart.dispose();
  return all;
}
