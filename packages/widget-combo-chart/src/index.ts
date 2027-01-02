/**
 * Bars and lines, two measures of the same things (ADR 0192), each with its shape. The projection of
 * the lines, reference lines, bands and annotations are capabilities of this type. Since version 4
 * (ADR 0361) each one goes in a drawing of its own, and all of it is configured on screen.
 */
import type { LocalizedText, WidgetDefinition, WidgetVersion } from "@mixto/widgets";
import { GOOD_WHEN, MAX_DECIMALS, MAX_WORD } from "@mixto/widgets-kit/choices";
import { SHADED_DAYS } from "@mixto/widgets-kit/columns";
import { CHANGE_OPTION_LABELS, CHANGE_OPTIONS } from "@mixto/widgets-kit/comparison-schema";
import { SELECT_EVENT, SELECT_EVENT_DECLARATION } from "@mixto/widgets-kit/control";
import {
  DIFFERENCES_VALUE_LABELS,
  GOOD_WHEN_VALUE_LABELS,
  SHADED_VALUE_LABELS,
} from "@mixto/widgets-kit/option-labels";
import {
  ABBREVIATE_VALUE_LABELS,
  AXES_OPTION_LABELS,
  AXES_OPTIONS,
  AXIS_SLOT,
  COLOR_VALUE_LABELS,
  COLORS,
  FORM_FIELDS,
  FORMAT_VALUE_LABELS,
  LINE_LOOK_OPTION_LABELS,
  LINE_LOOK_OPTIONS,
  LINE_LOOK_VALUE_LABELS,
  MARGIN_OPTION_LABELS,
  MARGIN_OPTIONS,
  MARGIN_VALUE_LABELS,
  MARK_OPTION_LABELS,
  MARK_OPTIONS,
  MARK_SIDE_LABELS,
  MARK_SIDE_VALUE_LABELS,
  MARK_VALUE_LABELS,
  MARKS_PANEL,
  MARKS_SECTION,
  measuresSlot,
  NAMES,
  SERIES_SIZE,
  SMOOTH_LABEL,
  TWO_AXES_MARK_OPTIONS,
} from "@mixto/widgets-kit/series-schema";
import { z } from "zod";
import { load } from "./client";
import {
  DIFFERENCES,
  FIGURES,
  FILLS,
  FIRSTS,
  HEADLINES,
  JOINS,
  LAYOUTS,
  LINE_HEIGHTS,
  LINE_STARTS,
  readOptions,
} from "./options";

const t = (es: string, en: string): LocalizedText => ({ es, en });
const SIDES = [
  ["left", t("izquierda (barras)", "left (bars)")],
  ["right", t("derecha (líneas)", "right (lines)")],
] as const;

const OPTIONS = z.strictObject({
  stacked: z.boolean().default(false),
  barNames: NAMES,
  lineNames: NAMES,
  showLegend: z.boolean().default(true),
  leftFormat: FORM_FIELDS.format,
  leftDecimals: FORM_FIELDS.decimals,
  leftAbbreviate: FORM_FIELDS.abbreviate,
  rightFormat: FORM_FIELDS.format,
  rightDecimals: FORM_FIELDS.decimals,
  rightAbbreviate: FORM_FIELDS.abbreviate,
  ...MARK_OPTIONS,
});

