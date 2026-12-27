/**
 * El catálogo de tokens como datos (ADR 0141). No tiene una lista propia: recorre el tema ya
 * resuelto, las escalas de `@mixto/core` y las mismas declaraciones que se compilan a CSS. Una
 * prueba (`components/catalog/token-catalog.test.tsx`) saca los tokens del esquema y de las
 * escalas, por su lado, y exige que cada uno aparezca en los dos modos.
 */
import {
  CHART_CATEGORICAL_TOKENS,
  CHART_CHROME_TOKENS,
  CHART_DIVERGING_TOKENS,
  CHART_SEQUENTIAL_TOKENS,
  COLOR_FOLLOWS,
  colorPrimitives,
  componentColors,
  componentSizes,
  DENSITIES,
  sizePrimitives,
  THEME_COLOR_TOKENS,
  type ThemeColorToken,
  type ThemeMode,
  type ThemeTokens,
  weightPrimitives,
} from "@mixto/core";
import {
  colorDeclarations,
  type Declaration,
  reducedMotionDeclarations,
  STATIC_SCALES,
  sharedDeclarations,
} from "./theme-css";

export interface CatalogEntry {
  token: string;
  /** La variable CSS, si el token sale como una. */
  variable: string | null;
  value: string;
  /** Un color que se muestra como muestra; es el dato del tema, no uno escrito aquí. */
  swatch?: string;
  /** El token al que sigue si el tema no lo cambia. */
  follows?: string;
}

export const CATALOG_GROUPS = [
  "interfaceColors",
  "chartCategorical",
  "chartSequential",
  "chartDiverging",
  "chartChrome",
  "componentColors",
  "settings",
  "typography",
  "spacing",
  "radii",
  "shadows",
  "borders",
  "strokes",
  "motion",
  "reducedMotion",
  "breakpoints",
  "layout",
  "chartMeasures",
  "layers",
  "componentSizes",
  "density",
  "primitives",
] as const;
export type CatalogGroupId = (typeof CATALOG_GROUPS)[number];

export interface CatalogGroup {
  id: CatalogGroupId;
  entries: CatalogEntry[];
}

const plain = (token: string, value: string | number): CatalogEntry => ({
  token,
  variable: null,
  value: String(value),
});

const declared = (d: Declaration): CatalogEntry => ({
  token: d.token,
  variable: d.name,
  value: d.value,
});

/** El catálogo de un modo. */
export function tokenCatalog(tokens: ThemeTokens, mode: ThemeMode): CatalogGroup[] {
  const colors = new Map(colorDeclarations(tokens, mode).map((d) => [d.token, d]));
  const follows = new Map<string, string>(Object.entries(COLOR_FOLLOWS));
  const colorEntry = (token: ThemeColorToken): CatalogEntry[] => {
    const d = colors.get(`color.${token}`);
    if (!d) return [];
    const followed = follows.get(token);
    return [
      {
        ...declared(d),
        swatch: d.value,
        ...(followed ? { follows: `color.${followed}` } : {}),
      },
    ];
  };
  const chartGroups = [
    CHART_CATEGORICAL_TOKENS,
    CHART_SEQUENTIAL_TOKENS,
    CHART_DIVERGING_TOKENS,
    CHART_CHROME_TOKENS,
  ] as const;
  const inChart = new Set<string>(chartGroups.flat());

  const shared = sharedDeclarations(tokens);
  const byKind = (...kinds: string[]) =>
    shared.filter((d) => kinds.includes(d.token.split(".")[0] ?? "")).map(declared);
  const componentColorMap = new Map<string, ThemeColorToken>(Object.entries(componentColors));

  const settings = Object.entries(tokens)
    .filter(([key]) => key !== "light" && key !== "dark")
    .map(([key, value]): CatalogEntry => {
      const d = shared.find((s) => s.token === `setting.${key}`);
      return { token: `setting.${key}`, variable: d?.name ?? null, value: String(value) };
    });

  const primitives: CatalogEntry[] = [
    ...Object.entries(colorPrimitives).flatMap(([family, steps]) =>
      Object.entries(steps).map(([step, value]) => ({
        ...plain(`primitive.color.${family}.${step}`, value),
        swatch: String(value),
      })),
    ),
    ...Object.entries(sizePrimitives).map(([step, v]) => plain(`primitive.size.${step}`, `${v}px`)),
    ...Object.entries(weightPrimitives).map(([step, v]) => plain(`primitive.weight.${step}`, v)),
  ];

  const groups: Record<CatalogGroupId, CatalogEntry[]> = {
    interfaceColors: THEME_COLOR_TOKENS.filter((t) => !inChart.has(t)).flatMap(colorEntry),
    chartCategorical: CHART_CATEGORICAL_TOKENS.flatMap(colorEntry),
    chartSequential: CHART_SEQUENTIAL_TOKENS.flatMap(colorEntry),
    chartDiverging: CHART_DIVERGING_TOKENS.flatMap(colorEntry),
    chartChrome: CHART_CHROME_TOKENS.flatMap(colorEntry),
    componentColors: shared
      .filter((d) => d.token.startsWith("componentColor."))
      .map((d) => {
        const followed = componentColorMap.get(d.token.slice("componentColor.".length));
        return {
          ...declared(d),
          ...(followed ? { swatch: tokens[mode][followed], follows: `color.${followed}` } : {}),
        };
      }),
    settings,
    typography: byKind("text", "weight", "numeric"),
    spacing: STATIC_SCALES.spacingSteps.map((step) =>
      plain(`spacing.${step}`, `${step * tokens.spacingUnit}px`),
    ),
    radii: byKind("radius"),
    shadows: byKind("shadow"),
    borders: byKind("border"),
    strokes: byKind("stroke"),
    motion: byKind("duration", "easing"),
    reducedMotion: reducedMotionDeclarations().map((d) => ({
      ...declared(d),
      token: `reducedMotion.${d.token}`,
    })),
    breakpoints: Object.entries(STATIC_SCALES.breakpoint).map(([name, width]) =>
      plain(`breakpoint.${name}`, `${width}px`),
    ),
    layout: [
      ...byKind("layout"),
      ...Object.entries(STATIC_SCALES.cellBreakpoint).map(([name, width]) =>
        plain(`cellBreakpoint.${name}`, `${width}px`),
      ),
    ],
    chartMeasures: byKind("chart"),
    layers: byKind("layer"),
    componentSizes: byKind("component"),
    density: Object.entries(componentSizes).flatMap(([name, byDensity]) =>
      DENSITIES.map((density) => plain(`density.${density}.${name}`, `${byDensity[density]}px`)),
    ),
    primitives,
  };
  return CATALOG_GROUPS.map((id) => ({ id, entries: groups[id] }));
}
