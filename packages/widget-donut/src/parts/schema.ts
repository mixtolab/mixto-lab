/**
 * What the definition of a widget of parts adds to its options, with its names and its panel. It
 * carries Zod, so only `index.ts` imports it, never the component: there it is read with
 * `readPartsOptions`.
 */
import type { LocalizedText, SlotDeclaration } from "@mixto/widgets";
import { ACCENTS, GOOD_WHEN, MAX_DECIMALS, MAX_WORD } from "@mixto/widgets-kit/choices";
import { CHANGE_OPTION_LABELS, CHANGE_OPTIONS } from "@mixto/widgets-kit/comparison-schema";
import { LOOKS, looksLabels, looksValueLabels } from "@mixto/widgets-kit/names-schema";
import {
  ABBREVIATE_VALUE_LABELS,
  ACCENT_VALUE_LABELS,
  FORMAT_VALUE_LABELS,
  GOOD_WHEN_VALUE_LABELS,
} from "@mixto/widgets-kit/option-labels";
import { FORM_FIELDS } from "@mixto/widgets-kit/series-schema";
import { z } from "zod";
import {
  CHANGES,
  COLUMNS,
  FACTS,
  HEIGHTS,
  MARKS,
  MAX_COLUMNS,
  MAX_FACTS,
  MAX_INNER,
  MAX_PARTS,
  MIN_PARTS,
  NEW_COLUMN,
  NEW_FACT,
  PARTS_DEFAULTS as OF,
  PAINTS,
} from "./options";
import { INNER_ORDERS, ORDERS } from "./reading";

const t = (es: string, en: string): LocalizedText => ({ es, en });
const word = z.string().max(MAX_WORD).default("");
const count = (min: number, max: number) =>
  z.number().int().min(min).max(max).nullable().default(null);

const NAMES_TYPES = ["text", "integer", "boolean", "date", "datetime"] as const;

/** What the parts are of, how much each one is and, if there is one, what is inside them. */
export const PARTS_SLOTS = {
  category: {
    label: t("Parte", "Part"),
    min: 1,
    max: 1,
    roles: ["dimension"],
    types: NAMES_TYPES,
    named: true,
  },
  within: {
    label: t("Dentro de cada parte", "Inside each part"),
    min: 0,
    max: 1,
    roles: ["dimension"],
    types: NAMES_TYPES,
  },
  value: {
    label: t("Valor", "Value"),
    min: 1,
    max: 1,
    roles: ["measure"],
    types: ["integer", "decimal", "float"],
  },
} as const satisfies Record<string, SlotDeclaration>;

/** What the whole is, and what each part is when something else cuts it too (ADR 0403). */
export const PARTS_WHOLES = { whole: {}, parts: { category: 1 } } as const;

export const PARTS_FIELDS = {
  nowName: word,
  comparedName: word,
  ...CHANGE_OPTIONS,
  goodWhen: z.enum(GOOD_WHEN).default(OF.goodWhen),
  changeDecimals: count(0, MAX_DECIMALS),
  showTotal: z.boolean().default(OF.showTotal),
  totalLabel: word,
  totalChange: z.enum(CHANGES).default(OF.totalChange),
  facts: z
    .array(
      z.strictObject({
        says: z.enum(FACTS).default(NEW_FACT),
        name: word,
        detail: z.boolean().default(true),
      }),
    )
    .max(MAX_FACTS)
    .default([...OF.facts]),
  showList: z.boolean().default(OF.showList),
  columns: z
    .array(z.strictObject({ says: z.enum(COLUMNS).default(NEW_COLUMN), name: word }))
    .max(MAX_COLUMNS)
    .default([...OF.columns]),
  rows: z.enum(HEIGHTS).default(OF.rows),
  order: z.enum(ORDERS).default(OF.order),
  maxParts: count(MIN_PARTS, MAX_PARTS),
  restName: word,
  goneName: word,
  mark: z.enum(MARKS).default(OF.mark),
  showWithin: z.boolean().default(OF.showWithin),
  withinName: word,
  withinOrder: z.enum(INNER_ORDERS).default(OF.withinOrder),
  withinRows: count(1, MAX_INNER),
  paint: z.enum(PAINTS).default(OF.paint),
  accent: z.enum(ACCENTS).default(OF.accent),
  names: LOOKS,
  showCard: z.boolean().default(OF.showCard),
  cardBefore: z.boolean().default(OF.cardBefore),
  cardChange: z.boolean().default(OF.cardChange),
  cardShare: z.boolean().default(OF.cardShare),
  cardPart: z.boolean().default(OF.cardPart),
  ...FORM_FIELDS,
} as const;

