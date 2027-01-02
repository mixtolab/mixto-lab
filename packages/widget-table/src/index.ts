/**
 * The table (ADR 0191): one row per row of the result, with order, pages, virtual rows, totals,
 * groups that open, bars, changes, links, sparkline and conditional formatting. On a phone, one
 * card per row or the table with the first column fixed (D4).
 */
import type {
  LocalizedText,
  SlotDeclaration,
  WidgetDefinition,
  WidgetUpgrade,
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
  CHANGES_AS,
  DEFAULT_OPTIONS,
  DEFAULT_PAGE_SIZE,
  DIRECTIONS,
  DISPLAYS,
  DISPLAYS_V1,
  DISPLAYS_V3,
  DISPLAYS_V5,
  DISPLAYS_V6,
  FACTS,
  HEIGHTS,
  LOOKS,
  LOOKS_V6,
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
  ROW_SPACES,
  RULE_TONES,
  RULE_WHEN,
  SEARCHES,
  ABBREVIATE as SHORTEN,
  SHOWS,
  SORTS_OF,
  TOTALS_PLACES,
  TOUCHES,
  WIDTHS,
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
    look: z.enum(LOOKS_V6).default("lines"),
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
          display: z.enum(DISPLAYS_V6).default("auto"),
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
} satisfies WidgetVersion;

/** In the order the panel asks for them: what it is called, how it is drawn and what goes with it. */
const shapeV6 = v6.options.shape.columns.unwrap().element.shape;
const columnV8 = z.strictObject({
  label: shapeV6.label,
  display: z.enum(DISPLAYS).default("auto"),
  format: shapeV6.format,
  decimals: shapeV6.decimals,
  align: shapeV6.align,
  width: z.enum(WIDTHS).default("auto"),
  against: shapeV6.against,
  goodWhen: shapeV6.goodWhen,
  full: shapeV6.full,
  upTo: shapeV6.upTo,
  accent: shapeV6.accent,
  signed: shapeV6.signed,
  total: z.boolean().default(true),
  hidden: shapeV6.hidden,
  toneBy: shapeV6.toneBy,
  rules: shapeV6.rules,
  marks: z
    .array(
      z.strictObject({
        // Left empty, it is the one of what is missing.
        value: z.string().max(MAX_MARK_LENGTH).default(""),
        tone: z.enum(MARK_TONES).default("neutral"),
        icon: z.enum(MARK_ICONS).default("dot"),
      }),
    )
    .max(MAX_MARKS)
    .default([]),
  names: shapeV6.names,
});

/** With the value beside them, and not in their own words. */
const RULE_WORDS = {
  above: t("Más de", "More than"),
  atLeast: t("Desde", "From"),
  below: t("Menos de", "Less than"),
  atMost: t("Hasta", "Up to"),
};

/** What is drawn with the color of the column, and not with that of a name or a state. */
const COLORED = ["bar", "trend", "progress"];
/** What is the value as it is written, with or without a bar. */
const WRITTEN = ["auto", "plain", "bar"];
const NAMES = ["tile", "avatar", "glyph", "square"];

/**
 * Version 8 (ADR 0399): each column is moved and set in the panel, one by one, and so is everything
 * the table decided by itself: the name and the place of its total, its first order, the room of its
 * rows and the width of each column.
 */
/** A change without a measure to compare with says no figure: there is nothing to write or to judge. */
const SAYS_A_FIGURE = {
  option: "columns.*.display",
  is: "change",
  not: true,
  or: { option: "columns.*.against", is: null, not: true },
} as const;

