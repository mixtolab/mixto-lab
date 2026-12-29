/**
 * Where the drawing falls inside the canvas (review, what task 14 saw in its captures): with the
 * library's factory margins there was a gap under the drawing and another on the left, and the
 * label of a reference line went after the end of the line, where the canvas edge cut it («Meta
 * 2…»). It is measured with the boxes the library calculates for each piece, text included.
 */
import { type ChartTheme, chartTheme, factoryTheme } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { openChart } from "./chart";
import { type ChartOption, ChartOptionError, checkChartOption } from "./option";
import { SVG_SURFACE } from "./testing/draw";
import { MARKED } from "./testing/marked-values";

const { width, height } = SVG_SURFACE;

interface Extent {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The box that all that is painted takes, and that of each text. */
function drawn(theme: ChartTheme, option: ChartOption) {
  const settings = { theme, option, values: MARKED, language: "es", motion: false } as const;
  const { chart } = openChart(null, settings, SVG_SURFACE);
  chart.getZr().flush();
  const all: Extent = { left: width, top: height, right: 0, bottom: 0 };
  const texts: Array<Extent & { text: string }> = [];
  for (const element of chart.getZr().storage.getDisplayList(true)) {
    if (element.invisible) continue;
    const rect = element.getBoundingRect().clone();
    if (rect.width === 0 && rect.height === 0) continue;
    rect.applyTransform(element.getComputedTransform());
    const box = {
      left: rect.x,
      top: rect.y,
      right: rect.x + rect.width,
      bottom: rect.y + rect.height,
    };
    all.left = Math.min(all.left, box.left);
    all.top = Math.min(all.top, box.top);
    all.right = Math.max(all.right, box.right);
    all.bottom = Math.max(all.bottom, box.bottom);
    const text = (element as { style?: { text?: unknown } }).style?.text;
    if (typeof text === "string" && text.trim() !== "") texts.push({ ...box, text });
  }
  chart.dispose();
  return { all, texts };
}

const theme = chartTheme(factoryTheme, "light");
/**
 * What is accepted extra on measuring a text. For the sides of the drawing up to two space units
 * are accepted: the library adds to a stroke's box its margin for the cursor, and leaves 3 px extra
 * next to the labels of an axis. With the factory margins, 80 px were left below.
 */
const SLACK = 2;

const lines: ChartOption = {
  xAxis: { type: "category", data: ["Uno", "Dos", "Tres", "Cuatro", "Cinco"] },
  yAxis: { type: "value" },
  series: [
    {
      type: "line",
      name: "Norte",
      data: [3, 5, 2, 8, 6],
      markLine: {
        data: [{ name: "Meta 2026", yAxis: 7, valueIs: "entered" }, { type: "average" }],
      },
    },
  ],
};

const bars: ChartOption = {
  xAxis: { type: "value" },
  yAxis: { type: "category", data: ["Uno", "Dos", "Tres"] },
  series: [
    {
      type: "bar",
      name: "Norte",
      data: [3, 5, 8],
      markLine: { data: [{ name: "Meta 2026", xAxis: 8, valueIs: "entered" }] },
    },
  ],
};

describe.each([
  ["líneas", lines],
  ["barras echadas", bars],
])("el dibujo de %s en su lienzo", (_, option) => {
  it("llena el lienzo hasta el margen del tema, sin el hueco de fábrica", () => {
    const { all } = drawn(theme, option);
    for (const [side, gap] of [
      ["izquierda", all.left],
      ["arriba", all.top],
      ["derecha", width - all.right],
      ["abajo", height - all.bottom],
    ] as const) {
      expect({ side, fits: gap >= 0 && gap <= 2 * theme.space }).toEqual({ side, fits: true });
    }
  });

  it("ningún texto se sale del lienzo, tampoco la etiqueta de una línea de referencia", () => {
    const { texts } = drawn(theme, option);
    const outside = texts.filter(
      (t) =>
        t.left < -SLACK || t.top < -SLACK || t.right > width + SLACK || t.bottom > height + SLACK,
    );
    expect(outside.map((t) => t.text)).toEqual([]);
    expect(texts.some((t) => t.text.startsWith("Meta 2026"))).toBe(true);
  });

  it("el margen sale del tema: con otra unidad de espacio, cambia", () => {
    const wide = { ...theme, space: theme.space * 4 };
    expect(drawn(wide, option).all.left).toBeGreaterThan(
      drawn(theme, option).all.left + theme.space,
    );
  });
});

describe("la etiqueta de una línea de referencia", () => {
  it.each(["start", "end"])("no se puede sacar de la grilla con `%s`", (position) => {
    const outside = {
      ...lines,
      series: [
        { ...lines.series[0], type: "line" as const, markLine: { label: { position }, data: [] } },
      ],
    };
    expect(() => checkChartOption(outside)).toThrow(ChartOptionError);
    expect(() => checkChartOption(outside)).toThrow("series[0].markLine.label.position");
  });

  it("puede ir en cualquier lugar dentro del dibujo", () => {
    const inside = {
      ...lines,
      series: [
        {
          ...lines.series[0],
          type: "line" as const,
          markLine: { label: { position: "insideStartTop" }, data: [] },
        },
      ],
    };
    expect(() => checkChartOption(inside)).not.toThrow();
  });
});