/** Each option as it is understood in the code of a page. */
export const PARTS_LABELS: Readonly<Record<string, LocalizedText>> = {
  nowName: t("Cómo se llama la cifra de ahora", "What the figure of now is called"),
  comparedName: t("Cómo se llama lo anterior", "What the previous one is called"),
  ...CHANGE_OPTION_LABELS,
  goodWhen: t("Qué es bueno", "What is good"),
  changeDecimals: t("Decimales del porcentaje de cambio", "Decimals of the percentage of change"),
  showTotal: t("Decir el total o el promedio", "Say the total or the average"),
  totalLabel: t(
    "Cómo se llama el total (vacío: «Total»)",
    "What the total is called (empty: “Total”)",
  ),
  totalChange: t("Cómo se dice el cambio del total", "How the change of the total is said"),
  facts: t("Lo que se dice arriba, en su orden", "What is said above, in its order"),
  "facts.*.says": t("Qué dice", "What it says"),
  "facts.*.name": t("Cómo se llama", "What it is called"),
  "facts.*.detail": t("Decir también cuánto", "Say how much too"),
  showList: t("Mostrar la tabla de partes", "Show the table of parts"),
  columns: t("Las columnas de la tabla, en su orden", "The columns of the table, in their order"),
  "columns.*.says": t("Qué dice", "What it says"),
  "columns.*.name": t("Cómo se llama", "What it is called"),
  rows: t("Alto de las filas", "Height of the rows"),
  order: t("Qué partes van primero", "Which parts go first"),
  maxParts: t("Partes a la vista (el resto se junta)", "Parts shown (the rest are gathered)"),
  restName: t("Cómo se llama lo que se junta", "What the gathered ones are called"),
  goneName: t(
    "Cómo se llama lo que había antes y ya no está",
    "What there was before and is not there now is called",
  ),
  mark: t("Qué va antes de cada nombre", "What goes before each name"),
  showWithin: t("Mostrar lo que hay dentro de cada parte", "Show what is inside each part"),
  withinName: t("Título de lo de adentro", "Title of what is inside"),
  withinOrder: t("Qué va primero de lo de adentro", "What goes first of what is inside"),
  withinRows: t("Cuántos se ven de lo de adentro", "How many of what is inside are seen"),
  paint: t("Colores de las partes", "Colors of the parts"),
  accent: t("Color", "Color"),
  ...looksLabels("names"),
  showCard: t("Detalle al señalar", "Details on pointing"),
  cardBefore: t("En el detalle, la cifra anterior", "In the details, the previous figure"),
  cardChange: t("En el detalle, cuánto cambió", "In the details, how much it changed"),
  cardShare: t(
    "En el detalle, su parte del total o cuánto se aleja del promedio",
    "In the details, its share of the total or how far it is from the average",
  ),
  cardPart: t(
    "En el detalle, cuánto puso en el cambio del total",
    "In the details, how much of the change of the total is its own",
  ),
  format: t("Formato del valor", "Value format"),
  decimals: t("Decimales (vacío: los de la columna)", "Decimals (empty: the column's)"),
  abbreviate: t("Abreviar el valor", "Abbreviate the value"),
};

export const PARTS_VALUE_LABELS = {
  goodWhen: GOOD_WHEN_VALUE_LABELS,
  totalChange: {
    percent: t("En porcentaje", "As a percentage"),
    amount: t("En cifra", "As a figure"),
    both: t("Los dos", "Both"),
    none: t("No se dice", "Not said"),
  },
  "facts.*.says": {
    up: t("La que más subió", "The one that rose the most"),
    down: t("La que más bajó", "The one that fell the most"),
    largest: t("La mayor", "The largest"),
    half: t("Las que hacen la mitad", "The ones that make half"),
    over: t("Las que están sobre el promedio", "The ones over the average"),
    under: t("Las que están bajo el promedio", "The ones under the average"),
  },
  "columns.*.says": {
    value: t("La cifra", "The figure"),
    before: t("La cifra anterior", "The previous figure"),
    share: t("Su parte del total", "Its share of the total"),
    change: t("El cambio en cifra", "The change as a figure"),
    percent: t("El cambio en porcentaje", "The change as a percentage"),
  },
  rows: { tight: t("Juntas", "Tight"), roomy: t("Amplias", "Roomy") },
  order: {
    largest: t("Las mayores", "The largest"),
    smallest: t("Las menores", "The smallest"),
    given: t("Como llegan", "As they come"),
    name: t("Por su nombre", "By name"),
    up: t("Las que más subieron", "The ones that rose the most"),
    down: t("Las que más bajaron", "The ones that fell the most"),
  },
  mark: {
    piece: t("La parte, como está dibujada", "The part, as it is drawn"),
    dot: t("Su color", "Its color"),
    none: t("Nada", "Nothing"),
  },
  withinOrder: {
    change: t("Lo que más cambió", "What changed the most"),
    value: t("Lo mayor", "The largest"),
  },
  paint: { one: t("Uno solo", "Only one"), many: t("Uno por parte", "One for each part") },
  accent: ACCENT_VALUE_LABELS,
  ...looksValueLabels("names"),
  format: FORMAT_VALUE_LABELS,
  abbreviate: ABBREVIATE_VALUE_LABELS,
} as const;

const LISTED = { option: "showList", is: true } as const;
const WITH_CARD = { option: "showCard", is: true } as const;
/** Without a table they are still said on pointing. */
const NAMED = { ...LISTED, or: WITH_CARD } as const;
const WITHIN = { option: "showWithin", is: true } as const;

