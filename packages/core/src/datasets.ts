/**
 * Dataset: a saved query that pages and the agent consume. This file defines what goes with the
 * query text in each version: the declared parameters and the result schema. It is a saved
 * document, with its schema version (ADR 0005), and the editor, the query engine and the agent all
 * read it the same way.
 *
 * The query text does not go here: it is stored apart, as text, so that it can be searched.
 *
 * The schemas are plain, with no validations with functions: the frozen copy of each version
 * describes them in full. What a plain schema cannot say (names that do not repeat, a default value
 * that does not fit its type, a minimum higher than the maximum) is checked by
 * `checkDatasetDefinition`, which is called when saving.
 */
import { z } from "zod";
import { DATASET_COLUMN_NAME_MAX_LENGTH } from "./dataset-limits";
import { defineDocument } from "./documents";
import { DATASET_COLUMN_MAX_DECIMALS, DATASET_COLUMN_UNIT_MAX_LENGTH } from "./format";
import { dateOf } from "./formula/dates";
import { formulaNodeSchema } from "./formula/node-schema";
import { isKnownTimeZone, isZoneName } from "./zone-clock";

// ── Limits ─────────────────────────────────────────────────────────────────────────────

export const DATASET_NAME_MAX_LENGTH = 120;
export const DATASET_DESCRIPTION_MAX_LENGTH = 1000;
export const DATASET_NOTE_MAX_LENGTH = 500;
/** Maximum length of a query text. More than this is not a query, it is a file. */
export const DATASET_QUERY_MAX_LENGTH = 100_000;
export const DATASET_FOLDER_MAX_DEPTH = 4;
export const DATASET_FOLDER_SEGMENT_MAX_LENGTH = 60;
export const DATASET_MAX_PARAMETERS = 50;
export const DATASET_MAX_COLUMNS = 1000;
export { DATASET_COLUMN_NAME_MAX_LENGTH };

const MAX_OPTIONS = 200;
const MAX_LIST_ITEMS = 100;
const TEXT_MAX = 1000;

/** The names the server fills the context variables with: they are not declared. */
export const RESERVED_PARAMETER_NAMES = ["user", "workspace", "now"] as const;

// ── Declared parameters ────────────────────────────────────────────────────────────────

export const DATASET_PARAMETER_TYPES = [
  "text",
  "number",
  "boolean",
  "date",
  "date_range",
  "list",
  "choice",
] as const;
export type DatasetParameterType = (typeof DATASET_PARAMETER_TYPES)[number];

/** It is written `{{name}}` in the query: lowercase letters, digits and underscore. */
const nameSchema = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "must be a plain lowercase name");
const labelSchema = z.string().min(1).max(80).nullable();
const dateText = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "must be YYYY-MM-DD");
const nullableInt = z.number().int().min(0).max(1_000_000).nullable();
const nullableNumber = z.number().min(-1e15).max(1e15).nullable();

/** A default date: fixed or relative to today, in the workspace's time zone. */
export const DATE_PRESETS = ["today", "yesterday"] as const;
const dateDefaultSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("fixed"), value: dateText }),
  z.strictObject({ kind: z.literal("relative"), preset: z.enum(DATE_PRESETS) }),
]);

/**
 * A default range: fixed, or relative to today. Relative ones are resolved in the workspace's time
 * zone and reach the query as two concrete dates. `days` only counts with `last_days`, and goes
 * empty in the others.
 */
export const RANGE_PRESETS = [
  "today",
  "yesterday",
  "last_days",
  "this_week",
  "this_month",
  "this_year",
] as const;
/**
 * The ranges of a page: those of a parameter and the ones that end today (ADR 0469). A parameter of a
 * dataset does not take them yet.
 */
export const PAGE_RANGE_PRESETS = [
  ...RANGE_PRESETS,
  "week_to_date",
  "month_to_date",
  "year_to_date",
] as const;
const rangeDefaultSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("fixed"), from: dateText, to: dateText }),
  z.strictObject({
    kind: z.literal("relative"),
    preset: z.enum(RANGE_PRESETS),
    days: z.number().int().min(1).max(3660).nullable(),
    /** `false`: the current period. `true`: the previous one of equal length (last week, ...). */
    previous: z.boolean(),
  }),
]);

