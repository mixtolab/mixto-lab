/**
 * El tema: los valores semánticos que un espacio puede cambiar. La interfaz toma de aquí todos
 * sus colores; ningún componente escribe un color propio. Las escalas que un tema no cambia están
 * en `theme-scales.ts` (ADR 0141).
 *
 * Un tema guardado (versión 5) es **solo lo que cambia** respecto de un tema de fábrica, y dice de
 * cuál (`base`): lo que falta toma el valor de ese, así que un tema incompleto no rompe nada y uno
 * con cambios no se mueve cuando la app trae otro tema de fábrica (ADR 0276). Un tema sin cambios no
 * lleva base y sigue al de hoy. `resolveStoredTheme` los combina.
 *
 * El tema de fábrica de hoy es el del sistema de diseño aprobado el 26-dic-2026 (ADR 0222). Los de
 * antes quedan como fotos fijas: **Tinta** (`factoryThemeV2`, ADR 0146 y 0149) y la **base** del
 * ADR 0198 (`factoryThemeV3`).
 */
import { z } from "zod";
import { defineDocument, documentErrorReason, SCHEMA_VERSION_KEY } from "./documents";
import { AppError } from "./errors";
import { colorPrimitives, componentColors, DENSITIES, type Density } from "./theme-scales";

// Ninguna expresión de este archivo lleva banderas: la copia congelada del esquema no las guarda,
// así que no se usan.

// ---------------------------------------------------------------------------------------------
// Versión 1: el tema entero, sin escalas. Publicada: no cambia.

/**
 * Un color de la versión 1: hexadecimal (#rgb, #rrggbb, #rrggbbaa) u oklch(). Admite números mal
 * formados (`oklch(1..2 0 0)`) y así se publicó: la versión 2 tiene el suyo, `colorSchema`.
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
 * El tema de fábrica con que se publicó la versión 1. Es una **foto fija**, escrita con literales:
 * la conversión a la versión 2 quita lo que sea igual a esto. Si siguiera al de fábrica actual,
 * cambiar un color de fábrica cambiaría lo que da la conversión de un tema ya guardado.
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
// Versión 2: solo diferencias, con las paletas y los colores de gráficos.

/** Paleta categórica: series sin orden entre sí. */
export const CHART_CATEGORICAL_TOKENS = [
  "chart1",
  "chart2",
  "chart3",
  "chart4",
  "chart5",
  "chart6",
] as const;

/** Paleta secuencial: de poco a mucho. */
export const CHART_SEQUENTIAL_TOKENS = [
  "chartSequential1",
  "chartSequential2",
  "chartSequential3",
  "chartSequential4",
  "chartSequential5",
] as const;

/** Paleta divergente: de un extremo al otro pasando por un centro neutro (el 3). */
export const CHART_DIVERGING_TOKENS = [
  "chartDiverging1",
  "chartDiverging2",
  "chartDiverging3",
  "chartDiverging4",
  "chartDiverging5",
] as const;

/** Ejes, grilla y aviso de un gráfico. */
export const CHART_CHROME_TOKENS = [
  "chartAxis",
  "chartAxisLabel",
  "chartGrid",
  "chartTooltip",
  "chartTooltipForeground",
  "chartTooltipBorder",
] as const;

/** Los colores de la versión 2. Publicada: no cambia. */
const V2_COLOR_TOKENS = [
  ...V1_COLOR_TOKENS,
  "shadow",
  ...CHART_SEQUENTIAL_TOKENS,
  ...CHART_DIVERGING_TOKENS,
  ...CHART_CHROME_TOKENS,
] as const;

type V2ColorToken = (typeof V2_COLOR_TOKENS)[number];

/**
 * La variación a favor y en contra. No son un estado: `success` y `danger` dicen que algo anduvo
 * bien o falló, y un tema puede querer el rojo de una falla distinto del de una baja.
 */
export const TREND_TOKENS = ["trendUp", "trendDown"] as const;

/** Los colores de la versión 3. Publicada: no cambia. */
const V3_COLOR_TOKENS = [
  ...V2_COLOR_TOKENS,
  ...TREND_TOKENS,
  /** El carril de una barra de avance: lo que falta para la meta. */
  "chartTrack",
] as const;

