/**
 * The data model, version 2 (F5a task 1 and F3 task 23, ADR 0225, 0227 and 0250): it says once how the tables
 * are related and what each measure means. With it, a person, the visual editor and an agent ask for the same
 * thing and receive the same figure.
 *
 * It is a saved document. It brings nothing preset: no currency, no zone, no calendar, no industry. Whoever
 * builds the model declares everything, and what the engine suggests is not here until they accept it.
 *
 * Each piece is named by the key of its map, so the path of a problem says which one it is
 * (`/relations/venta_tienda/on/0/to`). The schema is plain (rule of `documents.contract.ts`); what it cannot
 * say is checked by two functions:
 *
 * - `validateDataModel`: the document alone (names that do not exist, paths that are not there).
 * - `checkDataModelDatasets`: the document against the datasets it names (columns and their types,
 *   parameters). It is run when saving and again before computing, because a dataset changes without the
 *   model changing.
 *
 * What can only be known by looking at the data (that the target key is unique, that validity periods do not
 * overlap) belongs to the compiler. What is specific to a measure by formula is checked in
 * `data-model-formulas.ts`.
 */
import { z } from "zod";
import {
  checkModelFormulaKinds,
  checkModelFormulas,
  type DataModelAggregateMeasure,
  isFormulaMeasure,
  isPlainMeasure,
  type ModelFormulaKinds,
  measureBases,
} from "./data-model-formulas";
import {
  DATASET_COLUMN_LABEL_MAX_LENGTH,
  DATASET_COLUMN_NAME_MAX_LENGTH,
  DATASET_COLUMN_TYPES,
  type DatasetColumn,
  type DatasetColumnType,
  type DatasetDefinition,
  type DatasetParameter,
  plainColumn,
} from "./datasets";
import { defineDocument } from "./documents";
import {
  checkDocumentStructure,
  type DocumentProblem,
  finishProblems,
  jsonPointer,
  type ProblemParam,
  type StructureProblemReason,
} from "./documents-problems";
import { formulaNodeSchema } from "./formula/node-schema";
import { FORMULA_MAX_NODES, type FormulaProblemReason, fitsFormulaLimits } from "./formula/nodes";
import { formulaFormatSchema, measureDecimals, measureUnit } from "./measure-format";
import {
  type FIELD_AGGREGATIONS,
  GRANULARITIES,
  hasControlCharacter,
  isStorableText,
  MODEL_OVER_TIME,
  nameSchema,
} from "./page-document";
import { isKnownTimeZone } from "./zone-clock";

// ── Limits ─────────────────────────────────────────────────────────────────────────────

/** Maximum size of the document, in bytes of its JSON in UTF-8. */
export const DATA_MODEL_MAX_BYTES = 1_048_576;
export const DATA_MODEL_MAX_TABLES = 100;
export const DATA_MODEL_MAX_RELATIONS = 300;
export const DATA_MODEL_MAX_DIMENSIONS = 1000;
export const DATA_MODEL_MAX_HIERARCHIES = 100;
export const DATA_MODEL_MAX_MEASURES = 1000;
export const DATA_MODEL_MAX_SETS = 50;
/** Sets that go together on a measure or on a question. */
export const DATA_MODEL_MAX_SETS_TOGETHER = 5;
/** The longest stretch a set can look back. */
export const DATA_MODEL_SET_MAX_DAYS = 366;
/** Columns of a key, or column pairs of a relationship. */
export const DATA_MODEL_MAX_KEY_COLUMNS = 8;
/** Dates of a table besides its own. */
export const DATA_MODEL_MAX_OTHER_DATES = 20;
/** Days back in which a rate can be looked for. What is proposed on creation is another thing. */
export const DATA_MODEL_RATE_MAX_AGE_DAYS = 366;
/**
 * What the editor proposes for `rates.maxAgeDays` (the team, 26 December 2026). It is not applied
 * on its own.
 */
export const DATA_MODEL_RATE_SUGGESTED_AGE_DAYS = 7;
const MAX_PARAMS = 50;
const MAX_LEVELS = 20;
const MAX_OPEN_TABLES = 1000;
/** Places where to look for a row's currency, in order. */
const MAX_CURRENCY_COLUMNS = 3;

// ── Common pieces ──────────────────────────────────────────────────────────────────────

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
/** A column of the dataset's result, with the source's name (ADR 0038). */
const column = z.string().min(1).max(DATASET_COLUMN_NAME_MAX_LENGTH);
/**
 * ISO 4217 code. Whether it exists is not checked: there are companies with their own currencies.
 */
export const dataModelCurrencySchema = z.string().regex(/^[A-Z]{3}$/);

const described = {
  /** What it is called for the person; without it, the name is shown. */
  label: z.string().min(1).max(DATASET_COLUMN_LABEL_MAX_LENGTH).optional(),
  /** What it is, for whoever chooses and for an agent. */
  description: z.string().min(1).max(1000).optional(),
};

/** A column of a table: its own, or one reached through the relationships. */
const tableColumn = z.strictObject({ table: nameSchema, column });

// ── Tables ─────────────────────────────────────────────────────────────────────────────

/**
 * How a date column is read:
 * - `local`: it is already the day or time on the business clock. It is used as is.
 * - `instant`: a moment. It is converted with the model's zone before knowing which day it falls
 *   on.
 */
export const DATA_MODEL_DATE_KINDS = ["local", "instant"] as const;
export type DataModelDateKind = (typeof DATA_MODEL_DATE_KINDS)[number];

const dateColumn = z.strictObject({
  column,
  kind: z.enum(DATA_MODEL_DATE_KINDS),
  /**
   * How often there is a data point: one of `GRANULARITIES` or a level of the model's calendar. The
   * table is not cut finer than this (a monthly budget is not split by day).
   */
  grain: nameSchema,
});

const tableCommon = {
  ...described,
  datasetId: uuid,
  /** The fixed value of each dataset parameter. A date range is the pair `[from, to]`. */
  params: z
    .record(
      nameSchema,
      z.union([
        z.string().max(1000),
        z.number(),
        z.boolean(),
        z.array(z.union([z.string().max(1000), z.number()])).max(100),
      ]),
    )
    .optional(),
};
const keyColumns = z.array(column).min(1).max(DATA_MODEL_MAX_KEY_COLUMNS);

const tableSchema = z.discriminatedUnion("kind", [
  /** Movements, or a list (stores, products): each row counts once. */
  z.strictObject({
    ...tableCommon,
    kind: z.literal("rows"),
    /** What identifies a row, if the table has it. */
    key: keyColumns.optional(),
    /** The table's date: time cuts go by it unless another is asked for. */
    date: dateColumn.optional(),
    /**
     * Other dates of the same table (the dispatch date). They are asked for by name, like a
     * relationship.
     */
    otherDates: z
      .record(nameSchema, z.strictObject({ ...described, ...dateColumn.shape }))
      .optional(),
  }),
  /**
   * Snapshots: each date brings the complete state (inventory, headcount). They are not added up
   * across dates.
   */
  z.strictObject({
    ...tableCommon,
    kind: z.literal("snapshot"),
    /** What identifies a row **within a date**: the date column does not go in. */
    key: keyColumns,
    date: dateColumn,
    /**
     * `none`: what is not in a snapshot does not exist that day. `carry`: it is only recorded when
     * it changes, and in between the last value of each key holds.
     */
    gaps: z.enum(["none", "carry"]),
  }),
]);

// ── Relationships ──────────────────────────────────────────────────────────────────────

/** Many to many is not there: it is rejected. */
export const DATA_MODEL_CARDINALITIES = ["many_to_one", "one_to_one"] as const;

