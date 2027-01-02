/**
 * The section (task 18 of F2, ADR 0208): it groups widgets under the title of its cell, in a
 * 12-column grid of its own. Its children go in its only area, `body` (`layout.parent`, ADR 0151).
 */
import type { LocalizedText, WidgetDefinition } from "@mixto/widgets";
import { z } from "zod";
import { load } from "./client";

const t = (es: string, en: string): LocalizedText => ({ es, en });

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "section",
    version: 1,
    name: t("Sección", "Section"),
    description: t(
      "Agrupa widgets bajo un título, con su propia grilla.",
      "Groups widgets under a heading, with its own grid.",
    ),
    icon: "layout-panel-top",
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
      events: {},
      areas: { kind: "fixed", names: { body: t("Contenido", "Content") } },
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
