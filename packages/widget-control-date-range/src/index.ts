/**
 * El rango de fechas (tarea 17 de F2, ADR 0195): atajos («Últimos 7 días», «Este mes»…) y, si se
 * quiere, dos fechas a elección. Escribe una variable `date_range`. Un atajo se escribe como un
 * rango relativo, que el servidor resuelve en la zona horaria del espacio (ADR 0187): nunca en la
 * del navegador.
 */
import type { LocalizedText, WidgetDefinition } from "@mixto/widgets";
import { RANGE_SHORTCUTS } from "@mixto/widgets-kit/control-text";
import { z } from "zod";
import { load } from "./client";
import { DEFAULT_SHORTCUTS } from "./options";

const t = (es: string, en: string): LocalizedText => ({ es, en });

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "control-date-range",
    version: 1,
    name: t("Rango de fechas", "Date range"),
    description: t(
      "Elige el período de la página con un atajo o con dos fechas.",
      "Choose the page's period with a shortcut or two dates.",
    ),
    icon: "calendar-days",
    category: "controls",
    exports: [],
  },
  versions: {
    1: {
      size: {
        phone: { min: { w: 6, h: 2 }, recommended: { w: 6, h: 2 } },
        tablet: { min: { w: 4, h: 1 }, recommended: { w: 8, h: 1 } },
        desktop: { min: { w: 4, h: 1 }, recommended: { w: 6, h: 1 } },
      },
      data: null,
      events: {
        change: { label: t("Al elegir", "On pick"), point: false, value: ["date_range"] },
      },
      areas: null,
      options: z.strictObject({
        shortcuts: z
          .array(z.enum(RANGE_SHORTCUTS))
          .min(1)
          .max(RANGE_SHORTCUTS.length)
          .default([...DEFAULT_SHORTCUTS]),
        custom: z.boolean().default(true),
        showLabel: z.boolean().default(true),
      }),
      optionLabels: {
        shortcuts: t("Qué atajos ofrece", "Which shortcuts it offers"),
        custom: t("Ofrecer «Otras fechas»", "Offer “Other dates”"),
        showLabel: t("Mostrar la etiqueta", "Show the label"),
      },
      valueLabels: {
        "shortcuts.*": {
          today: t("Hoy", "Today"),
          yesterday: t("Ayer", "Yesterday"),
          last7: t("Últimos 7 días", "Last 7 days"),
          last30: t("Últimos 30 días", "Last 30 days"),
          last90: t("Últimos 90 días", "Last 90 days"),
          thisWeek: t("Esta semana", "This week"),
          thisMonth: t("Este mes", "This month"),
          thisYear: t("Este año", "This year"),
          lastWeek: t("Semana pasada", "Last week"),
          lastMonth: t("Mes pasado", "Last month"),
          lastYear: t("Año pasado", "Last year"),
        },
      },
    },
  },
  upgrades: {},
  load,
};
