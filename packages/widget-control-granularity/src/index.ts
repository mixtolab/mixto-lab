/**
 * El selector de granularidad (tarea 17 de F2, ADR 0195): de a cuánto tiempo se agrupa la página
 * (hora, día, semana, mes…). Escribe una variable `granularity`, que la forma de cada widget usa
 * para agrupar sus fechas.
 */
import type { LocalizedText, WidgetDefinition } from "@mixto/widgets";
import { z } from "zod";
import { load } from "./client";
import { DEFAULT_GRAINS, GRAINS } from "./options";

const t = (es: string, en: string): LocalizedText => ({ es, en });

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "control-granularity",
    version: 1,
    name: t("Granularidad", "Granularity"),
    description: t(
      "Elige si la página agrupa por hora, día, semana o mes.",
      "Choose whether the page groups by hour, day, week or month.",
    ),
    icon: "calendar-range",
    category: "controls",
    exports: [],
  },
  versions: {
    1: {
      size: {
        phone: { min: { w: 6, h: 1 }, recommended: { w: 6, h: 1 } },
        tablet: { min: { w: 3, h: 1 }, recommended: { w: 4, h: 1 } },
        desktop: { min: { w: 3, h: 1 }, recommended: { w: 4, h: 1 } },
      },
      data: null,
      events: {
        change: { label: t("Al elegir", "On pick"), point: false, value: ["granularity"] },
      },
      areas: null,
      options: z.strictObject({
        grains: z
          .array(z.enum(GRAINS))
          .min(1)
          .max(GRAINS.length)
          .default([...DEFAULT_GRAINS]),
        showLabel: z.boolean().default(true),
      }),
      optionLabels: {
        grains: t("Qué granularidades ofrece", "Which granularities it offers"),
        showLabel: t("Mostrar la etiqueta", "Show the label"),
      },
      valueLabels: {
        "grains.*": {
          hour: t("Hora", "Hour"),
          day: t("Día", "Day"),
          week: t("Semana", "Week"),
          month: t("Mes", "Month"),
          quarter: t("Trimestre", "Quarter"),
          year: t("Año", "Year"),
        },
      },
    },
  },
  upgrades: {},
  load,
};
