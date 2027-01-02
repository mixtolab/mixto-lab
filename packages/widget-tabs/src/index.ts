/**
 * The tabs (task 18 of F2, ADR 0208): a container with one area per tab, which comes from
 * `options.tabs[].id`. They are navigated with the keyboard (ARIA tabs pattern, `@mixto/ui`) and
 * can note the open tab in a page variable, that way a link opens on it.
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
      controlsBeside: true,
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
      panel: {
        sections: [
          { label: t("Pestañas, en su orden", "Tabs, in their order"), options: ["tabs"] },
          { label: t("Apariencia", "Appearance"), options: ["sticky"] },
        ],
        add: { tabs: t("Agregar pestaña", "Add tab") },
        ordered: ["tabs"],
      },
    },
  },
  upgrades: {},
  load,
};
