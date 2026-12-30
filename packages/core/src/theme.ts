/**
 * The theme: the semantic values that a workspace can change. The interface takes all its colors
 * from here; no component writes a color of its own. The scales that a theme does not change are in
 * `theme-scales.ts` (ADR 0141).
 *
 * A saved theme (version 5) is **only what changes** with respect to a factory theme, and says which
 * one (`base`): what is missing takes the value of that one, so an incomplete theme breaks nothing
 * and one with changes does not move when the app brings another factory theme (ADR 0276). A theme
 * without changes has no base and follows today's. `resolveStoredTheme` combines them.
 *
 * Today's factory theme is that of the design system approved on 26 December 2026 (ADR 0222). The
 * earlier ones remain as fixed snapshots: **Tinta** (`factoryThemeV2`, ADR 0146 and 0149) and the
 * **base** of ADR 0198 (`factoryThemeV3`).
 */
import { z } from "zod";
import { defineDocument, documentErrorReason, SCHEMA_VERSION_KEY } from "./documents";
import { AppError } from "./errors";
import { colorPrimitives, componentColors, DENSITIES, type Density } from "./theme-scales";

// No expression in this file has flags: the frozen copy of the schema does not store them, so they
// are not used.

// ---------------------------------------------------------------------------------------------
// Version 1: the whole theme, without scales. Published: it does not change.

/**
 * A color of version 1: hexadecimal (#rgb, #rrggbb, #rrggbbaa) or oklch(). It admits badly formed
 * numbers (`oklch(1..2 0 0)`) and was published like that: version 2 has its own, `colorSchema`.
 */
