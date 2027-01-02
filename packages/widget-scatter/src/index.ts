/**
 * The scatter (ADR 0193 and 0413): two measures per point. Since version 2 it says what is usual
 * among them and which ones go out of it, by their name and by how much, and what each group does.
 */
import type {
  LocalizedText,
  SlotDeclaration,
  WidgetDefinition,
  WidgetVersion,
} from "@mixto/widgets";
import { MAX_DECIMALS, MAX_WORD, SIDE_TONES } from "@mixto/widgets-kit/choices";
import { SELECT_EVENT, SELECT_EVENT_DECLARATION } from "@mixto/widgets-kit/control";
import {
  ABBREVIATE_VALUE_LABELS,
  FORMAT_VALUE_LABELS,
  SIDE_TONE_LABELS,
} from "@mixto/widgets-kit/option-labels";
import { FORM_FIELDS } from "@mixto/widgets-kit/series-schema";
import { z } from "zod";
import { load } from "./client";
import {
  BANDS,
  DEFAULT_OPTIONS,
  FACTS,
  FARS,
  GROUP_FIGURES,
  GROUP_ORDERS,
  GROUPS,
  LABELS,
  LINES,
  LISTS,
  MAX_FACTS,
  MAX_GROUPS,
  MAX_LABELS,
  MAX_LEAST,
  MAX_POINTS,
  MIN_GROUPS,
  MIN_LABELS,
  MIN_LEAST,
  MIN_POINTS,
  NEW_FACT,
  NEW_GROUP_FIGURE,
  NORMALS,
  QUADRANT_NAME_MAX,
  SCALES,
  SHAPES,
  SIZES,
  STARS,
  TINTS,
  WHOSE,
} from "./options";
import { fromVersion1 } from "./upgrade";

