/**
 * The 100 % bars (ADR 0193, and 0441 since version 2): what each bar is made of, and what changed in
 * it since what it is compared with. Split only once there is a single bar; twice, one for each part.
 */
import type { LocalizedText, WidgetDefinition, WidgetVersion } from "@mixto/widgets";
import { SELECT_EVENT, SELECT_EVENT_DECLARATION } from "@mixto/widgets-kit/control";
import {
  count,
  FACTS_SECTION,
  LIST_FIELDS,
  LIST_LABELS,
  LIST_PANEL,
  LIST_VALUE_LABELS,
  LOOK_SECTIONS,
  PARTS_ASKS,
  PARTS_FIELDS,
  PARTS_LABELS,
  PARTS_PANEL,
  PARTS_VALUE_LABELS,
  word,
} from "@mixto/widgets-kit/parts/schema";
import { z } from "zod";
import { load } from "./client";
import {
  AGAINST,
  BAR_ORDERS,
  BEFORE,
  DEFAULT_OPTIONS,
  FIGURES,
  LISTS,
  MAX_BARS,
  MAX_FIGURES,
  MAX_SERIES,
  MIN_BARS,
  NEW_FIGURE,
  ORIENTATIONS,
  ORIENTATIONS_BEFORE,
  OTHERS,
  SAYS,
  SHARES,
  STRENGTHS,
  THICKNESSES,
  WRITES,
} from "./options";
import { fromVersion1 } from "./upgrade";

const t = (es: string, en: string): LocalizedText => ({ es, en });
const DIMENSION_TYPES = ["text", "integer", "boolean", "date", "datetime"] as const;

const v1: WidgetVersion = {
  size: {
    phone: { min: { w: 12, h: 3 }, recommended: { w: 12, h: 4 } },
    tablet: { min: { w: 4, h: 3 }, recommended: { w: 6, h: 4 } },
    desktop: { min: { w: 4, h: 3 }, recommended: { w: 6, h: 4 } },
  },
  data: {
    required: true,
    compare: false,
    slots: {
      category: {
        label: t("Categoría (una barra por cada una)", "Category (one bar each)"),
        min: 1,
        max: 1,
        roles: ["dimension"],
        types: DIMENSION_TYPES,
      },
      // With this slot, the series are its values and the first measure is used; without it,
      // each measure is a series.
      series: {
        label: t("Serie (los tramos de cada barra)", "Series (the segments of each bar)"),
        min: 0,
        max: 1,
        roles: ["dimension"],
        types: DIMENSION_TYPES,
      },
      values: {
        label: t("Valores", "Values"),
        min: 1,
        max: MAX_SERIES,
        roles: ["measure"],
        types: ["integer", "decimal", "float"],
      },
    },
    extra: {},
    // What each bar is 100 % of, and what each series makes over all the bars (ADR 0403).
    wholes: { bars: { category: 1 }, series: { series: 1 } },
  },
  // The click on a segment of a single row (ADR 0195 and 0205): its row and the field of its
  // measure.
  events: { [SELECT_EVENT]: SELECT_EVENT_DECLARATION },
  areas: null,
  options: z.strictObject({
    orientation: z.enum(ORIENTATIONS_BEFORE).default("horizontal"),
    showLegend: z.boolean().default(true),
    showLabels: z.boolean().default(false),
    maxCategories: z
      .number()
      .int()
      .min(BEFORE.minCategories)
      .max(BEFORE.maxCategories)
      .default(BEFORE.categories),
    maxSeries: z.number().int().min(2).max(MAX_SERIES).default(BEFORE.series),
  }),
  optionLabels: {
    orientation: t("Sentido de las barras", "Bar direction"),
    showLegend: t("Mostrar la lista de series", "Show the list of series"),
    showLabels: t("Escribir el porcentaje en cada tramo", "Write the percent on each segment"),
    maxCategories: t("Barras a la vista (el resto se junta)", "Bars shown (the rest are merged)"),
    maxSeries: t("Series a la vista (el resto se junta)", "Series shown (the rest are merged)"),
  },
  valueLabels: {
    orientation: {
      horizontal: t("Acostadas", "Horizontal"),
      vertical: t("De pie", "Vertical"),
    },
  },
  // Configured on screen (ADR 0362).
  panel: {
    sections: [
      {
        label: t("Apariencia", "Appearance"),
        options: ["orientation", "showLegend", "showLabels", "maxCategories", "maxSeries"],
      },
    ],
    labels: {
      showLegend: t("Lista de series", "List of series"),
      showLabels: t("Porcentaje en cada tramo", "Percent on each segment"),
    },
  },
};