const colorV1Schema = z
  .string()
  .regex(
    /^(#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|oklch\(\s*[\d.]+%?\s+[\d.]+\s+[\d.]+(\s*\/\s*[\d.]+%?)?\s*\))$/,
    "must be a hex color or oklch()",
  );

const V1_COLOR_TOKENS = [
  "background",
  "foreground",
  "surface",
  "surfaceForeground",
  "muted",
  "mutedForeground",
  "primary",
  "primaryForeground",
  "accent",
  "accentForeground",
  "border",
  "ring",
  "danger",
  "dangerForeground",
  "warning",
  "success",
  "chart1",
  "chart2",
  "chart3",
  "chart4",
  "chart5",
  "chart6",
] as const;

type V1ColorToken = (typeof V1_COLOR_TOKENS)[number];

function colorShape<T extends string, S extends z.ZodType>(tokens: readonly T[], schema: S) {
  return Object.fromEntries(tokens.map((t) => [t, schema])) as Record<T, S>;
}

const themeColorsV1Schema = z.object(colorShape(V1_COLOR_TOKENS, colorV1Schema)).strict();

export const themeTokensV1Schema = z
  .object({
    light: themeColorsV1Schema,
    dark: themeColorsV1Schema,
    radius: z.number().min(0).max(32),
    fontSans: z.string().min(1).max(200),
    fontMono: z.string().min(1).max(200),
  })
  .strict();

export type ThemeTokensV1 = z.infer<typeof themeTokensV1Schema>;

/**
 * The factory theme that version 1 was published with. It is a **fixed snapshot**, written with
 * literals: the conversion to version 2 removes whatever is equal to this. If it followed the
 * current factory one, changing a factory color would change what the conversion of an already
 * saved theme gives.
 */
export const defaultThemeTokensV1: ThemeTokensV1 = {
  light: {
    background: "#ffffff",
    foreground: "#18181b",
    surface: "#fafafa",
    surfaceForeground: "#18181b",
    muted: "#f4f4f5",
    mutedForeground: "#52525b",
    primary: "#2563eb",
    primaryForeground: "#ffffff",
    accent: "#f4f4f5",
    accentForeground: "#18181b",
    border: "#e4e4e7",
    ring: "#2563eb",
    danger: "#b91c1c",
    dangerForeground: "#ffffff",
    warning: "#b45309",
    success: "#15803d",
    chart1: "#2563eb",
    chart2: "#16a34a",
    chart3: "#d97706",
    chart4: "#9333ea",
    chart5: "#0891b2",
    chart6: "#db2777",
  },
  dark: {
    background: "#09090b",
    foreground: "#fafafa",
    surface: "#18181b",
    surfaceForeground: "#fafafa",
    muted: "#27272a",
    mutedForeground: "#a1a1aa",
    primary: "#3b82f6",
    primaryForeground: "#09090b",
    accent: "#27272a",
    accentForeground: "#fafafa",
    border: "#27272a",
    ring: "#3b82f6",
    danger: "#f87171",
    dangerForeground: "#09090b",
    warning: "#f59e0b",
    success: "#22c55e",
    chart1: "#60a5fa",
    chart2: "#4ade80",
    chart3: "#fbbf24",
    chart4: "#c084fc",
    chart5: "#22d3ee",
    chart6: "#f472b6",
  },
  radius: 8,
  fontSans: "system-ui, sans-serif",
  fontMono: "ui-monospace, monospace",
};

// ---------------------------------------------------------------------------------------------
// Version 2: differences only, with the palettes and the chart colors.

/** Categorical palette: series without order among themselves. */
export const CHART_CATEGORICAL_TOKENS = [
  "chart1",
  "chart2",
  "chart3",
  "chart4",
  "chart5",
  "chart6",
] as const;

/** Sequential palette: from little to a lot. */
export const CHART_SEQUENTIAL_TOKENS = [
  "chartSequential1",
  "chartSequential2",
  "chartSequential3",
  "chartSequential4",
  "chartSequential5",
] as const;

/** Diverging palette: from one end to the other through a neutral center (the 3). */
export const CHART_DIVERGING_TOKENS = [
  "chartDiverging1",
  "chartDiverging2",
  "chartDiverging3",
  "chartDiverging4",
  "chartDiverging5",
] as const;

/** Axes, grid and tooltip of a chart. */
export const CHART_CHROME_TOKENS = [
  "chartAxis",
  "chartAxisLabel",
  "chartGrid",
  "chartTooltip",
  "chartTooltipForeground",
  "chartTooltipBorder",
] as const;

/** The colors of version 2. Published: it does not change. */
const V2_COLOR_TOKENS = [
  ...V1_COLOR_TOKENS,
  "shadow",
  ...CHART_SEQUENTIAL_TOKENS,
  ...CHART_DIVERGING_TOKENS,
  ...CHART_CHROME_TOKENS,
] as const;

type V2ColorToken = (typeof V2_COLOR_TOKENS)[number];

/**
 * The change for and against. They are not a state: `success` and `danger` say that something went
 * well or failed, and a theme may want the red of a failure to differ from that of a drop.
 */
export const TREND_TOKENS = ["trendUp", "trendDown"] as const;

/** The colors of version 3. Published: it does not change. */
const V3_COLOR_TOKENS = [
  ...V2_COLOR_TOKENS,
  ...TREND_TOKENS,
  /** The track of a progress bar: what is left to reach the goal. */
  "chartTrack",
] as const;

type V3ColorToken = (typeof V3_COLOR_TOKENS)[number];

export const THEME_COLOR_TOKENS = [
  ...V3_COLOR_TOKENS,
  /**
   * The border of a field: it stands out from the background at 3:1, more than the edge of a card.
   */
  "inputBorder",
  /** The background of the sidebar. */
  "sidebar",
  /** The background and edge of the section one is in, inside the sidebar. */
  "sidebarActive",
  "sidebarActiveBorder",
] as const;

export type ThemeColorToken = (typeof THEME_COLOR_TOKENS)[number];
export type ThemeColors = Record<ThemeColorToken, string>;

export const THEME_MODES = ["light", "dark"] as const;
export type ThemeMode = (typeof THEME_MODES)[number];

/** A CSS number without sign or exponent: `62`, `0.19`, `.5`. Neither `.`, nor `1.`, nor `1..2`. */
const NUMBER = "(?:[0-9]+(?:\\.[0-9]+)?|\\.[0-9]+)";
/**
 * What CSS takes as a space. With another (the non-breaking one), the browser discards the color.
 */
const SPACE = "[ \\t\\n\\r\\f]";
const OKLCH = `oklch\\(${SPACE}*${NUMBER}%?${SPACE}+${NUMBER}${SPACE}+${NUMBER}(?:${SPACE}*/${SPACE}*${NUMBER}%?)?${SPACE}*\\)`;

/**
 * A color: hexadecimal (#rgb, #rrggbb, #rrggbbaa) or oklch() with well-formed numbers. It is that
 * of version 2 and the one the stylesheet uses; everything it admits version 1 admitted too.
 */
export const colorSchema = z
  .string()
  .regex(
    new RegExp(`^(?:#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|${OKLCH})$`),
    "must be a hex color or oklch() with well-formed numbers",
  );

/** The colors a theme of version 2 can change. Published: it does not change. */
const themeColorOverridesV2Schema = z
  .object(colorShape(V2_COLOR_TOKENS, colorSchema.optional()))
  .strict();

/** The colors a theme of version 3 can change. Published: it does not change. */
const themeColorOverridesV3Schema = z
  .object(colorShape(V3_COLOR_TOKENS, colorSchema.optional()))
  .strict();

const themeColorOverridesSchema = z
  .object(colorShape(THEME_COLOR_TOKENS, colorSchema.optional()))
  .strict();

/** Any character that is not ASCII, unit by unit: without flags there is no `\p{L}`. */
const NON_ASCII = "\\u0080-\\uFFFF";
/** A CSS word: it starts with a letter, `_` or non-ASCII, with an optional leading hyphen. */
const FONT_WORD = `-?[A-Za-z_${NON_ASCII}][A-Za-z0-9_${NON_ASCII}-]*`;
/** What goes inside quotes: never a quote, of any kind, nor a backslash. */
const FONT_QUOTED = `[A-Za-z0-9 _.,${NON_ASCII}-]+`;
/**
 * CSS keywords that, written without quotes as a whole family, are not a font: the browser reads
 * them as a keyword and applies no family.
 */
const FONT_KEYWORDS = ["inherit", "initial", "unset", "revert", "revert-layer", "default"];
/** A word case-insensitively, written letter by letter because there are no flags. */
const anyCase = (word: string) =>
  word.replace(/[a-z]/g, (letter) => `[${letter}${letter.toUpperCase()}]`);
/**
 * What follows is not a keyword on its own: after it comes another family or the end. So
 * `inherited`, `revert-layers` and `Default Sans` pass, and `revert` does not hide `revert-layer`.
 */
const NOT_A_KEYWORD = `(?!(?:${FONT_KEYWORDS.map(anyCase).join("|")}) *(?:,|$))`;
const FONT_BARE = `${NOT_A_KEYWORD}${FONT_WORD}(?: +${FONT_WORD})*`;
const FONT_FAMILY = `(?:"${FONT_QUOTED}"|'${FONT_QUOTED}'|${FONT_BARE})`;

/**
 * A list of font families: families separated by commas, each one whole inside quotes of a single
 * kind or written as separate words that are not a CSS keyword.
 *
 * It is the **only** font rule: the stylesheet (the app's `theme-css.ts`) writes a font only if it
 * passes this schema, so the theme does not store a font that the stylesheet discards. It is read
 * the way the browser reads it, family by family: an opening quote that does not close would eat
 * the rest of the stylesheet, and this expression does not let it through even when those of one
 * kind go inside those of the other.
 */
export const fontSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(
    new RegExp(`^ *${FONT_FAMILY} *(?:, *${FONT_FAMILY} *)*$`),
    "must be a list of font families",
  );

/** Version 2. Published: it does not change. */
export const themeTokensV2Schema = z
  .object({
    light: themeColorOverridesV2Schema.optional(),
    dark: themeColorOverridesV2Schema.optional(),
    /** Base radius in pixels. */
    radius: z.number().min(0).max(32).optional(),
    /** Unit of the spacing scale, in pixels. */
    spacingUnit: z.number().min(3).max(6).optional(),
    density: z.enum(DENSITIES).optional(),
    fontSans: fontSchema.optional(),
    fontMono: fontSchema.optional(),
    fontHeading: fontSchema.optional(),
    chartFont: fontSchema.optional(),
    /** Text size of a chart, in pixels. */
    chartFontSize: z.number().min(8).max(24).optional(),
  })
  .strict();

/** What version 2 stored: what changed with respect to Tinta. */
export type ThemeOverridesV2 = z.infer<typeof themeTokensV2Schema>;

/** Version 3: 2 with the change and the track. Published: it does not change. */
export const themeTokensV3Schema = z
  .object({
    light: themeColorOverridesV3Schema.optional(),
    dark: themeColorOverridesV3Schema.optional(),
    /** Base radius in pixels. */
    radius: z.number().min(0).max(32).optional(),
    /** Unit of the spacing scale, in pixels. */
    spacingUnit: z.number().min(3).max(6).optional(),
    density: z.enum(DENSITIES).optional(),
    fontSans: fontSchema.optional(),
    fontMono: fontSchema.optional(),
    fontHeading: fontSchema.optional(),
    chartFont: fontSchema.optional(),
    /** Text size of a chart, in pixels. */
    chartFontSize: z.number().min(8).max(24).optional(),
  })
  .strict();

/** What version 3 stored: what changed with respect to the base of ADR 0198. */
export type ThemeOverridesV3 = z.infer<typeof themeTokensV3Schema>;

/**
 * Version 4: 3 with the field border and the sidebar. Its factory theme is that of ADR 0222.
 * Published: it does not change.
 */
export const themeTokensV4Schema = themeTokensV3Schema
  .extend({
    light: themeColorOverridesSchema.optional(),
    dark: themeColorOverridesSchema.optional(),
  })
  .strict();

/** The changes of a theme: only what differs from the factory theme it was made on. */
export type ThemeOverrides = z.infer<typeof themeTokensV4Schema>;

/**
 * Version 5: the changes go inside `custom`, along with the number of the factory theme they were
 * made on (`base`). That way a change cannot be saved without saying its base. Without `custom`,
 * nobody chose anything and the theme follows today's factory one.
 *
 * The schema does not say which bases exist: adding a factory theme does not change the shape of the
 * document. Whoever reads it checks it (`isFactoryThemeNumber`).
 */
export const themeTokensV5Schema = z
  .object({
    custom: themeTokensV4Schema
      .extend({ base: z.number().int().min(1).max(1_000_000) })
      .strict()
      .optional(),
  })
  .strict();

/** What is stored in the database. */
export type StoredTheme = z.infer<typeof themeTokensV5Schema>;

/** The complete theme, already combined with the factory one. */
export interface ThemeTokens {
  light: ThemeColors;
  dark: ThemeColors;
  radius: number;
  spacingUnit: number;
  density: Density;
  fontSans: string;
  fontMono: string;
  fontHeading: string;
  chartFont: string;
  chartFontSize: number;
}

/** Everything that is not color. */
export type ThemeSetting = Exclude<keyof ThemeTokens, ThemeMode>;

/**
 * Colors that, if the theme does not change them, follow another color of the same mode: the
 * tooltip of a chart and the rest of the interface change together.
 *
 * The grid, the axis and its labels followed another until version 2. In the new base they have a
 * value of their own (grid, axis and ink 3 do not match the veil, the edge or ink 2), so they no
 * longer follow anyone: whoever changes `border` does not move the chart's axis.
 */
export const COLOR_FOLLOWS = {
  chartTooltip: "surface",
  chartTooltipForeground: "surfaceForeground",
  chartTooltipBorder: "border",
} as const satisfies Partial<Record<(typeof CHART_CHROME_TOKENS)[number], ThemeColorToken>>;

/** Who each color followed in version 2. Published: it does not change. */
const COLOR_FOLLOWS_V2 = {
  chartAxis: "border",
  chartAxisLabel: "mutedForeground",
  chartGrid: "muted",
  chartTooltip: "surface",
  chartTooltipForeground: "surfaceForeground",
  chartTooltipBorder: "border",
} as const satisfies Record<(typeof CHART_CHROME_TOKENS)[number], V2ColorToken>;

/** Fonts that, if the theme does not change them, follow the text one. */
export const FONT_FOLLOWS = { fontHeading: "fontSans", chartFont: "fontSans" } as const;

type BaseColorToken = Exclude<ThemeColorToken, keyof typeof COLOR_FOLLOWS>;

const isFollower = (token: ThemeColorToken): token is keyof typeof COLOR_FOLLOWS =>
  Object.hasOwn(COLOR_FOLLOWS, token);

const { neutral, indigo, red, teal, orange, pink, amber, green, shade } = colorPrimitives;

/**
 * The colors of factory theme 4 that do not follow another, taken from the raw scale (ADR 0222). The content
 * and the cards go in white; `muted` is the warm neutral of what is sunken, `accent` the veil of what is
 * under the cursor or chosen and `sidebar` that of the sidebar, where the chosen item is a white piece (in
 * dark, that of a card) with its edge.
 */
const factoryColorsV4: Record<ThemeMode, Record<BaseColorToken, string>> = {
  light: {
    background: neutral[0],
    foreground: neutral[900],
    surface: neutral[0],
    surfaceForeground: neutral[900],
    muted: neutral[50],
    mutedForeground: neutral[600],
    primary: indigo[500],
    primaryForeground: neutral[0],
    accent: neutral[75],
    accentForeground: neutral[900],
    border: neutral[200],
    ring: indigo[500],
    danger: red[600],
    dangerForeground: neutral[0],
    warning: amber[700],
    success: green[700],
    chart1: indigo[500],
    chart2: teal[450],
    chart3: orange[450],
    chart4: pink[450],
    chart5: amber[450],
    chart6: green[500],
    shadow: shade.soft,
    chartSequential1: indigo[150],
    chartSequential2: indigo[250],
    chartSequential3: indigo[450],
    chartSequential4: indigo[600],
    chartSequential5: indigo[700],
    chartDiverging1: red[600],
    chartDiverging2: red[200],
    chartDiverging3: neutral[100],
    chartDiverging4: indigo[250],
    chartDiverging5: indigo[500],
    chartAxis: neutral[300],
    chartAxisLabel: neutral[550],
    chartGrid: neutral[125],
    trendUp: green[700],
    trendDown: red[600],
    chartTrack: neutral[150],
    inputBorder: neutral[450],
    sidebar: neutral[50],
    sidebarActive: neutral[0],
    sidebarActiveBorder: neutral[200],
  },
  dark: {
    background: neutral[925],
    foreground: neutral[175],
    surface: neutral[875],
    surfaceForeground: neutral[175],
    muted: neutral[950],
    mutedForeground: neutral[350],
    primary: indigo[300],
    primaryForeground: neutral[950],
    accent: neutral[775],
    accentForeground: neutral[175],
    border: neutral[800],
    ring: indigo[300],
    danger: red[300],
    dangerForeground: neutral[950],
    warning: amber[300],
    success: green[300],
    chart1: indigo[350],
    chart2: teal[500],
    chart3: orange[500],
    chart4: pink[500],
    chart5: amber[500],
    chart6: green[600],
    shadow: shade.deep,
    chartSequential1: indigo[800],
    chartSequential2: indigo[600],
    chartSequential3: indigo[400],
    chartSequential4: indigo[300],
    chartSequential5: indigo[100],
    chartDiverging1: red[300],
    chartDiverging2: red[700],
    chartDiverging3: neutral[750],
    chartDiverging4: indigo[600],
    chartDiverging5: indigo[300],
    chartAxis: neutral[700],
    chartAxisLabel: neutral[400],
    chartGrid: neutral[825],
    trendUp: green[300],
    trendDown: red[300],
    chartTrack: neutral[775],
    inputBorder: neutral[500],
    sidebar: neutral[950],
    sidebarActive: neutral[875],
    sidebarActiveBorder: neutral[800],
  },
};

const factorySettingsV4 = {
  // The radius of a control; the sheet has 1.5 times and a data mark, half.
  radius: 6,
  // Space goes in multiples of 4.
  spacingUnit: 4,
  density: "comfortable",
  // Geist and Geist Mono, served from the app (ADR 0222). The name is the one Next gives them.
  fontSans: "Geist, system-ui, -apple-system, Segoe UI, sans-serif",
  fontMono: "GeistMono, ui-monospace, monospace",
  chartFontSize: 12,
} as const satisfies Omit<ThemeTokens, ThemeMode | keyof typeof FONT_FOLLOWS>;

// ---------------------------------------------------------------------------------------------
// Conversion 1 → 2

/** What of `values` is not equal to the same in `base`. */
function differences<T extends Record<string, unknown>>(values: T, base: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(values).filter(([key, value]) => value !== base[key]),
  ) as Partial<T>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

type Shape = Record<string, z.ZodType>;

/** From `body`, the keys that `shape` knows and whose value is valid. It notes down the others. */
function keepKnown(
  body: Record<string, unknown>,
  shape: Shape,
  prefix: string,
  ignored: string[],
): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    const schema = Object.hasOwn(shape, key) ? shape[key] : undefined;
    if (schema?.safeParse(value).success) kept[key] = value;
    else ignored.push(`${prefix}${key}`);
  }
  return kept;
}

