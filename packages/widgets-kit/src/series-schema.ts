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
  COMPARED_STROKES,
  FILL_STRENGTHS,
  LINE_THICKNESSES,
  MARGINS,
  MARK_SIDES,
  MAX_AXIS_TITLE,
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

const side = z.enum(MARK_SIDES).default("left");

/** The marks of a chart with two value axes: each line and band says on which one (ADR 0348). */
export const TWO_AXES_MARK_OPTIONS = {
  ...MARK_OPTIONS,
  references: z
    .array(MARK_OPTIONS.references.unwrap().element.extend({ axis: side }))
    .max(MAX_MARKS)
    .default([]),
  valueBands: z
    .array(MARK_OPTIONS.valueBands.unwrap().element.extend({ axis: side }))
    .max(MAX_MARKS)
    .default([]),
} as const;

/** The labels and the names of the values that the axis of a mark adds. */
export const MARK_SIDE_LABELS: Readonly<Record<string, LocalizedText>> = {
  "references.*.axis": t("Eje", "Axis"),
  "valueBands.*.axis": t("Eje", "Axis"),
};

const SIDE_NAMES = {
  left: t("El de la izquierda", "The left one"),
  right: t("El de la derecha", "The right one"),
} as const satisfies Record<(typeof MARK_SIDES)[number], LocalizedText>;

