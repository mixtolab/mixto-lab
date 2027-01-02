/**
 * Bars (ADR 0192): grouped, stacked or sideways, on a date or category axis. Reference lines, bands
 * and annotations are capabilities of this type. Since version 3 (ADR 0336) all of it is configured
 * on screen: the axes, the colors and the figures under the bars.
 */
import type { LocalizedText, WidgetDefinition, WidgetVersion } from "@mixto/widgets";
import { GOOD_WHEN, MAX_DECIMALS, MAX_WORD } from "@mixto/widgets-kit/choices";
import { TABLE_PLACES } from "@mixto/widgets-kit/columns";
import { CHANGE_OPTION_LABELS, CHANGE_OPTIONS } from "@mixto/widgets-kit/comparison-schema";
import { SELECT_EVENT, SELECT_EVENT_DECLARATION } from "@mixto/widgets-kit/control";
import {
  DIFFERENCES_VALUE_LABELS,
  GOOD_WHEN_VALUE_LABELS,
  HEADLINE_VALUE_LABELS,
  SHADED_VALUE_LABELS,
  TABLE_PLACE_VALUE_LABELS,
} from "@mixto/widgets-kit/option-labels";
import { MAX_SERIES, SERIES_COLORS, SERIES_TONES } from "@mixto/widgets-kit/series";
import {
  ABBREVIATE_VALUE_LABELS,
  AXES_OPTION_LABELS,
  AXES_OPTIONS,
  AXIS_SLOT,
  COLOR_VALUE_LABELS,
  COLORS,
  FIGURES_SIZE,
  FORM_FIELDS,
  FORMAT_VALUE_LABELS,
  LINE_LOOK_VALUE_LABELS,
  MARGIN_OPTION_LABELS,
  MARGIN_OPTIONS,
  MARGIN_VALUE_LABELS,
  MARK_OPTION_LABELS,
  MARK_OPTIONS,
  MARK_VALUE_LABELS,
  MARKS_PANEL,
  MARKS_SECTION,
  measuresSlot,
  NAMES,
  SERIES_SIZE,
} from "@mixto/widgets-kit/series-schema";
import { z } from "zod";
import { load } from "./client";
import {
  BAR_HEADLINES,
  COLUMNS_BY,
  DIFFERENCES,
  FIGURES,
  FILLS,
  MAX_NAME,
  MAX_NOTE,
  MEASURES,
  ORDERS,
  REST_LOOKS,
  ROWS,
  readOptions,
  SHADED_DAYS,
} from "./options";

const t = (es: string, en: string): LocalizedText => ({ es, en });

const OPTIONS = z.strictObject({
  stacked: z.boolean().default(false),
  horizontal: z.boolean().default(false),
  names: NAMES,
  showLegend: z.boolean().default(true),
  ...FORM_FIELDS,
  ...MARK_OPTIONS,
});

const v1 = {
  size: SERIES_SIZE,
  data: {
    required: true,
    // Period comparison arrives with another change (ADR 0192, «The period comparison»).
    compare: false,
    slots: {
      axis: { ...AXIS_SLOT, named: true },
      values: {
        ...measuresSlot(t("Valores", "Values"), 1),
        alongside: { options: ["names"], places: ["annotations.*.series"] },
      },
    },
    extra: {},
  },
  // A click on a point or a category (ADR 0205), since version 1.
  events: { [SELECT_EVENT]: SELECT_EVENT_DECLARATION },
  areas: null,
  options: OPTIONS,
  optionLabels: {
    stacked: t("Apilar las series", "Stack the series"),
    horizontal: t("Barras de lado", "Sideways bars"),
    names: t(
      "Nombre de cada serie, en el orden de los valores (vacío: el de la columna)",
      "Name of each series, in the order of the values (empty: the column's)",
    ),
    showLegend: t("Mostrar la leyenda", "Show the legend"),
    format: t("Formato de los valores", "Value format"),
    decimals: t("Decimales (vacío: los de la columna)", "Decimals (empty: the column's)"),
    abbreviate: t("Abreviar los valores del eje", "Abbreviate the axis values"),
    ...MARK_OPTION_LABELS,
  },
  valueLabels: {
    format: FORMAT_VALUE_LABELS,
    abbreviate: ABBREVIATE_VALUE_LABELS,
    ...MARK_VALUE_LABELS,
  },
} satisfies WidgetVersion;

/** Version 2 (ADR 0311): each bar with the color of its side of zero, and no value axis if not wanted. */
const OPTIONS_V2 = OPTIONS.extend({
  bySign: z.boolean().default(false),
  showValueAxis: z.boolean().default(true),
  note: z.string().max(MAX_NOTE).default(""),
});

