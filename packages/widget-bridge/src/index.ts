/**
 * The bridge (ADR 0443): what took a figure from what it was to what it is, each cause starting where
 * the one before it ended; or what some steps that add and take come to.
 */
import type { LocalizedText, WidgetDefinition, WidgetVersion } from "@mixto/widgets";
import { SELECT_EVENT, SELECT_EVENT_DECLARATION } from "@mixto/widgets-kit/control";
import { ACCENT_VALUE_LABELS } from "@mixto/widgets-kit/option-labels";
import { HEIGHTS } from "@mixto/widgets-kit/parts/options";
import {
  count,
  LIST_VALUE_LABELS,
  PARTS_FIELDS,
  PARTS_LABELS,
  PARTS_PANEL,
  PARTS_SLOTS,
  PARTS_VALUE_LABELS,
  PARTS_WHOLES,
  word,
} from "@mixto/widgets-kit/parts/schema";
import { SERIES_COLORS } from "@mixto/widgets-kit/series";
import { z } from "zod";
import { load } from "./client";
import {
  COLUMNS,
  DIRECTIONS,
  FROM_ZERO,
  FULL,
  MAX_AFTER,
  MAX_COLUMNS,
  MAX_STEPS,
  MAX_SUBTOTALS,
  MIN_STEPS,
  NEW_COLUMN,
  DEFAULT_OPTIONS as OF,
  ORDERS,
} from "./options";

const t = (es: string, en: string): LocalizedText => ({ es, en });
const AUTOMATIC = t("Automático", "Automatic");

/** What it says of its parts as the others do. Its colors and its figures are its own. */
const SHARED = [
  "nowName",
  "comparedName",
  "showPeriods",
  "judgeOpenPeriod",
  "goodWhen",
  "changeDecimals",
  "restName",
  "goneName",
  "showCard",
  "cardShare",
  "format",
  "decimals",
  "abbreviate",
] as const;
type Shared = (typeof SHARED)[number];
const only = <All extends Readonly<Record<Shared, unknown>>>(all: All): Pick<All, Shared> => ({
  nowName: all.nowName,
  comparedName: all.comparedName,
  showPeriods: all.showPeriods,
  judgeOpenPeriod: all.judgeOpenPeriod,
  goodWhen: all.goodWhen,
  changeDecimals: all.changeDecimals,
  restName: all.restName,
  goneName: all.goneName,
  showCard: all.showCard,
  cardShare: all.cardShare,
  format: all.format,
  decimals: all.decimals,
  abbreviate: all.abbreviate,
});

const COLORS = {
  ...ACCENT_VALUE_LABELS,
  auto: t("Según si es bueno", "By whether it is good"),
};
const LYING = { option: "direction", is: ["auto", "lying"] } as const;
const WITH_CARD = { option: "showCard", is: true } as const;
const GATHERS = { option: "gather", is: true } as const;
const SUMS = { option: "showSums", is: true, or: WITH_CARD } as const;

