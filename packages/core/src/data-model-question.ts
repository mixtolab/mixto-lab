/**
 * The question to a data model and its answer (F5a task 1, ADR 0225 point 2). It is the same shape
 * for the screen, the API and an agent's tools. It is not a saved document: it carries no version,
 * and what is omitted is made explicit when it is read (`by: []`, `currency: null`).
 *
 * Filters, order and limit have the same names and work the same as in a widget's shape (ADR 0151
 * and 0160), with the values already resolved: there are no page variables here.
 */
import { z } from "zod";
import {
  DATA_MODEL_MAX_SETS_TOGETHER,
  type DataModel,
  dataModelCurrencySchema,
  dataModelTimeLevels,
} from "./data-model";
import { ownColumnProblems, withOwnColumns } from "./data-model-columns";
import { usesRunning } from "./data-model-formulas";
import type { DatasetColumnFormat, DatasetColumnType } from "./datasets";
import {
  type DocumentProblem,
  finishProblems,
  jsonPointer,
  type ProblemParam,
  problemsFromZod,
  type StructureProblemReason,
} from "./documents-problems";
import {
  COMPARED_PARTS,
  type ComparedPart,
  comparisonSchema,
  FILTER_LIST_OPS,
  FILTER_NULL_OPS,
  FILTER_RANGE_OPS,
  FILTER_SCALAR_OPS,
  isStorableText,
  lookBackSchema,
  modelNameSchema,
  nameSchema,
  PERIOD_LEVELS,
  type PeriodLevel,
  questionColumnsSchema,
  type SHIFT_UNITS,
} from "./page-document";

export const DATA_MODEL_QUESTION_MAX_MEASURES = 50;
export const DATA_MODEL_QUESTION_MAX_BY = 10;
export const DATA_MODEL_QUESTION_MAX_FILTERS = 50;
/** Values of `in`: the same as a list chosen on a page (`SHAPE_LIST_MAX`). */
export const DATA_MODEL_QUESTION_LIST_MAX = 10_000;
const MAX_RELATIONS = 50;
const MAX_SORT = 10;
const MAX_LIMIT = 100_000;

// ── The question ───────────────────────────────────────────────────────────────────────

/** A name of the model or, starting with `_`, that of a column of `columns`. */
const asked = modelNameSchema;
const scalar = z.union([z.string().max(1000), z.number(), z.boolean()]);
const filterSchema = z.discriminatedUnion("op", [
  z.strictObject({ field: asked, op: z.literal([...FILTER_SCALAR_OPS]), value: scalar }),
  z.strictObject({
    field: asked,
    op: z.literal([...FILTER_LIST_OPS]),
    value: z.array(scalar).min(1).max(DATA_MODEL_QUESTION_LIST_MAX),
  }),
  z.strictObject({
    field: asked,
    op: z.literal([...FILTER_RANGE_OPS]),
    value: z.array(scalar).min(2).max(2),
  }),
  z.strictObject({ field: asked, op: z.literal([...FILTER_NULL_OPS]) }),
]);

