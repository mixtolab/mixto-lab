/**
 * The table (ADR 0191): one row per row of the result, with order, pages, virtual rows, totals,
 * groups that open, bars, changes, links, sparkline and conditional formatting. On a phone, one
 * card per row or the table with the first column fixed (D4).
 */
import type {
  LocalizedText,
  SlotDeclaration,
  WidgetDefinition,
  WidgetVersion,
} from "@mixto/widgets";
import { ABBREVIATE, ACCENTS, FORMATS, GOOD_WHEN, MAX_DECIMALS } from "@mixto/widgets-kit/choices";
import { CHANGE_OPTION_LABELS, CHANGE_OPTIONS } from "@mixto/widgets-kit/comparison-schema";
import { SELECT_EVENT } from "@mixto/widgets-kit/control";
import {
  looksLabels,
  looksValueLabels,
  LOOKS as NAME_LOOKS,
} from "@mixto/widgets-kit/names-schema";
import { z } from "zod";
import { load } from "./client";
import {
  ALIGNS,
  DEFAULT_PAGE_SIZE,
  DISPLAYS,
  DISPLAYS_V1,
  DISPLAYS_V3,
  DISPLAYS_V5,
  HEIGHTS,
  LOOKS,
  MARK_ICONS,
  MARK_TONES,
  MAX_COLUMNS,
  MAX_LABEL_LENGTH,
  MAX_MARK_LENGTH,
  MAX_MARKS,
  MAX_PAGE_SIZE,
  MAX_RULES,
  MAX_UP_TO,
  MAX_VIEWS,
  MIN_PAGE_SIZE,
  PHONE_MODES,
  ROW_MODES,
  RULE_TONES,
  RULE_WHEN,
} from "./options";

const t = (es: string, en: string): LocalizedText => ({ es, en });
const NUMERIC = ["integer", "decimal", "float"] as const;
const ANY = ["text", "integer", "decimal", "float", "boolean", "date", "datetime"] as const;

const measures = (label: LocalizedText, min: number): SlotDeclaration => ({
  label,
  min,
  max: MAX_COLUMNS,
  roles: ["measure"],
  types: NUMERIC,
});
const dimension = (label: LocalizedText, types: SlotDeclaration["types"]): SlotDeclaration => ({
  label,
  min: 1,
  max: 1,
  roles: ["dimension"],
  types,
});

/** What is adjusted of each column in versions 1 and 2. */
const columnV1 = z.strictObject({
  label: z.string().max(MAX_LABEL_LENGTH).default(""),
  format: z.enum(FORMATS).default("auto"),
  decimals: z.number().int().min(0).max(MAX_DECIMALS).nullable().default(null),
  display: z.enum(DISPLAYS_V1).default("auto"),
  align: z.enum(ALIGNS).default("auto"),
  against: z
    .number()
    .int()
    .min(0)
    .max(MAX_COLUMNS - 1)
    .nullable()
    .default(null),
  goodWhen: z.enum(GOOD_WHEN).default("up"),
  accent: z.enum(ACCENTS).default("chart1"),
  rules: z
    .array(
      z.strictObject({
        when: z.enum(RULE_WHEN).default("above"),
        value: z.number(),
        tone: z.enum(RULE_TONES).default("success"),
      }),
    )
    .max(MAX_RULES)
    .default([]),
  hidden: z.boolean().default(false),
});