const optionSchema = z.strictObject({
  value: z.string().min(1).max(200),
  label: z.string().min(1).max(100).nullable(),
});

const common = { name: nameSchema, label: labelSchema, required: z.boolean() };

const textParameter = z.strictObject({
  ...common,
  type: z.literal("text"),
  default: z.string().max(TEXT_MAX).nullable(),
  validation: z.strictObject({
    minLength: nullableInt,
    maxLength: nullableInt,
  }),
});
const numberParameter = z.strictObject({
  ...common,
  type: z.literal("number"),
  default: nullableNumber,
  validation: z.strictObject({
    min: nullableNumber,
    max: nullableNumber,
    integer: z.boolean(),
  }),
});
const booleanParameter = z.strictObject({
  ...common,
  type: z.literal("boolean"),
  default: z.boolean().nullable(),
});
const dateParameter = z.strictObject({
  ...common,
  type: z.literal("date"),
  default: dateDefaultSchema.nullable(),
  validation: z.strictObject({ min: dateText.nullable(), max: dateText.nullable() }),
});
const dateRangeFields = {
  ...common,
  type: z.literal("date_range"),
  default: rangeDefaultSchema.nullable(),
  validation: z.strictObject({ maxDays: z.number().int().min(1).max(36_600).nullable() }),
};
const listParameter = z.strictObject({
  ...common,
  type: z.literal("list"),
  itemType: z.enum(["text", "number"]),
  default: z
    .array(z.union([z.string().max(TEXT_MAX), z.number().min(-1e15).max(1e15)]))
    .max(MAX_LIST_ITEMS)
    .nullable(),
  validation: z.strictObject({
    maxItems: z.number().int().min(1).max(MAX_LIST_ITEMS).nullable(),
  }),
});
const choiceParameter = z.strictObject({
  ...common,
  type: z.literal("choice"),
  options: z.array(optionSchema).min(1).max(MAX_OPTIONS),
  default: z.string().max(200).nullable(),
});

/**
 * A parameter as the query engine reads it: name, type, default value and limits. It is the
 * parameter of versions 1 and 2 of the definition, and the one that long queries store and one-off
 * queries ask for: nothing the engine needs changed in version 3.
 */
export const queryParameterSchema = z.discriminatedUnion("type", [
  textParameter,
  numberParameter,
  booleanParameter,
  dateParameter,
  z.strictObject(dateRangeFields),
  listParameter,
  choiceParameter,
]);

export type QueryParameter = z.output<typeof queryParameterSchema>;

/**
 * A parameter of the dataset definition, version 3 (ADR 0176). The date range adds `column`: the
 * result column that brings the date the range filters, or the stretch that comes out of it (the
 * week, the month). `null`: it is not known, and a period comparison cannot be done over a date
 * series, only over totals. Whoever writes the query knows it: that is why it goes in the dataset
 * and not in the page.
 */
export const datasetParameterSchema = z.discriminatedUnion("type", [
  textParameter,
  numberParameter,
  booleanParameter,
  dateParameter,
  z.strictObject({
    ...dateRangeFields,
    column: z.string().min(1).max(DATASET_COLUMN_NAME_MAX_LENGTH).nullable(),
  }),
  listParameter,
  choiceParameter,
]);

export type DatasetParameter = z.output<typeof datasetParameterSchema>;

/** What the engine reads from a parameter: the same one, without what only the definition says. */
export function queryParameterOf(parameter: DatasetParameter): QueryParameter {
  if (parameter.type !== "date_range") return parameter;
  const { column: _column, ...rest } = parameter;
  return rest;
}

// ── Result schema ──────────────────────────────────────────────────────────────────────

/**
 * The common types of the connector contract. They are repeated here because `core` imports nobody;
 * a test of the app checks that they stay the same.
 */
export const DATASET_COLUMN_TYPES = [
  "text",
  "integer",
  "decimal",
  "float",
  "boolean",
  "date",
  "datetime",
  "time",
  "json",
  "binary",
] as const;
export type DatasetColumnType = (typeof DATASET_COLUMN_TYPES)[number];

/**
 * How a column's value is shown. It only says the form: the currency, the language and the time
 * zone come from the workspace configuration when it is shown (nothing is fixed here).
 */
