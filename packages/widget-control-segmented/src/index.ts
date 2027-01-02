/**
 * The segmented control (task 17 of F2, ADR 0195): a few options in a row, only one chosen. They
 * come from the control's data, from the candidates of a field variable, or are «sí» and «no» in a
 * boolean one. It writes the variable named by the interaction of its `change` event.
 */
import type { LocalizedText, WidgetDefinition } from "@mixto/widgets";
import { z } from "zod";
import { load } from "./client";
import { WRITES } from "./options";

const t = (es: string, en: string): LocalizedText => ({ es, en });
const KEYS = ["text", "integer", "decimal", "boolean", "date"] as const;

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "control-segmented",
    version: 1,
    name: t("Control segmentado", "Segmented control"),
    description: t(
      "Unas pocas opciones en una fila: elige una y filtra la página.",
      "A few options in a row: pick one and filter the page.",
    ),
    icon: "rows-3",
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
      data: {
        // A field variable or a boolean one bring their options: no data needed there.
        required: false,
        compare: false,
        slots: {
          value: {
            label: t("Valor de cada opción", "Value of each option"),
            min: 1,
            max: 1,
            roles: ["dimension"],
            types: KEYS,
          },
          label: {
            label: t("Texto de cada opción", "Text of each option"),
            min: 0,
            max: 1,
            roles: ["dimension"],
            types: ["text"],
          },
        },
        extra: {},
      },
      events: {
        change: {
          label: t("Al elegir", "On pick"),
          point: false,
          value: WRITES,
        },
      },
      areas: null,
      options: z.strictObject({
        showLabel: z.boolean().default(true),
        allowAll: z.boolean().default(true),
      }),
      optionLabels: {
        showLabel: t("Mostrar la etiqueta", "Show the label"),
        allowAll: t("Ofrecer «Todas» primero", "Offer “All” first"),
      },
      valueLabels: {},
      panel: {
        sections: [
          { label: t("Qué ofrece", "What it offers"), options: ["allowAll"] },
          { label: t("Etiqueta", "Label"), options: ["showLabel"] },
        ],
      },
    },
  },
  upgrades: {},
  load,
};