const v1 = {
  size: {
    // The height is a minimum (0166): the scrolling area has its own maximum height (`height`
    // option), and with the factory one the content fills five grid rows.
    phone: { min: { w: 12, h: 3 }, recommended: { w: 12, h: 5 } },
    tablet: { min: { w: 6, h: 3 }, recommended: { w: 12, h: 5 } },
    desktop: { min: { w: 4, h: 3 }, recommended: { w: 12, h: 5 } },
  },
  data: {
    required: true,
    // Period comparison is task 7: here it is compared against other measures.
    compare: false,
    slots: {
      columns: {
        label: t("Columnas, en el orden en que se ven", "Columns, in the order shown"),
        min: 1,
        max: MAX_COLUMNS,
        roles: ["dimension", "measure"],
        types: ANY,
      },
      against: {
        ...measures(
          t(
            "Medidas de comparación, para las columnas de variación",
            "Comparison measures, for the change columns",
          ),
          0,
        ),
        // In a column drawn as progress, its comparison measure is its goal (ADR 0324).
        goalOf: {
          slot: "columns",
          chosen: { option: "columns", key: "against", where: { display: "progress" } },
        },
      },
    },
    extra: {
      totals: {
        label: t("Totales", "Totals"),
        required: false,
        compare: false,
        slots: {
          values: measures(
            t(
              "Medidas del total, con el mismo nombre que su columna",
              "Total measures, named like their column",
            ),
            1,
          ),
        },
      },
      groups: {
        label: t("Grupos que se abren", "Expandable groups"),
        required: false,
        compare: false,
        slots: {
          key: dimension(
            t(
              "La columna que agrupa, con el mismo nombre que en la tabla",
              "The grouping column, named as in the table",
            ),
            ANY,
          ),
          values: measures(
            t(
              "Subtotales, con el mismo nombre que su columna",
              "Subtotals, named like their column",
            ),
            0,
          ),
        },
      },
      trend: {
        label: t("Minigráfico de cada fila", "Sparkline of each row"),
        required: false,
        compare: false,
        slots: {
          key: dimension(
            t(
              "La columna que identifica la fila, con el mismo nombre que en la tabla",
              "The column that identifies the row, named as in the table",
            ),
            ANY,
          ),
          axis: dimension(t("Eje de fechas", "Date axis"), ["date", "datetime"]),
          values: { ...measures(t("Valores", "Values"), 1), max: 1 },
        },
      },
    },
  },
  events: {},
  areas: null,
  options: z.strictObject({
    columns: z.array(columnV1).max(MAX_COLUMNS).default([]),
    abbreviate: z.enum(ABBREVIATE).default("never"),
    rows: z.enum(ROW_MODES).default("scroll"),
    pageSize: z.number().int().min(MIN_PAGE_SIZE).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
    height: z.enum(HEIGHTS).default("medium"),
    phone: z.enum(PHONE_MODES).default("cards"),
    pinFirst: z.boolean().default(true),
    sortable: z.boolean().default(true),
    showTotals: z.boolean().default(true),
    chooseColumns: z.boolean().default(true),
    expanded: z.boolean().default(false),
  }),
  optionLabels: {
    columns: t(
      "Ajustes de cada columna, en el orden de las columnas",
      "Settings for each column, in the order of the columns",
    ),
    "columns.*.label": t("Nombre (vacío: el del campo)", "Name (empty: the field's)"),
    "columns.*.format": t("Formato del valor", "Value format"),
    "columns.*.decimals": t(
      "Decimales (vacío: los de la columna)",
      "Decimals (empty: the column's)",
    ),
    "columns.*.display": t("Cómo se dibuja la celda", "How the cell is drawn"),
    "columns.*.align": t("Alineación", "Alignment"),
    "columns.*.against": t(
      "Medida de comparación (su lugar en la ranura; vacío: ninguna)",
      "Comparison measure (its place in the slot; empty: none)",
    ),
    "columns.*.goodWhen": t("Qué variación es buena", "Which change is good"),
    "columns.*.accent": t(
      "Color de la barra y del minigráfico",
      "Color of the bar and the sparkline",
    ),
    "columns.*.rules": t(
      "Formato condicional (gana la primera regla que se cumple)",
      "Conditional format (the first rule met wins)",
    ),
    "columns.*.rules.*.when": t("Cuándo se cumple", "When it is met"),
    "columns.*.rules.*.value": t("Valor de la regla", "Rule value"),
    "columns.*.rules.*.tone": t("Tono", "Tone"),
    "columns.*.hidden": t("Parte escondida", "Starts hidden"),
    abbreviate: t("Abreviar los valores", "Abbreviate the values"),
    rows: t("Cómo se recorren las filas", "How rows are browsed"),
    pageSize: t("Filas por página", "Rows per page"),
    height: t("Alto de la zona que se desplaza", "Height of the scrolling area"),
    phone: t("La tabla en teléfono", "The table on a phone"),
    pinFirst: t("Fijar la primera columna", "Pin the first column"),
    sortable: t("Dejar ordenar por columna", "Allow sorting by column"),
    showTotals: t("Mostrar la fila de totales", "Show the totals row"),
    chooseColumns: t("Dejar elegir columnas", "Allow choosing columns"),
    expanded: t("Los grupos parten abiertos", "Groups start open"),
  },
  valueLabels: {
    "columns.*.format": {
      auto: t("El de la columna", "The column's"),
      number: t("Número", "Number"),
      percent: t("Porcentaje", "Percent"),
      currency: t("Moneda", "Currency"),
    },
    "columns.*.display": {
      auto: t("El valor", "The value"),
      bar: t("El valor con una barra", "The value with a bar"),
      change: t("La variación frente a su comparación", "The change against its comparison"),
      link: t("Un enlace", "A link"),
      trend: t("Un minigráfico", "A sparkline"),
    },
    "columns.*.align": {
      auto: t("Según el tipo", "By type"),
      start: t("Al inicio", "Start"),
      end: t("Al final", "End"),
    },
    "columns.*.goodWhen": {
      up: t("Que suba", "Going up"),
      down: t("Que baje", "Going down"),
      neither: t("Ninguna", "Neither"),
    },
    "columns.*.accent": {
      chart1: t("Color 1 de la paleta", "Palette color 1"),
      chart2: t("Color 2 de la paleta", "Palette color 2"),
      chart3: t("Color 3 de la paleta", "Palette color 3"),
      chart4: t("Color 4 de la paleta", "Palette color 4"),
      chart5: t("Color 5 de la paleta", "Palette color 5"),
      chart6: t("Color 6 de la paleta", "Palette color 6"),
    },
    "columns.*.rules.*.when": {
      above: t("Mayor que el valor", "Above the value"),
      atLeast: t("Mayor o igual", "At least the value"),
      below: t("Menor que el valor", "Below the value"),
      atMost: t("Menor o igual", "At most the value"),
    },
    "columns.*.rules.*.tone": {
      success: t("Bueno", "Good"),
      warning: t("Atención", "Warning"),
      danger: t("Malo", "Bad"),
    },
    abbreviate: {
      auto: t("Desde un millón", "From one million"),
      always: t("Siempre", "Always"),
      never: t("Nunca", "Never"),
    },
    rows: {
      scroll: t("Todas, con desplazamiento", "All, by scrolling"),
      pages: t("Por páginas", "By pages"),
    },
    height: {
      short: t("Bajo", "Short"),
      medium: t("Medio", "Medium"),
      tall: t("Alto", "Tall"),
    },
    phone: {
      cards: t("Una tarjeta por fila", "One card per row"),
      pinned: t("Tabla con la primera columna fija", "Table with the first column pinned"),
    },
  },
} satisfies WidgetVersion;

