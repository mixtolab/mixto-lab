/**
 * The bullet indicator (ADR 0209): a value as a bar, its goal as a stripe and, in the background,
 * the ranges that say whether the value is bad, fair or good.
 */
import type { LocalizedText, SlotDeclaration, WidgetDefinition } from "@mixto/widgets";
import { ACCENTS, GOOD_WHEN } from "@mixto/widgets-kit/choices";
import {
  ABBREVIATE_VALUE_LABELS,
  ACCENT_VALUE_LABELS,
  FORMAT_VALUE_LABELS,
  GOOD_WHEN_VALUE_LABELS,
} from "@mixto/widgets-kit/option-labels";
import { FORM_FIELDS } from "@mixto/widgets-kit/series-schema";
import { z } from "zod";
import { load } from "./client";
import { MAX_RANGES } from "./scale";

const t = (es: string, en: string): LocalizedText => ({ es, en });
const measures = (label: LocalizedText, min: number, max: number): SlotDeclaration => ({
  label,
  min,
  max,
  roles: ["measure"],
  types: ["integer", "decimal", "float"],
});

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "bullet-chart",
    version: 1,
    name: t("Indicador con viñeta", "Bullet chart"),
    description: t(
      "Un valor como barra, contra su meta, sobre los rangos que dicen si es malo, regular o bueno.",
      "A value as a bar, against its goal, over the ranges that say whether it is poor, fair or good.",
    ),
    icon: "chart-bar-big",
    category: "indicators",
    exports: [],
  },
  versions: {
    1: {
      size: {
        // A grid row measures 100 px in the factory theme: two fit the figure, the drawing, the
        // scale and the goal. It asks for more width than the card: the bar is read by its length.
        phone: { min: { w: 6, h: 2 }, recommended: { w: 12, h: 2 } },
        tablet: { min: { w: 4, h: 2 }, recommended: { w: 6, h: 2 } },
        desktop: { min: { w: 3, h: 2 }, recommended: { w: 4, h: 2 } },
      },
      data: {
        required: true,
        compare: false,
        slots: {
          value: measures(t("Valor", "Value"), 1, 1),
          goal: { ...measures(t("Meta", "Goal"), 0, 1), goalOf: { slot: "value" } },
          ranges: measures(
            t("Límites de los rangos, de menor a mayor", "Range limits, from low to high"),
            0,
            MAX_RANGES,
          ),
        },
        extra: {},
      },
      events: {},
      areas: null,
      options: z.strictObject({
        goal: z.number().nullable().default(null),
        ranges: z.array(z.number()).max(MAX_RANGES).default([]),
        ...FORM_FIELDS,
        goodWhen: z.enum(GOOD_WHEN).default("up"),
        accent: z.enum(ACCENTS).default("chart1"),
        highlightReached: z.boolean().default(true),
        showGoal: z.boolean().default(true),
        showScale: z.boolean().default(true),
      }),
      optionLabels: {
        goal: t("Meta escrita a mano", "Goal set by hand"),
        ranges: t(
          "Límites de los rangos escritos a mano (hasta tres)",
          "Range limits set by hand (up to three)",
        ),
        format: t("Formato del valor", "Value format"),
        decimals: t("Decimales (vacío: los de la columna)", "Decimals (empty: the column's)"),
        abbreviate: t("Abreviar el valor", "Abbreviate the value"),
        goodWhen: t("Qué dirección es buena", "Which direction is good"),
        accent: t("Color de la barra", "Bar color"),
        highlightReached: t("Marcar la meta cumplida", "Highlight a reached goal"),
        showGoal: t("Mostrar el avance hacia la meta", "Show the progress toward the goal"),
        showScale: t(
          "Mostrar el comienzo y el final de la escala",
          "Show where the scale starts and ends",
        ),
      },
      valueLabels: {
        format: FORMAT_VALUE_LABELS,
        abbreviate: ABBREVIATE_VALUE_LABELS,
        goodWhen: GOOD_WHEN_VALUE_LABELS,
        accent: ACCENT_VALUE_LABELS,
      },
    },
  },
  upgrades: {},
  load,
};
