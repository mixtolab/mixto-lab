/**
 * How much of a goal is done (ADR 0173 and 0367). Until version 1 it was a value over its goal on a
 * thin arc; since version 2 it also has dates, and says how it is coming along.
 */
import type {
  LocalizedText,
  SlotDeclaration,
  WidgetDefinition,
  WidgetVersion,
} from "@mixto/widgets";
import { ABBREVIATE, ACCENTS, FORMATS, MAX_DECIMALS, MAX_WORD } from "@mixto/widgets-kit/choices";
import { z } from "zod";
import { load } from "./client";
import { DRAWINGS, FIGURES, GOAL_ROWS, LEADS } from "./options";
import { CLOSES, TARGETS } from "./pace";
import { UNTIL } from "./steps";

const t = (es: string, en: string): LocalizedText => ({ es, en });
const measure = (label: LocalizedText, min: number): SlotDeclaration => ({
  label,
  min,
  max: 1,
  roles: ["measure"],
  types: ["integer", "decimal", "float"],
});

const v1 = {
  size: {
    // A grid row measures 100 px in the factory theme: two fit the arc with its text.
    phone: { min: { w: 6, h: 2 }, recommended: { w: 6, h: 2 } },
    tablet: { min: { w: 4, h: 2 }, recommended: { w: 4, h: 2 } },
    desktop: { min: { w: 3, h: 2 }, recommended: { w: 3, h: 2 } },
  },
  data: {
    required: true,
    compare: false,
    slots: {
      value: measure(t("Valor", "Value"), 1),
      goal: { ...measure(t("Meta", "Goal"), 0), goalOf: { slot: "value" } },
    },
    extra: {},
  },
  events: {},
  areas: null,
  options: z.strictObject({
    goal: z.number().nullable().default(null),
    format: z.enum(FORMATS).default("auto"),
    decimals: z.number().int().min(0).max(MAX_DECIMALS).nullable().default(null),
    abbreviate: z.enum(ABBREVIATE).default("auto"),
    showValue: z.boolean().default(true),
    accent: z.enum(ACCENTS).default("chart1"),
    highlightReached: z.boolean().default(true),
  }),
  optionLabels: {
    goal: t("Meta escrita a mano", "Goal set by hand"),
    format: t("Formato del valor", "Value format"),
    decimals: t("Decimales (vacío: los de la columna)", "Decimals (empty: the column's)"),
    abbreviate: t("Abreviar el valor", "Abbreviate the value"),
    showValue: t("Mostrar el valor y la meta", "Show the value and the goal"),
    accent: t("Color del arco", "Arc color"),
    highlightReached: t("Marcar la meta cumplida", "Highlight a reached goal"),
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
    accent: {
      chart1: t("Color 1 del tema", "Theme color 1"),
      chart2: t("Color 2 del tema", "Theme color 2"),
      chart3: t("Color 3 del tema", "Theme color 3"),
      chart4: t("Color 4 del tema", "Theme color 4"),
      chart5: t("Color 5 del tema", "Theme color 5"),
      chart6: t("Color 6 del tema", "Theme color 6"),
    },
  },
} satisfies WidgetVersion;

const DATED = { option: "form", is: ["auto", "path"] } as const;
const WHOLE = { option: "form", is: ["auto", "path", "band", "arc"] } as const;
const ESTIMATED = [WHOLE, { option: "close", is: ["average", "last"] }] as const;

/**
 * Version 2 (ADR 0367): with dates, the goal goes along them, with an even pace and where it ends if
 * it goes on like this; without them, in one bar or in a thick arc. One made before keeps its thin
 * arc, which can still be chosen.
 */