type V3ColorToken = (typeof V3_COLOR_TOKENS)[number];

export const THEME_COLOR_TOKENS = [
  ...V3_COLOR_TOKENS,
  /** El borde de un campo: se distingue del fondo con 3:1, más que el filo de una tarjeta. */
  "inputBorder",
  /** El fondo de la barra lateral. */
  "sidebar",
  /** El fondo y el filo de la sección en que se está, dentro de la barra lateral. */
  "sidebarActive",
  "sidebarActiveBorder",
] as const;

export type ThemeColorToken = (typeof THEME_COLOR_TOKENS)[number];
export type ThemeColors = Record<ThemeColorToken, string>;

export const THEME_MODES = ["light", "dark"] as const;
export type ThemeMode = (typeof THEME_MODES)[number];

/** Un número de CSS sin signo ni exponente: `62`, `0.19`, `.5`. Ni `.`, ni `1.`, ni `1..2`. */
const NUMBER = "(?:[0-9]+(?:\\.[0-9]+)?|\\.[0-9]+)";
/** Lo que CSS toma por espacio. Con otro (el de no separar), el navegador descarta el color. */
const SPACE = "[ \\t\\n\\r\\f]";
const OKLCH = `oklch\\(${SPACE}*${NUMBER}%?${SPACE}+${NUMBER}${SPACE}+${NUMBER}(?:${SPACE}*/${SPACE}*${NUMBER}%?)?${SPACE}*\\)`;

/**
 * Un color: hexadecimal (#rgb, #rrggbb, #rrggbbaa) u oklch() con números bien formados. Es el de
 * la versión 2 y el que usa la hoja; todo lo que admite lo admitía también la versión 1.
 */
export const colorSchema = z
  .string()
  .regex(
    new RegExp(`^(?:#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|${OKLCH})$`),
    "must be a hex color or oklch() with well-formed numbers",
  );

/** Los colores que un tema de la versión 2 puede cambiar. Publicada: no cambia. */
const themeColorOverridesV2Schema = z
  .object(colorShape(V2_COLOR_TOKENS, colorSchema.optional()))
  .strict();

/** Los colores que un tema de la versión 3 puede cambiar. Publicada: no cambia. */
const themeColorOverridesV3Schema = z
  .object(colorShape(V3_COLOR_TOKENS, colorSchema.optional()))
  .strict();

const themeColorOverridesSchema = z
  .object(colorShape(THEME_COLOR_TOKENS, colorSchema.optional()))
  .strict();

/** Cualquier carácter que no es ASCII, unidad por unidad: sin banderas no hay `\p{L}`. */
const NON_ASCII = "\\u0080-\\uFFFF";
/** Una palabra de CSS: empieza con letra, `_` o no ASCII, con un guion inicial opcional. */
const FONT_WORD = `-?[A-Za-z_${NON_ASCII}][A-Za-z0-9_${NON_ASCII}-]*`;
/** Lo que va dentro de las comillas: nunca una comilla, de ningún tipo, ni una barra invertida. */
const FONT_QUOTED = `[A-Za-z0-9 _.,${NON_ASCII}-]+`;
/**
 * Palabras clave de CSS que, escritas sin comillas como una familia entera, no son una letra: el
 * navegador las lee como palabra clave y no aplica ninguna familia.
 */
const FONT_KEYWORDS = ["inherit", "initial", "unset", "revert", "revert-layer", "default"];
/** Una palabra sin distinguir mayúsculas, escrita letra por letra porque no hay banderas. */
const anyCase = (word: string) =>
  word.replace(/[a-z]/g, (letter) => `[${letter}${letter.toUpperCase()}]`);
/**
 * Lo que sigue no es una palabra clave sola: después de ella viene otra familia o el final. Así
 * `inherited`, `revert-layers` y `Default Sans` pasan, y `revert` no tapa a `revert-layer`.
 */