/**
 * From a theme, the tokens that the shape of a version admits: the settings of `settingShape` and
 * the colors of `colorShapeOfVersion` in each mode. The others are noted with their name, like
 * `fontSans` or `light.primary`.
 */
function keepTokens(
  body: Record<string, unknown>,
  settingShape: Shape,
  colorShapeOfVersion: Shape,
  ignored: string[],
): Record<string, unknown> {
  const { light, dark, ...settings } = body;
  const { light: _light, dark: _dark, ...onlySettings } = settingShape;
  const kept = keepKnown(settings, onlySettings, "", ignored);
  for (const [mode, colors] of [
    ["light", light],
    ["dark", dark],
  ] as const) {
    if (colors === undefined) continue;
    if (isRecord(colors)) kept[mode] = keepKnown(colors, colorShapeOfVersion, `${mode}.`, ignored);
    else ignored.push(mode);
  }
  return kept;
}

/**
 * Version 1 stored the whole theme. Version 2 stores only what differs from the factory theme of
 * version 1; what is equal goes back to following the factory one.
 *
 * Version 2 is stricter than 1 with fonts and with `oklch()`. A token of 1 that 2 does not admit
 * **is dropped** and its name is returned in `dropped`: the rest of the theme is kept and that
 * token goes back to the factory one. It is filtered against the shape of 2, token by token, so the
 * conversion cannot give a document that 2 rejects.
 */