const v2 = {
  ...v1,
  options: OPTIONS_V2,
  optionLabels: {
    ...v1.optionLabels,
    bySign: t(
      "Verde sobre cero y rojo bajo cero (sin apilar)",
      "Green above zero and red below it (not stacked)",
    ),
    showValueAxis: t("Mostrar el eje de los valores", "Show the value axis"),
    note: t("Palabras al final de la línea del título", "Words at the end of the title line"),
  },
} satisfies WidgetVersion;

const WORD = z.string().max(MAX_WORD).default("");

/** With the figures in columns, and with an axis; the columns, only while the bars stand. */
const TABLE = { option: "figures", is: ["columns", "both"] } as const;
const AXIS = { option: "figures", is: ["axis", "both"] } as const;
const STANDING = { option: "horizontal", is: false } as const;
const UPRIGHT = [TABLE, STANDING] as const;
/** On a plot: bars that lie beside their figures are a table, and only on an axis they have one. */
const PLOT = { option: "figures", is: "axis", or: STANDING } as const;

/**
 * Version 3 (ADR 0336): each bar says its figure in its own column, and what it has over what it is
 * compared with, or lacks to get there, is what is painted.
 */
const v3: WidgetVersion = {
  ...v2,
  size: FIGURES_SIZE,
  // What a rate or an average is in all the rows, its source says (ADR 0426).
  data: { ...v1.data, compare: true, wholes: { whole: {} } },
  says: ({ options }) => {
    const { headline, stacked, showParts } = readOptions(options);
    // The list of the parts says what each one is, whatever goes over it.
    const listed = stacked && showParts && headline !== "last";
    return headline === "total" || listed ? ["whole"] : [];
  },
  options: OPTIONS_V2.extend({
    styles: z.array(z.enum(SERIES_TONES)).max(MAX_SERIES).default([]),
    colors: COLORS,
    highlighted: z.array(z.boolean()).max(MAX_SERIES).default([]),
    figures: z.enum(FIGURES).default("columns"),
    columnsBy: z.enum(COLUMNS_BY).default("auto"),
    order: z.enum(ORDERS).default("given"),
    ...AXES_OPTIONS,
    ...MARGIN_OPTIONS,
    shade: z.enum(SHADED_DAYS).default("none"),
    rest: z.enum(REST_LOOKS).default("none"),
    restName: z.string().max(MAX_NAME).default(""),
    fill: z.enum(FILLS).default("soft"),
    lastInFull: z.boolean().default(true),
    goodWhen: z.enum(GOOD_WHEN).default("neither"),
    headline: z.enum(BAR_HEADLINES).default("total"),
    measures: z.enum(MEASURES).default("together"),
    showValues: z.boolean().default(true),
    showComparedValue: z.boolean().default(false),
    tablePlace: z.enum(TABLE_PLACES).default("around"),
    differences: z.enum(DIFFERENCES).default("both"),
    changeDecimals: z.number().int().min(0).max(MAX_DECIMALS).nullable().default(null),
    showParts: z.boolean().default(true),
    showShare: z.boolean().default(true),
    rows: z.number().int().min(1).max(ROWS.max).default(ROWS.default),
    showCompared: z.boolean().default(true),
    comparedColor: z.enum(SERIES_COLORS).default("auto"),
    currentName: WORD,
    comparedName: WORD,
    differenceName: WORD,
    ...CHANGE_OPTIONS,
    lastIsOpen: z.boolean().default(false),
    limitMoves: z.boolean().default(false),
    showCard: z.boolean().default(true),
    showRank: z.boolean().default(true),
  }),
  optionLabels: {
    ...v2.optionLabels,
    ...CHANGE_OPTION_LABELS,
    ...AXES_OPTION_LABELS,
    ...MARGIN_OPTION_LABELS,
    showLegend: t(
      "Mostrar los nombres de las barras y qué es cada parte de una",
      "Show the names of the bars and what each part of one is",
    ),
    styles: t(
      "Qué es cada serie, en el orden de los valores",
      "What each series is, in the order of the values",
    ),
    colors: t(
      "Color de cada serie, en el orden de los valores",
      "Color of each series, in the order of the values",
    ),
    highlighted: t(
      "Si cada serie se destaca al abrir, en el orden de los valores",
      "Whether each series is highlighted on opening, in the order of the values",
    ),
    figures: t("Dónde van las cifras", "Where the figures go"),
    columnsBy: t("De qué es cada columna de fechas", "What each column of dates is of"),
    order: t("En qué orden van los nombres", "In which order the names go"),
    axisMin: t(
      "Desde qué valor parte el eje, al menos (vacío: el de los datos)",
      "From which value the axis starts, at least (empty: that of the data)",
    ),
    axisMax: t(
      "Hasta qué valor llega el eje, al menos (vacío: el de los datos)",
      "Up to which value the axis goes, at least (empty: that of the data)",
    ),
    showCategories: t(
      "Mostrar los nombres, o las fechas, en su eje",
      "Show the names, or the dates, on their axis",
    ),
    categoryTitle: t(
      "Título del eje de los nombres o las fechas",
      "Title of the axis of names or dates",
    ),
    shade: t("Días que se distinguen con un fondo", "Days told apart with a background"),
    rest: t("Cómo se ve lo que junta a los demás", "How what gathers the others looks"),
    restName: t(
      "Nombre de lo que junta a los demás (vacío: «Otros»)",
      "Name of what gathers the others (empty: “Others”)",
    ),
    fill: t("Fuerza del color de las barras", "How strong the color of the bars is"),
    lastInFull: t("La última fecha con su color completo", "The last date in full color"),
    goodWhen: t("Qué variación es buena", "Which change is good"),
    headline: t("Cifra principal", "Main figure"),
    measures: t("Cuántas series se ven a la vez", "How many series are seen at once"),
    showValues: t("Fila con el valor de cada barra", "Row with the value of each bar"),
    showComparedValue: t(
      "Fila con el valor con que se compara",
      "Row with the value it is compared with",
    ),
    differences: t(
      "Diferencia con lo que se compara, en cada columna",
      "Difference with what it is compared with, in each column",
    ),
    tablePlace: t("Dónde va la tabla de cifras", "Where the table of figures goes"),
    changeDecimals: t(
      "Decimales de los porcentajes de diferencia (vacío: automático)",
      "Decimals of the difference percentages (empty: automatic)",
    ),
    showParts: t(
      "Las partes del total, sobre sus columnas, con las barras apiladas",
      "The parts of the total, over their columns, with stacked bars",
    ),
    showShare: t("Qué parte del total es cada uno", "What part of the total each one is"),
    rows: t(
      "Cuántas filas se ven antes de pedir las demás, con las barras de lado",
      "How many rows are seen before asking for the rest, with sideways bars",
    ),
    showCompared: t("Comparar cada barra", "Compare each bar"),
    comparedColor: t(
      "Color de lo que se compara, y de lo que le falta a cada barra para llegar",
      "Color of what is compared, and of what each bar lacks to get there",
    ),
    currentName: t(
      "Cómo se llama cada barra junto a lo que se compara (vacío: Actual)",
      "What each bar is called beside what it is compared with (empty: Current)",
    ),
    comparedName: t(
      "Cómo se llama lo que se compara (vacío: automático)",
      "What it is compared with is called (empty: automatic)",
    ),
    differenceName: t(
      "Cómo se llama la diferencia (vacío: Diferencia)",
      "What the difference is called (empty: Difference)",
    ),
    lastIsOpen: t(
      "La última columna todavía no termina: no se marca mejor ni peor",
      "The last column is not over yet: it is not marked better or worse",
    ),
    limitMoves: t(
      "Quien mira puede mover la línea de referencia",
      "Whoever looks may move the reference line",
    ),
    showCard: t("Detalle al señalar una columna", "Details on pointing at a column"),
    showRank: t(
      "Decir en el detalle el lugar del valor entre todos",
      "Say in the details the place of the value among all",
    ),
  },
  valueLabels: {
    ...v2.valueLabels,
    ...MARGIN_VALUE_LABELS,
    comparedColor: LINE_LOOK_VALUE_LABELS.comparedColor,
    "styles.*": {
      solid: t("Barra", "Bar"),
      muted: t("Comparación", "Comparison"),
      target: t("Meta", "Goal"),
    },
    "colors.*": COLOR_VALUE_LABELS,
    figures: {
      columns: t("En una tabla, sobre cada barra", "In a table, over each bar"),
      axis: t("En un eje", "On an axis"),
      both: t("En una tabla y en un eje", "In a table and on an axis"),
    },
    tablePlace: TABLE_PLACE_VALUE_LABELS,
    columnsBy: {
      auto: t("Lo que quepa", "Whatever fits"),
      row: t("Como vienen", "As they come"),
      week: t("Semanas", "Weeks"),
      month: t("Meses", "Months"),
    },
    order: {
      given: t("Como vienen", "As they come"),
      highest: t("De mayor a menor", "Highest first"),
      lowest: t("De menor a mayor", "Lowest first"),
    },
    shade: SHADED_VALUE_LABELS,
    rest: {
      none: t("Solo su cifra, sin barra", "Only its figure, without a bar"),
      muted: t("Con una barra gris", "With a gray bar"),
      bar: t("Con una barra como las demás", "With a bar like the others"),
      hidden: t("No se muestra", "Not shown"),
    },
    fill: {
      soft: t("Suave", "Soft"),
      full: t("Completo", "Full"),
    },
    goodWhen: GOOD_WHEN_VALUE_LABELS,
    headline: {
      ...HEADLINE_VALUE_LABELS,
      met: t("Cuántas llegan a la meta", "How many reach the goal"),
    },
    measures: {
      together: t("Todas", "All"),
      single: t("De a una", "One at a time"),
    },
    differences: DIFFERENCES_VALUE_LABELS,
  },
  askOnAdd: { compare: ["showCompared", "showPeriods"] },
  // Which one is more is seen with the bars from the highest to the lowest.
  starts: { question: "by_name", options: { order: "highest" } },
  panel: {
    series: {
      slot: "values",
      name: t("Barras", "Bars"),
      add: t("Agregar barras", "Add bars"),
      remove: t("Quitar estas barras", "Remove these bars"),
      options: ["names", "styles", "colors", "highlighted"],
      places: ["annotations.*.series"],
    },
    sections: [
      {
        label: t("Forma y orden", "Shape and order"),
        options: ["horizontal", "stacked", "columnsBy", "order", "rows", "rest", "restName"],
      },
      {
        label: t("Ejes", "Axes"),
        options: [
          "figures",
          "showValueAxis",
          "axisMin",
          "axisMax",
          "valueTitle",
          "showCategories",
          "categoryTitle",
          "gridLines",
        ],
      },
      {
        label: t("Espacio alrededor del dibujo", "Room around the drawing"),
        options: ["marginTop", "marginBottom", "marginLeft", "marginRight"],
      },
      { label: t("Colores", "Colors"), options: ["fill", "lastInFull", "bySign", "shade"] },
      {
        label: t("Tabla", "Table"),
        options: ["tablePlace", "showValues", "showComparedValue", "showShare"],
      },
      {
        label: t("Diferencias", "Differences"),
        options: [
          "differences",
          "changeDecimals",
          "differenceName",
          "goodWhen",
          "judgeOpenPeriod",
          "lastIsOpen",
        ],
      },
      {
        label: t("Títulos", "Titles"),
        options: ["headline", "measures", "showParts", "showLegend", "note"],
      },
      { label: t("Números", "Numbers"), options: ["format", "decimals", "abbreviate"] },
      {
        label: t("Al señalar una columna", "On pointing at a column"),
        options: ["showCard", "showRank"],
      },
      {
        label: MARKS_SECTION.label,
        options: ["references", "limitMoves", "valueBands", "periodBands", "annotations"],
      },
    ],
    compared: ["comparedColor", "currentName", "comparedName"],
    labels: {
      names: t("Nombre en el gráfico", "Name on the chart"),
      styles: t("Qué es", "What it is"),
      colors: t("Color", "Color"),
      highlighted: t("Destacar al abrir", "Highlight on opening"),
      stacked: t("Apiladas", "Stacked"),
      horizontal: t("De lado", "Sideways"),
      marginTop: t("Arriba", "Above"),
      marginBottom: t("Abajo", "Below"),
      marginLeft: t("A la izquierda", "At the left"),
      marginRight: t("A la derecha", "At the right"),
      axisMin: t("Mínimo (el cero siempre se ve)", "Minimum (zero is always seen)"),
      axisMax: t("Máximo (no corta barras)", "Maximum (it cuts no bar)"),
      valueTitle: t("Título del eje de valores", "Value axis title"),
      showCategories: t("Mostrar nombres o fechas", "Show names or dates"),
      categoryTitle: t("Título del eje de nombres o fechas", "Title of the axis of names or dates"),
      columnsBy: t("Fechas por", "Dates by"),
      shade: t("Distinguir días", "Tell days apart"),
      order: t("Orden de los nombres", "Order of the names"),
      rest: t("«Otros»", "“Others”"),
      restName: t("Nombre de «Otros»", "Name of “Others”"),
      fill: t("Color de las barras", "Color of the bars"),
      lastInFull: t("Destacar la última fecha", "Highlight the last date"),
      goodWhen: t("Verde cuando", "Green when"),
      bySign: t("Verde sobre cero y rojo bajo cero", "Green above zero and red below it"),
      showValues: t("Valor de cada barra", "Value of each bar"),
      showComparedValue: t("Valor con que se compara", "Compared value"),
      tablePlace: t("Dónde va", "Where it goes"),
      currentName: t("Nombre de lo actual", "Name of the current one"),
      comparedColor: t("Color de lo anterior", "Color of the previous one"),
      comparedName: t("Nombre de lo anterior", "Name of the previous one"),
      differences: t("Cómo se dice", "How it is said"),
      changeDecimals: t("Decimales del porcentaje", "Decimals of the percentage"),
      differenceName: t("Nombre de la diferencia", "Name of the difference"),
      showParts: t("Partes del total", "Parts of the total"),
      showShare: t("Porcentaje del total", "Percentage of the total"),
      rows: t("Filas a la vista, de lado", "Rows in view, sideways"),
      measures: t("Barras a la vez", "Bars at once"),
      showLegend: t("Nombres y qué es cada color", "Names and what each color is"),
      note: t("Nota junto al título", "Note beside the title"),
      format: t("Formato", "Format"),
      decimals: t("Decimales", "Decimals"),
      abbreviate: t("Abreviar los valores del eje", "Abbreviate the axis values"),
      lastIsOpen: t("La última columna no ha terminado", "The last column is not over"),
      judgeOpenPeriod: t("También con el período en curso", "Also while the period is open"),
      showCard: t("Mostrar el detalle", "Show the details"),
      showRank: t("Decir su lugar entre todos", "Say its place among all"),
      limitMoves: t("Dejar mover la referencia", "Let the reference be moved"),
      ...MARKS_PANEL.labels,
      "annotations.*.series": t("Barras", "Bars"),
    },
    add: MARKS_PANEL.add,
    when: {
      // A comparison or a goal is not what is looked at.
      highlighted: { option: "styles", is: "solid" },
      showValueAxis: { option: "figures", is: "axis" },
      valueTitle: AXIS,
      columnsBy: UPRIGHT,
      shade: UPRIGHT,
      tablePlace: UPRIGHT,
      // How strong a bar that lies on an axis goes is not chosen: nothing is measured on it.
      fill: { ...TABLE, or: STANDING },
      lastInFull: STANDING,
      showRank: [...UPRIGHT, { option: "showCard", is: true }],
      // The table of the bars that lie starts with their value.
      showValues: UPRIGHT,
      showComparedValue: TABLE,
      showShare: TABLE,
      measures: { option: "stacked", is: false },
      showLegend: PLOT,
      valueBands: PLOT,
      periodBands: PLOT,
      annotations: PLOT,
      showCard: PLOT,
      limitMoves: UPRIGHT,
      rows: [TABLE, { option: "horizontal", is: true }],
      restName: { option: "rest", is: ["none", "muted", "bar"] },
      // The figure over the bars says its change too, whatever the table has.
      differences: TABLE,
      differenceName: [TABLE, { option: "differences", is: ["amount", "percent", "both"] }],
      judgeOpenPeriod: { option: "goodWhen", is: ["up", "down"] },
      // It is only said on pointing at a column.
      currentName: [
        ...UPRIGHT,
        { option: "showCard", is: true },
        { option: "showCompared", is: true },
      ],
      comparedColor: { option: "showCompared", is: true },
      comparedName: { option: "showCompared", is: true },
      showParts: [TABLE, { option: "stacked", is: true }],
      ...MARKS_PANEL.when,
    },
    // Left on its own, what a bar is compared with is gray.
    gray: { colors: { option: "styles", is: ["muted", "target"] }, comparedColor: null },
    empty: {
      valueTitle: t("Sin título", "No title"),
      categoryTitle: t("Sin título", "No title"),
    },
    slotValues: MARKS_PANEL.slotValues,
  },
};

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "bar-chart",
    version: 3,
    name: t("Barras", "Bars"),
    description: t(
      "Una o más medidas por categoría o por fecha, agrupadas, apiladas o de lado, con su cifra, lo que se compara, referencias, bandas y anotaciones.",
      "One or more measures by category or by date, grouped, stacked or sideways, with their figures, what they are compared with, references, bands and annotations.",
    ),
    icon: "chart-bar",
    category: "series",
    exports: [],
  },
  versions: {
    1: v1,
    2: v2,
    3: v3,
  },
  upgrades: {
    // The new options go off: a page keeps its look.
    1: (previous) => previous,
    // One made before keeps its axis, its colors and its bar for the others.
    2: (previous) => ({
      ...previous,
      options: {
        figures: "axis",
        headline: "none",
        differences: "none",
        rest: "bar",
        fill: "full",
        lastInFull: false,
        ...previous.options,
      },
    }),
  },
  load,
};