const v8 = {
  ...v7,
  data: {
    ...v7.data,
    slots: {
      ...v7.data.slots,
      columns: {
        ...v7.data.slots.columns,
        alongside: {
          options: ["columns"],
          places: ["views.*.column", "columns.*.toneBy", "sortBy"],
        },
      },
    },
    extra: {
      ...v7.data.extra,
      totals: {
        ...v7.data.extra.totals,
        slots: {
          ...v7.data.extra.totals.slots,
          // The total of a change is the change of the totals: it needs both (ADR 0400).
          against: measures(
            t(
              "Totales de las medidas de comparación, con su mismo nombre",
              "Totals of the comparison measures, with their same name",
            ),
            0,
          ),
        },
      },
    },
  },
  options: v7.options.extend({
    columns: z.array(columnV8).max(MAX_COLUMNS).default([]),
    totalsPlace: z.enum(TOTALS_PLACES).default("end"),
    totalsName: z.string().max(MAX_LABEL_LENGTH).default(""),
    sortBy: place.nullable().default(null),
    sortDirection: z.enum(DIRECTIONS).default("descending"),
    rowSpace: z.enum(ROW_SPACES).default("auto"),
    striped: z.boolean().default(false),
    groupCount: z.boolean().default(true),
  }),
  optionLabels: {
    ...v7.optionLabels,
    "columns.*.width": t("Ancho", "Width"),
    "columns.*.total": t("Mostrar su total", "Show its total"),
    totalsPlace: t("Dónde va el total", "Where the total goes"),
    totalsName: t("Nombre del total (vacío: «Total»)", "Name of the total (empty: “Total”)"),
    sortBy: t(
      "Las filas parten ordenadas por (su lugar en la ranura; vacío: como llegan)",
      "The rows start sorted by (its place in the slot; empty: as they arrive)",
    ),
    sortDirection: t("En qué sentido", "In which direction"),
    rowSpace: t("Alto de las filas", "Row height"),
    striped: t("Una fila sí y otra no con fondo", "Every other row with a background"),
    groupCount: t("Decir cuántas filas tiene cada grupo", "Say how many rows each group has"),
  },
  valueLabels: {
    ...v7.valueLabels,
    "columns.*.display": {
      ...v7.valueLabels["columns.*.display"],
      auto: t("Automático", "Automatic"),
      plain: t("Solo el valor", "Only the value"),
      change: t("Cambio contra otra medida", "Change against another measure"),
      bar: t("El valor con una barra", "The value with a bar"),
    },
    "columns.*.format": {
      ...v7.valueLabels["columns.*.format"],
      auto: t("Automático", "Automatic"),
    },
    "columns.*.rules.*.when": RULE_WORDS,
    "views.*.when": RULE_WORDS,
    "columns.*.width": {
      auto: t("Automático", "Automatic"),
      narrow: t("Angosta", "Narrow"),
      medium: t("Media", "Medium"),
      wide: t("Ancha", "Wide"),
    },
    totalsPlace: {
      end: t("Abajo", "At the bottom"),
      start: t("Arriba", "At the top"),
    },
    sortDirection: {
      descending: t("De mayor a menor", "Largest first"),
      ascending: t("De menor a mayor", "Smallest first"),
    },
    rowSpace: {
      auto: t("Normal", "Normal"),
      tight: t("Bajas", "Short"),
      loose: t("Altas", "Tall"),
    },
  },
  panel: {
    series: {
      slot: "columns",
      name: t("Columnas, en su orden", "Columns, in their order"),
      add: t("Agregar columna", "Add a column"),
      remove: t("Quitar columna", "Remove the column"),
      options: ["columns"],
    },
    sections: [
      {
        label: t("Apariencia", "Appearance"),
        options: [
          "look",
          "rowSpace",
          "striped",
          "showHeader",
          "headerIcons",
          "abbreviate",
          "bars",
          "smooth",
        ],
      },
      {
        label: t("Filas", "Rows"),
        options: [
          "sortBy",
          "sortDirection",
          "rows",
          "pageSize",
          "height",
          "pinFirst",
          "phone",
          "expanded",
          "groupCount",
        ],
      },
      { label: t("Totales", "Totals"), options: ["showTotals", "totalsName", "totalsPlace"] },
      {
        label: t("Qué puede hacer quien mira", "What whoever looks can do"),
        options: ["search", "sortable", "columnFilters", "chooseColumns", "selectable"],
      },
      { label: t("Vistas", "Views"), options: ["views"] },
    ],
    compared: ["showChange"],
    labels: {
      totalsName: t("Nombre del total", "Name of the total"),
      sortBy: t("Parten ordenadas por", "They start sorted by"),
      "views.*.column": t("Columna que se mira", "Column it looks at"),
      "columns.*.label": t("Nombre", "Name"),
      "columns.*.display": t("Cómo se dibuja", "How it is drawn"),
      "columns.*.format": t("Formato", "Format"),
      "columns.*.decimals": t("Decimales", "Decimals"),
      "columns.*.against": t("Se compara con", "It is compared with"),
      "columns.*.accent": t("Color", "Color"),
      "columns.*.rules": t(
        "Reglas: gana la primera que se cumple",
        "Rules: the first one that is met wins",
      ),
      "columns.*.rules.*.label": t("Qué dice", "What it says"),
      "columns.*.rules.*.value": t("Valor", "Value"),
      "columns.*.rules.*.when": t("Cuándo", "When"),
      "columns.*.toneBy": t("Las reglas miran", "The rules look at"),
      "columns.*.marks": t("Estados: cómo se ve cada valor", "States: how each value looks"),
      "columns.*.marks.*.value": t(
        "Valor, como viene en los datos",
        "Value, as it comes in the data",
      ),
      "columns.*.full": t("Qué valor es el 100 %", "Which value is 100%"),
      "columns.*.upTo": t("Hasta cuántas veces la meta", "Up to how many times the goal"),
      "columns.*.names.*.icon": t("Ícono", "Icon"),
    },
    empty: {
      sortBy: t("Como llegan", "As they arrive"),
      "columns.*.toneBy": t("Su valor", "Its value"),
      "columns.*.rules.*.label": t("El valor", "The value"),
      "columns.*.marks.*.value": t("Lo que falta", "What is missing"),
      "columns.*.names.*.icon": t("Sus iniciales", "Its initials"),
      totalsName: t("Total", "Total"),
    },
    add: {
      views: t("Agregar vista", "Add a view"),
      "columns.*.rules": t("Agregar regla", "Add a rule"),
      "columns.*.marks": t("Agregar estado", "Add a state"),
      "columns.*.names": t("Agregar nombre", "Add a name"),
    },
    ordered: ["views", "columns.*.rules"],
    ofNumbers: {
      "columns.*.display": ["bar", "change", "progress"],
      "columns.*.format": true,
      "columns.*.decimals": true,
      "columns.*.signed": true,
      "columns.*.total": true,
      "columns.*.goodWhen": true,
    },
    needs: {
      "columns.*.display": { trend: "trend", balance: "trend" },
      showTotals: { true: "totals" },
      // Without groups there is nothing to open or to count.
      expanded: { true: "groups" },
      groupCount: { true: "groups" },
    },
    asks: {
      totals: {
        when: { option: "showTotals", is: true },
        from: { values: "columns", against: "against" },
      },
    },
    when: {
      // Without a row of names there is nowhere to draw their icons.
      headerIcons: { option: "showHeader", is: true },
      // Page by page, the table is as tall as its rows.
      height: { option: "rows", is: "scroll" },
      pageSize: { option: "rows", is: "pages" },
      sortDirection: { option: "sortBy", is: null, not: true },
      totalsName: { option: "showTotals", is: true },
      totalsPlace: { option: "showTotals", is: true },
      // The lines of each row curve while there is one.
      smooth: { option: "columns.*.display", is: "trend" },
      "columns.*.total": { option: "showTotals", is: true },
      "columns.*.accent": { option: "columns.*.display", is: COLORED },
      "columns.*.against": { option: "columns.*.display", is: ["change", "progress"] },
      "columns.*.format": SAYS_A_FIGURE,
      "columns.*.decimals": SAYS_A_FIGURE,
      // A change always says which way it went.
      "columns.*.signed": { option: "columns.*.display", is: "change", not: true },
      // Under the value, the change against the other period is there only while it is compared.
      "columns.*.goodWhen": [
        { option: "columns.*.display", is: [...WRITTEN, "change"] },
        { option: "columns.*.display", is: "change", orCompared: true },
        SAYS_A_FIGURE,
      ],
      "columns.*.full": { option: "columns.*.display", is: "progress" },
      "columns.*.upTo": { option: "columns.*.display", is: "progress" },
      "columns.*.marks": { option: "columns.*.display", is: "status" },
      "columns.*.names": { option: "columns.*.display", is: NAMES },
      // A rule measures: a name has none of its own, only those of the column it looks at.
      "columns.*.rules": [
        { option: "columns.*.display", is: [...WRITTEN, "status", "progress", ...NAMES] },
        { option: "columns.*.toneBy", is: null, not: true, orOf: "numbers" },
        // A state looks at its own value and at no other column.
        { option: "columns.*.display", is: "status", not: true, orOf: "numbers" },
      ],
      // A state says something; the rest keep their value and only take the tone.
      "columns.*.rules.*.label": { option: "columns.*.display", is: "status" },
      "columns.*.toneBy": [
        { option: "columns.*.display", is: [...WRITTEN, ...NAMES] },
        { option: "columns.*.rules", is: null, not: true, orOf: "names" },
      ],
    },
  },
} satisfies WidgetVersion;

