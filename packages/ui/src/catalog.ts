/**
 * La lista de los componentes base, con sus variantes y estados (ADR 0161). De aquí salen el
 * catálogo vivo de la app y sus pruebas: una variante nueva aparece en los dos sin tocar otra
 * lista, y un componente sin entrada aquí da rojo (`catalog.test.ts`).
 *
 * `exports` son los componentes que el paquete exporta para esa entrada. `variants` y `states` son
 * lo que el catálogo tiene que dibujar: cada uno sale marcado con `data-variant` o `data-state`.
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
 * El catálogo de estados (D5): lo que una pantalla o un widget muestra cuando no es el caso
 * normal. Ninguno dibuja el suyo. `inline` acompaña a un dato que se sigue viendo; los demás
 * ocupan su lugar.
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
