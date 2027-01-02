/**
 * The date range (task 17 of F2, ADR 0195): shortcuts («Últimos 7 días», «Este mes»…) and, if
 * wanted, two dates of choice. It writes a `date_range` variable. A shortcut is written as a
 * relative range, which the server resolves in the workspace time zone (ADR 0187): never in the
 * browser's. Since version 2 a shortcut can also end today (ADR 0469).
 */
import type { LocalizedText, WidgetDefinition, WidgetVersion } from "@mixto/widgets";
import { RANGE_SHORTCUTS, type RangeShortcut } from "@mixto/widgets-kit/control-text";
import { z } from "zod";
import { load } from "./client";
import { DEFAULT_SHORTCUTS } from "./options";

const t = (es: string, en: string): LocalizedText => ({ es, en });

/** The ones version 1 could offer. */
const SHORTCUTS_V1 = [
  "today",
  "yesterday",
  "last7",
  "last30",
  "last90",
  "thisWeek",
  "thisMonth",
  "thisYear",
  "lastWeek",
  "lastMonth",
  "lastYear",
] as const satisfies readonly RangeShortcut[];

const optionsWith = <const Shortcuts extends readonly RangeShortcut[]>(shortcuts: Shortcuts) =>
  z.strictObject({
    shortcuts: z
      .array(z.enum(shortcuts))
      .min(1)
      .max(shortcuts.length)
      .default([...DEFAULT_SHORTCUTS] as never),
    custom: z.boolean().default(true),
    showLabel: z.boolean().default(true),
  });

const shortcutsV1 = {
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
};

/** What every version shares; they differ only in the shortcuts that can be offered. */
const base = {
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
  optionLabels: {
    shortcuts: t("Qué atajos ofrece", "Which shortcuts it offers"),
    custom: t("Ofrecer «Otras fechas»", "Offer “Other dates”"),
    showLabel: t("Mostrar la etiqueta", "Show the label"),
  },
  panel: {
    sections: [
      { label: t("Qué ofrece", "What it offers"), options: ["shortcuts", "custom"] },
      { label: t("Etiqueta", "Label"), options: ["showLabel"] },
    ],
    picks: ["shortcuts"],
    labels: { shortcuts: t("Atajos", "Shortcuts"), custom: t("Otras fechas", "Other dates") },
  },
} satisfies Partial<WidgetVersion>;

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "control-date-range",
    version: 2,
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
    1: { ...base, options: optionsWith(SHORTCUTS_V1), valueLabels: { "shortcuts.*": shortcutsV1 } },
    2: {
      ...base,
      options: optionsWith(RANGE_SHORTCUTS),
      valueLabels: {
        "shortcuts.*": {
          ...shortcutsV1,
          weekToDate: t("Esta semana hasta hoy", "This week to date"),
          monthToDate: t("Este mes hasta hoy", "This month to date"),
          yearToDate: t("Este año hasta hoy", "This year to date"),
        },
      },
    },
  },
  upgrades: {
    // What was built before offers the same.
    1: (previous) => previous,
  },
  load,
};