export const DATASET_COLUMN_FORMATS = [
  "number",
  "percent",
  "currency",
  "date",
  "datetime",
  /** Number without a thousands separator: a year, a code. */
  "plain",
] as const;
export type DatasetColumnFormat = (typeof DATASET_COLUMN_FORMATS)[number];

/** A column is a dimension (it is grouped, filtered) or a measure (it is added up, averaged). */
export const DATASET_COLUMN_ROLES = ["dimension", "measure"] as const;
export type DatasetColumnRole = (typeof DATASET_COLUMN_ROLES)[number];

export const DATASET_COLUMN_LABEL_MAX_LENGTH = 80;

/** The column as the source gave it, version 1 of the document. */
const datasetColumnV1Schema = z.strictObject({
  name: z.string().min(1).max(DATASET_COLUMN_NAME_MAX_LENGTH),
  type: z.enum(DATASET_COLUMN_TYPES),
});

/** The column of versions 2 and 3: their formats back then, without currency or unit. */
const datasetColumnV2Schema = z.strictObject({
  name: z.string().min(1).max(DATASET_COLUMN_NAME_MAX_LENGTH),
  type: z.enum(DATASET_COLUMN_TYPES),
  label: z.string().min(1).max(DATASET_COLUMN_LABEL_MAX_LENGTH).nullable(),
  format: z.enum(["number", "percent", "currency", "date", "datetime"]).nullable(),
  decimals: z.number().int().min(0).max(DATASET_COLUMN_MAX_DECIMALS).nullable(),
  role: z.enum(DATASET_COLUMN_ROLES),
});

const datasetColumnV4Schema = z.strictObject({
  /** Name as the source gives it (see `normalizeResultColumns` for empty and long ones). */
  name: z.string().min(1).max(DATASET_COLUMN_NAME_MAX_LENGTH),
  type: z.enum(DATASET_COLUMN_TYPES),
  /** What the column is called for whoever looks; empty, the name is shown. */
  label: z.string().min(1).max(DATASET_COLUMN_LABEL_MAX_LENGTH).nullable(),
  /** Empty, it is shown according to the type. */
  format: z.enum(DATASET_COLUMN_FORMATS).nullable(),
  /** Decimals a number is shown with; empty, whatever it brings. */
  decimals: z.number().int().min(0).max(DATASET_COLUMN_MAX_DECIMALS).nullable(),
  /**
   * The currency of an amount (ISO 4217); empty, the workspace's. Only with the `currency` format.
   */
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable(),
  /**
   * What a number is measured in (`kg`, `km`, `cajas`), written by whoever edits. Only with
   * `number`.
   */
  unit: z.string().min(1).max(DATASET_COLUMN_UNIT_MAX_LENGTH).nullable(),
  role: z.enum(DATASET_COLUMN_ROLES),
});
/** Calendar units of points already produced by the dataset (ADR 0335). */
export const DATASET_DATE_UNITS = ["day", "week", "month", "quarter", "year"] as const;
const datasetColumnV6Schema = datasetColumnV4Schema.extend({
  dateUnit: z.enum(DATASET_DATE_UNITS).optional(),
});
export const datasetColumnSchema = datasetColumnV6Schema.extend({
  /**
   * What the column is calculated with (ADR 0520); without it, the query brings it. What it can name and its
   * type are checked by `checkCalculatedColumns`.
   */
  formula: formulaNodeSchema.optional(),
});
export type DatasetColumn = z.output<typeof datasetColumnSchema>;

const NUMERIC_TYPES: readonly DatasetColumnType[] = ["integer", "decimal", "float"];
const DATE_TYPES: readonly DatasetColumnType[] = ["date", "datetime"];

/** Numbers are measures by default; everything else, dimensions. */
export function defaultColumnRole(type: DatasetColumnType): DatasetColumnRole {
  return NUMERIC_TYPES.includes(type) ? "measure" : "dimension";
}

/** A column without settings: what comes out of measuring a result. */
export function plainColumn(name: string, type: DatasetColumnType): DatasetColumn {
  return {
    name,
    type,
    label: null,
    format: null,
    decimals: null,
    currency: null,
    unit: null,
    role: defaultColumnRole(type),
  };
}

