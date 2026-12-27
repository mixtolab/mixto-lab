/** El número destacado con texto (ADR 0209): una cifra grande y, debajo, lo que la explica. */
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
        // Dos filas de 100 px en tableta y escritorio: la cifra y unos cuatro renglones de texto,
        // como la tarjeta a su lado. En teléfono va a lo ancho, el texto ocupa menos renglones y
        // una fila basta: la celda crece hasta su contenido (ADR 0173, regla 2 de diseño).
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
    },
  },
  upgrades: {},
  load,
};