/** Version 1: its lines are always straight. Its frozen copy does not change. */
const v1: WidgetVersion = {
  size: SERIES_SIZE,
  data: {
    required: true,
    // Period comparison arrives with another change (ADR 0192, «The period comparison»).
    compare: false,
    slots: {
      axis: AXIS_SLOT,
      bars: {
        ...measuresSlot(t("Barras (eje de la izquierda)", "Bars (left axis)"), 1),
        alongside: { options: ["barNames"], places: ["annotations.*.series"] },
      },
      lines: {
        ...measuresSlot(t("Líneas (eje de la derecha)", "Lines (right axis)"), 1),
        alongside: {
          slots: ["projection"],
          options: ["lineNames"],
          places: ["annotations.*.series"],
        },
      },
      projection: measuresSlot(t("Proyección de cada línea", "Projection of each line"), 0),
    },
    extra: {},
  },
  // A click on a point or a category (ADR 0205), since version 1.
  events: { [SELECT_EVENT]: SELECT_EVENT_DECLARATION },
  areas: null,
  options: OPTIONS,
  optionLabels: {
    stacked: t("Apilar las barras", "Stack the bars"),
    barNames: t(
      "Nombre de cada barra, en el orden de su ranura (vacío: el de la columna)",
      "Name of each bar, in the order of its slot (empty: the column's)",
    ),
    lineNames: t(
      "Nombre de cada línea, en el orden de su ranura (vacío: el de la columna)",
      "Name of each line, in the order of its slot (empty: the column's)",
    ),
    showLegend: t("Mostrar la leyenda", "Show the legend"),
    ...Object.fromEntries(
      SIDES.flatMap(([side, name]) => [
        [`${side}Format`, t(`Formato del eje de la ${name.es}`, `Format of the ${name.en} axis`)],
        [
          `${side}Decimals`,
          t(
            `Decimales del eje de la ${name.es} (vacío: los de la columna)`,
            `Decimals of the ${name.en} axis (empty: the column's)`,
          ),
        ],
        [
          `${side}Abbreviate`,
          t(`Abreviar el eje de la ${name.es}`, `Abbreviate the ${name.en} axis`),
        ],
      ]),
    ),
    ...MARK_OPTION_LABELS,
  },
  valueLabels: {
    leftFormat: FORMAT_VALUE_LABELS,
    rightFormat: FORMAT_VALUE_LABELS,
    leftAbbreviate: ABBREVIATE_VALUE_LABELS,
    rightAbbreviate: ABBREVIATE_VALUE_LABELS,
    ...MARK_VALUE_LABELS,
  },
};

/** Version 2 (ADR 0339): the lines curve between their points, or not. */
const v2: WidgetVersion = {
  ...v1,
  options: OPTIONS.extend({ smooth: z.boolean().default(true) }),
  optionLabels: { ...v1.optionLabels, smooth: SMOOTH_LABEL },
  panel: {
    sections: [
      { label: t("Apariencia", "Appearance"), options: ["smooth", "stacked", "showLegend"] },
      {
        label: t("Eje de la izquierda (barras)", "Left axis (bars)"),
        options: ["leftFormat", "leftDecimals", "leftAbbreviate"],
      },
      {
        label: t("Eje de la derecha (líneas)", "Right axis (lines)"),
        options: ["rightFormat", "rightDecimals", "rightAbbreviate"],
      },
      MARKS_SECTION,
    ],
    code: ["barNames", "lineNames"],
    labels: {
      ...MARKS_PANEL.labels,
      showLegend: t("Leyenda", "Legend"),
      barNames: t("nombre de cada barra", "name of each bar"),
      lineNames: t("nombre de cada línea", "name of each line"),
      ...Object.fromEntries(
        SIDES.flatMap(([side]) => [
          [`${side}Format`, t("Formato", "Format")],
          [`${side}Decimals`, t("Decimales", "Decimals")],
          [`${side}Abbreviate`, t("Abreviar los valores", "Abbreviate the values")],
        ]),
      ),
    },
    add: MARKS_PANEL.add,
    when: MARKS_PANEL.when,
    slotValues: MARKS_PANEL.slotValues,
  },
};

/** Version 3 (ADR 0348): each reference line and value band says its axis. */
const OPTIONS_V3 = OPTIONS.extend({ smooth: z.boolean().default(true), ...TWO_AXES_MARK_OPTIONS });
const v3: WidgetVersion = {
  ...v2,
  options: OPTIONS_V3,
  optionLabels: { ...v2.optionLabels, ...MARK_SIDE_LABELS },
  valueLabels: { ...v2.valueLabels, ...MARK_SIDE_VALUE_LABELS },
};

const { axisMin, axisMax, valueTitle, ...SHARED_AXES } = AXES_OPTIONS;
const { areaStrength: _noAreas, ...LINE_LOOK } = LINE_LOOK_OPTIONS;
const { areaStrength: _noAreaLabel, ...LINE_LOOK_LABELS } = LINE_LOOK_OPTION_LABELS;
const { areaStrength: _noAreaNames, ...LINE_LOOK_NAMES } = LINE_LOOK_VALUE_LABELS;
const WORD = z.string().max(MAX_WORD).default("");

