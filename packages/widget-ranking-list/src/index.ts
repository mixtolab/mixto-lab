/**
 * The ranking list (ADR 0191): the first ones of a result, one per line, with their place, their
 * name, their value, the bar against the largest and their change. The order is that of the result:
 * the data shape decides it (order and limit), not the widget.
 */
import type { LocalizedText, WidgetDefinition, WidgetVersion } from "@mixto/widgets";
import { ABBREVIATE, ACCENTS, FORMATS, GOOD_WHEN, MAX_DECIMALS } from "@mixto/widgets-kit/choices";
import {
  looksLabels,
  looksValueLabels,
  LOOKS as NAME_LOOKS,
} from "@mixto/widgets-kit/names-schema";
import { z } from "zod";
import { load } from "./client";
import { DEFAULT_LIMIT, LOOKS, MAX_LIMIT, MIN_LIMIT } from "./options";

const t = (es: string, en: string): LocalizedText => ({ es, en });
const NUMERIC = ["integer", "decimal", "float"] as const;

const v1 = {
  size: {
    // Ten lines from factory: the height is a minimum (0166) and the cell grows with the list.
    phone: { min: { w: 12, h: 2 }, recommended: { w: 12, h: 4 } },
    tablet: { min: { w: 4, h: 2 }, recommended: { w: 6, h: 4 } },
    desktop: { min: { w: 3, h: 2 }, recommended: { w: 4, h: 4 } },
  },
  data: {
    required: true,
    // Period comparison is task 7: here it is compared against another measure.
    compare: false,
    slots: {
      label: {
        label: t("Qué se ordena", "What is ranked"),
        min: 1,
        max: 1,
        roles: ["dimension"],
        types: ["text", "integer", "decimal", "float", "boolean", "date", "datetime"],
      },
      value: {
        label: t("Valor", "Value"),
        min: 1,
        max: 1,
        roles: ["measure"],
        types: NUMERIC,
      },
      against: {
        label: t("Medida de comparación", "Comparison measure"),
        min: 0,
        max: 1,
        roles: ["measure"],
        types: NUMERIC,
      },
    },
    extra: {},
  },
  events: {},
  areas: null,
  options: z.strictObject({
    limit: z.number().int().min(MIN_LIMIT).max(MAX_LIMIT).default(DEFAULT_LIMIT),
    format: z.enum(FORMATS).default("auto"),
    decimals: z.number().int().min(0).max(MAX_DECIMALS).nullable().default(null),
    abbreviate: z.enum(ABBREVIATE).default("auto"),
    showPosition: z.boolean().default(true),
    showBar: z.boolean().default(true),
    showChange: z.boolean().default(true),
    goodWhen: z.enum(GOOD_WHEN).default("up"),
    accent: z.enum(ACCENTS).default("chart1"),
  }),
  optionLabels: {
    limit: t("Cuántos renglones se muestran", "How many entries are shown"),
    format: t("Formato del valor", "Value format"),
    decimals: t("Decimales (vacío: los de la columna)", "Decimals (empty: the column's)"),
    abbreviate: t("Abreviar los valores", "Abbreviate the values"),
    showPosition: t("Mostrar el lugar", "Show the position"),
    showBar: t("Mostrar la barra", "Show the bar"),
    showChange: t("Mostrar la variación", "Show the change"),
    goodWhen: t("Qué variación es buena", "Which change is good"),
    accent: t("Color de la barra", "Bar color"),
  },
  valueLabels: {
    format: {
      auto: t("El de la columna", "The column's"),
      number: t("Número", "Number"),
      percent: t("Porcentaje", "Percent"),
      currency: t("Moneda", "Currency"),
    },
    abbreviate: {
      auto: t("Desde un millón", "From one million"),
      always: t("Siempre", "Always"),
      never: t("Nunca", "Never"),
    },
    goodWhen: {
      up: t("Que suba", "Going up"),
      down: t("Que baje", "Going down"),
      neither: t("Ninguna", "Neither"),
    },
    accent: {
      chart1: t("Color 1 de la paleta", "Palette color 1"),
      chart2: t("Color 2 de la paleta", "Palette color 2"),
      chart3: t("Color 3 de la paleta", "Palette color 3"),
      chart4: t("Color 4 de la paleta", "Palette color 4"),
      chart5: t("Color 5 de la paleta", "Palette color 5"),
      chart6: t("Color 6 de la paleta", "Palette color 6"),
    },
  },
} satisfies WidgetVersion;

/** Version 2 (ADR 0296): each entry says its share of the total, and the list its total. */
const v2 = {
  ...v1,
  options: v1.options.extend({
    showShare: z.boolean().default(true),
    showTotal: z.boolean().default(true),
  }),
  optionLabels: {
    ...v1.optionLabels,
    showShare: t("Mostrar la parte del total", "Show the share of the total"),
    showTotal: t("Mostrar el total", "Show the total"),
  },
} satisfies WidgetVersion;

const { label: LABEL_SLOT, value: VALUE_SLOT } = v1.data.slots;

/**
 * Version 3 (ADR 0311): the list may go compact, with the color of the group of each line and a
 * second figure, and say on its title line what it is about.
 */
const v3: WidgetVersion = {
  ...v2,
  data: {
    ...v2.data,
    slots: {
      ...v2.data.slots,
      group: {
        ...LABEL_SLOT,
        label: t("A qué pertenece (le da su color)", "What it belongs to (gives it its color)"),
        min: 0,
      },
      detail: { ...VALUE_SLOT, label: t("Segunda cifra", "Second figure"), min: 0 },
    },
    extra: {
      about: {
        label: t("De qué trata la lista", "What the list is about"),
        required: false,
        compare: false,
        slots: { label: LABEL_SLOT, value: VALUE_SLOT },
      },
    },
  },
  options: v2.options.extend({
    look: z.enum(LOOKS).default("bars"),
    names: NAME_LOOKS,
    signed: z.boolean().default(false),
    detailFormat: z.enum(FORMATS).default("auto"),
    detailDecimals: z.number().int().min(0).max(MAX_DECIMALS).nullable().default(null),
  }),
  optionLabels: {
    ...v2.optionLabels,
    look: t("Cómo se ve la lista", "How the list looks"),
    ...looksLabels("names"),
    signed: t("Escribir el signo también si es positivo", "Write the sign also when positive"),
    detailFormat: t("Formato de la segunda cifra", "Format of the second figure"),
    detailDecimals: t(
      "Decimales de la segunda cifra (vacío: los de la columna)",
      "Decimals of the second figure (empty: the column's)",
    ),
  },
  valueLabels: {
    ...v2.valueLabels,
    look: {
      bars: t("Con lugar y barra", "With place and bar"),
      compact: t("Compacta, con el color de su grupo", "Compact, with its group's color"),
    },
    detailFormat: v1.valueLabels.format ?? {},
    ...looksValueLabels("names"),
  },
};

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "ranking-list",
    version: 3,
    name: t("Lista de ranking", "Ranking list"),
    description: t(
      "Los primeros de un resultado, en orden, con su valor, su barra y su variación.",
      "The top entries of a result, in order, with their value, bar and change.",
    ),
    icon: "list-ordered",
    category: "tables",
    exports: [],
  },
  versions: { 1: v1, 2: v2, 3: v3 },
  // A list made before says neither.
  upgrades: {
    1: (previous) => ({
      ...previous,
      options: { showShare: false, showTotal: false, ...previous.options },
    }),
    2: (previous) => previous,
  },
  load,
};