/** What only the compact look does, and what only the others do. */
const COMPACT = { option: "look", is: "compact" } as const;
const NOT_COMPACT = { ...COMPACT, not: true } as const;
/** What says a change: against a measure, or while the figures are compared with another period. */
const SAYS_A_CHANGE = [
  { option: "columns.*.display", is: [...WRITTEN, "change"] },
  { option: "columns.*.display", is: "change", orCompared: true },
  { option: "showChange", is: true, or: { option: "columns.*.display", is: "change" } },
  SAYS_A_FIGURE,
] as const;
/** And does not keep it to itself. */
const SHOWS_IT = {
  option: "columns.*.shows",
  is: "value",
  not: true,
  or: { option: "columns.*.display", is: "change" },
} as const;

const shapeV8 = columnV8.shape;
const columnV9 = z.strictObject({
  label: shapeV8.label,
  group: z.string().max(MAX_LABEL_LENGTH).default(""),
  display: shapeV8.display,
  shows: z.enum(SHOWS).default("both"),
  changeAs: z.enum(CHANGES_AS).default("auto"),
  format: shapeV8.format,
  decimals: shapeV8.decimals,
  align: shapeV8.align,
  width: shapeV8.width,
  against: shapeV8.against,
  goodWhen: shapeV8.goodWhen,
  full: shapeV8.full,
  upTo: shapeV8.upTo,
  accent: shapeV8.accent,
  signed: shapeV8.signed,
  total: shapeV8.total,
  hidden: shapeV8.hidden,
  toneBy: shapeV8.toneBy,
  rules: shapeV8.rules,
  marks: shapeV8.marks,
  names: shapeV8.names,
});

