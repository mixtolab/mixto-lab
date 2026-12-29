/**
 * El alternador de comparación (tarea 17 de F2, ADR 0195): con qué período se compara la página.
 * Escribe una variable `comparison`, la que leen las formas que comparan (`compare.against`).
 * Since version 2 it can also be drawn as one switch (ADR 0297).
 */
import type { LocalizedText, WidgetDefinition, WidgetVersion } from "@mixto/widgets";
import { z } from "zod";
import { load } from "./client";
import { COMPARISONS, LOOKS, SWITCH_TARGETS } from "./options";

const t = (es: string, en: string): LocalizedText => ({ es, en });

const optionsV1 = z.strictObject({
  choices: z
    .array(z.enum(COMPARISONS))
    .min(1)
    .max(COMPARISONS.length)
    .default([...COMPARISONS]),
  showLabel: z.boolean().default(true),
});

const optionsV2 = optionsV1.extend({
  look: z.enum(LOOKS).default("segments"),
  switchTo: z.enum(SWITCH_TARGETS).default("previous_year"),
});

const targets = {
  previous_period: t("Período anterior", "Previous period"),
  previous_year: t("Año anterior", "Previous year"),
};

/** What both versions share; they differ only in their options. */
const base = {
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
} satisfies Partial<WidgetVersion>;

const optionLabels = {
  choices: t("Qué ofrece", "What it offers"),
  showLabel: t("Mostrar la etiqueta", "Show the label"),
};

const valueLabels = {
  "choices.*": { none: t("Sin comparar", "No comparison"), ...targets },
};

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "control-comparison",
    version: 2,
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
    1: { ...base, options: optionsV1, optionLabels, valueLabels },
    2: {
      ...base,
      options: optionsV2,
      optionLabels: {
        ...optionLabels,
        look: t("Cómo se ve", "Appearance"),
        switchTo: t("El interruptor compara con", "The switch compares with"),
      },
      valueLabels: {
        ...valueLabels,
        look: {
          segments: t("Opciones en fila", "Choices in a row"),
          switch: t("Interruptor", "Switch"),
        },
        switchTo: targets,
      },
    },
  },
  upgrades: {
    // What was built before keeps its row of choices.
    1: (previous) => ({
      ...previous,
      options: { look: "segments", switchTo: "previous_year", ...previous.options },
    }),
  },
  load,
};
