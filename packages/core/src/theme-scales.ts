/**
 * The scales of the design system (ADR 0141). There are three levels:
 *
 * 1. **Primitives:** the raw scale of colors, sizes and weights. No component reads them and they do
 *    not come out as CSS variables; they only feed the other two levels.
 * 2. **Semantic:** what has a role (body text, the layer of a menu, fast motion). The color ones and
 *    the few that a theme can change are in `theme.ts`; the others, here.
 * 3. **Component:** measurements and colors of a specific piece (the height of a table row).
 *
 * The values are data, not CSS text: whoever compiles builds the text
 * (`apps/web/src/lib/theme-css.ts`) and the chart layer receives numbers.
 *
 * The colors, weights and corners are those of the design system approved on 26 December 2026
 * (ADR 0222) and the chart measurements those of ADR 0214. The type and the heights are those of a
 * page where a lot is read at once (ADR 0410).
 */

export const colorPrimitives = {
  /** Warm neutrals, from light to dark: the sheet, the veils, the lines and the ink. */
  neutral: {
    0: "#ffffff",
    50: "#f4f3f0",
    75: "#f0efec",
    100: "#efeeea",
    125: "#efede8",
    150: "#eeede9",
    175: "#eceae5",
    200: "#e9e7e2",
    300: "#dad7d0",
    350: "#b5b2ab",
    400: "#9a968f",
    450: "#928e86",
    500: "#6d6a64",
    550: "#6b6760",
    600: "#57544e",
    700: "#3a3936",
    750: "#383835",
    775: "#2d2d2b",
    800: "#2c2b29",
    825: "#2a2a28",
    875: "#1d1d1c",
    900: "#1d1c1a",
    925: "#1a1a19",
    950: "#151514",
  },
  /** The factory accent, series 1, the quantity ramp and the «over» arm. */
  indigo: {
    100: "#c3c9f9",
    150: "#c5cbf4",
    250: "#98a2ea",
    300: "#8e9af3",
    350: "#7481ea",
    400: "#5c69d4",
    450: "#5865d0",
    500: "#4b5bd6",
    600: "#414db4",
    700: "#2b3481",
    800: "#2d356f",
  },
  /** The «under» arm of the two-way palette, the drop and the failure. */
  red: { 200: "#e2968d", 300: "#e57d70", 600: "#b23c30", 700: "#8f433b" },
  teal: { 450: "#17998c", 500: "#17a596" },
  orange: { 450: "#e0762f", 500: "#de7a33" },
  pink: { 450: "#d2467f", 500: "#c2478a" },
  amber: { 300: "#d8a443", 450: "#d69a12", 500: "#c29418", 700: "#8f5e0e" },
  green: { 300: "#5cba86", 500: "#3b8f3e", 600: "#1f8a4c", 700: "#25754b" },
  /**
   * Shadow colors: they carry their transparency. Only for what floats; the sheet does not have it.
   */
  shade: { soft: "#1c191429", deep: "#00000080" },
} as const;

/** Sizes in pixels. */
export const sizePrimitives = {
  0: 0,
  1: 1,
  2: 2,
  4: 4,
  8: 8,
  12: 12,
  12.5: 12.5,
  13: 13,
  13.5: 13.5,
  14: 14,
  14.5: 14.5,
  15: 15,
  16: 16,
  18: 18,
  20: 20,
  22: 22,
  24: 24,
  26: 26,
  28: 28,
  30: 30,
  32: 32,
  23: 23,
  34: 34,
  36: 36,
  40: 40,
  44: 44,
  48: 48,
  52: 52,
  56: 56,
  60: 60,
  64: 64,
  160: 160,
  256: 256,
  448: 448,
  576: 576,
  736: 736,
  880: 880,
  1120: 1120,
} as const;

export const weightPrimitives = { 400: 400, 500: 500, 600: 600 } as const;

const px = sizePrimitives;

/**
 * Text by its role: size and line height in pixels (compiled to `rem`). `tracking` is the letter
 * spacing in `em`, in the steps that have it.
 */