const NOT_A_KEYWORD = `(?!(?:${FONT_KEYWORDS.map(anyCase).join("|")}) *(?:,|$))`;
const FONT_BARE = `${NOT_A_KEYWORD}${FONT_WORD}(?: +${FONT_WORD})*`;
const FONT_FAMILY = `(?:"${FONT_QUOTED}"|'${FONT_QUOTED}'|${FONT_BARE})`;

/**
 * Una lista de familias tipográficas: familias separadas por comas, cada una entera entre
 * comillas de un solo tipo o escrita como palabras sueltas que no sean una palabra clave de CSS.
 *
 * Es la **única** regla de letras: la hoja (`theme-css.ts` de la app) escribe una letra solo si
 * pasa este esquema, así que el tema no guarda una letra que la hoja descarte. Se lee como la lee
 * el navegador, familia por familia: una comilla que abre y no cierra se comería el resto de la
 * hoja, y esta expresión no la deja pasar ni cuando las de un tipo van dentro de las del otro.
 */
export const fontSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(
    new RegExp(`^ *${FONT_FAMILY} *(?:, *${FONT_FAMILY} *)*$`),
    "must be a list of font families",
  );

/** La versión 2. Publicada: no cambia. */
export const themeTokensV2Schema = z
  .object({
    light: themeColorOverridesV2Schema.optional(),
    dark: themeColorOverridesV2Schema.optional(),
    /** Radio base en píxeles. */
    radius: z.number().min(0).max(32).optional(),
    /** Unidad de la escala de espaciado, en píxeles. */
    spacingUnit: z.number().min(3).max(6).optional(),
    density: z.enum(DENSITIES).optional(),
    fontSans: fontSchema.optional(),
    fontMono: fontSchema.optional(),
    fontHeading: fontSchema.optional(),
    chartFont: fontSchema.optional(),
    /** Tamaño del texto de un gráfico, en píxeles. */
    chartFontSize: z.number().min(8).max(24).optional(),
  })
  .strict();

/** Lo que guardaba la versión 2: lo que cambiaba respecto de Tinta. */
export type ThemeOverridesV2 = z.infer<typeof themeTokensV2Schema>;

/** La versión 3: la 2 con la variación y el carril. Publicada: no cambia. */
export const themeTokensV3Schema = z
  .object({
    light: themeColorOverridesV3Schema.optional(),
    dark: themeColorOverridesV3Schema.optional(),
    /** Radio base en píxeles. */
    radius: z.number().min(0).max(32).optional(),
    /** Unidad de la escala de espaciado, en píxeles. */
    spacingUnit: z.number().min(3).max(6).optional(),
    density: z.enum(DENSITIES).optional(),
    fontSans: fontSchema.optional(),
    fontMono: fontSchema.optional(),
    fontHeading: fontSchema.optional(),
    chartFont: fontSchema.optional(),
    /** Tamaño del texto de un gráfico, en píxeles. */
    chartFontSize: z.number().min(8).max(24).optional(),
  })
  .strict();

/** Lo que guardaba la versión 3: lo que cambiaba respecto de la base del ADR 0198. */
export type ThemeOverridesV3 = z.infer<typeof themeTokensV3Schema>;

/**
 * La versión 4: la 3 con el borde de los campos y la barra lateral. Su tema de fábrica es el del
 * ADR 0222. Publicada: no cambia.
 */
export const themeTokensV4Schema = themeTokensV3Schema
  .extend({
    light: themeColorOverridesSchema.optional(),
    dark: themeColorOverridesSchema.optional(),
  })
  .strict();

/** Los cambios de un tema: solo lo que difiere del tema de fábrica sobre el que se hizo. */
export type ThemeOverrides = z.infer<typeof themeTokensV4Schema>;

/**
 * La versión 5: los cambios van dentro de `custom`, junto con el número del tema de fábrica sobre el
 * que se hicieron (`base`). Así no se puede guardar un cambio sin decir su base. Sin `custom`, nadie
 * eligió nada y el tema sigue al de fábrica de hoy.
 *
 * El esquema no dice qué bases existen: agregar un tema de fábrica no cambia la forma del documento.
 * Lo comprueba quien lo lee (`isFactoryThemeNumber`).
 */