/** Version 2 (ADR 0241): search box, column filters and choosing rows, for whoever looks. */
const v2 = {
  ...v1,
  options: v1.options.extend({
    search: z.boolean().default(true),
    columnFilters: z.boolean().default(true),
    selectable: z.boolean().default(true),
  }),
  optionLabels: {
    ...v1.optionLabels,
    search: t("Dejar buscar en las filas", "Allow searching the rows"),
    columnFilters: t("Dejar filtrar por columna", "Allow filtering by column"),
    selectable: t("Dejar elegir filas", "Allow choosing rows"),
  },
} satisfies WidgetVersion;

/** Version 3 (ADR 0243): a column can say a status or how much was advanced. */
const columnV3 = columnV1.extend({
  display: z.enum(DISPLAYS_V3).default("auto"),
  marks: z
    .array(
      z.strictObject({
        value: z.string().max(MAX_MARK_LENGTH),
        tone: z.enum(MARK_TONES).default("neutral"),
        icon: z.enum(MARK_ICONS).default("dot"),
      }),
    )
    .max(MAX_MARKS)
    .default([]),
  full: z.number().positive().nullable().default(null),
});

const v3 = {
  ...v2,
  options: v2.options.extend({
    columns: z.array(columnV3).max(MAX_COLUMNS).default([]),
  }),
  optionLabels: {
    ...v2.optionLabels,
    "columns.*.marks": t(
      "Estados: cómo se ve cada valor (celda como estado)",
      "States: how each value looks (cell as a state)",
    ),
    "columns.*.marks.*.value": t(
      "Valor, como viene en los datos (vacío: lo que falta)",
      "Value, as it comes in the data (empty: what is missing)",
    ),
    "columns.*.marks.*.tone": t("Tono", "Tone"),
    "columns.*.marks.*.icon": t("Ícono", "Icon"),
    "columns.*.rules": t(
      "Formato condicional (gana la primera regla que se cumple; en un avance compara la fracción)",
      "Conditional format (the first rule met wins; on progress it compares the fraction)",
    ),
    "columns.*.full": t(
      "Avance sin comparación: el valor que es 100 % (vacío: 1)",
      "Progress with no comparison: the value that is 100% (empty: 1)",
    ),
  },
  valueLabels: {
    ...v2.valueLabels,
    "columns.*.display": {
      ...v1.valueLabels["columns.*.display"],
      status: t("Un estado, con color e ícono", "A state, with color and icon"),
      progress: t("Una barra de avance", "A progress bar"),
    },
    "columns.*.marks.*.tone": {
      neutral: t("Sin tono", "No tone"),
      ...v1.valueLabels["columns.*.rules.*.tone"],
    },
    "columns.*.marks.*.icon": {
      dot: t("Punto", "Dot"),
      check: t("Visto", "Check"),
      success: t("Visto en círculo", "Check in a circle"),
      alert: t("Advertencia", "Warning sign"),
      danger: t("Exclamación", "Exclamation"),
      clock: t("Reloj", "Clock"),
      info: t("Información", "Information"),
      minus: t("Raya", "Dash"),
      arrowUp: t("Flecha arriba", "Arrow up"),
      arrowDown: t("Flecha abajo", "Arrow down"),
      lock: t("Candado", "Lock"),
      close: t("Equis", "Cross"),
    },
  },
} satisfies WidgetVersion;