const v1: WidgetVersion = {
  size: {
    phone: { min: { w: 12, h: 3 }, recommended: { w: 12, h: 5 } },
    tablet: { min: { w: 4, h: 3 }, recommended: { w: 6, h: 5 } },
    desktop: { min: { w: 3, h: 3 }, recommended: { w: 6, h: 5 } },
  },
  data: {
    required: true,
    compare: true,
    slots: {
      category: { ...PARTS_SLOTS.category, label: t("Causa o paso", "Cause or step") },
      within: { ...PARTS_SLOTS.within, label: t("Dentro de cada causa", "Inside each cause") },
      value: PARTS_SLOTS.value,
    },
    extra: {},
    // Both ends, also when the source cut its rows, and each cause when something else cuts it too.
    wholes: PARTS_WHOLES,
  },
  events: { [SELECT_EVENT]: SELECT_EVENT_DECLARATION },
  areas: null,
  options: z.strictObject({
    order: z.enum(ORDERS).default(OF.order),
    gather: z.boolean().default(OF.gather),
    maxSteps: count(MIN_STEPS, MAX_STEPS),
    showInside: z.boolean().default(OF.showInside),
    subtotals: z
      .array(z.strictObject({ after: z.string().max(MAX_AFTER).default(""), name: word }))
      .max(MAX_SUBTOTALS)
      .default([...OF.subtotals]),
    direction: z.enum(DIRECTIONS).default(OF.direction),
    showBand: z.boolean().default(OF.showBand),
    showLinks: z.boolean().default(OF.showLinks),
    rows: z.enum(HEIGHTS).default(OF.rows),
    upColor: z.enum(SERIES_COLORS).default(OF.upColor),
    downColor: z.enum(SERIES_COLORS).default(OF.downColor),
    full: z.enum(FULL).default(OF.full),
    fromZero: z.enum(FROM_ZERO).default(OF.fromZero),
    showScale: z.boolean().default(OF.showScale),
    showChange: z.boolean().default(OF.showChange),
    showPercent: z.boolean().default(OF.showPercent),
    showSums: z.boolean().default(OF.showSums),
    upName: word,
    downName: word,
    columns: z
      .array(z.strictObject({ says: z.enum(COLUMNS).default(NEW_COLUMN), name: word }))
      .max(MAX_COLUMNS)
      .default([...OF.columns]),
    cardFigures: z.boolean().default(OF.cardFigures),
    ...only(PARTS_FIELDS),
  }),
  optionLabels: {
    order: t("Qué causas van primero", "Which causes go first"),
    gather: t("Juntar las que no caben", "Gather the ones that do not fit"),
    maxSteps: t("Causas a la vista (el resto se junta)", "Causes shown (the rest are gathered)"),
    showInside: t("Abrir una causa para ver lo que tiene", "Open a cause to see what is in it"),
    subtotals: t(
      "Subtotales, cuando son pasos y no se compara",
      "Subtotals, when they are steps and nothing is compared",
    ),
    "subtotals.*.after": t("Después de", "After"),
    "subtotals.*.name": t("Cómo se llama", "What it is called"),
    direction: t("Cómo va", "Which way it goes"),
    showBand: t("Pintar la franja entre antes y ahora", "Paint the band between before and now"),
    showLinks: t("Unir cada causa con la siguiente", "Link each cause with the next one"),
    rows: t("Alto de las filas", "Height of the rows"),
    upColor: t("Color de lo que sube o suma", "Color of what goes up or adds"),
    downColor: t("Color de lo que baja o resta", "Color of what goes down or takes away"),
    full: t("Cuáles llevan el color lleno", "Which ones have the full color"),
    fromZero: t("El cero en la escala", "Zero in the scale"),
    showScale: t("Mostrar la escala", "Show the scale"),
    showChange: t("Decir arriba en cuánto terminó", "Say above what it came to"),
    showPercent: t("Decir arriba el porcentaje", "Say the percentage above"),
    showSums: t(
      "Decir arriba todo lo que sube y todo lo que baja",
      "Say above all that goes up and all that goes down",
    ),
    upName: t("Cómo se llama lo que sube o suma", "What goes up or adds is called"),
    downName: t("Cómo se llama lo que baja o resta", "What goes down or takes away is called"),
    columns: t("Lo que se dice de cada causa, en su orden", "What is said of each cause, in order"),
    "columns.*.says": t("Qué dice", "What it says"),
    "columns.*.name": t("Cómo se llama", "What it is called"),
    cardFigures: t(
      "En el detalle, de cuánto a cuánto",
      "In the details, from how much to how much",
    ),
    ...only(PARTS_LABELS as Readonly<Record<Shared, LocalizedText>>),
    cardShare: t(
      "En el detalle, su parte de todo lo que sube o baja",
      "In the details, its share of all that goes up or down",
    ),
  },
  valueLabels: {
    order: {
      auto: t("Automático", "Automatic"),
      size: t("Las que más movieron", "The ones that moved it the most"),
      up: t("Las que más suben", "The ones that go up the most"),
      down: t("Las que más bajan", "The ones that go down the most"),
      given: t("Como llegan", "As they come"),
      name: t("Por su nombre o fecha", "By name or date"),
    },
    direction: {
      auto: t("Automático", "Automatic"),
      lying: t("En filas", "In rows"),
      standing: t("En columnas", "In columns"),
    },
    rows: LIST_VALUE_LABELS.rows,
    upColor: COLORS,
    downColor: COLORS,
    full: {
      largest: t("Las que más pesan", "The ones that weigh the most"),
      all: t("Todas", "All of them"),
      none: t("Ninguna", "None"),
    },
    fromZero: {
      auto: t("Si cabe sin achicar las causas", "If it fits without shrinking the causes"),
      always: t("Siempre", "Always"),
      never: t("Nunca", "Never"),
    },
    "columns.*.says": {
      value: LIST_VALUE_LABELS["columns.*.says"].value,
      before: LIST_VALUE_LABELS["columns.*.says"].before,
      percent: LIST_VALUE_LABELS["columns.*.says"].percent,
      part: t("Su parte de lo que sube o baja", "Its share of what goes up or down"),
    },
    goodWhen: PARTS_VALUE_LABELS.goodWhen,
    format: PARTS_VALUE_LABELS.format,
    abbreviate: PARTS_VALUE_LABELS.abbreviate,
  },
  // Without what it is compared with there is no bridge: only the steps of something.
  startsCompared: true,
  askOnAdd: { compare: ["judgeOpenPeriod", "showPeriods"] },
  panel: {
    compared: ["comparedName", "goneName", "showPercent", "changeDecimals", "showBand"],
    sections: [
      {
        label: t("Qué muestra", "What it shows"),
        options: ["order", "gather", "maxSteps", "restName", "showInside", "nowName", "subtotals"],
      },
      { label: t("Forma", "Shape"), options: ["direction", "rows", "showLinks"] },
      { label: t("Colores", "Colors"), options: ["goodWhen", "upColor", "downColor", "full"] },
      { label: t("Ejes", "Axes"), options: ["fromZero", "showScale"] },
      {
        label: t("Cifras", "Figures"),
        options: ["showChange", "showSums", "upName", "downName", "columns"],
      },
      { label: t("Formato", "Format"), options: ["format", "decimals", "abbreviate"] },
      {
        label: t("Al señalar y tocar", "On pointing and touching"),
        options: ["showCard", "cardFigures", "cardShare"],
      },
    ],
    ordered: ["columns"],
    slotValues: { "subtotals.*.after": "category" },
    add: {
      columns: t("Agregar columna", "Add a column"),
      subtotals: t("Agregar subtotal", "Add a subtotal"),
    },
    empty: {
      nowName: AUTOMATIC,
      comparedName: AUTOMATIC,
      restName: t("3 más", "3 more"),
      goneName: PARTS_PANEL.empty.goneName,
      upName: t("Suben", "Up"),
      downName: t("Bajan", "Down"),
      "columns.*.name": AUTOMATIC,
    },
    labels: {
      order: t("Primero van", "First go"),
      gather: t("Juntar las que no caben", "Gather what does not fit"),
      maxSteps: t("Causas a la vista", "Causes shown"),
      showInside: t("Abrir cada causa", "Open each cause"),
      subtotals: t("Subtotal, si no se compara", "Subtotal, if nothing is compared"),
      "subtotals.*.after": t("Después de", "After"),
      "subtotals.*.name": t("Nombre", "Name"),
      direction: t("Cómo va", "Direction"),
      showBand: t("Franja entre antes y ahora", "Band between before and now"),
      showLinks: t("Líneas que unen", "Lines between them"),
      rows: t("Filas", "Rows"),
      upColor: t("Lo que sube o suma", "What goes up or adds"),
      downColor: t("Lo que baja o resta", "What goes down or takes away"),
      full: t("Color lleno", "Full color"),
      fromZero: t("El cero", "Zero"),
      showScale: t("Mostrar la escala", "Show the scale"),
      showChange: t("Cifra arriba", "Figure above"),
      showPercent: t("Porcentaje arriba", "Percentage above"),
      showSums: t("Lo que sube y lo que baja, arriba", "What goes up and down, above"),
      upName: t("Nombre de lo que sube o suma", "Name of what goes up or adds"),
      downName: t("Nombre de lo que baja o resta", "Name of what goes down or takes away"),
      columns: t("Columna", "Column"),
      "columns.*.name": t("Nombre", "Name"),
      cardFigures: t("De cuánto a cuánto", "From how much to how much"),
      nowName: t("Nombre de la llegada", "Name of where it gets to"),
      comparedName: t("Nombre de la partida", "Name of where it starts"),
      restName: t("Nombre de las que se juntan", "Name of the gathered ones"),
      goneName: PARTS_PANEL.labels.goneName,
      goodWhen: PARTS_PANEL.labels.goodWhen,
      judgeOpenPeriod: PARTS_PANEL.labels.judgeOpenPeriod,
      changeDecimals: PARTS_PANEL.labels.changeDecimals,
      showCard: PARTS_PANEL.labels.showCard,
      cardShare: t("Su parte de lo que sube o baja", "Its share of what goes up or down"),
      format: PARTS_PANEL.labels.format,
      decimals: PARTS_PANEL.labels.decimals,
      abbreviate: PARTS_PANEL.labels.abbreviate,
    },
    filled: { showInside: [[{ slot: "within", from: 1 }]] },
    when: {
      maxSteps: GATHERS,
      restName: GATHERS,
      // What there is after a step is only known when they go in their order.
      subtotals: { option: "order", is: ["auto", "given"] },
      rows: LYING,
      showScale: LYING,
      upName: SUMS,
      downName: SUMS,
      judgeOpenPeriod: { option: "goodWhen", is: ["up", "down"] },
      cardFigures: WITH_CARD,
      cardShare: WITH_CARD,
    },
  },
};

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "bridge",
    version: 1,
    name: t("Puente", "Bridge"),
    description: t(
      "Qué llevó una cifra de lo que era a lo que es, causa por causa.",
      "What took a figure from what it was to what it is, cause by cause.",
    ),
    icon: "chart-bridge",
    category: "composition",
    exports: [],
  },
  versions: { 1: v1 },
  upgrades: {},
  load,
};