export const MARK_SIDE_VALUE_LABELS = {
  "references.*.axis": SIDE_NAMES,
  "valueBands.*.axis": SIDE_NAMES,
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

/** What a person says of the two axes (`AxesChoice`, ADR 0339). */
export const AXES_OPTIONS = {
  axisMin: z.number().nullable().default(null),
  axisMax: z.number().nullable().default(null),
  valueTitle: z.string().max(MAX_AXIS_TITLE).default(""),
  showCategories: z.boolean().default(true),
  categoryTitle: z.string().max(MAX_AXIS_TITLE).default(""),
  gridLines: z.boolean().default(true),
} as const;

export const AXES_OPTION_LABELS = {
  axisMin: t(
    "Mínimo del eje de valores (vacío: automático)",
    "Value axis minimum (empty: automatic)",
  ),
  axisMax: t(
    "Máximo del eje de valores (vacío: automático)",
    "Value axis maximum (empty: automatic)",
  ),
  valueTitle: t("Título del eje de valores", "Value axis title"),
  showCategories: t(
    "Mostrar los nombres del eje horizontal",
    "Show the names of the horizontal axis",
  ),
  categoryTitle: t("Título del eje horizontal", "Horizontal axis title"),
  gridLines: t("Líneas de fondo", "Grid lines"),
} as const satisfies Record<keyof typeof AXES_OPTIONS, LocalizedText>;

const MARGIN = z.enum(MARGINS).default("auto");

/** The room a person leaves around a drawing (`MarginsChoice`, ADR 0339). */
export const MARGIN_OPTIONS = {
  marginTop: MARGIN,
  marginBottom: MARGIN,
  marginLeft: MARGIN,
  marginRight: MARGIN,
} as const;

export const MARGIN_OPTION_LABELS = {
  marginTop: t("Espacio sobre el dibujo", "Room over the drawing"),
  marginBottom: t("Espacio bajo el dibujo", "Room under the drawing"),
  marginLeft: t("Espacio a la izquierda del dibujo", "Room at the left of the drawing"),
  marginRight: t("Espacio a la derecha del dibujo", "Room at the right of the drawing"),
} as const satisfies Record<keyof typeof MARGIN_OPTIONS, LocalizedText>;

const MARGIN_NAMES = {
  auto: t("Automático", "Automatic"),
  none: t("Sin espacio", "No room"),
  tiny: t("Muy chico", "Very small"),
  small: t("Chico", "Small"),
  medium: t("Mediano", "Medium"),
  large: t("Grande", "Large"),
  huge: t("Muy grande", "Very large"),
} as const satisfies Record<(typeof MARGINS)[number], LocalizedText>;

export const MARGIN_VALUE_LABELS = {
  marginTop: MARGIN_NAMES,
  marginBottom: MARGIN_NAMES,
  marginLeft: MARGIN_NAMES,
  marginRight: MARGIN_NAMES,
} as const satisfies Record<keyof typeof MARGIN_OPTIONS, typeof MARGIN_NAMES>;

/** The names of the series of a slot, in their order; empty, that of the column. */
export const NAMES = z.array(z.string().max(MAX_SERIES_NAME)).max(MAX_SERIES).default([]);

/** The colors of the series of a slot, in their order (ADR 0329). */
export const COLORS = z.array(z.enum(SERIES_COLORS)).max(MAX_SERIES).default([]);

/** The marks in the panel (ADR 0329), for any widget whose `axis` slot is the axis they go on. */
export const MARKS_SECTION = {
  label: t("Metas y referencias", "Goals and references"),
  options: ["references", "valueBands", "periodBands", "annotations"],
};
export const MARKS_PANEL = {
  labels: {
    "references.*.kind": t("De dónde sale", "Where it comes from"),
    "references.*.value": t("Valor", "Value"),
    "periodBands.*.from": t("Desde", "From"),
    "periodBands.*.to": t("Hasta", "To"),
    "annotations.*.at": t("Punto del eje", "Point of the axis"),
  },
  add: {
    references: t("Agregar línea de referencia", "Add a reference line"),
    valueBands: t("Agregar banda de valores", "Add a band of values"),
    periodBands: t("Agregar banda en el eje", "Add a band on the axis"),
    annotations: t("Agregar anotación", "Add an annotation"),
  },
  when: { "references.*.value": { option: "references.*.kind", is: "value" } },
  slotValues: {
    "periodBands.*.from": "axis",
    "periodBands.*.to": "axis",
    "annotations.*.at": "axis",
  },
} as const;

/** The name of `smooth`, in every widget that draws a line. */
export const SMOOTH_LABEL = t(
  "Líneas curvas entre los puntos",
  "Lines that curve between their points",
);

/** The names of each color of a series, for `valueLabels`. */
export const COLOR_VALUE_LABELS = {
  auto: t("El de su lugar", "That of its place"),
  ...ACCENT_VALUE_LABELS,
} as const satisfies Record<(typeof SERIES_COLORS)[number], LocalizedText>;

/** How the lines look, all of them (`LineLook`, ADR 0339). */
export const LINE_LOOK_OPTIONS = {
  thickness: z.enum(LINE_THICKNESSES).default("normal"),
  areaStrength: z.enum(FILL_STRENGTHS).default("soft"),
  showPoints: z.boolean().default(false),
  comparedColor: z.enum(SERIES_COLORS).default("auto"),
  comparedStroke: z.enum(COMPARED_STROKES).default("solid"),
} as const;

export const LINE_LOOK_OPTION_LABELS = {
  thickness: t("Grosor de las líneas", "Line thickness"),
  areaStrength: t("Intensidad del relleno", "Fill strength"),
  showPoints: t("Marcar cada valor con un punto", "Mark each value with a point"),
  comparedColor: t("Color de la línea de comparación", "Color of the comparison line"),
  comparedStroke: t("Trazo de la línea de comparación", "Stroke of the comparison line"),
} as const satisfies Record<keyof typeof LINE_LOOK_OPTIONS, LocalizedText>;

export const LINE_LOOK_VALUE_LABELS = {
  thickness: {
    thin: t("Fino", "Thin"),
    normal: t("Normal", "Normal"),
    thick: t("Grueso", "Thick"),
  },
  areaStrength: {
    soft: t("Suave", "Soft"),
    medium: t("Media", "Medium"),
    strong: t("Fuerte", "Strong"),
  },
  comparedColor: { ...COLOR_VALUE_LABELS, auto: t("Automático", "Automatic") },
  comparedStroke: { solid: t("Continuo", "Solid"), dashed: t("Punteado", "Dashed") },
} as const;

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

/** With its figures over and under it, a plot needs one more row to have the height of before. */
export const FIGURES_SIZE = {
  phone: { min: { w: 12, h: 3 }, recommended: { w: 12, h: 4 } },
  tablet: { min: { w: 4, h: 3 }, recommended: { w: 8, h: 4 } },
  desktop: { min: { w: 4, h: 3 }, recommended: { w: 6, h: 4 } },
} as const;