function convertV1(v1: ThemeTokensV1): { overrides: ThemeOverridesV2; dropped: string[] } {
  const { light, dark, ...settings } = v1;
  const { light: baseLight, dark: baseDark, ...baseSettings } = defaultThemeTokensV1;
  const dropped: string[] = [];
  const kept = keepTokens(
    {
      light: differences<Record<V1ColorToken, string>>(light, baseLight),
      dark: differences<Record<V1ColorToken, string>>(dark, baseDark),
      ...differences(settings, baseSettings),
    },
    themeTokensV2Schema.shape,
    themeColorOverridesV2Schema.shape,
    dropped,
  );
  // A mode without changes is not stored.
  for (const mode of THEME_MODES) {
    const colors = kept[mode];
    if (isRecord(colors) && Object.keys(colors).length === 0) delete kept[mode];
  }
  return { overrides: themeTokensV2Schema.parse(kept), dropped };
}

/** The published conversion from version 1 to 2. What it drops is named by `readStoredTheme`. */
function upgradeV1(previous: unknown): ThemeOverridesV2 {
  return convertV1(themeTokensV1Schema.parse(previous)).overrides;
}

// ---------------------------------------------------------------------------------------------
// Conversion 2 → 3

type BaseColorTokenV2 = Exclude<V2ColorToken, keyof typeof COLOR_FOLLOWS_V2>;

/**
 * The factory theme that version 2 was published with: Tinta (ADR 0146 and 0149). It is a **fixed
 * snapshot**, written with literals, just like `defaultThemeTokensV1`: a version 2 theme stored
 * only what differed from this, and to know how it looked it has to be completed with this, not
 * with today's factory theme. The list of its values is `docs/brand/mockup/values.md`.
 */
export const factoryThemeV2 = {
  light: {
    background: "#faf9f6",
    foreground: "#1d1b18",
    surface: "#f2f0ea",
    surfaceForeground: "#1d1b18",
    muted: "#e9e6de",
    mutedForeground: "#59544c",
    primary: "#1d1b18",
    primaryForeground: "#faf9f6",
    accent: "#eeebe4",
    accentForeground: "#1d1b18",
    border: "#d9d4c9",
    ring: "#1d1b18",
    danger: "#a3341f",
    dangerForeground: "#faf9f6",
    warning: "#865700",
    success: "#2f6a3b",
    chart1: "#2d5a84",
    chart2: "#ad5a2c",
    chart3: "#557a35",
    chart4: "#7a4e8c",
    chart5: "#2c7a74",
    chart6: "#9a7417",
    shadow: "#1d1b1814",
    chartSequential1: "#e3eaf0",
    chartSequential2: "#a9bfd3",
    chartSequential3: "#6d92b4",
    chartSequential4: "#3c6890",
    chartSequential5: "#1e3d5a",
    chartDiverging1: "#9a4320",
    chartDiverging2: "#d49a76",
    chartDiverging3: "#e9e6de",
    chartDiverging4: "#8fadc8",
    chartDiverging5: "#2d5a84",
  },
  dark: {
    background: "#151412",
    foreground: "#ebe7de",
    surface: "#1d1c19",
    surfaceForeground: "#ebe7de",
    muted: "#282622",
    mutedForeground: "#aaa498",
    primary: "#ebe7de",
    primaryForeground: "#151412",
    accent: "#24221f",
    accentForeground: "#ebe7de",
    border: "#38352f",
    ring: "#ebe7de",
    danger: "#ec8b74",
    dangerForeground: "#151412",
    warning: "#d9aa4e",
    success: "#8dbd7e",
    chart1: "#83abd2",
    chart2: "#e2916a",
    chart3: "#a0c276",
    chart4: "#bb97cc",
    chart5: "#74c1b9",
    chart6: "#d4b25c",
    shadow: "#00000066",
    chartSequential1: "#1f3347",
    chartSequential2: "#2f5577",
    chartSequential3: "#4f7ea8",
    chartSequential4: "#86abcd",
    chartSequential5: "#c9dae9",
    chartDiverging1: "#e2916a",
    chartDiverging2: "#8a573d",
    chartDiverging3: "#38352f",
    chartDiverging4: "#4f6f8e",
    chartDiverging5: "#83abd2",
  },
  radius: 2,
  spacingUnit: 5,
  density: "comfortable",
  fontSans: "Outfit, system-ui, sans-serif",
  fontMono: "ui-monospace, monospace",
  chartFontSize: 12,
} as const satisfies {
  light: Record<BaseColorTokenV2, string>;
  dark: Record<BaseColorTokenV2, string>;
  radius: number;
  spacingUnit: number;
  density: Density;
  fontSans: string;
  fontMono: string;
  chartFontSize: number;
};

/** The settings that are neither color nor a font that follows another. */
const PLAIN_SETTINGS = [
  "radius",
  "spacingUnit",
  "density",
  "fontSans",
  "fontMono",
  "chartFontSize",
] as const;

/** The colors of a mode as they looked with version 2: what is stored over Tinta. */
function resolveColorsV2(
  mode: ThemeMode,
  own: NonNullable<ThemeOverridesV2[ThemeMode]>,
): Record<V2ColorToken, string> {
  const base = factoryThemeV2[mode];
  const colors = {} as Record<V2ColorToken, string>;
  const isFollower = (t: V2ColorToken): t is keyof typeof COLOR_FOLLOWS_V2 =>
    Object.hasOwn(COLOR_FOLLOWS_V2, t);
  for (const token of V2_COLOR_TOKENS) {
    if (!isFollower(token)) colors[token] = own[token] ?? base[token];
  }
  for (const token of V2_COLOR_TOKENS) {
    if (isFollower(token)) colors[token] = own[token] ?? colors[COLOR_FOLLOWS_V2[token]];
  }
  return colors;
}

