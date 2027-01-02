/**
 * The ranking list (ADR 0191): the first ones of a result, one per line, with their place, their
 * name, their value, the bar against the largest and their change. Until version 3 the order was only
 * that of the result; since version 4 (ADR 0366) the list also puts its names in order.
 */
import type { LocalizedText, WidgetDefinition, WidgetVersion } from "@mixto/widgets";
import {
  ABBREVIATE,
  ACCENTS,
  DIFFERENCES,
  FORMATS,
  GOOD_WHEN,
  MAX_DECIMALS,
  MAX_WORD,
} from "@mixto/widgets-kit/choices";
import { CHANGE_OPTION_LABELS, CHANGE_OPTIONS } from "@mixto/widgets-kit/comparison-schema";
import {
  looksLabels,
  looksValueLabels,
  LOOKS as NAME_LOOKS,
} from "@mixto/widgets-kit/names-schema";
import { DIFFERENCES_VALUE_LABELS } from "@mixto/widgets-kit/option-labels";
import { z } from "zod";
import { load } from "./client";
import {
  BAR_PLACES,
  DEFAULT_LIMIT,
  LOOKS,
  LOOKS_BEFORE,
  MAX_LIMIT,
  MIN_LIMIT,
  ORDERS,
  ROW_HEIGHTS,
  STRONG_BARS,
} from "./options";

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
        named: true,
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
const OPTIONS_V3 = v2.options.extend({
  look: z.enum(LOOKS_BEFORE).default("bars"),
  names: NAME_LOOKS,
  signed: z.boolean().default(false),
  detailFormat: z.enum(FORMATS).default("auto"),
  detailDecimals: z.number().int().min(0).max(MAX_DECIMALS).nullable().default(null),
});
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
  options: OPTIONS_V3,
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

const LINES = { option: "look", is: "lines" } as const;
const BARS = { option: "look", is: "bars" } as const;
const NOT_COMPACT = { option: "look", is: ["lines", "bars"] } as const;
/** Of the change: always in the lines, and in the bars only if they say it. */
const CHANGE = [NOT_COMPACT, { option: "showChange", is: true, or: LINES }] as const;
const WITH_BAR = { option: "barPlace", is: ["auto", "beside", "behind"] } as const;

/**
 * Version 4 (ADR 0366): one line per name with its figures in columns, compared with another period
 * or with another measure, and what the list finds in them over it. The list puts its names in
 * order, and all of it is changed from the panel. One made before looks the same.
 */