const v2: WidgetVersion = {
  ...v1,
  size: {
    phone: { min: v1.size.phone.min, recommended: { w: 12, h: 4 } },
    tablet: { min: v1.size.tablet.min, recommended: { w: 8, h: 4 } },
    desktop: { min: v1.size.desktop.min, recommended: { w: 6, h: 4 } },
  },
  data: {
    ...v1.data,
    slots: {
      ...v1.data.slots,
      axis: {
        label: t("Fecha (dice cómo va)", "Date (says how it is going)"),
        min: 0,
        max: 1,
        roles: ["dimension"],
        types: ["date"],
      },
    },
  },
  options: v1.options.extend({
    form: z.enum(DRAWINGS).default("auto"),
    fill: z.boolean().default(true),
    goalName: z.string().max(MAX_WORD).default(""),
    target: z.enum(TARGETS).default("reach"),
    goalRows: z.enum(GOAL_ROWS).default("auto"),
    until: z.enum(UNTIL).default("auto"),
    showPace: z.boolean().default(true),
    close: z.enum(CLOSES).default("average"),
    showRange: z.boolean().default(true),
    showSummary: z.boolean().default(true),
    lead: z.enum(LEADS).default("value"),
    figures: z.enum(FIGURES).default("table"),
    showCard: z.boolean().default(true),
  }),
  optionLabels: {
    ...v1.optionLabels,
    form: t("Cómo se dibuja", "How it is drawn"),
    fill: t(
      "Rellenar bajo la línea y la distancia al ritmo parejo",
      "Fill under the line and the distance to an even pace",
    ),
    goalName: t(
      "Cómo se llama la meta (vacío: automático)",
      "What the goal is called (empty: automatic)",
    ),
    target: t(
      "Si la meta es llegar o no pasarse",
      "Whether the goal is to get there or not to go over",
    ),
    goalRows: t("De qué es la meta que trae cada fila", "What the goal of each row is of"),
    until: t("Hasta cuándo es la meta", "Until when the goal goes"),
    showPace: t("Comparar con un ritmo parejo", "Compare with an even pace"),
    close: t("Cómo se estima el cierre", "How the end is estimated"),
    showRange: t("Mostrar cuánto puede variar el cierre", "Show how much the end may vary"),
    showSummary: t(
      "Decir arriba cuánto va, cuánto falta y en cuánto cierra",
      "Say above how much is done, how much is missing and where it ends",
    ),
    lead: t("Qué se dice más grande", "What is said the largest"),
    figures: t("Las cifras de cada fecha", "The figures of each date"),
    showCard: t("Detalle al señalar una fecha", "Details on pointing at a date"),
  },
  valueLabels: {
    ...v1.valueLabels,
    form: {
      auto: t("Según los datos y el ancho", "By its data and its width"),
      path: t("Camino, fecha a fecha", "Path, date by date"),
      band: t("En una barra", "In one bar"),
      arc: t("En un arco", "In an arc"),
      plain: t("En un arco delgado, sin nada más", "In a thin arc, with nothing else"),
    },
    target: { reach: t("Alcanzarla", "To reach it"), limit: t("No pasarse", "Not to go over") },
    goalRows: {
      auto: t("Según cómo se calcula", "By how it is calculated"),
      each: t("De su fecha", "Of its date"),
      whole: t("De todo el período", "Of the whole period"),
    },
    until: {
      auto: t("Según las fechas", "By its dates"),
      data: t("La última fecha que llega", "The last date that arrives"),
      week: t("Fin de semana", "End of the week"),
      month: t("Fin de mes", "End of the month"),
      quarter: t("Fin de trimestre", "End of the quarter"),
      year: t("Fin de año", "End of the year"),
    },
    close: {
      average: t("Con el promedio", "With the average"),
      last: t("Con las últimas tres fechas", "With the last three dates"),
      none: t("No se estima", "It is not estimated"),
    },
    lead: { value: t("La cifra", "The figure"), share: t("El porcentaje", "The percentage") },
    figures: {
      table: t("En una tabla", "In a table"),
      axis: t("En una escala", "On a scale"),
      none: t("No se escriben", "They are not written"),
    },
  },
  panel: {
    sections: [
      {
        label: t("Dibujo", "Drawing"),
        options: ["form", "fill", "accent", "highlightReached", "showValue"],
      },
      {
        label: t("Meta", "Goal"),
        options: ["goal", "goalName", "target", "goalRows", "until"],
      },
      { label: t("Ritmo y cierre", "Pace and end"), options: ["showPace", "close", "showRange"] },
      {
        label: t("Cifras", "Figures"),
        options: ["showSummary", "lead", "figures", "format", "decimals", "abbreviate"],
      },
      { label: t("Al señalar una fecha", "On pointing at a date"), options: ["showCard"] },
    ],
    labels: {
      form: t("Forma", "Shape"),
      fill: t("Relleno", "Fill"),
      accent: t("Color", "Color"),
      highlightReached: t("Verde al cumplirla", "Green when reached"),
      showValue: t("Valor y meta bajo la cifra", "Value and goal under the figure"),
      goal: t("Escrita a mano", "Set by hand"),
      goalName: t("Cómo se llama", "What it is called"),
      target: t("La meta es", "The goal is"),
      goalRows: t("La de cada fila es", "That of each row is"),
      until: t("Hasta cuándo", "Until when"),
      showPace: t("Ritmo parejo", "Even pace"),
      close: t("Estimar el cierre", "Estimate the end"),
      showRange: t("Cuánto puede variar", "How much it may vary"),
      showSummary: t("Resumen arriba", "Summary above"),
      lead: t("En grande", "In large"),
      figures: t("Las de cada fecha", "Those of each date"),
      format: t("Formato", "Format"),
      decimals: t("Decimales", "Decimals"),
      abbreviate: t("Abreviar", "Abbreviate"),
      showCard: t("Mostrar el detalle", "Show the details"),
    },
    when: {
      fill: DATED,
      showValue: { option: "form", is: ["arc", "plain"] },
      goalName: WHOLE,
      target: WHOLE,
      until: WHOLE,
      showPace: WHOLE,
      close: WHOLE,
      showRange: [DATED, ...ESTIMATED],
      showSummary: WHOLE,
      lead: [WHOLE, { option: "showSummary", is: true, or: { option: "form", is: "arc" } }],
      figures: DATED,
      showCard: DATED,
    },
  },
};

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "goal-gauge",
    version: 2,
    name: t("Avance de la meta", "Goal progress"),
    description: t(
      "Cuánto va de una meta y, con fechas, cuánto falta y en cuánto cierra a este ritmo.",
      "How much of a goal is done and, with dates, how much is missing and where it ends at this pace.",
    ),
    icon: "gauge",
    category: "indicators",
    exports: [],
  },
  versions: { 1: v1, 2: v2 },
  upgrades: {
    // One made before keeps its thin arc.
    1: (previous) => ({ ...previous, options: { form: "plain", ...previous.options } }),
  },
  load,
};
