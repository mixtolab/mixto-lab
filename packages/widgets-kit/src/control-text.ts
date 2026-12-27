/**
 * Los atajos de un rango de fechas y cómo se lee para una persona el valor de una variable (tarea
 * 17 de F2, ADR 0195). Lo usan el rango de fechas y las etiquetas de filtros activos.
 *
 * Un atajo se escribe como un rango **relativo** (`{ kind: "relative", preset, … }`): no se calcula
 * aquí, sino en el servidor, en la zona horaria del espacio (ADR 0187), igual que el valor por
 * defecto de un parámetro. Así «Este mes» es el mismo para todos, mire desde donde mire.
 */
import type { PageVariableValue } from "@mixto/core";
import type { WidgetColumn, WidgetVariable } from "@mixto/widgets";
import { sameValue } from "./control";

/** Los atajos que ofrece un rango de fechas, en el orden en que se leen. */
export const RANGE_SHORTCUTS = [
  "today",
  "yesterday",
  "last7",
  "last30",
  "last90",
  "thisWeek",
  "thisMonth",
  "thisYear",
  "lastWeek",
  "lastMonth",
  "lastYear",
] as const;
export type RangeShortcut = (typeof RANGE_SHORTCUTS)[number];

type Relative = {
  readonly kind: "relative";
  readonly preset: "today" | "yesterday" | "last_days" | "this_week" | "this_month" | "this_year";
  readonly days: number | null;
  readonly previous: boolean;
};

const relative = (preset: Relative["preset"], previous = false, days: number | null = null) =>
  ({ kind: "relative", preset, days, previous }) as const satisfies Relative;

/** El valor que escribe cada atajo. */
export const SHORTCUT_VALUE: Readonly<Record<RangeShortcut, Relative>> = {
  today: relative("today"),
  yesterday: relative("yesterday"),
  last7: relative("last_days", false, 7),
  last30: relative("last_days", false, 30),
  last90: relative("last_days", false, 90),
  thisWeek: relative("this_week"),
  thisMonth: relative("this_month"),
  thisYear: relative("this_year"),
  lastWeek: relative("this_week", true),
  lastMonth: relative("this_month", true),
  lastYear: relative("this_year", true),
};

/** El atajo que corresponde a un valor, si alguno. */
export function shortcutOf(value: PageVariableValue): RangeShortcut | null {
  return RANGE_SHORTCUTS.find((s) => sameValue(SHORTCUT_VALUE[s], value)) ?? null;
}

const PRESET_WORDS = [
  "today",
  "yesterday",
  "thisWeek",
  "thisMonth",
  "thisYear",
  "lastWeek",
  "lastMonth",
  "lastYear",
] as const;
type PresetWord = (typeof PRESET_WORDS)[number];
const UNITS = ["day", "week", "month", "year"] as const;
const GRAIN_WORDS = ["hour", "day", "week", "month", "quarter", "year"] as const;

/**
 * Las claves de `widgets.controls` que leen estas funciones, una por una. Con ellas el traductor
 * de la app, que con sus mensajes tipados solo acepta claves que existen, calza con `ControlWords`;
 * y `control-text.test.ts` comprueba que cada una está en es y en en.
 */
export const CONTROL_KEYS = [
  "nothing",
  "yes",
  "no",
  "range.fixed",
  "range.lastDays",
  "range.previousDays",
  ...PRESET_WORDS.map((word) => `range.${word}` as const),
  "comparison.none",
  "comparison.previous_period",
  "comparison.previous_year",
  "comparison.shift",
  "comparison.rule",
  ...UNITS.map((unit) => `comparison.unit.${unit}` as const),
  ...GRAIN_WORDS.map((grain) => `grain.${grain}` as const),
] as const;
export type ControlKey = (typeof CONTROL_KEYS)[number];

/** Un traductor de `next-intl` acotado a `widgets.controls`, con solo las claves de arriba. */
export type ControlWords = (key: ControlKey, values?: Record<string, string | number>) => string;

