/** The highlighted number with text (ADR 0209): a large figure and, below, what explains it. */
import type { LocalizedText, WidgetDefinition } from "@mixto/widgets";
import { ABBREVIATE_VALUE_LABELS, FORMAT_VALUE_LABELS } from "@mixto/widgets-kit/option-labels";
import { FORM_FIELDS } from "@mixto/widgets-kit/series-schema";
import { z } from "zod";
import { load } from "./client";
import { ALIGNS, MAX_TEXT_LENGTH } from "./options";

const t = (es: string, en: string): LocalizedText => ({ es, en });

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "highlight-number",
    version: 1,
    name: t("Número destacado con texto", "Highlighted number with text"),
    description: t(
      "Una cifra grande y, debajo, un texto corto que dice qué es o por qué importa.",
      "A large figure and, below it, a short text that says what it is or why it matters.",
    ),
    icon: "text-quote",
    category: "indicators",
    exports: [],
  },
  versions: {
    1: {
      size: {
        // Two rows of 100 px on tablet and desktop: the figure and some four lines of text, like
        // the card at its side. On a phone it goes full width, the text takes fewer lines and one
        // row is enough: the cell grows to its content (ADR 0173, design rule 2).
        phone: { min: { w: 6, h: 1 }, recommended: { w: 12, h: 1 } },
        tablet: { min: { w: 3, h: 1 }, recommended: { w: 4, h: 2 } },
        desktop: { min: { w: 2, h: 1 }, recommended: { w: 3, h: 2 } },
      },
      data: {
        required: true,
        compare: false,
        slots: {
          value: {
            label: t("Valor", "Value"),
            min: 1,
            max: 1,
            roles: ["measure"],
            types: ["integer", "decimal", "float"],
          },
        },
        extra: {},
      },
      events: {},
      areas: null,
      options: z.strictObject({
        text: z.string().max(MAX_TEXT_LENGTH).default(""),
        ...FORM_FIELDS,
        align: z.enum(ALIGNS).default("start"),
      }),
      optionLabels: {
        text: t("Texto debajo de la cifra", "Text below the figure"),
        format: t("Formato del valor", "Value format"),
        decimals: t("Decimales (vacío: los de la columna)", "Decimals (empty: the column's)"),
        abbreviate: t("Abreviar el valor", "Abbreviate the value"),
        align: t("Alineación", "Alignment"),
      },
      valueLabels: {
        format: FORMAT_VALUE_LABELS,
        abbreviate: ABBREVIATE_VALUE_LABELS,
        align: { start: t("Al comienzo", "At the start"), center: t("Al centro", "Centered") },
      },
      panel: {
        sections: [
          { label: t("Texto", "Text"), options: ["text", "align"] },
          { label: t("Números", "Numbers"), options: ["format", "decimals", "abbreviate"] },
        ],
        labels: {
          text: t("Bajo la cifra", "Under the figure"),
          format: t("Formato", "Format"),
          decimals: t("Decimales", "Decimals"),
          abbreviate: t("Abreviar", "Abbreviate"),
        },
        empty: { text: t("Solo la cifra", "Only the figure") },
        multiline: ["text"],
      },
    },
  },
  upgrades: {},
  load,
};