const relationSchema = z.strictObject({
  ...described,
  from: nameSchema,
  to: nameSchema,
  /** The column pairs that have to be equal, all of them. */
  on: z
    .array(z.strictObject({ from: column, to: column }))
    .min(1)
    .max(DATA_MODEL_MAX_KEY_COLUMNS),
  /** A `one_to_one` relationship is traversed both ways; `many_to_one`, only towards `to`. */
  cardinality: z.enum(DATA_MODEL_CARDINALITIES),
  /**
   * The one that applies when there is more than one path between two tables. With a single one the
   * mark is not needed; with several and none marked, the question has to name one.
   */
  default: z.boolean(),
  /**
   * The target row is valid between two days, both included; `until` null in the data means «until
   * today and beyond». It is compared against a date of the origin.
   */
  validity: z
    .strictObject({
      since: column,
      until: column,
      /** How `since` and `until` are read. */
      kind: z.enum(DATA_MODEL_DATE_KINDS),
      at: z.strictObject({ column, kind: z.enum(DATA_MODEL_DATE_KINDS) }),
    })
    .optional(),
});

// ── Dimensions and hierarchies ─────────────────────────────────────────────────────────

const dimensionSchema = z.strictObject({
  ...described,
  ...tableColumn.shape,
  /**
   * The column is a date and can be cut by level (a store's opening, by month). The common date of
   * all tables does not go here: it is `time.dimension`.
   */
  date: z.enum(DATA_MODEL_DATE_KINDS).optional(),
});

/** Version 3: a cut can go by what another column of its table says. */
const dimensionV3Schema = dimensionSchema.extend({
  /**
   * The column its values go by, when their own order says nothing: the days of the week by their number,
   * the sizes by their place (ADR 0462). It is of the same table. It is not for a date, which already has
   * its order.
   */
  orderBy: column.optional(),
});

const hierarchySchema = z.strictObject({
  ...described,
  /** Dimensions, from the most general to the most detailed. */
  levels: z.array(nameSchema).min(2).max(MAX_LEVELS),
});

// ── Measures ───────────────────────────────────────────────────────────────────────────

/** Those that can be done on a column of another table without overcounting if it repeats. */
const REPEATABLE_AGGREGATIONS = ["count_distinct", "min", "max"] as const;
/** The others count each row: their column is always from the measure's table. */
const ROW_AGGREGATIONS = ["sum", "avg", "count"] as const;
type Missing = Exclude<
  (typeof FIELD_AGGREGATIONS)[number],
  (typeof REPEATABLE_AGGREGATIONS)[number] | (typeof ROW_AGGREGATIONS)[number]
>;
const everyAggregation: [Missing] extends [never] ? true : Missing = true;
void everyAggregation;

/**
 * Puts together a column: an aggregation of a widget's shape (ADR 0151), with the same names. It is
 * the only thing there was in version 1.
 */
const measureValue = z.discriminatedUnion("agg", [
  z.strictObject({ kind: z.literal("aggregate"), agg: z.enum(ROW_AGGREGATIONS), column }),
  z.strictObject({
    kind: z.literal("aggregate"),
    agg: z.enum(REPEATABLE_AGGREGATIONS),
    column,
    /**
     * The column's table, if it is not the measure's (the distinct customers of the sales lines,
     * who are on the sale).
     */
    columnTable: nameSchema.optional(),
  }),
  z.strictObject({ kind: z.literal("aggregate"), agg: z.literal("count_rows") }),
]);

/** Where each row's currency comes from. */
const currencySource = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("fixed"), currency: dataModelCurrencySchema }),
  z.strictObject({
    kind: z.literal("column"),
    /** The first one that is not empty is taken: the row's and, if missing, its branch's. */
    columns: z.array(tableColumn).min(1).max(MAX_CURRENCY_COLUMNS),
    /**
     * If all are empty. Without this, the row is left without a currency: it is not added up and a
     * notice is given.
     */
    fallback: dataModelCurrencySchema.optional(),
  }),
  /** The workspace's, whatever it is at the time of asking. */
  z.strictObject({ kind: z.literal("workspace") }),
]);

const measureFormat = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("number"),
    decimals: measureDecimals,
    /** What it is measured in (`kg`, `cajas`). Different units are neither added nor converted. */
    unit: measureUnit,
  }),
  z.strictObject({ kind: z.literal("percent"), decimals: measureDecimals }),
  z.strictObject({
    kind: z.literal("currency"),
    decimals: measureDecimals,
    currency: currencySource,
  }),
]);

/**
 * How a snapshot is put together over time: first each date is computed and then one is chosen or they
 * are averaged.
 */
export const DATA_MODEL_OVER_TIME = MODEL_OVER_TIME;

const measureSchema = z.strictObject({
  ...described,
  /** The fact table: its rows are the ones counted. */
  table: nameSchema,
  value: measureValue,
  /** Without it, the value is shown according to its type. */
  format: measureFormat.optional(),
  /** Mandatory on a snapshot table, and only there. */
  overTime: z.enum(DATA_MODEL_OVER_TIME).optional(),
});

/**
 * A measure by formula (ADR 0228, point 7). It does not say its table: it can put together two fact
 * tables, and from which one each summary is seen comes from the columns it names.
 */
const formulaMeasureSchema = z.strictObject({
  ...described,
  value: z.strictObject({
    kind: z.literal("formula"),
    formula: formulaNodeSchema,
    /**
     * In which currency the amount columns that do not name their own are. Without it, in the
     * workspace's. A column that does name it keeps its own.
     */
    currency: currencySource.optional(),
  }),
  format: formulaFormatSchema.optional(),
  /**
   * How the summaries that it itself makes over snapshots are put together over time: mandatory if
   * it makes any, and only then. Those of the measures it uses go as each one says.
   */
  overTime: z.enum(DATA_MODEL_OVER_TIME).optional(),
});

// ── Sets ───────────────────────────────────────────────────────────────────────────────

/**
 * Some of the values of a dimension: those that have a figure in the period that is looked at and, if
 * the question compares, also in the other one (ADR 0430). «The stores that sold in both» is one. Which
 * ones they are is known on asking: it depends on the period, and not on what else is filtered.
 */
const setSchema = z.strictObject({
  ...described,
  /** Whose values they are: the store, the customer. */
  dimension: nameSchema,
  /** The measure each of them has to have. A zero is not having it. */
  has: nameSchema,
  /**
   * A shorter period is looked at from this many days back to its end: on a holiday almost no store
   * sells, and that does not make it a closed one.
   */
  atLeastDays: z.number().int().min(2).max(DATA_MODEL_SET_MAX_DAYS).optional(),
});

/** Only with the rows of those sets. All of them hold. */
const withinSets = z.array(nameSchema).min(1).max(DATA_MODEL_MAX_SETS_TOGETHER).optional();

// ── Time, rates and open tables ────────────────────────────────────────────────────────

const timeSchema = z.strictObject({
  ...described,
  /** The name to cut by each table's date, the one each declares in `date`. */
  dimension: nameSchema,
  /** IANA zone, by its name, with which an `instant` is read and «today» is resolved. */
  zone: z.string().min(1).max(64),
  /** 1 Monday ... 7 Sunday, as in the workspace. */
  weekStart: z.number().int().min(1).max(7),
  /** Month in which the year starts, 1 to 12: the quarters also come from it. */
  yearStartMonth: z.number().int().min(1).max(12),
  /**
   * The business calendar: a model table with one row per day. It is reached by each table's date,
   * not by a relationship.
   */
  calendar: z
    .strictObject({
      table: nameSchema,
      dayColumn: column,
      /**
       * Own levels, from the most general to the most detailed: each one is made up of those below.
       */
      levels: z.array(z.strictObject({ ...described, name: nameSchema, column })).max(MAX_LEVELS),
    })
    .optional(),
});

