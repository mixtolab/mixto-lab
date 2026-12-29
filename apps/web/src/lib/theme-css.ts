/**
 * Compiles an already resolved theme into CSS variables. The interface only uses these variables
 * (see `app/globals.css`), so changing the theme in the database changes the interface without
 * recompiling. The declaration lists here are also the source of the token catalog.
 *
 * The text that comes out of here goes inside a <style> tag. The values already come validated by
 * the theme schema, but they are checked again one by one: a value that does not fit is replaced by
 * that of the factory theme, and nothing that could close the tag reaches the page.
 */
import {
  borderScale,
  breakpointScale,
  cellBreakpointScale,
  chartScale,
  colorSchema,
  componentColors,
  componentSizes,
  DENSITIES,
  type Density,
  durationScale,
  easingScale,
  factoryTheme,
  fontSchema,
  fontWeightScale,
  layerScale,
  layoutScale,
  mixedColors,
  NUMERIC_VARIANT,
  RADIUS_PANEL,
  RADIUS_PILL,
  radiusScale,
  shadowScale,
  spacingSteps,
  strokeScale,
  THEME_COLOR_TOKENS,
  type ThemeColorToken,
  type ThemeMode,
  type ThemeTokens,
  textScale,
} from "@mixto/core";

export { isMode, MODE_COOKIE, MODES, type Mode } from "./mode";

