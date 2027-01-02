/**
 * The page document, version 9 (ADR 0151, 0246, 0274, 0312, 0325, 0330 and 0332). Version 2 lets a
 * widget ask for the measures of a data model; 3, compute a formula; 4, compare up to the same point;
 * 5, say the unit of the points compared; 6, group a date by a level; and 7 lets a control say which
 * column it filters. Earlier ones are converted without changing anything. A page is a JSON document
 * and is the only source of truth: the viewer draws it as is, the F3 builder edits it and the F5 agent
 * writes it.
 *
 * Parts: header (title, description, icon, settings), datasets (local alias → dataset id), models
 * (local alias → model id), variables, and widgets (each one with its layout per breakpoint, its data
 * binding, its options, its visibility and its interactions).
 *
 * What it cannot contain: code or SQL. No field is run or interpreted as code: objects are strict,
 * the operations on data are a closed list and references are names. That is the guarantee.
 * `scanForCode` only warns about texts shaped like SQL, script or markup: it is a heuristic, and a
 * heuristic does not decide which page is valid (ADR 0151, «Changes from the review»).
 *
 * The schemas are plain (rule of `documents.contract.ts`): what cannot be said without functions
 * (repeated names, references, the grid) is checked by `checkPage`.
 *
 * `validatePage` puts it all together and answers with the path and reason of each problem
 * (`documents-problems.ts`).
 */
import { z } from "zod";
import {
  DATASET_COLUMN_LABEL_MAX_LENGTH,
  DATASET_COLUMN_NAME_MAX_LENGTH,
  DATE_PRESETS,
  PAGE_RANGE_PRESETS,
  RANGE_PRESETS,
} from "./datasets";
import { defineDocument } from "./documents";
import {
  checkDocumentStructure,
  type DocumentProblem,
  finishProblems,
  jsonPointer,
  jsonTypeName,
  MAX_DOCUMENT_PROBLEMS,
  type ProblemParam,
  type StructureProblemReason,
} from "./documents-problems";
import { formulaNodeSchema } from "./formula/node-schema";
import {
  FORMULA_MAX_DEPTH,
  FORMULA_MAX_NODES,
  type FormulaNode,
  fitsFormulaLimits,
} from "./formula/nodes";
import { formulaFormatSchema } from "./measure-format";

// ── Limits ─────────────────────────────────────────────────────────────────────────────

/** Columns of the grid, at every breakpoint. */
export const PAGE_GRID_COLUMNS = 12;
export const PAGE_BREAKPOINTS = ["phone", "tablet", "desktop"] as const;
export type PageBreakpoint = (typeof PAGE_BREAKPOINTS)[number];
export const PAGE_MAX_WIDGETS = 200;
export const PAGE_MAX_VARIABLES = 50;
export const PAGE_MAX_DATASETS = 50;
export const PAGE_MAX_MODELS = 20;
/** Sets of a model that go together on a widget. */
export const PAGE_MODEL_MAX_SETS = 5;
/** Measures a page declares by itself. The rest are of its models. */
export const PAGE_MAX_MEASURES = 100;
/** Maximum size of the document, in bytes of its JSON in UTF-8. */
export const PAGE_MAX_BYTES = 1_048_576;
/**
 * Maximum depth of the document, outside its formulas. No valid page reaches half of it. A formula has
 * its own cap (`FORMULA_MAX_DEPTH`): a sum of forty parts already nests eighty.
 */
export const PAGE_MAX_DEPTH = 32;
/** Each piece of a formula is two levels of JSON: itself and the list of its parts. */
const FORMULA_MAX_LEVELS = 2 * FORMULA_MAX_DEPTH;
/** The deepest a document can get, with the formula of an additional shape. */
export const PAGE_MAX_LEVELS = PAGE_MAX_DEPTH + FORMULA_MAX_LEVELS;
/**
 * Nesting levels inside `options` (objects and lists; `options` itself is the first). A declarative
 * chart with layers or a table with conditional formatting get to nine or ten. Both the schema (one
 * level per definition, in `$defs`) and `scanDocument` (`too_deep`, once per cause) say it.
 */
export const PAGE_OPTIONS_MAX_DEPTH = 16;
export const PAGE_OPTION_TEXT_MAX = 20_000;
/** Elements of a list inside `options`. */
export const PAGE_OPTION_LIST_MAX = 500;
const MAX_PARAMS = 50;
/** Slots of a result: those of `slots`, in the main shape and in each additional one. */
export const PAGE_MAX_SLOTS = 20;
const MAX_INTERACTIONS = 20;
/** Additional shapes of the same dataset in a widget (`data.extra`). */
/** Additional shapes (`data.extra`) of a widget. */
export const PAGE_MAX_EXTRA_RESULTS = 10;
/** Candidates of a field variable. */
const MAX_FIELD_CHOICES = 50;
/** Elements of the default value of a list variable: like a filter's list. */
const MAX_LIST_DEFAULT = 100;
const MAX_OPTION_KEYS = 100;
const MAX_ROW = 999;
const MAX_HEIGHT = 100;

// ── Names ──────────────────────────────────────────────────────────────────────────────

/**
 * A local name: dataset alias, variable, parameter, slot, widget identifier, measure, area of a
 * container, event, comparison rule. The same as a dataset's parameters, so that a variable and a
 * parameter are written the same.
 */
export const PAGE_NAME_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;
export const nameSchema = z.string().regex(PAGE_NAME_PATTERN);
/** Widget type: the identifier of its manifest (task 4), for example `kpi-card`. */
export const WIDGET_TYPE_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
/** Key of a widget option: its type's options schema names it. */
const OPTION_KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/;
const ICON_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const uuidSchema = z.string().regex(UUID_PATTERN);
/** A result column or a measure: the name comes from the source, it can be any. */
const fieldSchema = z.string().min(1).max(DATASET_COLUMN_NAME_MAX_LENGTH);
/** One-line text. That it does not bring control characters is checked by `checkPage`. */
const lineText = (max: number) => z.string().min(1).max(max);
const dateText = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

// ── Variables ──────────────────────────────────────────────────────────────────────────

export const PAGE_VARIABLE_TYPES = [
  "date_range",
  "date",
  "text",
  "number",
  "boolean",
  "choice",
  "list",
  "comparison",
  "granularity",
  "field",
] as const;
export type PageVariableType = (typeof PAGE_VARIABLE_TYPES)[number];

export const GRANULARITIES = ["hour", "day", "week", "month", "quarter", "year"] as const;
/** The levels a date is grouped by (ADR 0332). There is no cutting by hour, as in a model. */
export const PERIOD_LEVELS = ["day", "week", "month", "quarter", "year"] as const;
export type PeriodLevel = (typeof PERIOD_LEVELS)[number];
export const SHIFT_UNITS = ["day", "week", "month", "year"] as const;

export const dateDefaultSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("fixed"), value: dateText }),
  z.strictObject({ kind: z.literal("relative"), preset: z.enum(DATE_PRESETS) }),
]);

/** The same as the default range of a dataset parameter: `days` only with `last_days`. */
const rangeOf = <const Presets extends readonly string[]>(presets: Presets) =>
  z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("fixed"), from: dateText, to: dateText }),
    z.strictObject({
      kind: z.literal("relative"),
      preset: z.enum(presets),
      days: z.number().int().min(1).max(3660).nullable(),
      previous: z.boolean(),
    }),
  ]);
/** Up to version 8 of a page, and up to 1 of what is remembered of it. */
export const rangeDefaultV8Schema = rangeOf(RANGE_PRESETS);
/** Today's: a range may also end today (ADR 0469). */
export const rangeDefaultSchema = rangeOf(PAGE_RANGE_PRESETS);

/** What a period is compared against. `rule` names a saved rule of the workspace. */
const periodComparisons = [
  z.strictObject({ kind: z.literal("previous_period") }),
  z.strictObject({ kind: z.literal("previous_year") }),
  z.strictObject({
    kind: z.literal("shift"),
    amount: z.number().int().min(1).max(1000),
    unit: z.enum(SHIFT_UNITS),
  }),
  z.strictObject({ kind: z.literal("rule"), name: nameSchema }),
] as const;
export const comparisonSchema = z.discriminatedUnion("kind", [...periodComparisons]);
/**
 * How far back a widget also looks, before the period chosen (ADR 0457). Without `unit`, in the periods
 * its date is cut by: changing a chart from months to weeks leaves it with as many weeks.
 */
export const lookBackSchema = z.strictObject({
  amount: z.number().int().min(1).max(1000),
  unit: z.enum(PERIOD_LEVELS).optional(),
});
export type LookBack = z.output<typeof lookBackSchema>;
/** What comparing adds to a figure: what it was worth in the other period, and how much it changed. */
export const COMPARED_PARTS = ["comparison", "difference", "change"] as const;
export type ComparedPart = (typeof COMPARED_PARTS)[number];

const variableCommon = {
  /** Label for the person; without it, the control uses the name. */
  label: lineText(80).optional(),
  /** Remember the last value per person (per-user preference). */
  remember: z.boolean().optional(),
};
const choiceValue = z.string().min(1).max(200);

/**
 * A field that a variable of type `field` (the metric selector) can take. The list is closed and is
 * in the document: the variable's value arrives through the web address and does not go through
 * this check, so whoever resolves it (tasks 6 and 8) rejects a value that is not here and uses the
 * default.
 */
const fieldChoiceSchema = z.strictObject({
  field: fieldSchema,
  /** Label for the person; without it, the control uses that of the field. */
  label: lineText(80).optional(),
});

/**
 * What a `choice` variable offers, written on the page (ADR 0432). Without it, what can be chosen comes from
 * the data of its control. Like that of a field, the list is closed: another value is not taken.
 */
const offeredChoiceSchema = z.strictObject({
  value: choiceValue,
  /** What whoever looks reads; without it, the value. */
  label: lineText(80).optional(),
});

const rangeVariableV8Schema = z.strictObject({
  ...variableCommon,
  type: z.literal("date_range"),
  default: rangeDefaultV8Schema.nullable(),
});
const variablesBeforeChoice = [
  z.strictObject({
    ...variableCommon,
    type: z.literal("date"),
    default: dateDefaultSchema.nullable(),
  }),
  z.strictObject({
    ...variableCommon,
    type: z.literal("text"),
    default: z.string().max(1000).nullable(),
  }),
  z.strictObject({
    ...variableCommon,
    type: z.literal("number"),
    default: z.number().min(-1e15).max(1e15).nullable(),
  }),
  z.strictObject({
    ...variableCommon,
    type: z.literal("boolean"),
    default: z.boolean().nullable(),
  }),
] as const;
const choiceVariableSchema = z.strictObject({
  ...variableCommon,
  type: z.literal("choice"),
  default: choiceValue.nullable(),
});
const variablesAfterChoice = [
  z.strictObject({
    ...variableCommon,
    type: z.literal("list"),
    itemType: z.enum(["text", "number"]),
    // A single list: with two branches, the error of one element fell on another. That each element
    // fits `itemType` is checked by `checkVariable`, with the element's path.
    default: z
      .array(z.union([choiceValue, z.number()]))
      .max(MAX_LIST_DEFAULT)
      .nullable(),
  }),
  z.strictObject({
    ...variableCommon,
    type: z.literal("comparison"),
    default: comparisonSchema.nullable(),
  }),
  z.strictObject({
    ...variableCommon,
    type: z.literal("granularity"),
    default: z.enum(GRANULARITIES).nullable(),
  }),
  /**
   * Which field of the shape takes a place: the metric selector. It always has a value, because a
   * widget without a field cannot be drawn; the default value is one of the candidates.
   */
  z.strictObject({
    ...variableCommon,
    type: z.literal("field"),
    choices: z.array(fieldChoiceSchema).min(1).max(MAX_FIELD_CHOICES),
    default: fieldSchema,
  }),
] as const;
const pageVariableV8Schema = z.discriminatedUnion("type", [
  rangeVariableV8Schema,
  ...variablesBeforeChoice,
  choiceVariableSchema,
  ...variablesAfterChoice,
]);
/** Today's shape. From 9 on, a `choice` variable can say what it offers, and a range may end today. */
export const pageVariableSchema = z.discriminatedUnion("type", [
  rangeVariableV8Schema.extend({ default: rangeDefaultSchema.nullable() }),
  ...variablesBeforeChoice,
  choiceVariableSchema.extend({
    choices: z.array(offeredChoiceSchema).min(1).max(MAX_FIELD_CHOICES).optional(),
  }),
  ...variablesAfterChoice,
]);
export type PageVariable = z.output<typeof pageVariableSchema>;

// ── Values: a literal or a variable ────────────────────────────────────────────────────

const literalSchema = z.union([z.string().max(1000), z.number(), z.boolean(), z.null()]);
const variableValue = z.strictObject({ kind: z.literal("variable"), name: nameSchema });
const fixedValue = z.strictObject({
  kind: z.literal("value"),
  value: z.union([literalSchema, z.array(literalSchema).max(100)]),
});
/** A value that goes into a dataset parameter. */
const valueSchema = z.discriminatedUnion("kind", [variableValue, fixedValue]);
/**
 * A field of the chosen point: the row of the widget's main result that the person clicked on.
 * `set_variable.from` and `open_page.pass` use it. Which events bring a point is said by the type
 * (task 4).
 */
