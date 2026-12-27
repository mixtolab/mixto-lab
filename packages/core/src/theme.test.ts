import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { documentErrorReason } from "./documents";
import { isAppError } from "./errors";
import {
  chartTheme,
  defaultThemeTokensV1,
  factoryTheme,
  factoryThemeV2,
  factoryThemeV3,
  readStoredTheme,
  resolveTheme,
  THEME_COLOR_TOKENS,
  THEME_MODES,
  type ThemeColorToken,
  type ThemeMode,
  themeDocument,
  tolerantThemeReader,
} from "./theme";
import { componentColors } from "./theme-scales";

const FIXTURES = fileURLToPath(new URL("../fixtures/theme", import.meta.url));
const fixture = (name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8"));

const WCAG_AA_NORMAL_TEXT = 4.5;

/**
 * Luminancia relativa según WCAG 2.1 (sRGB, IEC 61966-2-1). Acepta solo colores hexadecimales
 * opacos (#rgb, #rrggbb o #rrggbbff); cualquier otro formato falla para que no pase en silencio.
 */
function relativeLuminance(hex: string): number {
  if (!/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(hex)) {
    throw new Error(`expected opaque hex color, got ${hex}`);
  }
  const raw = hex.slice(1);
  if (raw.length === 8 && raw.slice(6).toLowerCase() !== "ff") {
    throw new Error(`translucent color cannot be measured without compositing: ${hex}`);
  }
  const full = raw.length === 3 ? [...raw].map((c) => c + c).join("") : raw.slice(0, 6);
  const channels = [0, 2, 4].map((offset) => {
    const srgb = Number.parseInt(full.slice(offset, offset + 2), 16) / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  const [r = 0, g = 0, b = 0] = channels;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Razón de contraste WCAG entre dos colores hexadecimales opacos (entre 1 y 21). */
function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Pares de texto sobre fondo tal como los usa la app:
 * - cada XForeground sobre su X;
 * - el texto principal sobre fondo, superficie y atenuado (cajas de estado en miembros);
 * - el texto atenuado sobre fondo, superficie, atenuado y acento (hover de filas y tarjetas);
 * - los colores semánticos que la app usa como texto (primary, danger, warning, success) sobre
 *   fondo y superficie, más danger y success sobre acento (hover de la lista de conexiones).
 */
const TEXT_BACKGROUND_PAIRS: ReadonlyArray<readonly [ThemeColorToken, ThemeColorToken]> = [
  ["foreground", "background"],
  ["foreground", "surface"],
  ["foreground", "muted"],
  ["surfaceForeground", "surface"],
  ["mutedForeground", "background"],
  ["mutedForeground", "surface"],
  ["mutedForeground", "muted"],
  ["mutedForeground", "accent"],
  ["primaryForeground", "primary"],
  ["accentForeground", "accent"],
  // La barra lateral: su texto, la sección elegida y lo que dice la persona y el espacio.
  ["surfaceForeground", "sidebar"],
  ["mutedForeground", "sidebar"],
  ["accentForeground", "sidebarActive"],
  ["dangerForeground", "danger"],
  ["primary", "background"],
  ["primary", "surface"],
  ["danger", "background"],
  ["danger", "surface"],
  ["danger", "accent"],
  ["warning", "background"],
  ["warning", "surface"],
  ["success", "background"],
  ["success", "surface"],
  ["success", "accent"],
  // Texto de un gráfico: etiquetas de los ejes sobre la página y sobre una tarjeta, y el aviso.
  ["chartAxisLabel", "background"],
  ["chartAxisLabel", "surface"],
  ["chartTooltipForeground", "chartTooltip"],
];

describe("tema", () => {
  it("el tema por defecto es un documento válido de la versión actual", () => {
    const stored = themeDocument.serialize(defaultThemeTokensV1);
    expect(stored.schemaVersion).toBe(themeDocument.currentVersion);
    expect(themeDocument.parse(stored).value).toEqual(defaultThemeTokensV1);
  });

  it("acepta hexadecimal en mayúsculas o minúsculas y oklch()", () => {
    for (const primary of ["#2563EB", "#2563eb", "#fff", "#2563eb80", "oklch(62% 0.19 260)"]) {
      const tokens = {
        ...defaultThemeTokensV1,
        light: { ...defaultThemeTokensV1.light, primary },
      };
      expect(themeDocument.parse(themeDocument.serialize(tokens)).value).toEqual(tokens);
    }
  });

  it("rechaza colores inválidos y claves desconocidas", () => {
    const bad = {
      ...defaultThemeTokensV1,
      light: { ...defaultThemeTokensV1.light, primary: "azul" },
    };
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
    expect(() => contrastRatio("#00000080", "#ffffff")).toThrow(/translucent/);
    expect(() => contrastRatio("oklch(62% 0.19 260)", "#ffffff")).toThrow(/opaque hex/);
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
          `${variant}: ${fg} (${colors[fg]}) sobre ${bg} (${colors[bg]}) = ${ratio.toFixed(2)}`,
        ).toBeGreaterThanOrEqual(WCAG_AA_NORMAL_TEXT);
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
      // Y de fábrica no coinciden con los que antes seguían: si no, la prueba no mide nada.
      expect(factoryTheme[mode].chartAxis).not.toBe(factoryTheme[mode].border);
      expect(factoryTheme[mode].chartGrid).not.toBe(factoryTheme[mode].muted);
      expect(factoryTheme[mode].chartAxisLabel).not.toBe(factoryTheme[mode].mutedForeground);
    }
    expect(resolveTheme({ light: { chartGrid: "#333333" } }).light.chartGrid).toBe("#333333");
  });

  it("un espacio que cambió algunos colores conserva los suyos y ve el de fábrica en lo demás", () => {
    // `#2563eb` es el primario de la fábrica anterior: escrito en el documento, es del espacio.
    const stored = themeDocument.serialize({
      light: { primary: "#2563eb", border: "#222222" },
      dark: { background: "#101010" },
      radius: 12,
    });
    const tokens = resolveTheme(readStoredTheme(stored).overrides);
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
    // El anillo de foco no sigue al primario: sin cambiarlo, es el de fábrica.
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
    // De fábrica la hoja y las tarjetas van en blanco en el modo claro (ADR 0222); en el oscuro la
    // tarjeta se levanta del fondo.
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
 * Lo que la conversión a la versión actual hace con unas diferencias de la versión 2: las pruebas
 * de la versión 1 dicen qué diferencias quedan sobre Tinta, y esto las lleva a la versión de hoy.
 */
const fromV2 = (overrides: Record<string, unknown>) =>
  themeDocument.parse({ schemaVersion: 2, ...overrides }).value;

/** Lo mismo para unas diferencias de la versión 3. */
const fromV3 = (overrides: Record<string, unknown>) =>
  themeDocument.parse({ schemaVersion: 3, ...overrides }).value;

/** Los colores de un modo de Tinta, con los que seguían a otro ya resueltos. */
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

/** Tinta entera: el tema de fábrica de la versión 2, como se veía. */
const tinta = {
  ...factoryThemeV2,
  light: tintaColors("light"),
  dark: tintaColors("dark"),
  fontHeading: factoryThemeV2.fontSans,
  chartFont: factoryThemeV2.fontSans,
};

/** El esquema de una versión del tema. */
function schemaOf(version: number) {
  const schema = themeDocument.versions[version];
  if (!schema) throw new Error(`no schema for version ${version}`);
  return schema;
}

/** Un tema entero de la versión 1 con un cambio. */
const v1With = (patch: Record<string, unknown>) => ({ ...defaultThemeTokensV1, ...patch });
const v1WithColor = (primary: string) =>
  v1With({ light: { ...defaultThemeTokensV1.light, primary } });

describe("la versión 2 es más estricta que la 1", () => {
  const FONTS_ONLY_V1 = [
    // La del informe de la revisión: una palabra sin comillas que empieza con número.
    "Source Sans 3, sans-serif",
    "3D",
    "\"'\"'",
    "'Letra sin cerrar",
    "serif,",
    "x;}</style>",
    "url(x)",
    '"Letra d\'Or"',
    "a\tb",
    // Una palabra clave de CSS como familia entera y sin comillas: el navegador no la aplica.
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
    // Entre comillas es un nombre, y como parte de otra palabra o de un nombre de varias, también.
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
    // El espacio de no separar no es un espacio para CSS.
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
    expect(themeDocument.parse(themeDocument.serialize({ fontSans: font })).value).toEqual({
      fontSans: font,
    });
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

  /** Los tokens de cada ejemplo que la versión 2 no admite. Los demás ejemplos, ninguno. */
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
    // Lo mismo que da la conversión del documento, y sin tocar lo guardado.
    expect(read.overrides).toEqual(themeDocument.parse(raw).value);
    expect(raw).toEqual(before);

    const tokens = resolveTheme(read.overrides);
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
    // La versión 1 guardaba el tema entero: lo igual a lo de su fábrica es lo que nadie tocó. En un
    // tema sin ningún cambio, eso sigue a lo de fábrica de hoy. En uno con algún cambio, se queda
    // en Tinta, que era lo de fábrica cuando se convirtió a la versión 2: así conserva su aspecto
    // entero (ADR 0213). Lo distinto se conserva siempre.
    const now = Object.keys(read.overrides).length === 0 ? factoryTheme : tinta;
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
    // Un token que la 2 no admite se ve con el valor de fábrica de entonces.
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
    // Leído con el documento, sin tolerancia: la conversión no da `upgrade_failed`.
    const parsed = themeDocument.parse(raw);
    expect(parsed.upgradedFrom).toBe(1);
    expect(parsed.value).toEqual(
      fromV2({ light: { primary: "#0f766e" }, radius: 2, fontMono: "'Letra Fija', monospace" }),
    );

    const read = readStoredTheme(raw);
    expect(read.overrides).toEqual(parsed.value);
    expect(read.ignored.sort()).toEqual(["dark.border", "fontSans", "light.ring"]);
    // El registro recibe por qué y cuáles; no es un error de la app.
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
    expect(read.overrides).toEqual(fromV2({ light: { surface: "#101010" }, radius: 4 }));
    expect(read.ignored.sort()).toEqual(["fontMono", "fontSans", "light.primary", "light.x"]);
    expect(documentErrorReason(read.error)).toBe("schema_mismatch");
  });

  it.each(["inherit", "Default, serif", "serif, REVERT-LAYER"])(
    "una letra de la versión 1 con la palabra clave %j se suelta y se nombra",
    (font) => {
      const raw = { schemaVersion: 1, ...defaultThemeTokensV1, fontMono: font, radius: 3 };
      expect(themeDocument.parse(raw).value).toEqual(fromV2({ radius: 3 }));
      const read = readStoredTheme(raw);
      expect(read.overrides).toEqual(fromV2({ radius: 3 }));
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
    expect(readStoredTheme({ schemaVersion: 2, ...token, x: 1 }).overrides).toEqual(fromV2(token));
  });

  it("un token que solo existe en la versión 3 no se lee en un tema de la 2, y al revés sí", () => {
    const token = { light: { trendUp: "#000000" } };
    expect(readStoredTheme({ schemaVersion: 2, ...token }).ignored).toEqual(["light.trendUp"]);
    expect(readStoredTheme({ schemaVersion: 3, ...token, x: 1 }).overrides).toEqual(fromV3(token));
  });

  it("un token que solo existe en la versión 4 no se lee en un tema de la 3, y al revés sí", () => {
    const token = { light: { inputBorder: "#000000" } };
    expect(readStoredTheme({ schemaVersion: 3, ...token }).ignored).toEqual(["light.inputBorder"]);
    expect(readStoredTheme({ schemaVersion: 4, ...token, x: 1 }).overrides).toEqual(token);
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
    expect(resolveTheme(read.overrides).dark).toMatchObject({
      primary: "#0f766e",
      background: factoryTheme.dark.background,
    });
  });

  it("un tema incompleto de la versión 3 se completa con la base, su tema de fábrica", () => {
    const read = readStoredTheme({ schemaVersion: 3, dark: { primary: "#0f766e" } });
    expect(read.ignored).toEqual([]);
    expect(resolveTheme(read.overrides).dark).toMatchObject({
      primary: "#0f766e",
      background: factoryThemeV3.dark.background,
    });
  });

  it("un tema incompleto de la versión 2 se completa con Tinta, su tema de fábrica", () => {
    const read = readStoredTheme({ schemaVersion: 2, dark: { primary: "#0f766e" } });
    expect(read.ignored).toEqual([]);
    expect(resolveTheme(read.overrides).dark).toMatchObject({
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
    expect(read.overrides).toEqual({ light: { primary: "#0f766e" }, density: "compact" });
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
    expect(read.overrides).toEqual({ radius: 3 });
    expect(read.ignored).toEqual(["light"]);
  });

  it("un tema de la versión 1 incompleto y con sobras conserva sus cambios", () => {
    const read = readStoredTheme({
      schemaVersion: 1,
      light: { primary: "#0f766e", background: defaultThemeTokensV1.light.background, x: 1 },
      radius: 4,
      extra: true,
    });
    expect(read.overrides).toEqual(fromV2({ light: { primary: "#0f766e" }, radius: 4 }));
    expect(read.ignored.sort()).toEqual(["extra", "light.x"]);
  });

  it("los nombres heredados de un objeto no pasan por tokens", () => {
    const raw = JSON.parse('{"schemaVersion":2,"constructor":1,"light":{"__proto__":"#fff"}}');
    const read = readStoredTheme(raw);
    expect(resolveTheme(read.overrides)).toEqual(factoryTheme);
  });

  it.each([
    ["una versión más nueva", { schemaVersion: 99, light: { primary: "#0f766e" } }],
    ["sin versión", { light: { primary: "#0f766e" } }],
    ["que no es un objeto", "roto"],
    ["nulo", null],
  ])("un documento %s no se adivina: se ve el de fábrica", (_name, raw) => {
    const read = readStoredTheme(raw);
    expect(read.overrides).toEqual({});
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
      expect(resolveTheme(readStoredTheme(theme).overrides)).toMatchObject({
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
      const tokens = resolveTheme(readStoredTheme({ schemaVersion, radius: 3 }).overrides);
      expect(tokens).toMatchObject({ fontSans: font, fontHeading: font, chartFont: font });
    }
  });

  it("un tema guardado que eligió su letra la conserva, también si eligió la del sistema", () => {
    for (const schemaVersion of [2, 3, 4]) {
      for (const font of ["serif", SYSTEM_V1]) {
        const stored = { schemaVersion, fontSans: font };
        expect(resolveTheme(readStoredTheme(stored).overrides)).toMatchObject({
          fontSans: font,
          fontHeading: font,
        });
      }
    }
  });
});

describe("temas guardados con la versión 3", () => {
  /** La base del ADR 0198 entera, con los colores que seguían a otro ya resueltos. */
  const baseColors = (mode: ThemeMode, changed: Record<string, string>) => {
    const own = { ...factoryThemeV3[mode], ...changed };
    return {
      chartTooltip: own.surface,
      chartTooltipForeground: own.surfaceForeground,
      chartTooltipBorder: own.border,
      ...own,
      // El borde de un campo era el filo; la barra lateral, la hoja; lo elegido en ella, el acento.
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
      expect(resolveTheme(parsed.value)).toEqual(factoryTheme);
    }
  });

  it.each([
    ["un color", { light: { primary: "#0f766e" } }],
    ["un ajuste", { density: "compact" }],
    ["el radio y la letra", { radius: 12, fontSans: "serif" }],
    ["un color que otros seguían", { dark: { border: "#222222", surface: "#333333" } }],
    ["un color de gráfico", { light: { chartTrack: "#abcdef", chartTooltip: "#fedcba" } }],
  ] as const)("con %s, se ve igual que se veía", (_name, overrides) => {
    const seen = resolveTheme(fromV3(overrides));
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

  it("la conversión lo guarda entero, así no depende del tema de fábrica de hoy", () => {
    const converted = fromV3({ light: { background: factoryTheme.light.background } });
    expect(converted.light?.background).toBe(factoryTheme.light.background);
    expect(converted.light?.foreground).toBe(factoryThemeV3.light.foreground);
    expect(converted.dark?.background).toBe(factoryThemeV3.dark.background);
    expect(converted).toMatchObject({
      radius: factoryThemeV3.radius,
      fontSans: factoryThemeV3.fontSans,
      chartFontSize: factoryThemeV3.chartFontSize,
    });
    expect(converted.light).not.toHaveProperty("chartTooltip");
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
      expect(resolveTheme(parsed.value)).toEqual(factoryTheme);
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
    const seen = resolveTheme(themeDocument.parse({ schemaVersion: 2, ...overrides }).value);
    // Lo que se veía: lo guardado sobre Tinta, con las reglas de la versión 2.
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
      // Lo que la versión 2 no tenía toma lo que entonces hacía ese trabajo.
      expect(seen[mode].trendUp).toBe(base.success);
      expect(seen[mode].trendDown).toBe(base.danger);
      expect(seen[mode].chartTrack).toBe(base.muted);
      expect(seen[mode].inputBorder).toBe(base.border);
      expect(seen[mode].sidebar).toBe(base.surface);
      expect(seen[mode].sidebarActive).toBe(base.accent);
      expect(seen[mode].sidebarActiveBorder).toBe(base.accent);
    }
  });

  it("la conversión guarda todo, también lo que coincide con el diseño nuevo: no depende del tema de fábrica de hoy", () => {
    const converted = themeDocument.parse({
      schemaVersion: 2,
      light: { background: factoryTheme.light.background },
    }).value;
    // El color que coincide con el de fábrica de hoy queda escrito igual: si mañana cambia el de
    // fábrica, este tema no cambia con él.
    expect(converted.light?.background).toBe(factoryTheme.light.background);
    // Y lo demás es Tinta entera: colores de los dos modos y ajustes.
    expect(converted.light?.foreground).toBe(factoryThemeV2.light.foreground);
    expect(converted.dark?.background).toBe(factoryThemeV2.dark.background);
    expect(converted).toMatchObject({
      radius: factoryThemeV2.radius,
      spacingUnit: factoryThemeV2.spacingUnit,
      density: factoryThemeV2.density,
      fontSans: factoryThemeV2.fontSans,
      fontMono: factoryThemeV2.fontMono,
      chartFontSize: factoryThemeV2.chartFontSize,
    });
    // Los colores que en la versión 3 siguen a otro no se escriben si el tema no los había tocado.
    expect(converted.light).not.toHaveProperty("chartTooltip");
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
