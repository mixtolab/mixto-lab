import { CHART_CATEGORICAL_TOKENS } from "@mixto/core";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChartLegend, lineSample, PALETTE_FILLS, paletteFill } from "./legend";
import { PART_NAME } from "./name";

describe("la leyenda de un gráfico", () => {
  it("sus rellenos son la paleta categórica del tema, en su orden", () => {
    // `chart1` comes out to CSS as `--mx-chart-1`, and its fill class is `bg-chart-1`.
    const classes = CHART_CATEGORICAL_TOKENS.map((token) => `bg-${token.replace(/(\d+)$/, "-$1")}`);
    expect([...PALETTE_FILLS]).toEqual(classes);
  });

  it("al acabarse la paleta vuelve a empezar, como la capa de gráficos", () => {
    const count = CHART_CATEGORICAL_TOKENS.length;
    expect(paletteFill(0)).toBe("bg-chart-1");
    expect(paletteFill(count)).toBe("bg-chart-1");
    expect(paletteFill(count + 1)).toBe("bg-chart-2");
  });

  it("escribe cada nombre entero, con la muestra de su color", () => {
    const html = renderToStaticMarkup(<ChartLegend names={["Norte", "Sur", "Norte"]} />);
    const items = [...html.matchAll(/<li[^>]*>(.*?)<\/li>/g)].map(([, inner = ""]) => inner);
    expect(items).toHaveLength(3);
    expect(items[1]).toContain(`class="size-2 shrink-0 rounded-pill bg-chart-2"`);
    expect(items[1]).toContain(`<span class="${PART_NAME}">Sur</span>`);
    // The swatch is an ornament: the name is what is read.
    expect(items[2]).toContain(
      `aria-hidden="true" class="size-2 shrink-0 rounded-pill bg-chart-3"`,
    );
  });

  it("acompaña a cada nombre con lo que el widget diga de esa parte, si dice algo", () => {
    const html = renderToStaticMarkup(
      <ChartLegend names={["Norte", "Sur"]} details={["40 · 25,0 %", null]} />,
    );
    const items = [...html.matchAll(/<li[^>]*>(.*?)<\/li>/g)].map(([, inner = ""]) => inner);
    expect(items[0]).toContain(">40 · 25,0 %</span>");
    expect(items[1]?.match(/<span/g)).toHaveLength(2);
  });

  it("paints the color each one asked for, and that of its place for the rest (ADR 0329)", () => {
    const html = renderToStaticMarkup(
      <ChartLegend names={["North", "South", "East"]} colors={["chart5", undefined]} />,
    );
    const items = [...html.matchAll(/<li[^>]*>(.*?)<\/li>/g)].map(([, inner = ""]) => inner);
    expect(items[0]).toContain("bg-chart-5");
    expect(items[1]).toContain("bg-chart-2");
    expect(items[2]).toContain("bg-chart-3");
  });
});

describe("the sample of a line", () => {
  it("is what the layer draws: its color, a gray or dashes, and never two of them at odds", () => {
    expect(lineSample({ color: "chart3" })).toBe("h-0.5 w-3 shrink-0 rounded-pill bg-chart-3");
    expect(lineSample({})).toContain("bg-chart-muted");
    // A gray line is gray even if a color was chosen for it before.
    expect(lineSample({ tone: "muted", color: "chart3" })).toContain("bg-chart-muted");
    expect(lineSample({ tone: "target" })).toBe(
      "w-5 shrink-0 border-t-thick border-dashed border-chart-guide",
    );
    expect(lineSample({ tone: "target", color: "chart3" })).toContain("border-chart-3");
    expect(lineSample({ color: "chart2", dashed: true })).toContain("border-dashed border-chart-2");
    expect(lineSample({ dashed: true })).toContain("border-dashed border-chart-muted");
    // Beside its figures the layer writes the gray darker, and a color as always.
    expect(lineSample({ tone: "muted", inColumns: true })).toContain("bg-chart-guide");
    expect(lineSample({ color: "chart3", inColumns: true })).toContain("bg-chart-3");
  });
});
