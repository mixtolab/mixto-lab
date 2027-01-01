/**
 * The heat map (ADR 0193 and 0396): a measure at the crossing of two dimensions, by its color. Since
 * version 2 it says where the highest and the lowest are and what each row and each column comes to,
 * and whoever builds the page says what its color means.
 */
import type {
  LocalizedText,
  SlotDeclaration,
  WidgetDefinition,
  WidgetVersion,
} from "@mixto/widgets";
import { ABBREVIATE, FORMATS, MAX_DECIMALS } from "@mixto/widgets-kit/choices";
import { SELECT_EVENT, SELECT_EVENT_DECLARATION } from "@mixto/widgets-kit/control";
import { FORM_FIELDS } from "@mixto/widgets-kit/series-schema";
import { z } from "zod";
import { load } from "./client";
import {
  AGAINST,
  DEFAULT_OPTIONS,
  FIGURES,
  MARKS,
  MAX_COLUMNS,
  MAX_ROWS,
  MIN_SIDE,
  ORDERS,
  PAINTS,
  SCALE_FROM,
  SIDES,
  SUMS,
} from "./options";
import { COLUMNS, ROWS, WHOLE } from "./read";
import { fromVersion1 } from "./upgrade";

const t = (es: string, en: string): LocalizedText => ({ es, en });
const dimension = (label: LocalizedText): SlotDeclaration => ({
  label,
  min: 1,
  max: 1,
  roles: ["dimension"],
  types: ["text", "integer", "boolean", "date", "datetime"],
});

const v1 = {
  size: {
    phone: { min: { w: 12, h: 3 }, recommended: { w: 12, h: 4 } },
    tablet: { min: { w: 4, h: 3 }, recommended: { w: 6, h: 4 } },
    desktop: { min: { w: 4, h: 3 }, recommended: { w: 6, h: 4 } },
  },
  data: {
    required: true,
    compare: false,
    slots: {
      x: dimension(t("Columnas", "Columns")),
      y: dimension(t("Filas", "Rows")),
      value: {
        label: t("Valor", "Value"),
        min: 1,
        max: 1,
        roles: ["measure"],
        types: ["integer", "decimal", "float"],
      },
    },
    extra: {},
  },
  // The click on a cell (ADR 0195 and 0205): its row and, as value, the value field.
  events: { [SELECT_EVENT]: SELECT_EVENT_DECLARATION },
  areas: null,
  options: z.strictObject({
    showValues: z.boolean().default(false),
    showScale: z.boolean().default(true),
    scaleFrom: z.enum(SCALE_FROM).default("min"),
    maxColumns: z.number().int().min(MIN_SIDE).max(MAX_COLUMNS).default(31),
    maxRows: z.number().int().min(MIN_SIDE).max(MAX_ROWS).default(24),
    format: z.enum(FORMATS).default("auto"),
    decimals: z.number().int().min(0).max(MAX_DECIMALS).nullable().default(null),
    abbreviate: z.enum(ABBREVIATE).default("auto"),
  }),
  optionLabels: {
    showValues: t("Escribir el valor en cada celda", "Write the value in each cell"),
    showScale: t("Mostrar la escala de color", "Show the color scale"),
    scaleFrom: t("Dónde empieza la escala", "Where the scale starts"),
    maxColumns: t("Columnas a la vista", "Columns shown"),
    maxRows: t("Filas a la vista", "Rows shown"),
    format: t("Formato del valor", "Value format"),
    decimals: t("Decimales (vacío: los de la columna)", "Decimals (empty: the column's)"),
    abbreviate: t("Abreviar el valor", "Abbreviate the value"),
  },
  valueLabels: {
    scaleFrom: {
      min: t("En el valor más bajo", "At the lowest value"),
      zero: t("En cero", "At zero"),
    },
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
  },
  // Configured on screen (ADR 0354).
  panel: {
    sections: [
      {
        label: t("Apariencia", "Appearance"),
        options: ["showValues", "showScale", "scaleFrom", "maxColumns", "maxRows"],
      },
      { label: t("Números", "Numbers"), options: ["format", "decimals", "abbreviate"] },
    ],
    labels: {
      showValues: t("Valor en cada celda", "Value in each cell"),
      showScale: t("Escala de color", "Color scale"),
      format: t("Formato", "Format"),
      decimals: t("Decimales", "Decimals"),
      abbreviate: t("Abreviar el valor", "Abbreviate the value"),
    },
  },
} satisfies WidgetVersion;

