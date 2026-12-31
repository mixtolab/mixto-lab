/**
 * Line and area (ADR 0192): one or more measures on a date or category axis. The projection,
 * reference lines, bands and annotations are capabilities of this type, not types apart.
 */
import type {
  DataDeclaration,
  LocalizedText,
  WidgetDefinition,
  WidgetVersion,
} from "@mixto/widgets";
import { GOOD_WHEN, MAX_DECIMALS } from "@mixto/widgets-kit/choices";
import { COLUMN_DAYS, SHADED_DAYS, TABLE_PLACES } from "@mixto/widgets-kit/columns";
import {
  CHANGE_OPTION_LABELS,
  CHANGE_OPTIONS,
  PERIOD_OPTION_LABELS,
  PERIOD_OPTIONS,
} from "@mixto/widgets-kit/comparison-schema";
import { SELECT_EVENT, SELECT_EVENT_DECLARATION } from "@mixto/widgets-kit/control";
import { GOOD_WHEN_VALUE_LABELS } from "@mixto/widgets-kit/option-labels";
import { MAX_SERIES, SERIES_TONES } from "@mixto/widgets-kit/series";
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
  MARK_VALUE_LABELS,
  measuresSlot,
  NAMES,
  SERIES_SIZE,
} from "@mixto/widgets-kit/series-schema";
import { z } from "zod";
import { load } from "./client";
import {
  AREAS,
  AXIS_STARTS,
  DIFFERENCES,
  FIGURES,
  FILLS,
  HEADLINES,
  MAX_WORD,
  MEASURES,
} from "./options";

const t = (es: string, en: string): LocalizedText => ({ es, en });
const OPTIONS = z.strictObject({
  area: z.enum(AREAS).default("none"),
  names: NAMES,
  showLegend: z.boolean().default(true),
  ...FORM_FIELDS,
  ...MARK_OPTIONS,
});
const OPTIONS_V2 = OPTIONS.extend({
  area: z.enum(AREAS).default("filled"),
  showCompared: z.boolean().default(true),
  ...PERIOD_OPTIONS,
});

const DATA: DataDeclaration = {
  required: true,
  // Comparing with another period arrives in version 2 (ADR 0264).
  compare: false,
  slots: {
    axis: AXIS_SLOT,
    values: measuresSlot(t("Valores", "Values"), 1),
    projection: measuresSlot(t("Proyección de cada valor", "Projection of each value"), 0),
  },
  extra: {},
};

/** Version 1: without comparison. Its frozen copy does not change. */
const v1: WidgetVersion = {
  size: SERIES_SIZE,
  data: DATA,
  // A click on a point or a category (ADR 0205), since version 1.
  events: { [SELECT_EVENT]: SELECT_EVENT_DECLARATION },
  areas: null,
  options: OPTIONS,
  optionLabels: {
    area: t("Relleno bajo las líneas", "Fill under the lines"),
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
    area: {
      none: t("Sin relleno", "No fill"),
      filled: t("Rellenas", "Filled"),
      stacked: t("Apiladas y rellenas", "Stacked and filled"),
    },
    format: FORMAT_VALUE_LABELS,
    abbreviate: ABBREVIATE_VALUE_LABELS,
    ...MARK_VALUE_LABELS,
  },
};

/**
 * Version 2 (ADR 0264) compares with another period and fills under the lines if nothing else is said.
 */
const v2: WidgetVersion = {
  ...v1,
  data: { ...DATA, compare: true },
  options: OPTIONS_V2,
  optionLabels: {
    ...v1.optionLabels,
    ...PERIOD_OPTION_LABELS,
    showCompared: t("Dibujar la línea de la comparación", "Draw the comparison line"),
  },
  askOnAdd: { compare: ["showCompared", "showPeriods"] },
};

const V3_FIELDS = {
  styles: z.array(z.enum(SERIES_TONES)).max(MAX_SERIES).default([]),
  endValues: z.boolean().default(true),
  fromZero: z.boolean().default(false),
};

/**
 * Version 3 (ADR 0296): a series may be a quiet gray to compare against or a dashed goal, lines
 * say their last value, and the axis fits the data.
 */