/** Does this format make sense for this type? A number is not shown as a date. */
export function formatFitsType(format: DatasetColumnFormat, type: DatasetColumnType): boolean {
  if (format === "date") return DATE_TYPES.includes(type);
  if (format === "datetime") return type === "datetime";
  return NUMERIC_TYPES.includes(type);
}

/** The number formats: the only ones decimals are valid with. */
export function isNumberFormat(format: DatasetColumnFormat): boolean {
  return format === "number" || format === "percent" || format === "currency" || format === "plain";
}

// ── The document ───────────────────────────────────────────────────────────────────────

const datasetDefinitionV1Schema = z.strictObject({
  parameters: z.array(queryParameterSchema).max(DATASET_MAX_PARAMETERS),
  /** Columns of the last measured result. Empty as long as none has been measured. */
  columns: z.array(datasetColumnV1Schema).max(DATASET_MAX_COLUMNS),
});

/**
 * Version 2 (task 14): each column carries its settings (label, format, decimals and whether it is
 * a dimension or a measure).
 */
const datasetDefinitionV2Schema = z.strictObject({
  parameters: z.array(queryParameterSchema).max(DATASET_MAX_PARAMETERS),
  /** Columns of the last measured result. Empty as long as none has been measured. */
  columns: z.array(datasetColumnV2Schema).max(DATASET_MAX_COLUMNS),
});

/**
 * Version 3 (ADR 0176): each date range says which result column brings the date it filters
 * (`column`).
 */
const datasetDefinitionV3Schema = z.strictObject({
  parameters: z.array(datasetParameterSchema).max(DATASET_MAX_PARAMETERS),
  /** Columns of the last measured result. Empty as long as none has been measured. */
  columns: z.array(datasetColumnV2Schema).max(DATASET_MAX_COLUMNS),
});

/**
 * Version 4 (ADR 0223): each column says its currency or its unit, and adds the number without a
 * thousands separator.
 */
const datasetDefinitionV4Schema = z.strictObject({
  parameters: z.array(datasetParameterSchema).max(DATASET_MAX_PARAMETERS),
  /** Columns of the last measured result. Empty as long as none has been measured. */
  columns: z.array(datasetColumnV4Schema).max(DATASET_MAX_COLUMNS),
});

// ── Datasets that read from others (F4 task 4, ADR 0275) ───────────────────────────────

export const DATASET_MAX_REFERENCES = 50;
/** The length of a table name in the store, in bytes: it is that of the database. */
export const DATASET_REFERENCE_NAME_MAX_BYTES = 63;

/**
 * The name a query reads another dataset by: it is written like a table, without quotes, with the
 * letters of any language. No capitals, because the database turns them into lowercase. The saved
 * document admits what the database takes as a name; what can be chosen is checked by
 * `checkDatasetDefinition` when saving (a document cannot store rules with Unicode marks).
 */
export const DATASET_REFERENCE_NAME_PATTERN = /^[a-z_\u0080-\uFFFF][a-z0-9_\u0080-\uFFFF]{0,62}$/;
const REFERENCE_NAME_LETTERS = /^[\p{Ll}\p{Lm}\p{Lo}_][\p{Ll}\p{Lm}\p{Lo}\p{M}\p{Nd}_]*$/u;

const datasetIdSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const columnNameSchema = z.string().min(1).max(DATASET_COLUMN_NAME_MAX_LENGTH);

export const datasetReferenceSchema = z.strictObject({
  name: z.string().regex(DATASET_REFERENCE_NAME_PATTERN, "must be a plain lowercase name"),
  datasetId: datasetIdSchema,
});
export type DatasetReference = z.output<typeof datasetReferenceSchema>;

/** The zone an instant was cut with, by its name; `null` if it was a date or a clock time. */
const cutZoneSchema = z.string().min(1).max(64).nullable();

/**
 * How the date of a column of a summary was cut: the level and the calendar it was cut with.
 * Nothing is taken for granted, because another week or another fiscal year give other figures. The
 * column's value is the first day of the period (with `hour`, the hour).
 */