export const themeTokensV5Schema = z
  .object({
    custom: themeTokensV4Schema
      .extend({ base: z.number().int().min(1).max(1_000_000) })
      .strict()
      .optional(),
  })
  .strict();

/** Lo que se guarda en la base. */
export type StoredTheme = z.infer<typeof themeTokensV5Schema>;

/** El tema completo, ya combinado con el de fábrica. */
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

/** Todo lo que no es color. */
export type ThemeSetting = Exclude<keyof ThemeTokens, ThemeMode>;

/**
 * Colores que, si el tema no los cambia, siguen a otro color del mismo modo: el aviso de un gráfico
 * y el resto de la interfaz cambian juntos.
 *
 * La grilla, el eje y sus rótulos seguían a otro hasta la versión 2. En la base nueva tienen valor
 * propio (grilla, eje y tinta 3 no coinciden con el velo, el filo ni la tinta 2), así que ya no
 * siguen a nadie: quien cambia `border` no mueve el eje del gráfico.
 */
export const COLOR_FOLLOWS = {
  chartTooltip: "surface",
  chartTooltipForeground: "surfaceForeground",
  chartTooltipBorder: "border",
} as const satisfies Partial<Record<(typeof CHART_CHROME_TOKENS)[number], ThemeColorToken>>;

/** A quién seguía cada color en la versión 2. Publicada: no cambia. */
const COLOR_FOLLOWS_V2 = {
  chartAxis: "border",
  chartAxisLabel: "mutedForeground",
  chartGrid: "muted",
  chartTooltip: "surface",
  chartTooltipForeground: "surfaceForeground",
  chartTooltipBorder: "border",
} as const satisfies Record<(typeof CHART_CHROME_TOKENS)[number], V2ColorToken>;

/** Letras que, si el tema no las cambia, siguen a la del texto. */
export const FONT_FOLLOWS = { fontHeading: "fontSans", chartFont: "fontSans" } as const;

type BaseColorToken = Exclude<ThemeColorToken, keyof typeof COLOR_FOLLOWS>;

const isFollower = (token: ThemeColorToken): token is keyof typeof COLOR_FOLLOWS =>
  Object.hasOwn(COLOR_FOLLOWS, token);

const { neutral, indigo, red, teal, orange, pink, amber, green, shade } = colorPrimitives;

/**
 * Los colores del tema de fábrica 4 que no siguen a otro, tomados de la escala cruda (ADR 0222). El contenido
 * y las tarjetas van en blanco; `muted` es el neutro cálido de lo hundido, `accent` el velo de lo
 * que está bajo el cursor o elegido y `sidebar` el de la barra lateral, donde lo elegido es una
 * pieza blanca (en oscuro, la de una tarjeta) con su filo.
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
  // El radio de un control; la hoja lleva 1,5 veces y una marca de dato, la mitad.
  radius: 6,
  // El espacio va en múltiplos de 4.
  spacingUnit: 4,
  density: "comfortable",
  // Geist y Geist Mono, servidas desde la app (ADR 0222). El nombre es el que les pone Next.
  fontSans: "Geist, system-ui, -apple-system, Segoe UI, sans-serif",
  fontMono: "GeistMono, ui-monospace, monospace",
  chartFontSize: 12,
} as const satisfies Omit<ThemeTokens, ThemeMode | keyof typeof FONT_FOLLOWS>;

// ---------------------------------------------------------------------------------------------
// Conversión 1 → 2

/** Lo de `values` que no es igual a lo mismo en `base`. */
function differences<T extends Record<string, unknown>>(values: T, base: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(values).filter(([key, value]) => value !== base[key]),
  ) as Partial<T>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

type Shape = Record<string, z.ZodType>;

