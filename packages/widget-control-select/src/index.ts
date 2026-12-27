/**
 * El selector (tarea 17 de F2, ADR 0195): una opción o varias, de una lista que sale de los datos
 * del control o de los candidatos de una variable de campo, con búsqueda. Escribe la variable que
 * nombra la interacción de su evento `change`.
 */
import type { LocalizedText, WidgetDefinition } from "@mixto/widgets";
import { z } from "zod";
import { load } from "./client";
import { SEARCH, WRITES } from "./options";

const t = (es: string, en: string): LocalizedText => ({ es, en });
const KEYS = ["text", "integer", "decimal", "boolean", "date"] as const;

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "control-select",
    version: 1,
    name: t("Selector", "Selector"),
    description: t(
      "Elige una opción o varias de una lista, con búsqueda, y filtra la página.",
      "Pick one option or several from a list, with search, and filter the page.",
    ),
    icon: "list-filter",
    category: "controls",
    exports: [],
  },
  versions: {
    1: {
      size: {
        phone: { min: { w: 6, h: 2 }, recommended: { w: 6, h: 3 } },
        tablet: { min: { w: 3, h: 2 }, recommended: { w: 4, h: 3 } },
        desktop: { min: { w: 2, h: 2 }, recommended: { w: 3, h: 3 } },
      },
      data: {
        // Una variable de campo trae sus opciones en el documento: ahí no hacen falta datos.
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
    },
  },
  upgrades: {},
  load,
};