const pointValue = z.strictObject({ kind: z.literal("point"), field: fieldSchema });
/**
 * A value that passes to another page: a variable, a fixed value or a field of the chosen point.
 */
const passValueSchema = z.discriminatedUnion("kind", [variableValue, fixedValue, pointValue]);

// ── Data binding ───────────────────────────────────────────────────────────────────────

/**
 * Aggregations over a column. `count` counts the non-null values of that column, and
 * `count_distinct` the distinct ones. Counting rows, without a column, is `count_rows`.
 */
export const FIELD_AGGREGATIONS = ["sum", "avg", "count", "count_distinct", "min", "max"] as const;
export const AGGREGATIONS = [...FIELD_AGGREGATIONS, "count_rows"] as const;

const variableRefSchema = variableValue;
/**
 * An output field of the shape, or a variable of type `field` that says which (the metric
 * selector). It works in `slots` and in `sort`, which read the output of the shape. It does not
 * work in the input columns (`groupBy`, `measures[].field`, `filters[].field`): there it would
 * change what is grouped or filtered, and that is the breakdown change of the third batch.
 */
const outputFieldSchema = z.union([fieldSchema, variableRefSchema]);
/** A single value of a filter. No null: that is what `is_null` and `not_null` are for. */
const scalarSchema = z.union([z.string().max(1000), z.number(), z.boolean()]);
const filterValue = <T extends z.ZodType>(value: T) =>
  z.discriminatedUnion("kind", [
    variableRefSchema,
    z.strictObject({ kind: z.literal("value"), value }),
  ]);

/** A variable with nothing chosen: null, the empty text or the empty list. */
export function isEmptyChoice(value: unknown): boolean {
  return value === null || value === "" || (Array.isArray(value) && value.length === 0);
}

/**
 * What a filter compares against, or `null` if it is not applied. It is the one place that says it,
 * for every path that reads a filter of a page.
 *
 * A written value is compared as it is, the empty text too. Only a variable with nothing chosen (or
 * that was not given) leaves the filter out. Null is never a value: `is_null` and `not_null` ask for
 * it, and take no value.
 */
export function filterOperand(
  value: { kind: "variable"; name: string } | { kind: "value"; value: unknown },
  variables: Readonly<Record<string, unknown>>,
): { readonly value: unknown } | null {
  if (value.kind === "value") return { value: value.value };
  const chosen = Object.hasOwn(variables, value.name) ? variables[value.name] : null;
  return chosen === undefined || isEmptyChoice(chosen) ? null : { value: chosen };
}

export const FILTER_SCALAR_OPS = ["eq", "ne", "gt", "gte", "lt", "lte"] as const;
export const FILTER_LIST_OPS = ["in", "not_in"] as const;
/** Those that ask for a `[from, to]` pair. */
export const FILTER_RANGE_OPS = ["between"] as const;
/** Those that do not ask for a value. */
export const FILTER_NULL_OPS = ["is_null", "not_null"] as const;
/** All the operations of a filter: the four classes above. */
export const FILTER_OPS = [
  ...FILTER_SCALAR_OPS,
  ...FILTER_LIST_OPS,
  ...FILTER_RANGE_OPS,
  ...FILTER_NULL_OPS,
] as const;

/**
 * Each operation asks for its value: the comparison ones, a single one; `in` and `not_in`, a list;
 * and `between`, a `[from, to]` pair. With a variable, its type has to fit
 * (`FILTER_VARIABLE_TYPES`). If the variable is null (nothing chosen), the filter is not applied.
 */
const filterSchema = z.discriminatedUnion("op", [
  z.strictObject({
    field: fieldSchema,
    op: z.literal([...FILTER_SCALAR_OPS]),
    value: filterValue(scalarSchema),
  }),
  z.strictObject({
    field: fieldSchema,
    op: z.literal([...FILTER_LIST_OPS]),
    value: filterValue(z.array(scalarSchema).min(1).max(100)),
  }),
  z.strictObject({
    field: fieldSchema,
    op: z.literal([...FILTER_RANGE_OPS]),
    value: filterValue(z.array(scalarSchema).min(2).max(2)),
  }),
  z.strictObject({ field: fieldSchema, op: z.literal([...FILTER_NULL_OPS]) }),
]);

/** Which variable types serve as the value of each filter class. */
export const FILTER_VARIABLE_TYPES = {
  scalar: ["text", "number", "boolean", "choice", "date", "granularity"],
  list: ["list"],
  between: ["date_range", "list"],
} as const satisfies Record<string, readonly PageVariableType[]>;

/** The variables that say which set of a model is looked at: their choices are sets. */
export const SET_VARIABLE_TYPES: readonly PageVariableType[] = ["choice"];

/** The variables that a formula can name, the single-value ones, and what type that value is. */
export const FORMULA_VARIABLE_TYPES = {
  text: "text",
  choice: "text",
  granularity: "text",
  number: "decimal",
  boolean: "boolean",
  date: "date",
} as const satisfies Partial<Record<PageVariableType, string>>;

const measureSchema = z.discriminatedUnion("agg", [
  z.strictObject({ name: nameSchema, agg: z.literal([...FIELD_AGGREGATIONS]), field: fieldSchema }),
  /** How many rows there are in each group (or in the whole result, without `groupBy`). */
  z.strictObject({ name: nameSchema, agg: z.literal("count_rows") }),
]);

/** Calculated fields of a shape. */
const MAX_CALCULATED = 50;
/** What the schema sees in place of a formula that went over the caps. */
const EMPTY_FORMULA: FormulaNode = { kind: "value", type: "boolean", value: false };

/** The fixed calculations between fields. */
const simpleCalculations = [
  z.strictObject({
    name: nameSchema,
    op: z.literal("ratio"),
    numerator: fieldSchema,
    denominator: fieldSchema,
  }),
  z.strictObject({ name: nameSchema, op: z.literal("share"), field: fieldSchema }),
  z.strictObject({ name: nameSchema, op: z.literal("cumulative"), field: fieldSchema }),
] as const;
const calculatedV1Schema = z.discriminatedUnion("op", [...simpleCalculations]);
const calculatedSchema = z.discriminatedUnion("op", [
  ...simpleCalculations,
  /**
   * A formula (ADR 0274): its structure, never its text (ADR 0228). It names columns of the dataset,
   * and measures and calculated fields of this same shape.
   */
  z.strictObject({
    name: nameSchema,
    op: z.literal("formula"),
    formula: formulaNodeSchema,
    /**
     * Whether whoever looks at the widget sees the formula. Without this, they see it. It is not a
     * permission.
     */
    showFormula: z.boolean().optional(),
  }),
]);

type CalculatedOp = z.infer<typeof calculatedSchema>["op"];
/**
 * The operations of a calculated field, in a list. It is tied to the schema by the types: an
 * operation of the schema that is missing here (or one from here that the schema does not have)
 * does not compile. Each one has its own object in the schema so that the engine tells its fields
 * apart.
 */
export const CALCULATED_OPS = [
  "ratio",
  "share",
  "cumulative",
  "formula",
] as const satisfies readonly CalculatedOp[];
type MissingCalculatedOp = Exclude<CalculatedOp, (typeof CALCULATED_OPS)[number]>;
const everyCalculatedOp: [MissingCalculatedOp] extends [never] ? true : MissingCalculatedOp = true;
void everyCalculatedOp;

/** A date column grouped by the period of `level` it falls in (ADR 0332). */
const leveledFieldSchema = z.strictObject({ field: fieldSchema, level: z.enum(PERIOD_LEVELS) });
/** A column to group by: as it is, or, from page version 6 on, a date by one of its levels. */
const groupEntrySchema = z.union([fieldSchema, leveledFieldSchema]);
export type GroupEntry = z.output<typeof groupEntrySchema>;
export const groupField = (entry: GroupEntry): string =>
  typeof entry === "string" ? entry : entry.field;
export const groupLevel = (entry: GroupEntry): PeriodLevel | null =>
  typeof entry === "string" ? null : entry.level;

/** The shape: what is done with the cached result before giving it to the widget (task 6). */
const shapeWith = <T extends z.ZodType, G extends z.ZodType>(calculated: T, grouped: G) =>
  z.strictObject({
    filters: z.array(filterSchema).max(50).optional(),
    groupBy: z.array(grouped).min(1).max(10).optional(),
    measures: z.array(measureSchema).min(1).max(50).optional(),
    calculated: z.array(calculated).min(1).max(MAX_CALCULATED).optional(),
    sort: z
      .array(z.strictObject({ field: outputFieldSchema, direction: z.enum(["asc", "desc"]) }))
      .min(1)
      .max(10)
      .optional(),
    /** The first N; with `rest`, the others are joined into one row. */
    limit: z
      .strictObject({ count: z.number().int().min(1).max(100_000), rest: z.boolean() })
      .optional(),
  });
const shapeV1Schema = shapeWith(calculatedV1Schema, fieldSchema);
const shapeV3Schema = shapeWith(calculatedSchema, fieldSchema);
const shapeSchema = shapeWith(calculatedSchema, groupEntrySchema);

const compareV1Schema = z.strictObject({
  against: z.discriminatedUnion("kind", [
    ...periodComparisons,
    /** Another measure of the same result: a goal, a budget. */
    z.strictObject({ kind: z.literal("measure"), field: fieldSchema }),
    /** Whatever a variable of type `comparison` (the comparison toggle) says. */
    z.strictObject({ kind: z.literal("variable"), name: nameSchema }),
  ]),
  /** The date range parameter that is shifted, if the dataset has more than one. */
  rangeParam: nameSchema.optional(),
});
const compareV4Schema = compareV1Schema.extend({
  /**
   * How far the other period goes while the current one has not ended (ADR 0312). Without it, whole:
   * twelve days of March against all of February. `same_point`: up to the day that corresponds to
   * today, twelve days of each.
   */
  until: z.literal("same_point").optional(),
});

export type ComparisonUnit = (typeof GRANULARITIES)[number];
const compareSchema = compareV4Schema.extend({
  /** Unit of the returned points, independent of the shift in `against` (ADR 0330). */
  unit: z.enum(GRANULARITIES).optional(),
});

/** Which fields go to each slot of the widget. The slots are declared by its type (task 4). */
/** Fields of a slot: always at least one. */
export const PAGE_SLOT_MAX_FIELDS = 50;
const slotsSchema = z.record(
  nameSchema,
  z.array(outputFieldSchema).min(1).max(PAGE_SLOT_MAX_FIELDS),
);

/**
 * Another shape of the same dataset, with the same parameters: the total of a card with a
 * sparkline, or the totals row of a table when the measure does not add up (an average, a distinct
 * count, a ratio). It is complete and inherits nothing from the main one: a totals row repeats its
 * filters. Which names each type accepts, and with which slots, is said by its manifest (task 4).
 */
const extraResultWith = <T extends z.ZodType, C extends z.ZodType>(shape: T, compare: C) =>
  z.strictObject({
    shape,
    slots: slotsSchema,
    compare: compare.optional(),
  });

const dataWith = <T extends z.ZodType, C extends z.ZodType>(shape: T, compare: C) =>
  z.strictObject({
    /** Alias declared in `datasets`. */
    dataset: nameSchema,
    params: z.record(nameSchema, valueSchema),
    shape: shape.optional(),
    slots: slotsSchema,
    compare: compare.optional(),
    /** Name → another shape of the same dataset. It is computed over the same cached result. */
    extra: z.record(nameSchema, extraResultWith(shape, compare)).optional(),
  });

/**
 * A widget's binding to the measures of a data model (ADR 0246): the question of ADR 0225 written
 * the way a page writes it. Filters name dimensions and can take their value from a variable; if the
 * variable has nothing chosen, the filter is not applied. The result brings one column for each
 * dimension of `by` and for each measure, with those names.
 */
const modelDataSchema = z.strictObject({
  /** Alias declared in `models`. */
  model: nameSchema,
  measures: z.array(nameSchema).min(1).max(50),
  by: z
    .array(z.strictObject({ dimension: nameSchema, level: nameSchema.optional() }))
    .min(1)
    .max(10)
    .optional(),
  filters: z.array(filterSchema).min(1).max(50).optional(),
  /** Relationships and other dates that are used instead of the default one. */
  relations: z.array(nameSchema).min(1).max(50).optional(),
  /** In which currency it is to be seen. Without it, each measure goes in its own. */
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
  sort: z
    .array(z.strictObject({ field: nameSchema, direction: z.enum(["asc", "desc"]) }))
    .min(1)
    .max(10)
    .optional(),
  /** The first N; with `rest`, the others are computed together in one row. */
  limit: z
    .strictObject({ count: z.number().int().min(1).max(100_000), rest: z.boolean() })
    .optional(),
  slots: z.record(nameSchema, z.array(nameSchema).min(1).max(PAGE_SLOT_MAX_FIELDS)),
});