const v3: WidgetVersion = {
  ...v2,
  options: OPTIONS_V2.extend(V3_FIELDS),
  optionLabels: {
    ...v2.optionLabels,
    styles: t(
      "Cómo se dibuja cada serie, en el orden de los valores",
      "How each series is drawn, in the order of the values",
    ),
    endValues: t("Escribir el último valor de cada línea", "Write the last value of each line"),
    fromZero: t("El eje empieza en cero", "The axis starts at zero"),
  },
  valueLabels: {
    ...v2.valueLabels,
    "styles.*": {
      solid: t("Con su color", "In its color"),
      muted: t("Gris, para comparar", "Gray, to compare against"),
      target: t("Punteada, como meta", "Dashed, as a goal"),
    },
  },
};

const V4_AREA = z.enum(AREAS).default("none");

/**
 * Version 4 (ADR 0323): without fill if nothing else is said. The axis fits the data since version
 * 3, and a fill that does not start at zero makes a small difference look large.
 */
const v4: WidgetVersion = {
  ...v3,
  options: OPTIONS_V2.extend({ ...V3_FIELDS, area: V4_AREA }),
};

/**
 * Version 5 (ADR 0329): each line may take another color of the theme, and all of it is configured
 * on screen.
 */
const v5: WidgetVersion = {
  ...v4,
  options: OPTIONS_V2.extend({ ...V3_FIELDS, area: V4_AREA, colors: COLORS }),
  optionLabels: {
    ...v4.optionLabels,
    colors: t(
      "Color de cada serie, en el orden de los valores",
      "Color of each series, in the order of the values",
    ),
  },
  // Short, to choose them side by side: the name of the option already says what they are about.
  valueLabels: {
    ...v4.valueLabels,
    area: {
      none: t("Ninguno", "None"),
      filled: t("Suave", "Soft"),
      stacked: t("Apilado", "Stacked"),
    },
    "styles.*": {
      solid: t("Continuo", "Solid"),
      target: t("Punteado", "Dashed"),
      muted: t("Gris", "Gray"),
    },
    "colors.*": COLOR_VALUE_LABELS,
  },
  panel: {
    series: {
      slot: "values",
      name: t("Líneas", "Lines"),
      add: t("Agregar línea", "Add a line"),
      remove: t("Quitar esta línea", "Remove this line"),
      options: ["names", "styles", "colors"],
      paired: ["projection"],
      places: ["annotations.*.series"],
    },
    sections: [
      { label: t("Apariencia", "Appearance"), options: ["area", "showLegend", "endValues"] },
      { label: t("Números", "Numbers"), options: ["fromZero", "format", "decimals", "abbreviate"] },
      {
        label: t("Metas y referencias", "Goals and references"),
        options: ["references", "valueBands", "periodBands", "annotations"],
      },
    ],
    labels: {
      area: t("Relleno bajo las líneas", "Fill under the lines"),
      names: t("Nombre en el gráfico", "Name on the chart"),
      styles: t("Trazo", "Stroke"),
      colors: t("Color", "Color"),
      showLegend: t("Leyenda", "Legend"),
      endValues: t("Último valor de cada línea", "Last value of each line"),
      format: t("Formato", "Format"),
      decimals: t("Decimales", "Decimals"),
      abbreviate: t("Abreviar los valores del eje", "Abbreviate the axis values"),
      "references.*.kind": t("De dónde sale", "Where it comes from"),
      "references.*.value": t("Valor", "Value"),
      "periodBands.*.from": t("Desde", "From"),
      "periodBands.*.to": t("Hasta", "To"),
      "annotations.*.at": t("Punto del eje", "Point of the axis"),
      "annotations.*.series": t("Línea", "Line"),
    },
    add: {
      references: t("Agregar línea de referencia", "Add a reference line"),
      valueBands: t("Agregar banda de valores", "Add a band of values"),
      periodBands: t("Agregar banda en el eje", "Add a band on the axis"),
      annotations: t("Agregar anotación", "Add an annotation"),
    },
    when: {
      // A gray line or a goal has no color of its own.
      colors: { option: "styles", is: "solid" },
      "references.*.value": { option: "references.*.kind", is: "value" },
    },
    slotValues: {
      "periodBands.*.from": "axis",
      "periodBands.*.to": "axis",
      "annotations.*.at": "axis",
    },
  },
};

/** With its figures over and under it, a plot needs one more row to have the height of before. */
const V6_SIZE = {
  phone: { min: { w: 12, h: 3 }, recommended: { w: 12, h: 4 } },
  tablet: { min: { w: 4, h: 3 }, recommended: { w: 8, h: 4 } },
  desktop: { min: { w: 4, h: 3 }, recommended: { w: 6, h: 4 } },
} as const;