/** Version 4 (ADR 0264): it compares with another period and the first measure carries its bar. */
const v4 = {
  ...v3,
  data: { ...v3.data, compare: true },
  options: v3.options.extend({
    bars: z.boolean().default(true),
    showChange: z.boolean().default(true),
    ...CHANGE_OPTIONS,
  }),
  optionLabels: {
    ...v3.optionLabels,
    bars: t("Barra en la primera medida", "Bar on the first measure"),
    showChange: t("Mostrar la variación", "Show the change"),
    ...CHANGE_OPTION_LABELS,
  },
  askOnAdd: { compare: ["columns.*.goodWhen", "judgeOpenPeriod", "showPeriods"] },
} satisfies WidgetVersion;

/** Version 5 (ADR 0296): a name with its mark, and the icons of the column names. */
const v5 = {
  ...v4,
  options: v4.options.extend({
    columns: z
      .array(columnV3.extend({ display: z.enum(DISPLAYS_V5).default("auto") }))
      .max(MAX_COLUMNS)
      .default([]),
    headerIcons: z.boolean().default(true),
  }),
  optionLabels: {
    ...v4.optionLabels,
    headerIcons: t("Íconos en los nombres de las columnas", "Icons on the column names"),
  },
  valueLabels: {
    ...v4.valueLabels,
    "columns.*.display": {
      ...v4.valueLabels["columns.*.display"],
      tile: t("Un nombre con su cuadrito", "A name with its square"),
      avatar: t("Una persona, con sus iniciales", "A person, with their initials"),
    },
  },
} satisfies WidgetVersion;

const place = z
  .number()
  .int()
  .min(0)
  .max(MAX_COLUMNS - 1);

/**
 * Version 6 (ADR 0311): a quieter look, names with the drawing whoever builds the page gives them, a
 * goal inside the bar, a row over time against zero, views and a row that can be touched.
 */
const v6 = {
  ...v5,
  events: {
    [SELECT_EVENT]: { label: t("Al tocar una fila", "On tapping a row"), point: true, value: [] },
  },
  options: v5.options.extend({
    look: z.enum(LOOKS).default("lines"),
    showHeader: z.boolean().default(true),
    views: z
      .array(
        z.strictObject({
          label: z.string().min(1).max(MAX_LABEL_LENGTH),
          column: place,
          when: z.enum(RULE_WHEN).default("above"),
          value: z.number(),
        }),
      )
      .max(MAX_VIEWS)
      .default([]),
    columns: z
      .array(
        columnV3.extend({
          display: z.enum(DISPLAYS).default("auto"),
          rules: z
            .array(
              z.strictObject({
                when: z.enum(RULE_WHEN).default("above"),
                value: z.number(),
                tone: z.enum(RULE_TONES).default("success"),
                label: z.string().max(MAX_LABEL_LENGTH).default(""),
              }),
            )
            .max(MAX_RULES)
            .default([]),
          names: NAME_LOOKS,
          signed: z.boolean().default(false),
          toneBy: place.nullable().default(null),
          upTo: z.number().min(1).max(MAX_UP_TO).nullable().default(null),
        }),
      )
      .max(MAX_COLUMNS)
      .default([]),
  }),
  optionLabels: {
    ...v5.optionLabels,
    look: t("Cómo se ve la tabla", "How the table looks"),
    showHeader: t("Mostrar los nombres de las columnas", "Show the column names"),
    views: t(
      "Vistas: algunas de las filas, con un nombre",
      "Views: some of the rows, under a name",
    ),
    "views.*.label": t("Nombre", "Name"),
    "views.*.column": t(
      "Columna que se mira (su lugar en la ranura)",
      "Column it looks at (its place in the slot)",
    ),
    "views.*.when": t("Cuándo entra una fila", "When a row is in"),
    "views.*.value": t("Valor", "Value"),
    "columns.*.rules.*.label": t(
      "Qué dice el estado (vacío: el valor)",
      "What the state says (empty: the value)",
    ),
    ...looksLabels("columns.*.names"),
    "columns.*.signed": t(
      "Escribir el signo también si es positivo",
      "Write the sign also when positive",
    ),
    "columns.*.toneBy": t(
      "Las reglas miran otra columna (su lugar en la ranura; vacío: esta)",
      "The rules look at another column (its place in the slot; empty: this one)",
    ),
    "columns.*.upTo": t(
      "Avance: hasta cuántas veces la meta llega la barra (vacío: 1)",
      "Progress: how many times the goal the bar reaches (empty: 1)",
    ),
  },
  valueLabels: {
    ...v5.valueLabels,
    look: {
      lines: t("Con líneas entre columnas", "With lines between columns"),
      plain: t("Solo líneas entre filas", "Only lines between rows"),
    },
    "views.*.when": v1.valueLabels["columns.*.rules.*.when"],
    ...looksValueLabels("columns.*.names"),
    "columns.*.display": {
      ...v5.valueLabels["columns.*.display"],
      glyph: t("Un nombre con su ícono", "A name with its icon"),
      square: t("Un nombre con su color", "A name with its color"),
      balance: t("Columnitas sobre y bajo cero", "Small columns above and below zero"),
    },
  },
} satisfies WidgetVersion;

