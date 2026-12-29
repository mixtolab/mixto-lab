/**
 * Compila un tema ya resuelto a variables CSS. La interfaz solo usa estas variables (ver
 * `app/globals.css`), así que cambiar el tema en la base cambia la interfaz sin recompilar.
 * Las listas de declaraciones de aquí son también la fuente del catálogo de tokens.
 *
 * El texto que sale de aquí va dentro de una etiqueta <style>. Los valores ya vienen validados
 * por el esquema del tema, pero se vuelven a revisar uno por uno: un valor que no calza se
 * reemplaza por el del tema de fábrica, y nada que pueda cerrar la etiqueta llega a la página.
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

/** Nombre de la variable CSS de un color del tema: `surfaceForeground` → `--mx-surface-foreground`. */
export function cssVar(token: ThemeColorToken): string {
  return `--mx-${kebab(token)}`;
}

/**
 * La regla de letras es la del esquema del tema (`fontSchema` de core), sin copia aquí: lo que el
 * tema guarda es lo que la hoja escribe. Una comilla que abre y no cierra se comería el resto de
 * la hoja; el esquema no la deja pasar.
 */
function safeFont(value: string, fallback: string): string {
  return fontSchema.safeParse(value).success ? value : fallback;
}

function safeNumber(value: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(value) ? Math.min(Math.max(value, min), max) : fallback;
}

/** Píxeles a `rem`, para que las medidas sigan al tamaño de letra del navegador. */
export const rem = (pixels: number): string => `${Number((pixels / 16).toFixed(4))}rem`;

/** Una declaración de la hoja: el token que la origina y su variable. */
export interface Declaration {
  /** Identificador del token, estable: `color.surface`, `text.body`, `component.tableRowHeight`. */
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

/** Los colores de un modo. */
export function colorDeclarations(tokens: ThemeTokens, mode: ThemeMode): Declaration[] {
  return THEME_COLOR_TOKENS.map((token) => {
    const value = tokens[mode][token];
    const safe = colorSchema.safeParse(value).success ? value : factoryTheme[mode][token];
    return { token: `color.${token}`, name: cssVar(token), value: safe };
  });
}

/** Las medidas de componente con una densidad. */
export function componentSizeDeclarations(density: Density): Declaration[] {
  const chosen = DENSITIES.includes(density) ? density : factoryTheme.density;
  return entries(componentSizes).map(([name, byDensity]) =>
    declare(`component.${name}`, kebab(name), rem(byDensity[chosen])),
  );
}

/** Todo lo que no cambia entre claro y oscuro. */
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
    // Las medidas de los gráficos: las que son un largo van en píxeles; la opacidad, tal cual.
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
    // Los colores de componente apuntan a su semántico: cambian con él y con el modo.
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

/** Con movimiento reducido nada se mueve: todas las duraciones valen cero. */
export function reducedMotionDeclarations(): Declaration[] {
  return entries(durationScale).map(([name]) =>
    declare(`duration.${name}`, `duration-${name}`, "0ms"),
  );
}

/**
 * En teléfono un control mide lo que se toca con el dedo, también el chico: 30 y 26 de alto en
 * escritorio y 44 en teléfono (ADR 0214 y 0292). Vale por debajo del quiebre de tableta.
 */
export function phoneDeclarations(): Declaration[] {
  return [
    declare("component.controlHeight", "control-height", "var(--mx-touch-height)"),
    declare("component.controlSmallHeight", "control-small-height", "var(--mx-touch-height)"),
  ];
}

/**
 * Escalas que no salen como variables: los puntos de quiebre de la ventana y de la celda, y los
 * pasos de espaciado.
 */
export const STATIC_SCALES = {
  breakpoint: breakpointScale,
  cellBreakpoint: cellBreakpointScale,
  spacingSteps,
} as const;

const body = (declarations: readonly Declaration[]) =>
  declarations.map((d) => `${d.name}:${d.value};`).join("");

/**
 * Hoja de estilo del tema: claro por defecto, oscuro cuando la persona lo elige o cuando eligió
 * seguir al sistema y el sistema está en oscuro.
 *
 * Cada juego vale también para cualquier elemento con `data-mx-scope`: así el catálogo muestra
 * los dos modos a la vez. Las variables que apuntan a otra se declaran en esos mismos
 * elementos, porque una referencia se resuelve donde se declara.
 */
export function themeCss(tokens: ThemeTokens): string {
  const light = `${body(colorDeclarations(tokens, "light"))}color-scheme:light;`;
  const dark = `${body(colorDeclarations(tokens, "dark"))}color-scheme:dark;`;
  return (
    `[data-mx-scope],:root{${body(sharedDeclarations(tokens))}}` +
    `[data-mx-scope="light"],:root{${light}}` +
    `[data-mx-scope="dark"],:root[data-mode="dark"]{${dark}}` +
    `@media (prefers-color-scheme: dark){:root[data-mode="system"]{${dark}}}` +
    // Con `max-width` y no con `<`: la hoja escapa todo `<` para que nada la cierre desde adentro.
    `@media (max-width: ${breakpointScale.md - 0.02}px){[data-mx-scope],:root{${body(phoneDeclarations())}}}` +
    `@media (prefers-reduced-motion: reduce){[data-mx-scope],:root{${body(reducedMotionDeclarations())}}}`
  ).replaceAll("<", "\\3c ");
}
