/**
 * The picker (task 17 of F2, ADR 0195): one option or several, from a list that comes from the
 * control's data or from the candidates of a field variable, with search. It writes the variable
 * named by the interaction of its `change` event.
 */
import type { LocalizedText, WidgetDefinition, WidgetVersion } from "@mixto/widgets";
import { z } from "zod";
import { load } from "./client";
import { MAX_ALL_LABEL, SEARCH, WRITES } from "./options";

const t = (es: string, en: string): LocalizedText => ({ es, en });
const KEYS = ["text", "integer", "decimal", "boolean", "date"] as const;

/** Version 1: without its own text for «nothing chosen». Its frozen copy does not change. */
const v1: WidgetVersion = {
  size: {
    phone: { min: { w: 6, h: 2 }, recommended: { w: 6, h: 3 } },
    tablet: { min: { w: 3, h: 2 }, recommended: { w: 4, h: 3 } },
    desktop: { min: { w: 2, h: 2 }, recommended: { w: 3, h: 3 } },
  },
  data: {
    // A field variable brings its options in the document: no data needed there.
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
    search: z.enum(SEARCH).default("auto"),
    showLabel: z.boolean().default(true),
    allowAll: z.boolean().default(true),
  }),
  optionLabels: {
    search: t("Búsqueda", "Search"),
    showLabel: t("Mostrar la etiqueta", "Show the label"),
    allowAll: t("Ofrecer «Todas» en una sola opción", "Offer “All” on a single pick"),
  },
  valueLabels: {
    search: {
      auto: t("Con muchas opciones", "With many options"),
      always: t("Siempre", "Always"),
      never: t("Nunca", "Never"),
    },
  },
};

/** Version 2: the text of «nothing chosen» can be written (ADR 0292). */
const v2: WidgetVersion = {
  ...v1,
  options: z.strictObject({
    search: z.enum(SEARCH).default("auto"),
    showLabel: z.boolean().default(true),
    allowAll: z.boolean().default(true),
    allLabel: z.string().max(MAX_ALL_LABEL).default(""),
  }),
  optionLabels: {
    ...v1.optionLabels,
    allLabel: t("Texto cuando no hay nada elegido", "Text when nothing is picked"),
  },
  panel: {
    sections: [
      { label: t("Qué ofrece", "What it offers"), options: ["allowAll", "search"] },
      { label: t("Textos", "Texts"), options: ["showLabel", "allLabel"] },
    ],
    labels: {
      allowAll: t("Ofrecer «Todas»", "Offer “All”"),
      allLabel: t("Sin nada elegido", "With nothing picked"),
    },
  },
};

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "control-select",
    version: 2,
    name: t("Selector", "Selector"),
    description: t(
      "Elige una opción o varias de una lista, con búsqueda, y filtra la página.",
      "Pick one option or several from a list, with search, and filter the page.",
    ),
    icon: "list-filter",
    category: "controls",
    exports: [],
  },
  versions: { 1: v1, 2: v2 },
  // Nothing of version 1 stops being valid: the conversion leaves the widget as it was.
  upgrades: { 1: (previous) => previous },
  load,
};