export const dataModelQuestionSchema = z.strictObject({
  /** The model's id. Its published version answers. */
  model: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
  /**
   * What the model does not declare: a column with how it is used (ADR 0368), or a measure of the
   * page (ADR 0390). They are measures and cuts of this question only.
   */
  columns: questionColumnsSchema.default({}),
  measures: z.array(asked).min(1).max(DATA_MODEL_QUESTION_MAX_MEASURES),
  /**
   * What it is cut by. `level` goes on a date: mandatory on the common one, optional on another.
   */
  by: z
    .array(z.strictObject({ dimension: asked, level: nameSchema.optional() }))
    .max(DATA_MODEL_QUESTION_MAX_BY)
    .default([]),
  /** All of them have to hold. They filter the rows of each table before computing. */
  filters: z.array(filterSchema).max(DATA_MODEL_QUESTION_MAX_FILTERS).default([]),
  /** Only with the rows of those sets of the model: every measure looks at them (ADR 0430). */
  sets: z.array(nameSchema).max(DATA_MODEL_MAX_SETS_TOGETHER).default([]),
  /** Relationships and other dates that are used instead of the default one. */
  relations: z.array(nameSchema).max(MAX_RELATIONS).default([]),
  /** In which currency it is to be seen. `null`: each one in its own, separately. */
  currency: dataModelCurrencySchema.nullable().default(null),
  /** Against which period it is compared: the same as in a widget, including a workspace rule. */
  compare: comparisonSchema.nullable().default(null),
  /**
   * How far the other period goes while this one has not ended (ADR 0312): `same_point`, up to the day
   * that corresponds to today. Without it, whole.
   */
  until: z.literal("same_point").nullable().default(null),
  /**
   * In which periods the sets are looked at (ADR 0467), when they are not those of the figures: one nobody
   * compares can still be of the stores open in both, and a whole history of those open this month.
   * `during`, in which days; without it, in those of the question. `against: null`, in no other one.
   * Without any of this, in the ones the figures are of and are compared with.
   */
  setsPeriod: z
    .strictObject({
      during: z.array(scalar).min(2).max(2).nullable().default(null),
      against: comparisonSchema.nullable(),
      until: z.literal("same_point").nullable().default(null),
    })
    .nullable()
    .default(null),
  /**
   * How far back it also looks, before the days it asks for (ADR 0457): what happened now is unusual or
   * not by what came before. Without `unit`, in the periods the common date is cut by: a question that
   * is not cut by them has none to bring, and looks only at its days.
   */
  before: lookBackSchema.nullable().default(null),
  /**
   * `part`: by what the measure was worth in the other period, or by how much it changed. In a question
   * that does not compare there is none of that, and it goes by the figure.
   */
  sort: z
    .array(
      z.strictObject({
        field: asked,
        direction: z.enum(["asc", "desc"]),
        part: z.enum(COMPARED_PARTS).optional(),
      }),
    )
    .max(MAX_SORT)
    .default([]),
  /** The first N; with `rest`, the others are computed together in one row. */
  limit: z
    .strictObject({ count: z.number().int().min(1).max(MAX_LIMIT), rest: z.boolean() })
    .nullable()
    .default(null),
});
export type DataModelQuestion = z.output<typeof dataModelQuestionSchema>;

/** What a question looks back in: its unit or, without one, the level its common date is cut by. */
export function lookBackUnit(
  { before, by }: Pick<DataModelQuestion, "before" | "by">,
  common: string | undefined,
): PeriodLevel | null {
  const level = before?.unit ?? by.find((one) => one.dimension === common)?.level;
  return PERIOD_LEVELS.find((one) => one === level) ?? null;
}

export const DATA_MODEL_QUESTION_REASONS = [
  /** The model has no measure, dimension, level or relationship with that name. `params.name`. */
  "unknown_name",
  /** The same measure, dimension, relationship or order, twice. */
  "repeated",
  /** The common date is always cut by a level. */
  "level_required",
  /** A time level on a dimension that is not a date. */
  "level_not_allowed",
  /** A filter on a measure: filters go before computing. */
  "filter_on_measure",
  /** The order names something the question does not ask for. */
  "not_in_question",
  /** The order is by a measure with a running total, and the running total depends on the order. */
  "sort_by_running",
  /**
   * Two relationships requested for the same stretch, or two dates of one table. `params.relation`.
   */
  "conflicting_relations",
  /** A comparison in a model without `time`: there is no date to move. */
  "time_required",
  /** It looks back and also compares: each date would have two others to be looked at against. */
  "before_and_compare",
  /**
   * A column of a snapshot table that does not say how it is put together over time, or one of
   * movements that does.
   */
  "over_time_required",
  "over_time_not_allowed",
  /** The formula of a measure of the page names something that is not there, or cannot be computed. */
  "broken_formula",
  /** A text with U+0000 or a lone surrogate: no database stores or compares it. */
  "unstorable_text",
] as const;
export type DataModelQuestionProblem = DocumentProblem<
  StructureProblemReason | (typeof DATA_MODEL_QUESTION_REASONS)[number]
>;

export type DataModelQuestionValidation =
  | { readonly ok: true; readonly question: DataModelQuestion }
  | { readonly ok: false; readonly problems: readonly DataModelQuestionProblem[] };

/**
 * Reads a question and checks it against its model: that everything it names exists and can be asked
 * for like that. Whether the tables are enough to answer it (the detail, the paths, the permissions)
 * is said by the compiler, with `DATA_MODEL_ERROR_CODES` and the notices.
 */
