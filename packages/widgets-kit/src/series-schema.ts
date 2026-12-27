/**
 * El esquema de las marcas de un widget de series (ADR 0192): lo que la definición de cada widget
 * suma a sus opciones. Lleva Zod, así que solo lo importa la definición (`index.ts`), nunca el
 * componente. Las listas y los topes son los de `series.ts`, que lee lo mismo en el navegador;
 * `series.test.ts` compara las dos lecturas.
 */
import type { LocalizedText, SlotDeclaration } from "@mixto/widgets";
import { z } from "zod";
import { ABBREVIATE, FORMATS, MAX_DECIMALS } from "./choices";
import { MAX_MARK_LABEL, MAX_MARKS, MAX_SERIES, MAX_SERIES_NAME, REFERENCE_KINDS } from "./series";

const t = (es: string, en: string): LocalizedText => ({ es, en });
const label = z.string().max(MAX_MARK_LABEL).default("");
const axisValue = z.string().min(1).max(MAX_MARK_LABEL);

/** Las cuatro listas de marcas, para sumar al `z.strictObject` de las opciones. */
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

/** Las etiquetas de las marcas, para `optionLabels`. */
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

/** Los nombres de cada valor de las listas cerradas de las marcas, para `valueLabels`. */
export const MARK_VALUE_LABELS = {
  "references.*.kind": {
    value: t("Escrito", "Typed"),
    average: t("El promedio", "The average"),
    median: t("La mediana", "The median"),
    min: t("El mínimo", "The minimum"),
    max: t("El máximo", "The maximum"),
  },
} as const satisfies Record<string, Record<(typeof REFERENCE_KINDS)[number], LocalizedText>>;

/** La forma de los valores de un eje (`ValueForm`). El combinado los usa con otro nombre por eje. */
export const FORM_FIELDS = {
  format: z.enum(FORMATS).default("auto"),
  decimals: z.number().int().min(0).max(MAX_DECIMALS).nullable().default(null),
  abbreviate: z.enum(ABBREVIATE).default("auto"),
} as const;

/** Los nombres de cada forma y de cada abreviado, para `valueLabels` (viven en `option-labels.ts`). */
export { ABBREVIATE_VALUE_LABELS, FORMAT_VALUE_LABELS } from "./option-labels";

/** Los nombres de las series de una ranura, en su orden; vacío, el de la columna. */
export const NAMES = z.array(z.string().max(MAX_SERIES_NAME)).max(MAX_SERIES).default([]);

/** El eje de un widget de series: fechas, instantes o categorías. */
export const AXIS_SLOT: SlotDeclaration = {
  label: t("Eje", "Axis"),
  min: 1,
  max: 1,
  roles: ["dimension"],
  types: ["date", "datetime", "text", "integer"],
};

/** Una ranura de medidas de un widget de series: una serie por columna. */
export const measuresSlot = (label: LocalizedText, min: number): SlotDeclaration => ({
  label,
  min,
  max: MAX_SERIES,
  roles: ["measure"],
  types: ["integer", "decimal", "float"],
});

/** El tamaño de un widget de series: tres filas de 100 px dejan sitio al dibujo, sus ejes y su leyenda. */
export const SERIES_SIZE = {
  phone: { min: { w: 12, h: 3 }, recommended: { w: 12, h: 3 } },
  tablet: { min: { w: 4, h: 3 }, recommended: { w: 8, h: 3 } },
  desktop: { min: { w: 4, h: 3 }, recommended: { w: 6, h: 3 } },
} as const;
