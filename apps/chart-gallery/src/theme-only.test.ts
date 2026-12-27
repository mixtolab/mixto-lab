/** Ningún color de la galería va escrito a mano: todo sale del tema. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { factoryTheme, type ThemeTokens } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { absurdTheme } from "../scripts/absurd-theme";
import { CHART_IDS } from "./charts";
import { toHex } from "./colors";
import type { ChartContext } from "./context";
import { datasets } from "./data";
import { echartsOption } from "./echarts/options";
import { echartsTheme } from "./echarts/theme";
import { MESSAGES } from "./i18n";
import { chartTokens } from "./tokens";
import { vegaConfig } from "./vega/config";
import { vegaSpec } from "./vega/specs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const LITERAL_COLOR = /#[0-9a-fA-F]{3,8}\b|\b(rgba?|hsla?|oklch|oklab|lab|lch|hwb|color)\(/;
const NAMED_COLOR =
  /["'`:]\s*(white|black|red|green|blue|gray|grey|silver|orange|yellow|purple|pink|teal|navy|steelblue)\b\s*["'`;]/i;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.(ts|css|html|json)$/.test(entry.name) && !entry.name.endsWith(".test.ts")
      ? [full]
      : [];
  });
}

const withoutComments = (text: string) =>
  text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

/** Todos los textos de un valor, con su ruta. */
function strings(value: unknown, path = ""): Array<[string, string]> {
  if (typeof value === "string") return [[path, value]];
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, inner]) => strings(inner, `${path}.${key}`));
}

const MODES = ["light", "dark"] as const;
const themes: Array<[string, ThemeTokens]> = [
  ["de fábrica", factoryTheme],
  ["de colores absurdos", absurdTheme()],
];

describe("código de la galería", () => {
  it("ningún archivo escribe un color", () => {
    const files = [...sources(join(ROOT, "src")), ...sources(join(ROOT, "scripts"))];
    expect(files.length).toBeGreaterThan(20);
    const offenders = files.flatMap((file) =>
      withoutComments(readFileSync(file, "utf8"))
        .split("\n")
        // Las muestras con que las medidas prueban la mezcla: son una entrada, no algo que se pinte.
        .filter((line) => !(file.endsWith("measure.ts") && line.includes("const ends = [")))
        .filter((line) => LITERAL_COLOR.test(line) || NAMED_COLOR.test(line))
        .map((line) => `${file}: ${line.trim()}`),
    );
    expect(offenders).toEqual([]);
  });

  it("la regla detecta un color escrito a mano", () => {
    expect(LITERAL_COLOR.test('color: "#ff0000"')).toBe(true);
    expect(LITERAL_COLOR.test("background: rgb(0 0 0)")).toBe(true);
    expect(NAMED_COLOR.test('fill: "white"')).toBe(true);
    expect(NAMED_COLOR.test("color: red;")).toBe(true);
  });
});

describe.each(themes)("con el tema %s", (_, theme) => {
  it.each(MODES)("el estilo de cada candidata solo usa colores del tema (%s)", (mode) => {
    const allowed = new Set([...Object.values(theme[mode]).map(toHex), "transparent"]);
    const tokens = chartTokens(theme, mode);
    for (const [name, style] of [
      ["echarts", echartsTheme(tokens)],
      ["vega", vegaConfig(tokens)],
    ] as const) {
      const colors = strings(style).filter(
        ([path, value]) => LITERAL_COLOR.test(value) || /color|fill|stroke|range/i.test(path),
      );
      // Los nombres de letra comparten ruta con algunas claves, pero no son colores.
      const outside = colors.filter(([, value]) => value !== theme.fontSans && !allowed.has(value));
      expect(outside, name).toEqual([]);
      expect(colors.length, name).toBeGreaterThan(20);
    }
  });
});

describe("las especificaciones", () => {
  const context: ChartContext = {
    data: datasets(),
    messages: MESSAGES.es,
    language: "es",
    tokens: chartTokens(factoryTheme, "light"),
    compact: false,
  };

  it.each(CHART_IDS)("%s no lleva colores en ninguna candidata", (id) => {
    // Las filas de datos no son estilo y son muchas: se quitan antes de recorrer.
    const withoutData = (spec: object) =>
      JSON.parse(
        JSON.stringify(spec, (key, value) => (key === "data" || key === "values" ? null : value)),
      ) as unknown;
    for (const spec of [echartsOption(id, context), vegaSpec(id, context)]) {
      const found = strings(withoutData(spec)).filter(
        // `inherit` toma el color que el tema le puso a la marca.
        ([path, value]) =>
          LITERAL_COLOR.test(value) || (/\.color$/i.test(path) && value !== "inherit"),
      );
      // En Vega-Lite `color.field` y `color.datum` nombran el dato que se colorea, no un color.
      expect(found).toEqual([]);
    }
  });
});

describe("cambiar un valor del tema", () => {
  it("cambia el estilo de las dos candidatas sin tocar su código", () => {
    // Un color que no está en ningún otro lado: el rojo de otro token del mismo tema.
    const replacement = factoryTheme.light.danger;
    const changed: ThemeTokens = {
      ...factoryTheme,
      light: { ...factoryTheme.light, chart1: replacement },
    };
    for (const style of [echartsTheme, vegaConfig]) {
      const before = JSON.stringify(style(chartTokens(factoryTheme, "light")));
      const after = JSON.stringify(style(chartTokens(changed, "light")));
      expect(before).not.toContain(replacement);
      expect(after).toContain(replacement);
    }
  });
});