const oneOf = <T extends string>(list: readonly T[], value: unknown): T | undefined =>
  list.find((item) => item === value);

type WriteOf = (column: WidgetColumn | undefined) => (value: unknown) => string;

const DATE_COLUMN: WidgetColumn = { name: "date", type: "date", role: null };
const NUMBER_COLUMN: WidgetColumn = { name: "number", type: "decimal", role: null };

const record = (value: unknown): Readonly<Record<string, unknown>> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;
const text = (value: unknown) => (typeof value === "string" ? value : "");
const count = (value: unknown) => (typeof value === "number" ? value : 0);

const PRESET_WORD: Readonly<Record<string, PresetWord>> = {
  today: "today",
  yesterday: "yesterday",
  this_week: "thisWeek",
  this_month: "thisMonth",
  this_year: "thisYear",
};
const PREVIOUS_WORD: Readonly<Record<string, PresetWord>> = {
  this_week: "lastWeek",
  this_month: "lastMonth",
  this_year: "lastYear",
};

/** Cómo se lee un rango: un atajo, otros días relativos, o dos fechas escritas con el formato. */
export function rangeText(value: PageVariableValue, t: ControlWords, write: WriteOf): string {
  const range = record(value);
  if (range === null) return t("nothing");
  if (range.kind === "fixed") {
    const date = write(DATE_COLUMN);
    return t("range.fixed", { from: date(range.from), to: date(range.to) });
  }
  const preset = text(range.preset);
  if (preset === "last_days") {
    const days = count(range.days);
    return t(range.previous === true ? "range.previousDays" : "range.lastDays", { days });
  }
  const word = range.previous === true ? PREVIOUS_WORD[preset] : PRESET_WORD[preset];
  return word ? t(`range.${word}`) : t("nothing");
}

/** Cómo se lee una comparación. Sin ella, «Sin comparar». */
export function comparisonText(value: PageVariableValue, t: ControlWords): string {
  const comparison = record(value);
  if (comparison === null) return t("comparison.none");
  switch (comparison.kind) {
    case "previous_period":
    case "previous_year":
      return t(`comparison.${comparison.kind}`);
    case "shift": {
      const amount = count(comparison.amount);
      const unit = oneOf(UNITS, comparison.unit);
      if (unit === undefined) return t("nothing");
      return t("comparison.shift", { amount, unit: t(`comparison.unit.${unit}`, { amount }) });
    }
    case "rule":
      return t("comparison.rule", { name: text(comparison.name) });
    default:
      return t("nothing");
  }
}

/** Cómo se lee el valor de una variable, de cualquier tipo, para una etiqueta de filtro. */
export function valueText(
  variable: WidgetVariable,
  t: ControlWords,
  write: WriteOf,
  list: (items: readonly string[]) => string,
): string {
  const value = variable.value;
  if (value === null) return t("nothing");
  switch (variable.type) {
    case "date_range":
      return rangeText(value, t, write);
    case "date": {
      const date = record(value);
      if (date?.kind === "fixed") return write(DATE_COLUMN)(date.value);
      return t(`range.${text(date?.preset) === "yesterday" ? "yesterday" : "today"}`);
    }
    case "comparison":
      return comparisonText(value, t);
    case "granularity": {
      const grain = oneOf(GRAIN_WORDS, value);
      return grain === undefined ? text(value) : t(`grain.${grain}`);
    }
    case "boolean":
      return t(value === true ? "yes" : "no");
    case "number":
      return write(NUMBER_COLUMN)(value);
    case "field":
      return variable.choices.find((c) => c.field === value)?.label ?? text(value);
    case "list":
      return Array.isArray(value)
        ? list(
            value.map((item) =>
              typeof item === "number" ? write(NUMBER_COLUMN)(item) : String(item),
            ),
          )
        : t("nothing");
    default:
      return text(value);
  }
}