export function validateDataModelQuestion(
  raw: unknown,
  published: DataModel,
): DataModelQuestionValidation {
  const parsed = dataModelQuestionSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, problems: finishProblems(problemsFromZod(parsed.error.issues, raw)) };
  }
  const question = parsed.data;
  const out: DataModelQuestionProblem[] = [];
  const bad = (
    path: readonly PropertyKey[],
    reason: DataModelQuestionProblem["reason"],
    params: Record<string, ProblemParam> = {},
  ) => {
    out.push({ path: jsonPointer(path), reason, params });
  };
  const noRepeats = (names: readonly string[], at: string, inside: readonly string[] = []) => {
    const seen = new Set<string>();
    names.forEach((name, i) => {
      if (seen.has(name)) bad([at, i, ...inside], "repeated", { name });
      seen.add(name);
    });
  };
  const model = withOwnColumns(published, question.columns);
  for (const { path, reason, name } of ownColumnProblems(published, question.columns)) {
    bad(path, reason, { name });
  }

  // `Map` and not the object: `constructor` is a valid name.
  const measures = new Map(Object.entries(model.measures));
  const dimensions = new Map(Object.entries(model.dimensions));
  const common = model.time?.dimension;
  const levels = new Set(dataModelTimeLevels(model));

  noRepeats(question.measures, "measures");
  question.measures.forEach((name, i) => {
    if (!measures.has(name)) bad(["measures", i], "unknown_name", { name });
  });

  noRepeats(
    question.by.map((one) => one.dimension),
    "by",
    ["dimension"],
  );
  question.by.forEach(({ dimension: name, level }, i) => {
    const dimension = dimensions.get(name);
    if (!dimension && name !== common) {
      bad(["by", i, "dimension"], "unknown_name", { name });
      return;
    }
    if (level === undefined) {
      if (name === common) bad(["by", i, "level"], "level_required");
    } else if (dimension && !dimension.date) bad(["by", i, "level"], "level_not_allowed");
    else if (!levels.has(level)) bad(["by", i, "level"], "unknown_name", { name: level });
  });

  if (question.compare && !model.time) bad(["compare"], "time_required");
  const { against, during } = question.setsPeriod ?? {};
  if ((against || during) && !model.time) bad(["setsPeriod"], "time_required");
  if (question.before) {
    if (!model.time) bad(["before"], "time_required");
    // Each date would have two others: the one it is compared with, and those that came before it.
    else if (question.compare) bad(["before"], "before_and_compare");
  }

  question.filters.forEach((filter, i) => {
    if (!("value" in filter)) return;
    const { value } = filter;
    for (const [j, one] of Array.isArray(value) ? value.entries() : [[null, value] as const]) {
      if (typeof one !== "string" || isStorableText(one)) continue;
      bad(["filters", i, "value", ...(j === null ? [] : [j])], "unstorable_text");
    }
  });
  question.filters.forEach(({ field: name }, i) => {
    if (dimensions.has(name) || name === common) return;
    const reason = measures.has(name) ? "filter_on_measure" : "unknown_name";
    bad(["filters", i, "field"], reason, { name });
  });

  noRepeats(question.sets, "sets");
  question.sets.forEach((name, i) => {
    if (!Object.hasOwn(model.sets ?? {}, name)) bad(["sets", i], "unknown_name", { name });
  });

  noRepeats(question.relations, "relations");
  /**
   * Which stretch each requested relationship occupies: from one table to another, or the date of a
   * table.
   */
  const spans = new Map(
    Object.entries(model.relations).map(([name, { from, to }]) => [name, `${from} ${to}`]),
  );
  for (const [name, table] of Object.entries(model.tables)) {
    if (table.kind !== "rows") continue;
    for (const other of Object.keys(table.otherDates ?? {})) spans.set(other, name);
  }
  const taken = new Map<string, string>();
  question.relations.forEach((name, i) => {
    const span = spans.get(name);
    if (span === undefined) {
      bad(["relations", i], "unknown_name", { name });
      return;
    }
    const other = taken.get(span);
    if (other !== undefined && other !== name) {
      bad(["relations", i], "conflicting_relations", { relation: other });
    }
    taken.set(span, name);
  });

  const wanted = new Set([...question.measures, ...question.by.map((one) => one.dimension)]);
  // By the figure and then by how much it changed are two orders.
  const sorted = new Set<string>();
  question.sort.forEach(({ field: name, part }, i) => {
    const key = `${name} ${part ?? ""}`;
    if (sorted.has(key)) bad(["sort", i, "field"], "repeated", { name });
    sorted.add(key);
  });
  question.sort.forEach(({ field: name }, i) => {
    if (!wanted.has(name)) bad(["sort", i, "field"], "not_in_question", { name });
    else if (usesRunning(model, name)) bad(["sort", i, "field"], "sort_by_running", { name });
  });
  if (out.length > 0) return { ok: false, problems: finishProblems(out) };
  return { ok: true, question };
}