export const datasetSummaryCutSchema = z.discriminatedUnion("grain", [
  z.strictObject({ grain: z.literal("hour"), zone: cutZoneSchema }),
  z.strictObject({ grain: z.literal("day"), zone: cutZoneSchema }),
  z.strictObject({
    grain: z.literal("week"),
    /** 1 Monday ... 7 Sunday. */
    weekStart: z.number().int().min(1).max(7),
    zone: cutZoneSchema,
  }),
  z.strictObject({ grain: z.literal("month"), zone: cutZoneSchema }),
  z.strictObject({
    grain: z.literal("quarter"),
    /** Month in which the year starts, 1 to 12: the quarters come from it. */
    yearStartMonth: z.number().int().min(1).max(12),
    zone: cutZoneSchema,
  }),
  z.strictObject({
    grain: z.literal("year"),
    yearStartMonth: z.number().int().min(1).max(12),
    zone: cutZoneSchema,
  }),
]);
export type DatasetSummaryCut = z.output<typeof datasetSummaryCutSchema>;

/**
 * What a column of a summary brings. `group`: a detail column it is grouped by (a date, besides,
 * with how it was cut; `null`, as is). The rest is a calculation over a detail column. The average
 * is not stored: the sum and the count are stored. `count` without a detail column counts the rows
 * of each group.
 */
export const datasetSummaryColumnSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("group"),
    column: columnNameSchema,
    source: columnNameSchema,
    cut: datasetSummaryCutSchema.nullable(),
  }),
  z.strictObject({ kind: z.literal("sum"), column: columnNameSchema, source: columnNameSchema }),
  z.strictObject({ kind: z.literal("min"), column: columnNameSchema, source: columnNameSchema }),
  z.strictObject({ kind: z.literal("max"), column: columnNameSchema, source: columnNameSchema }),
  z.strictObject({
    kind: z.literal("count"),
    column: columnNameSchema,
    source: columnNameSchema.nullable(),
  }),
]);
export type DatasetSummaryColumn = z.output<typeof datasetSummaryColumnSchema>;

/**
 * Which dataset this one summarizes, and what each column brings. The columns that are not named say
 * nothing.
 */
export const datasetSummaryOfSchema = z.strictObject({
  datasetId: datasetIdSchema,
  columns: z.array(datasetSummaryColumnSchema).min(1).max(DATASET_MAX_COLUMNS),
});
export type DatasetSummaryOf = z.output<typeof datasetSummaryOfSchema>;

/**
 * Version 5 (F4 task 4, ADR 0275): the dataset can read from other saved datasets (`references`,
 * each with the table name it is written with in the query) and declare itself a summary of one
 * (`summaryOf`).
 */
const datasetDefinitionV5Schema = z.strictObject({
  parameters: z.array(datasetParameterSchema).max(DATASET_MAX_PARAMETERS),
  /** Columns of the last measured result. Empty as long as none has been measured. */
  columns: z.array(datasetColumnV4Schema).max(DATASET_MAX_COLUMNS),
  /** Empty in a dataset that queries a connection. */
  references: z.array(datasetReferenceSchema).max(DATASET_MAX_REFERENCES),
  summaryOf: datasetSummaryOfSchema.nullable(),
});

/** Version 6: only a confirmed date unit belongs to the definition. */
const datasetDefinitionV6Schema = datasetDefinitionV5Schema.extend({
  columns: z.array(datasetColumnV6Schema).max(DATASET_MAX_COLUMNS),
});

/** Version 7 (ADR 0520): a column can be calculated with a formula. They go after those of the query. */
export const datasetDefinitionSchema = datasetDefinitionV5Schema.extend({
  columns: z.array(datasetColumnSchema).max(DATASET_MAX_COLUMNS),
});

export type DatasetDefinition = z.output<typeof datasetDefinitionSchema>;

/** From 1 to 2: the columns stay the same and start without settings. */
function upgradeDefinitionV1(previous: unknown): unknown {
  const old = datasetDefinitionV1Schema.parse(previous);
  return {
    ...old,
    columns: old.columns.map((c) => {
      const { currency: _currency, unit: _unit, ...column } = plainColumn(c.name, c.type);
      return column;
    }),
  };
}

/**
 * From 2 to 3: every date range starts without a column (`column: null`). Nobody said it, and
 * guessing it from the type or the name would be assuming just what version 3 comes not to assume.
 * With `null`, a period comparison still compares totals, and refuses date series
 * (`date_dimension_unproven`) until whoever writes the query chooses the column.
 */