export const textScale = {
  /** Label: axes, column headers, notes. */
  caption: { size: px[12], line: px[16] },
  /** Support: the line that goes with a title or a figure. */
  support: { size: px[12.5], line: px[18] },
  /** Text, and the rows of a table. */
  body: { size: px[13], line: px[18] },
  /** Piece title. */
  bodyLarge: { size: px[13.5], line: px[18] },
  /** A figure among others: that of an indicator. Its weight sets it apart, not its size. */
  displaySmall: { size: px[14.5], line: px[20], tracking: -0.01 },
  /** Section title. */
  subtitle: { size: px[15], line: px[20], tracking: -0.01 },
  heading: { size: px[16], line: px[22], tracking: -0.01 },
  /** Page title. */
  title: { size: px[18], line: px[24], tracking: -0.015 },
  /** The figure of a piece: only one in each. It is the largest thing on a page. */
  display: { size: px[22], line: px[26], tracking: -0.02 },
} as const;

export const fontWeightScale = {
  regular: weightPrimitives[400],
  emphasis: weightPrimitives[500],
  strong: weightPrimitives[600],
  /** The figures and the page and section titles. */
  figure: weightPrimitives[600],
} as const;

/** How the figures of a column of numbers are drawn: all the same width. */
export const NUMERIC_VARIANT = "tabular-nums";

/**
 * Steps of the spacing scale, in multiples of the theme unit (`spacingUnit`). The space and size
 * classes (`p-4`, `gap-2`, `h-10`) are multiples of that unit.
 */
export const spacingSteps = [1, 2, 3, 4, 6, 8, 10, 12, 16] as const;

/** Radii, as a multiple of the theme's base radius. `pill` is fixed: half circle at the ends. */
export const radiusScale = { small: 0.5, base: 1, large: 1.5 } as const;
// With the factory radius (6) they give 3 on a data mark, 6 on a control and 9 on a sheet.
export const RADIUS_PILL = 9999;
/**
 * The radius of the analyst panel and of the sheets. It is fixed: it does not follow the theme's
 * base radius, which in the factory one is so small that it would not give round corners (ADR
 * 0146).
 */
export const RADIUS_PANEL = sizePrimitives[16];

/** Geometry of the shadows in pixels; the color is the theme's `shadow` token. */
export const shadowScale = {
  raised: { y: px[1], blur: px[4], spread: px[0] },
  floating: { y: px[8], blur: px[24], spread: px[0] },
} as const;

export const borderScale = {
  thin: px[1],
  thick: px[2],
  focusWidth: px[2],
  focusOffset: px[2],
} as const;

/**
 * Widths of what is drawn with a stroke (an SVG), in pixels. They are not steps of `borderScale`: a
 * box border goes in whole pixels, and an SVG stroke is smoothed and admits fractions (ADR 0186).
 * They come out as `--mx-stroke-*` and are used with `stroke-(length:--mx-stroke-…)`.
 */
export const strokeScale = {
  /** The line of an indicator's sparkline. */
  spark: 1.5,
  /** The line of a chart. */
  line: px[2],
  /**
   * The stroke of a hand-drawn icon (the arrow of a change). It goes in drawing units: without
   * `vector-effect`, it grows with the icon, like that of the `@mixto/ui` icons.
   */
  icon: px[2],
} as const;

/**
 * Layout measurements inside a cell, in pixels (compiled to `rem`). They come out as
 * `--mx-layout-*`.
 */
export const layoutScale = {
  /**
   * The minimum width of a column when a widget puts its parts side by side (the indicators of a
   * row): with less, they split into lines. It is that of the Tinta mockup.
   */
  columnMin: px[160],
} as const;

/**
 * The measurements of a chart (ADR 0198, «Chart rules»). They are data: the chart layer
 * reads them as numbers, and what is drawn with boxes (the progress bar) receives them as
 * `--mx-chart-*` variables.
 */
export const chartScale = {
  /** The width of a line, with round joins. */
  lineWidth: px[2],
  /** The other two a person can choose for it (ADR 0339). */
  thinLineWidth: 1.25,
  thickLineWidth: 3,
  /** The dot at the end of a line: its radius and the ring of the sheet's color around it. */
  endPointRadius: px[4],
  endPointRing: px[2],
  /** The dot of each value, when all of them are seen. */
  pointRadius: 3,
  /** How visible the fill under a line is, from 0 to 1. */
  areaOpacity: 0.1,
  /** The other two a person can choose for it (ADR 0339). */
  mediumAreaOpacity: 0.2,
  strongAreaOpacity: 0.35,
  /** The series of the period being compared with: the same color, fainter and thinner. */
  comparedOpacity: 0.45,
  comparedLineWidth: 1.5,
  /**
   * The maximum width of a bar and the radius of the data end; the base goes straight on the axis.
   */
  barMaxWidth: px[40],
  barRadius: px[4],
  /** The air between neighbouring bars and between the parts of a total. */
  markGap: px[2],
  /** How many intervals a value axis looks for: about five marks. */
  valueTicks: 4,
  /** The height of a progress bar and of its track. */
  trackHeight: px[8],
  /** Between the end of a line and the value written there. */
  endLabelGap: px[8],
  /** The most of a chart's width that value may take; a longer one is not written. */
  endLabelShare: 0.3,
} as const;