/**
 * A name of a model or, starting with `_`, that of a column the widget brings (ADR 0368). A model
 * never has one like that, so what it declares later cannot take its place.
 */
const MODEL_NAME_PATTERN = /^_?[a-z][a-z0-9_]{0,39}$/;
export const modelNameSchema = z.string().regex(MODEL_NAME_PATTERN);
export const OWN_NAME_PATTERN = /^_[a-z][a-z0-9_]{0,39}$/;

/** How a snapshot is put together over time. */
export const MODEL_OVER_TIME = ["last", "first", "average"] as const;

/** What the person calls it here; without it, it is called like its column or its table. */
const ownLabel = z.string().min(1).max(120).optional();
/** Mandatory on a snapshot table, and only there. */
const ownOverTime = z.enum(MODEL_OVER_TIME).optional();

/**
 * Something of a table of the model that the model does not declare, and what it is used for: to
 * separate by it, to calculate a figure, or to count how many rows there are.
 */
export const ownColumnSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("dimension"),
    label: ownLabel,
    table: nameSchema,
    column: fieldSchema,
    /**
     * It is a date: it can be cut by level, and one with its time has to say it. Whether that time is
     * the one of the business or a moment is said by the model or, without it, by its values.
     */
    date: z.literal(true).optional(),
  }),
  z.strictObject({
    kind: z.literal("measure"),
    label: ownLabel,
    table: nameSchema,
    column: fieldSchema,
    agg: z.enum(FIELD_AGGREGATIONS),
    overTime: ownOverTime,
  }),
  z.strictObject({
    kind: z.literal("rows"),
    label: ownLabel,
    table: nameSchema,
    overTime: ownOverTime,
  }),
]);
export type OwnColumn = z.output<typeof ownColumnSchema>;
const ownNameSchema = z.string().regex(OWN_NAME_PATTERN);
export const ownColumnsSchema = z.record(ownNameSchema, ownColumnSchema);

/** What a measure by formula says, whoever declares it. */
const formulaMeasure = {
  label: z.string().min(1).max(DATASET_COLUMN_LABEL_MAX_LENGTH),
  /** What it is, for whoever chooses it and for an agent. */
  description: z.string().min(1).max(1000).optional(),
  /**
   * Its structure, never its text (ADR 0228), with the names of the model: `[tabla].[columna]` and
   * `[medida]`. One that starts with `_` is another measure of the page.
   */
  formula: formulaNodeSchema,
  /** Without it, the figure is shown according to its type. */
  format: formulaFormatSchema.optional(),
  /** Mandatory if the formula summarizes a snapshot table, and only then. */
  overTime: ownOverTime,
};

/**
 * A measure of the page over one of its models (ADR 0390). It is written once and every widget of the
 * page that names it calculates the same: a copy in each one would drift.
 */
export const pageMeasureSchema = z.strictObject({ model: nameSchema, ...formulaMeasure });
export type PageMeasure = z.output<typeof pageMeasureSchema>;

/**
 * What a question brings besides what its model declares: the columns of the widget and the measures
 * of the page it uses. Only a question has the last ones: a widget names them.
 */
const questionFormulaSchema = z.strictObject({ kind: z.literal("formula"), ...formulaMeasure });
export const questionColumnSchema = z.discriminatedUnion("kind", [
  ...ownColumnSchema.options,
  questionFormulaSchema,
]);
export type QuestionColumn = z.output<typeof questionColumnSchema>;
export const questionColumnsSchema = z.record(ownNameSchema, questionColumnSchema);
/** Measures of a page as a question brings them, to leave them in its model. */
export const questionFormulasSchema = z.record(ownNameSchema, questionFormulaSchema);
export type QuestionFormulas = z.output<typeof questionFormulasSchema>;

const modelDataV8Schema = modelDataSchema.extend({
  /** The columns of its own, by the name `measures`, `by`, `filters`, `sort` and `slots` use. */
  columns: ownColumnsSchema.optional(),
  measures: z.array(modelNameSchema).min(1).max(50),
  by: z
    .array(z.strictObject({ dimension: modelNameSchema, level: nameSchema.optional() }))
    .min(1)
    .max(10)
    .optional(),
  sort: z
    .array(z.strictObject({ field: modelNameSchema, direction: z.enum(["asc", "desc"]) }))
    .min(1)
    .max(10)
    .optional(),
  slots: z.record(nameSchema, z.array(modelNameSchema).min(1).max(PAGE_SLOT_MAX_FIELDS)),
});

/**
 * What the figures of a model are compared with (ADR 0431): another period, as in a dataset, or another
 * of its measures. The period that moves is that of the date of the model, so it needs no parameter.
 */
const modelCompareSchema = z.strictObject({
  against: z.discriminatedUnion("kind", [
    ...periodComparisons,
    /** Another of the measures the widget asks for: a goal, a budget. */
    z.strictObject({ kind: z.literal("measure"), field: modelNameSchema }),
    variableRefSchema,
  ]),
  /** How far the other period goes while the current one has not ended (ADR 0312). */
  until: z.literal("same_point").optional(),
});
export type PageModelCompare = z.output<typeof modelCompareSchema>;

/**
 * The periods the sets of a widget are looked at in (ADR 0467). `during`: the days a control of the page
 * says; without it, those of the widget. `against`: the other ones, as its comparison says them;
 * without it, those it is compared with.
 */
const setsPeriodSchema = z.strictObject({
  during: variableRefSchema.optional(),
  against: z.discriminatedUnion("kind", [...periodComparisons, variableRefSchema]).optional(),
  until: z.literal("same_point").optional(),
});

const modelDataV9Schema = modelDataV8Schema.extend({
  compare: modelCompareSchema.optional(),
  before: lookBackSchema.optional(),
  /**
   * Only with the rows of those sets of the model (ADR 0430). A variable says which one, so a control can
   * turn it on and off: with nothing chosen it is not applied.
   */
  sets: z.array(filterValue(nameSchema)).min(1).max(PAGE_MODEL_MAX_SETS).optional(),
  /**
   * In which periods its sets are looked at, those its measures bring included. Without it, in its own
   * and in the one it is compared with, if it is.
   */
  setsPeriod: setsPeriodSchema.optional(),
  /**
   * What goes in each slot. A variable of type `field` says which of its measures (ADR 0438): all the
   * ones it can choose are in `measures`, and only the chosen one is asked for.
   */
  slots: z.record(
    nameSchema,
    z
      .array(z.union([modelNameSchema, variableRefSchema]))
      .min(1)
      .max(PAGE_SLOT_MAX_FIELDS),
  ),
  /** `part`: by what the measure was worth in the other period, or by how much it changed. */
  sort: z
    .array(
      z.strictObject({
        field: z.union([modelNameSchema, variableRefSchema]),
        direction: z.enum(["asc", "desc"]),
        part: z.enum(COMPARED_PARTS).optional(),
      }),
    )
    .min(1)
    .max(10)
    .optional(),
});
export type PageModelData = z.output<typeof modelDataV9Schema>;
/** What goes in a slot of a widget over a model: a name of its question, or the variable that says it. */
export type PageModelField = PageModelData["slots"][string][number];

// ── Layout ─────────────────────────────────────────────────────────────────────────────

const boxSchema = z.strictObject({
  x: z
    .number()
    .int()
    .min(0)
    .max(PAGE_GRID_COLUMNS - 1),
  y: z.number().int().min(0).max(MAX_ROW),
  w: z.number().int().min(1).max(PAGE_GRID_COLUMNS),
  h: z.number().int().min(1).max(MAX_HEIGHT),
});

const layoutSchema = z.strictObject({
  /** Inside which container widget (section, tabs, panel) and in which of its areas. */
  parent: z.strictObject({ widget: nameSchema, area: nameSchema }).optional(),
  phone: boxSchema,
  tablet: boxSchema,
  desktop: boxSchema,
});

// ── Visibility and interaction ─────────────────────────────────────────────────────────

const conditionSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal(["variable_in", "variable_not_in"]),
    name: nameSchema,
    values: z.array(literalSchema).min(1).max(100),
  }),
  z.strictObject({ kind: z.literal(["variable_set", "variable_empty"]), name: nameSchema }),
  /** The person is in one of these groups. */
  z.strictObject({ kind: z.literal("group"), groups: z.array(uuidSchema).min(1).max(50) }),
]);

const interactionSchema = z.discriminatedUnion("action", [
  /** Writes a variable: a control on change, or a cross-selection. */
  z.strictObject({
    on: nameSchema,
    action: z.literal("set_variable"),
    variable: nameSchema,
    /** A field of the chosen point (cross-selection); without it, the control's value. */
    from: pointValue.optional(),
  }),
  z.strictObject({
    on: nameSchema,
    action: z.literal("clear_variables"),
    variables: z.array(nameSchema).min(1).max(PAGE_MAX_VARIABLES),
  }),
  /** Navigation with context: opens another page passing it variables. */
  z.strictObject({
    on: nameSchema,
    action: z.literal("open_page"),
    page: uuidSchema,
    pass: z.record(nameSchema, passValueSchema),
  }),
]);

// ── Options: plain, bounded JSON ───────────────────────────────────────────────────────

/**
 * The value of an option: plain JSON, with at most `levels` levels of objects and lists. Each level
 * is a named definition, so the frozen copy grows with the levels and not with their power (written
 * inline, each level repeated the one below twice). It is built only once: two schemas with the
 * same name in one same tree would break the frozen copy.
 *
 * Lists and objects go first: a valid value passes in the first branch that fits. With the loose
 * value first, each list created four problems before fitting: a 1 MiB document with 16-level
 * chains took 2.3 s, and now the whole validation takes about 0.36 s (ADR 0151, «Cost, measured»).
 * The same schema, rule by rule, is checked first by `optionProblems`, which is cheap: Zod only
 * sees the options that already passed.
 */
function boundedJson(levels: number): z.ZodType {
  const leaves = [z.string().max(PAGE_OPTION_TEXT_MAX), z.number(), z.boolean(), z.null()] as const;
  let value: z.ZodType = z.union(leaves).meta({ id: "pageOptionLevel0" });
  for (let level = 1; level <= levels; level += 1) {
    value = z
      .union([
        z.array(value).max(PAGE_OPTION_LIST_MAX),
        z.record(z.string().regex(OPTION_KEY_PATTERN), value),
        ...leaves,
      ])
      .meta({ id: `pageOptionLevel${level}` });
  }
  return value;
}
const optionValueSchema = boundedJson(PAGE_OPTIONS_MAX_DEPTH - 1);

// ── Widget and page ────────────────────────────────────────────────────────────────────

const pageWidgetV1Schema = z.strictObject({
  id: nameSchema,
  /** Type and version of the type: the widget registry resolves them (task 4). */
  type: z.string().regex(WIDGET_TYPE_PATTERN),
  typeVersion: z.number().int().min(1).max(1000),
  title: lineText(200).optional(),
  layout: layoutSchema,
  data: dataWith(shapeV1Schema, compareV1Schema).optional(),
  /** The type's options schema validates them (task 4). Here only plain JSON is required. */
  options: z.record(z.string().regex(OPTION_KEY_PATTERN), optionValueSchema),
  /** It is shown only if all of them hold. */
  visibleWhen: z.array(conditionSchema).min(1).max(10).optional(),
  interactions: z.array(interactionSchema).min(1).max(MAX_INTERACTIONS).optional(),
});
const pageWidgetV2Schema = pageWidgetV1Schema.extend({
  /** The data comes from a model instead of a dataset: a widget uses `data` or this, not both. */
  modelData: modelDataSchema.optional(),
});
const pageWidgetV3Schema = pageWidgetV2Schema.extend({
  /** From 3 on, a calculated field can be a formula. */
  data: dataWith(shapeV3Schema, compareV1Schema).optional(),
});
const pageWidgetV4Schema = pageWidgetV3Schema.extend({
  /** From 4 on, a comparison says how far the other period goes. */
  data: dataWith(shapeV3Schema, compareV4Schema).optional(),
});
const pageWidgetV5Schema = pageWidgetV4Schema.extend({
  /** From 5 on, a comparison says the unit of its points. */
  data: dataWith(shapeV3Schema, compareSchema).optional(),
});
const pageWidgetV6Schema = pageWidgetV5Schema.extend({
  /** From 6 on, a date can be grouped by a level. */
  data: dataWith(shapeSchema, compareSchema).optional(),
});
const pageWidgetV7Schema = pageWidgetV6Schema.extend({
  /**
   * From 7 on, a control says which column of which dataset it filters (ADR 0325). It filters
   * nothing by itself: the rules are in the widgets (`shape.filters`, `modelData.filters`). It is
   * what the editor reads to write those rules in the widgets added afterwards.
   */
  filtersBy: z.strictObject({ dataset: nameSchema, column: fieldSchema }).optional(),
});
const pageWidgetV8Schema = pageWidgetV7Schema.extend({
  /** From 8 on, a widget over a model can use a column the model does not declare. */
  modelData: modelDataV8Schema.optional(),
});
export const pageWidgetSchema = pageWidgetV8Schema.extend({
  /** From 9 on, it is compared, it looks at the sets of its model and is ordered by what changed. */
  modelData: modelDataV9Schema.optional(),
});
export type PageWidget = z.output<typeof pageWidgetSchema>;

