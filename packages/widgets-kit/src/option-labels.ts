/**
 * Los nombres que el panel de propiedades muestra para los valores de las listas cerradas de
 * `choices.ts` (`valueLabels` de la definición de un widget, ADR 0157). Son datos llanos, sin Zod:
 * los toma la definición (`index.ts`), nunca el componente. Viven aquí porque los usan dos widgets
 * o más (ADR 0184, «Qué toma un widget nuevo de la pieza común»): un widget no los vuelve a escribir.
 */
import type { LocalizedText } from "@mixto/widgets";
import type { Abbreviate, Accent, FormatChoice, GoodWhen } from "./choices";

const t = (es: string, en: string): LocalizedText => ({ es, en });

/** La forma del valor (`FORMATS`). */
export const FORMAT_VALUE_LABELS = {
  auto: t("El de la columna", "The column's"),
  number: t("Número", "Number"),
  percent: t("Porcentaje", "Percent"),
  currency: t("Moneda", "Currency"),
} as const satisfies Record<FormatChoice, LocalizedText>;

/** Cuándo se abrevia (`ABBREVIATE`). */
export const ABBREVIATE_VALUE_LABELS = {
  auto: t("Desde un millón", "From one million"),
  always: t("Siempre", "Always"),
  never: t("Nunca", "Never"),
} as const satisfies Record<Abbreviate, LocalizedText>;

/** Qué dirección es buena (`GOOD_WHEN`). */
export const GOOD_WHEN_VALUE_LABELS = {
  up: t("Que suba", "Going up"),
  down: t("Que baje", "Going down"),
  neither: t("Ninguna", "Neither"),
} as const satisfies Record<GoodWhen, LocalizedText>;

/** El color de acento, un lugar de la paleta del tema (`ACCENTS`). */
export const ACCENT_VALUE_LABELS = {
  chart1: t("Color 1 del tema", "Theme color 1"),
  chart2: t("Color 2 del tema", "Theme color 2"),
  chart3: t("Color 3 del tema", "Theme color 3"),
  chart4: t("Color 4 del tema", "Theme color 4"),
  chart5: t("Color 5 del tema", "Theme color 5"),
  chart6: t("Color 6 del tema", "Theme color 6"),
} as const satisfies Record<Accent, LocalizedText>;