function upgradeDefinitionV2(previous: unknown): unknown {
  const old = datasetDefinitionV2Schema.parse(previous);
  return {
    ...old,
    parameters: old.parameters.map((p) => (p.type === "date_range" ? { ...p, column: null } : p)),
  };
}

/** From 3 to 4: no column says currency or unit, so they are written as before. */
function upgradeDefinitionV3(previous: unknown): unknown {
  const old = datasetDefinitionV3Schema.parse(previous);
  return { ...old, columns: old.columns.map((c) => ({ ...c, currency: null, unit: null })) };
}

/**
 * From 4 to 5: every earlier dataset queries its connection and does not declare itself a summary
 * of anything.
 */
function upgradeDefinitionV4(previous: unknown): unknown {
  const old = datasetDefinitionV4Schema.parse(previous);
  return { ...old, references: [], summaryOf: null };
}

export const datasetDefinitionDocument = defineDocument({
  kind: "dataset-definition",
  versions: {
    1: datasetDefinitionV1Schema,
    2: datasetDefinitionV2Schema,
    3: datasetDefinitionV3Schema,
    4: datasetDefinitionV4Schema,
    5: datasetDefinitionV5Schema,
    6: datasetDefinitionV6Schema,
    7: datasetDefinitionSchema,
  },
  current: datasetDefinitionSchema,
  upgrades: {
    1: upgradeDefinitionV1,
    2: upgradeDefinitionV2,
    3: upgradeDefinitionV3,
    4: upgradeDefinitionV4,
    // The optional declaration stays absent on every old column.
    5: (previous) => datasetDefinitionV5Schema.parse(previous),
    6: (previous) => datasetDefinitionV6Schema.parse(previous),
  },
});

export function emptyDatasetDefinition(): DatasetDefinition {
  return { parameters: [], columns: [], references: [], summaryOf: null };
}

// ── Checking what the schema does not say ──────────────────────────────────────────────

export interface DatasetProblem {
  /** Where: `parameters[2].default`, `columns`, ... */
  path: string;
  /** What is wrong, in a short key. */
  problem: string;
}

function isRealDate(text: string): boolean {
  const [y, m, d] = text.split("-").map(Number);
  return y !== undefined && m !== undefined && d !== undefined && dateOf(y, m, d) !== null;
}

function orderedPair(a: number | null, b: number | null): boolean {
  return a === null || b === null || a <= b;
}

function checkParameter(p: QueryParameter, at: string, out: DatasetProblem[]): void {
  const bad = (path: string, problem: string) => out.push({ path: `${at}.${path}`, problem });
  switch (p.type) {
    case "text": {
      const { minLength, maxLength } = p.validation;
      if (!orderedPair(minLength, maxLength)) bad("validation", "min_above_max");
      if (p.default !== null) {
        if (minLength !== null && p.default.length < minLength) bad("default", "default_invalid");
        else if (maxLength !== null && p.default.length > maxLength)
          bad("default", "default_invalid");
      }
      return;
    }
    case "number": {
      const { min, max, integer } = p.validation;
      if (!orderedPair(min, max)) bad("validation", "min_above_max");
      const d = p.default;
      if (d !== null) {
        if (integer && !Number.isInteger(d)) bad("default", "default_invalid");
        else if ((min !== null && d < min) || (max !== null && d > max)) {
          bad("default", "default_invalid");
        }
      }
      return;
    }
    case "boolean":
      return;
    case "date": {
      const { min, max } = p.validation;
      for (const [key, value] of [
        ["validation.min", min],
        ["validation.max", max],
      ] as const) {
        if (value !== null && !isRealDate(value)) bad(key, "invalid_date");
      }
      if (min !== null && max !== null && min > max) bad("validation", "min_above_max");
      if (p.default?.kind === "fixed") {
        const value = p.default.value;
        if (!isRealDate(value)) bad("default", "invalid_date");
        else if ((min !== null && value < min) || (max !== null && value > max)) {
          bad("default", "default_invalid");
        }
      }
      return;
    }
    case "date_range": {
      const d = p.default;
      const { maxDays } = p.validation;
      if (d?.kind === "fixed") {
        if (!isRealDate(d.from) || !isRealDate(d.to)) bad("default", "invalid_date");
        else if (d.from > d.to) bad("default", "default_invalid");
        else if (maxDays !== null) {
          const days = (Date.parse(d.to) - Date.parse(d.from)) / 86_400_000 + 1;
          if (days > maxDays) bad("default", "default_invalid");
        }
      }
      if (d?.kind === "relative") {
        // `days` is mandatory with `last_days` and is not used with the others.
        if ((d.preset === "last_days") !== (d.days !== null)) bad("default.days", "days_mismatch");
        // A default of more days than the maximum would fail every time it is used.
        else if (d.days !== null && maxDays !== null && d.days > maxDays) {
          bad("default", "default_invalid");
        }
      }
      return;
    }
    case "list": {
      const { maxItems } = p.validation;
      const d = p.default;
      if (d !== null) {
        const wrongType = d.some((item) =>
          p.itemType === "number" ? typeof item !== "number" : typeof item !== "string",
        );
        if (wrongType) bad("default", "default_invalid");
        else if (maxItems !== null && d.length > maxItems) bad("default", "default_invalid");
      }
      return;
    }
    case "choice": {
      const values = p.options.map((o) => o.value);
      if (new Set(values).size !== values.length) bad("options", "duplicate_option");
      if (p.default !== null && !values.includes(p.default)) bad("default", "default_invalid");
      return;
    }
  }
}