/**
 * Version 9 (ADR 0450): a compact look, where many rows and columns fit, and the column the rows are
 * sorted by is the one seen first. What is new can be chosen, and a table of before keeps its look.
 */
const v9 = {
  ...v8,
  starts: { question: "detail" as const, options: { bars: false } },
  data: {
    ...v8.data,
    slots: {
      ...v8.data.slots,
      columns: {
        ...v8.data.slots.columns,
        alongside: {
          options: ["columns"],
          places: ["views.*.column", "columns.*.toneBy", "sortBy", "initialsOf"],
        },
      },
    },
    // The total of what its rows do not add up to (ADR 0403): a ratio, a snapshot, a distinct count.
    wholes: { totals: {} },
    extra: {
      ...v8.data.extra,
      // A total that is beside its rows says how much it changed, like them.
      totals: { ...v8.data.extra.totals, compare: true },
      groups: { ...v8.data.extra.groups, compare: true },
    },
  },
  options: v8.options.extend({
    look: z.enum(LOOKS).default("compact"),
    abbreviate: z.enum(SHORTEN).default("fit"),
    columns: z.array(columnV9).max(MAX_COLUMNS).default([]),
    touch: z.enum(TOUCHES).default("auto"),
    initials: z.boolean().default(true),
    initialsOf: place.nullable().default(null),
    silhouette: z.boolean().default(true),
    silhouetteColor: z.enum(ACCENTS).default("chart1"),
    sortOf: z.enum(SORTS_OF).default("value"),
    showCard: z.boolean().default(true),
    facts: z
      .array(
        z.strictObject({
          says: z.enum(FACTS).default("before"),
          name: z.string().max(MAX_LABEL_LENGTH).default(""),
        }),
      )
      .max(FACTS.length)
      .default([...DEFAULT_OPTIONS.facts]),
    search: z.enum(SEARCHES).default("auto"),
    selectable: z.boolean().default(false),
    totalsPlace: z.enum(TOTALS_PLACES).default("start"),
  }),
  optionLabels: {
    ...v8.optionLabels,
    touch: t("Qué hace una fila al tocarla", "What a row does on tapping it"),
    initials: t("Iniciales en cada fila", "Initials on each row"),
    initialsOf: t(
      "De qué columna son las iniciales (su lugar en la ranura; vacío: la primera)",
      "Which column the initials are of (its place in the slot; empty: the first)",
    ),
    silhouette: t("Silueta de la columna que ordena", "Silhouette of the sorted column"),
    silhouetteColor: t("Color de la silueta", "Silhouette color"),
    showCard: t("Detalle al señalar una cifra", "Details on pointing at a figure"),
    facts: t(
      "Lo que se cuenta al señalar una cifra y al abrir una fila, en su orden",
      "What is told on pointing at a figure and on opening a row, in its order",
    ),
    "facts.*.says": t("Qué cuenta", "What it tells"),
    "facts.*.name": t("Cómo se llama", "What it is called"),
    sortOf: t("Según su cifra o su cambio", "By its figure or its change"),
    search: t("Buscar en las filas", "Search the rows"),
    "columns.*.group": t(
      "Grupo, escrito sobre las columnas que lo comparten",
      "Group, written over the columns that share it",
    ),
    "columns.*.shows": t("Qué muestra", "What it shows"),
    "columns.*.changeAs": t("Cómo se dice el cambio", "How the change is said"),
  },
  valueLabels: {
    ...v8.valueLabels,
    look: { compact: t("Compacta", "Compact"), ...v6.valueLabels.look },
    abbreviate: {
      fit: t("Si no caben completos", "If they do not fit whole"),
      ...v1.valueLabels.abbreviate,
    },
    touch: {
      auto: t("Filtra o, si no, se abre", "Filters or, if not, opens"),
      open: t("Se abre", "Opens"),
      filter: t("Filtra", "Filters"),
      nothing: t("Nada", "Nothing"),
    },
    search: {
      auto: t("Con más de 12 filas", "With more than 12 rows"),
      always: t("Siempre", "Always"),
      never: t("Nunca", "Never"),
    },
    sortOf: {
      value: t("Su cifra", "Its figure"),
      change: t("Cuánto cambió", "How much it changed"),
    },
    silhouetteColor: v1.valueLabels["columns.*.accent"],
    "facts.*.says": {
      before: t("Cuánto era antes", "What it was before"),
      change: t("Cuánto cambió", "How much it changed"),
      left: t("Cuánto le falta a la meta", "How far it is from its goal"),
      rank: t("Su puesto entre las filas", "Its rank among the rows"),
      median: t("La mediana de las filas", "The median of the rows"),
      share: t("Su parte del total", "Its part of the total"),
      high: t("El más alto de la columna", "The highest of the column"),
      low: t("El más bajo de la columna", "The lowest of the column"),
      missing: t("Cuántas filas no tienen dato", "How many rows have no data"),
    },
    "columns.*.shows": {
      both: t("La cifra y su cambio", "The figure and its change"),
      value: t("Solo la cifra", "Only the figure"),
      change: t("Solo el cambio", "Only the change"),
    },
    "columns.*.changeAs": {
      auto: t("Automático", "Automatic"),
      percent: t("En porcentaje", "In percent"),
      difference: t("Como diferencia", "As a difference"),
    },
  },
  panel: {
    ...v8.panel,
    sections: [
      {
        label: t("Apariencia", "Appearance"),
        options: [
          "look",
          "rowSpace",
          "striped",
          "showHeader",
          "initials",
          "initialsOf",
          "silhouette",
          "silhouetteColor",
          "headerIcons",
          "abbreviate",
          "bars",
          "smooth",
        ],
      },
      {
        label: t("Filas", "Rows"),
        options: [
          "sortBy",
          "sortDirection",
          "sortOf",
          "rows",
          "pageSize",
          "height",
          "pinFirst",
          "phone",
          "expanded",
          "groupCount",
        ],
      },
      { label: t("Totales", "Totals"), options: ["showTotals", "totalsName", "totalsPlace"] },
      {
        label: t("Qué puede hacer quien mira", "What whoever looks can do"),
        options: ["touch", "search", "sortable", "columnFilters", "chooseColumns", "selectable"],
      },
      {
        label: t("Al señalar y al abrir", "On pointing and opening"),
        options: ["showCard", "facts"],
      },
      { label: t("Vistas", "Views"), options: ["views"] },
    ],
    ordered: [...v8.panel.ordered, "facts"],
    add: { ...v8.panel.add, facts: t("Agregar dato", "Add a fact") },
    labels: {
      ...v8.panel.labels,
      showCard: t("Mostrar el detalle al señalar", "Show details on pointing"),
      facts: t("Dato", "Fact"),
      "facts.*.name": t("Nombre", "Name"),
      initialsOf: t("Las iniciales son de", "The initials are of"),
      sortOf: t("Según", "By"),
      "columns.*.group": t("Grupo", "Group"),
      "columns.*.changeAs": t("El cambio se dice", "The change is said"),
    },
    empty: {
      ...v8.panel.empty,
      initialsOf: t("La primera columna", "The first column"),
      "facts.*.name": t("Automático", "Automatic"),
      "columns.*.group": t("Ninguno", "None"),
    },
    ofNumbers: {
      ...v8.panel.ofNumbers,
      "columns.*.shows": true,
      "columns.*.changeAs": true,
    },
    when: {
      ...v8.panel.when,
      touch: COMPACT,
      initials: COMPACT,
      initialsOf: [COMPACT, { option: "initials", is: true }],
      silhouette: COMPACT,
      silhouetteColor: [COMPACT, { option: "silhouette", is: true }],
      showCard: COMPACT,
      facts: [
        COMPACT,
        { option: "showCard", is: true, or: { option: "touch", is: ["auto", "open"] } },
      ],
      sortOf: [
        COMPACT,
        { option: "sortBy", is: null, not: true },
        { option: "showChange", is: true },
        // There is only a change to sort by while the figures are compared.
        { option: "sortBy", is: null, orCompared: true },
      ],
      headerIcons: [NOT_COMPACT, { option: "showHeader", is: true }],
      bars: NOT_COMPACT,
      phone: NOT_COMPACT,
      "columns.*.group": COMPACT,
      "columns.*.shows": [
        { option: "columns.*.display", is: WRITTEN },
        { option: "columns.*.display", is: "change", orCompared: true },
        { option: "showChange", is: true },
      ],
      "columns.*.changeAs": [...SAYS_A_CHANGE, SHOWS_IT],
      "columns.*.goodWhen": [...SAYS_A_CHANGE, SHOWS_IT],
      "columns.*.signed": [
        { option: "columns.*.display", is: "change", not: true },
        {
          option: "columns.*.shows",
          is: "change",
          not: true,
          or: { option: "columns.*.display", is: WRITTEN, not: true },
        },
      ],
      // In the compact look a progress is its figure, and its bar is that of all the rows together.
      "columns.*.accent": [
        { option: "columns.*.display", is: COLORED },
        { option: "columns.*.display", is: "progress", not: true, or: NOT_COMPACT },
      ],
      "columns.*.upTo": [{ option: "columns.*.display", is: "progress" }, NOT_COMPACT],
    },
  },
} satisfies WidgetVersion;