/**
 * Version 2 stored what differed from Tinta; 3, what differs from the new base.
 *
 * - A theme **without any change** stays without changes: nobody chose it, and it moves to the new
 *   base.
 * - A theme **with some change** keeps the look it had, whole: it is completed with Tinta and
 *   **everything** is stored, also what today matches the new base. If only its changes were
 *   copied, a mix of the new base with colors meant for Tinta that nobody chose would be left.
 *
 * The result does not depend on today's factory theme: if a factory value changes tomorrow, a
 * converted theme keeps looking the same, and what this conversion delivers for a given document
 * does not change (its example in `fixtures/theme` stays fixed).
 *
 * What version 2 did not have is filled with what did that job then: the change used `success` and
 * `danger`, and the track, the muted one.
 */
function convertV2(v2: ThemeOverridesV2): ThemeOverridesV3 {
  // Without changes: neither a setting nor a color in any mode. An empty mode is not a change.
  const { light, dark, ...settings } = v2;
  const untouched =
    Object.keys(settings).length === 0 &&
    Object.keys(light ?? {}).length === 0 &&
    Object.keys(dark ?? {}).length === 0;
  if (untouched) return {};
  const converted: ThemeOverridesV3 = {};
  for (const mode of THEME_MODES) {
    const own = v2[mode] ?? {};
    const seen = resolveColorsV2(mode, own);
    const before: Partial<Record<V3ColorToken, string>> = {
      ...seen,
      trendUp: seen.success,
      trendDown: seen.danger,
      chartTrack: seen.muted,
    };
    // What in 3 follows another is stored only if the theme had changed it: otherwise, it follows
    // the same color as before, which is already left with its value from then.
    for (const follower of Object.keys(COLOR_FOLLOWS) as (keyof typeof COLOR_FOLLOWS)[]) {
      if (own[follower] === undefined) delete before[follower];
    }
    converted[mode] = before;
  }
  Object.assign(
    converted,
    Object.fromEntries(PLAIN_SETTINGS.map((key) => [key, v2[key] ?? factoryThemeV2[key]])),
  );
  // The fonts that follow the text one are stored only if the theme had chosen them.
  if (v2.fontHeading !== undefined) converted.fontHeading = v2.fontHeading;
  if (v2.chartFont !== undefined) converted.chartFont = v2.chartFont;
  return themeTokensV3Schema.parse(converted);
}

/** The published conversion from version 2 to 3. */
function upgradeV2(previous: unknown): ThemeOverridesV3 {
  return convertV2(themeTokensV2Schema.parse(previous));
}

// ---------------------------------------------------------------------------------------------
// Conversion 3 → 4

type BaseColorTokenV3 = Exclude<V3ColorToken, keyof typeof COLOR_FOLLOWS>;

/**
 * The factory theme that version 3 was published with: the base of ADR 0198 and 0214. **Fixed
 * snapshot**, written with literals, like `factoryThemeV2`.
 */
export const factoryThemeV3 = {
  light: {
    background: "#f9f9f7",
    foreground: "#0b0b0b",
    surface: "#ffffff",
    surfaceForeground: "#0b0b0b",
    muted: "#ededeb",
    mutedForeground: "#52514e",
    primary: "#0b0b0b",
    primaryForeground: "#f9f9f7",
    accent: "#f3f3f3",
    accentForeground: "#0b0b0b",
    border: "#e7e7e7",
    ring: "#2874d1",
    danger: "#b42a2a",
    dangerForeground: "#ffffff",
    warning: "#7b5600",
    success: "#006300",
    chart1: "#2874d1",
    chart2: "#eb6834",
    chart3: "#1baf7a",
    chart4: "#eda100",
    chart5: "#e87ba4",
    chart6: "#008300",
    shadow: "#0b0b0b24",
    chartSequential1: "#86b6ef",
    chartSequential2: "#5598e7",
    chartSequential3: "#256abf",
    chartSequential4: "#184f95",
    chartSequential5: "#0d366b",
    chartDiverging1: "#b93432",
    chartDiverging2: "#e48482",
    chartDiverging3: "#f0efec",
    chartDiverging4: "#6da7ec",
    chartDiverging5: "#256abf",
    chartAxis: "#c3c2b7",
    chartAxisLabel: "#6b6a65",
    chartGrid: "#e8e7e1",
    trendUp: "#006300",
    trendDown: "#b42a2a",
    chartTrack: "#cde2fb",
  },
  dark: {
    background: "#0d0d0d",
    foreground: "#f0efec",
    surface: "#1a1a19",
    surfaceForeground: "#f0efec",
    muted: "#2a2a29",
    mutedForeground: "#c3c2b7",
    primary: "#f0efec",
    primaryForeground: "#0d0d0d",
    accent: "#2a2a29",
    accentForeground: "#f0efec",
    border: "#313130",
    ring: "#6da7ec",
    danger: "#f08080",
    dangerForeground: "#0b0b0b",
    warning: "#fab219",
    success: "#3cc23c",
    chart1: "#3987e5",
    chart2: "#d95926",
    chart3: "#199e70",
    chart4: "#c98500",
    chart5: "#d55181",
    chart6: "#0ca30c",
    shadow: "#00000080",
    chartSequential1: "#184f95",
    chartSequential2: "#256abf",
    chartSequential3: "#5598e7",
    chartSequential4: "#86b6ef",
    chartSequential5: "#b7d3f6",
    chartDiverging1: "#da6e6b",
    chartDiverging2: "#a13632",
    chartDiverging3: "#383835",
    chartDiverging4: "#1e5fae",
    chartDiverging5: "#5395e4",
    chartAxis: "#4a4a46",
    chartAxisLabel: "#a3a29a",
    chartGrid: "#2c2c2a",
    trendUp: "#3cc23c",
    trendDown: "#f08080",
    chartTrack: "#0d366b",
  },
  radius: 8,
  spacingUnit: 4,
  density: "comfortable",
  fontSans: "system-ui, -apple-system, Segoe UI, sans-serif",
  fontMono: "ui-monospace, monospace",
  chartFontSize: 12,
} as const satisfies {
  light: Record<BaseColorTokenV3, string>;
  dark: Record<BaseColorTokenV3, string>;
  radius: number;
  spacingUnit: number;
  density: Density;
  fontSans: string;
  fontMono: string;
  chartFontSize: number;
};

/** The colors of a mode as they looked with version 3: what is stored over its factory theme. */
function resolveColorsV3(
  mode: ThemeMode,
  own: NonNullable<ThemeOverridesV3[ThemeMode]>,
): Record<V3ColorToken, string> {
  const base = factoryThemeV3[mode];
  const colors = {} as Record<V3ColorToken, string>;
  const isFollower = (t: V3ColorToken): t is keyof typeof COLOR_FOLLOWS =>
    Object.hasOwn(COLOR_FOLLOWS, t);
  for (const token of V3_COLOR_TOKENS) {
    if (!isFollower(token)) colors[token] = own[token] ?? base[token];
  }
  for (const token of V3_COLOR_TOKENS) {
    if (isFollower(token)) colors[token] = own[token] ?? colors[COLOR_FOLLOWS[token]];
  }
  return colors;
}