const t = (es: string, en: string): LocalizedText => ({ es, en });
const measure = (label: LocalizedText): SlotDeclaration => ({
  label,
  min: 1,
  max: 1,
  roles: ["measure"],
  types: ["integer", "decimal", "float"],
});
const dimension = (label: LocalizedText): SlotDeclaration => ({
  label,
  min: 0,
  max: 1,
  roles: ["dimension"],
  types: ["text", "integer", "boolean", "date", "datetime"],
});
const quadrantName = () => z.string().max(QUADRANT_NAME_MAX).nullable().default(null);
const decimals = () => z.number().int().min(0).max(MAX_DECIMALS).nullable().default(null);
const lineLabels = {
  average: t("En el promedio", "At the average"),
  median: t("En la mediana", "At the median"),
  value: t("En un valor escrito a mano", "At a value set by hand"),
  none: t("Sin línea", "No line"),
};
const scaleLabels = {
  even: t("De a la misma cantidad", "By the same amount"),
  times: t("De a la misma cantidad de veces", "By the same number of times"),
};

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
      x: measure(t("Eje horizontal", "Horizontal axis")),
      y: measure(t("Eje vertical", "Vertical axis")),
      label: dimension(t("Nombre de cada punto", "Name of each point")),
      group: dimension(t("Grupo (un color por cada uno)", "Group (one color each)")),
    },
    extra: {},
  },
  // The click on a point (ADR 0195 and 0205): only its row, without value (a point is two
  // measures).
  events: { [SELECT_EVENT]: SELECT_EVENT_DECLARATION },
  areas: null,
  options: z.strictObject({
    xLine: z.enum(LINES).default("average"),
    yLine: z.enum(LINES).default("average"),
    xValue: z.number().nullable().default(null),
    yValue: z.number().nullable().default(null),
    topRight: quadrantName(),
    topLeft: quadrantName(),
    bottomLeft: quadrantName(),
    bottomRight: quadrantName(),
    showCounts: z.boolean().default(true),
    showLegend: z.boolean().default(true),
    xDecimals: decimals(),
    yDecimals: decimals(),
    maxPoints: z.number().int().min(10).max(2000).default(500),
    maxGroups: z.number().int().min(2).max(12).default(6),
  }),
  optionLabels: {
    xLine: t("Línea que parte el eje horizontal", "Line that splits the horizontal axis"),
    yLine: t("Línea que parte el eje vertical", "Line that splits the vertical axis"),
    xValue: t("Valor de la línea horizontal, a mano", "Horizontal split value, by hand"),
    yValue: t("Valor de la línea vertical, a mano", "Vertical split value, by hand"),
    topRight: t("Nombre del cuadrante de arriba a la derecha", "Name of the top right quadrant"),
    topLeft: t("Nombre del cuadrante de arriba a la izquierda", "Name of the top left quadrant"),
    bottomLeft: t(
      "Nombre del cuadrante de abajo a la izquierda",
      "Name of the bottom left quadrant",
    ),
    bottomRight: t(
      "Nombre del cuadrante de abajo a la derecha",
      "Name of the bottom right quadrant",
    ),
    showCounts: t("Contar los puntos de cada cuadrante", "Count the points in each quadrant"),
    showLegend: t("Mostrar la lista de grupos", "Show the list of groups"),
    xDecimals: t(
      "Decimales del eje horizontal (vacío: los de la columna)",
      "Horizontal axis decimals (empty: the column's)",
    ),
    yDecimals: t(
      "Decimales del eje vertical (vacío: los de la columna)",
      "Vertical axis decimals (empty: the column's)",
    ),
    maxPoints: t("Puntos a la vista", "Points shown"),
    maxGroups: t("Grupos a la vista (el resto se junta)", "Groups shown (the rest are merged)"),
  },
  valueLabels: { xLine: lineLabels, yLine: lineLabels },
  // Configured on screen (ADR 0362).
  panel: {
    sections: [
      {
        label: t("Cuadrantes", "Quadrants"),
        options: [
          "xLine",
          "xValue",
          "yLine",
          "yValue",
          "topRight",
          "topLeft",
          "bottomLeft",
          "bottomRight",
          "showCounts",
        ],
      },
      {
        label: t("Apariencia", "Appearance"),
        options: ["showLegend", "maxPoints", "maxGroups"],
      },
      { label: t("Números", "Numbers"), options: ["xDecimals", "yDecimals"] },
    ],
    labels: {
      xLine: t("Corte del eje horizontal", "Horizontal axis split"),
      yLine: t("Corte del eje vertical", "Vertical axis split"),
      xValue: t("Valor del corte horizontal", "Horizontal split value"),
      yValue: t("Valor del corte vertical", "Vertical split value"),
      topRight: t("Nombre arriba a la derecha", "Top right name"),
      topLeft: t("Nombre arriba a la izquierda", "Top left name"),
      bottomLeft: t("Nombre abajo a la izquierda", "Bottom left name"),
      bottomRight: t("Nombre abajo a la derecha", "Bottom right name"),
      showCounts: t("Puntos por cuadrante", "Points per quadrant"),
      showLegend: t("Lista de grupos", "List of groups"),
      xDecimals: t("Decimales horizontales", "Horizontal decimals"),
      yDecimals: t("Decimales verticales", "Vertical decimals"),
    },
    // A value is only read when its axis is split by hand, and a quadrant needs both splits.
    when: {
      xValue: { option: "xLine", is: "value" },
      yValue: { option: "yLine", is: "value" },
      ...Object.fromEntries(
        ["topRight", "topLeft", "bottomLeft", "bottomRight", "showCounts"].map((option) => [
          option,
          ["xLine", "yLine"].map((axis) => ({
            option: axis,
            is: ["average", "median", "value"],
          })),
        ]),
      ),
    },
    empty: Object.fromEntries(
      ["topRight", "topLeft", "bottomLeft", "bottomRight"].map((option) => [
        option,
        t("Sin nombre", "No name"),
      ]),
    ),
  },
} satisfies WidgetVersion;

const usual = DEFAULT_OPTIONS;
const word = () => z.string().max(MAX_WORD).default("");
const yes = (name: BooleanOption) => z.boolean().default(usual[name]);
type BooleanOption = {
  [Key in keyof typeof DEFAULT_OPTIONS]: (typeof DEFAULT_OPTIONS)[Key] extends boolean
    ? Key
    : never;
}[keyof typeof DEFAULT_OPTIONS];

