/**
 * The schema of the marks of a series widget (ADR 0192): what each widget's definition adds to its
 * options. It carries Zod, so only the definition (`index.ts`) imports it, never the component. The
 * lists and caps are those of `series.ts`, which reads the same in the browser; `series.test.ts`
 * compares the two readings.
 */
import type { LocalizedText, SlotDeclaration } from "@mixto/widgets";
import { z } from "zod";
import { ABBREVIATE, FORMATS, MAX_DECIMALS } from "./choices";
import { ACCENT_VALUE_LABELS } from "./option-labels";
import {
  MAX_MARK_LABEL,
  MAX_MARKS,
  MAX_SERIES,
  MAX_SERIES_NAME,
  REFERENCE_KINDS,
  SERIES_COLORS,
} from "./series";

const t = (es: string, en: string): LocalizedText => ({ es, en });
const label = z.string().max(MAX_MARK_LABEL).default("");
const axisValue = z.string().min(1).max(MAX_MARK_LABEL);

/** The four lists of marks, to add to the `z.strictObject` of the options. */
export const MARK_OPTIONS = {
  references: z
    .array(
      z.strictObject({
        label,
        kind: z.enum(REFERENCE_KINDS).default("value"),
        value: z.number().nullable().default(null),
      }),
    )
    .max(MAX_MARKS)
    .default([]),
  valueBands: z
    .array(z.strictObject({ label, from: z.number(), to: z.number() }))
    .max(MAX_MARKS)
    .default([]),
  periodBands: z
    .array(z.strictObject({ label, from: axisValue, to: axisValue }))
    .max(MAX_MARKS)
    .default([]),
  annotations: z
    .array(
      z.strictObject({
        label,
        at: axisValue,
        series: z.number().int().min(0).default(0),
      }),
    )
    .max(MAX_MARKS)
    .default([]),
} as const;

/** The labels of the marks, for `optionLabels`. */
export const MARK_OPTION_LABELS: Readonly<Record<string, LocalizedText>> = {
  references: t("Líneas de referencia", "Reference lines"),
  "references.*.label": t("Nombre", "Name"),
  "references.*.kind": t("De dónde sale el valor", "Where the value comes from"),
  "references.*.value": t("Valor (si es escrito)", "Value (if typed)"),
  valueBands: t("Bandas sobre los valores", "Bands over the values"),
  "valueBands.*.label": t("Nombre", "Name"),
  "valueBands.*.from": t("Desde", "From"),
  "valueBands.*.to": t("Hasta", "To"),
  periodBands: t("Bandas sobre el eje", "Bands over the axis"),
  "periodBands.*.label": t("Nombre", "Name"),
  "periodBands.*.from": t("Desde (como viene en el eje)", "From (as it comes on the axis)"),
  "periodBands.*.to": t("Hasta (como viene en el eje)", "To (as it comes on the axis)"),
  annotations: t("Anotaciones", "Annotations"),
  "annotations.*.label": t("Texto", "Text"),
  "annotations.*.at": t("Punto del eje (como viene)", "Axis point (as it comes)"),
  "annotations.*.series": t("Serie, por su lugar desde 0", "Series, by its place from 0"),
};

/** The names of each value of the closed lists of the marks, for `valueLabels`. */
export const MARK_VALUE_LABELS = {
  "references.*.kind": {
    value: t("Escrito", "Typed"),
    average: t("El promedio", "The average"),
    median: t("La mediana", "The median"),
    min: t("El mínimo", "The minimum"),
    max: t("El máximo", "The maximum"),
  },
} as const satisfies Record<string, Record<(typeof REFERENCE_KINDS)[number], LocalizedText>>;

/**
 * The shape of the values of an axis (`ValueForm`). The combo uses them with another name per axis.
 */
export const FORM_FIELDS = {
  format: z.enum(FORMATS).default("auto"),
  decimals: z.number().int().min(0).max(MAX_DECIMALS).nullable().default(null),
  abbreviate: z.enum(ABBREVIATE).default("auto"),
} as const;

/**
 * The names of each shape and of each abbreviation, for `valueLabels` (they live in
 * `option-labels.ts`).
 */
export { ABBREVIATE_VALUE_LABELS, FORMAT_VALUE_LABELS } from "./option-labels";

/** The names of the series of a slot, in their order; empty, that of the column. */
export const NAMES = z.array(z.string().max(MAX_SERIES_NAME)).max(MAX_SERIES).default([]);

/** The colors of the series of a slot, in their order (ADR 0329). */
export const COLORS = z.array(z.enum(SERIES_COLORS)).max(MAX_SERIES).default([]);

/** The names of each color of a series, for `valueLabels`. */
export const COLOR_VALUE_LABELS = {
  auto: t("El de su lugar", "That of its place"),
  ...ACCENT_VALUE_LABELS,
} as const satisfies Record<(typeof SERIES_COLORS)[number], LocalizedText>;

/** The axis of a series widget: dates, instants or categories. */
export const AXIS_SLOT: SlotDeclaration = {
  label: t("Eje", "Axis"),
  min: 1,
  max: 1,
  roles: ["dimension"],
  types: ["date", "datetime", "text", "integer"],
};

/** A slot of measures of a series widget: one series per column. */
export const measuresSlot = (label: LocalizedText, min: number): SlotDeclaration => ({
  label,
  min,
  max: MAX_SERIES,
  roles: ["measure"],
  types: ["integer", "decimal", "float"],
});

/**
 * The size of a series widget: three rows of 100 px leave room for the drawing, its axes and its legend.
 */
export const SERIES_SIZE = {
  phone: { min: { w: 12, h: 3 }, recommended: { w: 12, h: 3 } },
  tablet: { min: { w: 4, h: 3 }, recommended: { w: 8, h: 3 } },
  desktop: { min: { w: 4, h: 3 }, recommended: { w: 6, h: 3 } },
} as const;