/**
 * What a plain schema cannot check about the parameters: names neither repeated nor reserved,
 * default values that fit their type and limits in order. It is what the engine checks before
 * running a query, which does not look at the columns.
 */
export function checkQueryParameters(parameters: readonly QueryParameter[]): DatasetProblem[] {
  const out: DatasetProblem[] = [];
  const seen = new Set<string>();
  const reserved: readonly string[] = RESERVED_PARAMETER_NAMES;
  parameters.forEach((p, index) => {
    const at = `parameters[${index}]`;
    if (reserved.includes(p.name)) out.push({ path: `${at}.name`, problem: "reserved_name" });
    else if (seen.has(p.name)) out.push({ path: `${at}.name`, problem: "duplicate_name" });
    seen.add(p.name);
    checkParameter(p, at, out);
  });
  return out;
}

/**
 * The column of a range (ADR 0176) has to be there, exactly once, among the measured columns, and
 * be a date or a date with time. Without measured columns there is nothing to choose it from: that
 * is also `range_column_missing`. If the query later changes and the column goes, the saved version
 * keeps naming it; the comparison does not find it in the result and refuses the series.
 */
function checkRangeColumn(
  column: string | null,
  columns: readonly DatasetColumn[],
  index: number,
  out: DatasetProblem[],
): void {
  if (column === null) return;
  const path = `parameters[${index}].column`;
  const [found, again] = columns.filter((c) => c.name === column);
  if (found === undefined) out.push({ path, problem: "range_column_missing" });
  else if (again !== undefined) out.push({ path, problem: "range_column_ambiguous" });
  else if (!DATE_TYPES.includes(found.type)) out.push({ path, problem: "range_column_not_date" });
}

/** Table names do not repeat: with two equal ones the query would not know which one it reads. */
function checkReferences(references: readonly DatasetReference[], out: DatasetProblem[]): void {
  const seen = new Set<string>();
  references.forEach((reference, index) => {
    const { name } = reference;
    const bytes = new TextEncoder().encode(name).length;
    if (!REFERENCE_NAME_LETTERS.test(name) || bytes > DATASET_REFERENCE_NAME_MAX_BYTES) {
      out.push({ path: `references[${index}].name`, problem: "bad_name" });
    }
    if (seen.has(reference.name)) {
      out.push({
        path: `references[${index}].name`,
        problem: "duplicate_name",
      });
    }
    seen.add(reference.name);
  });
}

const isNumeric = (type: DatasetColumnType) => NUMERIC_TYPES.includes(type);

/**
 * What a summary declares fits its own measured columns: each one exists exactly once, once named
 * it is not repeated, the date level goes on a date, a sum or a count is a number and there is at
 * least one row count. That the detail columns exist is checked by whoever publishes, who can read
 * them.
 */