/** De `body`, las claves que `shape` conoce y cuyo valor es válido. Anota las demás. */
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
 * De un tema, los tokens que la forma de una versión admite: los ajustes de `settingShape` y los
 * colores de `colorShapeOfVersion` en cada modo. Los demás se anotan con su nombre, como
 * `fontSans` o `light.primary`.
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
 * La versión 1 guardaba el tema entero. La 2 guarda solo lo que difiere del tema de fábrica de la
 * versión 1; lo igual vuelve a seguir al de fábrica.
 *
 * La 2 es más estricta que la 1 con las letras y con `oklch()`. Un token de la 1 que la 2 no
 * admite **se suelta** y se devuelve su nombre en `dropped`: el resto del tema se conserva y ese
 * token vuelve al de fábrica. Se filtra contra la forma de la 2, token por token, así que la
 * conversión no puede dar un documento que la 2 rechace.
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
  // Un modo sin cambios no se guarda.
  for (const mode of THEME_MODES) {
    const colors = kept[mode];
    if (isRecord(colors) && Object.keys(colors).length === 0) delete kept[mode];
  }
  return { overrides: themeTokensV2Schema.parse(kept), dropped };
}

/** La conversión publicada de la versión 1 a la 2. Lo que suelta lo nombra `readStoredTheme`. */
function upgradeV1(previous: unknown): ThemeOverridesV2 {
  return convertV1(themeTokensV1Schema.parse(previous)).overrides;
}

// ---------------------------------------------------------------------------------------------
// Conversión 2 → 3

type BaseColorTokenV2 = Exclude<V2ColorToken, keyof typeof COLOR_FOLLOWS_V2>;

/**
 * El tema de fábrica con que se publicó la versión 2: Tinta (ADR 0146 y 0149). Es una **foto
 * fija**, escrita con literales, igual que `defaultThemeTokensV1`: un tema de la versión 2 guardaba
 * solo lo que difería de esto, y para saber cómo se veía hay que completarlo con esto, no con el
 * tema de fábrica de hoy. La lista de sus valores es `packages/core/fixtures/theme/tinta-values.md`.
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

/** Los ajustes que no son color ni letra que sigue a otra. */
const PLAIN_SETTINGS = [
  "radius",
  "spacingUnit",
  "density",
  "fontSans",
  "fontMono",
  "chartFontSize",
] as const;

/** Los colores de un modo como se veían con la versión 2: lo guardado sobre Tinta. */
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
 * La versión 2 guardaba lo que difería de Tinta; la 3, lo que difiere de la base nueva.
 *
 * - Un tema **sin ningún cambio** sigue sin cambios: nadie lo eligió, y pasa a la base nueva.
 * - Un tema **con algún cambio** conserva el aspecto que tenía, entero: se completa con Tinta y se
 *   guarda **todo**, también lo que hoy coincide con la base nueva. Si solo se copiaran sus
 *   cambios, quedaría una mezcla de la base nueva con colores pensados para Tinta que nadie eligió.
 *
 * El resultado no depende del tema de fábrica de hoy: si mañana cambia un valor de fábrica, un tema
 * convertido sigue viéndose igual, y lo que entrega esta conversión para un documento dado no
 * cambia (su ejemplo en `fixtures/theme` queda fijo).
 *
 * Lo que la versión 2 no tenía se llena con lo que entonces hacía ese trabajo: la variación usaba
 * `success` y `danger`, y el carril, el atenuado.
 */
function convertV2(v2: ThemeOverridesV2): ThemeOverridesV3 {
  // Sin cambios: ni un ajuste ni un color en ningún modo. Un modo vacío no es un cambio.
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
    // Lo que en la 3 sigue a otro se guarda solo si el tema lo había cambiado: si no, sigue al
    // mismo color que antes, que ya queda con su valor de entonces.
    for (const follower of Object.keys(COLOR_FOLLOWS) as (keyof typeof COLOR_FOLLOWS)[]) {
      if (own[follower] === undefined) delete before[follower];
    }
    converted[mode] = before;
  }
  Object.assign(
    converted,
    Object.fromEntries(PLAIN_SETTINGS.map((key) => [key, v2[key] ?? factoryThemeV2[key]])),
  );
  // Las letras que siguen a la del texto se guardan solo si el tema las había elegido.
  if (v2.fontHeading !== undefined) converted.fontHeading = v2.fontHeading;
  if (v2.chartFont !== undefined) converted.chartFont = v2.chartFont;
  return themeTokensV3Schema.parse(converted);
}

