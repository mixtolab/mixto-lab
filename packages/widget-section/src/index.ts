/**
 * La sección (tarea 18 de F2, ADR 0208): agrupa widgets bajo el título de su celda, en una grilla
 * propia de 12 columnas. Sus hijos van en su única área, `body` (`layout.parent`, ADR 0151).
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
    },
  },
  upgrades: {},
  load,
};