const LIMITED = { option: "paint", is: ["sides", "under"] } as const;
const SAID = { option: "sums", is: ["both", "rows", "columns"] } as const;
const BOTH = { option: "sums", is: "both" } as const;
/** With these, what a row comes to is worked out from its cells (`canGather`). */
const GATHERED = ["sum", "count", "count_rows", "min", "max"] as const;
const BY_HEIGHT = { option: "paint", is: ["auto", "more"] } as const;

/**
 * Version 2 (ADR 0396). What a whole row comes to is worked out by the widget when it can be (a sum,
 * a count, the lowest, the highest); an average or anything else has to be asked for, and that is
 * what the additional shapes are: the same measure without one of the two dimensions.
 */
const v2: WidgetVersion = {
  ...v1,
  size: {
    phone: { min: { w: 12, h: 3 }, recommended: { w: 12, h: 5 } },
    tablet: { min: { w: 4, h: 3 }, recommended: { w: 12, h: 4 } },
    desktop: { min: { w: 4, h: 3 }, recommended: { w: 12, h: 4 } },
  },
  data: {
    ...v1.data,
    extra: {
      [ROWS]: {
        label: t("El promedio de cada fila", "The average of each row"),
        required: false,
        compare: false,
        slots: { y: v1.data.slots.y, value: v1.data.slots.value },
      },
      [COLUMNS]: {
        label: t("El promedio de cada columna", "The average of each column"),
        required: false,
        compare: false,
        slots: { x: v1.data.slots.x, value: v1.data.slots.value },
      },
      [WHOLE]: {
        label: t("El promedio de todo", "The average of everything"),
        required: false,
        compare: false,
        slots: { value: v1.data.slots.value },
      },
    },
  },
  options: z.strictObject({
    paint: z.enum(PAINTS).default(DEFAULT_OPTIONS.paint),
    against: z.enum(AGAINST).default(DEFAULT_OPTIONS.against),
    scaleFrom: z.enum(SCALE_FROM).default(DEFAULT_OPTIONS.scaleFrom),
    limit: z.number().nullable().default(DEFAULT_OPTIONS.limit),
    painted: z.enum(SIDES).default(DEFAULT_OPTIONS.painted),
    red: z.enum(SIDES).default(DEFAULT_OPTIONS.red),
    mark: z.enum(MARKS).default(DEFAULT_OPTIONS.mark),
    showSummary: z.boolean().default(DEFAULT_OPTIONS.showSummary),
    figures: z.enum(FIGURES).default(DEFAULT_OPTIONS.figures),
    sums: z.enum(SUMS).default(DEFAULT_OPTIONS.sums),
    showScale: z.boolean().default(DEFAULT_OPTIONS.showScale),
    order: z.enum(ORDERS).default(DEFAULT_OPTIONS.order),
    maxColumns: z.number().int().min(MIN_SIDE).max(MAX_COLUMNS).default(DEFAULT_OPTIONS.maxColumns),
    maxRows: z.number().int().min(MIN_SIDE).max(MAX_ROWS).default(DEFAULT_OPTIONS.maxRows),
    showCard: z.boolean().default(DEFAULT_OPTIONS.showCard),
    ...FORM_FIELDS,
  }),
  optionLabels: {
    paint: t("Qué dice el color", "What the color says"),
    against: t("Con qué se compara cada celda", "What each cell is compared with"),
    scaleFrom: t("Dónde empieza la escala", "Where the scale starts"),
    limit: t(
      "El valor que separa (vacío: cero si hay a los dos lados; si no, cerca del promedio)",
      "The value that splits (empty: zero if there is something on both sides; if not, near the average)",
    ),
    painted: t("Qué lado se pinta", "Which side is painted"),
    red: t("Qué lado va en rojo", "Which side is red"),
    mark: t("Qué celda se destaca", "Which cell stands out"),
    showSummary: t(
      "Decir arriba cuál es el más alto, el más bajo y el total",
      "Say above which one is the highest, the lowest and the total",
    ),
    figures: t("Escribir el valor en cada celda", "Write the value in each cell"),
    sums: t("De qué se dice el total o el promedio", "Of what the total or the average is said"),
    showScale: t("Mostrar la escala de color", "Show the color scale"),
    order: t("Qué filas van primero", "Which rows go first"),
    maxColumns: t("Columnas a la vista", "Columns shown"),
    maxRows: t("Filas a la vista", "Rows shown"),
    format: v1.optionLabels.format,
    decimals: v1.optionLabels.decimals,
    abbreviate: v1.optionLabels.abbreviate,
    showCard: t("Detalle al señalar", "Details on pointing"),
  },
  valueLabels: {
    ...v1.valueLabels,
    paint: {
      auto: t("Según los datos", "By the data"),
      more: t("Más alto, más intenso", "The higher, the stronger"),
      sides: t("A los dos lados de un valor", "On both sides of a value"),
      under: t("Solo lo que pasa un valor", "Only what goes past a value"),
    },
    against: { map: t("Todo el mapa", "The whole map"), row: t("Su fila", "Its row") },
    painted: {
      under: t("Lo que está bajo", "What is under it"),
      over: t("Lo que está sobre", "What is over it"),
    },
    red: {
      under: t("Lo de abajo", "What is under it"),
      over: t("Lo de arriba", "What is over it"),
    },
    mark: {
      high: t("El más alto", "The highest"),
      low: t("El más bajo", "The lowest"),
      none: t("Ninguna", "None"),
    },
    figures: {
      fit: t("Si caben", "If they fit"),
      none: t("Nunca", "Never"),
    },
    sums: {
      both: t("Filas y columnas", "Rows and columns"),
      rows: t("Solo filas", "Only rows"),
      columns: t("Solo columnas", "Only columns"),
      none: t("No se dice", "Not said"),
    },
    order: {
      given: t("Como llegan", "As they come"),
      figure: t("Por su total o promedio", "By their total or average"),
    },
  },
  panel: {
    sections: [
      {
        label: t("Color", "Color"),
        options: ["paint", "against", "scaleFrom", "limit", "painted", "red", "mark", "showScale"],
      },
      {
        label: t("Cifras", "Figures"),
        options: ["showSummary", "figures", "sums", "format", "decimals", "abbreviate"],
      },
      {
        label: t("Filas y columnas", "Rows and columns"),
        options: ["order", "maxRows", "maxColumns"],
      },
      { label: t("Al señalar", "On pointing"), options: ["showCard"] },
    ],
    labels: {
      paint: t("Qué se pinta", "What is painted"),
      against: t("Cada celda se compara con", "Each cell is compared with"),
      scaleFrom: t("La escala parte", "The scale starts"),
      limit: t("El valor", "The value"),
      painted: t("Se pinta", "Painted"),
      red: t("En rojo", "In red"),
      mark: t("Destacar", "Highlight"),
      showSummary: t("Resumen arriba", "Summary above"),
      figures: t("En cada celda", "In each cell"),
      sums: t("Total o promedio por", "Total or average by"),
      showScale: t("Escala de color", "Color scale"),
      order: t("Orden de las filas", "Order of the rows"),
      format: t("Formato", "Format"),
      decimals: t("Decimales", "Decimals"),
      abbreviate: t("Abreviar", "Abbreviate"),
      showCard: t("Mostrar el detalle", "Show the details"),
    },
    when: {
      against: BY_HEIGHT,
      scaleFrom: [BY_HEIGHT, { option: "against", is: "map" }],
      limit: LIMITED,
      painted: { option: "paint", is: "under" },
      red: { option: "paint", is: ["auto", "sides"] },
    },
    asks: {
      [ROWS]: { when: { option: "sums", is: ["both", "rows"] }, unless: GATHERED },
      [COLUMNS]: { when: { option: "sums", is: ["both", "columns"] }, unless: GATHERED },
      [WHOLE]: { when: [SAID, { option: "showSummary", is: true, or: BOTH }], unless: GATHERED },
    },
  },
};

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "heatmap",
    version: 2,
    name: t("Mapa de calor", "Heatmap"),
    description: t(
      "Una medida en el cruce de dos dimensiones: dónde está lo más alto, lo más bajo y cuánto suma cada una.",
      "A measure where two dimensions cross: where the highest and the lowest are, and what each one comes to.",
    ),
    icon: "chart-heatmap",
    category: "relation",
    exports: [],
  },
  versions: { 1: v1, 2: v2 },
  upgrades: {
    1: (previous) => ({ ...previous, options: fromVersion1(previous.options) }),
  },
  load,
};
