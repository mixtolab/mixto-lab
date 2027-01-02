/**
 * The filter bar (ADR 0296): the page's filters in one row instead of one per cell of the grid.
 * What goes in it sits in its only area, `filters` (`layout.parent`, ADR 0151).
 */
import type { LocalizedText, WidgetDefinition } from "@mixto/widgets";
import { z } from "zod";
import { load } from "./client";

const t = (es: string, en: string): LocalizedText => ({ es, en });

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "filter-bar",
    version: 1,
    name: t("Barra de filtros", "Filter bar"),
    description: t(
      "Pone los filtros en una sola fila; en el teléfono se desliza.",
      "Puts the filters in one row; on a phone it slides sideways.",
    ),
    icon: "layout-panel-top",
    category: "controls",
    exports: [],
  },
  versions: {
    1: {
      size: {
        phone: { min: { w: 6, h: 1 }, recommended: { w: 6, h: 1 } },
        tablet: { min: { w: 6, h: 1 }, recommended: { w: 12, h: 1 } },
        desktop: { min: { w: 6, h: 1 }, recommended: { w: 12, h: 1 } },
      },
      data: null,
      events: {},
      areas: { kind: "fixed", names: { filters: t("Filtros", "Filters") } },
      options: z.strictObject({}),
      optionLabels: {},
      valueLabels: {},
      // It has nothing of its own to set: its title, its height and its place are everybody's.
      panel: { sections: [] },
    },
  },
  upgrades: {},
  load,
};