const ratesSchema = z.strictObject({
  table: nameSchema,
  dateColumn: column,
  dateKind: z.enum(DATA_MODEL_DATE_KINDS),
  currencyColumn: column,
  /** How much one unit of the currency is worth, in `baseCurrency`. */
  valueColumn: column,
  baseCurrency: dataModelCurrencySchema,
  /**
   * If the rate of a date is missing, the earlier one up to this many days applies. 0: only the
   * exact one.
   */
  maxAgeDays: z.number().int().min(0).max(DATA_MODEL_RATE_MAX_AGE_DAYS),
});

/** With which date of each row its rate is looked up. */
export const DATA_MODEL_RATE_DATES = ["default", "asked"] as const;

const ratesV2Schema = z.strictObject({
  ...ratesSchema.shape,
  /**
   * With which date of each row its rate is looked up: `default`, that of its table (what applies
   * if nothing is said); `asked`, the one the question asks for in `relations`, if it asks for
   * another.
   */
  dateUsed: z.enum(DATA_MODEL_RATE_DATES).optional(),
});

/** A table that someone declared as unrestricted for a user attribute (ADR 0032). */
const openTableSchema = z.strictObject({ table: nameSchema, attribute: nameSchema });

// ── The document ───────────────────────────────────────────────────────────────────────

export const dataModelV1Schema = z.strictObject({
  tables: z.record(nameSchema, tableSchema),
  relations: z.record(nameSchema, relationSchema),
  dimensions: z.record(nameSchema, dimensionSchema),
  hierarchies: z.record(nameSchema, hierarchySchema),
  measures: z.record(nameSchema, measureSchema),
  /** Without it there is no cutting or filtering by common date, and no column is an `instant`. */
  time: timeSchema.optional(),
  /** Without them there is no conversion between currencies. */
  rates: ratesSchema.optional(),
  openTables: z.array(openTableSchema).max(MAX_OPEN_TABLES),
});

/** Version 2 adds the measures by formula and `rates.dateUsed`. */
export const dataModelV2Schema = z.strictObject({
  ...dataModelV1Schema.shape,
  measures: z.record(nameSchema, z.union([measureSchema, formulaMeasureSchema])),
  rates: ratesV2Schema.optional(),
});

/** Version 3 adds the sets, a measure that looks only at them, and the order of a cut. */
export const dataModelV3Schema = z.strictObject({
  ...dataModelV2Schema.shape,
  dimensions: z.record(nameSchema, dimensionV3Schema),
  measures: z.record(
    nameSchema,
    z.union([
      measureSchema.extend({ sets: withinSets }),
      formulaMeasureSchema.extend({ sets: withinSets }),
    ]),
  ),
  sets: z.record(nameSchema, setSchema).optional(),
});

/**
 * Today's shape: the one `dataModelDocument.parse` returns and the one that travels to the screens.
 */
export const dataModelSchema = dataModelV3Schema;

export type DataModel = z.output<typeof dataModelSchema>;
export type DataModelTable = DataModel["tables"][string];
export type DataModelRelation = DataModel["relations"][string];
export type DataModelDimension = DataModel["dimensions"][string];
export type DataModelMeasure = DataModel["measures"][string];
export type DataModelSet = NonNullable<DataModel["sets"]>[string];

export const dataModelDocument = defineDocument({
  kind: "data-model",
  versions: { 1: dataModelV1Schema, 2: dataModelV2Schema, 3: dataModelV3Schema },
  current: dataModelSchema,
  // What is new is optional: an earlier model says exactly the same in the next version.
  upgrades: { 1: (previous) => previous, 2: (previous) => previous },
});

/** A newly created model: nothing declared. */
export function emptyDataModel(): DataModel {
  return {
    tables: {},
    relations: {},
    dimensions: {},
    hierarchies: {},
    measures: {},
    openTables: [],
  };
}

// ── Problems ───────────────────────────────────────────────────────────────────────────

export const DATA_MODEL_PROBLEM_REASONS = [
  /** The document is over `DATA_MODEL_MAX_BYTES`. */
  "document_too_large",
  /** What was received cannot be written as JSON. */
  "not_json",
  /** A text with U+0000 or a lone surrogate: it cannot be saved. */
  "unstorable_text",
  /** A one-line text with a line break or another control character. */
  "control_character",
  /** The table, the dimension or the time level is not in the model. `params.name`. */
  "unknown_table",
  "unknown_dimension",
  "unknown_level",
  /**
   * The name already belongs to another piece that is asked for in the same place: measures,
   * dimensions and the time dimension share names; relationships and other dates too.
   */
  "duplicate_name",
  /** The same column, dimension, pair or open table, twice in a list. */
  "repeated",
  /** A calendar level with the name of one of `GRANULARITIES`. */
  "reserved_name",
  /**
   * The machine does not know that time zone, or it comes as an offset (`+05:30`) and not by its
   * name.
   */
  "unknown_time_zone",
  /** An `instant` in a model without `time`: there is no zone to read it with. */
  "time_required",
  /** A relationship of a table with itself: the same dataset goes in as another table. */
  "self_relation",
  /** A relationship with the calendar table: that one is reached by the date. */
  "relation_with_calendar",
  /**
   * A relationship that reaches a snapshot table and does not use its date: each key appears once
   * per snapshot. A `one_to_one` reaches both.
   */
  "snapshot_date_missing",
  /**
   * The same column declared `local` in one place and `instant` in another, or a relationship that
   * joins one of each: hardly any row would match. `params.column`, `params.kind`.
   */
  "date_kinds_differ",
  /**
   * Two relationships marked `default` between the same tables. `params.relation`: the other one.
   */
  "two_defaults",
  /** The date of a snapshot inside its key. */
  "date_in_key",
  /** A snapshot table as calendar or as rates. */
  "wrong_table_kind",
  /** A date that says by which column it goes: it goes by itself. */
  "order_of_dates",
  /** A cut that goes by its own column. */
  "order_by_itself",
  /**
   * A measure over snapshots that does not say how it is put together over time, or one over
   * movements that does.
   */
  "over_time_required",
  "over_time_not_allowed",
  /** Counting does not give an amount. */
  "currency_on_count",
  /**
   * From the table, the other one is not reached by any relationship. `params.from`, `params.to`.
   */
  "unreachable_table",
  /**
   * It is reached by more than one path and the marks do not leave a single one. `params.paths`:
   * two of them.
   */
  "ambiguous_path",
  // Of a set.
  /** A measure looks at a set the model does not have. `params.name`. */
  "unknown_set",
  /** A set of dates, or of what the calendar says of them: the period is already what is looked at. */
  "set_of_dates",
  /**
   * The measure a set asks for looks at a set itself, at the other period or at the rows before: which
   * values the set has would depend on itself or on the order. `params.name`.
   */
  "set_measure_not_plain",
  // Of a measure by formula. The other reasons are those of the language
  // (`FORMULA_PROBLEM_REASONS`).
  /** No table reaches all those that a summary names. `params.tables`. */
  "many_to_many",
  /** `COUNTROWS()` without saying of which table. */
  "table_not_named",
  /** The measure it uses has a problem of its own, which comes out apart. `params.name`. */
  "broken_measure",
  /**
   * The formula says where the currency comes from and none of its columns takes it: they are not marked as
   * an amount in their dataset, or they already name another. Amounts of several currencies would be added up
   * as if they were one number.
   */
  "currency_not_used",
  /**
   * It is shown as an amount and nothing of what it reads is one: it divides two counts, or the column it adds
   * up is not marked as an amount in its dataset.
   */
  "not_an_amount",
  /** It is shown in something other than what it gives: kilos as boxes, an amount as a percentage.
   * `params.expected`, `params.actual`. */
  "shown_in_another_unit",
  // Against the datasets (`checkDataModelDatasets`).
  /** The dataset is not there, has no published version or whoever is checking does not see it. */
  "unknown_dataset",
  /** The dataset does not deliver that column. `params.table`, `params.column`. */
  "unknown_column",
  /** The dataset delivers two columns with that name. */
  "ambiguous_column",
  /** The column's type does not work there. `params.expected`, `params.actual`. */
  "wrong_column_type",
  /** The two columns of a relationship cannot be compared. `params.left`, `params.right`. */
  "join_types_differ",
  /**
   * A `datetime` column is used as a date and nobody declared whether it is `local` or `instant`.
   */
  "date_kind_required",
  "unknown_parameter",
  "wrong_parameter_type",
  /** The dataset asks for a value that the model does not set, or takes it from today's date. */
  "parameter_needs_value",
  /** Warning: the column is an amount and the measure does not say in which currency it is. */
  "currency_not_declared",
] as const;
export type DataModelProblemReason =
  | StructureProblemReason
  | FormulaProblemReason
  | (typeof DATA_MODEL_PROBLEM_REASONS)[number];