/** La conversión publicada de la versión 2 a la 3. */
function upgradeV2(previous: unknown): ThemeOverridesV3 {
  return convertV2(themeTokensV2Schema.parse(previous));
}

// ---------------------------------------------------------------------------------------------
// Conversión 3 → 4

type BaseColorTokenV3 = Exclude<V3ColorToken, keyof typeof COLOR_FOLLOWS>;

/**
 * El tema de fábrica con que se publicó la versión 3: la base del ADR 0198 y 0214. **Foto fija**,
 * escrita con literales, como `factoryThemeV2`.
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

/** Los colores de un modo como se veían con la versión 3: lo guardado sobre su tema de fábrica. */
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
 * La versión 3 guardaba lo que difería de la base; la 4, lo que difiere del tema del ADR 0222. La
 * regla es la del ADR 0213: sin ningún cambio, el tema pasa al de fábrica de hoy; con algún cambio,
 * conserva el aspecto que tenía y se guarda **todo**. Lo que la versión 3 no tenía toma lo que
 * entonces hacía ese trabajo: el borde de un campo, el filo; la barra lateral, la hoja; y la
 * sección elegida de la barra, el acento, sin filo propio.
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

/** La conversión publicada de la versión 3 a la 4. */
function upgradeV3(previous: unknown): ThemeOverrides {
  return convertV3(themeTokensV3Schema.parse(previous));
}

// ---------------------------------------------------------------------------------------------
// Los temas de fábrica publicados y cómo se combinan con lo guardado

/** Un tema de fábrica: un valor para todo lo que no sigue a otro. */
export interface FactoryTheme extends Omit<ThemeTokens, ThemeMode | keyof typeof FONT_FOLLOWS> {
  light: Record<BaseColorToken, string>;
  dark: Record<BaseColorToken, string>;
}

/** Los colores de la base del ADR 0198 con lo que la versión 4 agregó, como lo hacía entonces. */
function withV4Colors(colors: Record<BaseColorTokenV3, string>): Record<BaseColorToken, string> {
  return {
    ...colors,
    inputBorder: colors.border,
    sidebar: colors.surface,
    sidebarActive: colors.accent,
    sidebarActiveBorder: colors.accent,
  };
}

/** Los colores de Tinta con lo que las versiones 3 y 4 agregaron, como lo hacía entonces. */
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
 * Los temas de fábrica publicados, por su número. Un tema guardado con cambios nombra uno en `base`
 * y se dibuja sobre ese hasta que alguien acepta otro (ADR 0276).
 *
 * El número es del tema de fábrica, no de la versión del documento: calzan hasta el 4 porque antes
 * cada tema nuevo venía con una versión. El 1 no está porque ningún tema se quedó sobre él: la
 * conversión de la versión 1 los pasaba a Tinta (ADR 0149).
 *
 * **Uno publicado no cambia nunca.** Para cambiar cualquier valor de fábrica se agrega un número,
 * se deja el anterior escrito con literales y se sube `CURRENT_FACTORY_THEME`. Lo hace cumplir
 * `theme-factory.test.ts`, que los compara con sus copias congeladas de `packages/core/factory-themes`.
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

/** El tema de fábrica de hoy: el que ve un espacio que no cambió nada. */
export const CURRENT_FACTORY_THEME = 4 satisfies FactoryThemeNumber;

/** Si esta app conoce ese tema de fábrica. Uno que no conoce lo guardó una app más nueva. */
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
  // En una segunda vuelta: los que siguen a otro necesitan que ese ya esté.
  for (const token of THEME_COLOR_TOKENS) {
    if (isFollower(token)) colors[token] = own[token] ?? colors[COLOR_FOLLOWS[token]];
  }
  return colors;
}

/** Combina unos cambios con el tema de fábrica sobre el que se hicieron; sin decirlo, el de hoy. */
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

/** El tema de fábrica de hoy, completo. */
export const factoryTheme: ThemeTokens = resolveTheme();

/** Si unos cambios no cambian nada: ni un ajuste ni un color. Un modo vacío no es un cambio. */
function isUntouched({ light, dark, ...settings }: ThemeOverrides): boolean {
  return (
    Object.keys(settings).length === 0 &&
    Object.keys(light ?? {}).length === 0 &&
    Object.keys(dark ?? {}).length === 0
  );
}