// ── The answer ─────────────────────────────────────────────────────────────────────────

/**
 * Why it could not be answered. Stable codes: the screen translates them and an agent reads them.
 */
export const DATA_MODEL_ERROR_CODES = [
  "unknown_name",
  /** A table is reached by more than one path and none of them rules. */
  "ambiguous_path",
  "many_to_many",
  /** The target key repeats in the data, or two validity periods overlap. */
  "relation_key_not_unique",
  /**
   * The table is not enough for that cut or filter: it is finer than its data, it splits its
   * periods, or it is by a dimension it does not reach.
   */
  "grain_not_available",
  /** A running total or a share over time on snapshots: it would add up days. */
  "not_additive_over_time",
  /**
   * The values of a date carry a zone and `local` was declared, or they do not carry it and `instant`
   * was declared.
   */
  "date_type_mismatch",
  "mixed_units",
  /**
   * The formula uses something that is not computed here yet, or that the source of its data cannot
   * do. `name`: what (ADR 0251).
   */
  "formula_not_available",
  /** One formula, or all of the question's together, ask for more than can be asked for at once. */
  "formula_too_large",
  /** The formula uses the comparison period and the question does not compare with any. */
  "comparison_required",
  /** The measure a set looks at cannot be given, so it is not known which values are in it. */
  "set_not_available",
  /** The set has more values than the ones that can be looked for. */
  "set_too_large",
  /**
   * Compared up to the same point, its table already has rows of days that have not arrived: they would
   * count on one side only.
   */
  "after_today",
  /** It crosses connections and the copy of some table is missing. */
  "needs_saved_copy",
  /** The policy of a dataset does not fit what it delivers (ADR 0032). */
  "access_policy_not_applicable",
] as const;
export type DataModelErrorCode = (typeof DATA_MODEL_ERROR_CODES)[number];

/** An amount or a quantity: exact, the way a `decimal` travels. */
type Amount = string | null;

/**
 * A notice about a measure. `compared`: it speaks of its rows in the period being compared with.
 */
type MeasureNotice =
  /** What day the snapshot is from. `period`: the period of the cut, if it was cut by time. */
  | {
      readonly code: "photo_date";
      readonly measure: string;
      readonly period: string | null;
      readonly date: string;
    }
  /** Keys that are not in that day's snapshot. */
  | {
      readonly code: "photo_missing";
      readonly measure: string;
      readonly date: string;
      readonly keys: number;
    }
  /** How much was left «without data» in that cut. */
  | {
      readonly code: "unmatched_rows";
      readonly measure: string;
      readonly dimension: string;
      readonly rows: number;
      readonly amount: Amount;
    }
  /** Rows converted with the rate of an earlier day. */
  | {
      readonly code: "rate_fallback";
      readonly measure: string;
      readonly currency: string;
      readonly rows: number;
    }
  /** Rows left out of the total for lack of a rate, in their currency. */
  | {
      readonly code: "rate_missing";
      readonly measure: string;
      readonly currency: string;
      readonly rows: number;
      readonly amount: Amount;
    }
  /** Rows that do not say their currency: they are not added up, not even among themselves. */
  | { readonly code: "currency_missing"; readonly measure: string; readonly rows: number }
  /**
   * A calculation of the formula was left empty because it was missing one of its parts and not another
   * (ADR 0228, point 5.3). `rows`: per row, before summarizing, and in which columns the data was
   * missing. `groups`: between totals, in how many rows of the answer.
   */
  | {
      readonly code: "empty_operands";
      readonly measure: string;
      readonly of: "rows";
      readonly count: number;
      readonly columns: readonly { readonly table: string; readonly column: string }[];
    }
  | {
      readonly code: "empty_operands";
      readonly measure: string;
      readonly of: "groups";
      readonly count: number;
    }
  /** The measure goes empty. */
  | {
      readonly code: "measure_not_available";
      readonly measure: string;
      readonly reason: DataModelErrorCode;
      /**
       * The dimension or filter that the table does not reach, or what the formula uses and cannot
       * be done.
       */
      readonly name: string | null;
    }
  /** The person does not see everything behind that measure, or does not see it. */
  | { readonly code: "restricted"; readonly measure: string };

/**
 * What has to be known to read the figures well. They are computed after permissions: none names a
 * key or an amount the person cannot see.
 */
