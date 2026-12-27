/**
 * Las pestañas (tarea 18 de F2, ADR 0208): un contenedor con un área por pestaña, que sale de
 * `options.tabs[].id`. Se navegan con el teclado (patrón de pestañas de ARIA, `@mixto/ui`) y
 * pueden anotar la pestaña abierta en una variable de la página, así un enlace abre en ella.
 */
import { PAGE_NAME_PATTERN } from "@mixto/core";
import type { LocalizedText, WidgetDefinition } from "@mixto/widgets";
import { z } from "zod";
import { load } from "./client";
import { TAB_LABEL_MAX, TABS_MAX, WRITES } from "./options";

const t = (es: string, en: string): LocalizedText => ({ es, en });

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "tabs",
    version: 1,
    name: t("Pestañas", "Tabs"),
    description: t(
      "Reparte widgets en pestañas: se ve una a la vez.",
      "Splits widgets into tabs: one shows at a time.",
    ),
    icon: "panels-top-left",
    category: "structure",
    exports: [],
  },
  versions: {
    1: {
      size: {
        phone: { min: { w: 6, h: 2 }, recommended: { w: 6, h: 4 } },
        tablet: { min: { w: 6, h: 2 }, recommended: { w: 12, h: 4 } },
        desktop: { min: { w: 6, h: 2 }, recommended: { w: 12, h: 4 } },
      },
      data: null,
      events: {
        change: {
          label: t("Al cambiar de pestaña", "On tab change"),
          point: false,
          value: WRITES,
        },
      },
      areas: { kind: "option", option: "tabs", key: "id" },
      options: z.strictObject({
        tabs: z
          .array(
            z.strictObject({
              id: z.string().regex(PAGE_NAME_PATTERN),
              label: z.string().min(1).max(TAB_LABEL_MAX),
            }),
          )
          .min(1)
          .max(TABS_MAX),
        sticky: z.boolean().default(false),
      }),
      optionLabels: {
        tabs: t("Pestañas", "Tabs"),
        "tabs.*.id": t("Identificador", "Identifier"),
        "tabs.*.label": t("Nombre", "Name"),
        sticky: t("Fijas al desplazarse", "Stay on top when scrolling"),
      },
      valueLabels: {},
    },
  },
  upgrades: {},
  load,
};