/**
 * Version 3 stored what differed from the base; 4, what differs from the theme of ADR 0222. The
 * rule is that of ADR 0213: without any change, the theme moves to today's factory one; with some
 * change, it keeps the look it had and **everything** is stored. What version 3 did not have takes
 * what did that job then: the border of a field, the edge; the sidebar, the sheet; and the chosen
 * section of the bar, the accent, without an edge of its own.
 */
function convertV3(v3: ThemeOverridesV3): ThemeOverrides {
  const { light, dark, ...settings } = v3;
  const untouched =
    Object.keys(settings).length === 0 &&
    Object.keys(light ?? {}).length === 0 &&
    Object.keys(dark ?? {}).length === 0;
  if (untouched) return {};
  const converted: ThemeOverrides = {};
  for (const mode of THEME_MODES) {
    const own = v3[mode] ?? {};
    const seen = resolveColorsV3(mode, own);
    const before: Partial<ThemeColors> = {
      ...seen,
      inputBorder: seen.border,
      sidebar: seen.surface,
      sidebarActive: seen.accent,
      sidebarActiveBorder: seen.accent,
    };
    for (const follower of Object.keys(COLOR_FOLLOWS) as (keyof typeof COLOR_FOLLOWS)[]) {
      if (own[follower] === undefined) delete before[follower];
    }
    converted[mode] = before;
  }
  Object.assign(
    converted,
    Object.fromEntries(PLAIN_SETTINGS.map((key) => [key, v3[key] ?? factoryThemeV3[key]])),
  );
  if (v3.fontHeading !== undefined) converted.fontHeading = v3.fontHeading;
  if (v3.chartFont !== undefined) converted.chartFont = v3.chartFont;
  return themeTokensV4Schema.parse(converted);
}

/** The published conversion from version 3 to 4. */
function upgradeV3(previous: unknown): ThemeOverrides {
  return convertV3(themeTokensV3Schema.parse(previous));
}

// ---------------------------------------------------------------------------------------------
// The published factory themes and how they are combined with what is stored

/** A factory theme: a value for everything that does not follow another. */
export interface FactoryTheme extends Omit<ThemeTokens, ThemeMode | keyof typeof FONT_FOLLOWS> {
  light: Record<BaseColorToken, string>;
  dark: Record<BaseColorToken, string>;
}

/** The colors of the base of ADR 0198 with what version 4 added, as it was done then. */
function withV4Colors(colors: Record<BaseColorTokenV3, string>): Record<BaseColorToken, string> {
  return {
    ...colors,
    inputBorder: colors.border,
    sidebar: colors.surface,
    sidebarActive: colors.accent,
    sidebarActiveBorder: colors.accent,
  };
}

/** The colors of Tinta with what versions 3 and 4 added, as it was done then. */
function tintaColors(mode: ThemeMode): Record<BaseColorToken, string> {
  const colors = factoryThemeV2[mode];
  return withV4Colors({
    ...colors,
    chartAxis: colors[COLOR_FOLLOWS_V2.chartAxis],
    chartAxisLabel: colors[COLOR_FOLLOWS_V2.chartAxisLabel],
    chartGrid: colors[COLOR_FOLLOWS_V2.chartGrid],
    trendUp: colors.success,
    trendDown: colors.danger,
    chartTrack: colors.muted,
  });
}

/**
 * The published factory themes, by their number. A saved theme with changes names one in `base` and is
 * drawn over that one until someone accepts another (ADR 0276).
 *
 * The number belongs to the factory theme, not to the document version: they match up to 4 because
 * earlier each new theme came with a version. 1 is not there because no theme stayed on it: the
 * conversion of version 1 moved them to Tinta (ADR 0149).
 *
 * **A published one never changes.** To change any factory value a number is added, the previous one is
 * left written with literals and `CURRENT_FACTORY_THEME` is raised. `theme-factory.test.ts` enforces
 * it, which compares them with their frozen copies in `packages/core/factory-themes`.
 */
export const FACTORY_THEMES = {
  2: { ...factoryThemeV2, light: tintaColors("light"), dark: tintaColors("dark") },
  3: {
    ...factoryThemeV3,
    light: withV4Colors(factoryThemeV3.light),
    dark: withV4Colors(factoryThemeV3.dark),
  },
  4: { ...factorySettingsV4, ...factoryColorsV4 },
} as const satisfies Record<number, FactoryTheme>;

export type FactoryThemeNumber = keyof typeof FACTORY_THEMES;

/** Today's factory theme: the one a workspace that changed nothing sees. */
export const CURRENT_FACTORY_THEME = 4 satisfies FactoryThemeNumber;

/** Whether this app knows that factory theme. One it does not know was saved by a newer app. */
export function isFactoryThemeNumber(value: unknown): value is FactoryThemeNumber {
  return typeof value === "number" && Object.hasOwn(FACTORY_THEMES, value);
}

function resolveColors(
  mode: ThemeMode,
  overrides: ThemeOverrides[ThemeMode],
  factory: FactoryTheme,
): ThemeColors {
  const own: NonNullable<ThemeOverrides[ThemeMode]> = overrides ?? {};
  const base = factory[mode];
  const colors = {} as ThemeColors;
  for (const token of THEME_COLOR_TOKENS) {
    if (!isFollower(token)) colors[token] = own[token] ?? base[token];
  }
  // In a second pass: those that follow another need that one to be there already.
  for (const token of THEME_COLOR_TOKENS) {
    if (isFollower(token)) colors[token] = own[token] ?? colors[COLOR_FOLLOWS[token]];
  }
  return colors;
}

/** Combines some changes with the factory theme they were made on; without saying it, today's. */
export function resolveTheme(
  overrides: ThemeOverrides = {},
  base: FactoryThemeNumber = CURRENT_FACTORY_THEME,
): ThemeTokens {
  const factory: FactoryTheme = FACTORY_THEMES[base];
  const fontSans = overrides.fontSans ?? factory.fontSans;
  return {
    light: resolveColors("light", overrides.light, factory),
    dark: resolveColors("dark", overrides.dark, factory),
    radius: overrides.radius ?? factory.radius,
    spacingUnit: overrides.spacingUnit ?? factory.spacingUnit,
    density: overrides.density ?? factory.density,
    fontSans,
    fontMono: overrides.fontMono ?? factory.fontMono,
    fontHeading: overrides.fontHeading ?? fontSans,
    chartFont: overrides.chartFont ?? fontSans,
    chartFontSize: overrides.chartFontSize ?? factory.chartFontSize,
  };
}

/** Today's factory theme, complete. */
export const factoryTheme: ThemeTokens = resolveTheme();

/**
 * Whether some changes change nothing: neither a setting nor a color. An empty mode is not a
 * change.
 */
function isUntouched({ light, dark, ...settings }: ThemeOverrides): boolean {
  return (
    Object.keys(settings).length === 0 &&
    Object.keys(light ?? {}).length === 0 &&
    Object.keys(dark ?? {}).length === 0
  );
}

