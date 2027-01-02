/**
 * The scales are the base ones (ADR 0198, 0214 and 0410). Here what the base promises is checked as
 * a relation between values, not each number on its own: that the factory radius gives the three
 * corners, that the measures go in whole steps and that the font forms a scale with a single figure
 * that rules.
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

  it("el espacio va en múltiplos de 4, y las medidas de componente en medios pasos", () => {
    expect(factoryTheme.spacingUnit).toBe(4);
    for (const [name, byDensity] of Object.entries(componentSizes)) {
      for (const [density, value] of Object.entries(byDensity)) {
        expect(value % 2, `${name} ${density}`).toBe(0);
      }
    }
  });

  it("un control mide 30 de alto, el chico 26 y lo que se toca con el dedo, 40", () => {
    expect(componentSizes.controlHeight.comfortable).toBe(30);
    expect(componentSizes.controlSmallHeight.comfortable).toBe(26);
    for (const density of DENSITIES) {
      expect(componentSizes.controlSmallHeight[density]).toBeLessThan(
        componentSizes.controlHeight[density],
      );
    }
    expect(componentSizes.touchHeight.comfortable).toBe(40);
    expect(componentSizes.cardPadding.comfortable).toBe(14);
  });

  it("en una fila de tabla entra su texto con aire arriba y abajo, en las dos densidades", () => {
    for (const density of DENSITIES) {
      for (const height of [componentSizes.tableRowHeight, componentSizes.dataRowHeight]) {
        expect(height[density]).toBeGreaterThanOrEqual(textScale.body.line + 4);
        // Ten rows and their header fit in half of a laptop screen.
        expect(height[density] * 11).toBeLessThanOrEqual(900 / 2);
      }
    }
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
      support: { size: 12.5, line: 18 },
      body: { size: 13, line: 18 },
      bodyLarge: { size: 13.5, line: 18 },
      displaySmall: { size: 14.5, line: 20 },
      subtitle: { size: 15, line: 20 },
      heading: { size: 16, line: 22 },
      title: { size: 18, line: 24 },
      display: { size: 22, line: 26 },
    });
  });

  it("nada pasa de 22: la cifra de una pieza es lo más grande de una página", () => {
    expect(Math.max(...Object.values(textScale).map((step) => step.size))).toBe(
      textScale.display.size,
    );
    expect(textScale.display.size).toBeLessThanOrEqual(22);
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
