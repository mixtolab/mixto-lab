/**
 * What happened this time that does not always happen (ADR 0311 and 0411). Since version 2 it needs
 * no goal: what is told is what was least likely in the history of each one, with its proof.
 */
import type {
  LocalizedText,
  SlotDeclaration,
  WidgetDefinition,
  WidgetVersion,
} from "@mixto/widgets";
import {
  ABBREVIATE,
  GOOD_WHEN,
  MAX_DECIMALS,
  MAX_WORD,
  SIDE_TONES,
} from "@mixto/widgets-kit/choices";
import { SELECT_EVENT, SELECT_EVENT_DECLARATION } from "@mixto/widgets-kit/control";
import {
  looksLabels,
  looksValueLabels,
  LOOKS as NAME_LOOKS,
} from "@mixto/widgets-kit/names-schema";
import {
  ABBREVIATE_VALUE_LABELS,
  FORMAT_VALUE_LABELS,
  GOOD_WHEN_VALUE_LABELS,
  SIDE_TONE_LABELS,
} from "@mixto/widgets-kit/option-labels";
import { FORM_FIELDS } from "@mixto/widgets-kit/series-schema";
import { z } from "zod";
import { load } from "./client";
import {
  ABOUTS,
  AGAINST,
  CHANGES,
  DEFAULT_OPTIONS,
  type FindingsOptions,
  GOAL_IS,
  HEIGHTS,
  LEVELS,
  LOOKS,
  MAX_GROUPS,
  MAX_ROWS,
  NEW_NEWS,
  NEWS,
  OFTEN,
  ORDERS,
  RUNNING,
} from "./options";
import { WHOLE } from "./read";
import { fromVersion1 } from "./upgrade";

const t = (es: string, en: string): LocalizedText => ({ es, en });
const measure = (label: LocalizedText): SlotDeclaration => ({
  label,
  min: 1,
  max: 1,
  roles: ["measure"],
  types: ["integer", "decimal", "float"],
});

const VALUE = measure(t("Valor", "Value"));
const GOAL: SlotDeclaration = { ...measure(t("Meta", "Goal")), goalOf: { slot: "value" } };

const v1 = {
  size: {
    phone: { min: { w: 12, h: 1 }, recommended: { w: 12, h: 2 } },
    tablet: { min: { w: 4, h: 1 }, recommended: { w: 6, h: 2 } },
    desktop: { min: { w: 3, h: 1 }, recommended: { w: 5, h: 2 } },
  },
  data: {
    required: true,
    compare: false,
    slots: {
      member: {
        label: t("De quién se habla", "Who it is about"),
        min: 1,
        max: 1,
        roles: ["dimension"],
        types: ["text"],
      },
      axis: {
        label: t("Fechas (vacío: solo sirve la frase)", "Dates (empty: only the sentence works)"),
        min: 0,
        max: 1,
        roles: ["dimension"],
        types: ["date", "datetime"],
      },
      value: VALUE,
      goal: GOAL,
    },
    extra: {},
  },
  events: {},
  areas: null,
  options: z.strictObject({
    look: z.enum(["list", "sentence"]).default("list"),
    limit: z.number().int().min(1).max(10).default(3),
    names: NAME_LOOKS,
    abbreviate: z.enum(ABBREVIATE).default("never"),
  }),
  optionLabels: {
    look: t("Cómo se dice", "How it is said"),
    limit: t("Cuántas líneas, como máximo", "How many lines at most"),
    ...looksLabels("names"),
    abbreviate: t("Abreviar los valores", "Abbreviate the values"),
  },
  valueLabels: {
    look: {
      list: t("Una línea por cada uno", "One line for each"),
      sentence: t("Una frase sobre todos", "One sentence about all"),
    },
    abbreviate: ABBREVIATE_VALUE_LABELS,
    ...looksValueLabels("names"),
  },
  panel: {
    sections: [
      { label: t("Qué se dice", "What is said"), options: ["look", "limit", "abbreviate"] },
      { label: t("Ícono y color de un nombre", "Icon and color of a name"), options: ["names"] },
    ],
    labels: {
      limit: t("Líneas, como máximo", "Lines at most"),
      abbreviate: t("Abreviar", "Abbreviate"),
      "names.*.value": t("Nombre, como viene", "Name, as it comes"),
      "names.*.icon": t("Ícono", "Icon"),
    },
    add: { names: t("Agregar un nombre", "Add a name") },
    empty: { "names.*.icon": t("Sin ícono", "No icon") },
    // The list writes no amounts and only lines; the sentence draws no name apart.
    when: {
      limit: { option: "look", is: "list" },
      names: { option: "look", is: "list" },
      abbreviate: { option: "look", is: "sentence" },
    },
  },
  plainWhen: { option: "look", is: "sentence" },
} satisfies WidgetVersion;