/** `surfaceForeground` → `surface-foreground`, `chart6` → `chart-6`. */
export function kebab(name: string): string {
  return name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`).replace(/(\d+)$/, "-$1");
}

/** Name of the CSS variable of a theme color: `surfaceForeground` → `--mx-surface-foreground`. */
export function cssVar(token: ThemeColorToken): string {
  return `--mx-${kebab(token)}`;
}

/**
 * The font rule is that of the theme schema (core's `fontSchema`), without a copy here: what the
 * theme saves is what the sheet writes. A quote that opens and does not close would eat the rest of
 * the sheet; the schema does not let it through.
 */
function safeFont(value: string, fallback: string): string {
  return fontSchema.safeParse(value).success ? value : fallback;
}

function safeNumber(value: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(value) ? Math.min(Math.max(value, min), max) : fallback;
}

/** Pixels to `rem`, so measures follow the browser's font size. */
export const rem = (pixels: number): string => `${Number((pixels / 16).toFixed(4))}rem`;

/** A declaration of the sheet: the token that originates it and its variable. */
export interface Declaration {
  /** Token identifier, stable: `color.surface`, `text.body`, `component.tableRowHeight`. */
  token: string;
  name: string;
  value: string;
}

const declare = (token: string, name: string, value: string): Declaration => ({
  token,
  name: `--mx-${name}`,
  value,
});

function entries<K extends string, V>(record: Readonly<Record<K, V>>): [K, V][] {
  return Object.entries(record) as [K, V][];
}

/** The colors of a mode. */
export function colorDeclarations(tokens: ThemeTokens, mode: ThemeMode): Declaration[] {
  return THEME_COLOR_TOKENS.map((token) => {
    const value = tokens[mode][token];
    const safe = colorSchema.safeParse(value).success ? value : factoryTheme[mode][token];
    return { token: `color.${token}`, name: cssVar(token), value: safe };
  });
}

/** The component measures with a density. */
export function componentSizeDeclarations(density: Density): Declaration[] {
  const chosen = DENSITIES.includes(density) ? density : factoryTheme.density;
  return entries(componentSizes).map(([name, byDensity]) =>
    declare(`component.${name}`, kebab(name), rem(byDensity[chosen])),
  );
}

/** Everything that does not change between light and dark. */
export function sharedDeclarations(tokens: ThemeTokens): Declaration[] {
  const factory = factoryTheme;
  const radius = safeNumber(tokens.radius, 0, 32, factory.radius);
  const fontSans = safeFont(tokens.fontSans, factory.fontSans);
  return [
    ...entries(radiusScale).map(([name, times]) =>
      declare(
        `radius.${name}`,
        name === "base" ? "radius" : `radius-${name}`,
        `${radius * times}px`,
      ),
    ),
    declare("radius.pill", "radius-pill", `${RADIUS_PILL}px`),
    declare("radius.panel", "radius-panel", `${RADIUS_PANEL}px`),
    declare(
      "setting.spacingUnit",
      "space-unit",
      rem(safeNumber(tokens.spacingUnit, 3, 6, factory.spacingUnit)),
    ),
    declare("setting.fontSans", "font-sans", fontSans),
    declare("setting.fontMono", "font-mono", safeFont(tokens.fontMono, factory.fontMono)),
    declare("setting.fontHeading", "font-heading", safeFont(tokens.fontHeading, fontSans)),
    declare("setting.chartFont", "chart-font", safeFont(tokens.chartFont, fontSans)),
    declare(
      "setting.chartFontSize",
      "chart-font-size",
      rem(safeNumber(tokens.chartFontSize, 8, 24, factory.chartFontSize)),
    ),
    ...entries(textScale).flatMap(([name, step]) => [
      declare(`text.${name}`, `text-${kebab(name)}`, rem(step.size)),
      declare(`text.${name}.line`, `text-${kebab(name)}-line`, rem(step.line)),
      ...("tracking" in step
        ? [declare(`text.${name}.tracking`, `text-${kebab(name)}-tracking`, `${step.tracking}em`)]
        : []),
    ]),
    ...entries(fontWeightScale).map(([name, weight]) =>
      declare(`weight.${name}`, `weight-${name}`, String(weight)),
    ),
    declare("numeric", "numeric", NUMERIC_VARIANT),
    ...entries(shadowScale).map(([name, { y, blur, spread }]) =>
      declare(
        `shadow.${name}`,
        `shadow-${name}`,
        `0 ${y}px ${blur}px ${spread}px var(--mx-shadow)`,
      ),
    ),
    ...entries(borderScale).map(([name, width]) =>
      declare(`border.${name}`, `border-${kebab(name)}`, `${width}px`),
    ),
    ...entries(strokeScale).map(([name, width]) =>
      declare(`stroke.${name}`, `stroke-${kebab(name)}`, `${width}px`),
    ),
    ...entries(layoutScale).map(([name, width]) =>
      declare(`layout.${name}`, `layout-${kebab(name)}`, rem(width)),
    ),
    // The chart measures: those that are a length go in pixels; opacity, as is.
    ...entries(chartScale).map(([name, value]) =>
      declare(
        `chart.${name}`,
        `chart-${kebab(name)}`,
        name === "areaOpacity" ? String(value) : `${value}px`,
      ),
    ),
    ...entries(durationScale).map(([name, ms]) =>
      declare(`duration.${name}`, `duration-${name}`, `${ms}ms`),
    ),
    ...entries(easingScale).map(([name, points]) =>
      declare(`easing.${name}`, `ease-${name}`, `cubic-bezier(${points.join(",")})`),
    ),
    ...entries(layerScale).map(([name, z]) => declare(`layer.${name}`, `layer-${name}`, String(z))),
    ...componentSizeDeclarations(tokens.density),
    // Component colors point to their semantic one: they change with it and with the mode.
    ...entries(componentColors).map(([name, follows]) =>
      declare(`componentColor.${name}`, kebab(name), `var(${cssVar(follows)})`),
    ),
    ...entries(mixedColors).map(([name, { from, toward, percent }]) =>
      declare(
        `componentColor.${name}`,
        kebab(name),
        `color-mix(in srgb,var(${cssVar(from)}),var(${cssVar(toward)}) ${percent}%)`,
      ),
    ),
  ];
}

/** With reduced motion nothing moves: all durations are zero. */
export function reducedMotionDeclarations(): Declaration[] {
  return entries(durationScale).map(([name]) =>
    declare(`duration.${name}`, `duration-${name}`, "0ms"),
  );
}

/**
 * On a phone a control measures what is touched with the finger, the small one too: 30 and 26 high
 * on desktop and 44 on phone (ADR 0214 and 0292). It applies below the tablet breakpoint.
 */
export function phoneDeclarations(): Declaration[] {
  return [
    declare("component.controlHeight", "control-height", "var(--mx-touch-height)"),
    declare("component.controlSmallHeight", "control-small-height", "var(--mx-touch-height)"),
  ];
}

/**
 * Scales that do not come out as variables: the breakpoints of the window and of the cell, and the
 * spacing steps.
 */
export const STATIC_SCALES = {
  breakpoint: breakpointScale,
  cellBreakpoint: cellBreakpointScale,
  spacingSteps,
} as const;

const body = (declarations: readonly Declaration[]) =>
  declarations.map((d) => `${d.name}:${d.value};`).join("");

/**
 * Theme stylesheet: light by default, dark when the person chooses it or when they chose to follow
 * the system and the system is in dark.
 *
 * Each set also applies to any element with `data-mx-scope`: that way the catalog shows both modes
 * at once. The variables that point to another are declared on those same elements, because a
 * reference is resolved where it is declared.
 */
export function themeCss(tokens: ThemeTokens): string {
  const light = `${body(colorDeclarations(tokens, "light"))}color-scheme:light;`;
  const dark = `${body(colorDeclarations(tokens, "dark"))}color-scheme:dark;`;
  return (
    `[data-mx-scope],:root{${body(sharedDeclarations(tokens))}}` +
    `[data-mx-scope="light"],:root{${light}}` +
    `[data-mx-scope="dark"],:root[data-mode="dark"]{${dark}}` +
    `@media (prefers-color-scheme: dark){:root[data-mode="system"]{${dark}}}` +
    // With `max-width` and not with `<`: the sheet escapes every `<` so nothing closes it from
    // inside.
    `@media (max-width: ${breakpointScale.md - 0.02}px){[data-mx-scope],:root{${body(phoneDeclarations())}}}` +
    `@media (prefers-reduced-motion: reduce){[data-mx-scope],:root{${body(reducedMotionDeclarations())}}}`
  ).replaceAll("<", "\\3c ");
}
