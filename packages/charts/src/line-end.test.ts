import { chartScale, chartTheme, factoryTheme } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { type LineAreaModels, type LineEndModels, showLineEnds, softenLineAreas } from "./line-end";
import { chartStyle } from "./style";

/** A fake line series: its values and the style the stage leaves on each point. */
function lineOf(values: readonly (number | null)[], baseAxis: "x" | "y" = "x") {
  const styles = values.map(
    () => ({}) as { opacity?: number; stroke?: unknown; lineWidth?: number },
  );
  const asked: string[] = [];
  const series = {
    getBaseAxis: () => ({ dim: baseAxis }),
    getData: () => ({
      count: () => values.length,
      mapDimension: (axis: string) => {
        asked.push(axis);
        return `valor-${axis}`;
      },
      get: (_dimension: string, index: number) => values[index] ?? Number.NaN,
      ensureUniqueItemVisual: (index: number) => {
        const style = styles[index];
        if (!style) throw new Error("no such point");
        return style;
      },
    }),
  };
  return { series, styles, asked };
}

const models = (...lines: ReturnType<typeof lineOf>[]): LineEndModels => ({
  get: () => "#fondo",
  eachSeriesByType: (_type, each) => {
    for (const line of lines) each(line.series);
  },
});

describe("el punto final de una línea", () => {
  it("solo el último punto se ve, con un anillo del color del fondo", () => {
    const line = lineOf([10, 20, 30]);
    showLineEnds(models(line));
    expect(line.styles.map((style) => style.opacity)).toEqual([0, 0, 1]);
    expect(line.styles[2]).toEqual({
      opacity: 1,
      stroke: "#fondo",
      lineWidth: chartScale.endPointRing,
    });
    // The others get no ring: transparent, they are still there to be able to choose them.
    expect(line.styles[0]).toEqual({ opacity: 0 });
  });

  it("el último es el último que tiene valor: lo que sigue vacío no cuenta", () => {
    const line = lineOf([10, 20, null, null]);
    showLineEnds(models(line));
    expect(line.styles.map((style) => style.opacity)).toEqual([0, 1, 0, 0]);
  });

  it("a point alone between two gaps is also seen: no line passes by it", () => {
    const line = lineOf([5, null, 10, null, 20, 30, null, 40]);
    showLineEnds(models(line));
    expect(line.styles.map((style) => style.opacity)).toEqual([1, 0, 1, 0, 0, 0, 0, 1]);
  });

  it("una serie sin ningún valor no muestra ningún punto", () => {
    const line = lineOf([null, null]);
    showLineEnds(models(line));
    expect(line.styles.map((style) => style.opacity)).toEqual([0, 0]);
  });

  it("cada serie tiene su propio final", () => {
    const real = lineOf([1, 2, 3, null]);
    const projected = lineOf([null, null, 3, 4]);
    showLineEnds(models(real, projected));
    expect(real.styles.map((style) => style.opacity)).toEqual([0, 0, 1, 0]);
    expect(projected.styles.map((style) => style.opacity)).toEqual([0, 0, 0, 1]);
  });

  it("el valor se lee del eje que no es el de las categorías, también en una línea acostada", () => {
    const upright = lineOf([1, 2]);
    const sideways = lineOf([1, 2], "y");
    showLineEnds(models(upright, sideways));
    expect(upright.asked).toEqual(["y"]);
    expect(sideways.asked).toEqual(["x"]);
  });
});

describe("el relleno bajo una línea", () => {
  const models = (...options: { areaStyle?: object | null }[]): LineAreaModels => ({
    eachSeriesByType: (_type, each) => {
      for (const option of options) each({ option });
    },
  });

  it("la línea que lo pidió lo lleva al 10 %, y conserva lo demás que traía", () => {
    const asked = { areaStyle: {} };
    const withMore = { areaStyle: { origin: "start" } };
    softenLineAreas(models(asked, withMore));
    expect(asked.areaStyle).toEqual({ opacity: chartScale.areaOpacity });
    expect(withMore.areaStyle).toEqual({ origin: "start", opacity: chartScale.areaOpacity });
    expect(chartScale.areaOpacity).toBe(0.1);
  });

  it("una línea que no lo pidió sigue sin relleno: para la librería, tenerlo escrito es pedirlo", () => {
    const plain: { areaStyle?: object | null } = {};
    const none: { areaStyle?: object | null } = { areaStyle: null };
    softenLineAreas(models(plain, none));
    expect(plain).toEqual({});
    expect(none).toEqual({ areaStyle: null });
  });

  it("el tema no trae relleno para las líneas: si lo trajera, todas saldrían con él", () => {
    for (const mode of ["light", "dark"] as const) {
      expect(chartStyle(chartTheme(factoryTheme, mode)).line).not.toHaveProperty("areaStyle");
    }
  });

  it("no escribe sobre el objeto de la opción", () => {
    const shared = {};
    const one = { areaStyle: shared };
    softenLineAreas(models(one));
    expect(shared).toEqual({});
  });
});