export type DataModelProblem = DocumentProblem<DataModelProblemReason>;

type Path = readonly PropertyKey[];
type Report = (
  path: Path,
  reason: DataModelProblemReason,
  params?: Record<string, ProblemParam>,
) => void;

const reporter =
  (out: DataModelProblem[]): Report =>
  (path, reason, params = {}) => {
    out.push({ path: jsonPointer(path), reason, params });
  };

/**
 * The value of a map, only if it is its own: `constructor` is a valid name and is not in all of
 * them.
 */
function own<T>(map: Readonly<Record<string, T>> | undefined, name: string): T | undefined {
  return map !== undefined && Object.hasOwn(map, name) ? map[name] : undefined;
}

// ── Paths ──────────────────────────────────────────────────────────────────────────────

/** A step from one table to another. `reverse`: a `one_to_one` relationship traversed backwards. */
export interface DataModelStep {
  readonly relation: string;
  readonly from: string;
  readonly to: string;
  readonly reverse: boolean;
}

/** The steps that the relationships give: all of them, or only those marked `default`. */
function stepsOf(model: DataModel, onlyMarked: boolean): DataModelStep[] {
  const steps: DataModelStep[] = [];
  for (const [relation, { from, to, ...rest }] of Object.entries(model.relations)) {
    if (onlyMarked && !rest.default) continue;
    steps.push({ relation, from, to, reverse: false });
    if (rest.cardinality === "one_to_one") {
      steps.push({ relation, from: to, to: from, reverse: true });
    }
  }
  return steps;
}

export type DataModelPath =
  | { readonly kind: "one"; readonly steps: readonly DataModelStep[] }
  | { readonly kind: "none" }
  /** Two of the possible paths, to name them. */
  | {
      readonly kind: "ambiguous";
      readonly paths: readonly [readonly DataModelStep[], readonly DataModelStep[]];
    };

type StepsByOrigin = ReadonlyMap<string, readonly DataModelStep[]>;

/** The shortest path between two tables with the steps that `allowed` lets through, or `null`. */
function shortestPath(
  byOrigin: StepsByOrigin,
  from: string,
  to: string,
  allowed: (step: DataModelStep) => boolean,
): DataModelStep[] | null {
  const arrived = new Map<string, DataModelStep | null>([[from, null]]);
  const queue = [from];
  for (let i = 0; i < queue.length && !arrived.has(to); i += 1) {
    for (const step of byOrigin.get(queue[i] ?? "") ?? []) {
      if (arrived.has(step.to) || !allowed(step)) continue;
      arrived.set(step.to, step);
      queue.push(step.to);
    }
  }
  if (!arrived.has(to)) return null;
  const path: DataModelStep[] = [];
  for (let step = arrived.get(to); step; step = arrived.get(step.from)) path.unshift(step);
  return path;
}

/**
 * The steps of a path that are in all the paths between its ends. It advances along the path without
 * using its steps: as far as one gets that way, there is a way around them. Where it can no longer
 * go on, the next step is forced. It looks at each step of the model once, without enumerating paths
 * (there could be millions).
 */
function forcedSteps(
  byOrigin: StepsByOrigin,
  path: readonly DataModelStep[],
  allowed: (step: DataModelStep) => boolean,
): Set<DataModelStep> {
  const inPath = new Set(path);
  const position = new Map(path.map((step, i) => [step.to, i + 1]));
  const forced = new Set<DataModelStep>();
  const seen = new Set<string>();
  const queue: string[] = [];
  const visit = (table: string) => {
    if (seen.has(table)) return;
    seen.add(table);
    queue.push(table);
  };
  let next = 0;
  /** Up to which table of the path one gets without using the step being looked at. */
  let reached = 0;
  path.forEach((step, i) => {
    visit(step.from);
    for (; next < queue.length; next += 1) {
      for (const other of byOrigin.get(queue[next] ?? "") ?? []) {
        if (inPath.has(other) || !allowed(other)) continue;
        reached = Math.max(reached, position.get(other.to) ?? 0);
        visit(other.to);
      }
    }
    if (reached <= i) forced.add(step);
  });
  return forced;
}

/**
 * The shortest path, another different one if there is one, and the steps that are in all of them.
 */
function comparePaths(
  byOrigin: StepsByOrigin,
  from: string,
  to: string,
  allowed: (step: DataModelStep) => boolean,
) {
  const first = shortestPath(byOrigin, from, to, allowed);
  const inAll = forcedSteps(byOrigin, first ?? [], allowed);
  // Another path has to skip one of those that are not forced: it is enough to search without the
  // first.
  const avoidable = first?.find((step) => !inAll.has(step));
  const second = avoidable
    ? shortestPath(byOrigin, from, to, (step) => step !== avoidable && allowed(step))
    : null;
  return { first, second, inAll };
}

/**
 * How one gets from one table to another without asking for any relationship by name (ADR 0225, rule
 * 3). With a single path, that one, with or without a mark. With several, the one that goes through
 * relationships marked `default`; a step that is in all the paths needs no mark, because there is
 * nothing to choose there. If that does not leave a single one, nothing is guessed: `ambiguous`.
 */
export function dataModelPaths(model: DataModel): (from: string, to: string) => DataModelPath {
  const byOrigin = new Map<string, DataModelStep[]>();
  for (const step of stepsOf(model, false)) {
    const list = byOrigin.get(step.from);
    if (list) list.push(step);
    else byOrigin.set(step.from, [step]);
  }
  const marked = new Set(
    Object.entries(model.relations).flatMap(([name, relation]) => (relation.default ? [name] : [])),
  );
  const find = (from: string, to: string): DataModelPath => {
    if (from === to) return { kind: "one", steps: [] };
    const all = comparePaths(byOrigin, from, to, () => true);
    if (!all.first) return { kind: "none" };
    if (!all.second) return { kind: "one", steps: all.first };
    const chosen = comparePaths(
      byOrigin,
      from,
      to,
      (step) => marked.has(step.relation) || all.inAll.has(step),
    );
    if (!chosen.first) return { kind: "ambiguous", paths: [all.first, all.second] };
    if (chosen.second) return { kind: "ambiguous", paths: [chosen.first, chosen.second] };
    return { kind: "one", steps: chosen.first };
  };
  const known = new Map<string, DataModelPath>();
  return (from, to) => {
    // Names carry no spaces.
    const key = `${from} ${to}`;
    let path = known.get(key);
    if (!path) {
      path = find(from, to);
      known.set(key, path);
    }
    return path;
  };
}

// ── Cross rules ────────────────────────────────────────────────────────────────────────

const SIDES = ["from", "to"] as const;
const isGranularity = (level: string) => (GRANULARITIES as readonly string[]).includes(level);

/** The model's time levels: the usual ones and those of its calendar. */
export function dataModelTimeLevels(model: DataModel): string[] {
  return [...GRANULARITIES, ...(model.time?.calendar?.levels.map((level) => level.name) ?? [])];
}