export type DataModelNotice =
  | (MeasureNotice & { readonly compared?: true })
  /** There are more rows than the ones that arrived. */
  | { readonly code: "truncated" }
  /** How current the data of a table is. */
  | { readonly code: "source_freshness"; readonly table: string; readonly at: string };
export type DataModelNoticeCode = DataModelNotice["code"];

export interface DataModelAnswerColumn {
  /** The name of the measure or the dimension. */
  readonly name: string;
  readonly role: "dimension" | "measure";
  /**
   * If the question compares, each measure brings three more columns, with its same name (ADR 0255): its
   * figure in the other period, the difference and the change, `difference / |comparison|` (0.25 is 25 %
   * more). Whatever is not a number brings only the first.
   */
  readonly part?: ComparedPart;
  readonly type: DatasetColumnType;
  /**
   * What its dataset calls it, if it says so, only of a column the question brings (ADR 0368): what
   * the model declares is named by the model.
   */
  readonly label?: string;
  /** The level a date was cut with. */
  readonly level?: string;
  /**
   * The currency of the **whole** column. Without a chosen currency, a measure with several arrives
   * in several columns of the same name, one per currency: there are never two currencies in one
   * column.
   */
  readonly currency?: string;
  /**
   * A formula that uses amounts and is not one (a share, units per order) also arrives in several columns
   * without a chosen currency. This is that of the column's rows, not that of the figure.
   */
  readonly splitCurrency?: string;
  readonly unit?: string;
  /**
   * How the figure is written: what the model says and, where it does not, what the dataset column
   * it comes from says (ADR 0246). Without them the type rules.
   */
  readonly format?: DatasetColumnFormat;
  /** Its figure comes out of a division (ADR 0261): it has no decimals of its own. */
  readonly divided?: true;
  readonly decimals?: number;
  /** It arrives empty because the person cannot see that data (ADR 0032). */
  readonly masked?: true;
  /**
   * Of a cut that goes by another column (ADR 0462): its values, in that order, each once. The rows come
   * by it, but with two cuts that does not say how those of the second one go.
   */
  readonly ordered?: readonly (string | number | boolean | null)[];
}

interface DateRange {
  /** Both included. */
  readonly from: string;
  readonly to: string;
}

/** What the question was compared against (ADR 0162 and 0255). */
export interface DataModelAnswerComparison {
  /** What it turned out to be: a saved rule is a shift or a calendar. */
  readonly against: "previous_period" | "previous_year" | "shift" | "calendar";
  /** With `shift`, how long before: what names it. */
  readonly shift?: { readonly amount: number; readonly unit: (typeof SHIFT_UNITS)[number] };
  readonly current: DateRange;
  /** `null`: no date has anything to compare with. */
  readonly compared: DateRange | null;
  /** The question's period has not ended yet: it is compared against a whole one. */
  readonly inProgress: boolean;
  /** It has not ended, and it is compared only up to the day that corresponds to today. */
  readonly samePoint?: true;
  /**
   * The dates of each period that are not compared with any of the other: 29 February against a year without
   * it. They count in the total, and not in a row per day or per week.
   */
  readonly unpaired: {
    readonly current: readonly string[];
    readonly compared: readonly string[];
  };
}

/** A set the figures of an answer looked at, as it came out. */
export interface DataModelAnswerSet {
  readonly name: string;
  /** How many values it has. `null`: whoever asks does not see what it is made of. */
  readonly values: number | null;
  /** The days it was looked at in, when they are not those of the question (`atLeastDays`). */
  readonly widened?: { readonly current: DateRange; readonly compared: DateRange | null };
}

export interface DataModelAnswer {
  readonly columns: readonly DataModelAnswerColumn[];
  /** By position, the way each common type travels. A null cut is «without data». */
  readonly rows: readonly (readonly unknown[])[];
  /** Which row is the rest one, or `null`: its cuts are null and are not «without data». */
  readonly restRow: number | null;
  /**
   * How many rows there were before `limit`, without the rest one. More than the rows delivered
   * means the limit cut the answer.
   */
  readonly rowsBeforeLimit: number;
  /** `null` if the question does not compare. */
  readonly comparison: DataModelAnswerComparison | null;
  /**
   * If it also looked before the days it was asked for (ADR 0457): which days those were, and since
   * when it looked. Without it, every row is of the days asked for.
   */
  readonly before?: { readonly current: DateRange; readonly from: string };
  /** The sets that were looked at, if there was any. */
  readonly sets?: readonly DataModelAnswerSet[];
  readonly notices: readonly DataModelNotice[];
}