/**
 * Widths of a cell (its container) where what is inside changes, in pixels: the breakpoints of the
 * cell, not of the window. A `@container` query cannot read a CSS variable either, so `globals.css`
 * repeats them as `--container-cell-*` (a test compares them) and they are used with `@cell-sm:`,
 * `@cell-md:`, `@cell-lg:` and `@cell-xl:`. The figure inside the gauge uses `title` below `sm`, `displaySmall`
 * from `sm` and `display` from `md`; the donut puts its list alongside from `lg`, where the ring
 * and the whole names with their figure fit; a quiet table keeps its row over time from `xl`.
 */
export const cellBreakpointScale = {
  sm: px[160],
  md: px[256],
  lg: px[448],
  xl: px[576],
  // A cell as wide as the page: how many figures fit side by side (ADR 0422).
  "2xl": px[736],
  "3xl": px[880],
  "4xl": px[1120],
} as const;

export { durationScale, easingScale } from "./motion";

/**
 * Window widths in pixels where the layout changes. A `@media` query cannot read a CSS variable, so
 * a theme does not change them and `globals.css` repeats them (a test compares them).
 */
export const breakpointScale = { sm: 640, md: 768, lg: 1024, xl: 1280 } as const;

/** Layers, from bottom to top. */
export const layerScale = { base: 0, sticky: 10, nav: 20, overlay: 30, popover: 50 } as const;

export const DENSITIES = ["comfortable", "compact"] as const;
export type Density = (typeof DENSITIES)[number];

/**
 * Component measurements in pixels, per density (ADR 0410). With a mouse, a control measures 30 and
 * the small one of a bar («Nuevo», «Columnas») 26; what is touched with a finger, 40.
 */
export const componentSizes = {
  controlHeight: { comfortable: px[30], compact: px[28] },
  /** The small control: buttons of a toolbar. */
  controlSmallHeight: { comfortable: px[26], compact: px[24] },
  controlPaddingX: { comfortable: px[12], compact: px[8] },
  /** What is touched with the finger in the shell: menus, workspace selector, navigation. */
  touchHeight: { comfortable: px[40], compact: px[36] },
  navBarHeight: { comfortable: px[52], compact: px[48] },
  /** A tab of a bar on desktop; on a phone, what is touched with the finger. */
  tabHeight: { comfortable: px[32], compact: px[28] },
  tableRowHeight: { comfortable: px[28], compact: px[24] },
  /** A row where data is worked on: nothing is touched in it and many are looked at together. */
  dataRowHeight: { comfortable: px[28], compact: px[24] },
  tableCellPaddingX: { comfortable: px[12], compact: px[8] },
  cardPadding: { comfortable: px[14], compact: px[12] },
} as const satisfies Record<string, Record<Density, number>>;

export type ComponentSizeToken = keyof typeof componentSizes;

/**
 * Component colors: each one follows a semantic color, so when the semantic one changes they change
 * with it. A new component adds its own here, not to the saved theme.
 */
export const componentColors = {
  tableHeader: "surface",
  tableHeaderForeground: "mutedForeground",
  menu: "surface",
  menuForeground: "surfaceForeground",
  card: "surface",
  cardForeground: "surfaceForeground",
} as const;

export type ComponentColorToken = keyof typeof componentColors;

/**
 * Component colors that are none of the theme's, but one shifted towards another: they come out of
 * both and change with them, without a saved theme having to name them. `percent` is how much it
 * shifts.
 *
 * `borderStrong` is the border of a secondary button or of a filter chip: somewhat more marked than
 * the edge of a card (ADR 0292).
 */
export const mixedColors = {
  borderStrong: { from: "border", toward: "foreground", percent: 8 },
  // What a chart compares against (the earlier period, a sparkline's past): a quiet gray. Charts
  // drawn on canvas mix the same two colors by the same share.
  chartMuted: { from: "chartAxis", toward: "foreground", percent: 9 },
} as const;
