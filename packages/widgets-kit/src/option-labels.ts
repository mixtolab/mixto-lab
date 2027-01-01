/**
 * The names the properties panel shows for the values of the closed lists of `choices.ts`
 * (`valueLabels` of a widget's definition, ADR 0157). They are plain data, without Zod: the
 * definition (`index.ts`) takes them, never the component. They live here because two widgets or more
 * use them (ADR 0184, «What a new widget takes from the common piece»): a widget does not write them
 * again.
 */
import type { LocalizedText } from "@mixto/widgets";
import type {
  Abbreviate,
  Accent,
  Differences,
  FormatChoice,
  GoodWhen,
  Headline,
  SCALE_TONES,
  SIDE_TONES,
} from "./choices";
import type { ShadedDays, TablePlace } from "./columns";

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

/** What is said large over a chart (`HEADLINES`). */
export const HEADLINE_VALUE_LABELS = {
  none: t("Ninguna", "None"),
  total: t("Total, o el último valor si no se suma", "Total, or the last value if not added up"),
  last: t("Último valor", "Last value"),
} as const satisfies Record<Headline, LocalizedText>;

/** How much each value differs from what it is compared with (`DIFFERENCES`). */
export const DIFFERENCES_VALUE_LABELS = {
  none: t("No", "No"),
  amount: t("Cantidad", "Amount"),
  percent: t("Porcentaje", "Percentage"),
  both: t("Ambas", "Both"),
} as const satisfies Record<Differences, LocalizedText>;

/** Which days are told apart with a background (`SHADED_DAYS`). */
export const SHADED_VALUE_LABELS = {
  none: t("Ninguno", "None"),
  saturday_sunday: t("Sábado y domingo", "Saturday and Sunday"),
  friday_saturday: t("Viernes y sábado", "Friday and Saturday"),
  thursday_friday: t("Jueves y viernes", "Thursday and Friday"),
  sunday: t("Domingo", "Sunday"),
  friday: t("Viernes", "Friday"),
} as const satisfies Record<ShadedDays, LocalizedText>;

/** The accent color, a place in the theme palette (`ACCENTS`). */
export const ACCENT_VALUE_LABELS = {
  chart1: t("Color 1 del tema", "Theme color 1"),
  chart2: t("Color 2 del tema", "Theme color 2"),
  chart3: t("Color 3 del tema", "Theme color 3"),
  chart4: t("Color 4 del tema", "Theme color 4"),
  chart5: t("Color 5 del tema", "Theme color 5"),
  chart6: t("Color 6 del tema", "Theme color 6"),
} as const satisfies Record<Accent, LocalizedText>;

/** The color of a scale (`SCALE_TONES`), and that of each side of one that is split (`SIDE_TONES`). */
const LOW = t("El de lo bajo en el tema", "That of what is low in the theme");
export const SCALE_TONE_LABELS = {
  scale: t("El de las escalas del tema", "That of the scales of the theme"),
  low: LOW,
  ...ACCENT_VALUE_LABELS,
} as const satisfies Record<(typeof SCALE_TONES)[number], LocalizedText>;
export const SIDE_TONE_LABELS = {
  low: LOW,
  high: t("El de lo alto en el tema", "That of what is high in the theme"),
  ...ACCENT_VALUE_LABELS,
} as const satisfies Record<(typeof SIDE_TONES)[number], LocalizedText>;

/** Where the table of figures goes, of the charts that have one (ADR 0339). */
export const TABLE_PLACE_VALUE_LABELS = {
  around: t("Valores arriba y diferencias abajo", "Values above and differences below"),
  top: t("Toda arriba del gráfico", "All above the chart"),
  bottom: t("Toda abajo del gráfico", "All below the chart"),
} as const satisfies Record<TablePlace, LocalizedText>;
