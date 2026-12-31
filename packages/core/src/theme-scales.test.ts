/**
 * The scales are the base ones (ADR 0198 and 0214). Here what the base promises is checked as a
 * relation between values, not each number on its own: that the factory radius gives the three
 * corners, that spacing goes in multiples of 4 and that the font forms a scale with a single main
 * figure.
 */
import { describe, expect, it } from "vitest";
import { factoryTheme } from "./theme";
import {
  chartScale,
  componentSizes,
  DENSITIES,
  fontWeightScale,
  radiusScale,
  strokeScale,
  textScale,
} from "./theme-scales";

describe("las escalas de la base", () => {
  it("el radio de fábrica da las tres esquinas: 3 en una marca, 6 en un control y 9 en una hoja", () => {
    const { radius } = factoryTheme;
    expect([radiusScale.small, radiusScale.base, radiusScale.large].map((n) => n * radius)).toEqual(
      [3, 6, 9],
    );
    // The tip of a bar does not exceed the corner of a control.
    expect(chartScale.barRadius).toBeLessThanOrEqual(radius);
  });

  it("el espacio va en múltiplos de 4, y las medidas de componente también", () => {
    expect(factoryTheme.spacingUnit).toBe(4);
    for (const [name, byDensity] of Object.entries(componentSizes)) {
      for (const [density, value] of Object.entries(byDensity)) {
        expect(value % 4, `${name} ${density}`).toBe(0);
      }
    }
  });

  it("un control mide 32 de alto, el chico 28 y lo que se toca con el dedo, 44", () => {
    // Those of the approved sample (ADR 0292).
    expect(componentSizes.controlHeight.comfortable).toBe(32);
    expect(componentSizes.controlSmallHeight.comfortable).toBe(28);
    for (const density of DENSITIES) {
      expect(componentSizes.controlSmallHeight[density]).toBeLessThan(
        componentSizes.controlHeight[density],
      );
    }
    expect(componentSizes.touchHeight.comfortable).toBe(44);
    expect(componentSizes.tableRowHeight.comfortable).toBe(44);
    expect(componentSizes.cardPadding.comfortable).toBe(20);
  });

  it("la letra es una escala: cada paso es más grande que el anterior y su línea le alcanza", () => {
    const steps = Object.entries(textScale);
    for (const [index, [name, step]] of steps.entries()) {
      expect(step.line, name).toBeGreaterThanOrEqual(step.size);
      const previous = steps[index - 1]?.[1];
      if (previous) expect(step.size, name).toBeGreaterThan(previous.size);
    }
  });

  it("los pasos que la base nombra tienen su tamaño y su línea", () => {
    expect(textScale).toMatchObject({
      caption: { size: 12, line: 16 },
      support: { size: 13, line: 20 },
      body: { size: 14, line: 20 },
      bodyLarge: { size: 15, line: 22 },
      subtitle: { size: 18, line: 26 },
      title: { size: 23, line: 28 },
      displaySmall: { size: 28, line: 34 },
      display: { size: 44, line: 48 },
    });
  });

  it("las cifras pesan 600, como los títulos: no hay cifra fina", () => {
    expect(fontWeightScale.figure).toBe(600);
    expect(fontWeightScale.figure).toBeGreaterThanOrEqual(fontWeightScale.strong);
  });

  it("las medidas de un gráfico son las de sus reglas", () => {
    expect(chartScale).toEqual({
      lineWidth: 2,
      thinLineWidth: 1.25,
      thickLineWidth: 3,
      endPointRadius: 4,
      endPointRing: 2,
      pointRadius: 3,
      areaOpacity: 0.1,
      mediumAreaOpacity: 0.2,
      strongAreaOpacity: 0.35,
      comparedOpacity: 0.45,
      comparedLineWidth: 1.5,
      barMaxWidth: 40,
      barRadius: 4,
      markGap: 2,
      valueTicks: 4,
      trackHeight: 8,
      endLabelGap: 8,
      endLabelShare: 0.3,
    });
    expect(strokeScale.line).toBe(chartScale.lineWidth);
  });
});