export const pageV1Schema = z.strictObject({
  title: lineText(200),
  description: z.string().min(1).max(2000).optional(),
  icon: z.string().regex(ICON_PATTERN).optional(),
  settings: z
    .strictObject({
      /** Automatic refresh, in seconds. */
      refreshSeconds: z.number().int().min(60).max(86_400).optional(),
      /** Maximum width: a size from the theme, never a fixed measurement. */
      maxWidth: z.enum(["narrow", "medium", "wide", "full"]).optional(),
    })
    .optional(),
  /** Local alias → dataset. Widgets name the alias; importing changes only this list. */
  datasets: z.record(nameSchema, z.strictObject({ id: uuidSchema })),
  variables: z.record(nameSchema, pageVariableV8Schema),
  widgets: z.array(pageWidgetV1Schema).max(PAGE_MAX_WIDGETS),
});
export const pageV2Schema = pageV1Schema.extend({
  /** Local alias → published data model, like `datasets`. Without any, empty. */
  models: z.record(nameSchema, z.strictObject({ id: uuidSchema })),
  widgets: z.array(pageWidgetV2Schema).max(PAGE_MAX_WIDGETS),
});
export const pageV3Schema = pageV2Schema.extend({
  widgets: z.array(pageWidgetV3Schema).max(PAGE_MAX_WIDGETS),
});
export const pageV4Schema = pageV3Schema.extend({
  widgets: z.array(pageWidgetV4Schema).max(PAGE_MAX_WIDGETS),
});
export const pageV5Schema = pageV4Schema.extend({
  widgets: z.array(pageWidgetV5Schema).max(PAGE_MAX_WIDGETS),
});
export const pageV6Schema = pageV5Schema.extend({
  widgets: z.array(pageWidgetV6Schema).max(PAGE_MAX_WIDGETS),
});
export const pageV7Schema = pageV6Schema.extend({
  widgets: z.array(pageWidgetV7Schema).max(PAGE_MAX_WIDGETS),
});
export const pageV8Schema = pageV7Schema.extend({
  /** The measures of the page, by the name its widgets use. Without any, empty. */
  measures: z.record(ownNameSchema, pageMeasureSchema),
  widgets: z.array(pageWidgetV8Schema).max(PAGE_MAX_WIDGETS),
});
export const pageV9Schema = pageV8Schema.extend({
  variables: z.record(nameSchema, pageVariableSchema),
  widgets: z.array(pageWidgetSchema).max(PAGE_MAX_WIDGETS),
});
export type Page = z.output<typeof pageV9Schema>;

/** A single granularity control passed to the dataset already declares the grouping unit.
 * Plain text parameters (even one whose value happens to be "week") do not. */
export function granularityVariable(
  params: NonNullable<PageWidget["data"]>["params"],
  variables: Page["variables"],
): string | undefined {
  const names = new Set(
    Object.values(params).flatMap((param) =>
      param.kind === "variable" && variables[param.name]?.type === "granularity"
        ? [param.name]
        : [],
    ),
  );
  return names.size === 1 ? [...names][0] : undefined;
}

export const pageDocument = defineDocument({
  kind: "page",
  versions: {
    1: pageV1Schema,
    2: pageV2Schema,
    3: pageV3Schema,
    4: pageV4Schema,
    5: pageV5Schema,
    6: pageV6Schema,
    7: pageV7Schema,
    8: pageV8Schema,
    9: pageV9Schema,
  },
  current: pageV9Schema,
  // A version 1 page names no models. The rest of what is new in 2 is optional. 3 only adds one
  // class of calculated field and 4 one optional key: what was saved before is valid as is, and it
  // keeps comparing against the whole period.
  upgrades: {
    1: (previous) => ({ ...(previous as z.output<typeof pageV1Schema>), models: {} }),
    2: (previous) => previous,
    3: (previous) => previous,
    // No saved data can tell a weekly series from sparse daily observations.
    4: (previous) => previous,
    // 6 only adds one way of writing a grouping column: a plain name keeps grouping by it whole.
    5: (previous) => previous,
    // 7 only adds what a control says it filters: no rule or control saved before changes.
    6: (previous) => previous,
    // 8 only adds what a widget and a page bring to a model: what names the model keeps its names.
    7: (previous) => ({ ...(previous as z.output<typeof pageV7Schema>), measures: {} }),
    // 9 only adds what a widget can ask of a model: one that asks for none of it keeps its figures.
    8: (previous) => previous,
  },
});

// ── Reasons specific to the page ───────────────────────────────────────────────────────

export const PAGE_PROBLEM_REASONS = [
  /** The document is over `PAGE_MAX_BYTES`. */
  "document_too_large",
  /**
   * The document nests more than `PAGE_MAX_DEPTH` levels, or an `options` more than
   * `PAGE_OPTIONS_MAX_DEPTH`. `params.maximum` says which. Whatever the schema says inside that
   * part is not repeated: there is one cause.
   */
  "too_deep",
  /** What was received cannot be written as JSON (a cycle, a big JS number). */
  "not_json",
  /**
   * Text shaped like SQL, script or markup. `params.kind`: sql, script or markup. It is a warning
   * (`warnings`): it never rejects the document.
   */
  "code_not_allowed",
  /** A text with U+0000 or a lone surrogate: it cannot be saved. In any field. */
  "unstorable_text",
  /** Two widgets with the same identifier. */
  "duplicate_id",
  /**
   * Two equal output fields (measures, calculated) or two equal grouping columns. Also, without
   * `groupBy` or `measures`, a calculated field with the name of the field of a filter of the same
   * shape: that field is a dataset column, and the calculated one would repeat it.
   */
  "duplicate_name",
  /** The alias is not in `datasets`. */
  "unknown_dataset",
  /** The alias is not in `models`. */
  "unknown_model",
  /** A widget takes its data from a dataset or from a model, not from both. */
  "two_data_sources",
  /** The variable is not in `variables`. */
  "unknown_variable",
  /**
   * The variable exists but is of another type. `params.expected` (the ones that work),
   * `params.actual`.
   */
  "wrong_variable_type",
  /** The container widget does not exist. */
  "unknown_widget",
  /** A widget ends up inside itself, directly or through others. */
  "parent_cycle",
  /** The box goes out of the grid: `x + w` goes over `params.columns`. */
  "outside_grid",
  /**
   * The box crosses that of another widget in the same place. `params.widget`, `params.breakpoint`.
   */
  "overlap",
  /**
   * The field does not come out of the shape: it is not in `groupBy`, `measures` or `calculated`.
   * Also a calculated field that names another declared later, or itself: there it does not exist
   * yet.
   */
  "unknown_field",
  /**
   * `limit.rest` without `groupBy` or `measures`: without measures there is no way to join the rows
   * of the rest. The name is that of the shape engine (ADR 0160), which rejects the same.
   */
  "rest_needs_measures",
  /**
   * Order by a running total, or by a calculated field that comes from one: the running total is
   * computed over the rows already sorted. `params.name` is the field; with a field variable,
   * `params.variable`.
   */
  "sort_by_cumulative",
  /**
   * The formula of a calculated field goes over the size caps (`FORMULA_MAX_NODES`,
   * `FORMULA_MAX_DEPTH`). `params.maximum`: how many pieces it admits.
   */
  "formula_too_large",
  /**
   * The formula uses something a widget does not have. `params.what`: `table` (the table of a
   * model), `comparison` (`COMPARED` and `CHANGE` in a widget that is not compared with another
   * period, ADR 0283) or `variable` (in a measure of the page, worth the same in every widget).
   */
  "formula_not_in_widget",
  /**
   * It looks before the period chosen and also compares with another (ADR 0457): each date would have
   * two others to be looked at against.
   */
  "before_and_compare",
  /** A measure of the page that uses itself, directly or through another. */
  "formula_cycle",
  /** The range starts after it ends. */
  "range_reversed",
  /** `days` goes only with `last_days`, and there it is mandatory. */
  "days_mismatch",
  /** The date does not exist in the calendar. */
  "invalid_date",
  /** The default value does not fit `itemType`. */
  "item_type_mismatch",
  /** A one-line text (title, label) with a line break or another control character. */
  "control_character",
] as const;
export type PageProblemReason = StructureProblemReason | (typeof PAGE_PROBLEM_REASONS)[number];
export type PageProblem = DocumentProblem<PageProblemReason>;

const problem = (
  path: readonly PropertyKey[],
  reason: PageProblemReason,
  params: Record<string, ProblemParam> = {},
): PageProblem => ({ path: jsonPointer(path), reason, params });

// ── Code and SQL ───────────────────────────────────────────────────────────────────────

export type CodeKind = "sql" | "script" | "markup";

// An SQL identifier: name, with schema, in quotes or brackets.
const ID = String.raw`[\w."\`\[\]$]{1,200}`;
// What follows the table in a query: the end, `;`, `)` or a clause, with or without alias. An alias
// at the end or a comma do not count: "Select a store from the list" would be SQL.
const AFTER_TABLE = String.raw`(?:\s*(?:$|[;)])|\s+(?:where|join|inner|left|right|full|cross|group|order|limit|having|union)\b|\s+\w{1,60}\s+(?:where|join|inner|left|right|full|cross|group|order|limit|having|union)\b)`;

/**
 * Forms that give code away. They are compared with the text with the spaces already joined
 * (`codeKindOf`), and each quantifier that advances over free text has a cap (at most 400
 * characters, that of the query and that of a tag's attributes; the others, 200 or less): for each
 * position of the text at most a few hundred steps are tried. They are made not to mistake common
 * prose ("Select a store from the list", "Ventas => Margen", "Margen < 5 % y > 2 %").
 */
