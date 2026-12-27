import { CHART_CATEGORICAL_TOKENS } from "@mixto/core";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChartLegend, PALETTE_FILLS, paletteFill } from "./legend";
import { PART_NAME } from "./name";

describe("la leyenda de un gráfico", () => {
  it("sus rellenos son la paleta categórica del tema, en su orden", () => {
    // `chart1` sale al CSS como `--mx-chart-1`, y su clase de relleno es `bg-chart-1`.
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
    // La muestra es un adorno: el nombre es lo que se lee.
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
});