/** Lo que se guarda para unos cambios hechos sobre un tema de fábrica; sin decirlo, el de hoy. */
export function customTheme(
  overrides: ThemeOverrides,
  base: FactoryThemeNumber = CURRENT_FACTORY_THEME,
): StoredTheme {
  return isUntouched(overrides) ? {} : { custom: { base, ...overrides } };
}

/** El tema completo que corresponde a uno guardado: sus cambios sobre su propio tema de fábrica. */
export function resolveStoredTheme(stored: StoredTheme): ThemeTokens {
  if (!stored.custom) return factoryTheme;
  const { base, ...overrides } = stored.custom;
  if (!isFactoryThemeNumber(base)) {
    // `readStoredTheme` no entrega una base así: llegar aquí es un error de quien llama.
    throw new AppError("internal", `theme: unknown factory theme ${base}`, { details: { base } });
  }
  return resolveTheme(overrides, base);
}

/**
 * El mismo tema sobre el tema de fábrica de hoy, con sus cambios intactos, o `null` si no hay nada
 * que aceptar: no tiene cambios, ya está sobre el de hoy o se vería igual.
 */
export function onCurrentFactoryTheme(stored: StoredTheme): StoredTheme | null {
  if (!stored.custom || stored.custom.base === CURRENT_FACTORY_THEME) return null;
  const next: StoredTheme = { custom: { ...stored.custom, base: CURRENT_FACTORY_THEME } };
  const same =
    JSON.stringify(resolveStoredTheme(next)) === JSON.stringify(resolveStoredTheme(stored));
  return same ? null : next;
}

// ---------------------------------------------------------------------------------------------
// Conversión 4 → 5

const BASE_COLOR_TOKENS = THEME_COLOR_TOKENS.filter((token) => !isFollower(token));

/** Los temas de fábrica sobre los que pudo hacerse un tema de la versión 4, del más nuevo al más viejo. */
const V4_BASES = [4, 3, 2] as const satisfies readonly FactoryThemeNumber[];

/** Lo que un tema entero de la versión 4 cambia respecto de un tema de fábrica. */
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
 * La versión 4 no decía sobre qué tema de fábrica se hizo cada tema. La 5 lo dice, y **se ve igual**
 * en todos los casos: solo cambia qué se guarda.
 *
 * - Sin ningún cambio: sigue sin cambios.
 * - Con algunos cambios: se hicieron sobre el tema de fábrica de la versión 4, el del ADR 0222.
 * - Entero: lo escribieron las conversiones anteriores, que guardaban todo para no depender del tema
 *   de fábrica del día. Con la base escrita ya no hace falta. Se busca de qué tema de fábrica salió,
 *   el que deja menos cambios, y queda lo que difiere de él. Lo igual vuelve a ser de fábrica y no
 *   una elección (la misma regla del ADR 0141), que es lo que permite aceptar después un tema nuevo.
 *   Si la elección fuera otra, el tema se vería igual: cada base se completa con lo que falta.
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
  // Aunque no quede ningún cambio, conserva su base: alguien había elegido algo, y sin ella pasaría
  // al tema de fábrica de hoy.
  return themeTokensV5Schema.parse({ custom: { base: closest.base, ...closest.changes } });
}

/** La conversión publicada de la versión 4 a la 5. */
function upgradeV4(previous: unknown): StoredTheme {
  return convertV4(themeTokensV4Schema.parse(previous));
}

/** El esquema de cada versión. Cada una tiene su lector tolerante en `tolerantReaders`. */
const themeVersions = {
  1: themeTokensV1Schema,
  2: themeTokensV2Schema,
  3: themeTokensV3Schema,
  4: themeTokensV4Schema,
  5: themeTokensV5Schema,
} as const;

/** El tema como documento guardado con versión de esquema. */
export const themeDocument = defineDocument({
  kind: "theme",
  versions: themeVersions,
  current: themeTokensV5Schema,
  upgrades: { 1: upgradeV1, 2: upgradeV2, 3: upgradeV3, 4: upgradeV4 },
});