function checkSummaryColumns(
  summary: DatasetSummaryOf,
  columns: readonly DatasetColumn[],
  out: DatasetProblem[],
): void {
  const named = new Set<string>();
  let countsRows = false;
  summary.columns.forEach((rule, index) => {
    const at = `summaryOf.columns[${index}]`;
    const bad = (field: string, problem: string) => out.push({ path: `${at}.${field}`, problem });
    const [own, again] = columns.filter((c) => c.name === rule.column);
    if (own === undefined) bad("column", "summary_column_missing");
    else if (again !== undefined) bad("column", "summary_column_ambiguous");
    if (named.has(rule.column)) bad("column", "duplicate_name");
    named.add(rule.column);
    if (rule.kind === "count") {
      if (rule.source === null) countsRows = true;
      if (own !== undefined && !isNumeric(own.type)) bad("column", "summary_not_a_number");
    }
    if (rule.kind === "sum" && own !== undefined && !isNumeric(own.type)) {
      bad("column", "summary_not_a_number");
    }
    if (rule.kind === "group" && rule.cut !== null) {
      if (own !== undefined && !DATE_TYPES.includes(own.type)) {
        bad("cut", "summary_grain_not_date");
      }
      const { zone } = rule.cut;
      if (zone !== null && !(isZoneName(zone) && isKnownTimeZone(zone))) {
        bad("cut.zone", "summary_zone_unknown");
      }
    }
  });
  if (!countsRows)
    out.push({
      path: "summaryOf.columns",
      problem: "summary_without_row_count",
    });
}

/**
 * What a plain schema cannot check about the definition: that of `checkQueryParameters`, the column
 * of each date range, the settings of each column, the table names and what a summary declares.
 * Returns all the problems, not only the first. A mandatory parameter does not need a default
 * value.
 */
export function checkDatasetDefinition(definition: DatasetDefinition): DatasetProblem[] {
  const out = checkQueryParameters(definition.parameters);
  definition.parameters.forEach((p, index) => {
    if (p.type === "date_range") checkRangeColumn(p.column, definition.columns, index, out);
  });
  // The settings of each column have to fit its type (ADR 0038): the screen offers nothing else,
  // but the route receives whatever it is sent.
  definition.columns.forEach((c, index) => {
    const at = `columns[${index}]`;
    if (c.dateUnit !== undefined) {
      if (!DATE_TYPES.includes(c.type))
        out.push({ path: `${at}.dateUnit`, problem: "date_unit_not_date" });
      else if (definition.columns.some((other, i) => i !== index && other.name === c.name)) {
        out.push({ path: `${at}.dateUnit`, problem: "date_unit_ambiguous" });
      }
    }
    if (c.format !== null && !formatFitsType(c.format, c.type)) {
      out.push({ path: `${at}.format`, problem: "format_mismatch" });
    }
    if (c.decimals !== null && (c.format === null || !isNumberFormat(c.format))) {
      out.push({ path: `${at}.decimals`, problem: "decimals_without_number" });
    }
    if (c.currency !== null && c.format !== "currency") {
      out.push({ path: `${at}.currency`, problem: "currency_without_amount" });
    }
    if (c.unit !== null && (c.format !== "number" || hasControlCharacter(c.unit))) {
      out.push({ path: `${at}.unit`, problem: "unit_without_number" });
    }
  });
  checkReferences(definition.references, out);
  if (definition.summaryOf !== null) {
    checkSummaryColumns(definition.summaryOf, definition.columns, out);
  }
  return out;
}

// ── Folders ────────────────────────────────────────────────────────────────────────────

/** C0 and C1 control characters and the Unicode line and paragraph separators. */
function hasControlCharacter(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) {
      return true;
    }
  }
  return false;
}

/**
 * Normalizes a folder: segments separated by `/`, without spaces at the ends or empty ones. Returns
 * `null` if nothing is left (no folder) and `undefined` if it is not valid (too deep, a long
 * segment or one with control characters).
 */
export function normalizeDatasetFolder(raw: string | null): string | null | undefined {
  if (raw === null) return null;
  const segments = raw
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s !== "");
  if (segments.length === 0) return null;
  if (segments.length > DATASET_FOLDER_MAX_DEPTH) return undefined;
  for (const segment of segments) {
    if (segment.length > DATASET_FOLDER_SEGMENT_MAX_LENGTH) return undefined;
    if (hasControlCharacter(segment)) return undefined;
  }
  return segments.join("/");
}