/**
 * What was declared about each date column, and the declarations that contradict each other. It
 * goes by dataset and not by table: the same dataset can go in twice, and its column is the same.
 */
function declaredDateKinds(model: DataModel) {
  const kinds = new Map<string, DataModelDateKind>();
  const clashes: { path: Path; column: string; kind: DataModelDateKind }[] = [];
  const key = (table: string, name: string) => {
    const id = own(model.tables, table)?.datasetId;
    return id === undefined ? undefined : `${id} ${name}`;
  };
  const declare = (table: string, name: string, kind: DataModelDateKind, path: Path) => {
    const at = key(table, name);
    if (at === undefined) return;
    const known = kinds.get(at);
    if (known === undefined) kinds.set(at, kind);
    else if (known !== kind) clashes.push({ path, column: name, kind: known });
  };
  for (const [name, table] of Object.entries(model.tables)) {
    const at = ["tables", name];
    if (table.date) declare(name, table.date.column, table.date.kind, [...at, "date", "kind"]);
    if (table.kind !== "rows") continue;
    for (const [other, date] of Object.entries(table.otherDates ?? {})) {
      declare(name, date.column, date.kind, [...at, "otherDates", other, "kind"]);
    }
  }
  for (const [name, { table, column: day, date }] of Object.entries(model.dimensions)) {
    if (date) declare(table, day, date, ["dimensions", name, "date"]);
  }
  for (const [name, { from, to, validity }] of Object.entries(model.relations)) {
    if (!validity) continue;
    const at = ["relations", name, "validity"];
    declare(to, validity.since, validity.kind, [...at, "kind"]);
    declare(to, validity.until, validity.kind, [...at, "kind"]);
    declare(from, validity.at.column, validity.at.kind, [...at, "at", "kind"]);
  }
  if (model.rates) {
    const { table, dateColumn: day, dateKind } = model.rates;
    declare(table, day, dateKind, ["rates", "dateKind"]);
  }
  const kindOf = (table: string, name: string): DataModelDateKind | undefined => {
    const at = key(table, name);
    return at === undefined ? undefined : kinds.get(at);
  };
  return { kindOf, clashes };
}

/** How each `datetime` column of a model is read, or `undefined` if nobody declared it. */
export const dataModelDateKinds = (
  model: DataModel,
): ((table: string, column: string) => DataModelDateKind | undefined) =>
  declaredDateKinds(model).kindOf;

/**
 * Whether one table is reached from another, and the problem each time it is not, or that there is
 * more than one path.
 */
function routesOf(model: DataModel, bad: Report) {
  const pathBetween = dataModelPaths(model);
  // The calendar is reached by one's own date.
  const byDate = (from: string, to: string) =>
    model.time?.calendar?.table === to && own(model.tables, from)?.date !== undefined;
  const reaches = (from: string, to: string) =>
    from === to || byDate(from, to) || pathBetween(from, to).kind !== "none";
  /** A column that a measure always takes: there has to be a path, and without doubts. */
  const reach = (from: string, to: string, path: Path) => {
    if (!Object.hasOwn(model.tables, from) || !Object.hasOwn(model.tables, to)) return;
    if (from === to || byDate(from, to)) return;
    const found = pathBetween(from, to);
    if (found.kind === "none") bad(path, "unreachable_table", { from, to });
    if (found.kind === "ambiguous") {
      const paths = found.paths.map((steps) => steps.map((step) => step.relation).join(" > "));
      bad(path, "ambiguous_path", { from, to, paths });
    }
  };
  return { reaches, reach };
}

/**
 * The problems of those measures by formula, looking only at the document: what a question that brings
 * them needs, without going over the rest of the model.
 */
export function checkFormulaMeasures(
  model: DataModel,
  names: ReadonlySet<string>,
): { readonly name: string; readonly problem: DataModelProblem }[] {
  const out: DataModelProblem[] = [];
  const bad = reporter(out);
  checkModelFormulas(model, { bad, ...routesOf(model, bad) }, names);
  // The names of a measure carry nothing that JSON Pointer escapes.
  return out.map((problem) => ({ name: problem.path.split("/")[2] ?? "", problem }));
}

