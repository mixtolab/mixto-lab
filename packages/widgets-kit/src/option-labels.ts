/**
 * The names the properties panel shows for the values of the closed lists of `choices.ts`
 * (`valueLabels` of a widget's definition, ADR 0157). They are plain data, without Zod: the
 * definition (`index.ts`) takes them, never the component. They live here because two widgets or more
 * use them (ADR 0184, «What a new widget takes from the common piece»): a widget does not write them
 * again.
 */
import type { LocalizedText } from "@mixto/widgets";
import type { Abbreviate, Accent, FormatChoice, GoodWhen } from "./choices";

const t = (es: string, en: string): LocalizedText => ({ es, en });

/** The shape of the value (`FORMATS`). */
export const FORMAT_VALUE_LABELS = {
  auto: t("El de la columna", "The column's"),
  number: t("Número", "Number"),
  percent: t("Porcentaje", "Percent"),
  currency: t("Moneda", "Currency"),
} as const satisfies Record<FormatChoice, LocalizedText>;

/** When it is abbreviated (`ABBREVIATE`). */
export const ABBREVIATE_VALUE_LABELS = {
  auto: t("Desde un millón", "From one million"),
  always: t("Siempre", "Always"),
  never: t("Nunca", "Never"),
} as const satisfies Record<Abbreviate, LocalizedText>;

/** Which direction is good (`GOOD_WHEN`). */
export const GOOD_WHEN_VALUE_LABELS = {
  up: t("Que suba", "Going up"),
  down: t("Que baje", "Going down"),
  neither: t("Ninguna", "Neither"),
} as const satisfies Record<GoodWhen, LocalizedText>;

/** The accent color, a place in the theme palette (`ACCENTS`). */
export const ACCENT_VALUE_LABELS = {
  chart1: t("Color 1 del tema", "Theme color 1"),
  chart2: t("Color 2 del tema", "Theme color 2"),
  chart3: t("Color 3 del tema", "Theme color 3"),
  chart4: t("Color 4 del tema", "Theme color 4"),
  chart5: t("Color 5 del tema", "Theme color 5"),
  chart6: t("Color 6 del tema", "Theme color 6"),
} as const satisfies Record<Accent, LocalizedText>;
