/**
 * Barras (ADR 0192): agrupadas, apiladas o de lado, sobre un eje de fechas o de categorías. Las
 * líneas de referencia, las bandas y las anotaciones son capacidades de este tipo.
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

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "bar-chart",
    version: 1,
    name: t("Barras", "Bars"),
    description: t(
      "Una o más medidas por categoría o por fecha, agrupadas, apiladas o de lado, con referencias, bandas y anotaciones.",
      "One or more measures by category or by date, grouped, stacked or sideways, with references, bands and annotations.",
    ),
    icon: "chart-bar",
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
          values: measuresSlot(t("Valores", "Values"), 1),
        },
        extra: {},
      },
      // Un clic en un punto o en una categoría (ADR 0205), desde la versión 1.
      events: { [SELECT_EVENT]: SELECT_EVENT_DECLARATION },
      areas: null,
      options: z.strictObject({
        stacked: z.boolean().default(false),
        horizontal: z.boolean().default(false),
        names: NAMES,
        showLegend: z.boolean().default(true),
        ...FORM_FIELDS,
        ...MARK_OPTIONS,
      }),
      optionLabels: {
        stacked: t("Apilar las series", "Stack the series"),
        horizontal: t("Barras de lado", "Sideways bars"),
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
        format: FORMAT_VALUE_LABELS,
        abbreviate: ABBREVIATE_VALUE_LABELS,
        ...MARK_VALUE_LABELS,
      },
    },
  },
  upgrades: {},
  load,
};