/** What a plain schema cannot say, looking only at the document. */
export function checkDataModel(model: DataModel): DataModelProblem[] {
  const out: DataModelProblem[] = [];
  const bad = reporter(out);
  const { tables, relations, dimensions, measures, time, rates } = model;
  const calendar = time?.calendar;
  const levels = new Set(dataModelTimeLevels(model));

  const useTable = (name: string, path: Path): DataModelTable | undefined => {
    const table = own(tables, name);
    if (!table) bad(path, "unknown_table", { name });
    return table;
  };
  const noRepeats = (items: readonly string[], path: Path, inside: Path = []) => {
    const seen = new Set<string>();
    items.forEach((item, i) => {
      if (seen.has(item)) bad([...path, i, ...inside], "repeated", { name: item });
      seen.add(item);
    });
  };
  const readable = (kind: DataModelDateKind | undefined, path: Path) => {
    if (kind === "instant" && !time) bad(path, "time_required");
  };

  // Tables.
  for (const [name, table] of Object.entries(tables)) {
    const at = ["tables", name];
    if (table.key) noRepeats(table.key, [...at, "key"]);
    const dates: [Path, z.output<typeof dateColumn>][] = table.date
      ? [[[...at, "date"], table.date]]
      : [];
    if (table.kind === "rows") {
      for (const [other, date] of Object.entries(table.otherDates ?? {})) {
        dates.push([[...at, "otherDates", other], date]);
        if (Object.hasOwn(relations, other)) {
          bad([...at, "otherDates", other], "duplicate_name", { name: other });
        }
      }
    } else {
      const i = table.key.indexOf(table.date.column);
      if (i >= 0) bad([...at, "key", i], "date_in_key", { column: table.date.column });
    }
    for (const [path, date] of dates) {
      readable(date.kind, [...path, "kind"]);
      if (!levels.has(date.grain)) bad([...path, "grain"], "unknown_level", { name: date.grain });
    }
  }
  // A named date is asked for without saying its table: the name belongs to a single one.
  const otherDates = new Set<string>();
  for (const [name, table] of Object.entries(tables)) {
    if (table.kind !== "rows") continue;
    for (const other of Object.keys(table.otherDates ?? {})) {
      if (otherDates.has(other)) {
        bad(["tables", name, "otherDates", other], "duplicate_name", { name: other });
      }
      otherDates.add(other);
    }
  }

  // Relationships.
  const { kindOf, clashes } = declaredDateKinds(model);
  const defaults = new Map<string, string>();
  for (const [name, relation] of Object.entries(relations)) {
    const at = ["relations", name];
    useTable(relation.from, [...at, "from"]);
    useTable(relation.to, [...at, "to"]);
    if (relation.from === relation.to) bad([...at, "to"], "self_relation", { name: relation.to });
    for (const side of SIDES) {
      if (calendar && relation[side] === calendar.table) {
        bad([...at, side], "relation_with_calendar", { name: relation[side] });
      }
    }
    noRepeats(
      relation.on.map((pair) => pair.to),
      [...at, "on"],
      ["to"],
    );
    // The ones reached: a row has to find a single one.
    for (const side of relation.cardinality === "one_to_one" ? SIDES : (["to"] as const)) {
      const target = own(tables, relation[side]);
      if (target?.kind !== "snapshot") continue;
      const { column: day } = target.date;
      if (!relation.on.some((pair) => pair[side] === day)) {
        bad([...at, "on"], "snapshot_date_missing", { table: relation[side], column: day });
      }
    }
    readable(relation.validity?.kind, [...at, "validity", "kind"]);
    readable(relation.validity?.at.kind, [...at, "validity", "at", "kind"]);
    relation.on.forEach((pair, i) => {
      const left = kindOf(relation.from, pair.from);
      const right = kindOf(relation.to, pair.to);
      if (left && right && left !== right) {
        bad([...at, "on", i], "date_kinds_differ", { column: pair.to, kind: right });
      }
    });
  }
  for (const { path, ...params } of clashes) bad(path, "date_kinds_differ", params);
  for (const step of stepsOf(model, true)) {
    const key = `${step.from} ${step.to}`;
    const other = defaults.get(key);
    if (other !== undefined && other !== step.relation) {
      bad(["relations", step.relation, "default"], "two_defaults", { relation: other });
    } else defaults.set(key, step.relation);
  }

  // Dimensions, hierarchies and measures.
  const routes = routesOf(model, bad);
  const reach = (from: string, to: string, path: Path) => {
    if (useTable(to, path)) routes.reach(from, to, path);
  };
  for (const [name, dimension] of Object.entries(dimensions)) {
    useTable(dimension.table, ["dimensions", name, "table"]);
    readable(dimension.date, ["dimensions", name, "date"]);
    if (time?.dimension === name) bad(["dimensions", name], "duplicate_name", { name });
    if (dimension.orderBy !== undefined) {
      const at = ["dimensions", name, "orderBy"];
      if (dimension.date !== undefined) bad(at, "order_of_dates", { name });
      else if (dimension.orderBy === dimension.column) bad(at, "order_by_itself", { name });
    }
  }
  for (const [name, hierarchy] of Object.entries(model.hierarchies)) {
    const at = ["hierarchies", name, "levels"];
    noRepeats(hierarchy.levels, at);
    hierarchy.levels.forEach((level, i) => {
      if (!Object.hasOwn(dimensions, level)) {
        bad([...at, i], "unknown_dimension", { name: level });
      }
    });
  }
  for (const [name, measure] of Object.entries(measures)) {
    const at = ["measures", name];
    if (Object.hasOwn(dimensions, name) || time?.dimension === name) {
      bad(at, "duplicate_name", { name });
    }
    if (isFormulaMeasure(measure)) continue;
    const table = useTable(measure.table, [...at, "table"]);
    const { value, format } = measure;
    if ("columnTable" in value && value.columnTable !== undefined) {
      reach(measure.table, value.columnTable, [...at, "value", "columnTable"]);
    }
    if (table?.kind === "snapshot" && !measure.overTime) {
      bad([...at, "overTime"], "over_time_required");
    }
    if (table?.kind === "rows" && measure.overTime) {
      bad([...at, "overTime"], "over_time_not_allowed");
    }
    if (format?.kind === "currency") {
      if (isCount(value.agg)) bad([...at, "format", "kind"], "currency_on_count");
      if (format.currency.kind === "column") {
        format.currency.columns.forEach((source, i) => {
          reach(measure.table, source.table, [...at, "format", "currency", "columns", i, "table"]);
        });
      }
    }
  }

  checkModelFormulas(model, { bad, ...routes });

  // Sets, and the measures that look only at them.
  for (const [name, { dimension, has }] of Object.entries(model.sets ?? {})) {
    const at = ["sets", name];
    const found = own(dimensions, dimension);
    const common = time?.dimension === dimension;
    if (!found && !common) bad([...at, "dimension"], "unknown_dimension", { name: dimension });
    else if (common || found?.table === calendar?.table) {
      bad([...at, "dimension"], "set_of_dates", { name: dimension });
    }
    if (!Object.hasOwn(measures, has)) {
      bad([...at, "has"], "unknown_name", { name: has, table: null });
      continue;
    }
    if (!isPlainMeasure(model, has)) bad([...at, "has"], "set_measure_not_plain", { name: has });
    else if (found) {
      for (const base of measureBases(model, has, routes.reaches)) {
        reach(base, found.table, [...at, "dimension"]);
      }
    }
  }
  for (const [name, { sets }] of Object.entries(measures)) {
    if (sets === undefined) continue;
    const at = ["measures", name, "sets"];
    noRepeats(sets, at);
    sets.forEach((one, i) => {
      const set = own(model.sets, one);
      if (!set) {
        bad([...at, i], "unknown_set", { name: one });
        return;
      }
      const dimension = own(dimensions, set.dimension);
      if (!dimension) return;
      for (const base of measureBases(model, name, routes.reaches)) {
        reach(base, dimension.table, [...at, i]);
      }
    });
  }

  // Time, rates and open tables. Not an offset: there are engines that read its sign backwards, and
  // it knows nothing about daylight saving changes.
  if (time && (!/^[A-Za-z]/.test(time.zone) || !isKnownTimeZone(time.zone))) {
    bad(["time", "zone"], "unknown_time_zone", { name: time.zone });
  }
  if (calendar) {
    const at = ["time", "calendar"];
    if (useTable(calendar.table, [...at, "table"])?.kind === "snapshot") {
      bad([...at, "table"], "wrong_table_kind", { name: calendar.table });
    }
    noRepeats(
      calendar.levels.map((level) => level.name),
      [...at, "levels"],
      ["name"],
    );
    calendar.levels.forEach((level, i) => {
      if (isGranularity(level.name)) {
        bad([...at, "levels", i, "name"], "reserved_name", { name: level.name });
      }
    });
  }
  readable(rates?.dateKind, ["rates", "dateKind"]);
  if (rates && useTable(rates.table, ["rates", "table"])?.kind === "snapshot") {
    bad(["rates", "table"], "wrong_table_kind", { name: rates.table });
  }
  model.openTables.forEach((open, i) => {
    useTable(open.table, ["openTables", i, "table"]);
  });
  noRepeats(
    model.openTables.map((open) => `${open.table} ${open.attribute}`),
    ["openTables"],
  );
  return out;
}

// ── Document validation ────────────────────────────────────────────────────────────────

export type DataModelValidation =
  | { readonly ok: true; readonly model: DataModel; readonly upgradedFrom: number | null }
  | { readonly ok: false; readonly problems: readonly DataModelProblem[] };

const isMap = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * The cap of keys of each map, before the schema: a map cannot say how many it admits, and the
 * schema would check them all.
 */
function mapSizeProblems(raw: unknown): DataModelProblem[] {
  const out: DataModelProblem[] = [];
  const bad = reporter(out);
  const cap = (value: unknown, path: Path, maximum: number): [string, unknown][] => {
    if (!isMap(value)) return [];
    const entries = Object.entries(value);
    if (entries.length <= maximum) return entries;
    bad(path, "too_many", { maximum });
    return [];
  };
  if (!isMap(raw)) return out;
  for (const [name, table] of cap(raw.tables, ["tables"], DATA_MODEL_MAX_TABLES)) {
    if (!isMap(table)) continue;
    cap(table.params, ["tables", name, "params"], MAX_PARAMS);
    cap(table.otherDates, ["tables", name, "otherDates"], DATA_MODEL_MAX_OTHER_DATES);
  }
  cap(raw.relations, ["relations"], DATA_MODEL_MAX_RELATIONS);
  cap(raw.dimensions, ["dimensions"], DATA_MODEL_MAX_DIMENSIONS);
  cap(raw.hierarchies, ["hierarchies"], DATA_MODEL_MAX_HIERARCHIES);
  cap(raw.sets, ["sets"], DATA_MODEL_MAX_SETS);
  for (const [name, measure] of cap(raw.measures, ["measures"], DATA_MODEL_MAX_MEASURES)) {
    const formula = isMap(measure) && isMap(measure.value) ? measure.value.formula : undefined;
    if (!fitsFormulaLimits(formula)) {
      bad(["measures", name, "value", "formula"], "too_large", { maximum: FORMULA_MAX_NODES });
    }
  }
  return out;
}

