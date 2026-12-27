/**
 * Combinado de dos ejes (ADR 0192): barras sobre el eje de la izquierda y líneas sobre el de la
 * derecha, cada uno con su forma. La proyección de las líneas, las líneas de referencia, las bandas
 * y las anotaciones son capacidades de este tipo.
 */
import type { LocalizedText, WidgetDefinition } from "@mixto/widgets";
import { SELECT_EVENT, SELECT_EVENT_DECLARATION } from "@mixto/widgets-kit/control";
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

const t = (es: string, en: string): LocalizedText => ({ es, en });
const SIDES = [
  ["left", t("izquierda (barras)", "left (bars)")],
  ["right", t("derecha (líneas)", "right (lines)")],
] as const;

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "combo-chart",
    version: 1,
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
    1: {
      size: SERIES_SIZE,
      data: {
        required: true,
        // La comparación de período llega con otro cambio (ADR 0192, «La comparación»).
        compare: false,
        slots: {
          axis: AXIS_SLOT,
          bars: measuresSlot(t("Barras (eje de la izquierda)", "Bars (left axis)"), 1),
          lines: measuresSlot(t("Líneas (eje de la derecha)", "Lines (right axis)"), 1),
          projection: measuresSlot(t("Proyección de cada línea", "Projection of each line"), 0),
        },
        extra: {},
      },
      // Un clic en un punto o en una categoría (ADR 0205), desde la versión 1.
      events: { [SELECT_EVENT]: SELECT_EVENT_DECLARATION },
      areas: null,
      options: z.strictObject({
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
      }),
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
            [
              `${side}Format`,
              t(`Formato del eje de la ${name.es}`, `Format of the ${name.en} axis`),
            ],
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
    },
  },
  upgrades: {},
  load,
};