const CODE_PATTERNS: readonly (readonly [CodeKind, RegExp])[] = [
  ["sql", new RegExp(String.raw`\bselect\s+[\s\S]{1,400}?\s+from\s+${ID}${AFTER_TABLE}`, "i")],
  ["sql", new RegExp(String.raw`\binsert\s+into\s+${ID}\s*(?:\(|values\b|select\b)`, "i")],
  ["sql", new RegExp(String.raw`\bupdate\s+${ID}\s+set\s+${ID}\s*=`, "i")],
  ["sql", new RegExp(String.raw`\bdelete\s+from\s+${ID}${AFTER_TABLE}`, "i")],
  [
    "sql",
    new RegExp(
      String.raw`\b(?:drop|truncate)\s+(?:table|view|schema|database|index|function|role|user)\s+(?:if\s+exists\s+)?${ID}\s*(?:$|;|cascade\b)`,
      "i",
    ),
  ],
  [
    "sql",
    new RegExp(
      String.raw`\bcreate\s+(?:or\s+replace\s+)?(?:temp(?:orary)?\s+)?(?:table|view|function|procedure|trigger|schema|database|index|role|user)\s+(?:if\s+not\s+exists\s+)?${ID}\s*(?:\(|as\b)`,
      "i",
    ),
  ],
  [
    "sql",
    new RegExp(
      String.raw`\balter\s+(?:table|view|schema|database|role|user)\s+${ID}\s+(?:add|drop|alter|rename|owner|set)\b`,
      "i",
    ),
  ],
  [
    "sql",
    /\b(?:grant|revoke)\s+(?:select|insert|update|delete|all(?:\s+privileges)?|usage|execute)(?:\s*,\s*(?:select|insert|update|delete|usage|execute))*\s+on\s+(?:table\s+|schema\s+)?[\w."`[\]$]{1,200}\s+(?:to|from)\s/i,
  ],
  ["sql", /\bwith\s+(?:recursive\s+)?\w{1,60}\s+as\s*\(/i],
  ["sql", /\bunion\s+(?:all\s+)?select\b/i],
  ["script", /\bfunction\b\s*\*?\s*[\w$]{0,60}\s*\([^()]{0,200}\)\s*\{/i],
  [
    "script",
    /\([^()]{0,200}\)\s*=>|=>\s*\{|\b[\w$]{1,60}\s*=>\s*[\w$]{1,60}\s*(?:[.([]|[-+*/%]\s*[\w$])/,
  ],
  ["script", /\b(?:eval|settimeout|setinterval|fetch)\s*\(|\bnew\s+function\s*\(/i],
  ["script", /\b(?:require|import)\s*\(\s*['"`]|\bimport\s+[\w{}*,\s]{1,200}?\s+from\s+['"`]/i],
  [
    "script",
    /\b(?:document\s*\.\s*(?:cookie|write|location)|window\s*\.\s*(?:location|open)|process\s*\.\s*env|globalthis\s*\.)/i,
  ],
  ["script", /\$\{[^}]{1,200}\}/],
  ["script", /\b(?:javascript|vbscript)\s*:|\bdata\s*:\s*text\/html/i],
  ["markup", /<\/?[a-z][a-z0-9-]{0,40}(?:\s[^<>]{0,400})?\/?>/i],
];

/** If a text is shaped like code, of what kind; if not, null. */
export function codeKindOf(text: string): CodeKind | null {
  if (text.length > PAGE_OPTION_TEXT_MAX) return null;
  // Each run of spaces becomes a single one. Without this, two neighbouring quantifiers that accept
  // spaces backtrack over the whole run: "function" followed by 5,000 spaces took 22 s.
  const flat = text.replace(/\s+/g, " ");
  for (const [kind, pattern] of CODE_PATTERNS) if (pattern.test(flat)) return kind;
  return null;
}

interface DepthLimit {
  /** From how many path segments on it is already too many. */
  readonly pathLength: number;
  readonly maximum: number;
  /** The path of the formula where it is, if it is in one. */
  readonly formula?: readonly PropertyKey[];
}
/**
 * Up to what path length there can be an object or a list, and how many levels that is. Inside
 * `/widgets/<i>/options`, `options` is the first level; elsewhere, the root.
 */
function depthLimit(path: readonly PropertyKey[]): DepthLimit {
  const inWidget = path[0] === "widgets" && typeof path[1] === "number";
  if (inWidget && path[2] === "options") {
    return { pathLength: 3 + PAGE_OPTIONS_MAX_DEPTH, maximum: PAGE_OPTIONS_MAX_DEPTH };
  }
  // widgets/N/data[/extra/<name>]/shape/calculated/N/formula
  const shapeAt = path[3] === "extra" ? 5 : 3;
  if (
    inWidget &&
    path[2] === "data" &&
    path[shapeAt] === "shape" &&
    path[shapeAt + 1] === "calculated" &&
    path[shapeAt + 3] === "formula"
  ) {
    const formula = path.slice(0, shapeAt + 4);
    return {
      pathLength: formula.length + FORMULA_MAX_LEVELS,
      maximum: FORMULA_MAX_LEVELS,
      formula,
    };
  }
  // measures/<name>/formula
  if (path[0] === "measures" && path[2] === "formula") {
    const formula = path.slice(0, 3);
    return {
      pathLength: formula.length + FORMULA_MAX_LEVELS,
      maximum: FORMULA_MAX_LEVELS,
      formula,
    };
  }
  return { pathLength: PAGE_MAX_DEPTH, maximum: PAGE_MAX_DEPTH };
}

/**
 * Walks the document as it arrived, down to the maximum depth of each part, and delivers each text
 * and each key. It does not go down what is over the cap: what is inside is not looked at.
 */
function walk(
  raw: unknown,
  on: {
    text?: (text: string, path: PropertyKey[]) => void;
    key?: (key: string, path: PropertyKey[]) => void;
    tooDeep?: (path: PropertyKey[], limit: DepthLimit) => void;
  },
): void {
  const visit = (node: unknown, path: PropertyKey[]): void => {
    if (typeof node === "string") {
      on.text?.(node, path);
      return;
    }
    if (node === null || typeof node !== "object") return;
    const limit = depthLimit(path);
    if (path.length >= limit.pathLength) {
      on.tooDeep?.(path, limit);
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, i) => {
        visit(item, [...path, i]);
      });
    } else {
      for (const [key, value] of Object.entries(node)) {
        on.key?.(key, [...path, key]);
        visit(value, [...path, key]);
      }
    }
  };
  visit(raw, []);
}

/** U+0000 or a lone surrogate: Postgres does not store it in a `jsonb`. */
export function isStorableText(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0) return false;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return true;
}

/**
 * What no field may bring, whether the schema knows it or not: more nesting than the maximum, a
 * text that cannot be saved, and the `__proto__` key, which the schema's maps discard without
 * warning (here it comes out as `unknown_key`, with its path).
 */
export function scanDocument(raw: unknown): PageProblem[] {
  const out: PageProblem[] = [];
  walk(raw, {
    text: (text, path) => {
      if (!isStorableText(text)) out.push(problem(path, "unstorable_text"));
    },
    key: (key, path) => {
      if (key === "__proto__") out.push(problem(path, "unknown_key"));
      else if (!isStorableText(key)) out.push(problem(path, "unstorable_text"));
    },
    // For a formula it is the same problem its caps say (`mapProblems`), in the same place.
    tooDeep: (path, { formula, maximum }) =>
      out.push(
        formula
          ? problem(formula, "formula_too_large", { maximum: FORMULA_MAX_NODES })
          : problem(path, "too_deep", { maximum }),
      ),
  });
  return out;
}

/**
 * Warnings: the document's texts shaped like code, in any field. It rejects nothing. The guarantee
 * against code is the structure (no field is run); this tells whoever writes, person or agent, that
 * that text is not going to run. It is a heuristic: it flags common prose («Ventas => Margen (%)»,
 * «<Todas las tiendas>») and lets code through, so it cannot decide which page is valid. A text
 * longer than the schema's maximum is not checked.
 */
export function scanForCode(raw: unknown): PageProblem[] {
  const out: PageProblem[] = [];
  walk(raw, {
    text: (text, path) => {
      const kind = codeKindOf(text);
      if (kind) out.push(problem(path, "code_not_allowed", { kind }));
    },
  });
  return out;
}

// ── Options, before the schema ─────────────────────────────────────────────────────────

/** What an option can be, in the order the schema says it. */
const OPTION_VALUE_TYPES = ["array", "object", "string", "number", "boolean", "null"];

/**
 * The schema's rules for `options`, checked by hand and in a single pass: name of each key, type of
 * each value, length of a text and of a list, and levels. It is the same as what `boundedJson`
 * says, and a test compares it with the schema value by value («las opciones se revisan igual que
 * el esquema»).
 *
 * It exists because of the cost. When a value fails at the bottom, Zod gathers the problems of all
 * the branches of each level above: a 1 MiB document with a problem at the bottom of each 16-level
 * chain took 4 s, and one with 125,000 invalid keys could bring the validation down with
 * `RangeError` (`problemsFromZod` added them with `push(...list)`). `validatePage` runs this first
 * and hands Zod a widget's options only if they passed here.
 *
 * Every set-aside widget carries at least one problem stated here: depth and `__proto__` are also
 * stated by `scanDocument`, with the same path and reason, and the final list does not repeat. It
 * stops gathering on going over the document's problem cap, and sets aside the widgets it did not
 * get to check.
 */
export function optionProblems(raw: unknown): {
  problems: PageProblem[];
  /** The widgets whose options did not pass, or were not reached. */
  rejected: ReadonlySet<number>;
} {
  const problems: PageProblem[] = [];
  const rejected = new Set<number>();
  if (raw === null || typeof raw !== "object" || !("widgets" in raw)) {
    return { problems, rejected };
  }
  const widgets = raw.widgets;
  if (!Array.isArray(widgets)) return { problems, rejected };

  const visit = (node: unknown, path: PropertyKey[]): boolean => {
    if (problems.length > MAX_DOCUMENT_PROBLEMS) return false;
    if (typeof node === "string") {
      if (node.length <= PAGE_OPTION_TEXT_MAX) return true;
      problems.push(problem(path, "too_long", { maximum: PAGE_OPTION_TEXT_MAX, inclusive: true }));
      return false;
    }
    if (typeof node === "number" ? Number.isFinite(node) : typeof node === "boolean") return true;
    if (node === null) return true;
    // An object that is not plain (a date, a map) is not JSON: the schema does not accept it
    // either.
    const proto = typeof node === "object" ? Object.getPrototypeOf(node) : undefined;
    const plain = Array.isArray(node) || proto === Object.prototype || proto === null;
    if (typeof node !== "object" || !plain) {
      problems.push(
        problem(path, "wrong_type", { expected: OPTION_VALUE_TYPES, received: jsonTypeName(node) }),
      );
      return false;
    }
    const limit = depthLimit(path);
    if (path.length >= limit.pathLength) {
      problems.push(problem(path, "too_deep", { maximum: limit.maximum }));
      return false;
    }
    let ok = true;
    if (Array.isArray(node)) {
      if (node.length > PAGE_OPTION_LIST_MAX) {
        problems.push(
          problem(path, "too_many", { maximum: PAGE_OPTION_LIST_MAX, inclusive: true }),
        );
        return false;
      }
      node.forEach((item, i) => {
        ok = visit(item, [...path, i]) && ok;
      });
      return ok;
    }
    for (const [key, value] of Object.entries(node)) {
      // Zod discards `__proto__` without warning.
      if (key === "__proto__") {
        problems.push(problem([...path, key], "unknown_key"));
        ok = false;
      } else if (!OPTION_KEY_PATTERN.test(key)) {
        problems.push(problem([...path, key], "bad_name", { pattern: OPTION_KEY_PATTERN.source }));
        ok = false;
      } else ok = visit(value, [...path, key]) && ok;
    }
    return ok;
  };

  widgets.forEach((widget: unknown, i) => {
    if (widget === null || typeof widget !== "object" || !("options" in widget)) return;
    const options = widget.options;
    // If it is not an object, the schema says it: it is a single problem and it is cheap.
    if (options === null || typeof options !== "object" || Array.isArray(options)) return;
    if (problems.length > MAX_DOCUMENT_PROBLEMS || !visit(options, ["widgets", i, "options"])) {
      rejected.add(i);
    }
  });
  return { problems, rejected };
}

// ── Maps, before the schema ────────────────────────────────────────────────────────────

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * The cap of keys of each map of the document, checked before the schema. A schema map cannot say
 * how many keys it admits, and the schema checks all that arrive: with 9,000 slots in one widget it
 * gathered one problem per field, and past about 125,000 the validation fell with `RangeError` (Zod
 * adds them with `push(...list)`). A list with a cap does not have that problem: the schema rejects
 * it by its length without looking at its elements.
 *
 * The same with a formula: how many pieces and how many levels it has is checked here, without
 * recursion.
 *
 * The map that goes over its cap gives `too_many` at its path and arrives empty at the schema, with
 * the same paths for the rest. With all maps and lists within their cap, what a widget can gather
 * is bounded by the schema and not by the size of the document. The options have their own check
 * (`optionProblems`).
 *
 * It reads the document with the v1 paths, like `optionProblems` and `checkPage`.
 */
export function mapProblems(raw: unknown): { problems: PageProblem[]; forSchema: unknown } {
  const problems: PageProblem[] = [];
  const cap = (value: unknown, path: PropertyKey[], maximum: number): unknown => {
    if (!isPlainRecord(value) || Object.keys(value).length <= maximum) return value;
    problems.push(problem(path, "too_many", { maximum }));
    return {};
  };
  /** `node` with `key` changed by `change`; the same object if nothing changed. */
  const at = (node: unknown, key: string, change: (value: unknown) => unknown): unknown => {
    if (!isPlainRecord(node) || !Object.hasOwn(node, key)) return node;
    const before = node[key];
    const after = change(before);
    return after === before ? node : { ...node, [key]: after };
  };
  /** Each element of a list or each value of a map, changed by `change`. */
  const each = (node: unknown, change: (value: unknown, key: PropertyKey) => unknown): unknown => {
    if (Array.isArray(node)) {
      const out = node.map((value: unknown, i) => change(value, i));
      return out.some((value, i) => value !== node[i]) ? out : node;
    }
    if (!isPlainRecord(node)) return node;
    const entries = Object.entries(node);
    const out = entries.map(([key, value]) => [key, change(value, key)] as const);
    return out.some(([, value], i) => value !== entries[i]?.[1]) ? Object.fromEntries(out) : node;
  };
  /**
   * A formula over the caps does not reach the schema, which would read it whole: any one goes in its
   * place, and its problem has already been stated.
   */
  const formulaOf = (entry: unknown, path: PropertyKey[]) =>
    at(entry, "formula", (formula) => {
      if (fitsFormulaLimits(formula)) return formula;
      problems.push(
        problem([...path, "formula"], "formula_too_large", { maximum: FORMULA_MAX_NODES }),
      );
      return EMPTY_FORMULA;
    });
  const formulas = (node: unknown, path: PropertyKey[]) =>
    at(node, "shape", (shape) =>
      at(shape, "calculated", (list) => {
        if (!Array.isArray(list) || list.length > MAX_CALCULATED) return list;
        return each(list, (entry, i) => formulaOf(entry, [...path, "shape", "calculated", i]));
      }),
    );
  const result = (node: unknown, path: PropertyKey[]) =>
    formulas(
      at(node, "slots", (slots) => cap(slots, [...path, "slots"], PAGE_MAX_SLOTS)),
      path,
    );

  let doc = at(raw, "datasets", (v) => cap(v, ["datasets"], PAGE_MAX_DATASETS));
  doc = at(doc, "models", (v) => cap(v, ["models"], PAGE_MAX_MODELS));
  doc = at(doc, "variables", (v) => cap(v, ["variables"], PAGE_MAX_VARIABLES));
  doc = at(doc, "measures", (v) =>
    each(cap(v, ["measures"], PAGE_MAX_MEASURES), (one, name) =>
      formulaOf(one, ["measures", name]),
    ),
  );
  doc = at(doc, "widgets", (widgets) => {
    // With more widgets than the cap, the schema rejects the list without looking inside.
    if (!Array.isArray(widgets) || widgets.length > PAGE_MAX_WIDGETS) return widgets;
    return each(widgets, (widget, i) => {
      const path: PropertyKey[] = ["widgets", i];
      const withData = at(widget, "data", (data) => {
        const dataAt = [...path, "data"];
        let next = at(data, "params", (v) => cap(v, [...dataAt, "params"], MAX_PARAMS));
        next = result(next, dataAt);
        return at(next, "extra", (extra) =>
          each(cap(extra, [...dataAt, "extra"], PAGE_MAX_EXTRA_RESULTS), (one, name) =>
            result(one, [...dataAt, "extra", name]),
          ),
        );
      });
      const withModel = at(withData, "modelData", (data) =>
        at(data, "slots", (v) => cap(v, [...path, "modelData", "slots"], PAGE_MAX_SLOTS)),
      );
      return at(withModel, "interactions", (list) => {
        if (!Array.isArray(list) || list.length > MAX_INTERACTIONS) return list;
        return each(list, (action, j) =>
          at(action, "pass", (v) =>
            cap(v, [...path, "interactions", j, "pass"], PAGE_MAX_VARIABLES),
          ),
        );
      });
    });
  });
  return { problems, forSchema: doc };
}

// ── Cross rules ────────────────────────────────────────────────────────────────────────

/** C0 and C1 control characters and the Unicode line and paragraph separators. */
export function hasControlCharacter(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) {
      return true;
    }
  }
  return false;
}

/**
 * An `YYYY-MM-DD` date of the Gregorian calendar, from year 1 to 9999. Without `Date`: `Date.UTC`
 * reads years under 100 as 19xx. Year 0 does not exist in Postgres, which is where the date goes as
 * a parameter.
 */
function isCalendarDate(text: string): boolean {
  const [y, m, d] = text.split("-").map(Number);
  if (y === undefined || m === undefined || d === undefined) return false;
  if (y < 1 || m < 1 || m > 12 || d < 1) return false;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1] ?? 0;
  return d <= days;
}

export function checkVariable(name: string, v: PageVariable, out: PageProblem[]): void {
  const at = ["variables", name, "default"];
  if (v.type === "date" && v.default?.kind === "fixed" && !isCalendarDate(v.default.value)) {
    out.push(problem([...at, "value"], "invalid_date"));
  }
  if (v.type === "date_range" && v.default) {
    const d = v.default;
    if (d.kind === "fixed") {
      const fromOk = isCalendarDate(d.from);
      const toOk = isCalendarDate(d.to);
      if (!fromOk) out.push(problem([...at, "from"], "invalid_date"));
      if (!toOk) out.push(problem([...at, "to"], "invalid_date"));
      if (fromOk && toOk && d.from > d.to) out.push(problem([...at, "to"], "range_reversed"));
    } else if ((d.preset === "last_days") !== (d.days !== null)) {
      out.push(problem([...at, "days"], "days_mismatch"));
    }
  }
  if (v.type === "list" && v.default) {
    const want = v.itemType === "text" ? "string" : "number";
    v.default.forEach((item, i) => {
      if (typeof item !== want)
        out.push(problem([...at, i], "item_type_mismatch", { expected: want }));
    });
  }
  if (v.type === "field") {
    const choices = new Set<string>();
    v.choices.forEach((c, i) => {
      if (choices.has(c.field)) {
        out.push(
          problem(["variables", name, "choices", i, "field"], "duplicate_name", { name: c.field }),
        );
      }
      choices.add(c.field);
    });
    if (!choices.has(v.default)) out.push(problem(at, "not_allowed", { allowed: [...choices] }));
  }
  if (v.type === "choice" && v.choices !== undefined) {
    const choices = new Set<string>();
    v.choices.forEach(({ value }, i) => {
      if (choices.has(value)) {
        out.push(
          problem(["variables", name, "choices", i, "value"], "duplicate_name", { name: value }),
        );
      }
      choices.add(value);
    });
    if (v.default !== null && !choices.has(v.default)) {
      out.push(problem(at, "not_allowed", { allowed: [...choices] }));
    }
  }
}

export type PageShape = z.output<typeof shapeSchema>;
type Shape = PageShape;
const formulaVariables = PAGE_VARIABLE_TYPES.filter((type) =>
  Object.hasOwn(FORMULA_VARIABLE_TYPES, type),
);

type Result = {
  readonly shape?: Shape | undefined;
  readonly slots: z.output<typeof slotsSchema>;
  readonly compare?: z.output<typeof compareSchema> | undefined;
};

/**
 * The fields that a shape delivers. With `groupBy` or `measures` they are those plus the calculated
 * ones. Without them, the shape works on the dataset columns, which the document does not know: it
 * returns null and nothing is compared against them (that happens when saving, with the registry).
 *
 * A calculated field uses measures or earlier calculated fields, never a grouping column. Nor one
 * declared later, nor itself. That is known even if the shape does not know its fields: the engine
 * looks for that name among the dataset columns, and if it finds it, the calculated field further
 * down repeats a name; if not, the field does not exist. With any dataset the shape cannot be
 * applied (ADR 0163).
 *
 * For the same reason, without `groupBy` or `measures` a calculated field cannot be called like the
 * field of a filter of the shape, or like a column that a formula names: with that column it
 * repeats its name.
 *
 * Each field carries its role: `dimension` if it comes from `groupBy`, `measure` if it is a measure
 * or a calculated field. The widget contract (ADR 0157) reads it for the slots.
 */
function shapeOutputs(
  shape: Shape | undefined,
  at: PropertyKey[],
  out: PageProblem[],
): ReadonlyMap<string, PageFieldRole> | null {
  if (!shape) return null;
  const known = shape.groupBy !== undefined || shape.measures !== undefined;
  const fields = new Map<string, PageFieldRole>();
  // Without `groupBy` or `measures`, the dataset columns that the shape itself says it uses: the
  // fields of its filters and the columns of its formulas. The output brings them all, so a
  // calculated field cannot repeat their name.
  const columns = new Set(
    known
      ? []
      : [
          ...(shape.filters?.map((f) => f.field) ?? []),
          ...(shape.calculated?.flatMap(formulaColumns) ?? []),
        ],
  );
  const add = (name: string, path: PropertyKey[], role: PageFieldRole) => {
    if (fields.has(name) || columns.has(name)) {
      out.push(problem(path, "duplicate_name", { name }));
    }
    // With a repeated name the first one counts: the document is no longer valid.
    if (!fields.has(name)) fields.set(name, role);
  };
  shape.groupBy?.forEach((entry, i) => {
    add(groupField(entry), [...at, "groupBy", i], "dimension");
  });
  const usable = new Set<string>();
  shape.measures?.forEach((m, i) => {
    add(m.name, [...at, "measures", i, "name"], "measure");
    usable.add(m.name);
  });
  const calculatedNames = new Set(shape.calculated?.map((c) => c.name));
  shape.calculated?.forEach((c, i) => {
    const path = [...at, "calculated", i];
    for (const [key, ref] of calculatedRefs(c)) {
      // Without `groupBy` or `measures`, a name that is not a calculated field's is a dataset
      // column. One that is has to be declared earlier. A formula tells the two apart: what it names
      // as a measure or calculated field has to be one.
      if (!usable.has(ref) && (known || c.op === "formula" || calculatedNames.has(ref))) {
        out.push(problem([...path, ...key], "unknown_field", { name: ref }));
      }
    }
    add(c.name, [...path, "name"], "measure");
    usable.add(c.name);
  });
  return known ? fields : null;
}

/** Each piece of a formula, with its path inside it. */
export function* formulaPieces(
  node: FormulaNode,
  path: readonly PropertyKey[] = [],
): Generator<{ readonly node: FormulaNode; readonly path: readonly PropertyKey[] }> {
  yield { node, path };
  if (node.kind !== "call") return;
  for (const [i, arg] of node.args.entries()) yield* formulaPieces(arg, [...path, "args", i]);
}

/** The measures of the page a formula uses by itself, each one once. */
export const pageMeasuresIn = (formula: FormulaNode): readonly string[] => [
  ...new Set(
    [...formulaPieces(formula)].flatMap(({ node }) =>
      node.kind === "measure" && node.name.startsWith("_") ? [node.name] : [],
    ),
  ),
];

type MeasureUses = ReadonlyMap<string, readonly string[]>;
/** Each measure of the page with the ones it uses by itself. */
const measureUses = (measures: Page["measures"]): MeasureUses =>
  new Map(Object.entries(measures).map(([name, one]) => [name, pageMeasuresIn(one.formula)]));

/** Those measures of the page and the ones they use, directly or through another. */
function withUsedMeasures(uses: MeasureUses, names: Iterable<string>): ReadonlySet<string> {
  const found = new Set<string>();
  const pending = [...names];
  for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
    const next = uses.get(name);
    if (next === undefined || found.has(name)) continue;
    found.add(name);
    pending.push(...next);
  }
  return found;
}

/**
 * What the question of a widget brings (ADR 0368 and 0390): its own columns and the measures of the
 * page it asks for, with the ones those use. Whoever asks for the data of a widget over a model goes
 * through here: it is the only place where a measure of the page becomes part of a question.
 */
export function questionColumns(
  page: Pick<Page, "measures">,
  data: Pick<PageModelData, "model" | "measures" | "columns">,
): Readonly<Record<string, QuestionColumn>> | undefined {
  const own = { ...data.columns, ...questionFormulas(page, data.model, data.measures) };
  return Object.keys(own).length === 0 ? undefined : own;
}

/** Those measures of the page over that model, with the ones they use, as a question brings them. */
export function questionFormulas(
  page: Pick<Page, "measures">,
  model: string,
  names: Iterable<string>,
): QuestionFormulas {
  const own: QuestionFormulas = {};
  for (const name of withUsedMeasures(measureUses(page.measures), names)) {
    const measure = page.measures[name];
    if (measure === undefined || measure.model !== model) continue;
    const { model: _model, ...said } = measure;
    own[name] = { kind: "formula", ...said };
  }
  return own;
}

/**
 * The fields of the shape that a calculated field uses, with the path where it names them. Of a
 * formula, the measures and the calculated fields; the dataset columns it names are its `column`
 * nodes.
 */
function calculatedRefs(
  c: z.output<typeof calculatedSchema>,
): readonly (readonly [path: readonly PropertyKey[], name: string])[] {
  if (c.op === "ratio") {
    return [
      [["numerator"], c.numerator],
      [["denominator"], c.denominator],
    ];
  }
  if (c.op !== "formula") return [[["field"], c.field]];
  return [...formulaPieces(c.formula)].flatMap(({ node, path }) =>
    node.kind === "measure" ? [[["formula", ...path], node.name] as const] : [],
  );
}
/** The dataset columns that a formula names. */
const formulaColumns = (c: z.output<typeof calculatedSchema>): readonly string[] =>
  c.op !== "formula"
    ? []
    : [...formulaPieces(c.formula)].flatMap(({ node }) =>
        node.kind === "column" ? [node.name] : [],
      );
/** The fields of the shape that a calculated field uses, each one once. */
export const calculatedInputs = (c: z.output<typeof calculatedSchema>): readonly string[] => [
  ...new Set(calculatedRefs(c).map(([, name]) => name)),
];

/**
 * What looks at another period: it only goes in a widget that is compared with one (ADR 0274 and
 * 0283).
 */
const PERIOD_FUNCTIONS: readonly string[] = ["compared", "change"];

/**
 * Whether the calculated field looks at the sorted rows by itself, without counting what it uses.
 */
const accumulates = (c: z.output<typeof calculatedSchema>): boolean =>
  c.op === "cumulative" ||
  (c.op === "formula" &&
    [...formulaPieces(c.formula)].some(
      ({ node }) => node.kind === "call" && node.fn === "running",
    ));

/**
 * The calculated fields that look at a running total, directly or through another. The engine
 * computes them after sorting, so one cannot sort by them. The document and the shape engine use
 * it.
 */
export function orderDependentFields(shape: Shape | undefined): ReadonlySet<string> {
  const late = new Set<string>();
  for (const c of shape?.calculated ?? []) {
    if (accumulates(c) || calculatedInputs(c).some((ref) => late.has(ref))) late.add(c.name);
  }
  return late;
}

/** The role of a field that a shape delivers: a grouping column or a measure. */
export const PAGE_FIELD_ROLES = ["dimension", "measure"] as const;
export type PageFieldRole = (typeof PAGE_FIELD_ROLES)[number];

/**
 * The fields that the shape of an already validated page delivers, with their role, or null if the
 * shape does not know its fields (without `groupBy` or `measures`). It is the same count the cross
 * rules use: a single source for the document and for the widget contract.
 */
export function shapeFieldRoles(
  shape: z.output<typeof shapeSchema> | undefined,
): ReadonlyMap<string, PageFieldRole> | null {
  return shapeOutputs(shape, [], []);
}

/**
 * The fields that the binding with a model delivers, with their role: each dimension of `by` and
 * each measure.
 */
export function modelDataFieldRoles(data: PageModelData): ReadonlyMap<string, PageFieldRole> {
  return new Map<string, PageFieldRole>([
    ...(data.by ?? []).map((one) => [one.dimension, "dimension"] as const),
    ...data.measures.map((name) => [name, "measure"] as const),
  ]);
}

function boxesCross(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** A literal of `values`, as a key: same JSON type and same value. */
const literalKey = (value: string | number | boolean | null) => `${typeof value}:${String(value)}`;

/** What a widget's conditions ask of one variable, together. */
interface VariableDemand {
  set: boolean;
  empty: boolean;
  /** Each `variable_in`, as keys. */
  inSets: Set<string>[];
  /** Some `variable_in` without null or empty text: with it, the variable cannot be empty. */
  inWithoutEmpty: boolean;
  /** All the `variable_not_in`, together. */
  notIn: Set<string>;
  /** The values common to all the `variable_in`, or null if there are none. */
  allIn: Set<string> | null;
}

/** A widget's conditions, by variable. Groups do not count: it is never known. */
function visibilityDemands(widget: PageWidget): Map<string, VariableDemand> {
  const demands = new Map<string, VariableDemand>();
  for (const c of widget.visibleWhen ?? []) {
    if (c.kind === "group") continue;
    let d = demands.get(c.name);
    if (!d) {
      d = {
        set: false,
        empty: false,
        inSets: [],
        inWithoutEmpty: false,
        notIn: new Set(),
        allIn: null,
      };
      demands.set(c.name, d);
    }
    if (!("values" in c)) {
      if (c.kind === "variable_set") d.set = true;
      else d.empty = true;
    } else {
      const keys = new Set<string>(c.values.map(literalKey));
      if (c.kind === "variable_not_in") {
        for (const k of keys) d.notIn.add(k);
      } else {
        d.inSets.push(keys);
        if (!c.values.some((v) => v === null || v === "")) d.inWithoutEmpty = true;
        const before: Set<string> | null = d.allIn;
        d.allIn = before === null ? keys : new Set([...before].filter((k) => keys.has(k)));
      }
    }
  }
  return demands;
}

/**
 * Whether two widgets cannot be seen at the same time with any value of the variables, also a badly
 * typed one that arrives through the web address. With the semantics of `visibleWhen` (ADR 0151):
 *
 * - empty is null, the empty list or the empty text; `variable_set` is the opposite of
 *   `variable_empty`;
 * - `variable_in` holds if the value is equal to one of `values` (same JSON type and same value)
 *   or, with a variable of type `list`, if any of its elements is; `variable_not_in` is the
 *   opposite of `variable_in`.
 *
 * It is known when, on one same variable, what one asks and what the other asks clash:
 *
 * 1. one asks `variable_set` and the other `variable_empty`;
 * 2. one asks `variable_empty` and the other a `variable_in` without null or empty text;
 * 3. one asks a `variable_in` whose values are all in the `variable_not_in` of the other;
 * 4. the variable is not a list and there is no value common to all the `variable_in` of both.
 *
 * The rest (groups, different variables, two `variable_not_in`, a list in two `variable_in`) is not
 * known without evaluating, and is treated as if they could be seen together. It costs, per pair,
 * at most the values of their conditions: each widget is summarized once (`visibilityDemands`).
 */
function demandsExclude(
  a: ReadonlyMap<string, VariableDemand>,
  b: ReadonlyMap<string, VariableDemand>,
  variables: ReadonlyMap<string, PageVariable>,
): boolean {
  const covered = (sets: readonly Set<string>[], by: ReadonlySet<string>) =>
    by.size > 0 && sets.some((s) => [...s].every((k) => by.has(k)));
  for (const [name, x] of a) {
    const y = b.get(name);
    const variable = variables.get(name);
    if (!y || !variable) continue;
    if ((x.set && y.empty) || (x.empty && y.set)) return true;
    if ((x.empty && y.inWithoutEmpty) || (y.empty && x.inWithoutEmpty)) return true;
    if (covered(x.inSets, y.notIn) || covered(y.inSets, x.notIn)) return true;
    if (variable.type !== "list" && x.allIn && y.allIn) {
      const [small, large] = x.allIn.size <= y.allIn.size ? [x.allIn, y.allIn] : [y.allIn, x.allIn];
      if (![...small].some((k) => large.has(k))) return true;
    }
  }
  return false;
}

/**
 * What a plain schema cannot say. It runs only on a page that already passed the structure: on a
 * broken one it would have to guess, and a made-up problem is worse than a second round.
 *
 * Nor does it look at how many keys each map has (datasets, variables, parameters, slots,
 * additional shapes, `pass`): that is said by `mapProblems`, before the schema.
 *
 * It does not look at what lives outside the document: that the dataset, its columns, its
 * parameters, the groups, the other page and the comparison rule exist; nor what the widget type
 * knows (slots, additional shapes, options, events, areas). That happens when saving, with the
 * registry (ADR 0151).
 */
export function checkPage(page: Page): PageProblem[] {
  const out: PageProblem[] = [];
  const variables = new Map(Object.entries(page.variables));
  for (const [name, v] of variables) checkVariable(name, v, out);

  const oneLine = (text: string | undefined, path: PropertyKey[]) => {
    if (text !== undefined && hasControlCharacter(text))
      out.push(problem(path, "control_character"));
  };
  oneLine(page.title, ["title"]);
  for (const [name, v] of variables) {
    oneLine(v.label, ["variables", name, "label"]);
    if (v.type === "field" || v.type === "choice") {
      v.choices?.forEach((c, i) => {
        oneLine(c.label, ["variables", name, "choices", i, "label"]);
      });
    }
  }
  page.widgets.forEach((w, i) => {
    oneLine(w.title, ["widgets", i, "title"]);
  });

  /** The variable, if it exists and is of one of the expected types. */
  const useVariable = (
    name: string,
    path: PropertyKey[],
    expected?: readonly PageVariableType[],
  ): PageVariable | undefined => {
    const found = variables.get(name);
    if (!found) out.push(problem(path, "unknown_variable", { name }));
    else if (expected && !expected.includes(found.type)) {
      out.push(problem(path, "wrong_variable_type", { name, expected, actual: found.type }));
    } else return found;
    return undefined;
  };

  const measureOf = (name: string): PageMeasure | undefined =>
    Object.hasOwn(page.measures, name) ? page.measures[name] : undefined;
  const uses = measureUses(page.measures);
  // What each one reaches, looked at once: a formula can name the same one many times.
  const reached = new Map([...uses.keys()].map((name) => [name, withUsedMeasures(uses, [name])]));
  for (const [name, measure] of Object.entries(page.measures)) {
    const at: PropertyKey[] = ["measures", name];
    oneLine(measure.label, [...at, "label"]);
    if (!Object.hasOwn(page.models, measure.model)) {
      out.push(problem([...at, "model"], "unknown_model", { name: measure.model }));
    }
    for (const { node, path } of formulaPieces(measure.formula)) {
      const here = [...at, "formula", ...path];
      if (node.kind === "measure" && node.name.startsWith("_")) {
        const used = measureOf(node.name);
        if (used?.model !== measure.model) {
          out.push(problem(here, "unknown_field", { name: node.name }));
        } else if (reached.get(node.name)?.has(name)) {
          out.push(problem(here, "formula_cycle", { name: node.name }));
        }
      }
      // It is worth the same in every widget: it does not follow what is chosen on the page, nor the
      // period one of them is compared with.
      if (node.kind === "variable") {
        out.push(problem(here, "formula_not_in_widget", { what: "variable" }));
      }
      if (node.kind === "call" && PERIOD_FUNCTIONS.includes(node.fn)) {
        out.push(problem(here, "formula_not_in_widget", { what: "comparison" }));
      }
    }
  }

  /** The binding with a model: its variables, and that slots and order name what it asks. */
  const checkModelData = (
    data: PageModelData,
    at: PropertyKey[],
  ): ReadonlyMap<string, PageFieldRole> => {
    const outputs = modelDataFieldRoles(data);
    for (const name of Object.keys(data.columns ?? {})) {
      if (measureOf(name)) out.push(problem([...at, "columns", name], "duplicate_name", { name }));
    }
    // A name that starts with `_` is one of the columns the widget brings, for what it is used, or a
    // measure of the page over the same model.
    const bring = (name: string, role: "dimension" | "measure", path: PropertyKey[]) => {
      if (!name.startsWith("_")) return;
      if (role === "measure" && measureOf(name)?.model === data.model) return;
      const own = Object.hasOwn(data.columns ?? {}, name) ? data.columns?.[name] : undefined;
      const found = own && (own.kind === "dimension" ? "dimension" : "measure");
      if (found !== role) out.push(problem(path, "unknown_field", { name }));
    };
    const seen = new Set<string>();
    const once = (name: string, path: PropertyKey[]) => {
      if (seen.has(name)) out.push(problem(path, "duplicate_name", { name }));
      seen.add(name);
    };
    data.by?.forEach((one, j) => {
      once(one.dimension, [...at, "by", j, "dimension"]);
      bring(one.dimension, "dimension", [...at, "by", j, "dimension"]);
    });
    data.measures.forEach((name, j) => {
      once(name, [...at, "measures", j]);
      bring(name, "measure", [...at, "measures", j]);
    });
    data.filters?.forEach((f, j) => {
      bring(f.field, "dimension", [...at, "filters", j, "field"]);
      if (!("value" in f) || f.value.kind !== "variable") return;
      const kind =
        f.op === "between" ? "between" : f.op === "in" || f.op === "not_in" ? "list" : "scalar";
      useVariable(
        f.value.name,
        [...at, "filters", j, "value", "name"],
        FILTER_VARIABLE_TYPES[kind],
      );
    });
    // A name of the question, or a variable whose choices are all in it.
    const use = (field: PageModelField, path: PropertyKey[]) => {
      if (typeof field === "string") {
        if (!outputs.has(field)) out.push(problem(path, "unknown_field", { name: field }));
        return;
      }
      const variable = useVariable(field.name, [...path, "name"], ["field"]);
      const missing =
        variable?.type === "field" && variable.choices.find((c) => !outputs.has(c.field));
      if (missing) {
        out.push(problem(path, "unknown_field", { name: missing.field, variable: field.name }));
      }
    };
    const against = data.compare?.against;
    if (against?.kind === "variable") {
      useVariable(against.name, [...at, "compare", "against", "name"], ["comparison"]);
    }
    if (against?.kind === "measure" && outputs.get(against.field) !== "measure") {
      const name = against.field;
      out.push(problem([...at, "compare", "against", "field"], "unknown_field", { name }));
    }
    if (data.setsPeriod?.during) {
      useVariable(
        data.setsPeriod.during.name,
        [...at, "setsPeriod", "during", "name"],
        ["date_range"],
      );
    }
    const ofSets = data.setsPeriod?.against;
    if (ofSets?.kind === "variable") {
      useVariable(ofSets.name, [...at, "setsPeriod", "against", "name"], ["comparison"]);
    }
    const comparesPeriods = against !== undefined && against.kind !== "measure";
    if (data.before !== undefined && comparesPeriods) {
      out.push(problem([...at, "before"], "before_and_compare"));
    }
    data.sort?.forEach((one, j) => {
      use(one.field, [...at, "sort", j, "field"]);
      // Without another period there is nothing it changed from. With a variable, whoever looks can
      // choose not to compare: there it goes by the figure.
      if (one.part !== undefined && !comparesPeriods) {
        out.push(
          problem([...at, "sort", j, "part"], "formula_not_in_widget", { what: "comparison" }),
        );
      }
    });
    const sets = new Set<string>();
    data.sets?.forEach((one, j) => {
      const here = [...at, "sets", j];
      const named = one.kind === "variable" ? one.name : one.value;
      const key = `${one.kind} ${named}`;
      if (sets.has(key)) out.push(problem(here, "duplicate_name", { name: named }));
      sets.add(key);
      if (one.kind === "variable") useVariable(one.name, [...here, "name"], SET_VARIABLE_TYPES);
    });
    for (const [slot, fields] of Object.entries(data.slots)) {
      fields.forEach((field, j) => {
        use(field, [...at, "slots", slot, j]);
      });
    }
    return outputs;
  };

  /**
   * A result: the main shape or one of `extra`. It checks its filters, its comparison, and that the
   * slots and the order name fields that the shape delivers. It returns those fields, or null if
   * the shape does not know them.
   */
  const checkResult = (
    result: Result,
    at: PropertyKey[],
  ): ReadonlyMap<string, PageFieldRole> | null => {
    result.shape?.filters?.forEach((f, j) => {
      if (!("value" in f) || f.value.kind !== "variable") return;
      const kind =
        f.op === "between" ? "between" : f.op === "in" || f.op === "not_in" ? "list" : "scalar";
      useVariable(
        f.value.name,
        [...at, "shape", "filters", j, "value", "name"],
        FILTER_VARIABLE_TYPES[kind],
      );
    });
    const against = result.compare?.against;
    if (against?.kind === "variable") {
      useVariable(against.name, [...at, "compare", "against", "name"], ["comparison"]);
    }
    const outputs = shapeOutputs(result.shape, [...at, "shape"], out);
    const comparesPeriods = against !== undefined && against.kind !== "measure";
    result.shape?.calculated?.forEach((c, j) => {
      if (c.op !== "formula") return;
      for (const { node, path } of formulaPieces(c.formula)) {
        const here = [...at, "shape", "calculated", j, "formula", ...path];
        if (node.kind === "variable") useVariable(node.name, here, formulaVariables);
        if (node.kind === "table" || (node.kind === "column" && node.table !== undefined)) {
          out.push(problem(here, "formula_not_in_widget", { what: "table" }));
        }
        // Without a period to compare with, the figure would never come out (ADR 0283). With the
        // toggle, whoever looks can choose not to compare: there it arrives empty and says so.
        if (node.kind === "call" && PERIOD_FUNCTIONS.includes(node.fn) && !comparesPeriods) {
          out.push(problem(here, "formula_not_in_widget", { what: "comparison" }));
        }
      }
    });
    // An output field, or a field variable whose candidates all have to come out. It returns the
    // fields it can name: the written one, or the candidates of the variable.
    const useOutput = (
      ref: z.output<typeof outputFieldSchema>,
      path: PropertyKey[],
    ): readonly string[] => {
      if (typeof ref === "string") {
        if (outputs && !outputs.has(ref)) out.push(problem(path, "unknown_field", { name: ref }));
        return [ref];
      }
      const variable = useVariable(ref.name, [...path, "name"], ["field"]);
      if (variable?.type !== "field") return [];
      const candidates = variable.choices.map((c) => c.field);
      const missing = outputs ? candidates.find((field) => !outputs.has(field)) : undefined;
      if (missing !== undefined) {
        out.push(problem(path, "unknown_field", { name: missing, variable: ref.name }));
      }
      return candidates;
    };
    // Both are known without knowing the dataset columns, so they apply also when the shape does
    // not know its fields (ADR 0163).
    const limit = result.shape?.limit;
    const aggregated = result.shape?.groupBy !== undefined || result.shape?.measures !== undefined;
    if (limit?.rest === true && !aggregated) {
      out.push(problem([...at, "shape", "limit", "rest"], "rest_needs_measures"));
    }
    const orderDependent = orderDependentFields(result.shape);
    result.shape?.sort?.forEach((s, j) => {
      const path = [...at, "shape", "sort", j, "field"];
      const late = useOutput(s.field, path).find((field) => orderDependent.has(field));
      // With a field variable one candidate is enough: the person can choose it.
      if (late !== undefined) {
        out.push(
          problem(path, "sort_by_cumulative", {
            name: late,
            ...(typeof s.field === "string" ? {} : { variable: s.field.name }),
          }),
        );
      }
    });
    for (const [slot, fields] of Object.entries(result.slots)) {
      fields.forEach((f, j) => {
        useOutput(f, [...at, "slots", slot, j]);
      });
    }
    if (against?.kind === "measure" && outputs && !outputs.has(against.field)) {
      out.push(
        problem([...at, "compare", "against", "field"], "unknown_field", { name: against.field }),
      );
    }
    return outputs;
  };

  const ids = new Map<string, number>();
  page.widgets.forEach((w, i) => {
    if (ids.has(w.id)) out.push(problem(["widgets", i, "id"], "duplicate_id", { id: w.id }));
    else ids.set(w.id, i);
  });

  page.widgets.forEach((w, i) => {
    const at: PropertyKey[] = ["widgets", i];
    if (w.filtersBy && !Object.hasOwn(page.datasets, w.filtersBy.dataset)) {
      out.push(
        problem([...at, "filtersBy", "dataset"], "unknown_dataset", { name: w.filtersBy.dataset }),
      );
    }
    if (Object.keys(w.options).length > MAX_OPTION_KEYS) {
      out.push(problem([...at, "options"], "too_many", { maximum: MAX_OPTION_KEYS }));
    }
    for (const bp of PAGE_BREAKPOINTS) {
      const box = w.layout[bp];
      if (box.x + box.w > PAGE_GRID_COLUMNS) {
        out.push(problem([...at, "layout", bp], "outside_grid", { columns: PAGE_GRID_COLUMNS }));
      }
    }
    w.visibleWhen?.forEach((c, j) => {
      if (c.kind !== "group") useVariable(c.name, [...at, "visibleWhen", j, "name"]);
    });

    // The fields of the main result: the chosen point comes from there.
    let outputs: ReadonlyMap<string, PageFieldRole> | null = null;
    const data = w.data;
    if (data) {
      const dataAt = [...at, "data"];
      if (!Object.hasOwn(page.datasets, data.dataset)) {
        out.push(problem([...dataAt, "dataset"], "unknown_dataset", { name: data.dataset }));
      }
      for (const [key, value] of Object.entries(data.params)) {
        if (value.kind === "variable") useVariable(value.name, [...dataAt, "params", key, "name"]);
      }
      outputs = checkResult(data, dataAt);
      for (const [name, result] of Object.entries(data.extra ?? {})) {
        checkResult(result, [...dataAt, "extra", name]);
      }
    }

    const modelData = w.modelData;
    if (modelData) {
      const dataAt = [...at, "modelData"];
      if (data) out.push(problem(dataAt, "two_data_sources"));
      if (!Object.hasOwn(page.models, modelData.model)) {
        out.push(problem([...dataAt, "model"], "unknown_model", { name: modelData.model }));
      }
      outputs = checkModelData(modelData, dataAt);
    }

    // A field of the chosen point: the widget has to have data, and the shape, that field.
    const usePoint = (field: string, path: PropertyKey[]) => {
      if ((!data && !modelData) || (outputs && !outputs.has(field))) {
        out.push(problem(path, "unknown_field", { name: field }));
      }
    };
    w.interactions?.forEach((action, j) => {
      const path = [...at, "interactions", j];
      if (action.action === "set_variable") {
        useVariable(action.variable, [...path, "variable"]);
        if (action.from) usePoint(action.from.field, [...path, "from", "field"]);
      }
      if (action.action === "clear_variables") {
        action.variables.forEach((name, k) => {
          useVariable(name, [...path, "variables", k]);
        });
      }
      if (action.action === "open_page") {
        for (const [key, value] of Object.entries(action.pass)) {
          if (value.kind === "variable") useVariable(value.name, [...path, "pass", key, "name"]);
          if (value.kind === "point") usePoint(value.field, [...path, "pass", key, "field"]);
        }
      }
    });
  });

  // Containers: that they exist and that nobody ends up inside itself.
  const parentOf = (index: number): number | undefined => {
    const parent = page.widgets[index]?.layout.parent;
    return parent ? ids.get(parent.widget) : undefined;
  };
  page.widgets.forEach((w, i) => {
    const parent = w.layout.parent;
    if (!parent) return;
    const path = ["widgets", i, "layout", "parent", "widget"];
    if (!ids.has(parent.widget)) {
      out.push(problem(path, "unknown_widget", { id: parent.widget }));
      return;
    }
    // Goes up the parents; if it comes back to this widget there is a cycle. At most as many steps
    // as widgets.
    let step = parentOf(i);
    for (let n = 0; step !== undefined && n < page.widgets.length; n += 1) {
      if (step === i) {
        out.push(problem(path, "parent_cycle", { id: parent.widget }));
        break;
      }
      step = parentOf(step);
    }
  });

  // Crossings: between widgets of the same place (same container and area), at each breakpoint. Two
  // that are never seen at the same time (`demandsExclude`) can take the same box. Each widget is
  // summarized once, and each pair is decided once for the three breakpoints.
  const demands = new Map<number, Map<string, VariableDemand>>();
  const demandsOf = (i: number, w: PageWidget) => {
    let found = demands.get(i);
    if (!found) {
      found = visibilityDemands(w);
      demands.set(i, found);
    }
    return found;
  };
  const exclusive = new Map<string, boolean>();
  const neverTogether = (k: number, earlier: PageWidget, j: number, later: PageWidget) => {
    if (!earlier.visibleWhen || !later.visibleWhen) return false;
    const key = `${k},${j}`;
    let found = exclusive.get(key);
    if (found === undefined) {
      found = demandsExclude(demandsOf(k, earlier), demandsOf(j, later), variables);
      exclusive.set(key, found);
    }
    return found;
  };
  const places = new Map<string, number[]>();
  page.widgets.forEach((w, i) => {
    const p = w.layout.parent;
    const key = p ? `${p.widget}\u0000${p.area}` : "";
    places.set(key, [...(places.get(key) ?? []), i]);
  });
  for (const members of places.values()) {
    for (const bp of PAGE_BREAKPOINTS) {
      members.forEach((j, n) => {
        const later = page.widgets[j];
        if (!later) return;
        for (const k of members.slice(0, n)) {
          const earlier = page.widgets[k];
          if (
            earlier &&
            boxesCross(earlier.layout[bp], later.layout[bp]) &&
            !neverTogether(k, earlier, j, later)
          ) {
            out.push(
              problem(["widgets", j, "layout", bp], "overlap", {
                widget: earlier.id,
                breakpoint: bp,
              }),
            );
            break;
          }
        }
      });
    }
  }
  return out;
}

// ── Complete validation ────────────────────────────────────────────────────────────────

export type PageValidation =
  | {
      readonly ok: true;
      readonly page: Page;
      readonly upgradedFrom: number | null;
      /** Texts shaped like code (`code_not_allowed`). They warn; they do not reject. */
      readonly warnings: readonly PageProblem[];
    }
  | { readonly ok: false; readonly problems: readonly PageProblem[] };

/** Bytes of the document's JSON, or the reason why it cannot be written as JSON. */
function measure(raw: unknown): number | "too_deep" | "not_json" {
  try {
    return new TextEncoder().encode(JSON.stringify(raw) ?? "").length;
  } catch (error) {
    // No room in the stack: it nests too deep. The rest (a cycle, a BigInt) is not JSON.
    return error instanceof RangeError ? "too_deep" : "not_json";
  }
}

/**
 * Validates a page document of any version. Answers with all the problems, each with its path (JSON
 * Pointer) and its reason, or with the page in the current version.
 *
 * In order: size; version (one newer than the app is not accepted, and it is said); the caps of the
 * maps (`mapProblems`), the options (`optionProblems`), the structure and what no field may bring
 * (`scanDocument`), together; and, if the structure passed, the cross rules of `checkPage`. A valid
 * page also brings the warnings of `scanForCode`.
 */
export function validatePage(raw: unknown): PageValidation {
  const size = measure(raw);
  if (size === "too_deep") {
    return { ok: false, problems: [problem([], "too_deep", { maximum: PAGE_MAX_DEPTH })] };
  }
  if (size === "not_json") return { ok: false, problems: [problem([], "not_json")] };
  if (size > PAGE_MAX_BYTES) {
    return {
      ok: false,
      problems: [problem([], "document_too_large", { maximum: PAGE_MAX_BYTES })],
    };
  }
  return validateBody(raw, optionProblems(raw));
}

/**
 * What follows the size. `options` says which widgets to set aside: their options did not pass the
 * check by hand and reach the schema empty, with the same paths for the rest.
 */
function validateBody(raw: unknown, options: ReturnType<typeof optionProblems>): PageValidation {
  const maps = mapProblems(raw);
  const trimmed = maps.forSchema;
  const forSchema =
    options.rejected.size === 0 || !isPlainRecord(trimmed) || !Array.isArray(trimmed.widgets)
      ? trimmed
      : {
          ...trimmed,
          widgets: trimmed.widgets.map((w: unknown, i) =>
            options.rejected.has(i) && isPlainRecord(w) ? { ...w, options: {} } : w,
          ),
        };
  const structure = checkDocumentStructure(pageDocument, forSchema);
  if (!structure.ok) {
    const reasons = structure.problems.map((p) => p.reason);
    // Without a known version there is no shape to look against: only that is said.
    if (
      reasons.some((r) => r === "not_an_object" || r === "missing_version" || r === "newer_version")
    ) {
      return { ok: false, problems: structure.problems };
    }
  }
  const problems: PageProblem[] = [
    ...(structure.ok ? [] : structure.problems),
    ...maps.problems,
    ...options.problems,
    ...scanDocument(raw),
  ];
  // The cross rules, only over a structure that passed whole, maps and options included.
  if (structure.ok && options.rejected.size === 0 && maps.problems.length === 0) {
    for (const found of checkPage(structure.value)) problems.push(found);
  }
  if (problems.length > 0) return { ok: false, problems: finishProblems(problems) };
  if (!structure.ok) return { ok: false, problems: structure.problems };
  // A valid page comes only out of a schema that saw the document as it arrived. If options were
  // set aside and nobody said why (the check by hand and the schema would say different things), it
  // is validated again without setting anything aside: a page with its options emptied is never
  // returned. An emptied map always brings its problem, so here `trimmed` is the document as it
  // arrived.
  if (forSchema !== raw) return validateBody(raw, { problems: [], rejected: new Set() });
  return {
    ok: true,
    page: structure.value,
    upgradedFrom: structure.upgradedFrom,
    warnings: finishProblems(scanForCode(raw)),
  };
}

/**
 * Gives a page its version. Throws if it does not fit the schema, and nothing else: the cross rules
 * and `scanDocument` are run by `validatePage`, which is what whoever saves calls.
 */
export const serializePage = (page: Page) => pageDocument.serialize(page);