/**
 * What no field may bring: a text that cannot be saved, and the `__proto__` key, which the schema's
 * maps discard without warning. It walks the document as it arrived, already accepted by the
 * schema: it does not nest more than the schema says.
 */
function textProblems(raw: unknown): DataModelProblem[] {
  const out: DataModelProblem[] = [];
  const bad = reporter(out);
  const visit = (node: unknown, path: Path): void => {
    if (typeof node === "string") {
      if (!isStorableText(node)) bad(path, "unstorable_text");
      // A description can have paragraphs. A column's name belongs to the source.
      else if ((path.at(-1) === "label" || path.at(-1) === "unit") && hasControlCharacter(node)) {
        bad(path, "control_character");
      }
    } else if (Array.isArray(node)) {
      node.forEach((item: unknown, i) => {
        visit(item, [...path, i]);
      });
    } else if (isMap(node)) {
      for (const [key, value] of Object.entries(node)) {
        if (key === "__proto__") bad([...path, key], "unknown_key");
        else visit(value, [...path, key]);
      }
    }
  };
  visit(raw, []);
  return out;
}

/**
 * Validates a model of any version, without looking at its datasets. Answers with all the problems,
 * each with its path and its reason, or with the model in the current version. It is what whoever
 * saves calls, before `checkDataModelDatasets`.
 */
export function validateDataModel(raw: unknown): DataModelValidation {
  const refuse = (problems: readonly DataModelProblem[]): DataModelValidation => ({
    ok: false,
    problems: finishProblems(problems),
  });
  const whole = (reason: DataModelProblemReason, params: Record<string, ProblemParam> = {}) =>
    refuse([{ path: "", reason, params }]);
  let text: string | undefined;
  try {
    text = JSON.stringify(raw);
  } catch {
    // A cycle, a BigInt or more nesting than fits.
    return whole("not_json");
  }
  if (new TextEncoder().encode(text ?? "").length > DATA_MODEL_MAX_BYTES) {
    return whole("document_too_large", { maximum: DATA_MODEL_MAX_BYTES });
  }
  const sizes = mapSizeProblems(raw);
  if (sizes.length > 0) return refuse(sizes);
  const structure = checkDocumentStructure(dataModelDocument, raw);
  if (!structure.ok) return refuse(structure.problems);
  // With the structure broken, the cross rules would have to guess.
  const problems = [...textProblems(raw), ...checkDataModel(structure.value)];
  if (problems.length > 0) return refuse(problems);
  return { ok: true, model: structure.value, upgradedFrom: structure.upgradedFrom };
}

// ── Against the datasets ───────────────────────────────────────────────────────────────

const NUMBERS: readonly DatasetColumnType[] = ["integer", "decimal", "float"];
const DAYS: readonly DatasetColumnType[] = ["date", "datetime"];
const ORDERED: readonly DatasetColumnType[] = [...NUMBERS, ...DAYS, "text", "boolean", "time"];
/**
 * Those that can be compared for equality without doubt. A `float` cannot: two calculations of the
 * same thing differ in the last digit, and the row would be left without a match.
 */
const COMPARABLE: readonly DatasetColumnType[] = [
  "text",
  "integer",
  "decimal",
  "boolean",
  "date",
  "datetime",
  "time",
];
/** Those that can be grouped, and counted without repeats. */
const GROUPABLE: readonly DatasetColumnType[] = [...COMPARABLE, "float"];

type ColumnAggregation = (typeof FIELD_AGGREGATIONS)[number];

const isCount = (agg: string) =>
  agg === "count" || agg === "count_distinct" || agg === "count_rows";

/** The types an aggregation is valid on. With number format, the result has to be one. */
function aggregable(agg: ColumnAggregation, asNumber: boolean): readonly DatasetColumnType[] {
  if (agg === "count") return DATASET_COLUMN_TYPES;
  if (agg === "count_distinct") return GROUPABLE;
  if (agg === "sum" || agg === "avg" || asNumber) return NUMBERS;
  return ORDERED;
}

/**
 * What can be named in a formula. Whether the type works for that calculation is said by the
 * formula.
 */
const IN_FORMULA: readonly DatasetColumnType[] = DATASET_COLUMN_TYPES.filter(
  (type) => type !== "binary",
);

/** The table of the column that a measure puts together. */
export const dataModelColumnTable = (measure: DataModelAggregateMeasure): string =>
  ("columnTable" in measure.value ? measure.value.columnTable : undefined) ?? measure.table;

/**
 * What a measure that puts together a column delivers: its type, and what it is in according to the
 * column. `null` if the column is not known, because its dataset is not there.
 */
function aggregateResult(
  measure: DataModelAggregateMeasure,
  columnOf: (table: string, name: string) => DatasetColumn | undefined,
): DatasetColumn | null {
  const { value } = measure;
  if (isCount(value.agg) || !("column" in value)) return plainColumn("", "integer");
  const column = columnOf(dataModelColumnTable(measure), value.column);
  if (!column) return null;
  // The average of integers has decimals.
  return value.agg === "avg" && column.type === "integer" ? { ...column, type: "decimal" } : column;
}

/**
 * Whether what the model measures can be cut by the common date: it is declared, and some table says
 * which one is its date. `time` stays when the last table with a date leaves, so it is not enough.
 */
export const hasCommonDate = (model: DataModel): boolean =>
  model.time !== undefined &&
  Object.values(model.tables).some((table) => "date" in table && table.date !== undefined);

/**
 * The model's datasets, without repeats and in order: those that have to be fetched to check it.
 */
export function dataModelDatasetIds(model: DataModel): string[] {
  return [...new Set(Object.values(model.tables).map((table) => table.datasetId))].sort();
}

function parameterValueFits(parameter: DatasetParameter, value: unknown): boolean {
  const isDay = (item: unknown) => typeof item === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item);
  switch (parameter.type) {
    case "text":
      return typeof value === "string";
    case "number":
      return typeof value === "number";
    case "boolean":
      return typeof value === "boolean";
    case "date":
      return isDay(value);
    case "date_range":
      return Array.isArray(value) && value.length === 2 && value.every(isDay);
    case "list": {
      const item = parameter.itemType === "text" ? "string" : "number";
      return Array.isArray(value) && value.every((one) => typeof one === item);
    }
    case "choice":
      return parameter.options.some((option) => option.value === value);
  }
}

/** Whether the parameter already has a value that does not change with the day it is asked on. */
function hasFixedDefault(parameter: DatasetParameter): boolean {
  if (parameter.default === null) return !parameter.required;
  if (parameter.type === "date" || parameter.type === "date_range") {
    return parameter.default.kind === "fixed";
  }
  return true;
}

export interface DataModelDatasetCheck {
  /** What depends on each one is not delivered. */
  readonly problems: readonly DataModelProblem[];
  /** They do not prevent saving or computing. */
  readonly warnings: readonly DataModelProblem[];
  /**
   * Of each measure by formula without problems, what each part is: whoever computes it needs it.
   */
  readonly formulas: ModelFormulaKinds;
}

/**
 * Checks an already valid model against the datasets it names: that each column is still there and
 * works for what it is used for, and that no parameter is left loose. `datasets` goes by id; a
 * missing one is a problem of each table that uses it, not an error.
 *
 * That a dataset uses variables of the person is not seen here: it is in the text of its query, and
 * whoever has it looks at it.
 */