const CORNERS = ["topRight", "topLeft", "bottomLeft", "bottomRight"] as const;
const FOLLOW = { option: "normal", is: "follow" } as const;
const SAID = { option: "normal", is: ["follow", "center"] } as const;
const SPLIT = { option: "normal", is: "corners" } as const;
/** A part of the drawing needs both lines. */
const PARTS = [
  SPLIT,
  ...["xLine", "yLine"].map((option) => ({ option, is: ["average", "median", "value"] })),
];
const STARRED = [...PARTS, { option: "star", is: CORNERS }];
/** There is something that goes out: of what is usual, or those in the part that matters. */
const WITH_LOUD = [
  { option: "normal", is: "none", not: true },
  ...STARRED.slice(1).map((condition) => ({ ...condition, or: SAID })),
] as const;
const LISTED = { option: "list", is: ["beside", "under"] } as const;
const GROUPED = { option: "groups", is: ["table", "row"] } as const;
const TABLE = { option: "groups", is: "table" } as const;
const WITH_CARD = { option: "showCard", is: true } as const;

/**
 * Version 2 (ADR 0413). What is usual is worked out by the widget from the points it has: nothing
 * else has to be asked for.
 */
const v2: WidgetVersion = {
  ...v1,
  size: {
    phone: { min: { w: 12, h: 3 }, recommended: { w: 12, h: 6 } },
    tablet: { min: { w: 4, h: 3 }, recommended: { w: 12, h: 6 } },
    desktop: { min: { w: 4, h: 3 }, recommended: { w: 12, h: 6 } },
  },
  options: z.strictObject({
    normal: z.enum(NORMALS).default(usual.normal),
    shape: z.enum(SHAPES).default(usual.shape),
    whose: z.enum(WHOSE).default(usual.whose),
    band: z.enum(BANDS).default(usual.band),
    least: z.number().int().min(MIN_LEAST).max(MAX_LEAST).default(usual.least),
    showLine: yes("showLine"),
    normalColor: z.enum(SIDE_TONES).default(usual.normalColor),
    xLine: z.enum(LINES).default(usual.xLine),
    yLine: z.enum(LINES).default(usual.yLine),
    xValue: z.number().nullable().default(null),
    yValue: z.number().nullable().default(null),
    topRight: quadrantName(),
    topLeft: quadrantName(),
    bottomLeft: quadrantName(),
    bottomRight: quadrantName(),
    showCounts: yes("showCounts"),
    star: z.enum(STARS).default(usual.star),
    starColor: z.enum(SIDE_TONES).default(usual.starColor),
    labels: z.enum(LABELS).default(usual.labels),
    maxLabels: z.number().int().min(MIN_LABELS).max(MAX_LABELS).default(usual.maxLabels),
    showStems: yes("showStems"),
    overColor: z.enum(SIDE_TONES).default(usual.overColor),
    underColor: z.enum(SIDE_TONES).default(usual.underColor),
    facts: z
      .array(
        z.strictObject({
          says: z.enum(FACTS).default(NEW_FACT),
          name: word(),
          detail: z.boolean().default(true),
        }),
      )
      .max(MAX_FACTS)
      .default([...usual.facts]),
    list: z.enum(LISTS).default(usual.list),
    showBoth: yes("showBoth"),
    showRanks: yes("showRanks"),
    showSearch: yes("showSearch"),
    pointsName: word(),
    size: z.enum(SIZES).default(usual.size),
    maxPoints: z.number().int().min(MIN_POINTS).max(MAX_POINTS).default(usual.maxPoints),
    tint: z.enum(TINTS).default(usual.tint),
    groups: z.enum(GROUPS).default(usual.groups),
    groupFigures: z
      .array(
        z.strictObject({ says: z.enum(GROUP_FIGURES).default(NEW_GROUP_FIGURE), name: word() }),
      )
      .max(GROUP_FIGURES.length)
      .default([...usual.groupFigures]),
    groupOrder: z.enum(GROUP_ORDERS).default(usual.groupOrder),
    showAll: yes("showAll"),
    maxGroups: z.number().int().min(MIN_GROUPS).max(MAX_GROUPS).default(usual.maxGroups),
    xName: word(),
    yName: word(),
    xScale: z.enum(SCALES).default(usual.xScale),
    yScale: z.enum(SCALES).default(usual.yScale),
    far: z.enum(FARS).default(usual.far),
    showGrid: yes("showGrid"),
    xFormat: FORM_FIELDS.format,
    xDecimals: FORM_FIELDS.decimals,
    xAbbreviate: FORM_FIELDS.abbreviate,
    yFormat: FORM_FIELDS.format,
    yDecimals: FORM_FIELDS.decimals,
    yAbbreviate: FORM_FIELDS.abbreviate,
    showCard: yes("showCard"),
    showUsual: yes("showUsual"),
    showPlace: yes("showPlace"),
    showExpected: yes("showExpected"),
  }),
  optionLabels: {
    normal: t("Qué es lo normal", "What is usual"),
    shape: t("Cómo va lo esperado", "How what is expected goes"),
    whose: t("De quién es lo normal", "Whose the usual is"),
    band: t("Cuánto entra en lo normal", "How much is still usual"),
    least: t("Desde cuántos puntos se marca lo normal", "From how many points the usual is marked"),
    showLine: t("Dibujar la línea de lo esperado", "Draw the line of what is expected"),
    normalColor: t("Color de lo normal", "Color of what is usual"),
    xLine: v1.optionLabels.xLine,
    yLine: v1.optionLabels.yLine,
    xValue: v1.optionLabels.xValue,
    yValue: v1.optionLabels.yValue,
    topRight: v1.optionLabels.topRight,
    topLeft: v1.optionLabels.topLeft,
    bottomLeft: v1.optionLabels.bottomLeft,
    bottomRight: v1.optionLabels.bottomRight,
    showCounts: v1.optionLabels.showCounts,
    star: t("Cuadrante que importa", "Quadrant that matters"),
    starColor: t("Color de los del cuadrante que importa", "Color of those in that quadrant"),
    labels: t("Qué se escribe junto a los puntos", "What is written beside the points"),
    maxLabels: t("Cuántos nombres como máximo", "How many names at most"),
    showStems: t("Unir cada punto con lo esperado", "Join each point to what was expected"),
    overColor: t("Color de los que están sobre lo normal", "Color of those over the usual"),
    underColor: t("Color de los que están bajo lo normal", "Color of those under the usual"),
    facts: t("Las cifras de arriba, en su orden", "The figures above, in their order"),
    "facts.*.says": t("Qué dice", "What it says"),
    "facts.*.name": t("Cómo se llama", "What it is called"),
    "facts.*.detail": t("Decir de cuántos o por cuánto", "Say out of how many or by how much"),
    list: t("Dónde va la lista", "Where the list goes"),
    showBoth: t("En la lista, las dos medidas", "In the list, both measures"),
    showRanks: t("En la lista, el puesto en cada medida", "In the list, the place in each measure"),
    showSearch: t("Buscar por nombre", "Search by name"),
    pointsName: t(
      "Cómo se llaman los puntos (vacío: puntos)",
      "What the points are called (empty: points)",
    ),
    size: t("Tamaño de los puntos", "Size of the points"),
    maxPoints: v1.optionLabels.maxPoints,
    tint: t("Un color por grupo", "A color for each group"),
    groups: t("Cómo se muestran los grupos", "How the groups are shown"),
    groupFigures: t(
      "Las columnas de los grupos, en su orden",
      "The columns of the groups, in their order",
    ),
    "groupFigures.*.says": t("Qué dice", "What it says"),
    "groupFigures.*.name": t("Cómo se llama", "What it is called"),
    groupOrder: t("Qué grupos van primero", "Which groups go first"),
    showAll: t("Una fila con todos", "A row with all of them"),
    maxGroups: v1.optionLabels.maxGroups,
    xName: t("Nombre de la medida horizontal", "Name of the horizontal measure"),
    yName: t("Nombre de la medida vertical", "Name of the vertical measure"),
    xScale: t("Cómo avanza el eje horizontal", "How the horizontal axis goes"),
    yScale: t("Cómo avanza el eje vertical", "How the vertical axis goes"),
    far: t("Dónde van los muy lejanos", "Where the very far ones go"),
    showGrid: t("Mostrar las líneas de fondo", "Show the lines behind"),
    xFormat: t("Formato de la medida horizontal", "Format of the horizontal measure"),
    xDecimals: t(
      "Decimales de la medida horizontal (vacío: los de la columna)",
      "Decimals of the horizontal measure (empty: the column's)",
    ),
    xAbbreviate: t("Abreviar la medida horizontal", "Abbreviate the horizontal measure"),
    yFormat: t("Formato de la medida vertical", "Format of the vertical measure"),
    yDecimals: t(
      "Decimales de la medida vertical (vacío: los de la columna)",
      "Decimals of the vertical measure (empty: the column's)",
    ),
    yAbbreviate: t("Abreviar la medida vertical", "Abbreviate the vertical measure"),
    showCard: t("Detalle al señalar", "Details on pointing"),
    showUsual: t(
      "En el detalle, la mediana de cada medida",
      "In the details, the median of each measure",
    ),
    showPlace: t("En el detalle, su puesto", "In the details, its place"),
    showExpected: t("En el detalle, cuánto se esperaba", "In the details, how much was expected"),
  },
  valueLabels: {
    normal: {
      follow: t(
        "Lo que una medida hace esperar de la otra",
        "What one measure makes expect of the other",
      ),
      center: t("Donde está la mayoría", "Where most of them are"),
      corners: t("Cuatro cuadrantes", "Four quadrants"),
      none: t("No se marca", "Not marked"),
    },
    shape: {
      auto: t("La que mejor los sigue", "Whichever follows them best"),
      line: t("Recta", "Straight"),
      curve: t("Curva", "Curved"),
    },
    whose: {
      all: t("Uno para todos", "One for all"),
      group: t("Cada grupo, el suyo", "Each group, its own"),
    },
    band: {
      narrow: t("Poco", "Little"),
      medium: t("Lo habitual", "As usual"),
      wide: t("Mucho", "A lot"),
    },
    xLine: lineLabels,
    yLine: lineLabels,
    star: {
      none: t("Ninguno", "None"),
      topRight: t("Arriba a la derecha", "Top right"),
      topLeft: t("Arriba a la izquierda", "Top left"),
      bottomLeft: t("Abajo a la izquierda", "Bottom left"),
      bottomRight: t("Abajo a la derecha", "Bottom right"),
    },
    labels: {
      both: t("Nombre y cifra", "Name and figure"),
      name: t("Solo el nombre", "Only the name"),
      none: t("Nada", "Nothing"),
    },
    normalColor: SIDE_TONE_LABELS,
    starColor: SIDE_TONE_LABELS,
    overColor: SIDE_TONE_LABELS,
    underColor: SIDE_TONE_LABELS,
    "facts.*.says": {
      out: t("Cuántos se salen de lo normal", "How many are out of the usual"),
      most: t("El que más se sale", "The one farthest out"),
      together: t("Si las dos medidas van juntas", "Whether the two measures go together"),
      slope: t("Cuánto cambia una con la otra", "How much one changes with the other"),
      typical: t("La mediana de las dos", "The median of both"),
      count: t("Cuántos puntos hay", "How many points there are"),
    },
    list: {
      beside: t("Al lado", "Beside"),
      under: t("Debajo", "Under"),
      none: t("Sin lista", "No list"),
    },
    size: {
      small: t("Pequeños", "Small"),
      medium: t("Medianos", "Medium"),
      large: t("Grandes", "Large"),
    },
    tint: {
      auto: t("Con pocos grupos", "With few groups"),
      always: t("Siempre", "Always"),
      never: t("Nunca", "Never"),
    },
    groups: {
      table: t("Tabla con sus cifras", "Table with their figures"),
      row: t("Solo sus nombres", "Only their names"),
      none: t("No se muestran", "Not shown"),
    },
    "groupFigures.*.says": {
      count: t("Cuántos puntos tiene", "How many points it has"),
      strip: t("Dónde cae cada uno", "Where each one falls"),
      out: t("Cuántos se salen", "How many are out"),
      x: t("Mediana de la horizontal", "Median of the horizontal"),
      y: t("Mediana de la vertical", "Median of the vertical"),
      gap: t("Mediana de la diferencia", "Median of the difference"),
    },
    groupOrder: {
      out: t("Con más que se salen", "With more that are out"),
      count: t("Con más puntos", "With more points"),
      given: t("Como llegan", "As they come"),
    },
    xScale: scaleLabels,
    yScale: scaleLabels,
    far: {
      edge: t("En el borde, con su cifra", "At the edge, with their figure"),
      stretch: t("En su lugar", "In their place"),
    },
    xFormat: FORMAT_VALUE_LABELS,
    yFormat: FORMAT_VALUE_LABELS,
    xAbbreviate: ABBREVIATE_VALUE_LABELS,
    yAbbreviate: ABBREVIATE_VALUE_LABELS,
  },
  panel: {
    sections: [
      {
        label: t("Lo normal", "What is usual"),
        options: [
          "normal",
          "shape",
          "whose",
          "band",
          "least",
          "showLine",
          "xLine",
          "xValue",
          "yLine",
          "yValue",
          ...CORNERS,
          "showCounts",
          "star",
          "normalColor",
        ],
      },
      {
        label: t("Lo que se sale", "What goes out"),
        options: ["labels", "maxLabels", "showStems", "overColor", "underColor", "starColor"],
      },
      { label: t("Cifras de arriba", "Figures above"), options: ["facts"] },
      {
        label: t("Lista", "List"),
        options: ["list", "showBoth", "showRanks", "showSearch"],
      },
      {
        label: t("Grupos", "Groups"),
        options: ["groups", "groupFigures", "groupOrder", "showAll", "tint", "maxGroups"],
      },
      { label: t("Puntos", "Points"), options: ["pointsName", "size", "maxPoints"] },
      {
        label: t("Ejes", "Axes"),
        options: ["xName", "xScale", "yName", "yScale", "far", "showGrid"],
      },
      {
        label: t("Números", "Numbers"),
        options: ["xFormat", "xDecimals", "xAbbreviate", "yFormat", "yDecimals", "yAbbreviate"],
      },
      {
        label: t("Al señalar", "On pointing"),
        options: ["showCard", "showUsual", "showPlace", "showExpected"],
      },
    ],
    ordered: ["facts", "groupFigures"],
    add: {
      facts: t("Agregar cifra", "Add a figure"),
      groupFigures: t("Agregar columna", "Add a column"),
    },
    empty: {
      "facts.*.name": t("Automático", "Automatic"),
      "groupFigures.*.name": t("Automático", "Automatic"),
      pointsName: t("Puntos", "Points"),
      xName: t("El de la columna", "The column's"),
      yName: t("El de la columna", "The column's"),
      ...Object.fromEntries(CORNERS.map((option) => [option, t("Sin nombre", "No name")])),
    },
    labels: {
      normal: t("Lo normal es", "The usual is"),
      shape: t("Forma", "Shape"),
      whose: t("Lo normal de", "The usual of"),
      band: t("Cuánto entra", "How much fits in"),
      least: t("Desde cuántos puntos", "From how many points"),
      showLine: t("Línea de lo esperado", "Line of what is expected"),
      normalColor: t("Color", "Color"),
      xLine: t("Corte del eje horizontal", "Horizontal axis split"),
      yLine: t("Corte del eje vertical", "Vertical axis split"),
      xValue: t("Valor del corte horizontal", "Horizontal split value"),
      yValue: t("Valor del corte vertical", "Vertical split value"),
      topRight: t("Nombre arriba a la derecha", "Top right name"),
      topLeft: t("Nombre arriba a la izquierda", "Top left name"),
      bottomLeft: t("Nombre abajo a la izquierda", "Bottom left name"),
      bottomRight: t("Nombre abajo a la derecha", "Bottom right name"),
      showCounts: t("Puntos por cuadrante", "Points per quadrant"),
      star: t("El que importa", "The one that matters"),
      starColor: t("Color", "Color"),
      labels: t("Junto al punto", "Beside the point"),
      maxLabels: t("Nombres como máximo", "Names at most"),
      showStems: t("Unirlos con lo esperado", "Join them to what was expected"),
      overColor: t("Color de los de arriba", "Color of those over"),
      underColor: t("Color de los de abajo", "Color of those under"),
      facts: t("Cifra de arriba", "Figure above"),
      "facts.*.name": t("Nombre", "Name"),
      "facts.*.detail": t("Decir de cuántos o por cuánto", "Say out of how many or by how much"),
      list: t("Lugar", "Place"),
      showBoth: t("Las dos medidas", "Both measures"),
      showRanks: t("Puesto en cada una", "Place in each one"),
      showSearch: t("Buscar por nombre", "Search by name"),
      pointsName: t("Cómo se llaman", "What they are called"),
      size: t("Tamaño", "Size"),
      maxPoints: t("Puntos a la vista", "Points shown"),
      tint: t("Un color por grupo", "A color for each group"),
      groups: t("Mostrarlos como", "Show them as"),
      groupFigures: t("Columna", "Column"),
      "groupFigures.*.name": t("Nombre", "Name"),
      groupOrder: t("Van primero", "First go"),
      showAll: t("Fila con todos", "Row with all"),
      maxGroups: t("Grupos a la vista", "Groups shown"),
      xName: t("Nombre horizontal", "Horizontal name"),
      yName: t("Nombre vertical", "Vertical name"),
      xScale: t("El horizontal avanza", "The horizontal one goes"),
      yScale: t("El vertical avanza", "The vertical one goes"),
      far: t("Los muy lejanos", "The very far ones"),
      showGrid: t("Líneas de fondo", "Lines behind"),
      xFormat: t("Formato horizontal", "Horizontal format"),
      xDecimals: t("Decimales horizontales", "Horizontal decimals"),
      xAbbreviate: t("Abreviar la horizontal", "Abbreviate the horizontal"),
      yFormat: t("Formato vertical", "Vertical format"),
      yDecimals: t("Decimales verticales", "Vertical decimals"),
      yAbbreviate: t("Abreviar la vertical", "Abbreviate the vertical"),
      showCard: t("Mostrar el detalle", "Show the details"),
      showUsual: t("Mediana de cada medida", "Median of each measure"),
      showPlace: t("Su puesto", "Its place"),
      showExpected: t("Cuánto se esperaba", "How much was expected"),
    },
    when: {
      shape: FOLLOW,
      whose: SAID,
      band: SAID,
      least: SAID,
      showLine: FOLLOW,
      xLine: SPLIT,
      yLine: SPLIT,
      xValue: [SPLIT, { option: "xLine", is: "value" }],
      yValue: [SPLIT, { option: "yLine", is: "value" }],
      ...Object.fromEntries([...CORNERS, "showCounts", "star"].map((option) => [option, PARTS])),
      starColor: STARRED,
      maxLabels: [{ option: "labels", is: ["both", "name"] }, ...WITH_LOUD],
      showStems: FOLLOW,
      overColor: SAID,
      underColor: SAID,
      showBoth: LISTED,
      showRanks: [LISTED, { option: "showBoth", is: true }],
      groupFigures: TABLE,
      groupOrder: GROUPED,
      showAll: TABLE,
      showUsual: WITH_CARD,
      showPlace: WITH_CARD,
      showExpected: [WITH_CARD, FOLLOW],
    },
  },
};

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "scatter",
    version: 2,
    name: t("Dispersión", "Scatter"),
    description: t(
      "Un punto por cada elemento según dos medidas: qué es lo normal entre ellos y cuáles se salen, con su nombre y su cifra.",
      "One point per item by two measures: what is usual among them and which ones go out of it, with their name and figure.",
    ),
    icon: "chart-scatter",
    category: "relation",
    exports: [],
  },
  versions: { 1: v1, 2: v2 },
  upgrades: {
    1: (previous) => ({ ...previous, options: fromVersion1(previous.options) }),
  },
  load,
};
