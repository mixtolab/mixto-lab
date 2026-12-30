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
import { GOOD_WHEN } from "@mixto/widgets-kit/choices";
import { SHADED_DAYS } from "@mixto/widgets-kit/columns";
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
  AXIS_SLOT,
  COLOR_VALUE_LABELS,
  COLORS,
  FORM_FIELDS,
  FORMAT_VALUE_LABELS,
  MARK_OPTION_LABELS,
  MARK_OPTIONS,
  MARK_VALUE_LABELS,
  measuresSlot,
  NAMES,
  SERIES_SIZE,
} from "@mixto/widgets-kit/series-schema";
import { z } from "zod";
import { load } from "./client";
import { AREAS, DIFFERENCES, FIGURES, HEADLINES, MEASURES } from "./options";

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

const V6_FIELDS = {
  area: z.enum(AREAS).default("filled"),
  fromZero: z.boolean().default(true),
  figures: z.enum(FIGURES).default("columns"),
  headline: z.enum(HEADLINES).default("total"),
  measures: z.enum(MEASURES).default("together"),
  differences: z.enum(DIFFERENCES).default("both"),
  goodWhen: z.enum(GOOD_WHEN).default("neither"),
  ...CHANGE_OPTIONS,
  shade: z.enum(SHADED_DAYS).default("none"),
  smooth: z.boolean().default(true),
};

/**
 * Version 6 (ADR 0335): each figure goes over its point, with what it is compared with under it. An
 * area starts at zero, so that the height of what is filled says how much there is.
 */
const v6: WidgetVersion = {
  ...v5,
  options: OPTIONS_V2.extend({ ...V3_FIELDS, colors: COLORS, ...V6_FIELDS }),
  optionLabels: {
    ...v5.optionLabels,
    ...CHANGE_OPTION_LABELS,
    figures: t("Dónde van las cifras", "Where the figures go"),
    headline: t("Cifra principal", "Main figure"),
    measures: t("Cuántas líneas se ven a la vez", "How many lines are seen at once"),
    differences: t(
      "Diferencia con lo que se compara, en cada columna",
      "Difference with what it is compared with, in each column",
    ),
    goodWhen: t("Qué variación es buena", "Which change is good"),
    shade: t("Días que se distinguen con un fondo", "Days told apart with a background"),
    smooth: t("Líneas curvas entre los puntos", "Lines that curve between their points"),
  },
  valueLabels: {
    ...v5.valueLabels,
    figures: {
      axis: t("En un eje", "On an axis"),
      columns: t("Sobre cada punto", "Over each point"),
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
      {
        label: t("Cifras", "Figures"),
        options: ["figures", "headline", "measures"],
      },
      {
        label: t("Comparación", "Comparison"),
        options: ["differences", "goodWhen", "judgeOpenPeriod"],
      },
      {
        label: t("Apariencia", "Appearance"),
        options: ["area", "smooth", "shade", "showLegend", "endValues"],
      },
      ...v5.panel.sections.slice(1),
    ],
    labels: {
      ...v5.panel.labels,
      measures: t("Líneas a la vez", "Lines at once"),
      differences: t("Diferencia en cada columna", "Difference in each column"),
      shade: t("Distinguir días", "Tell days apart"),
      smooth: t("Líneas curvas", "Curved lines"),
      judgeOpenPeriod: t("También con el período en curso", "Also while the period is open"),
    },
    when: {
      ...v5.panel.when,
      shade: { option: "figures", is: "columns" },
    },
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
    5: (previous) => ({
      ...previous,
      options: {
        area: "none",
        fromZero: false,
        figures: "axis",
        headline: "none",
        differences: "none",
        smooth: false,
        ...previous.options,
      },
    }),
  },
  load,
};
