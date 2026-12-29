/**
 * Línea y área (ADR 0192): una o más medidas sobre un eje de fechas o de categorías. La proyección,
 * las líneas de referencia, las bandas y las anotaciones son capacidades de este tipo, no tipos
 * aparte.
 */
import type {
  DataDeclaration,
  LocalizedText,
  WidgetDefinition,
  WidgetVersion,
} from "@mixto/widgets";
import { PERIOD_OPTION_LABELS, PERIOD_OPTIONS } from "@mixto/widgets-kit/comparison-schema";
import { SELECT_EVENT, SELECT_EVENT_DECLARATION } from "@mixto/widgets-kit/control";
import { MAX_SERIES, SERIES_TONES } from "@mixto/widgets-kit/series";
import {
  ABBREVIATE_VALUE_LABELS,
  AXIS_SLOT,
  FORM_FIELDS,
  FORMAT_VALUE_LABELS,
  MARK_OPTION_LABELS,
  MARK_OPTIONS,
  MARK_VALUE_LABELS,
  measuresSlot,
  NAMES,
  SERIES_SIZE,
} from "@mixto/widgets-kit/series-schema";
import { z } from "zod";
import { load } from "./client";
import { AREAS } from "./options";

const t = (es: string, en: string): LocalizedText => ({ es, en });
const OPTIONS = z.strictObject({
  area: z.enum(AREAS).default("none"),
  names: NAMES,
  showLegend: z.boolean().default(true),
  ...FORM_FIELDS,
  ...MARK_OPTIONS,
});
const OPTIONS_V2 = OPTIONS.extend({
  area: z.enum(AREAS).default("filled"),
  showCompared: z.boolean().default(true),
  ...PERIOD_OPTIONS,
});

const DATA: DataDeclaration = {
  required: true,
  // Comparar con otro período llega en la versión 2 (ADR 0264).
  compare: false,
  slots: {
    axis: AXIS_SLOT,
    values: measuresSlot(t("Valores", "Values"), 1),
    projection: measuresSlot(t("Proyección de cada valor", "Projection of each value"), 0),
  },
  extra: {},
};

/** La versión 1: sin comparación. Su copia congelada no cambia. */
const v1: WidgetVersion = {
  size: SERIES_SIZE,
  data: DATA,
  // Un clic en un punto o en una categoría (ADR 0205), desde la versión 1.
  events: { [SELECT_EVENT]: SELECT_EVENT_DECLARATION },
  areas: null,
  options: OPTIONS,
  optionLabels: {
    area: t("Relleno bajo las líneas", "Fill under the lines"),
    names: t(
      "Nombre de cada serie, en el orden de los valores (vacío: el de la columna)",
      "Name of each series, in the order of the values (empty: the column's)",
    ),
    showLegend: t("Mostrar la leyenda", "Show the legend"),
    format: t("Formato de los valores", "Value format"),
    decimals: t("Decimales (vacío: los de la columna)", "Decimals (empty: the column's)"),
    abbreviate: t("Abreviar los valores del eje", "Abbreviate the axis values"),
    ...MARK_OPTION_LABELS,
  },
  valueLabels: {
    area: {
      none: t("Sin relleno", "No fill"),
      filled: t("Rellenas", "Filled"),
      stacked: t("Apiladas y rellenas", "Stacked and filled"),
    },
    format: FORMAT_VALUE_LABELS,
    abbreviate: ABBREVIATE_VALUE_LABELS,
    ...MARK_VALUE_LABELS,
  },
};

/** La versión 2 (ADR 0264) compara con otro período y rellena bajo las líneas si no se dice otra cosa. */
const v2: WidgetVersion = {
  ...v1,
  data: { ...DATA, compare: true },
  options: OPTIONS_V2,
  optionLabels: {
    ...v1.optionLabels,
    ...PERIOD_OPTION_LABELS,
    showCompared: t("Dibujar la línea de la comparación", "Draw the comparison line"),
  },
  askOnAdd: { compare: ["showCompared", "showPeriods"] },
};

/**
 * Version 3 (ADR 0296): a series may be a quiet gray to compare against or a dashed goal, lines
 * say their last value, and the axis fits the data.
 */
const v3: WidgetVersion = {
  ...v2,
  options: OPTIONS_V2.extend({
    styles: z.array(z.enum(SERIES_TONES)).max(MAX_SERIES).default([]),
    endValues: z.boolean().default(true),
    fromZero: z.boolean().default(false),
  }),
  optionLabels: {
    ...v2.optionLabels,
    styles: t(
      "Cómo se dibuja cada serie, en el orden de los valores",
      "How each series is drawn, in the order of the values",
    ),
    endValues: t("Escribir el último valor de cada línea", "Write the last value of each line"),
    fromZero: t("El eje empieza en cero", "The axis starts at zero"),
  },
  valueLabels: {
    ...v2.valueLabels,
    "styles.*": {
      solid: t("Con su color", "In its color"),
      muted: t("Gris, para comparar", "Gray, to compare against"),
      target: t("Punteada, como meta", "Dashed, as a goal"),
    },
  },
};

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "line-chart",
    version: 3,
    name: t("Línea y área", "Line and area"),
    description: t(
      "Una o más medidas a lo largo de un eje de fechas o de categorías, con proyección, referencias, bandas y anotaciones.",
      "One or more measures along a date or category axis, with projection, references, bands and annotations.",
    ),
    icon: "chart-line",
    category: "series",
    exports: [],
  },
  versions: { 1: v1, 2: v2, 3: v3 },
  // Una línea de la versión 1 sin relleno elegido lo sigue sin: en la 2 se rellena por defecto.
  upgrades: {
    1: (previous) => ({
      ...previous,
      options: { area: "none", ...previous.options },
    }),
    // A chart made before keeps its axis from zero and no values at the ends.
    2: (previous) => ({
      ...previous,
      options: { endValues: false, fromZero: true, ...previous.options },
    }),
  },
  load,
};