/** What is stored for some changes made on a factory theme; without saying it, today's. */
export function customTheme(
  overrides: ThemeOverrides,
  base: FactoryThemeNumber = CURRENT_FACTORY_THEME,
): StoredTheme {
  return isUntouched(overrides) ? {} : { custom: { base, ...overrides } };
}

/** The complete theme that corresponds to a saved one: its changes over its own factory theme. */
export function resolveStoredTheme(stored: StoredTheme): ThemeTokens {
  if (!stored.custom) return factoryTheme;
  const { base, ...overrides } = stored.custom;
  if (!isFactoryThemeNumber(base)) {
    // `readStoredTheme` does not deliver such a base: getting here is an error of the caller.
    throw new AppError("internal", `theme: unknown factory theme ${base}`, { details: { base } });
  }
  return resolveTheme(overrides, base);
}

/**
 * The same theme over today's factory theme, with its changes intact, or `null` if there is nothing
 * to accept: it has no changes, it is already over today's or it would look the same.
 */
export function onCurrentFactoryTheme(stored: StoredTheme): StoredTheme | null {
  if (!stored.custom || stored.custom.base === CURRENT_FACTORY_THEME) return null;
  const next: StoredTheme = { custom: { ...stored.custom, base: CURRENT_FACTORY_THEME } };
  const same =
    JSON.stringify(resolveStoredTheme(next)) === JSON.stringify(resolveStoredTheme(stored));
  return same ? null : next;
}

// ---------------------------------------------------------------------------------------------
// Conversion 4 → 5

const BASE_COLOR_TOKENS = THEME_COLOR_TOKENS.filter((token) => !isFollower(token));

/** The factory themes that a version 4 theme could have been made on, from newest to oldest. */
const V4_BASES = [4, 3, 2] as const satisfies readonly FactoryThemeNumber[];

/** What a whole theme of version 4 changes with respect to a factory theme. */
function changesFrom(v4: ThemeOverrides, base: FactoryThemeNumber): ThemeOverrides {
  const { light = {}, dark = {}, ...settings } = v4;
  const { light: baseLight, dark: baseDark, ...baseSettings }: FactoryTheme = FACTORY_THEMES[base];
  const changes: ThemeOverrides = differences<ThemeOverrides>(settings, baseSettings);
  const lightChanges = differences<ThemeOverrides["light"] & object>(light, baseLight);
  const darkChanges = differences<ThemeOverrides["dark"] & object>(dark, baseDark);
  if (Object.keys(lightChanges).length > 0) changes.light = lightChanges;
  if (Object.keys(darkChanges).length > 0) changes.dark = darkChanges;
  return changes;
}

const countChanges = ({ light = {}, dark = {}, ...settings }: ThemeOverrides) =>
  Object.keys(settings).length + Object.keys(light).length + Object.keys(dark).length;

/**
 * Version 4 did not say on which factory theme each theme was made. 5 says it, and **it looks the
 * same** in all cases: only what is stored changes.
 *
 * - Without any change: it stays without changes.
 * - With some changes: they were made on the factory theme of version 4, that of ADR 0222.
 * - Whole: the earlier conversions wrote it, which stored everything so as not to depend on the
 *   factory theme of the day. With the base written down that is no longer needed. It looks for
 *   which factory theme it came from, the one that leaves the fewest changes, and what differs from
 *   it remains. What is equal is factory again and not a choice (the same rule of ADR 0141), which
 *   is what allows accepting a new theme later. If the choice were another, the theme would look the
 *   same: each base is completed with what is missing.
 */
function convertV4(v4: ThemeOverrides): StoredTheme {
  if (isUntouched(v4)) return {};
  const complete =
    PLAIN_SETTINGS.every((key) => v4[key] !== undefined) &&
    THEME_MODES.every((mode) => BASE_COLOR_TOKENS.every((t) => v4[mode]?.[t] !== undefined));
  if (!complete) return { custom: { base: 4, ...v4 } };
  let closest: { base: FactoryThemeNumber; changes: ThemeOverrides } = {
    base: V4_BASES[0],
    changes: changesFrom(v4, V4_BASES[0]),
  };
  for (const base of V4_BASES.slice(1)) {
    const changes = changesFrom(v4, base);
    if (countChanges(changes) < countChanges(closest.changes)) closest = { base, changes };
  }
  // Even if no change is left, it keeps its base: someone had chosen something, and without it it
  // would move to today's factory theme.
  return themeTokensV5Schema.parse({ custom: { base: closest.base, ...closest.changes } });
}

/** The published conversion from version 4 to 5. */
function upgradeV4(previous: unknown): StoredTheme {
  return convertV4(themeTokensV4Schema.parse(previous));
}

/** The schema of each version. Each one has its tolerant reader in `tolerantReaders`. */
const themeVersions = {
  1: themeTokensV1Schema,
  2: themeTokensV2Schema,
  3: themeTokensV3Schema,
  4: themeTokensV4Schema,
  5: themeTokensV5Schema,
} as const;

/** The theme as a saved document with a schema version. */
export const themeDocument = defineDocument({
  kind: "theme",
  versions: themeVersions,
  current: themeTokensV5Schema,
  upgrades: { 1: upgradeV1, 2: upgradeV2, 3: upgradeV3, 4: upgradeV4 },
});

// ---------------------------------------------------------------------------------------------
// Tolerant reading

export interface StoredThemeReading {
  /** What could be read, in the current version. Its base is always one this app knows. */
  theme: StoredTheme;
  /**
   * The tokens that were left out, like `light.primary`: those that are extra or wrong in the
   * document's version and those that the conversion to the current version dropped. Empty if the
   * document was read whole. `*` means nothing could be read.
   */
  ignored: string[];
  /** Why it could not be read as it was. */
  error: unknown;
}

/**
 * Reads the body of a theme of **one** version, with the shape of that version, and delivers it in
 * the current version with the tokens it left out. `null` if it cannot be read even so.
 */
export type TolerantThemeReader = (
  body: Record<string, unknown>,
) => { theme: StoredTheme; ignored: string[] } | null;

const readV1: TolerantThemeReader = (body) => {
  const ignored: string[] = [];
  const kept = keepTokens(body, themeTokensV1Schema.shape, themeColorsV1Schema.shape, ignored);
  // An incomplete theme of version 1: what is missing is the factory one of then, which the
  // conversion removes.
  const completed = {
    ...defaultThemeTokensV1,
    ...kept,
    light: { ...defaultThemeTokensV1.light, ...(isRecord(kept.light) ? kept.light : {}) },
    dark: { ...defaultThemeTokensV1.dark, ...(isRecord(kept.dark) ? kept.dark : {}) },
  };
  const checked = themeTokensV1Schema.safeParse(completed);
  if (!checked.success) return null;
  const { overrides, dropped } = convertV1(checked.data);
  return {
    theme: convertV4(convertV3(convertV2(overrides))),
    ignored: [...ignored, ...dropped],
  };
};

const readV2: TolerantThemeReader = (body) => {
  const ignored: string[] = [];
  const kept = keepTokens(
    body,
    themeTokensV2Schema.shape,
    themeColorOverridesV2Schema.shape,
    ignored,
  );
  const checked = themeTokensV2Schema.safeParse(kept);
  return checked.success ? { theme: convertV4(convertV3(convertV2(checked.data))), ignored } : null;
};

