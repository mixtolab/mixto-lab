/**
 * El texto (tarea 18 de F2, ADR 0208): párrafos, títulos y listas, con negrita, cursiva y valores
 * de los datos. Se guarda como bloques, nunca como HTML ni como Markdown: no hay nada que
 * interpretar, así que no hay nada que pueda correr. Un valor es una referencia a un campo
 * (`optionFieldRef`), no una plantilla (ADR 0151, «Para las tareas que siguen»).
 */

import { DATASET_COLUMN_TYPES } from "@mixto/core";
import type { LocalizedText, WidgetDefinition } from "@mixto/widgets";
import { optionFieldRef } from "@mixto/widgets";
import { z } from "zod";
import { load } from "./client";
import { BLOCKS_MAX, ITEMS_MAX, RUN_TEXT_MAX, RUNS_MAX, VALUES_MAX } from "./options";

const t = (es: string, en: string): LocalizedText => ({ es, en });

const run = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("text"),
    text: z.string().min(1).max(RUN_TEXT_MAX),
    bold: z.boolean().default(false),
    italic: z.boolean().default(false),
  }),
  z.strictObject({ kind: z.literal("value"), field: optionFieldRef() }),
]);

const line = z.array(run).min(1).max(RUNS_MAX);

const block = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("paragraph"), content: line }),
  z.strictObject({ kind: z.literal("heading"), content: line }),
  z.strictObject({
    kind: z.literal("list"),
    ordered: z.boolean().default(false),
    items: z.array(line).min(1).max(ITEMS_MAX),
  }),
]);

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "text",
    version: 1,
    name: t("Texto", "Text"),
    description: t(
      "Párrafos, títulos y listas, con valores de los datos.",
      "Paragraphs, headings and lists, with values from the data.",
    ),
    icon: "text",
    category: "content",
    exports: [],
  },
  versions: {
    1: {
      size: {
        phone: { min: { w: 6, h: 1 }, recommended: { w: 6, h: 1 } },
        tablet: { min: { w: 3, h: 1 }, recommended: { w: 6, h: 1 } },
        desktop: { min: { w: 3, h: 1 }, recommended: { w: 6, h: 1 } },
      },
      data: {
        // Un texto sin valores no lleva datos. Con datos, lee la primera fila.
        required: false,
        compare: false,
        slots: {
          values: {
            label: t("Valores que nombra el texto", "Values the text names"),
            min: 1,
            max: VALUES_MAX,
            roles: ["dimension", "measure"],
            types: DATASET_COLUMN_TYPES,
          },
        },
        extra: {},
      },
      events: {},
      areas: null,
      options: z.strictObject({ blocks: z.array(block).min(1).max(BLOCKS_MAX) }),
      optionLabels: {
        blocks: t("Bloques", "Blocks"),
        "blocks.*.kind": t("Clase de bloque", "Block kind"),
        "blocks.*.content": t("Contenido", "Content"),
        "blocks.*.content.*.kind": t("Clase de trozo", "Run kind"),
        "blocks.*.content.*.text": t("Texto", "Text"),
        "blocks.*.content.*.bold": t("Negrita", "Bold"),
        "blocks.*.content.*.italic": t("Cursiva", "Italic"),
        "blocks.*.content.*.field": t("Campo", "Field"),
        "blocks.*.ordered": t("Numerada", "Numbered"),
        "blocks.*.items": t("Elementos", "Items"),
        "blocks.*.items.*.*.kind": t("Clase de trozo", "Run kind"),
        "blocks.*.items.*.*.text": t("Texto", "Text"),
        "blocks.*.items.*.*.bold": t("Negrita", "Bold"),
        "blocks.*.items.*.*.italic": t("Cursiva", "Italic"),
        "blocks.*.items.*.*.field": t("Campo", "Field"),
      },
      valueLabels: {
        "blocks.*.kind": {
          paragraph: t("Párrafo", "Paragraph"),
          heading: t("Título", "Heading"),
          list: t("Lista", "List"),
        },
        "blocks.*.content.*.kind": { text: t("Texto", "Text"), value: t("Valor", "Value") },
        "blocks.*.items.*.*.kind": { text: t("Texto", "Text"), value: t("Valor", "Value") },
      },
    },
  },
  upgrades: {},
  load,
};
