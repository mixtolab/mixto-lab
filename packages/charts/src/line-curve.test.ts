/**
 * A curved line, and what is filled under it, in the drawing of the library. In a stack the bottom
 * of a fill has to be the very line it rests on: otherwise the background is seen between them.
 */
import { chartTheme, factoryTheme } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { openChart } from "./chart";
import { drawCurve } from "./line-curve";
import type { ChartOption } from "./option";
import { SVG_SURFACE } from "./testing/draw";
import { MARKED } from "./testing/marked-values";

type Pen = Parameters<typeof drawCurve>[0];
type Shape = Parameters<typeof drawCurve>[1];
interface Piece {
  readonly type: string;
  readonly shape: Shape;
  buildPath(pen: Pen, shape: Shape): void;
}

/** A pen that keeps each curved stretch, the same whichever way it was drawn. */
function recorder() {
  const stretches: string[] = [];
  let here: readonly number[] = [];
  const written = (points: readonly (readonly number[])[]) =>
    points.map((point) => point.map((one) => one.toFixed(2)).join(" ")).join(" | ");
  const go = (x: number, y: number) => {
    here = [x, y];
  };
  const pen: Pen = {
    moveTo: go,
    lineTo: go,
    bezierCurveTo(x1, y1, x2, y2, x, y) {
      const points = [here, [x1, y1], [x2, y2], [x, y]];
      stretches.push(written((here[0] ?? 0) <= x ? points : [...points].reverse()));
      go(x, y);
    },
    closePath: () => undefined,
  };
  return { pen, stretches };
}

const curved = { type: "line" as const, smooth: 0.4, smoothMonotone: "x" as const };
const DAYS = ["a", "b", "c", "d", "e", "f"];

function pieces(series: readonly object[]) {
  const option = {
    xAxis: { type: "category", data: DAYS },
    yAxis: { type: "value" },
    series: series.map((one) => ({ ...curved, ...one })),
  } as unknown as ChartOption;
  const { chart } = openChart(
    null,
    {
      theme: chartTheme(factoryTheme, "light"),
      option,
      values: MARKED,
      language: "en",
      motion: false,
    },
    SVG_SURFACE,
  );
  const drawn = chart.getZr().storage.getDisplayList(true) as unknown as readonly Piece[];
  const of = (type: string) =>
    drawn
      .filter((piece) => piece.type === type)
      .map((piece) => {
        const { pen, stretches } = recorder();
        piece.buildPath(pen, piece.shape);
        return stretches;
      });
  const found = { lines: of("ec-polyline"), fills: of("ec-polygon") };
  chart.dispose();
  return found;
}

const stacked = (data: (number | null)[]) => ({ stack: "all", areaStyle: {}, data });

describe("a curved line", () => {
  it.each([
    ["a gap in the part on top", [3, 5, 4, 6, 5, 7], [2, 4, null, 3, 5, 4]],
    ["a part that starts late and ends early", [3, 5, 4, 6, 5, 7], [null, 4, 2, 3, 5, null]],
    ["a gap in both", [3, 5, null, 6, 5, 7], [2, 4, null, 3, 5, 4]],
  ])("rests on the one below it: %s", (_what, below, above) => {
    const { lines, fills } = pieces([stacked(below), stacked(above)]);
    const known = new Set(lines.flat());
    const rests = fills[1] ?? [];
    expect(rests.length).toBeGreaterThan(0);
    expect(rests.filter((stretch) => !known.has(stretch))).toEqual([]);
  });

  it("leaves and arrives level, also at its two ends", () => {
    const { pen, stretches } = recorder();
    drawCurve(pen, { points: [0, 10, 10, 20], smooth: 0.4 });
    expect(stretches).toEqual(["0.00 10.00 | 4.00 10.00 | 6.00 20.00 | 10.00 20.00"]);
  });

  it("is cut where there is no value, and a point alone draws nothing", () => {
    const { lines } = pieces([{ data: [3, null, 4, null, 5, 6] }]);
    expect(lines[0]).toHaveLength(1);
  });

  it("leaves a straight one as the library draws it", () => {
    const { lines } = pieces([{ smooth: false, data: [3, 5, 4, 6, 5, 7] }]);
    expect(lines[0]).toEqual([]);
  });
});
