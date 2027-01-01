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
import {
  ABBREVIATE,
  FORMATS,
  MAX_DECIMALS,
  MAX_WORD,
  SCALE_TONES,
  SIDE_TONES,
} from "@mixto/widgets-kit/choices";
import { SELECT_EVENT, SELECT_EVENT_DECLARATION } from "@mixto/widgets-kit/control";
import { SCALE_TONE_LABELS, SIDE_TONE_LABELS } from "@mixto/widgets-kit/option-labels";
import { FORM_FIELDS } from "@mixto/widgets-kit/series-schema";
import { z } from "zod";
import { load } from "./client";
import {
  AGAINST,
  DEFAULT_OPTIONS,
  FACTS,
  FIGURES,
  MARKS,
  MAX_COLUMNS,
  MAX_FACTS,
  MAX_ROWS,
  MIN_SIDE,
  NAMED,
  NEW_FACT,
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
const SAID_ABOVE = { option: "facts.*.says", is: "whole" } as const;
const WITH_CARD = { option: "showCard", is: true } as const;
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
  starts: { question: "crossed" as const },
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
    color: z.enum(SCALE_TONES).default(DEFAULT_OPTIONS.color),
    paintedColor: z.enum(SIDE_TONES).default(DEFAULT_OPTIONS.paintedColor),
    underColor: z.enum(SIDE_TONES).default(DEFAULT_OPTIONS.underColor),
    overColor: z.enum(SIDE_TONES).default(DEFAULT_OPTIONS.overColor),
    mark: z.enum(MARKS).default(DEFAULT_OPTIONS.mark),
    facts: z
      .array(
        z.strictObject({
          says: z.enum(FACTS).default(NEW_FACT),
          name: z.string().max(MAX_WORD).default(""),
          detail: z.boolean().default(true),
        }),
      )
      .max(MAX_FACTS)
      .default([...DEFAULT_OPTIONS.facts]),
    figures: z.enum(FIGURES).default(DEFAULT_OPTIONS.figures),
    sums: z.enum(SUMS).default(DEFAULT_OPTIONS.sums),
    sumsName: z.string().max(MAX_WORD).default(DEFAULT_OPTIONS.sumsName),
    showBars: z.boolean().default(DEFAULT_OPTIONS.showBars),
    names: z.enum(NAMED).default(DEFAULT_OPTIONS.names),
    showScale: z.boolean().default(DEFAULT_OPTIONS.showScale),
    order: z.enum(ORDERS).default(DEFAULT_OPTIONS.order),
    maxColumns: z.number().int().min(MIN_SIDE).max(MAX_COLUMNS).default(DEFAULT_OPTIONS.maxColumns),
    maxRows: z.number().int().min(MIN_SIDE).max(MAX_ROWS).default(DEFAULT_OPTIONS.maxRows),
    showCard: z.boolean().default(DEFAULT_OPTIONS.showCard),
    showUsual: z.boolean().default(DEFAULT_OPTIONS.showUsual),
    showShare: z.boolean().default(DEFAULT_OPTIONS.showShare),
    showEnds: z.boolean().default(DEFAULT_OPTIONS.showEnds),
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
    color: t("Color, de menos a más intenso", "Color, from paler to stronger"),
    paintedColor: t("Color de lo que pasa el valor", "Color of what goes past the value"),
    underColor: t("Color de lo que está bajo el valor", "Color of what is under the value"),
    overColor: t("Color de lo que está sobre el valor", "Color of what is over the value"),
    mark: t("Qué celda se destaca", "Which cell stands out"),
    facts: t("Las cifras de arriba, en su orden", "The figures above, in their order"),
    "facts.*.says": t("Qué dice", "What it says"),
    "facts.*.name": t("Cómo se llama", "What it is called"),
    "facts.*.detail": t("Decir dónde está o de cuánto es", "Say where it is or out of how much"),
    figures: t("Escribir el valor en cada celda", "Write the value in each cell"),
    sums: t("De qué se dice el total o el promedio", "Of what the total or the average is said"),
    sumsName: t("Cómo se llama el total o el promedio", "What the total or the average is called"),
    showBars: t("Dibujar los totales con barras", "Draw the totals with bars"),
    names: t("Qué nombres se escriben", "Which names are written"),
    showScale: t("Mostrar la escala de color", "Show the color scale"),
    order: t("Qué filas van primero", "Which rows go first"),
    maxColumns: t("Columnas a la vista", "Columns shown"),
    maxRows: t("Filas a la vista", "Rows shown"),
    format: v1.optionLabels.format,
    decimals: v1.optionLabels.decimals,
    abbreviate: v1.optionLabels.abbreviate,
    showCard: t("Detalle al señalar", "Details on pointing"),
    showUsual: t(
      "En el detalle, comparar con su fila y su columna",
      "In the details, compare it with its row and its column",
    ),
    showShare: t("En el detalle, su parte del total", "In the details, its part of the total"),
    showEnds: t(
      "En el detalle, su más alto y su más bajo",
      "In the details, its highest and its lowest",
    ),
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
    color: SCALE_TONE_LABELS,
    paintedColor: SIDE_TONE_LABELS,
    underColor: SIDE_TONE_LABELS,
    overColor: SIDE_TONE_LABELS,
    "facts.*.says": {
      past: t("Cuántas pasan el valor", "How many go past the value"),
      rest: t("Cuántas no lo pasan", "How many do not"),
      high: t("El más alto", "The highest"),
      low: t("El más bajo", "The lowest"),
      whole: t("El total o promedio", "The total or average"),
    },
    names: {
      both: t("Filas y columnas", "Rows and columns"),
      rows: t("Solo filas", "Only rows"),
      columns: t("Solo columnas", "Only columns"),
      none: t("Ninguno", "None"),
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
        options: [
          "paint",
          "against",
          "scaleFrom",
          "limit",
          "painted",
          "color",
          "paintedColor",
          "underColor",
          "overColor",
          "mark",
          "showScale",
        ],
      },
      { label: t("Cifras de arriba", "Figures above"), options: ["facts"] },
      {
        label: t("Cifras de las celdas", "Figures of the cells"),
        options: ["figures", "format", "decimals", "abbreviate"],
      },
      {
        label: t("Totales y promedios", "Totals and averages"),
        options: ["sums", "sumsName", "showBars"],
      },
      {
        label: t("Filas y columnas", "Rows and columns"),
        options: ["names", "order", "maxRows", "maxColumns"],
      },
      {
        label: t("Al señalar", "On pointing"),
        options: ["showCard", "showUsual", "showShare", "showEnds"],
      },
    ],
    ordered: ["facts"],
    add: { facts: t("Agregar cifra", "Add a figure") },
    empty: { "facts.*.name": t("Automático", "Automatic") },
    labels: {
      paint: t("Qué se pinta", "What is painted"),
      against: t("Cada celda se compara con", "Each cell is compared with"),
      scaleFrom: t("La escala parte", "The scale starts"),
      limit: t("El valor", "The value"),
      painted: t("Se pinta", "Painted"),
      color: t("Color", "Color"),
      paintedColor: t("Color", "Color"),
      underColor: t("Bajo el valor", "Under the value"),
      overColor: t("Sobre el valor", "Over the value"),
      mark: t("Destacar", "Highlight"),
      facts: t("Cifra de arriba", "Figure above"),
      "facts.*.name": t("Nombre", "Name"),
      "facts.*.detail": t("Decir dónde o de cuánto", "Say where or out of how much"),
      figures: t("Escribirlas", "Write them"),
      sums: t("Total o promedio por", "Total or average by"),
      sumsName: t("Nombre", "Name"),
      showBars: t("Barras en los totales", "Bars in the totals"),
      names: t("Nombres a la vista", "Names shown"),
      showScale: t("Escala de color", "Color scale"),
      order: t("Orden de las filas", "Order of the rows"),
      format: t("Formato", "Format"),
      decimals: t("Decimales", "Decimals"),
      abbreviate: t("Abreviar", "Abbreviate"),
      showCard: t("Mostrar el detalle", "Show the details"),
      showUsual: t("Comparar con su fila y columna", "Compare with its row and column"),
      showShare: t("Su parte del total", "Its part of the total"),
      showEnds: t("Su más alto y su más bajo", "Its highest and its lowest"),
    },
    when: {
      against: BY_HEIGHT,
      scaleFrom: [BY_HEIGHT, { option: "against", is: "map" }],
      limit: LIMITED,
      painted: { option: "paint", is: "under" },
      color: BY_HEIGHT,
      paintedColor: { option: "paint", is: "under" },
      underColor: { option: "paint", is: ["auto", "sides"] },
      overColor: { option: "paint", is: ["auto", "sides"] },
      showBars: SAID,
      showUsual: WITH_CARD,
      showShare: WITH_CARD,
      showEnds: WITH_CARD,
    },
    asks: {
      [ROWS]: { when: { option: "sums", is: ["both", "rows"] }, unless: GATHERED },
      [COLUMNS]: { when: { option: "sums", is: ["both", "columns"] }, unless: GATHERED },
      [WHOLE]: { when: { ...SAID_ABOVE, or: BOTH }, unless: GATHERED },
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