const usual = DEFAULT_OPTIONS;
type BooleanOption = {
  [Key in keyof FindingsOptions]: FindingsOptions[Key] extends boolean ? Key : never;
}[keyof FindingsOptions];
const yes = (name: BooleanOption) => z.boolean().default(usual[name]);
const word = () => z.string().max(MAX_WORD).default("");

const FRONT = { option: "look", is: "front" } as const;
const LISTED = { option: "look", is: ["front", "list"] } as const;
/** It tells what happened, and not how far each one is from its goal. */
const OF_NEWS = { option: "about", is: "news", or: LISTED } as const;
/** How much each one changed is somewhere to be seen. */
const CHANGED = { option: "change", is: "none", not: true } as const;
const DRAWN = [FRONT, { option: "showDrawing", is: true }] as const;
/** The name of what is measured goes in the drawing and its card, and in what the sentence says. */
const NAMED = [
  { option: "look", is: "list", not: true },
  { option: "showDrawing", is: true, or: { option: "look", is: "sentence" } },
  { option: "about", is: "news", or: FRONT },
] as const;
const WITH_CARD = [...DRAWN, { option: "showCard", is: true }] as const;

const v2: WidgetVersion = {
  ...v1,
  size: {
    phone: { min: { w: 12, h: 1 }, recommended: { w: 12, h: 7 } },
    tablet: { min: { w: 4, h: 1 }, recommended: { w: 12, h: 5 } },
    desktop: { min: { w: 3, h: 1 }, recommended: { w: 12, h: 5 } },
  },
  data: {
    required: true,
    compare: false,
    slots: {
      member: {
        label: t("De quién se habla", "Who it is about"),
        min: 1,
        max: 1,
        roles: ["dimension"],
        types: ["text", "integer", "boolean"],
        named: true,
      },
      axis: {
        label: t("Fechas", "Dates"),
        min: 0,
        max: 1,
        roles: ["dimension"],
        types: ["date", "datetime"],
        proposed: true,
      },
      value: VALUE,
      goal: { ...GOAL, label: t("Meta (opcional)", "Goal (optional)"), min: 0 },
    },
    extra: {},
    wholes: { [WHOLE]: { axis: 1 } },
    before: 24,
  },
  events: { [SELECT_EVENT]: SELECT_EVENT_DECLARATION },
  options: z.strictObject({
    look: z.enum(LOOKS).default(usual.look),
    about: z.enum(ABOUTS).default(usual.about),
    every: z.enum(LEVELS).default(usual.every),
    against: z.enum(AGAINST).default(usual.against),
    running: z.enum(RUNNING).default(usual.running),
    goalIs: z.enum(GOAL_IS).default(usual.goalIs),
    goodWhen: z.enum(GOOD_WHEN).default(usual.goodWhen),
    often: z.enum(OFTEN).default(usual.often),
    news: z
      .array(z.strictObject({ says: z.enum(NEWS).default(NEW_NEWS), name: word() }))
      .max(NEWS.length)
      .default([...usual.news]),
    order: z.enum(ORDERS).default(usual.order),
    together: yes("together"),
    maxGroups: z.number().int().min(1).max(MAX_GROUPS).default(usual.maxGroups),
    each: z.number().int().min(1).max(MAX_ROWS).default(usual.each),
    limit: z.number().int().min(1).max(MAX_ROWS).default(usual.limit),
    showQuiet: yes("showQuiet"),
    showSearch: yes("showSearch"),
    showSince: yes("showSince"),
    showFigure: yes("showFigure"),
    showShare: yes("showShare"),
    change: z.enum(CHANGES).default(usual.change),
    showRank: yes("showRank"),
    showMarks: yes("showMarks"),
    names: NAME_LOOKS,
    showDrawing: yes("showDrawing"),
    height: z.enum(HEIGHTS).default(usual.height),
    showWindow: yes("showWindow"),
    showBefore: yes("showBefore"),
    showLevel: yes("showLevel"),
    showGoal: yes("showGoal"),
    showGrid: yes("showGrid"),
    color: z.enum(SIDE_TONES).default(usual.color),
    missColor: z.enum(SIDE_TONES).default(usual.missColor),
    showTotal: yes("showTotal"),
    totalName: word(),
    valueName: word(),
    ...FORM_FIELDS,
    changeDecimals: z.number().int().min(0).max(MAX_DECIMALS).nullable().default(null),
    showCard: yes("showCard"),
    showPlace: yes("showPlace"),
    showUsual: yes("showUsual"),
  }),
  optionLabels: {
    look: t("Cómo se muestra", "How it is shown"),
    about: t("De qué habla la frase", "What the sentence is about"),
    every: t("Qué se mira cada vez", "What is looked at each time"),
    against: t("Contra qué se compara cada vez", "What each time is compared with"),
    running: t("Qué se hace con lo que va incompleto", "What is done with what is not complete"),
    goalIs: t("Qué hay que hacer con la meta", "What is to be done with the goal"),
    goodWhen: t("Cuándo es bueno un cambio", "When a change is good"),
    often: t(
      "Qué tan seguido puede pasar algo para contarlo",
      "How often something may happen and be told",
    ),
    news: t("Qué se cuenta, en su orden", "What is told, in its order"),
    "news.*.says": t("Qué pasó", "What happened"),
    "news.*.name": t("Cómo se llama (vacío: automático)", "What it is called (empty: automatic)"),
    order: t("Qué va primero", "What goes first"),
    together: t("Juntar a los que les pasó lo mismo", "Put together those the same happened to"),
    maxGroups: t("Cuántas noticias se ven, como máximo", "How many things are seen at most"),
    each: t("Cuántos se ven de cada noticia", "How many of each thing are seen"),
    limit: t("Cuántas líneas se ven, como máximo", "How many lines are seen at most"),
    showQuiet: t("Mostrar los que están sin novedad", "Show those with nothing new"),
    showSearch: t("Buscar, si hay más de doce", "Search, if there are more than twelve"),
    showSince: t("Mostrar hace cuánto", "Show since when"),
    showFigure: t("Mostrar la última cifra", "Show the last figure"),
    showShare: t("Mostrar cuánto es de su meta", "Show how much of its goal it is"),
    change: t("Cómo se dice el cambio", "How the change is said"),
    showRank: t("Mostrar el puesto de cada uno", "Show the rank of each one"),
    showMarks: t("Mostrar su ícono o sus iniciales", "Show its icon or its initials"),
    ...looksLabels("names"),
    showDrawing: t("Mostrar el gráfico", "Show the chart"),
    height: t("Alto del gráfico", "Height of the chart"),
    showWindow: t("Marcar desde cuándo no pasaba", "Mark since when it had not happened"),
    showBefore: t("Marcar la vez anterior", "Mark the time before"),
    showLevel: t("Línea al nivel de ahora", "Line at the level of now"),
    showGoal: t("Mostrar la meta en el gráfico", "Show the goal in the chart"),
    showGrid: t("Líneas de fondo", "Grid lines"),
    color: t("Color", "Color"),
    missColor: t("Color de lo que no cumple", "Color of what does not meet it"),
    showTotal: t("Mostrar el total", "Show the total"),
    totalName: t("Nombre del total (vacío: automático)", "Name of the total (empty: automatic)"),
    valueName: t("Nombre de la cifra (vacío: el suyo)", "Name of the figure (empty: its own)"),
    format: t("Formato", "Format"),
    decimals: t("Decimales (vacío: los de la columna)", "Decimals (empty: the column's)"),
    abbreviate: t("Abreviar los valores", "Abbreviate the values"),
    changeDecimals: t(
      "Decimales del porcentaje de cambio (vacío: automático)",
      "Decimals of the percentage of change (empty: automatic)",
    ),
    showCard: t("Mostrar el detalle al señalar una fecha", "Show the detail on pointing at a date"),
    showPlace: t("El puesto de esa fecha entre todas", "The rank of that date among all of them"),
    showUsual: t("La mediana de todas", "The median of all of them"),
  },
  valueLabels: {
    look: {
      front: t("Lo menos común, con su gráfico", "The least common, with its chart"),
      list: t("Una línea por cada uno", "One line for each"),
      sentence: t("Una frase", "A sentence"),
    },
    about: {
      news: t("Lo que pasó", "What happened"),
      goal: t("Cuánto falta para la meta", "How far the goal is"),
    },
    every: {
      auto: t("Cada fecha, como viene", "Each date, as it comes"),
      day: t("Cada día", "Each day"),
      week: t("Cada semana", "Each week"),
      month: t("Cada mes", "Each month"),
      quarter: t("Cada trimestre", "Each quarter"),
      year: t("Cada año", "Each year"),
    },
    against: {
      previous: t("La vez anterior", "The time before"),
      week: t("El mismo día de la semana anterior", "The same day a week earlier"),
      year: t("Lo mismo de un año antes", "The same a year earlier"),
    },
    running: {
      out: t("Dejarlo fuera", "Leave it out"),
      in: t("Contarlo igual", "Count it anyway"),
    },
    goalIs: {
      reach: t("Alcanzarla", "Reach it"),
      stay: t("No pasarse", "Not go over it"),
    },
    goodWhen: GOOD_WHEN_VALUE_LABELS,
    often: {
      rare: t("Casi nunca", "Almost never"),
      some: t("De vez en cuando", "Now and then"),
      more: t("Hasta la mitad de las veces", "Up to half of the times"),
      all: t("Aunque le pase siempre", "However often it does"),
    },
    "news.*.says": {
      gone: t("Falta su dato", "Its data is missing"),
      new: t("Aparece por primera vez", "Here for the first time"),
      highest: t("Lo más alto en mucho tiempo", "Highest in a long time"),
      lowest: t("Lo más bajo en mucho tiempo", "Lowest in a long time"),
      rise: t("Su mayor subida en mucho tiempo", "Its largest rise in a long time"),
      fall: t("Su mayor baja en mucho tiempo", "Its largest fall in a long time"),
      up: t("Varias seguidas subiendo", "Several in a row going up"),
      down: t("Varias seguidas bajando", "Several in a row going down"),
      broke: t("Bajó después de varias subidas", "Fell after several rises"),
      back: t("Subió después de varias bajas", "Rose after several falls"),
      first: t("Pasó al primer lugar", "Took first place"),
      still: t("Sin moverse", "Not moving"),
      missed: t("Dejó de cumplir su meta", "Stopped meeting its goal"),
      reached: t("Volvió a cumplir su meta", "Met its goal again"),
      missing: t("Varias seguidas sin cumplir", "Several in a row missing it"),
      reaching: t("Varias seguidas cumpliendo", "Several in a row meeting it"),
      never: t("Nunca ha cumplido", "Has never met it"),
      always: t("Siempre ha cumplido", "Has always met it"),
    },
    order: {
      rare: t("Lo menos común", "The least common"),
      change: t("Lo que más cambió", "What changed the most"),
      size: t("Lo más grande", "The largest"),
      listed: t("El orden de la lista de abajo", "The order of the list below"),
    },
    change: {
      auto: t("Automático", "Automatic"),
      percent: t("En porcentaje", "As a percentage"),
      amount: t("En cantidad", "As an amount"),
      both: t("De las dos formas", "Both ways"),
      none: t("No decirlo", "Do not say it"),
    },
    height: {
      auto: t("El que quede en la pieza", "What is left in the widget"),
      small: t("Bajo", "Short"),
      medium: t("Medio", "Medium"),
      large: t("Alto", "Tall"),
    },
    color: SIDE_TONE_LABELS,
    missColor: SIDE_TONE_LABELS,
    format: FORMAT_VALUE_LABELS,
    abbreviate: ABBREVIATE_VALUE_LABELS,
    ...looksValueLabels("names"),
  },
  panel: {
    sections: [
      {
        label: t("Qué se mira", "What is looked at"),
        options: ["look", "about", "every", "against", "running", "goalIs"],
      },
      {
        label: t("Qué se cuenta", "What is told"),
        options: ["often", "order", "news"],
      },
      {
        label: t("Lista", "List"),
        options: [
          "together",
          "maxGroups",
          "each",
          "limit",
          "showSince",
          "showFigure",
          "showShare",
          "change",
          "showRank",
          "showQuiet",
          "showSearch",
        ],
      },
      {
        label: t("Gráfico", "Chart"),
        options: [
          "showDrawing",
          "height",
          "showWindow",
          "showBefore",
          "showLevel",
          "showGoal",
          "showGrid",
          "color",
          "missColor",
        ],
      },
      { label: t("Total", "Total"), options: ["showTotal", "totalName"] },
      {
        label: t("Números", "Numbers"),
        options: ["valueName", "goodWhen", "format", "decimals", "abbreviate", "changeDecimals"],
      },
      { label: t("Íconos", "Icons"), options: ["showMarks", "names"] },
      { label: t("Al señalar", "On pointing"), options: ["showCard", "showPlace", "showUsual"] },
    ],
    ordered: ["news"],
    add: {
      news: t("Agregar", "Add"),
      names: t("Agregar un nombre", "Add a name"),
    },
    empty: {
      "news.*.name": t("Automático", "Automatic"),
      "names.*.icon": t("Sin ícono", "No icon"),
      totalName: t("Automático", "Automatic"),
      valueName: t("El de la columna", "The column's"),
    },
    labels: {
      about: t("La frase habla de", "The sentence is about"),
      every: t("Cada vez es", "Each time is"),
      against: t("Se compara con", "Compared with"),
      running: t("Lo que va incompleto", "What is not complete"),
      goalIs: t("La meta es para", "The goal is to"),
      goodWhen: t("Es bueno", "Good is"),
      often: t("Algo se cuenta si le pasa", "Told if it happens to it"),
      order: t("Va primero", "Goes first"),
      "news.*.name": t("Nombre", "Name"),
      together: t("Juntar lo mismo", "Same things together"),
      maxGroups: t("Noticias, como máximo", "Things at most"),
      each: t("Cuántos de cada una", "How many of each"),
      limit: t("Líneas, como máximo", "Lines at most"),
      showQuiet: t("Los sin novedad", "Those with nothing new"),
      showSearch: t("Buscar", "Search"),
      showSince: t("Hace cuánto", "Since when"),
      showFigure: t("Última cifra", "Last figure"),
      showShare: t("Cuánto de su meta", "How much of its goal"),
      change: t("Cambio", "Change"),
      showRank: t("Puesto", "Rank"),
      showMarks: t("Ícono o iniciales", "Icon or initials"),
      "names.*.value": t("Nombre, como viene", "Name, as it comes"),
      "names.*.icon": t("Ícono", "Icon"),
      showDrawing: t("Mostrar", "Show"),
      height: t("Alto", "Height"),
      showWindow: t("Desde cuándo no pasaba", "Since when it had not happened"),
      showBefore: t("La vez anterior", "The time before"),
      showLevel: t("Nivel de ahora", "Level of now"),
      showGoal: t("Meta", "Goal"),
      missColor: t("Color de lo que no cumple", "Color of what misses it"),
      showTotal: t("Mostrar", "Show"),
      totalName: t("Nombre", "Name"),
      valueName: t("Nombre de la cifra", "Name of the figure"),
      decimals: t("Decimales", "Decimals"),
      abbreviate: t("Abreviar", "Abbreviate"),
      changeDecimals: t("Decimales del cambio", "Decimals of the change"),
      showCard: t("Mostrar el detalle", "Show the detail"),
      showPlace: t("Puesto entre las fechas", "Rank among the dates"),
      showUsual: t("Mediana", "Median"),
    },
    when: {
      about: { option: "look", is: "sentence" },
      every: OF_NEWS,
      against: OF_NEWS,
      running: OF_NEWS,
      goalIs: OF_NEWS,
      often: OF_NEWS,
      order: OF_NEWS,
      news: OF_NEWS,
      together: FRONT,
      maxGroups: [FRONT, { option: "together", is: true }],
      each: [FRONT, { option: "together", is: true }],
      limit: [LISTED, { option: "together", is: false, or: { option: "look", is: "list" } }],
      showQuiet: LISTED,
      showSearch: FRONT,
      showSince: FRONT,
      showFigure: LISTED,
      showShare: LISTED,
      change: OF_NEWS,
      showRank: FRONT,
      showMarks: LISTED,
      names: [LISTED, { option: "showMarks", is: true }],
      showDrawing: FRONT,
      ...Object.fromEntries(
        [
          "height",
          "showWindow",
          "showBefore",
          "showLevel",
          "showGoal",
          "showGrid",
          "color",
          "missColor",
          "showCard",
        ].map((option) => [option, DRAWN]),
      ),
      showPlace: WITH_CARD,
      showUsual: WITH_CARD,
      showTotal: OF_NEWS,
      totalName: [LISTED, { option: "showTotal", is: true }],
      valueName: NAMED,
      goodWhen: [OF_NEWS, CHANGED],
      changeDecimals: [OF_NEWS, { option: "change", is: ["auto", "percent", "both"] }],
    },
  },
};

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "findings",
    version: 2,
    name: t("Lo que pasó", "What happened"),
    description: t(
      "Lo que pasó la última vez que no pasa siempre: a quién, desde cuándo no pasaba y su historia para comprobarlo.",
      "What happened the last time that does not always happen: to whom, since when it had not, and its history to prove it.",
    ),
    icon: "list-checks",
    category: "analysis",
    exports: [],
  },
  versions: { 1: v1, 2: v2 },
  upgrades: {
    1: (previous) => ({ ...previous, options: fromVersion1(previous.options) }),
  },
  load,
};