// ---------------------------------------------------------------------------------------------
// Lectura tolerante

export interface StoredThemeReading {
  /** Lo que se pudo leer, en la versión actual. Su base es siempre una que esta app conoce. */
  theme: StoredTheme;
  /**
   * Los tokens que se dejaron fuera, como `light.primary`: los que sobran o están mal en la
   * versión del documento y los que la conversión a la versión actual soltó. Vacío si el
   * documento se leyó entero. `*` quiere decir que no se pudo leer nada.
   */
  ignored: string[];
  /** Por qué no se pudo leer tal como estaba. */
  error: unknown;
}

/**
 * Lee el cuerpo de un tema de **una** versión, con la forma de esa versión, y lo entrega en la
 * versión actual con los tokens que dejó fuera. `null` si ni así se puede leer.
 */
export type TolerantThemeReader = (
  body: Record<string, unknown>,
) => { theme: StoredTheme; ignored: string[] } | null;

const readV1: TolerantThemeReader = (body) => {
  const ignored: string[] = [];
  const kept = keepTokens(body, themeTokensV1Schema.shape, themeColorsV1Schema.shape, ignored);
  // Un tema incompleto de la versión 1: lo que falta es lo de fábrica de entonces, que la
  // conversión quita.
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
  // Una base que falta, que está mal o que guardó una app más nueva: los cambios se ven sobre el
  // tema de fábrica de hoy, y se avisa.
  const known = isFactoryThemeNumber(base);
  if (!known) ignored.push("base");
  return {
    theme: { custom: { base: known ? base : CURRENT_FACTORY_THEME, ...checked.data } },
    ignored,
  };
};

/**
 * Un lector por versión, con la forma de **esa** versión. El tipo exige uno por cada versión de
 * `themeVersions`: agregar una versión sin su lector no compila.
 */
const tolerantReaders: Record<keyof typeof themeVersions, TolerantThemeReader> = {
  1: readV1,
  2: readV2,
  3: readV3,
  4: readV4,
  5: readV5,
};

/**
 * El lector tolerante de la versión que trae un documento. Una versión sin lector no se lee con
 * la forma de otra: es un error de la app, no del documento, y sale con su propio mensaje.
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
 * Lee un tema guardado sin que un token que sobra o que está mal deje sin tema al resto: se
 * descarta **solo ese token**. Sirve para mostrar; lo leído así no se vuelve a guardar encima.
 *
 * Un tema de una versión anterior puede traer tokens que la actual ya no admite: la conversión
 * los suelta, y aquí salen en `ignored` con su nombre aunque el documento fuera válido en su
 * versión.
 *
 * Un documento de una versión más nueva, sin versión o que no es un objeto no se adivina: vuelve
 * vacío y se ve el tema de fábrica.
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
  // Queda un documento de una versión conocida: uno que no calza con ella, uno válido de una versión
  // anterior, del que hay que saber qué soltó la conversión, o uno sobre un tema de fábrica que esta
  // app no conoce.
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
// Gráficos

/**
 * Sobre qué se dibuja un gráfico: su lienzo toma el fondo y la letra de esa superficie, y con ese
 * fondo arma los contornos y los rellenos que tienen que fundirse con él. Un gráfico suelto va
 * sobre la página; el de un widget, sobre su celda, que es una tarjeta.
 */
export const CHART_SURFACES = {
  page: { background: "background", text: "foreground" },
  card: { background: componentColors.card, text: componentColors.cardForeground },
} as const satisfies Record<string, { background: ThemeColorToken; text: ThemeColorToken }>;
export type ChartSurface = keyof typeof CHART_SURFACES;

/** El tema de un gráfico en un modo: valores ya resueltos, que la librería de gráficos no lee CSS. */
export interface ChartTheme {
  categorical: string[];
  sequential: string[];
  diverging: string[];
  background: string;
  text: string;
  axis: string;
  axisLabel: string;
  grid: string;
  tooltip: { background: string; text: string; border: string };
  font: { family: string; size: number };
  /** La unidad de espacio del tema, en píxeles: el margen entre el dibujo y el borde del lienzo. */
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