const LISTED = { option: "showList", is: true } as const;

/** The parts that are not compared are behind: each one in its color leaves none to say anything. */
const BEHIND = {
  option: "others",
  is: "pale",
  or: { option: "paint", is: "one" },
} as const;

/** With `auto` nobody knows yet which ones they will be. */
const LYING = { option: "orientation", is: ["auto", "horizontal"] } as const;

/** A bar for each part, split by something else or in some measures. */
const SEVERAL = [[{ slot: "series", from: 1 }], [{ slot: "values", from: 2 }]] as const;
/** Everything in a single bar. */
const SINGLE = [
  [
    { slot: "series", upTo: 0 },
    { slot: "values", upTo: 1 },
  ],
] as const;
const only = (slots: typeof SEVERAL | typeof SINGLE, options: readonly string[]) =>
  Object.fromEntries(options.map((option) => [option, slots]));

/**
 * Version 2 (ADR 0441): a single bar says its parts in two rows of the grid, and several are compared
 * by the part that starts at the same edge.
 */
const v2: WidgetVersion = {
  ...v1,
  size: {
    phone: { min: { w: 12, h: 2 }, recommended: { w: 12, h: 4 } },
    tablet: { min: { w: 4, h: 2 }, recommended: { w: 6, h: 3 } },
    desktop: { min: { w: 3, h: 2 }, recommended: { w: 6, h: 3 } },
  },
  data: {
    required: true,
    compare: true,
    slots: {
      category: {
        label: t("Se parte por", "It is split by"),
        min: 1,
        max: 1,
        roles: ["dimension"],
        types: DIMENSION_TYPES,
        named: true,
      },
      // With this slot there is a bar for each part, and the first measure is used. Without it there
      // is one of them all or, with several measures, one for each part split in its measures.
      series: {
        label: t("Y cada una, por", "And each one, by"),
        min: 0,
        max: 1,
        roles: ["dimension"],
        types: DIMENSION_TYPES,
      },
      values: {
        label: t("Valor", "Value"),
        min: 1,
        max: MAX_SERIES,
        roles: ["measure"],
        types: ["integer", "decimal", "float"],
      },
    },
    extra: {},
    // What everything is, what each bar is 100 % of, and what each part makes over all of them
    // (ADR 0403).
    wholes: { whole: {}, bars: { category: 1 }, series: { series: 1 } },
  },
  options: z.strictObject({
    orientation: z.enum(ORIENTATIONS).default(DEFAULT_OPTIONS.orientation),
    thickness: z.enum(THICKNESSES).default(DEFAULT_OPTIONS.thickness),
    says: z.enum(SAYS).default(DEFAULT_OPTIONS.says),
    against: z.enum(AGAINST).default(DEFAULT_OPTIONS.against),
    strength: z.enum(STRENGTHS).default(DEFAULT_OPTIONS.strength),
    others: z.enum(OTHERS).default(DEFAULT_OPTIONS.others),
    writes: z.enum(WRITES).default(DEFAULT_OPTIONS.writes),
    lists: z.enum(LISTS).default(DEFAULT_OPTIONS.lists),
    shares: z.enum(SHARES).default(DEFAULT_OPTIONS.shares),
    subject: word,
    barsOrder: z.enum(BAR_ORDERS).default(DEFAULT_OPTIONS.barsOrder),
    maxBars: count(MIN_BARS, MAX_BARS),
    figures: z
      .array(z.strictObject({ says: z.enum(FIGURES).default(NEW_FIGURE), name: word }))
      .max(MAX_FIGURES)
      .default([...DEFAULT_OPTIONS.figures]),
    showWhole: z.boolean().default(DEFAULT_OPTIONS.showWhole),
    showLine: z.boolean().default(DEFAULT_OPTIONS.showLine),
    showNames: z.boolean().default(DEFAULT_OPTIONS.showNames),
    ...PARTS_FIELDS,
    ...LIST_FIELDS,
    facts: PARTS_FIELDS.facts.removeDefault().default([...DEFAULT_OPTIONS.facts]),
  }),
  optionLabels: {
    orientation: t("Sentido de las barras", "Bar direction"),
    thickness: t("Grosor de las barras", "Thickness of the bars"),
    says: t(
      "Qué dice la fuerza del color de una sola barra",
      "What the strength of the color of a single bar says",
    ),
    against: t(
      "Contra qué se compara cada barra con la fuerza del color",
      "What each bar is compared with by the strength of the color",
    ),
    strength: t("Fuerza del color, si no dice nada", "Strength of the color, if it says nothing"),
    others: t("Color de las demás partes", "Color of the other parts"),
    writes: t("Qué se escribe en cada tramo", "What is written in each stretch"),
    lists: t("Qué partes van en la tabla", "Which parts go in the table"),
    shares: t("Porcentajes escritos en las barras", "Percentages written in the bars"),
    subject: t(
      "La parte con que parten todas las barras (vacío: la mayor)",
      "The part all the bars start with (empty: the largest)",
    ),
    barsOrder: t("Qué barras van primero", "Which bars go first"),
    maxBars: t("Barras a la vista (el resto se junta)", "Bars shown (the rest are gathered)"),
    figures: t("Las cifras de cada barra, en su orden", "The figures of each bar, in their order"),
    "figures.*.says": t("Qué dice", "What it says"),
    "figures.*.name": t("Cómo se llama", "What it is called"),
    showWhole: t("Mostrar una barra con el total", "Show a bar with the total"),
    showLine: t("Mostrar la línea del total en todas", "Show the line of the total in all of them"),
    showNames: t("Mostrar los nombres de las partes", "Show the names of the parts"),
    ...PARTS_LABELS,
    ...LIST_LABELS,
  },
  valueLabels: {
    orientation: {
      auto: t("Fechas de pie, nombres acostados", "Dates standing, names lying down"),
      horizontal: t("Acostadas", "Horizontal"),
      vertical: t("De pie", "Vertical"),
    },
    thickness: {
      thin: t("Finas", "Thin"),
      medium: t("Medias", "Medium"),
      thick: t("Gruesas", "Thick"),
    },
    says: {
      change: t("Lo que cambió", "What changed"),
      half: t("Las que hacen la mitad", "The ones that make half"),
      none: t("Nada, solo las partes", "Nothing, only the parts"),
    },
    against: {
      none: t("Nada, solo las partes", "Nothing, only the parts"),
      whole: t("Cuánto se aleja del total", "How far it is from the total"),
      change: t("Cuánto cambió", "How much it changed"),
    },
    strength: { soft: t("Suave", "Soft"), full: t("Lleno", "Full") },
    others: {
      pale: t("Pálidas", "Pale"),
      full: t("Cada una en su color", "Each one in its color"),
    },
    writes: {
      auto: t("Lo que cabe", "What fits"),
      all: t("Nombre y cifras", "Name and figures"),
      name: t("Solo el nombre", "Only the name"),
      none: t("Nada", "Nothing"),
    },
    lists: {
      auto: t("Las que caben", "The ones that fit"),
      all: t("Todas", "All of them"),
      missing: t("Las que no se leen en la barra", "The ones that are not read in the bar"),
    },
    shares: {
      first: t("El de la primera parte", "That of the first part"),
      all: t("Los de todas", "Those of all of them"),
      none: t("Ninguno", "None"),
    },
    barsOrder: {
      auto: t("Fechas en orden, el resto por su parte", "Dates in order, the rest by their share"),
      share: t("Mayor parte", "Largest share"),
      least: t("Menor parte", "Smallest share"),
      largest: t("Mayor cifra", "Largest figure"),
      smallest: t("Menor cifra", "Smallest figure"),
      given: t("Como llegan", "As they come"),
      name: t("Por su nombre", "By name"),
      up: t("Las que más subieron", "The ones that rose the most"),
      down: t("Las que más bajaron", "The ones that fell the most"),
    },
    "figures.*.says": {
      value: t("La cifra de la primera parte", "The figure of the first part"),
      before: t("La cifra anterior", "The previous figure"),
      whole: t("Cuánto se aleja del total", "How far it is from the total"),
      points: t("Cuántos puntos cambió", "How many points it changed"),
      change: t("El cambio en cifra", "The change as a figure"),
      percent: t("El cambio en porcentaje", "The change as a percentage"),
    },
    ...PARTS_VALUE_LABELS,
    ...LIST_VALUE_LABELS,
  },
  askOnAdd: PARTS_ASKS,
  panel: {
    ...PARTS_PANEL,
    sections: [
      {
        label: t("Barras", "Bars"),
        options: [
          "orientation",
          "thickness",
          "subject",
          "says",
          "against",
          "strength",
          "others",
          "writes",
          "shares",
          "showNames",
          "barsOrder",
          "maxBars",
        ],
      },
      { label: t("Total", "Total"), options: ["showTotal", "showWhole", "showLine", "totalLabel"] },
      FACTS_SECTION,
      {
        label: t("Cifras", "Figures"),
        options: [
          "figures",
          "showList",
          "lists",
          "columns",
          "nowName",
          "rows",
          "order",
          "maxParts",
          "restName",
          "goneName",
          "mark",
        ],
      },
      ...LOOK_SECTIONS,
    ],
    ordered: ["facts", "columns", "figures"],
    add: {
      ...PARTS_PANEL.add,
      ...LIST_PANEL.add,
      figures: t("Agregar cifra", "Add a figure"),
      columns: t("Agregar cifra", "Add a figure"),
    },
    empty: {
      ...PARTS_PANEL.empty,
      ...LIST_PANEL.empty,
      subject: t("La mayor", "The largest"),
      "figures.*.name": t("Automático", "Automatic"),
    },
    labels: {
      ...PARTS_PANEL.labels,
      ...LIST_PANEL.labels,
      orientation: t("Sentido", "Direction"),
      thickness: t("Grosor", "Thickness"),
      subject: t("Parten con", "They start with"),
      says: t("El color fuerte dice", "The strong color says"),
      against: t("El color fuerte dice", "The strong color says"),
      strength: t("Color", "Color"),
      others: t("Las demás partes", "The other parts"),
      writes: t("Escrito en la barra", "Written in the bar"),
      shares: t("Porcentajes escritos", "Percentages written"),
      showNames: t("Nombres de las partes", "Names of the parts"),
      barsOrder: t("Primero van", "First go"),
      maxBars: t("Barras a la vista", "Bars shown"),
      showWhole: t("Barra del total", "Bar of the total"),
      showLine: t("Línea del total en todas", "Line of the total in all of them"),
      figures: t("Cifra", "Figure"),
      columns: t("Cifra", "Figure"),
      "figures.*.name": t("Nombre", "Name"),
      lists: t("En la tabla van", "In the table go"),
      order: t("Orden de las partes", "Order of the parts"),
    },
    when: {
      ...PARTS_PANEL.when,
      // A stretch says them too, when they fit in it.
      columns: { ...LISTED, or: { option: "writes", is: ["auto", "all"] } },
      lists: LISTED,
      mark: LISTED,
      goneName: LIST_PANEL.when.goneName,
      rows: [
        { ...LISTED, orFilled: SEVERAL },
        { ...LYING, orFilled: SINGLE },
      ],
      nowName: { ...LIST_PANEL.when.nowName, orFilled: SEVERAL },
      // What a single bar says with its strength is not what several do.
      strength: [
        { option: "says", is: "none", orFilled: SEVERAL },
        { option: "against", is: "none", orFilled: SINGLE },
        { ...BEHIND, orFilled: SINGLE },
      ],
      against: BEHIND,
      others: { option: "paint", is: "many" },
      // What goes beside each bar, and that of all of them: standing there is no place for it.
      figures: LYING,
      showWhole: LYING,
      totalLabel: { option: "showTotal", is: true, orFilled: SEVERAL },
    },
    // With a single bar there is nothing to compare it with, and with several there is no list.
    filled: {
      ...only(SEVERAL, [
        "orientation",
        "against",
        "others",
        "shares",
        "subject",
        "barsOrder",
        "maxBars",
        "figures",
        "showWhole",
        "showLine",
        "showNames",
      ]),
      ...only(SINGLE, [
        "says",
        "writes",
        "showList",
        "lists",
        "columns",
        "goneName",
        "mark",
        "totalChange",
        "cardPart",
      ]),
    },
  },
};

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "percent-bars",
    version: 2,
    name: t("Barras al 100 %", "100% bars"),
    description: t(
      "De qué se compone un total, en una barra o en varias que se comparan, y qué cambió.",
      "What a whole is made of, in one bar or in several that are compared, and what changed.",
    ),
    icon: "chart-bars-percent",
    category: "composition",
    exports: [],
  },
  versions: { 1: v1, 2: v2 },
  upgrades: {
    1: (previous) => ({ ...previous, options: fromVersion1(previous.options) }),
  },
  load,
};