const readV3: TolerantThemeReader = (body) => {
  const ignored: string[] = [];
  const kept = keepTokens(
    body,
    themeTokensV3Schema.shape,
    themeColorOverridesV3Schema.shape,
    ignored,
  );
  const checked = themeTokensV3Schema.safeParse(kept);
  return checked.success ? { theme: convertV4(convertV3(checked.data)), ignored } : null;
};

const readV4: TolerantThemeReader = (body) => {
  const ignored: string[] = [];
  const kept = keepTokens(
    body,
    themeTokensV4Schema.shape,
    themeColorOverridesSchema.shape,
    ignored,
  );
  const checked = themeTokensV4Schema.safeParse(kept);
  return checked.success ? { theme: convertV4(checked.data), ignored } : null;
};

const readV5: TolerantThemeReader = (body) => {
  const { custom, ...rest } = body;
  const ignored = Object.keys(rest);
  if (custom === undefined) return { theme: {}, ignored };
  if (!isRecord(custom)) return { theme: {}, ignored: [...ignored, "custom"] };
  const { base, ...changes } = custom;
  const kept = keepTokens(
    changes,
    themeTokensV4Schema.shape,
    themeColorOverridesSchema.shape,
    ignored,
  );
  const checked = themeTokensV4Schema.safeParse(kept);
  if (!checked.success) return null;
  // A base that is missing, that is wrong or that a newer app saved: the changes are seen over
  // today's factory theme, and a notice is given.
  const known = isFactoryThemeNumber(base);
  if (!known) ignored.push("base");
  return {
    theme: { custom: { base: known ? base : CURRENT_FACTORY_THEME, ...checked.data } },
    ignored,
  };
};

/**
 * One reader per version, with the shape of **that** version. The type requires one for each
 * version of `themeVersions`: adding a version without its reader does not compile.
 */
const tolerantReaders: Record<keyof typeof themeVersions, TolerantThemeReader> = {
  1: readV1,
  2: readV2,
  3: readV3,
  4: readV4,
  5: readV5,
};

/**
 * The tolerant reader of the version a document carries. A version without a reader is not read
 * with the shape of another: it is an error of the app, not of the document, and comes out with its
 * own message.
 */
export function tolerantThemeReader(version: unknown): TolerantThemeReader {
  const readers: Readonly<Record<string, TolerantThemeReader>> = tolerantReaders;
  const key = typeof version === "number" ? String(version) : "";
  const reader = Object.hasOwn(readers, key) ? readers[key] : undefined;
  if (!reader) {
    throw new AppError("internal", `theme: no tolerant reader for version ${String(version)}`, {
      details: { kind: themeDocument.kind, schemaVersion: version },
    });
  }
  return reader;
}

/**
 * Reads a saved theme without one extra or wrong token leaving the rest without a theme: **only
 * that token** is discarded. It serves to display; what is read like this is not saved over again.
 *
 * A theme of an earlier version may bring tokens that the current one no longer admits: the
 * conversion drops them, and here they come out in `ignored` with their name even if the document
 * was valid in its version.
 *
 * A document of a newer version, without a version or that is not an object is not guessed: it
 * comes back empty and the factory theme is seen.
 */
export function readStoredTheme(raw: unknown): StoredThemeReading {
  const nothing = (error: unknown): StoredThemeReading => ({
    theme: {},
    ignored: ["*"],
    error,
  });
  let mismatch: unknown = null;
  try {
    const parsed = themeDocument.parse(raw);
    const { custom } = parsed.value;
    if (parsed.upgradedFrom === null && (!custom || isFactoryThemeNumber(custom.base))) {
      return { theme: parsed.value, ignored: [], error: null };
    }
  } catch (error) {
    if (documentErrorReason(error) !== "schema_mismatch") return nothing(error);
    mismatch = error;
  }
  // What is left is a document of a known version: one that does not fit it, a valid one of an
  // earlier version, of which one has to know what the conversion dropped, or one on a factory theme
  // that this app does not know.
  if (!isRecord(raw)) return nothing(mismatch);
  const { [SCHEMA_VERSION_KEY]: version, ...body } = raw;
  let reader: TolerantThemeReader;
  try {
    reader = tolerantThemeReader(version);
  } catch (error) {
    return nothing(error);
  }
  const read = reader(body);
  if (!read) return nothing(mismatch);
  if (mismatch === null && read.ignored.length === 0) {
    return { theme: read.theme, ignored: [], error: null };
  }
  const error =
    mismatch ??
    new AppError("validation_failed", `theme: this app cannot use some tokens of this document`, {
      details: { kind: themeDocument.kind, schemaVersion: version, tokens: read.ignored },
    });
  return { theme: read.theme, ignored: read.ignored, error };
}

// ---------------------------------------------------------------------------------------------
// Charts

/**
 * What a chart is drawn on: its canvas takes the background and the font of that surface, and with
 * that background it builds the outlines and fills that have to blend with it. A loose chart goes
 * on the page; a widget's, on its cell, which is a card.
 */
export const CHART_SURFACES = {
  page: { background: "background", text: "foreground" },
  card: { background: componentColors.card, text: componentColors.cardForeground },
} as const satisfies Record<string, { background: ThemeColorToken; text: ThemeColorToken }>;
export type ChartSurface = keyof typeof CHART_SURFACES;

/**
 * The theme of a chart in one mode: already resolved values, because the chart library does not read
 * CSS.
 */
export interface ChartTheme {
  categorical: string[];
  sequential: string[];
  diverging: string[];
  /** The colors of what is over and under zero, when a chart says it with color (ADR 0311). */
  trend: { up: string; down: string };
  background: string;
  text: string;
  axis: string;
  axisLabel: string;
  grid: string;
  tooltip: { background: string; text: string; border: string };
  font: { family: string; size: number };
  /**
   * The theme's space unit, in pixels: the margin between the drawing and the edge of the canvas.
   */
  space: number;
}

export function chartTheme(
  tokens: ThemeTokens,
  mode: ThemeMode,
  surface: ChartSurface = "page",
): ChartTheme {
  const colors = tokens[mode];
  const on = CHART_SURFACES[surface];
  return {
    categorical: CHART_CATEGORICAL_TOKENS.map((t) => colors[t]),
    sequential: CHART_SEQUENTIAL_TOKENS.map((t) => colors[t]),
    diverging: CHART_DIVERGING_TOKENS.map((t) => colors[t]),
    trend: { up: colors.trendUp, down: colors.trendDown },
    background: colors[on.background],
    text: colors[on.text],
    axis: colors.chartAxis,
    axisLabel: colors.chartAxisLabel,
    grid: colors.chartGrid,
    tooltip: {
      background: colors.chartTooltip,
      text: colors.chartTooltipForeground,
      border: colors.chartTooltipBorder,
    },
    font: { family: tokens.chartFont, size: tokens.chartFontSize },
    space: tokens.spacingUnit,
  };
}

export const DEFAULT_THEME_NAME = "Default";
