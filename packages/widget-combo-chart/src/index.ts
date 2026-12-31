/**
 * Two-axis combo (ADR 0192): bars on the left axis and lines on the right one, each with its shape.
 * The projection of the lines, reference lines, bands and annotations are capabilities of this
 * type.
 */
import type { LocalizedText, WidgetDefinition, WidgetVersion } from "@mixto/widgets";
import { SELECT_EVENT, SELECT_EVENT_DECLARATION } from "@mixto/widgets-kit/control";
import {
  ABBREVIATE_VALUE_LABELS,
  AXIS_SLOT,
  FORM_FIELDS,
  FORMAT_VALUE_LABELS,
  MARK_OPTION_LABELS,
  MARK_OPTIONS,
  MARK_SIDE_LABELS,
  MARK_SIDE_VALUE_LABELS,
  MARK_VALUE_LABELS,
  MARKS_PANEL,
  MARKS_SECTION,
  measuresSlot,
  NAMES,
  SERIES_SIZE,
  SMOOTH_LABEL,
  TWO_AXES_MARK_OPTIONS,
} from "@mixto/widgets-kit/series-schema";
import { z } from "zod";
import { load } from "./client";

const t = (es: string, en: string): LocalizedText => ({ es, en });
const SIDES = [
  ["left", t("izquierda (barras)", "left (bars)")],
  ["right", t("derecha (líneas)", "right (lines)")],
] as const;

const OPTIONS = z.strictObject({
  stacked: z.boolean().default(false),
  barNames: NAMES,
  lineNames: NAMES,
  showLegend: z.boolean().default(true),
  leftFormat: FORM_FIELDS.format,
  leftDecimals: FORM_FIELDS.decimals,
  leftAbbreviate: FORM_FIELDS.abbreviate,
  rightFormat: FORM_FIELDS.format,
  rightDecimals: FORM_FIELDS.decimals,
  rightAbbreviate: FORM_FIELDS.abbreviate,
  ...MARK_OPTIONS,
});

/** Version 1: its lines are always straight. Its frozen copy does not change. */
const v1: WidgetVersion = {
  size: SERIES_SIZE,
  data: {
    required: true,
    // Period comparison arrives with another change (ADR 0192, «The period comparison»).
    compare: false,
    slots: {
      axis: AXIS_SLOT,
      bars: measuresSlot(t("Barras (eje de la izquierda)", "Bars (left axis)"), 1),
      lines: measuresSlot(t("Líneas (eje de la derecha)", "Lines (right axis)"), 1),
      projection: measuresSlot(t("Proyección de cada línea", "Projection of each line"), 0),
    },
    extra: {},
  },
  // A click on a point or a category (ADR 0205), since version 1.
  events: { [SELECT_EVENT]: SELECT_EVENT_DECLARATION },
  areas: null,
  options: OPTIONS,
  optionLabels: {
    stacked: t("Apilar las barras", "Stack the bars"),
    barNames: t(
      "Nombre de cada barra, en el orden de su ranura (vacío: el de la columna)",
      "Name of each bar, in the order of its slot (empty: the column's)",
    ),
    lineNames: t(
      "Nombre de cada línea, en el orden de su ranura (vacío: el de la columna)",
      "Name of each line, in the order of its slot (empty: the column's)",
    ),
    showLegend: t("Mostrar la leyenda", "Show the legend"),
    ...Object.fromEntries(
      SIDES.flatMap(([side, name]) => [
        [`${side}Format`, t(`Formato del eje de la ${name.es}`, `Format of the ${name.en} axis`)],
        [
          `${side}Decimals`,
          t(
            `Decimales del eje de la ${name.es} (vacío: los de la columna)`,
            `Decimals of the ${name.en} axis (empty: the column's)`,
          ),
        ],
        [
          `${side}Abbreviate`,
          t(`Abreviar el eje de la ${name.es}`, `Abbreviate the ${name.en} axis`),
        ],
      ]),
    ),
    ...MARK_OPTION_LABELS,
  },
  valueLabels: {
    leftFormat: FORMAT_VALUE_LABELS,
    rightFormat: FORMAT_VALUE_LABELS,
    leftAbbreviate: ABBREVIATE_VALUE_LABELS,
    rightAbbreviate: ABBREVIATE_VALUE_LABELS,
    ...MARK_VALUE_LABELS,
  },
};

/** Version 2 (ADR 0339): the lines curve between their points, or not. */
const v2: WidgetVersion = {
  ...v1,
  options: OPTIONS.extend({ smooth: z.boolean().default(true) }),
  optionLabels: { ...v1.optionLabels, smooth: SMOOTH_LABEL },
  panel: {
    sections: [
      { label: t("Apariencia", "Appearance"), options: ["smooth", "stacked", "showLegend"] },
      {
        label: t("Eje de la izquierda (barras)", "Left axis (bars)"),
        options: ["leftFormat", "leftDecimals", "leftAbbreviate"],
      },
      {
        label: t("Eje de la derecha (líneas)", "Right axis (lines)"),
        options: ["rightFormat", "rightDecimals", "rightAbbreviate"],
      },
      MARKS_SECTION,
    ],
    code: ["barNames", "lineNames"],
    labels: {
      ...MARKS_PANEL.labels,
      showLegend: t("Leyenda", "Legend"),
      barNames: t("nombre de cada barra", "name of each bar"),
      lineNames: t("nombre de cada línea", "name of each line"),
      ...Object.fromEntries(
        SIDES.flatMap(([side]) => [
          [`${side}Format`, t("Formato", "Format")],
          [`${side}Decimals`, t("Decimales", "Decimals")],
          [`${side}Abbreviate`, t("Abreviar los valores", "Abbreviate the values")],
        ]),
      ),
    },
    add: MARKS_PANEL.add,
    when: MARKS_PANEL.when,
    slotValues: MARKS_PANEL.slotValues,
  },
};

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "combo-chart",
    version: 3,
    name: t("Combinado de dos ejes", "Two-axis combined chart"),
    description: t(
      "Barras sobre un eje y líneas sobre otro, cada uno con su forma, con proyección, referencias, bandas y anotaciones.",
      "Bars on one axis and lines on another, each with its own format, with projection, references, bands and annotations.",
    ),
    icon: "chart-combo",
    category: "series",
    exports: [],
  },
  versions: {
    1: v1,
    2: v2,
    // Version 3 (ADR 0347): each reference line and value band says its axis.
    3: {
      ...v2,
      options: OPTIONS.extend({ smooth: z.boolean().default(true), ...TWO_AXES_MARK_OPTIONS }),
      optionLabels: { ...v2.optionLabels, ...MARK_SIDE_LABELS },
      valueLabels: { ...v2.valueLabels, ...MARK_SIDE_VALUE_LABELS },
    },
  },
  // One made before keeps its straight lines.
  upgrades: {
    1: (previous) => ({ ...previous, options: { smooth: false, ...previous.options } }),
    // A mark made before has no axis: it goes on the left one, as it was drawn.
    2: (previous) => previous,
  },
  load,
};
