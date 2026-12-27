/**
 * Las etiquetas de filtros activos (tarea 17 de F2, ADR 0195): una etiqueta por cada variable que
 * no está en el valor de la página, con su valor y un botón para quitarla, y «Restablecer». Muestra
 * las variables que nombra la interacción `clear_variables` de su evento `clear`: quitar una emite
 * ese evento solo con ella (`only`), y restablecer, con todas.
 */
import type { LocalizedText, WidgetDefinition } from "@mixto/widgets";
import { z } from "zod";
import { load } from "./client";
import { CLEAR_EVENT } from "./options";

const t = (es: string, en: string): LocalizedText => ({ es, en });

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "control-active-filters",
    version: 1,
    name: t("Filtros activos", "Active filters"),
    description: t(
      "Muestra los filtros elegidos, quita uno o vuelve todos a los valores de la página.",
      "Shows the chosen filters, removes one or brings them all back to the page's values.",
    ),
    icon: "filter-x",
    category: "controls",
    exports: [],
  },
  versions: {
    1: {
      size: {
        phone: { min: { w: 6, h: 1 }, recommended: { w: 6, h: 2 } },
        tablet: { min: { w: 4, h: 1 }, recommended: { w: 8, h: 1 } },
        desktop: { min: { w: 4, h: 1 }, recommended: { w: 12, h: 1 } },
      },
      data: null,
      events: {
        [CLEAR_EVENT]: {
          label: t("Al quitar un filtro", "On removing a filter"),
          point: false,
          value: [],
        },
      },
      areas: null,
      options: z.strictObject({
        showReset: z.boolean().default(true),
        showEmpty: z.boolean().default(true),
      }),
      optionLabels: {
        showReset: t("Ofrecer «Restablecer»", "Offer “Reset”"),
        showEmpty: t("Decir que no hay filtros", "Say there are no filters"),
      },
      valueLabels: {},
    },
  },
  upgrades: {},
  load,
};
