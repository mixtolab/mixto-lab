import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { chartTheme } from "./chart-theme";
import { contrastRatio } from "./color-contrast";
import { documentErrorReason } from "./documents";
import { isAppError } from "./errors";
import {
  customTheme,
  defaultThemeTokensV1,
  factoryTheme,
  factoryThemeV2,
  factoryThemeV3,
  readStoredTheme,
  resolveStoredTheme,
  resolveTheme,
  THEME_COLOR_TOKENS,
  THEME_MODES,
  type ThemeColorToken,
  type ThemeMode,
  themeDocument,
  tolerantThemeReader,
} from "./theme";
import { MIN_TEXT_CONTRAST, TEXT_BACKGROUND_PAIRS } from "./theme-contrast";
import { componentColors } from "./theme-scales";

const FIXTURES = fileURLToPath(new URL("../fixtures/theme", import.meta.url));
const fixture = (name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8"));

describe("tema", () => {
  it("el tema por defecto es un documento válido de la versión actual", () => {
    const custom = customTheme(defaultThemeTokensV1);
    const stored = themeDocument.serialize(custom);
    expect(stored.schemaVersion).toBe(themeDocument.currentVersion);
    expect(themeDocument.parse(stored).value).toEqual(custom);
  });

  it("acepta hexadecimal en mayúsculas o minúsculas y oklch()", () => {
    for (const primary of ["#2563EB", "#2563eb", "#fff", "#2563eb80", "oklch(62% 0.19 260)"]) {
      const tokens = customTheme({
        ...defaultThemeTokensV1,
        light: { ...defaultThemeTokensV1.light, primary },
      });
      expect(themeDocument.parse(themeDocument.serialize(tokens)).value).toEqual(tokens);
    }
  });

  it("rechaza colores inválidos y claves desconocidas", () => {
    const bad = customTheme({
      ...defaultThemeTokensV1,
      light: { ...defaultThemeTokensV1.light, primary: "azul" },
    });
    expect(() => themeDocument.serialize(bad)).toThrow(/does not match/);
    expect(() =>
      themeDocument.parse({ schemaVersion: 1, ...defaultThemeTokensV1, extra: 1 }),
    ).toThrow();
  });
});

describe("contraste del tema de fábrica", () => {
  it("la fórmula de luminancia y contraste coincide con pares de razón conocida", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#ffffff", "#000000")).toBeCloseTo(21, 5);
    expect(contrastRatio("#000", "#fff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#000000ff", "#ffffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#767676", "#767676")).toBeCloseTo(1, 5);
    expect(contrastRatio("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
    expect(contrastRatio("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
    expect(contrastRatio("#0000ff", "#ffffff")).toBeCloseTo(8.59, 2);
    expect(contrastRatio("#ff0000", "#ffffff")).toBeCloseTo(4.0, 2);
    // With transparency what is seen is measured: black at 50 % over white is a medium grey.
    expect(contrastRatio("#00000080", "#ffffff")).toBeCloseTo(3.98, 1);
    expect(contrastRatio("#000000", "#00000080", "#ffffff")).toBeCloseTo(5.28, 1);
    // If the screen is also transparent, it is not known what is underneath.
    expect(contrastRatio("#000000", "#ffffff80", "#ffffff80")).toBeNull();
    expect(contrastRatio("#000000", "#ffffff80")).toBeNull();
    expect(contrastRatio("oklch(0 0 0)", "oklch(100% 0 0)")).toBeCloseTo(21, 5);
  });

  it("cubre cada token XForeground del tema sobre su fondo X", () => {
    const foregroundTokens = THEME_COLOR_TOKENS.filter((token) => token.endsWith("Foreground"));
    expect(foregroundTokens.length).toBeGreaterThan(0);
    for (const fg of foregroundTokens) {
      const base = fg.slice(0, -"Foreground".length) as ThemeColorToken;
      expect(THEME_COLOR_TOKENS).toContain(base);
      expect(TEXT_BACKGROUND_PAIRS).toContainEqual([fg, base]);
    }
  });

  it("cada color de texto de componente está medido sobre el fondo de su pieza", () => {
    const texts = Object.keys(componentColors).filter((name) => name.endsWith("Foreground"));
    expect(texts.length).toBeGreaterThan(0);
    const colorOf = new Map<string, ThemeColorToken>(Object.entries(componentColors));
    for (const name of texts) {
      const text = colorOf.get(name);
      const background = colorOf.get(name.slice(0, -"Foreground".length));
      expect(TEXT_BACKGROUND_PAIRS, name).toContainEqual([text, background]);
    }
  });

  it("todos los pares de texto sobre fondo llegan al menos a 4,5 en claro y en oscuro", () => {
    for (const variant of ["light", "dark"] as const) {
      const colors = factoryTheme[variant];
      for (const [fg, bg] of TEXT_BACKGROUND_PAIRS) {
        const ratio = contrastRatio(colors[fg], colors[bg]);
        expect(
          ratio,
          `${variant}: ${fg} (${colors[fg]}) sobre ${bg} (${colors[bg]}) = ${ratio?.toFixed(2)}`,
        ).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      }
    }
  });
});

describe("el borde de los campos", () => {
  it("se distingue del fondo de la hoja y del de la tarjeta con 3 a 1, en claro y en oscuro", () => {
    for (const mode of THEME_MODES) {
      const colors = factoryTheme[mode];
      for (const background of [colors.background, colors.surface]) {
        expect(contrastRatio(colors.inputBorder, background), mode).toBeGreaterThanOrEqual(3);
      }
    }
  });
});

describe("un tema guardado es solo diferencias sobre el de fábrica", () => {
  it("vacío es el de fábrica, y lo que cambia se aplica solo en su modo", () => {
    expect(resolveTheme({})).toEqual(factoryTheme);
    const tokens = resolveTheme({ light: { primary: "#0f766e" }, radius: 2 });
    expect(tokens.light).toEqual({ ...factoryTheme.light, primary: "#0f766e" });
    expect(tokens.dark).toEqual(factoryTheme.dark);
    expect(tokens.radius).toBe(2);
  });

  it("los colores de gráfico y las letras que no se cambian siguen a su semántico", () => {
    const tokens = resolveTheme({
      dark: {
        surface: "#101010",
        mutedForeground: "#eeeeee",
        border: "#222222",
        muted: "#333333",
      },
      fontSans: "serif",
    });
    expect(chartTheme(tokens, "dark")).toMatchObject({
      tooltip: { background: "#101010", border: "#222222" },
      font: { family: "serif", size: 12 },
    });
    expect(tokens.fontHeading).toBe("serif");
  });

  it("un color de gráfico cambiado deja de seguir", () => {
    const tokens = resolveTheme({ light: { border: "#222222", chartTooltipBorder: "#333333" } });
    expect(tokens.light.chartTooltipBorder).toBe("#333333");
    expect(resolveTheme({ light: { border: "#222222" } }).light.chartTooltipBorder).toBe("#222222");
  });

  it("la grilla, el eje y sus rótulos tienen valor propio: ya no siguen a otro color", () => {
    for (const mode of THEME_MODES) {
      const tokens = resolveTheme({
        [mode]: { border: "#222222", muted: "#333333", mutedForeground: "#444444" },
      });
      expect(tokens[mode].chartAxis).toBe(factoryTheme[mode].chartAxis);
      expect(tokens[mode].chartGrid).toBe(factoryTheme[mode].chartGrid);
      expect(tokens[mode].chartAxisLabel).toBe(factoryTheme[mode].chartAxisLabel);
      // And out of the factory they do not match those they used to follow: if they did, the test
      // measures nothing.
      expect(factoryTheme[mode].chartAxis).not.toBe(factoryTheme[mode].border);
      expect(factoryTheme[mode].chartGrid).not.toBe(factoryTheme[mode].muted);
      expect(factoryTheme[mode].chartAxisLabel).not.toBe(factoryTheme[mode].mutedForeground);
    }
    expect(resolveTheme({ light: { chartGrid: "#333333" } }).light.chartGrid).toBe("#333333");
  });

  it("un espacio que cambió algunos colores conserva los suyos y ve el de fábrica en lo demás", () => {
    // `#2563eb` is the primary of the previous factory: written in the document, it is the
    // workspace's.
    const stored = themeDocument.serialize(
      customTheme({
        light: { primary: "#2563eb", border: "#222222" },
        dark: { background: "#101010" },
        radius: 12,
      }),
    );
    const tokens = resolveStoredTheme(readStoredTheme(stored).theme);
    expect(tokens).toEqual({
      ...factoryTheme,
      radius: 12,
      light: {
        ...factoryTheme.light,
        primary: "#2563eb",
        border: "#222222",
        chartTooltipBorder: "#222222",
      },
      dark: { ...factoryTheme.dark, background: "#101010" },
    });
    // The focus ring does not follow the primary: without changing it, it is the factory one.
    expect(tokens.light.ring).toBe(factoryTheme.light.ring);
  });

  it("un gráfico sobre una tarjeta toma su fondo y su letra, no los de la página", () => {
    const tokens = resolveTheme({
      dark: { background: "#000000", foreground: "#ffffff", surface: "#101010" },
      light: { surfaceForeground: "#202020" },
    });
    expect(chartTheme(tokens, "dark", "card")).toMatchObject({
      background: "#101010",
      text: tokens.dark.surfaceForeground,
    });
    expect(chartTheme(tokens, "light", "card").text).toBe("#202020");
    expect(chartTheme(tokens, "dark")).toMatchObject({ background: "#000000", text: "#ffffff" });
    // Out of the factory the sheet and the cards go white in light mode (ADR 0222); in dark the
    // card lifts from the background.
    expect(chartTheme(factoryTheme, "dark", "card").background).not.toBe(
      chartTheme(factoryTheme, "dark").background,
    );
  });

  it("el margen del gráfico es la unidad de espacio del tema", () => {
    expect(chartTheme(resolveTheme({ spacingUnit: 6 }), "light").space).toBe(6);
  });

  it("el tema de gráfico entrega las tres paletas completas", () => {
    const chart = chartTheme(factoryTheme, "light");
    expect(chart.categorical).toHaveLength(6);
    expect(chart.sequential).toHaveLength(5);
    expect(chart.diverging).toHaveLength(5);
    for (const mode of THEME_MODES) {
      for (const token of THEME_COLOR_TOKENS) expect(factoryTheme[mode][token]).toMatch(/^#/);
    }
  });
});

/**
 * What the conversion to the current version does with some differences of version 2: the version 1
 * tests say which differences remain over Tinta, and this takes them to today's version.
 */
const fromV2 = (overrides: Record<string, unknown>) =>
  themeDocument.parse({ schemaVersion: 2, ...overrides }).value;

/** The same for some differences of version 3. */
const fromV3 = (overrides: Record<string, unknown>) =>
  themeDocument.parse({ schemaVersion: 3, ...overrides }).value;

/** The colors of a Tinta mode, with those that followed another already resolved. */
const tintaColors = (mode: ThemeMode) => {
  const base = factoryThemeV2[mode];
  return {
    ...base,
    chartAxis: base.border,
    chartAxisLabel: base.mutedForeground,
    chartGrid: base.muted,
    chartTooltip: base.surface,
    chartTooltipForeground: base.surfaceForeground,
    chartTooltipBorder: base.border,
  };
};

/** Tinta whole: the factory theme of version 2, as it looked. */
const tinta = {
  ...factoryThemeV2,
  light: tintaColors("light"),
  dark: tintaColors("dark"),
  fontHeading: factoryThemeV2.fontSans,
  chartFont: factoryThemeV2.fontSans,
};

/** The schema of a theme version. */
function schemaOf(version: number) {
  const schema = themeDocument.versions[version];
  if (!schema) throw new Error(`no schema for version ${version}`);
  return schema;
}

/** A whole version 1 theme with a change. */
const v1With = (patch: Record<string, unknown>) => ({ ...defaultThemeTokensV1, ...patch });
const v1WithColor = (primary: string) =>
  v1With({ light: { ...defaultThemeTokensV1.light, primary } });

describe("la versión 2 es más estricta que la 1", () => {
  const FONTS_ONLY_V1 = [
    // That of the review report: an unquoted word that starts with a number.
    "Source Sans 3, sans-serif",
    "3D",
    "\"'\"'",
    "'Letra sin cerrar",
    "serif,",
    "x;}</style>",
    "url(x)",
    '"Letra d\'Or"',
    "a\tb",
    // A CSS keyword as a whole family and unquoted: the browser does not apply it.
    "inherit",
    "INHERIT",
    "initial",
    "unset",
    "revert",
    "revert-layer",
    "Default",
    "Initial, serif",
    "serif, unset",
    "serif , Revert",
    '"Letra", Revert-Layer, serif',
    " default ",
  ];
  const FONTS_BOTH = [
    // Between quotes it is a name, and as part of another word or of a multi-word name, too.
    '"inherit", serif',
    "'default'",
    "inherited",
    "revert-layers",
    "Default Sans",
    "Letra inherit, serif",
    "system-ui, sans-serif",
    "'Atkinson Hyperlegible', sans-serif",
    '-apple-system, "Segoe UI", Roboto',
    '"Source Sans 3", sans-serif',
    "Tipografía Ñandú, serif",
    '"明朝体", serif',
  ];
  const COLORS_ONLY_V1 = [
    "oklch(. . .)",
    "oklch(1..2 0 0)",
    "oklch(1. 0 0)",
    "oklch(62% 0.19 .)",
    "oklch(62% 0.19 260 / .)",
    "oklch(62% 0.19 260 / 1.2.3%)",
    // The non-breaking space is not a space for CSS.
    "oklch(62%\u00a00.19 260)",
  ];
  const COLORS_BOTH = [
    "#fff",
    "#2563EB",
    "#2563eb80",
    "oklch(62% 0.19 260)",
    "oklch(.5 0 0)",
    "oklch( 62% 0.19 260 / 50% )",
    "oklch(0.62 0.19 260/0.5)",
    "oklch(62%\t0.19\n260)",
  ];

  it.each(FONTS_ONLY_V1)("la letra %j vale en la 1 y no en la 2", (font) => {
    expect(schemaOf(1).safeParse(v1With({ fontSans: font })).success).toBe(true);
    for (const token of ["fontSans", "fontMono", "fontHeading", "chartFont"]) {
      expect(schemaOf(2).safeParse({ [token]: font }).success, token).toBe(false);
    }
  });

  it.each(FONTS_BOTH)("la letra %j vale en las dos", (font) => {
    expect(schemaOf(1).safeParse(v1With({ fontSans: font })).success).toBe(true);
    const custom = customTheme({ fontSans: font });
    expect(themeDocument.parse(themeDocument.serialize(custom)).value).toEqual(custom);
  });

  it("una letra vale hasta los 200 caracteres", () => {
    expect(schemaOf(2).safeParse({ fontSans: "a".repeat(200) }).success).toBe(true);
    expect(schemaOf(2).safeParse({ fontSans: "a".repeat(201) }).success).toBe(false);
    expect(schemaOf(2).safeParse({ fontSans: "" }).success).toBe(false);
  });

  it.each(COLORS_ONLY_V1)("el color %j vale en la 1 y no en la 2", (color) => {
    expect(schemaOf(1).safeParse(v1WithColor(color)).success).toBe(true);
    for (const mode of THEME_MODES) {
      expect(schemaOf(2).safeParse({ [mode]: { primary: color } }).success, mode).toBe(false);
    }
  });

  it.each(COLORS_BOTH)("el color %j vale en las dos", (color) => {
    expect(schemaOf(1).safeParse(v1WithColor(color)).success).toBe(true);
    expect(schemaOf(2).safeParse({ dark: { chartGrid: color } }).success).toBe(true);
  });
});

describe("temas guardados con la versión 1", () => {
  const v1Files = readdirSync(FIXTURES).filter((f) => /^v1-.*\.json$/.test(f));

  /** The tokens of each example that version 2 does not admit. The other examples, none. */
  const DROPPED_BY_V2: Record<string, string[]> = {
    "v1-dropped.json": ["dark.border", "fontSans", "light.ring"],
  };

  it("hay un ejemplo con tokens que la versión 2 no admite", () => {
    expect(v1Files).toEqual(expect.arrayContaining(Object.keys(DROPPED_BY_V2)));
  });

  it.each(v1Files)("%s se lee y se ve igual, salvo lo que la versión 2 no admite", (file) => {
    const raw = fixture(file.replace(".json", ""));
    const before = structuredClone(raw);
    const dropped = DROPPED_BY_V2[file] ?? [];
    const read = readStoredTheme(raw);
    expect(read.ignored.sort()).toEqual(dropped);
    expect(read.error === null).toBe(dropped.length === 0);
    // The same as the document conversion gives, and without touching what was saved.
    expect(read.theme).toEqual(themeDocument.parse(raw).value);
    expect(raw).toEqual(before);

    const tokens = resolveStoredTheme(read.theme);
    const { schemaVersion: _version, light, dark, ...settings } = raw;
    const expected: {
      [setting: string]: unknown;
      light: Record<string, unknown>;
      dark: Record<string, unknown>;
    } = {
      ...settings,
      light: { ...(light as Record<string, string>) },
      dark: { ...(dark as Record<string, string>) },
    };
    // Version 1 saved the whole theme: what is equal to its factory's is what nobody touched. In a
    // theme without any change, that follows today's factory. In one with some change, it stays in
    // Tinta, which was the factory one when it was converted to version 2: that way it keeps its
    // whole look (ADR 0213). What differs is always kept.
    const now = Object.keys(read.theme).length === 0 ? factoryTheme : tinta;
    const follow = (
      values: Record<string, unknown>,
      then: Record<string, unknown>,
      now: object,
    ) => {
      for (const [name, value] of Object.entries(values)) {
        if (then[name] === value) values[name] = Reflect.get(now, name);
      }
    };
    follow(expected, defaultThemeTokensV1, now);
    for (const mode of THEME_MODES) {
      follow(expected[mode], defaultThemeTokensV1[mode], now[mode]);
    }
    // A token 2 does not admit is seen with the factory value of that time.
    for (const name of dropped) {
      const [first = "", second] = name.split(".");
      if (second === undefined) expected[first] = Reflect.get(now, first);
      else if (first === "light" || first === "dark") {
        expected[first][second] = Reflect.get(now[first], second);
      } else throw new Error(`unknown mode in ${name}`);
    }
    expect(tokens).toMatchObject(expected);
  });

  it("un token que la versión 2 no admite se suelta: no falla la conversión", () => {
    const raw = fixture("v1-dropped");
    // Read with the document, without tolerance: the conversion does not give `upgrade_failed`.
    const parsed = themeDocument.parse(raw);
    expect(parsed.upgradedFrom).toBe(1);
    expect(parsed.value).toEqual(
      fromV2({ light: { primary: "#0f766e" }, radius: 2, fontMono: "'Letra Fija', monospace" }),
    );

    const read = readStoredTheme(raw);
    expect(read.theme).toEqual(parsed.value);
    expect(read.ignored.sort()).toEqual(["dark.border", "fontSans", "light.ring"]);
    // The log receives why and which; it is not an app error.
    expect(documentErrorReason(read.error)).toBeNull();
    expect(isAppError(read.error) && read.error.code).toBe("validation_failed");
    expect(isAppError(read.error) && read.error.details).toMatchObject({
      kind: "theme",
      schemaVersion: 1,
      tokens: read.ignored,
    });
  });

  it("lo que suelta la conversión se suma a lo que ya estaba mal en la versión 1", () => {
    const read = readStoredTheme({
      schemaVersion: 1,
      light: { primary: "oklch(1..2 0 0)", surface: "#101010", x: 1 },
      fontSans: "Source Sans 3",
      fontMono: 5,
      radius: 4,
    });
    expect(read.theme).toEqual(fromV2({ light: { surface: "#101010" }, radius: 4 }));
    expect(read.ignored.sort()).toEqual(["fontMono", "fontSans", "light.primary", "light.x"]);
    expect(documentErrorReason(read.error)).toBe("schema_mismatch");
  });

  it.each(["inherit", "Default, serif", "serif, REVERT-LAYER"])(
    "una letra de la versión 1 con la palabra clave %j se suelta y se nombra",
    (font) => {
      const raw = { schemaVersion: 1, ...defaultThemeTokensV1, fontMono: font, radius: 3 };
      expect(themeDocument.parse(raw).value).toEqual(fromV2({ radius: 3 }));
      const read = readStoredTheme(raw);
      expect(read.theme).toEqual(fromV2({ radius: 3 }));
      expect(read.ignored).toEqual(["fontMono"]);
      expect(documentErrorReason(read.error)).toBeNull();
      expect(isAppError(read.error) && read.error.code).toBe("validation_failed");
    },
  );

  it("el que era igual al de fábrica queda sin diferencias", () => {
    expect(themeDocument.parse(fixture("v1-factory")).value).toEqual({});
  });

  it("la foto del tema de fábrica de la versión 1 es la de su ejemplo", () => {
    expect({ schemaVersion: 1, ...defaultThemeTokensV1 }).toEqual(fixture("v1-factory"));
  });
});

describe("cada versión se lee con su propia forma", () => {
  const versions = Object.keys(themeDocument.versions).map(Number);

  it.each(versions)("la versión %i tiene su lector tolerante", (version) => {
    expect(tolerantThemeReader(version)).toBeTypeOf("function");
  });

  it("un token que solo existe en la versión 2 no se lee en un tema de la 1, y al revés sí", () => {
    const token = { light: { shadow: "#000000" } };
    expect(readStoredTheme({ schemaVersion: 1, ...token }).ignored).toEqual(["light.shadow"]);
    expect(readStoredTheme({ schemaVersion: 2, ...token, x: 1 }).theme).toEqual(fromV2(token));
  });

  it("un token que solo existe en la versión 3 no se lee en un tema de la 2, y al revés sí", () => {
    const token = { light: { trendUp: "#000000" } };
    expect(readStoredTheme({ schemaVersion: 2, ...token }).ignored).toEqual(["light.trendUp"]);
    expect(readStoredTheme({ schemaVersion: 3, ...token, x: 1 }).theme).toEqual(fromV3(token));
  });

  it("un token que solo existe en la versión 4 no se lee en un tema de la 3, y al revés sí", () => {
    const token = { light: { inputBorder: "#000000" } };
    expect(readStoredTheme({ schemaVersion: 3, ...token }).ignored).toEqual(["light.inputBorder"]);
    expect(readStoredTheme({ schemaVersion: 4, ...token, x: 1 }).theme).toEqual(
      customTheme(token, 4),
    );
  });

  it.each([versions.length + 1, 0, 1.5, "1", "constructor", undefined])(
    "la versión %j no tiene lector y da su propio error, no la forma de otra",
    (version) => {
      let thrown: unknown = null;
      try {
        tolerantThemeReader(version);
      } catch (error) {
        thrown = error;
      }
      expect(isAppError(thrown) && thrown.code).toBe("internal");
      expect(isAppError(thrown) && thrown.message).toBe(
        `theme: no tolerant reader for version ${String(version)}`,
      );
      expect(documentErrorReason(thrown)).toBeNull();
    },
  );
});

describe("lectura de un tema incompleto o con tokens desconocidos", () => {
  it("un tema incompleto se completa con el de fábrica", () => {
    const read = readStoredTheme({ schemaVersion: 4, dark: { primary: "#0f766e" } });
    expect(read.ignored).toEqual([]);
    expect(resolveStoredTheme(read.theme).dark).toMatchObject({
      primary: "#0f766e",
      background: factoryTheme.dark.background,
    });
  });

  it("un tema incompleto de la versión 3 se completa con la base, su tema de fábrica", () => {
    const read = readStoredTheme({ schemaVersion: 3, dark: { primary: "#0f766e" } });
    expect(read.ignored).toEqual([]);
    expect(resolveStoredTheme(read.theme).dark).toMatchObject({
      primary: "#0f766e",
      background: factoryThemeV3.dark.background,
    });
  });

  it("un tema incompleto de la versión 2 se completa con Tinta, su tema de fábrica", () => {
    const read = readStoredTheme({ schemaVersion: 2, dark: { primary: "#0f766e" } });
    expect(read.ignored).toEqual([]);
    expect(resolveStoredTheme(read.theme).dark).toMatchObject({
      primary: "#0f766e",
      background: tinta.dark.background,
    });
  });

  it("un token desconocido o inválido se deja fuera solo a él", () => {
    const read = readStoredTheme({
      schemaVersion: 4,
      light: { primary: "#0f766e", sparkle: "#ffffff", border: "red;}", ring: "oklch(1..2 0 0)" },
      radius: 999,
      glow: 1,
      density: "compact",
      fontSans: "Source Sans 3, sans-serif",
    });
    expect(read.theme).toEqual(
      customTheme({ light: { primary: "#0f766e" }, density: "compact" }, 4),
    );
    expect(read.ignored.sort()).toEqual([
      "fontSans",
      "glow",
      "light.border",
      "light.ring",
      "light.sparkle",
      "radius",
    ]);
    expect(documentErrorReason(read.error)).toBe("schema_mismatch");
  });

  it("un modo que no es un objeto deja fuera ese modo y conserva el resto", () => {
    const read = readStoredTheme({ schemaVersion: 4, light: "roto", radius: 3 });
    expect(read.theme).toEqual(customTheme({ radius: 3 }, 4));
    expect(read.ignored).toEqual(["light"]);
  });

  it("un tema de la versión 1 incompleto y con sobras conserva sus cambios", () => {
    const read = readStoredTheme({
      schemaVersion: 1,
      light: { primary: "#0f766e", background: defaultThemeTokensV1.light.background, x: 1 },
      radius: 4,
      extra: true,
    });
    expect(read.theme).toEqual(fromV2({ light: { primary: "#0f766e" }, radius: 4 }));
    expect(read.ignored.sort()).toEqual(["extra", "light.x"]);
  });

  it("los nombres heredados de un objeto no pasan por tokens", () => {
    const raw = JSON.parse('{"schemaVersion":2,"constructor":1,"light":{"__proto__":"#fff"}}');
    const read = readStoredTheme(raw);
    expect(resolveStoredTheme(read.theme)).toEqual(factoryTheme);
  });

  it.each([
    ["una versión más nueva", { schemaVersion: 99, light: { primary: "#0f766e" } }],
    ["sin versión", { light: { primary: "#0f766e" } }],
    ["que no es un objeto", "roto"],
    ["nulo", null],
  ])("un documento %s no se adivina: se ve el de fábrica", (_name, raw) => {
    const read = readStoredTheme(raw);
    expect(read.theme).toEqual({});
    expect(read.ignored).toEqual(["*"]);
  });
});

describe("la letra de fábrica", () => {
  const GEIST = "Geist, system-ui, -apple-system, Segoe UI, sans-serif";
  const OUTFIT = "Outfit, system-ui, sans-serif";
  const SYSTEM = "system-ui, -apple-system, Segoe UI, sans-serif";
  const SYSTEM_V1 = "system-ui, sans-serif";

  it("es Geist en texto, títulos y gráficos; las fotos de las versiones anteriores no cambian", () => {
    expect(factoryTheme).toMatchObject({
      fontSans: GEIST,
      fontHeading: GEIST,
      chartFont: GEIST,
      fontMono: "GeistMono, ui-monospace, monospace",
    });
    expect(defaultThemeTokensV1.fontSans).toBe(SYSTEM_V1);
    expect(defaultThemeTokensV1.fontMono).toBe("ui-monospace, monospace");
    expect(factoryThemeV2.fontSans).toBe(OUTFIT);
    expect(factoryThemeV3.fontSans).toBe(SYSTEM);
  });

  it("un tema guardado sin ningún cambio pasa a Geist, venga de la versión que venga", () => {
    const stored = [{ schemaVersion: 4 }, { schemaVersion: 3 }, { schemaVersion: 2 }];
    for (const theme of [...stored, fixture("v1-factory")]) {
      expect(resolveStoredTheme(readStoredTheme(theme).theme)).toMatchObject({
        fontSans: GEIST,
        fontHeading: GEIST,
      });
    }
  });

  it("un tema que cambió algo conserva la letra que tenía su versión", () => {
    for (const [schemaVersion, font] of [
      [2, OUTFIT],
      [3, SYSTEM],
    ] as const) {
      const tokens = resolveStoredTheme(readStoredTheme({ schemaVersion, radius: 3 }).theme);
      expect(tokens).toMatchObject({ fontSans: font, fontHeading: font, chartFont: font });
    }
  });

  it("un tema guardado que eligió su letra la conserva, también si eligió la del sistema", () => {
    for (const schemaVersion of [2, 3, 4]) {
      for (const font of ["serif", SYSTEM_V1]) {
        const stored = { schemaVersion, fontSans: font };
        expect(resolveStoredTheme(readStoredTheme(stored).theme)).toMatchObject({
          fontSans: font,
          fontHeading: font,
        });
      }
    }
  });
});

describe("temas guardados con la versión 3", () => {
  /** The whole base of ADR 0198, with the colors that followed another already resolved. */
  const baseColors = (mode: ThemeMode, changed: Record<string, string>) => {
    const own = { ...factoryThemeV3[mode], ...changed };
    return {
      chartTooltip: own.surface,
      chartTooltipForeground: own.surfaceForeground,
      chartTooltipBorder: own.border,
      ...own,
      // The border of a field was the edge; the sidebar, the sheet; what is chosen in it, the
      // accent.
      inputBorder: own.border,
      sidebar: own.surface,
      sidebarActive: own.accent,
      sidebarActiveBorder: own.accent,
    };
  };

  it("sin ningún cambio, queda sin cambios y pasa al diseño nuevo", () => {
    for (const stored of [{ schemaVersion: 3 }, { schemaVersion: 3, light: {}, dark: {} }]) {
      const parsed = themeDocument.parse(stored);
      expect(parsed.upgradedFrom).toBe(3);
      expect(parsed.value).toEqual({});
      expect(resolveStoredTheme(parsed.value)).toEqual(factoryTheme);
    }
  });

  it.each([
    ["un color", { light: { primary: "#0f766e" } }],
    ["un ajuste", { density: "compact" }],
    ["el radio y la letra", { radius: 12, fontSans: "serif" }],
    ["un color que otros seguían", { dark: { border: "#222222", surface: "#333333" } }],
    ["un color de gráfico", { light: { chartTrack: "#abcdef", chartTooltip: "#fedcba" } }],
  ] as const)("con %s, se ve igual que se veía", (_name, overrides) => {
    const seen = resolveStoredTheme(fromV3(overrides));
    const own: Record<string, unknown> = overrides;
    const { light: _light, dark: _dark, ...factorySettings } = factoryThemeV3;
    const { light: _l, dark: _d, ...changedSettings } = own;
    const fontSans = (own.fontSans as string | undefined) ?? factoryThemeV3.fontSans;
    const { light: seenLight, dark: seenDark, ...seenSettings } = seen;
    expect(seenSettings).toEqual({
      ...factorySettings,
      ...changedSettings,
      fontHeading: fontSans,
      chartFont: fontSans,
    });
    expect(seenLight).toEqual(baseColors("light", (own.light ?? {}) as Record<string, string>));
    expect(seenDark).toEqual(baseColors("dark", (own.dark ?? {}) as Record<string, string>));
  });

  it("queda sobre la base del ADR 0198 con lo suyo, así no depende del tema de fábrica de hoy", () => {
    // Also a color that matches today's factory one: it is not its base's.
    const background = factoryTheme.light.background;
    expect(fromV3({ light: { background } })).toEqual({
      custom: { base: 3, light: { background } },
    });
  });
});

describe("temas guardados con la versión 2", () => {
  const settingsOf = (theme: object) => {
    const { light: _light, dark: _dark, ...settings } = theme as Record<string, unknown>;
    return settings;
  };

  it("sin ningún cambio, queda sin cambios y pasa al diseño nuevo", () => {
    for (const stored of [{ schemaVersion: 2 }, { schemaVersion: 2, light: {}, dark: {} }]) {
      const parsed = themeDocument.parse(stored);
      expect(parsed.upgradedFrom).toBe(2);
      expect(parsed.value).toEqual({});
      expect(resolveStoredTheme(parsed.value)).toEqual(factoryTheme);
    }
  });

  it.each([
    ["un color", { light: { primary: "#0f766e" } }],
    ["un ajuste", { density: "compact" }],
    ["el radio y la letra", { radius: 12, fontSans: "serif" }],
    ["un color que otros seguían", { dark: { border: "#222222", muted: "#333333" } }],
    [
      "un color de gráfico que seguía a otro",
      { light: { chartGrid: "#abcdef", chartTooltip: "#fedcba" } },
    ],
    ["la letra de los títulos", { fontHeading: "Georgia, serif" }],
  ] as const)("con %s, se ve igual que se veía sobre Tinta", (_name, overrides) => {
    const seen = resolveStoredTheme(themeDocument.parse({ schemaVersion: 2, ...overrides }).value);
    // What was seen: what was saved over Tinta, with the rules of version 2.
    const own: Record<string, unknown> = overrides;
    const fontSans = (own.fontSans as string | undefined) ?? tinta.fontSans;
    const expected: Record<string, unknown> = {
      ...settingsOf(tinta),
      ...settingsOf(overrides),
      fontHeading: own.fontHeading ?? fontSans,
      chartFont: own.chartFont ?? fontSans,
    };
    expect(settingsOf(seen)).toEqual(expected);
    for (const mode of THEME_MODES) {
      const changed = (own[mode] ?? {}) as Record<string, string>;
      const base = { ...factoryThemeV2[mode], ...changed };
      const follows = {
        chartAxis: base.border,
        chartAxisLabel: base.mutedForeground,
        chartGrid: base.muted,
        chartTooltip: base.surface,
        chartTooltipForeground: base.surfaceForeground,
        chartTooltipBorder: base.border,
      };
      expect(seen[mode]).toMatchObject({ ...follows, ...base });
      // What version 2 did not have takes what did that job then.
      expect(seen[mode].trendUp).toBe(base.success);
      expect(seen[mode].trendDown).toBe(base.danger);
      expect(seen[mode].chartTrack).toBe(base.muted);
      expect(seen[mode].inputBorder).toBe(base.border);
      expect(seen[mode].sidebar).toBe(base.surface);
      expect(seen[mode].sidebarActive).toBe(base.accent);
      expect(seen[mode].sidebarActiveBorder).toBe(base.accent);
    }
  });

  it("queda sobre Tinta con lo suyo, así no depende del tema de fábrica de hoy", () => {
    // Also a color that matches today's factory one: it is not Tinta's.
    const background = factoryTheme.light.background;
    expect(fromV2({ light: { background } })).toEqual({
      custom: { base: 2, light: { background } },
    });
  });

  it("la foto de Tinta trae todos los colores de la versión 2 que no seguían a otro, y nada más", () => {
    const followers = [
      "chartAxis",
      "chartAxisLabel",
      "chartGrid",
      "chartTooltip",
      "chartTooltipForeground",
      "chartTooltipBorder",
    ];
    const later = [
      "trendUp",
      "trendDown",
      "chartTrack",
      "inputBorder",
      "sidebar",
      "sidebarActive",
      "sidebarActiveBorder",
    ];
    const expected = THEME_COLOR_TOKENS.filter((t) => !followers.includes(t) && !later.includes(t));
    for (const mode of THEME_MODES) {
      expect(Object.keys(factoryThemeV2[mode]).sort()).toEqual([...expected].sort());
    }
  });
});
