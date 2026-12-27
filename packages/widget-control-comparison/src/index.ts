/**
 * El alternador de comparación (tarea 17 de F2, ADR 0195): con qué período se compara la página.
 * Escribe una variable `comparison`, la que leen las formas que comparan (`compare.against`).
 */
import type { LocalizedText, WidgetDefinition } from "@mixto/widgets";
import { z } from "zod";
import { load } from "./client";
import { COMPARISONS } from "./options";

const t = (es: string, en: string): LocalizedText => ({ es, en });

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "control-comparison",
    version: 1,
    name: t("Comparación", "Comparison"),
    description: t(
      "Compara la página con el período anterior o con el año anterior, o no compares.",
      "Compare the page with the previous period or the previous year, or don't compare.",
    ),
    icon: "git-compare",
    category: "controls",
    exports: [],
  },
  versions: {
    1: {
      size: {
        phone: { min: { w: 6, h: 1 }, recommended: { w: 6, h: 2 } },
        tablet: { min: { w: 4, h: 1 }, recommended: { w: 4, h: 1 } },
        desktop: { min: { w: 3, h: 1 }, recommended: { w: 4, h: 1 } },
      },
      data: null,
      events: {
        change: { label: t("Al elegir", "On pick"), point: false, value: ["comparison"] },
      },
      areas: null,
      options: z.strictObject({
        choices: z
          .array(z.enum(COMPARISONS))
          .min(1)
          .max(COMPARISONS.length)
          .default([...COMPARISONS]),
        showLabel: z.boolean().default(true),
      }),
      optionLabels: {
        choices: t("Qué ofrece", "What it offers"),
        showLabel: t("Mostrar la etiqueta", "Show the label"),
      },
      valueLabels: {
        "choices.*": {
          none: t("Sin comparar", "No comparison"),
          previous_period: t("Período anterior", "Previous period"),
          previous_year: t("Año anterior", "Previous year"),
        },
      },
    },
  },
  upgrades: {},
  load,
};