export function checkDataModelDatasets(
  model: DataModel,
  datasets: ReadonlyMap<string, Pick<DatasetDefinition, "columns" | "parameters">>,
  /** The workspace currency: that of an amount nobody names (ADR 0223). */
  workspaceCurrency: string | null = null,
): DataModelDatasetCheck {
  const problems: DataModelProblem[] = [];
  const warnings: DataModelProblem[] = [];
  const bad = reporter(problems);

  const columnsOf = new Map<string, Map<string, DatasetColumn | "twice">>();
  for (const [name, table] of Object.entries(model.tables)) {
    const dataset = datasets.get(table.datasetId);
    if (!dataset) {
      bad(["tables", name, "datasetId"], "unknown_dataset", { id: table.datasetId });
      continue;
    }
    const byName = new Map<string, DatasetColumn | "twice">();
    for (const one of dataset.columns) byName.set(one.name, byName.has(one.name) ? "twice" : one);
    columnsOf.set(name, byName);
    const parameters = new Map(dataset.parameters.map((one) => [one.name, one]));
    for (const [key, value] of Object.entries(table.params ?? {})) {
      const parameter = parameters.get(key);
      const path = ["tables", name, "params", key];
      if (!parameter) bad(path, "unknown_parameter", { name: key });
      else if (!parameterValueFits(parameter, value)) {
        bad(path, "wrong_parameter_type", { expected: parameter.type });
      }
    }
    for (const parameter of dataset.parameters) {
      if (own(table.params, parameter.name) === undefined && !hasFixedDefault(parameter)) {
        bad(["tables", name, "params", parameter.name], "parameter_needs_value", {
          name: parameter.name,
        });
      }
    }
  }

  /**
   * The column, if it appears exactly once and its type works. The missing table was already
   * reported.
   */
  const use = (
    table: string,
    name: string,
    path: Path,
    expected: readonly DatasetColumnType[],
  ): DatasetColumn | undefined => {
    const columns = columnsOf.get(table);
    if (!columns) return undefined;
    const found = columns.get(name);
    if (!found) bad(path, "unknown_column", { table, column: name });
    else if (found === "twice") bad(path, "ambiguous_column", { table, column: name });
    else if (!expected.includes(found.type)) {
      bad(path, "wrong_column_type", { table, column: name, expected, actual: found.type });
    } else return found;
    return undefined;
  };
  /**
   * An `instant` is a moment with its time; with hourly detail, the column has to bring the hours.
   */
  const dayTypes = (kind: DataModelDateKind, grain = "day"): readonly DatasetColumnType[] =>
    kind === "instant" || grain === "hour" ? ["datetime"] : DAYS;
  const { kindOf } = declaredDateKinds(model);
  /** A `datetime` can be the business time or a moment: a person says which, it is not assumed. */
  const declared = (table: string, found: DatasetColumn | undefined, path: Path) => {
    if (found?.type === "datetime" && !kindOf(table, found.name)) {
      bad(path, "date_kind_required", { table, column: found.name });
    }
  };

  for (const [name, table] of Object.entries(model.tables)) {
    const at = ["tables", name];
    table.key?.forEach((one, i) => {
      use(name, one, [...at, "key", i], COMPARABLE);
    });
    if (table.date) {
      const { column: day, kind, grain } = table.date;
      use(name, day, [...at, "date", "column"], dayTypes(kind, grain));
    }
    if (table.kind !== "rows") continue;
    for (const [other, date] of Object.entries(table.otherDates ?? {})) {
      const path = [...at, "otherDates", other, "column"];
      use(name, date.column, path, dayTypes(date.kind, date.grain));
    }
  }
  for (const [name, relation] of Object.entries(model.relations)) {
    const at = ["relations", name];
    relation.on.forEach((pair, i) => {
      const left = use(relation.from, pair.from, [...at, "on", i, "from"], COMPARABLE);
      const right = use(relation.to, pair.to, [...at, "on", i, "to"], COMPARABLE);
      // Integer and decimal are compared by their value. A text with digits is not a number.
      const family = (type: DatasetColumnType) => (NUMBERS.includes(type) ? "number" : type);
      if (left && right && family(left.type) !== family(right.type)) {
        bad([...at, "on", i], "join_types_differ", { left: left.type, right: right.type });
      }
      // Without declaring either, they are compared as they are. With only one, it is not known
      // whether they are the same.
      if (kindOf(relation.to, pair.to)) declared(relation.from, left, [...at, "on", i, "from"]);
      if (kindOf(relation.from, pair.from)) declared(relation.to, right, [...at, "on", i, "to"]);
    });
    if (relation.validity) {
      const { since, until, kind, at: moment } = relation.validity;
      use(relation.to, since, [...at, "validity", "since"], dayTypes(kind));
      use(relation.to, until, [...at, "validity", "until"], dayTypes(kind));
      const path = [...at, "validity", "at", "column"];
      use(relation.from, moment.column, path, dayTypes(moment.kind));
    }
  }
  for (const [name, dimension] of Object.entries(model.dimensions)) {
    const expected = dimension.date ? dayTypes(dimension.date) : GROUPABLE;
    const at = ["dimensions", name];
    const found = use(dimension.table, dimension.column, [...at, "column"], expected);
    declared(dimension.table, found, [...at, "date"]);
    const { orderBy } = dimension;
    // A date is fine as it comes: two are only told which goes first.
    if (orderBy !== undefined) use(dimension.table, orderBy, [...at, "orderBy"], ORDERED);
  }
  for (const [name, measure] of Object.entries(model.measures)) {
    if (isFormulaMeasure(measure)) continue;
    const at = ["measures", name];
    const { value, format } = measure;
    if (value.agg !== "count_rows") {
      const table = dataModelColumnTable(measure);
      const expected = aggregable(value.agg, format !== undefined);
      const found = use(table, value.column, [...at, "value", "column"], expected);
      // The first or the last is shown as a date: one has to know how to read it.
      if (value.agg === "min" || value.agg === "max") {
        declared(table, found, [...at, "value", "column"]);
      }
      if (found?.format === "currency" && !isCount(value.agg) && format?.kind !== "currency") {
        reporter(warnings)([...at, "format"], "currency_not_declared", {
          table,
          column: value.column,
        });
      }
    }
    if (format?.kind === "currency" && format.currency.kind === "column") {
      format.currency.columns.forEach((source, i) => {
        const path = [...at, "format", "currency", "columns", i, "column"];
        use(source.table, source.column, path, ["text"]);
      });
    }
  }
  const failed = new Set(problems.map((one) => one.path.split("/").slice(0, 3).join("/")));
  const formulas = checkModelFormulaKinds(model, {
    bad,
    warn: reporter(warnings),
    ...routesOf(model, bad),
    column: (table, name, path, types = IN_FORMULA) => {
      const found = use(table, name, path, types);
      declared(table, found, path);
      return found;
    },
    aggregate: (name, measure) => {
      // Its own ones were already checked above.
      if (failed.has(jsonPointer(["measures", name]))) return null;
      return aggregateResult(measure, (table, column) => {
        const found = columnsOf.get(table)?.get(column);
        return found === "twice" ? undefined : found;
      });
    },
    workspaceCurrency,
  });
  const calendar = model.time?.calendar;
  if (calendar) {
    const at = ["time", "calendar"];
    use(calendar.table, calendar.dayColumn, [...at, "dayColumn"], ["date"]);
    calendar.levels.forEach((level, i) => {
      const path = [...at, "levels", i, "column"];
      declared(calendar.table, use(calendar.table, level.column, path, COMPARABLE), path);
    });
  }
  if (model.rates) {
    const { table, dateColumn: day, dateKind, currencyColumn, valueColumn } = model.rates;
    use(table, day, ["rates", "dateColumn"], dayTypes(dateKind));
    use(table, currencyColumn, ["rates", "currencyColumn"], ["text"]);
    use(table, valueColumn, ["rates", "valueColumn"], NUMBERS);
  }
  return {
    problems: finishProblems(problems),
    warnings: finishProblems(warnings),
    formulas,
  };
}

/**
 * Gives a model its version. Throws if it does not fit the schema; the rest belongs to `validateDataModel`.
 */
export const serializeDataModel = (model: DataModel) => dataModelDocument.serialize(model);