const APART = { option: "layout", is: "apart" } as const;
const OVER = { option: "layout", is: "over" } as const;
const TABLE = { option: "figures", is: ["columns", "both"] } as const;
const AXIS = { option: "figures", is: ["axis", "both"] } as const;
const JOINED = { option: "join", is: ["dates", "always"] } as const;
/** The columns of a table, or of two drawings, are there to be told apart. */
const COLUMNS = { ...APART, or: TABLE } as const;

/**
 * Version 4 (ADR 0361): each measure in a drawing of its own, with the same columns, its figures
 * over it and what the two have to do with each other.
 */
const v4: WidgetVersion = {
  ...v3,
  size: {
    phone: { min: SERIES_SIZE.phone.min, recommended: { w: 12, h: 5 } },
    tablet: { min: SERIES_SIZE.tablet.min, recommended: { w: 8, h: 5 } },
    desktop: { min: SERIES_SIZE.desktop.min, recommended: { w: 6, h: 5 } },
  },
  // What a rate or an average is in all the period, its source says (ADR 0426).
  data: { ...v1.data, compare: true, wholes: { whole: {} } } as WidgetVersion["data"],
  says: ({ options }) => (readOptions(options).headline === "none" ? [] : ["whole"]),
  options: OPTIONS_V3.extend({
    barColors: COLORS,
    lineColors: COLORS,
    layout: z.enum(LAYOUTS).default("apart"),
    first: z.enum(FIRSTS).default("lines"),
    lineHeight: z.enum(LINE_HEIGHTS).default("medium"),
    lineStart: z.enum(LINE_STARTS).default("values"),
    join: z.enum(JOINS).default("dates"),
    lineHalo: z.boolean().default(true),
    ...LINE_LOOK,
    fill: z.enum(FILLS).default("soft"),
    figures: z.enum(FIGURES).default("columns"),
    headline: z.enum(HEADLINES).default("both"),
    sayTogether: z.boolean().default(true),
    shade: z.enum(SHADED_DAYS).default("none"),
    leftMin: axisMin,
    leftMax: axisMax,
    leftTitle: valueTitle,
    rightMin: axisMin,
    rightMax: axisMax,
    rightTitle: valueTitle,
    ...SHARED_AXES,
    ...MARGIN_OPTIONS,
    differences: z.enum(DIFFERENCES).default("percent"),
    changeDecimals: z.number().int().min(0).max(MAX_DECIMALS).nullable().default(null),
    barsGoodWhen: z.enum(GOOD_WHEN).default("neither"),
    linesGoodWhen: z.enum(GOOD_WHEN).default("neither"),
    showCompared: z.boolean().default(true),
    comparedName: WORD,
    differenceName: WORD,
    ...CHANGE_OPTIONS,
    showCard: z.boolean().default(true),
  }),
  optionLabels: {
    ...v3.optionLabels,
    ...LINE_LOOK_LABELS,
    ...CHANGE_OPTION_LABELS,
    ...MARGIN_OPTION_LABELS,
    showLegend: t(
      "Mostrar los nombres, si las cifras van en un eje",
      "Show the names, if the figures go on an axis",
    ),
    barColors: t(
      "Color de cada barra, en el orden de su ranura",
      "Color of each bar, in the order of its slot",
    ),
    lineColors: t(
      "Color de cada línea, en el orden de su ranura",
      "Color of each line, in the order of its slot",
    ),
    layout: t("Un dibujo para cada medida, o uno solo", "A drawing for each measure, or only one"),
    first: t("Cuál va arriba, con un dibujo cada una", "Which goes on top, with a drawing each"),
    lineHeight: t(
      "Alto del dibujo de las líneas, con un dibujo cada una",
      "Height of the drawing of the lines, with a drawing each",
    ),
    lineStart: t("Desde dónde parten las líneas", "Where the lines start from"),
    join: t(
      "Cuándo se unen los puntos de una línea; sin unir, cada uno va sobre un tallo desde cero",
      "When the points of a line are joined; if not, each one goes on a stem from zero",
    ),
    lineHalo: t(
      "Un borde alrededor de cada línea, para separarla de las barras",
      "An edge around each line, to keep it apart from the bars",
    ),
    fill: t("Fuerza del color de las barras", "How strong the color of the bars is"),
    figures: t("Dónde van las cifras", "Where the figures go"),
    headline: t("Qué cifras van en grande", "Which figures are said large"),
    sayTogether: t(
      "Decir si las dos medidas se mueven juntas o, sin fechas, cuál es la más alta",
      "Say whether the two measures move together or, without dates, which is the highest",
    ),
    shade: t("Días que se distinguen con un fondo", "Days told apart with a background"),
    leftMin: t(
      "Desde qué valor parte el eje de las barras, al menos (vacío: el de los datos)",
      "From which value the axis of the bars starts, at least (empty: that of the data)",
    ),
    leftMax: t(
      "Hasta qué valor llega el eje de las barras, al menos (vacío: el de los datos)",
      "Up to which value the axis of the bars goes, at least (empty: that of the data)",
    ),
    leftTitle: t(
      "Título del eje de las barras, y nombre de su total",
      "Title of the axis of the bars, and name of their total",
    ),
    rightMin: t(
      "Mínimo del eje de las líneas (vacío: automático)",
      "Minimum of the axis of the lines (empty: automatic)",
    ),
    rightMax: t(
      "Máximo del eje de las líneas (vacío: automático)",
      "Maximum of the axis of the lines (empty: automatic)",
    ),
    rightTitle: t("Título del eje de las líneas", "Title of the axis of the lines"),
    showCategories: t(
      "Mostrar los nombres, o las fechas, de cada columna",
      "Show the names, or the dates, of each column",
    ),
    categoryTitle: t("Título de los nombres o las fechas", "Title of the names or dates"),
    gridLines: AXES_OPTION_LABELS.gridLines,
    differences: t(
      "Diferencia con lo que se compara, en cada columna",
      "Difference with what it is compared with, in each column",
    ),
    changeDecimals: t(
      "Decimales de los porcentajes de diferencia (vacío: automático)",
      "Decimals of the difference percentages (empty: automatic)",
    ),
    barsGoodWhen: t("Qué variación es buena, en las barras", "Which change is good, in the bars"),
    linesGoodWhen: t("Qué variación es buena, en las líneas", "Which change is good, in the lines"),
    showCompared: t("Comparar cada medida", "Compare each measure"),
    comparedColor: t("Color de lo que se compara", "Color of what is compared"),
    comparedStroke: t(
      "Trazo de lo que se compara, en las líneas",
      "Stroke of what is compared, in the lines",
    ),
    comparedName: t(
      "Cómo se llama lo que se compara (vacío: automático)",
      "What it is compared with is called (empty: automatic)",
    ),
    differenceName: t(
      "Cómo se llama la diferencia (vacío: Diferencia)",
      "What the difference is called (empty: Difference)",
    ),
    showCard: t("Detalle al señalar una columna", "Details on pointing at a column"),
  },
  valueLabels: {
    ...v3.valueLabels,
    ...LINE_LOOK_NAMES,
    ...MARGIN_VALUE_LABELS,
    "barColors.*": COLOR_VALUE_LABELS,
    "lineColors.*": COLOR_VALUE_LABELS,
    layout: {
      apart: t("Una sobre otra", "One above the other"),
      over: t("Líneas encima de las barras", "Lines over the bars"),
    },
    first: { lines: t("Las líneas", "The lines"), bars: t("Las barras", "The bars") },
    lineHeight: {
      small: t("Bajo", "Low"),
      medium: t("Medio", "Medium"),
      large: t("Alto", "High"),
    },
    lineStart: { values: t("Sus valores", "Their values"), zero: t("Cero", "Zero") },
    join: {
      dates: t("Solo entre fechas", "Only between dates"),
      always: t("Siempre", "Always"),
      never: t("Nunca", "Never"),
    },
    fill: { soft: t("Suave", "Soft"), full: t("Completo", "Full") },
    figures: {
      columns: t("En una tabla, si caben", "In a table, if they fit"),
      axis: t("En un eje", "On an axis"),
      both: t("En una tabla y en un eje", "In a table and on an axis"),
    },
    headline: {
      both: t("Las dos medidas", "Both measures"),
      bars: t("Solo las barras", "Only the bars"),
      lines: t("Solo las líneas", "Only the lines"),
      none: t("Ninguna", "None"),
    },
    shade: SHADED_VALUE_LABELS,
    differences: DIFFERENCES_VALUE_LABELS,
    barsGoodWhen: GOOD_WHEN_VALUE_LABELS,
    linesGoodWhen: GOOD_WHEN_VALUE_LABELS,
  },
  askOnAdd: { compare: ["showCompared", "showPeriods"] },
  panel: {
    series: [
      {
        slot: "bars",
        name: t("Barras", "Bars"),
        add: t("Agregar barras", "Add bars"),
        remove: t("Quitar estas barras", "Remove these bars"),
        options: ["barNames", "barColors"],
        places: ["annotations.*.series"],
      },
      {
        slot: "lines",
        name: t("Líneas", "Lines"),
        add: t("Agregar línea", "Add a line"),
        remove: t("Quitar esta línea", "Remove this line"),
        options: ["lineNames", "lineColors"],
        paired: ["projection"],
        places: ["annotations.*.series"],
      },
    ],
    sections: [
      {
        label: t("Forma", "Shape"),
        options: ["layout", "first", "lineHeight", "stacked", "figures"],
      },
      {
        label: t("Líneas", "Lines"),
        options: ["join", "smooth", "thickness", "showPoints", "lineHalo"],
      },
      { label: t("Colores", "Colors"), options: ["fill", "shade"] },
      { label: t("Títulos", "Titles"), options: ["headline", "sayTogether", "showLegend"] },
      {
        label: t("Eje de las barras", "Axis of the bars"),
        options: [
          "leftMin",
          "leftMax",
          "leftTitle",
          "leftFormat",
          "leftDecimals",
          "leftAbbreviate",
        ],
      },
      {
        label: t("Eje de las líneas", "Axis of the lines"),
        options: [
          "lineStart",
          "rightMin",
          "rightMax",
          "rightTitle",
          "rightFormat",
          "rightDecimals",
          "rightAbbreviate",
        ],
      },
      {
        label: t("Nombres y fechas", "Names and dates"),
        options: ["showCategories", "categoryTitle", "gridLines"],
      },
      {
        label: t("Espacio alrededor del dibujo", "Room around the drawing"),
        options: ["marginTop", "marginBottom", "marginLeft", "marginRight"],
      },
      {
        label: t("Diferencias", "Differences"),
        options: [
          "differences",
          "changeDecimals",
          "differenceName",
          "barsGoodWhen",
          "linesGoodWhen",
          "judgeOpenPeriod",
        ],
      },
      {
        label: t("Al señalar una columna", "On pointing at a column"),
        options: ["showCard"],
      },
      MARKS_SECTION,
    ],
    compared: ["comparedColor", "comparedStroke", "comparedName"],
    labels: {
      ...v2.panel?.labels,
      barNames: t("Nombre en el gráfico", "Name on the chart"),
      lineNames: t("Nombre en el gráfico", "Name on the chart"),
      barColors: t("Color", "Color"),
      lineColors: t("Color", "Color"),
      layout: t("Barras y líneas", "Bars and lines"),
      first: t("Arriba van", "On top go"),
      lineHeight: t("Alto de las líneas", "Height of the lines"),
      stacked: t("Barras apiladas", "Stacked bars"),
      figures: t("Cifras", "Figures"),
      join: t("Unir los puntos", "Join the points"),
      lineHalo: t("Borde sobre las barras", "Edge over the bars"),
      fill: t("Color de las barras", "Color of the bars"),
      shade: t("Distinguir días", "Tell days apart"),
      headline: t("En grande", "Said large"),
      sayTogether: t("Decir si se mueven juntas", "Say whether they move together"),
      showLegend: t("Nombres", "Names"),
      leftMin: t("Mínimo (el cero siempre se ve)", "Minimum (zero is always seen)"),
      leftMax: t("Máximo (no corta barras)", "Maximum (it cuts no bar)"),
      leftTitle: t("Título, y nombre del total", "Title, and name of the total"),
      lineStart: t("Parte en", "Starts at"),
      rightMin: t("Mínimo", "Minimum"),
      rightMax: t("Máximo", "Maximum"),
      rightTitle: t("Título", "Title"),
      showCategories: t("Mostrarlos", "Show them"),
      categoryTitle: t("Título", "Title"),
      marginTop: t("Arriba", "Above"),
      marginBottom: t("Abajo", "Below"),
      marginLeft: t("A la izquierda", "At the left"),
      marginRight: t("A la derecha", "At the right"),
      differences: t("Cómo se dice", "How it is said"),
      changeDecimals: t("Decimales del porcentaje", "Decimals of the percentage"),
      differenceName: t("Nombre de la diferencia", "Name of the difference"),
      barsGoodWhen: t("Barras: verde cuando", "Bars: green when"),
      linesGoodWhen: t("Líneas: verde cuando", "Lines: green when"),
      judgeOpenPeriod: t("También con el período en curso", "Also while the period is open"),
      showCard: t("Mostrar el detalle", "Show the details"),
      comparedColor: t("Color de lo anterior", "Color of the previous one"),
      comparedStroke: t("Trazo de lo anterior", "Stroke of the previous one"),
      comparedName: t("Nombre de lo anterior", "Name of the previous one"),
      "annotations.*.series": t("Barra o línea", "Bar or line"),
    },
    add: MARKS_PANEL.add,
    when: {
      first: APART,
      lineHeight: APART,
      lineHalo: [OVER, JOINED],
      smooth: JOINED,
      thickness: JOINED,
      showPoints: JOINED,
      showLegend: { option: "figures", is: "axis" },
      shade: COLUMNS,
      // A minimum that was written rules, and what stands on a stem starts at zero.
      lineStart: [JOINED, { option: "rightMin", is: null }],
      rightTitle: AXIS,
      differences: TABLE,
      differenceName: [TABLE, { option: "differences", is: ["amount", "both"] }],
      judgeOpenPeriod: {
        option: "barsGoodWhen",
        is: ["up", "down"],
        or: { option: "linesGoodWhen", is: ["up", "down"] },
      },
      comparedColor: { option: "showCompared", is: true },
      comparedStroke: { option: "showCompared", is: true },
      comparedName: { option: "showCompared", is: true },
      ...MARKS_PANEL.when,
    },
    gray: { comparedColor: null },
    empty: {
      rightTitle: t("Sin título", "No title"),
      categoryTitle: t("Sin título", "No title"),
    },
    slotValues: MARKS_PANEL.slotValues,
  },
};

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "combo-chart",
    version: 4,
    name: t("Combinado de dos ejes", "Two-axis combined chart"),
    description: t(
      "Barras y líneas de los mismos nombres o fechas, cada medida con su dibujo y sus cifras, y si se mueven juntas, con proyección, referencias, bandas y anotaciones.",
      "Bars and lines of the same names or dates, each measure with its drawing and its figures, and whether they move together, with projection, references, bands and annotations.",
    ),
    icon: "chart-combo",
    category: "series",
    exports: [],
  },
  versions: {
    1: v1,
    2: v2,
    3: v3,
    4: v4,
  },
  // One made before keeps its straight lines.
  upgrades: {
    1: (previous) => ({ ...previous, options: { smooth: false, ...previous.options } }),
    // A mark made before has no axis: it goes on the left one, as it was drawn.
    2: (previous) => previous,
    // One made before keeps its only drawing, its two axes and its colors, and says nothing new.
    3: (previous) => ({
      ...previous,
      options: {
        layout: "over",
        figures: "axis",
        headline: "none",
        sayTogether: false,
        fill: "full",
        lineStart: "zero",
        join: "always",
        lineHalo: false,
        ...previous.options,
      },
    }),
  },
  load,
};