const WORD = z.string().max(MAX_WORD).default("");
const V6_FIELDS = {
  area: z.enum(FILLS).default("auto"),
  axisStart: z.enum(AXIS_STARTS).default("auto"),
  figures: z.enum(FIGURES).default("columns"),
  headline: z.enum(HEADLINES).default("total"),
  measures: z.enum(MEASURES).default("together"),
  tablePlace: z.enum(TABLE_PLACES).default("around"),
  columnDays: z.enum(COLUMN_DAYS).default("auto"),
  showValues: z.boolean().default(true),
  differences: z.enum(DIFFERENCES).default("both"),
  changeDecimals: z.number().int().min(0).max(MAX_DECIMALS).nullable().default(null),
  currentName: WORD,
  comparedName: WORD,
  differenceName: WORD,
  goodWhen: z.enum(GOOD_WHEN).default("neither"),
  ...CHANGE_OPTIONS,
  shade: z.enum(SHADED_DAYS).default("none"),
  smooth: z.boolean().default(true),
  showCard: z.boolean().default(true),
  showRank: z.boolean().default(true),
  ...AXES_OPTIONS,
  showStart: z.boolean().default(true),
  ...MARGIN_OPTIONS,
  ...LINE_LOOK_OPTIONS,
};

/** The two ways of showing the figures that have a table, and the two that have an axis. */
const TABLE = { option: "figures", is: ["columns", "both"] } as const;
const AXIS = { option: "figures", is: ["axis", "both"] } as const;

const { fromZero: _yesOrNo, ...KEPT_FIELDS } = V3_FIELDS;
const { fromZero: _its, ...KEPT_LABELS } = v5.optionLabels;

/**
 * Version 6 (ADR 0335): each figure goes over its point, with what it is compared with under it. A
 * fill starts at zero, so that its height says how much there is; values that barely move are seen
 * from close by and without it. Everything that is seen can be changed on screen: the axes, the
 * table, the colors and the words.
 */