const { columns, against } = v6.data.slots;

/** Version 7 (ADR 0339): the sparklines of the rows curve between their points, or not. */
const v7 = {
  ...v6,
  // It is read before it is worked with: what searches and chooses is turned on in its panel. With
  // several figures side by side, none of them is the one that carries a bar.
  starts: {
    question: "detail" as const,
    options: {
      search: false,
      columnFilters: false,
      chooseColumns: false,
      selectable: false,
      bars: false,
    },
  },
  data: {
    ...v6.data,
    slots: {
      columns: {
        ...columns,
        alongside: { options: ["columns"], places: ["views.*.column", "columns.*.toneBy"] },
      },
      against: { ...against, alongside: { places: ["columns.*.against"] } },
    },
  },
  options: v6.options.extend({ smooth: z.boolean().default(true) }),
  optionLabels: { ...v6.optionLabels, smooth: t("Minigráficos curvos", "Curved sparklines") },
  panel: {
    sections: [
      {
        label: t("Apariencia", "Appearance"),
        options: ["look", "showHeader", "headerIcons", "abbreviate", "bars", "smooth"],
      },
      {
        label: t("Filas", "Rows"),
        options: ["rows", "pageSize", "height", "pinFirst", "phone", "expanded", "showTotals"],
      },
      {
        label: t("Qué puede hacer quien mira", "What whoever looks can do"),
        options: ["search", "sortable", "columnFilters", "chooseColumns", "selectable"],
      },
      { label: t("Variación", "Change"), options: ["showChange"] },
      { label: t("Vistas", "Views"), options: ["views"] },
    ],
    code: ["columns"],
    labels: {
      columns: t("ajustes de cada columna", "settings of each column"),
    },
    add: { views: t("Agregar vista", "Add a view") },
    when: {
      // Without a row of names there is nowhere to draw their icons.
      headerIcons: { option: "showHeader", is: true },
      // Page by page, the table is as tall as its rows.
      height: { option: "rows", is: "scroll" },
    },
  },
} satisfies WidgetVersion;

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "table",
    version: 7,
    name: t("Tabla", "Table"),
    description: t(
      "Las filas de un resultado, con orden, totales, grupos, barras y variaciones.",
      "The rows of a result, with sorting, totals, groups, bars and changes.",
    ),
    icon: "table",
    category: "tables",
    exports: [],
  },
  versions: { 1: v1, 2: v2, 3: v3, 4: v4, 5: v5, 6: v6, 7: v7 },
  // What is new has a factory value: a table of an earlier version gains it on being converted. A
  // table of version 3 keeps looking the same: without the bar that 4 sets by default.
  upgrades: {
    1: (previous) => previous,
    2: (previous) => previous,
    3: (previous) => ({ ...previous, options: { bars: false, ...previous.options } }),
    // A table made before keeps its column names without icons.
    4: (previous) => ({ ...previous, options: { headerIcons: false, ...previous.options } }),
    5: (previous) => previous,
    // One made before keeps its straight sparklines.
    6: (previous) => ({ ...previous, options: { smooth: false, ...previous.options } }),
  },
  load,
};