/** A table of before says what it was without saying: it keeps its look until somebody changes it. */
const asItLooked: WidgetUpgrade = (previous) => {
  const { search, ...options } = previous.options;
  return {
    ...previous,
    options: {
      look: "lines",
      abbreviate: "never",
      totalsPlace: "end",
      selectable: true,
      ...options,
      search: search === false ? "never" : "always",
    },
  };
};

/**
 * What is new is off or as it was. One that brought no totals showed none whatever it said, and one
 * that brought some of them left the other figures without theirs: now that the panel asks for all
 * of them, it says it (ADR 0399), and it keeps looking the same.
 */
const withItsTotals: WidgetUpgrade = (previous) => {
  const { options, data } = previous;
  const shown = data?.extra?.totals?.slots?.values;
  if (data === undefined || shown === undefined) {
    return { ...previous, options: { ...options, showTotals: false } };
  }
  const figures = new Set(
    [...(data.shape?.measures ?? []), ...(data.shape?.calculated ?? [])].map(({ name }) => name),
  );
  const columns = [...(Array.isArray(options.columns) ? options.columns : [])];
  const without = (data.slots?.columns ?? []).flatMap((name, at) =>
    typeof name === "string" && figures.has(name) && !shown.includes(name) ? [at] : [],
  );
  if (without.length === 0) return previous;
  for (const at of without) {
    while (columns.length <= at) columns.push({});
    columns[at] = { ...columns[at], total: false };
  }
  return { ...previous, options: { ...options, columns } };
};

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "table",
    version: 9,
    name: t("Tabla", "Table"),
    description: t(
      "Las filas de un resultado, con orden, totales, grupos, barras y variaciones.",
      "The rows of a result, with sorting, totals, groups, bars and changes.",
    ),
    icon: "table",
    category: "tables",
    exports: [],
  },
  versions: { 1: v1, 2: v2, 3: v3, 4: v4, 5: v5, 6: v6, 7: v7, 8: v8, 9: v9 },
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
    7: withItsTotals,
    8: asItLooked,
  },
  load,
};
