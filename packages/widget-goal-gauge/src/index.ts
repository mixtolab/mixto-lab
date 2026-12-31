/** The goal completion gauge (ADR 0173): a value over its goal, on an arc. */
import type { LocalizedText, SlotDeclaration, WidgetDefinition } from "@mixto/widgets";
import { ABBREVIATE, ACCENTS, FORMATS, MAX_DECIMALS } from "@mixto/widgets-kit/choices";
import { z } from "zod";
import { load } from "./client";

const t = (es: string, en: string): LocalizedText => ({ es, en });
const measure = (label: LocalizedText, min: number): SlotDeclaration => ({
  label,
  min,
  max: 1,
  roles: ["measure"],
  types: ["integer", "decimal", "float"],
});

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "goal-gauge",
    version: 1,
    name: t("Medidor de cumplimiento", "Goal gauge"),
    description: t(
      "Un valor contra su meta, en un arco que se llena.",
      "A value against its goal, on an arc that fills up.",
    ),
    icon: "gauge",
    category: "indicators",
    exports: [],
  },
  versions: {
    1: {
      size: {
        // A grid row measures 100 px in the factory theme: two fit the arc with its text.
        phone: { min: { w: 6, h: 2 }, recommended: { w: 6, h: 2 } },
        tablet: { min: { w: 4, h: 2 }, recommended: { w: 4, h: 2 } },
        desktop: { min: { w: 3, h: 2 }, recommended: { w: 3, h: 2 } },
      },
      data: {
        required: true,
        compare: false,
        slots: {
          value: measure(t("Valor", "Value"), 1),
          goal: { ...measure(t("Meta", "Goal"), 0), goalOf: { slot: "value" } },
        },
        extra: {},
      },
      events: {},
      areas: null,
      options: z.strictObject({
        goal: z.number().nullable().default(null),
        format: z.enum(FORMATS).default("auto"),
        decimals: z.number().int().min(0).max(MAX_DECIMALS).nullable().default(null),
        abbreviate: z.enum(ABBREVIATE).default("auto"),
        showValue: z.boolean().default(true),
        accent: z.enum(ACCENTS).default("chart1"),
        highlightReached: z.boolean().default(true),
      }),
      optionLabels: {
        goal: t("Meta escrita a mano", "Goal set by hand"),
        format: t("Formato del valor", "Value format"),
        decimals: t("Decimales (vacío: los de la columna)", "Decimals (empty: the column's)"),
        abbreviate: t("Abreviar el valor", "Abbreviate the value"),
        showValue: t("Mostrar el valor y la meta", "Show the value and the goal"),
        accent: t("Color del arco", "Arc color"),
        highlightReached: t("Marcar la meta cumplida", "Highlight a reached goal"),
      },
      valueLabels: {
        format: {
          auto: t("El de la columna", "The column's"),
          number: t("Número", "Number"),
          percent: t("Porcentaje", "Percent"),
          currency: t("Moneda", "Currency"),
        },
        abbreviate: {
          auto: t("Desde un millón", "From one million"),
          always: t("Siempre", "Always"),
          never: t("Nunca", "Never"),
        },
        accent: {
          chart1: t("Color 1 del tema", "Theme color 1"),
          chart2: t("Color 2 del tema", "Theme color 2"),
          chart3: t("Color 3 del tema", "Theme color 3"),
          chart4: t("Color 4 del tema", "Theme color 4"),
          chart5: t("Color 5 del tema", "Theme color 5"),
          chart6: t("Color 6 del tema", "Theme color 6"),
        },
      },
      // Configured on screen (ADR 0362).
      panel: {
        sections: [
          { label: t("Meta", "Goal"), options: ["goal", "highlightReached"] },
          { label: t("Apariencia", "Appearance"), options: ["accent", "showValue"] },
          { label: t("Números", "Numbers"), options: ["format", "decimals", "abbreviate"] },
        ],
        labels: {
          goal: t("Meta, si los datos no traen una", "Goal, if the data brings none"),
          showValue: t("Valor y meta", "Value and goal"),
          format: t("Formato", "Format"),
          decimals: t("Decimales", "Decimals"),
          abbreviate: t("Abreviar el valor", "Abbreviate the value"),
        },
      },
    },
  },
  upgrades: {},
  load,
};