const v6: WidgetVersion = {
  ...v5,
  options: OPTIONS_V2.extend({ ...KEPT_FIELDS, colors: COLORS, ...V6_FIELDS }),
  size: V6_SIZE,
  optionLabels: {
    ...KEPT_LABELS,
    axisStart: t("Dónde empieza el eje de valores", "Where the value axis starts"),
    ...CHANGE_OPTION_LABELS,
    ...AXES_OPTION_LABELS,
    showStart: t(
      "Señalar el cero, o decir dónde empieza el eje si no es en cero",
      "Mark zero, or say where the axis starts if it is not at zero",
    ),
    ...MARGIN_OPTION_LABELS,
    ...LINE_LOOK_OPTION_LABELS,
    figures: t("Dónde van las cifras", "Where the figures go"),
    headline: t("Cifra principal", "Main figure"),
    measures: t("Cuántas líneas se ven a la vez", "How many lines are seen at once"),
    tablePlace: t("Dónde va la tabla de cifras", "Where the table of figures goes"),
    columnDays: t(
      "Días que se juntan en cada columna, si los datos son diarios",
      "Days put together in each column, if the data is daily",
    ),
    showValues: t("Fila de la tabla con los valores", "Row of the table with the values"),
    differences: t(
      "Diferencia con lo que se compara, en cada columna",
      "Difference with what it is compared with, in each column",
    ),
    changeDecimals: t(
      "Decimales de los porcentajes de diferencia (vacío: automático)",
      "Decimals of the difference percentages (empty: automatic)",
    ),
    currentName: t(
      "Cómo se llama la línea junto a su comparación (vacío: Actual)",
      "What the line is called beside its comparison (empty: Current)",
    ),
    comparedName: t(
      "Cómo se llama lo que se compara (vacío: automático)",
      "What it is compared with is called (empty: automatic)",
    ),
    differenceName: t(
      "Cómo se llama la diferencia (vacío: Diferencia)",
      "What the difference is called (empty: Difference)",
    ),
    goodWhen: t("Qué variación es buena", "Which change is good"),
    shade: t("Días que se distinguen con un fondo", "Days told apart with a background"),
    smooth: t("Líneas curvas entre los puntos", "Lines that curve between their points"),
    showCard: t("Detalle al señalar un punto", "Details on pointing at a point"),
    showRank: t(
      "Decir en el detalle el lugar del valor entre todos",
      "Say in the details the place of the value among all",
    ),
  },
  valueLabels: {
    ...v5.valueLabels,
    ...LINE_LOOK_VALUE_LABELS,
    ...MARGIN_VALUE_LABELS,
    area: {
      auto: t("Automático: si parte en cero", "Automatic: if it starts at zero"),
      none: t("Ninguno", "None"),
      filled: t("Relleno", "Filled"),
      stacked: t("Apilado", "Stacked"),
    },
    axisStart: {
      auto: t("Automático, según los datos", "Automatic, by the data"),
      zero: t("En cero", "At zero"),
      values: t("Cerca de los valores", "Close to the values"),
    },
    figures: {
      columns: t("En una tabla, sobre cada punto", "In a table, over each point"),
      axis: t("En un eje", "On an axis"),
      both: t("En una tabla y en un eje", "In a table and on an axis"),
      none: t("En ninguna parte", "Nowhere"),
    },
    headline: {
      none: t("Ninguna", "None"),
      total: t(
        "Total, o el último valor si no se suma",
        "Total, or the last value if not added up",
      ),
      last: t("Último valor", "Last value"),
    },
    measures: {
      together: t("Todas", "All"),
      single: t(
        "De a una, con las grises y punteadas que le siguen",
        "One at a time, each with the gray and dashed ones after it",
      ),
    },
    tablePlace: {
      around: t("Valores arriba y diferencias abajo", "Values above and differences below"),
      top: t("Toda arriba del gráfico", "All above the chart"),
      bottom: t("Toda abajo del gráfico", "All below the chart"),
    },
    columnDays: {
      auto: t("Automático: los que quepan", "Automatic: as many as fit"),
      "1": t("Cada día", "Each day"),
      "7": t("7 días", "7 days"),
      "14": t("14 días", "14 days"),
      "28": t("28 días", "28 days"),
    },
    differences: {
      none: t("No", "No"),
      amount: t("Cantidad", "Amount"),
      percent: t("Porcentaje", "Percentage"),
      both: t("Ambas", "Both"),
    },
    goodWhen: GOOD_WHEN_VALUE_LABELS,
    shade: {
      none: t("Ninguno", "None"),
      saturday_sunday: t("Sábado y domingo", "Saturday and Sunday"),
      friday_saturday: t("Viernes y sábado", "Friday and Saturday"),
      thursday_friday: t("Jueves y viernes", "Thursday and Friday"),
      sunday: t("Domingo", "Sunday"),
      friday: t("Viernes", "Friday"),
    },
  },
  panel: v5.panel && {
    ...v5.panel,
    sections: [
      { label: t("Cifras", "Figures"), options: ["figures", "headline", "measures"] },
      {
        label: t("Tabla", "Table"),
        options: ["tablePlace", "columnDays", "showValues", "shade"],
      },
      {
        label: t("Diferencias", "Differences"),
        options: ["differences", "changeDecimals", "differenceName", "goodWhen", "judgeOpenPeriod"],
      },
      {
        label: t("Ejes", "Axes"),
        options: [
          "axisMin",
          "axisMax",
          "axisStart",
          "showStart",
          "valueTitle",
          "showCategories",
          "categoryTitle",
          "gridLines",
        ],
      },
      {
        label: t("Aspecto de las líneas", "How the lines look"),
        options: [
          "area",
          "areaStrength",
          "smooth",
          "thickness",
          "showPoints",
          "showLegend",
          "endValues",
        ],
      },
      {
        label: t("Espacio alrededor del dibujo", "Room around the drawing"),
        options: ["marginTop", "marginBottom", "marginLeft", "marginRight"],
      },
      ...v5.panel.sections
        .filter(({ options }) => options.includes("format"))
        .map(({ label }) => ({ label, options: ["format", "decimals", "abbreviate"] })),
      {
        label: t("Al señalar un punto", "On pointing at a point"),
        options: ["showCard", "showRank"],
      },
      ...v5.panel.sections.filter(({ options }) => options.includes("references")),
    ],
    compared: ["comparedColor", "comparedStroke", "currentName", "comparedName"],
    labels: {
      ...v5.panel.labels,
      measures: t("Líneas a la vez", "Lines at once"),
      tablePlace: t("Dónde va", "Where it goes"),
      columnDays: t("Días en cada columna", "Days in each column"),
      showValues: t("Fila con los valores", "Row with the values"),
      differences: t("Cómo se dice", "How it is said"),
      changeDecimals: t("Decimales del porcentaje", "Decimals of the percentage"),
      differenceName: t("Nombre de la diferencia", "Name of the difference"),
      shade: t("Distinguir días", "Tell days apart"),
      judgeOpenPeriod: t("También con el período en curso", "Also while the period is open"),
      axisStart: t("Dónde empieza", "Where it starts"),
      showStart: t("Señalar el cero o el inicio", "Mark zero or the start"),
      marginTop: t("Arriba", "Above"),
      marginBottom: t("Abajo", "Below"),
      marginLeft: t("A la izquierda", "At the left"),
      marginRight: t("A la derecha", "At the right"),
      axisMin: t("Mínimo", "Minimum"),
      axisMax: t("Máximo", "Maximum"),
      valueTitle: t("Título del eje de valores", "Value axis title"),
      showCategories: t("Nombres del eje horizontal", "Names of the horizontal axis"),
      categoryTitle: t("Título del eje horizontal", "Horizontal axis title"),
      areaStrength: t("Intensidad del relleno", "Fill strength"),
      smooth: t("Líneas curvas", "Curved lines"),
      thickness: t("Grosor", "Thickness"),
      showPoints: t("Un punto en cada valor", "A point on each value"),
      showLegend: t("Nombres de las líneas", "Names of the lines"),
      showCard: t("Mostrar el detalle", "Show the details"),
      showRank: t("Decir su lugar entre todos", "Say its place among all"),
      comparedColor: t("Color de esa línea", "Color of that line"),
      comparedStroke: t("Trazo de esa línea", "Stroke of that line"),
      currentName: t("Nombre de lo actual", "Name of the current one"),
      comparedName: t("Nombre de lo anterior", "Name of the previous one"),
    },
    when: {
      ...v5.panel.when,
      // A gray line has no color of its own.
      colors: { option: "styles", is: ["solid", "target"] },
      tablePlace: TABLE,
      columnDays: TABLE,
      showValues: TABLE,
      shade: TABLE,
      differenceName: { option: "differences", is: ["amount", "percent", "both"] },
      judgeOpenPeriod: { option: "goodWhen", is: ["up", "down"] },
      // A stack is read by its height, so it always has its zero; and a written minimum rules.
      axisStart: [
        { option: "area", is: ["auto", "none", "filled"] },
        { option: "axisMin", is: null },
      ],
      showStart: TABLE,
      valueTitle: AXIS,
      areaStrength: { option: "area", is: ["auto", "filled", "stacked"] },
      endValues: { option: "figures", is: ["axis", "none"] },
      showRank: { option: "showCard", is: true },
      comparedColor: { option: "showCompared", is: true },
      comparedStroke: { option: "showCompared", is: true },
      currentName: { option: "showCompared", is: true },
      comparedName: { option: "showCompared", is: true },
    },
    empty: {
      valueTitle: t("Sin título", "No title"),
      categoryTitle: t("Sin título", "No title"),
    },
    // Left on its own, a goal and what a line is compared with are gray.
    gray: { colors: { option: "styles", is: "target" }, comparedColor: null },
  },
};

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "line-chart",
    version: 6,
    name: t("Línea y área", "Line and area"),
    description: t(
      "Una o más medidas a lo largo de un eje de fechas o de categorías, con proyección, referencias, bandas y anotaciones.",
      "One or more measures along a date or category axis, with projection, references, bands and annotations.",
    ),
    icon: "chart-line",
    category: "series",
    exports: [],
  },
  versions: { 1: v1, 2: v2, 3: v3, 4: v4, 5: v5, 6: v6 },
  // A line of version 1 without a chosen fill stays without it: in 2 it is filled by default.
  upgrades: {
    1: (previous) => ({
      ...previous,
      options: { area: "none", ...previous.options },
    }),
    // A chart made before keeps its axis from zero and no values at the ends.
    2: (previous) => ({
      ...previous,
      options: { endValues: false, fromZero: true, ...previous.options },
    }),
    // One made before without a chosen fill keeps the one it had.
    3: (previous) => ({
      ...previous,
      options: { area: "filled", ...previous.options },
    }),
    // Without a chosen color, each line keeps that of its place.
    4: (previous) => previous,
    // One made before keeps its axis and how it was drawn: nothing in it moves on its own.
    5: ({ options: { fromZero = false, ...options }, ...previous }) => ({
      ...previous,
      options: {
        area: "none",
        axisStart: fromZero === true ? "zero" : "values",
        figures: "axis",
        headline: "none",
        differences: "none",
        smooth: false,
        ...options,
      },
    }),
  },
  load,
};
