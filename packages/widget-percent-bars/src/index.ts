/** The 100 % bars (ADR 0193): how each category is composed, all at the same height. */
import type { LocalizedText, WidgetDefinition } from "@mixto/widgets";
import { SELECT_EVENT, SELECT_EVENT_DECLARATION } from "@mixto/widgets-kit/control";
import { z } from "zod";
import { load } from "./client";
import {
  DEFAULT_OPTIONS,
  MAX_CATEGORIES,
  MAX_SERIES,
  MIN_CATEGORIES,
  MIN_SERIES,
  ORIENTATIONS,
} from "./options";

const t = (es: string, en: string): LocalizedText => ({ es, en });
const DIMENSION_TYPES = ["text", "integer", "boolean", "date", "datetime"] as const;

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "percent-bars",
    version: 1,
    name: t("Barras al 100 %", "100% bars"),
    description: t(
      "Cómo se compone cada categoría: todas las barras miden lo mismo.",
      "How each category is made up: every bar has the same length.",
    ),
    icon: "chart-bars-percent",
    category: "composition",
    exports: [],
  },
  versions: {
    1: {
      size: {
        phone: { min: { w: 12, h: 3 }, recommended: { w: 12, h: 4 } },
        tablet: { min: { w: 4, h: 3 }, recommended: { w: 6, h: 4 } },
        desktop: { min: { w: 4, h: 3 }, recommended: { w: 6, h: 4 } },
      },
      data: {
        required: true,
        compare: false,
        slots: {
          category: {
            label: t("Categoría (una barra por cada una)", "Category (one bar each)"),
            min: 1,
            max: 1,
            roles: ["dimension"],
            types: DIMENSION_TYPES,
          },
          // With this slot, the series are its values and the first measure is used; without it,
          // each measure is a series.
          series: {
            label: t("Serie (los tramos de cada barra)", "Series (the segments of each bar)"),
            min: 0,
            max: 1,
            roles: ["dimension"],
            types: DIMENSION_TYPES,
          },
          values: {
            label: t("Valores", "Values"),
            min: 1,
            max: MAX_SERIES,
            roles: ["measure"],
            types: ["integer", "decimal", "float"],
          },
        },
        extra: {},
        // What each bar is 100 % of, and what each series makes over all the bars (ADR 0403).
        wholes: { bars: { category: 1 }, series: { series: 1 } },
      },
      // The click on a segment of a single row (ADR 0195 and 0205): its row and the field of its
      // measure.
      events: { [SELECT_EVENT]: SELECT_EVENT_DECLARATION },
      areas: null,
      options: z.strictObject({
        orientation: z.enum(ORIENTATIONS).default(DEFAULT_OPTIONS.orientation),
        showLegend: z.boolean().default(DEFAULT_OPTIONS.showLegend),
        showLabels: z.boolean().default(DEFAULT_OPTIONS.showLabels),
        maxCategories: z
          .number()
          .int()
          .min(MIN_CATEGORIES)
          .max(MAX_CATEGORIES)
          .default(DEFAULT_OPTIONS.maxCategories),
        maxSeries: z
          .number()
          .int()
          .min(MIN_SERIES)
          .max(MAX_SERIES)
          .default(DEFAULT_OPTIONS.maxSeries),
      }),
      optionLabels: {
        orientation: t("Sentido de las barras", "Bar direction"),
        showLegend: t("Mostrar la lista de series", "Show the list of series"),
        showLabels: t("Escribir el porcentaje en cada tramo", "Write the percent on each segment"),
        maxCategories: t(
          "Barras a la vista (el resto se junta)",
          "Bars shown (the rest are merged)",
        ),
        maxSeries: t("Series a la vista (el resto se junta)", "Series shown (the rest are merged)"),
      },
      valueLabels: {
        orientation: {
          horizontal: t("Acostadas", "Horizontal"),
          vertical: t("De pie", "Vertical"),
        },
      },
      // Configured on screen (ADR 0362).
      panel: {
        sections: [
          {
            label: t("Apariencia", "Appearance"),
            options: ["orientation", "showLegend", "showLabels", "maxCategories", "maxSeries"],
          },
        ],
        labels: {
          showLegend: t("Lista de series", "List of series"),
          showLabels: t("Porcentaje en cada tramo", "Percent on each segment"),
        },
      },
    },
  },
  upgrades: {},
  load,
};
