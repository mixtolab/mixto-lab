/**
 * El catálogo muestra todos los tokens en los dos modos. Lo que se exige sale del esquema del
 * tema y del código de las escalas, no de las listas que el catálogo recorre: un token o una
 * escala nueva que no llegue al catálogo da rojo.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as core from "@mixto/core";
import { factoryTheme, THEME_MODES, themeTokensV5Schema } from "@mixto/core";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type CatalogLabels, TokenCatalog } from "./token-catalog";

const echo = <T extends object>(): T => new Proxy({} as T, { get: (_, key) => String(key) });

const labels: CatalogLabels = {
  modes: { light: "claro", dark: "oscuro" },
  groups: echo(),
  follows: "sigue a",
  sample: echo(),
};

const html = renderToStaticMarkup(<TokenCatalog tokens={factoryTheme} labels={labels} />);

/** El pedazo de la página de cada modo. */
function panel(mode: string): string {
  const parts = html.split(/(?=<section data-mx-scope=)/);
  const found = parts.find((part) => part.startsWith(`<section data-mx-scope="${mode}"`));
  if (!found) throw new Error(`no panel for ${mode}`);
  return found;
}

const shown = (mode: string) =>
  new Set([...panel(mode).matchAll(/data-token="([^"]+)"/g)].map((m) => m[1]));

/** Las claves de un objeto del esquema, mirando dentro de lo opcional. */
function shapeKeys(schema: unknown): string[] {
  if (schema === null || typeof schema !== "object") return [];
  if ("shape" in schema) return Object.keys(schema.shape as object);
  if ("unwrap" in schema && typeof schema.unwrap === "function") return shapeKeys(schema.unwrap());
  return [];
}

function schemaTokens(): string[] {
  // Los valores del tema van en `custom`; `base` no es un valor: dice sobre cuál de fábrica se hizo.
  const { custom } = themeTokensV5Schema.shape;
  const { base: _base, ...shape } = custom.unwrap().shape;
  return Object.entries(shape).flatMap(([key, value]) =>
    key === "light" || key === "dark"
      ? shapeKeys(value).map((color) => `color.${color}`)
      : [`setting.${key}`],
  );
}

/** Cómo se nombra en el catálogo cada escala que exporta `theme-scales.ts`. */
const SCALES: Record<string, (value: unknown) => string[]> = {
  colorPrimitives: (v) =>
    Object.entries(v as Record<string, object>).flatMap(([family, steps]) =>
      Object.keys(steps).map((step) => `primitive.color.${family}.${step}`),
    ),
  sizePrimitives: (v) => Object.keys(v as object).map((k) => `primitive.size.${k}`),
  weightPrimitives: (v) => Object.keys(v as object).map((k) => `primitive.weight.${k}`),
  textScale: (v) =>
    Object.entries(v as Record<string, object>).flatMap(([k, step]) => [
      `text.${k}`,
      `text.${k}.line`,
      ...("tracking" in step ? [`text.${k}.tracking`] : []),
    ]),
  fontWeightScale: (v) => Object.keys(v as object).map((k) => `weight.${k}`),
  NUMERIC_VARIANT: () => ["numeric"],
  spacingSteps: (v) => (v as number[]).map((step) => `spacing.${step}`),
  radiusScale: (v) => Object.keys(v as object).map((k) => `radius.${k}`),
  RADIUS_PILL: () => ["radius.pill"],
  RADIUS_PANEL: () => ["radius.panel"],
  shadowScale: (v) => Object.keys(v as object).map((k) => `shadow.${k}`),
  borderScale: (v) => Object.keys(v as object).map((k) => `border.${k}`),
  strokeScale: (v) => Object.keys(v as object).map((k) => `stroke.${k}`),
  layoutScale: (v) => Object.keys(v as object).map((k) => `layout.${k}`),
  chartScale: (v) => Object.keys(v as object).map((k) => `chart.${k}`),
  cellBreakpointScale: (v) => Object.keys(v as object).map((k) => `cellBreakpoint.${k}`),
  durationScale: (v) =>
    Object.keys(v as object).flatMap((k) => [`duration.${k}`, `reducedMotion.duration.${k}`]),
  easingScale: (v) => Object.keys(v as object).map((k) => `easing.${k}`),
  breakpointScale: (v) => Object.keys(v as object).map((k) => `breakpoint.${k}`),
  layerScale: (v) => Object.keys(v as object).map((k) => `layer.${k}`),
  // Las dos densidades se ven en las filas de cada medida de componente.
  DENSITIES: (v) => (v as string[]).map((density) => `density.${density}.controlHeight`),
  componentSizes: (v) =>
    Object.keys(v as object).flatMap((k) => [
      `component.${k}`,
      `density.comfortable.${k}`,
      `density.compact.${k}`,
    ]),
  componentColors: (v) => Object.keys(v as object).map((k) => `componentColor.${k}`),
  mixedColors: (v) => Object.keys(v as object).map((k) => `componentColor.${k}`),
};

describe("catálogo de tokens", () => {
  it("cubre cada escala que exporta el código", () => {
    const read = (file: string) =>
      readFileSync(
        fileURLToPath(import.meta.resolve(`../../../../../packages/core/src/${file}`)),
        "utf8",
      );
    const source = read("theme-scales.ts") + read("motion.ts");
    const exported = [...source.matchAll(/^export const (\w+)/gm)].map((m) => m[1] ?? "");
    expect(exported.length).toBeGreaterThan(0);
    expect(Object.keys(SCALES).sort()).toEqual(exported.sort());
  });

  it.each(THEME_MODES)("muestra cada token del esquema del tema en %s", (mode) => {
    const tokens = schemaTokens();
    expect(tokens.length).toBeGreaterThan(30);
    const visible = shown(mode);
    expect(tokens.filter((token) => !visible.has(token))).toEqual([]);
  });

  it.each(THEME_MODES)("muestra cada valor de cada escala en %s", (mode) => {
    const values: Record<string, unknown> = core;
    const expected = Object.entries(SCALES).flatMap(([name, ids]) => ids(values[name]));
    const visible = shown(mode);
    expect(expected.filter((token) => !visible.has(token))).toEqual([]);
  });

  it("cada panel muestra los colores de su modo", () => {
    for (const mode of THEME_MODES) {
      const row = /data-token="color\.background".*?<\/li>/s.exec(panel(mode));
      expect(row?.[0]).toContain(`fill="${factoryTheme[mode].background}"`);
      expect(row?.[0]).toContain(`>${factoryTheme[mode].background}<`);
    }
  });
});