/** What is asked when it is added comparing. */
export const PARTS_ASKS = { compare: ["goodWhen", "judgeOpenPeriod", "showPeriods"] } as const;

/** What is said of the whole: each widget puts it after its own shape. */
export const WHOLE_SECTION = {
  label: t("Total", "Total"),
  options: ["showTotal", "totalLabel"],
} as const;

/** What of its panel is the same for all of them: each widget puts its own sections before. */
export const PARTS_PANEL = {
  sections: [
    { label: t("Lo que se dice arriba", "What is said above"), options: ["facts"] },
    {
      label: t("Tabla", "Table"),
      options: [
        "showList",
        "columns",
        "nowName",
        "rows",
        "order",
        "maxParts",
        "restName",
        "goneName",
        "mark",
      ],
    },
    {
      label: t("Dentro de cada parte", "Inside each part"),
      options: ["showWithin", "withinName", "withinOrder", "withinRows"],
    },
    { label: t("Colores", "Colors"), options: ["paint", "accent", "names"] },
    { label: t("Al señalar", "On pointing"), options: ["showCard", "cardShare"] },
    { label: t("Números", "Numbers"), options: ["format", "decimals", "abbreviate"] },
  ],
  // With these go the ones that are asked on adding it (`PARTS_ASKS`).
  compared: [
    "comparedName",
    "changeDecimals",
    "totalChange",
    "cardBefore",
    "cardChange",
    "cardPart",
  ],
  ordered: ["facts", "columns"],
  add: {
    facts: t("Agregar cifra", "Add a figure"),
    columns: t("Agregar columna", "Add a column"),
    names: t("Agregar un nombre", "Add a name"),
  },
  empty: {
    nowName: t("Automático", "Automatic"),
    comparedName: t("Automático", "Automatic"),
    totalLabel: t("Total, promedio…", "Total, average…"),
    restName: t("Otras", "Others"),
    goneName: t("Ya no están", "No longer there"),
    withinName: t("Automático", "Automatic"),
    "facts.*.name": t("Automático", "Automatic"),
    "columns.*.name": t("Automático", "Automatic"),
    "names.*.icon": t("Sin ícono", "No icon"),
  },
  labels: {
    nowName: t("Nombre de la cifra", "Name of the figure"),
    comparedName: t("Nombre de lo anterior", "Name of the previous one"),
    goodWhen: t("Verde cuando", "Green when"),
    judgeOpenPeriod: t("También con el período en curso", "Also while the period is open"),
    changeDecimals: t("Decimales del porcentaje", "Decimals of the percentage"),
    showTotal: t("Decirlo", "Say it"),
    totalLabel: t("Nombre", "Name"),
    totalChange: t("Cambio del total", "Change of the total"),
    facts: t("Cifra", "Figure"),
    "facts.*.name": t("Nombre", "Name"),
    "facts.*.detail": t("Decir también cuánto", "Say how much too"),
    showList: t("Mostrar la tabla", "Show the table"),
    columns: t("Columna", "Column"),
    "columns.*.name": t("Nombre", "Name"),
    rows: t("Filas", "Rows"),
    order: t("Primero van", "First go"),
    maxParts: t("Partes a la vista", "Parts shown"),
    restName: t("Nombre del resto", "Name of the rest"),
    goneName: t("Nombre de las que ya no están", "Name of the ones that are gone"),
    mark: t("Antes de cada nombre", "Before each name"),
    showWithin: t("Mostrarlo", "Show it"),
    withinName: t("Título", "Title"),
    withinOrder: t("Primero va", "First goes"),
    withinRows: t("Cuántos", "How many"),
    paint: t("Colores", "Colors"),
    "names.*.value": t("Nombre, como viene", "Name, as it comes"),
    "names.*.icon": t("Ícono", "Icon"),
    showCard: t("Mostrar el detalle", "Show the details"),
    cardBefore: t("En el detalle, la anterior", "In the details, the previous one"),
    cardChange: t("En el detalle, el cambio", "In the details, the change"),
    cardShare: t("Su parte del total", "Its share of the total"),
    cardPart: t("En el detalle, cuánto puso", "In the details, its part of the change"),
    format: t("Formato", "Format"),
    decimals: t("Decimales", "Decimals"),
    abbreviate: t("Abreviar", "Abbreviate"),
  },
  when: {
    judgeOpenPeriod: { option: "goodWhen", is: ["up", "down"] },
    totalLabel: { option: "showTotal", is: true },
    totalChange: { option: "showTotal", is: true },
    columns: LISTED,
    nowName: NAMED,
    rows: LISTED,
    restName: NAMED,
    goneName: NAMED,
    mark: LISTED,
    showWithin: LISTED,
    withinName: [LISTED, WITHIN],
    withinOrder: [LISTED, WITHIN],
    withinRows: [LISTED, WITHIN],
    accent: { option: "paint", is: "one" },
    cardBefore: WITH_CARD,
    cardChange: WITH_CARD,
    cardShare: WITH_CARD,
    cardPart: WITH_CARD,
  },
} as const;
