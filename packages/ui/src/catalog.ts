/**
 * The list of base components, with their variants and states (ADR 0161). From here come the app's
 * live catalog and its tests: a new variant appears in both without touching another list, and a
 * component without an entry here turns red (`catalog.test.ts`).
 *
 * `exports` are the components the package exports for that entry. `variants` and `states` are what
 * the catalog has to draw: each one comes out marked with `data-variant` or `data-state`.
 */
export const BUTTON_VARIANTS = ["primary", "secondary", "ghost", "danger"] as const;
export type ButtonVariant = (typeof BUTTON_VARIANTS)[number];

export const NOTICE_TONES = ["info", "success", "warning", "danger"] as const;
export type NoticeTone = (typeof NOTICE_TONES)[number];

export const BADGE_TONES = ["neutral", "primary", "success", "warning", "danger"] as const;
export type BadgeTone = (typeof BADGE_TONES)[number];

export const DELTA_DIRECTIONS = ["up", "down", "flat", "missing"] as const;
export type DeltaDirection = (typeof DELTA_DIRECTIONS)[number];
export const DELTA_GOOD_WHEN = ["up", "down", "neither"] as const;
export type DeltaGoodWhen = (typeof DELTA_GOOD_WHEN)[number];

export const SHEET_SIDES = ["right", "bottom"] as const;
export type SheetSide = (typeof SHEET_SIDES)[number];

export const CARD_VARIANTS = ["flat", "raised"] as const;
export type CardVariant = (typeof CARD_VARIANTS)[number];

export const SKELETON_SHAPES = ["line", "block", "circle", "chip"] as const;
export type SkeletonShape = (typeof SKELETON_SHAPES)[number];

/**
 * The state catalog (D5): what a screen or a widget shows when it is not the normal case. None
 * draws its own. `inline` goes with a piece of data that is still seen; the rest take its place.
 */
export const DATA_STATES = [
  "loading",
  "empty",
  "error",
  "truncated",
  "forbidden",
  "stale",
] as const;
export type DataStateKind = (typeof DATA_STATES)[number];
export const INLINE_DATA_STATES = [
  "truncated",
  "stale",
] as const satisfies readonly DataStateKind[];

export interface CatalogEntry {
  exports: readonly string[];
  variants: readonly string[];
  states: readonly string[];
}

export const UI_CATALOG = {
  button: {
    exports: ["Button"],
    variants: BUTTON_VARIANTS,
    states: ["rest", "disabled", "loading", "icon"],
  },
  textField: {
    exports: ["Field", "TextField", "TextArea"],
    variants: ["input", "textarea"],
    states: ["rest", "disabled", "error", "loading"],
  },
  icon: { exports: ["Icon"], variants: [], states: ["rest"] },
  glyph: { exports: ["Glyph"], variants: [], states: ["rest"] },
  searchField: { exports: ["SearchField"], variants: [], states: ["rest", "disabled"] },
  select: {
    exports: ["Select", "SelectInput"],
    variants: [],
    states: ["rest", "disabled", "error", "loading"],
  },
  dateInput: {
    exports: ["DateInput", "Calendar"],
    variants: [],
    states: ["rest", "selected", "disabled"],
  },
  checkbox: {
    exports: ["Checkbox"],
    variants: [],
    states: ["rest", "checked", "indeterminate", "disabled", "error"],
  },
  switch: { exports: ["Switch"], variants: [], states: ["rest", "checked", "disabled", "loading"] },
  dialog: {
    exports: ["Dialog", "DialogClose"],
    variants: ["default", "danger"],
    states: ["rest", "disabled"],
  },
  sheet: { exports: ["Sheet"], variants: SHEET_SIDES, states: ["rest"] },
  menu: { exports: ["Menu"], variants: [], states: ["rest", "disabled"] },
  choiceMenu: { exports: ["ChoiceMenu"], variants: [], states: ["rest"] },
  popover: { exports: ["Popover"], variants: [], states: ["rest"] },
  tabs: { exports: ["Tabs"], variants: [], states: ["rest", "disabled"] },
  tooltip: { exports: ["Tooltip"], variants: [], states: ["rest"] },
  notice: { exports: ["Notice"], variants: NOTICE_TONES, states: ["rest", "dismissible"] },
  badge: { exports: ["Badge"], variants: BADGE_TONES, states: ["rest"] },
  deltaBadge: {
    exports: ["DeltaBadge"],
    variants: DELTA_GOOD_WHEN,
    states: DELTA_DIRECTIONS,
  },
  card: { exports: ["Card"], variants: CARD_VARIANTS, states: ["rest"] },
  table: {
    exports: ["Table", "TableHead", "TableBody", "TableRow", "TableHeader", "TableCell"],
    variants: [],
    states: ["rest", "sorted", "selected"],
  },
  pagination: { exports: ["Pagination"], variants: [], states: ["rest", "disabled"] },
  skeleton: { exports: ["Skeleton"], variants: SKELETON_SHAPES, states: ["loading"] },
  dataState: { exports: ["DataState"], variants: [], states: DATA_STATES },
} as const satisfies Record<string, CatalogEntry>;

export type UiComponentId = keyof typeof UI_CATALOG;
export const UI_COMPONENT_IDS = Object.keys(UI_CATALOG) as UiComponentId[];