const v4: WidgetVersion = {
  ...v3,
  size: {
    phone: { min: v1.size.phone.min, recommended: { w: 12, h: 5 } },
    tablet: { min: v1.size.tablet.min, recommended: { w: 8, h: 5 } },
    desktop: { min: v1.size.desktop.min, recommended: { w: 6, h: 5 } },
  },
  data: { ...v3.data, compare: true } as WidgetVersion["data"],
  options: OPTIONS_V3.extend({
    look: z.enum(LOOKS).default("lines"),
    // Whether going up is good depends on what it is about: whoever builds the page says it.
    goodWhen: z.enum(GOOD_WHEN).default("neither"),
    order: z.enum(ORDERS).default("highest"),
    barPlace: z.enum(BAR_PLACES).default("auto"),
    strongBars: z.enum(STRONG_BARS).default("main"),
    rowHeight: z.enum(ROW_HEIGHTS).default("normal"),
    showSummary: z.boolean().default(true),
    showHalf: z.boolean().default(true),
    showMoved: z.boolean().default(true),
    differences: z.enum(DIFFERENCES).default("percent"),
    changeDecimals: z.number().int().min(0).max(MAX_DECIMALS).nullable().default(null),
    showBase: z.boolean().default(true),
    comparedName: z.string().max(MAX_WORD).default(""),
    ...CHANGE_OPTIONS,
    showCard: z.boolean().default(true),
  }),
  optionLabels: {
    ...v3.optionLabels,
    ...CHANGE_OPTION_LABELS,
    order: t(
      "Qué va primero, si llegan todos los nombres",
      "What goes first, if every name arrives",
    ),
    barPlace: t("Dónde va la barra", "Where the bar goes"),
    strongBars: t("Qué barras van con el color lleno", "Which bars go in full color"),
    rowHeight: t("Alto de cada línea", "Height of each line"),
    showSummary: t(
      "Decir arriba el total, cuántos hacen la mitad y qué cambió más",
      "Say above the total, how many make half of it and what changed the most",
    ),
    showHalf: t(
      "Una línea donde se llega a la mitad del total",
      "A line where half of the total is reached",
    ),
    showMoved: t(
      "Cuántos lugares subió o bajó cada nombre",
      "How many places each name went up or down",
    ),
    differences: t(
      "Diferencia con lo que se compara, en cada línea",
      "Difference with what it is compared with, in each line",
    ),
    changeDecimals: t(
      "Decimales de los porcentajes de diferencia (vacío: automático)",
      "Decimals of the difference percentages (empty: automatic)",
    ),
    showBase: t(
      "Marcar en la barra el valor con que se compara",
      "Mark in the bar the value it is compared with",
    ),
    comparedName: t(
      "Cómo se llama lo que se compara (vacío: automático)",
      "What it is compared with is called (empty: automatic)",
    ),
    showCard: t("Detalle al señalar una línea", "Details on pointing at a line"),
  },
  valueLabels: {
    ...v3.valueLabels,
    look: {
      lines: t("En una línea, con columnas", "In one line, with columns"),
      ...v3.valueLabels?.look,
    },
    order: {
      highest: t("Los más altos", "The highest"),
      lowest: t("Los más bajos", "The lowest"),
      given: t("Como vienen", "As they come"),
    },
    barPlace: {
      auto: t("Según el ancho", "By its width"),
      beside: t("Al lado del nombre", "Beside the name"),
      behind: t("Detrás del nombre", "Behind the name"),
      none: t("Sin barra", "No bar"),
    },
    strongBars: {
      main: t("Las que más pesan", "Those that weigh the most"),
      all: t("Todas", "All"),
      none: t("Ninguna", "None"),
    },
    rowHeight: { normal: t("Normal", "Normal"), tight: t("Apretado", "Tight") },
    differences: DIFFERENCES_VALUE_LABELS,
  },
  // What is only of a period goes beside it, and only while it compares with one.
  askOnAdd: { compare: ["judgeOpenPeriod", "showPeriods"] },
  panel: {
    sections: [
      {
        label: t("Forma", "Shape"),
        options: ["look", "order", "limit", "barPlace", "showBar", "rowHeight"],
      },
      { label: t("Colores", "Colors"), options: ["accent", "strongBars"] },
      { label: t("Ícono y color de un nombre", "Icon and color of a name"), options: ["names"] },
      { label: t("Arriba de la lista", "Over the list"), options: ["showSummary"] },
      {
        label: t("Columnas", "Columns"),
        options: ["showPosition", "showMoved", "showShare", "showHalf", "showTotal"],
      },
      {
        label: t("Cifras", "Figures"),
        options: ["format", "decimals", "abbreviate", "signed", "detailFormat", "detailDecimals"],
      },
      {
        label: t("Diferencias", "Differences"),
        options: [
          "differences",
          "showChange",
          "changeDecimals",
          "showBase",
          "comparedName",
          "goodWhen",
        ],
      },
      { label: t("Al señalar una línea", "On pointing at a line"), options: ["showCard"] },
    ],
    labels: {
      look: t("Cada nombre", "Each name"),
      order: t("Primero van", "First go"),
      limit: t("Cuántos se ven", "How many are seen"),
      barPlace: t("Barra", "Bar"),
      showBar: t("Barra", "Bar"),
      rowHeight: t("Alto de la línea", "Height of the line"),
      accent: t("Color de las barras", "Color of the bars"),
      strongBars: t("Con el color lleno", "In full color"),
      "names.*.value": t("Nombre, como viene", "Name, as it comes"),
      "names.*.icon": t("Ícono", "Icon"),
      showSummary: t("Decir lo principal", "Say the main thing"),
      showPosition: t("Lugar", "Place"),
      showMoved: t("Lugares que subió o bajó", "Places it went up or down"),
      showShare: t("Parte del total", "Share of the total"),
      showHalf: t("Línea de la mitad", "Line of the half"),
      showTotal: t("Total abajo", "Total below"),
      format: t("Formato", "Format"),
      decimals: t("Decimales", "Decimals"),
      abbreviate: t("Abreviar", "Abbreviate"),
      signed: t("Signo también si es positivo", "Sign also when positive"),
      detailFormat: t("Formato de la segunda cifra", "Format of the second figure"),
      detailDecimals: t("Decimales de la segunda cifra", "Decimals of the second figure"),
      differences: t("Cómo se dice", "How it is said"),
      showChange: t("Mostrar la variación", "Show the change"),
      changeDecimals: t("Decimales del porcentaje", "Decimals of the percentage"),
      showBase: t("Marca en la barra", "Mark in the bar"),
      comparedName: t("Nombre de lo anterior", "Name of the previous one"),
      goodWhen: t("Verde cuando", "Green when"),
      judgeOpenPeriod: t("También con el período en curso", "Also while the period is open"),
      showCard: t("Mostrar el detalle", "Show the details"),
    },
    add: { names: t("Agregar un nombre", "Add a name") },
    empty: { "names.*.icon": t("Sin ícono", "No icon") },
    when: {
      barPlace: LINES,
      showBar: BARS,
      rowHeight: LINES,
      accent: [NOT_COMPACT, { ...WITH_BAR, or: BARS }, { option: "showBar", is: true, or: LINES }],
      names: { option: "look", is: ["lines", "compact"] },
      strongBars: [LINES, WITH_BAR],
      showSummary: LINES,
      showPosition: NOT_COMPACT,
      showMoved: [LINES, { option: "showPosition", is: true }],
      showShare: NOT_COMPACT,
      // Half of it is of the highest ones: from the lowest, a line there would say nothing.
      showHalf: [LINES, { option: "order", is: ["highest", "given"] }],
      showTotal: NOT_COMPACT,
      detailFormat: { option: "look", is: ["lines", "compact"] },
      detailDecimals: { option: "look", is: ["lines", "compact"] },
      differences: LINES,
      showChange: BARS,
      changeDecimals: CHANGE,
      showBase: [LINES, { option: "barPlace", is: ["auto", "beside"] }],
      comparedName: CHANGE,
      showPeriods: CHANGE,
      goodWhen: CHANGE,
      judgeOpenPeriod: [...CHANGE, { option: "goodWhen", is: ["up", "down"] }],
      showCard: LINES,
    },
  },
};

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "ranking-list",
    version: 4,
    name: t("Lista de ranking", "Ranking list"),
    description: t(
      "Los nombres en orden, con su valor, su barra, su parte del total y cuánto cambió cada uno.",
      "Names in order, with their value, their bar, their share of the total and how much each changed.",
    ),
    icon: "list-ordered",
    category: "tables",
    exports: [],
  },
  versions: { 1: v1, 2: v2, 3: v3, 4: v4 },
  // A list made before says neither.
  upgrades: {
    1: (previous) => ({
      ...previous,
      options: { showShare: false, showTotal: false, ...previous.options },
    }),
    2: (previous) => previous,
    // And one from before the figures in columns keeps its lines, their order and their colors.
    3: (previous) => ({
      ...previous,
      options: { look: "bars", order: "given", goodWhen: "up", ...previous.options },
    }),
  },
  load,
};
