/**
 * The period comparison of a shape whose rows do not fit under the row cap (ADR 0312). The figure of
 * each period is calculated in the source, as that of a widget that does not compare
 * (`shapeInSource`, ADR 0226), and the two results are paired with the same rule as always
 * (`compareShaped`).
 *
 * What it asks of the other period:
 * - With its date grouped by a level (ADR 0332), each of its days read as the period of the day it
 *   is compared with, and only those compared with some.
 * - The same shape without its limit: one row per group. If the current one was cut, only the groups
 *   that stayed in view, so that a «first ten» of a million customers does not bring the million.
 * - With an own calendar of scattered pairs, only the dates of the calendar.
 * - If there is a rest row, the same count without the groups that were paired.
 *
 * What the source cannot do the same as the engine is an error with its cause: a similar number is
 * never compared.
 */
import type { CommonType, CommonValue } from "@mixto/connectors";
import { isAppError, orderDependentFields } from "@mixto/core";
import type { ResultColumn } from "./access";
import {
  assertNoDateFilter,
  assertRawDates,
  type CompareInput,
  comparingFields,
  leveledPairs,
  otherRequest,
  type Pairing,
  type PeriodPlan,
  pairingOf,
  restRequest,
} from "./compare";
import { comparisonProblem } from "./compare-rules";
import { hasTooManyValues } from "./compile";
import { addDays } from "./dates";
import {
  cannotShapeInSource,
  type PushdownQuery,
  type SourceColumnRef,
  type SourceCondition,
  type SourceValue,
} from "./pushdown";
import type { ShapedResult, ShapeRequest } from "./shape";
import {
  type DatetimeKind,
  filterCondition,
  REST_MAX_KEY_VALUES,
  type SourceShapeInput,
  type SourceShapeRows,
  shapeInSource,
} from "./source-shape";

/** The pairing of two shaped results: the value each figure of each row is compared with. */
export interface AlignedShapes {
  readonly measures: readonly string[];
  readonly values: readonly (readonly CommonValue[])[];
  /** The rows of the other result that some row of the current one is compared with. */
  readonly paired: readonly number[];
}

export interface SourceCompareInput {
  readonly compare: CompareInput;
  /** The columns of the dataset result, as whoever asks receives them. */
  readonly columns: readonly ResultColumn[];
  readonly datetimeKinds: Readonly<Record<string, DatetimeKind>>;
  readonly plan: PeriodPlan;
  /** The current result, already shaped with the columns it is paired by (`pairedRequest`). */
  readonly current: ShapedResult;
  /** Runs a query over the other period, with the permissions and limits of whoever asks. */
  readonly run: (query: PushdownQuery) => Promise<SourceShapeRows>;
  /** Applies a shape (the shape engine, wherever the caller runs it). */
  readonly shape: SourceShapeInput["shape"];
  /** Pairs the two results (`compareShaped`, wherever the caller runs it). */
  readonly align: (other: ShapedResult | null) => Promise<AlignedShapes>;
}

/** The types a list of values of the source compares the same as the engine. */
const LISTED: ReadonlySet<CommonType> = new Set(["integer", "decimal", "boolean", "text", "time"]);

/** Whether the source summarizes the shape: without grouping or cutting, it would bring all its rows. */
const summarizes = ({ shape }: ShapeRequest): boolean =>
  shape?.groupBy !== undefined || shape?.measures !== undefined || shape?.limit !== undefined;

/** Whether the comparison of that shape can be calculated in the source at all. */
export const comparesInSource = (request: ShapeRequest): boolean =>
  summarizes(request) && comparingFields(request.shape).size === 0;

/** The dates of a calendar with scattered pairs, as a condition: each run of days is one range. */
function onlyDates(
  only: ReadonlySet<string>,
  column: SourceColumnRef,
  input: SourceCompareInput,
): SourceCondition {
  const runs: { from: string; to: string }[] = [];
  for (const date of [...only].sort()) {
    const last = runs.at(-1);
    if (last !== undefined && addDays(last.to, 1) === date) last.to = date;
    else runs.push({ from: date, to: date });
  }
  const { context } = input.compare;
  return {
    kind: "any",
    of: runs.flatMap(({ from, to }) => {
      const value = { kind: "value" as const, value: [from, to] };
      const filter = { field: column.name, op: "between" as const, value };
      return filterCondition(filter, column, { context, datetimeKinds: input.datetimeKinds }) ?? [];
    }),
  };
}

/** Each cut of the pairing, as a column of the dataset, and where it comes in a result. */
function cutsOf(
  { layout }: Pairing,
  shaped: ShapedResult,
): { readonly column: SourceColumnRef; readonly at: number }[] {
  // A cut that arrives empty is the same in every group: it tells none apart.
  return layout.dimensions.flatMap(({ name, column: { type, masked } }) =>
    masked === true
      ? []
      : [{ column: { name, type }, at: shaped.columns.findIndex((c) => c.name === name) }],
  );
}

/**
 * Only the groups in view, as a condition over each cut. It may let through others (a store of one
 * group with the product of another): the pairing looks for each one by its whole key. `null` if
 * they have to be asked for whole: a date goes through the rule, and a running total needs what
 * comes before.
 */
function onlyInView(input: SourceCompareInput, pairing: Pairing): SourceCondition | null {
  const { current, compare } = input;
  const inView = current.rows.filter((_, index) => index !== current.restRow);
  const cut = current.restRow !== null || inView.length < current.rowsBeforeLimit;
  if (!cut || pairing.date !== undefined || orderDependentFields(compare.request.shape).size > 0) {
    return null;
  }
  const cuts = cutsOf(pairing, current);
  if (cuts.length === 0 || cuts.some(({ column }) => !LISTED.has(column.type))) return null;
  const of = cuts.map(({ column, at }): SourceCondition => {
    const values = [...new Set(inView.map((row) => (row[at] ?? null) as CommonValue))];
    const present = values.filter((value) => value !== null);
    const listed: SourceCondition = {
      kind: "in",
      column,
      values: present.map((value) => ({ type: column.type, value })),
    };
    return present.length === values.length
      ? listed
      : { kind: "any", of: [listed, { kind: "null", column, negated: false }] };
  });
  return inView.length * cuts.length > REST_MAX_KEY_VALUES ? null : { kind: "all", of };
}

export async function compareInSource(
  input: SourceCompareInput,
): Promise<Omit<AlignedShapes, "paired">> {
  const { compare, columns, current, plan } = input;
  const { path, request, context } = compare;
  assertNoDateFilter(compare, columns);
  if (!comparesInSource(request) || current.truncated) {
    throw comparisonProblem(path, "comparison_truncated");
  }
  const pairing = pairingOf(compare, current);
  const { date } = pairing;
  if (plan.only !== null && date === undefined) {
    throw comparisonProblem(path, "calendar_not_contiguous");
  }
  if (plan.fetch === null) return input.align(null);

  const { fetch } = plan;
  const leveled = leveledPairs(compare, date?.name, plan);
  const placed =
    leveled === null
      ? undefined
      : {
          ...leveled.placed,
          level: leveled.level,
          check: (values: readonly CommonValue[]) =>
            assertRawDates(compare, leveled.placed.field, values, fetch, leveled.stretches),
        };
  // With a level, the days that are compared are already those of the calendar.
  const dates =
    plan.only === null || date === undefined || leveled !== null
      ? []
      : [onlyDates(plan.only, { name: date.name, type: date.column.type }, input)];
  interface Shaped {
    readonly result: ShapedResult;
    readonly keys: readonly SourceColumnRef[];
  }
  const shaped = async (
    wanted: ShapeRequest,
    narrow: (query: PushdownQuery) => PushdownQuery,
  ): Promise<Shaped> => {
    const prepared = await shapeInSource({
      columns,
      datetimeKinds: input.datetimeKinds,
      request: wanted,
      context,
      run: (query) => {
        const asked = narrow(query);
        return input.run({ ...asked, filters: [...asked.filters, ...dates] });
      },
      shape: input.shape,
      ...(placed === undefined ? {} : { placed }),
    }).catch((error: unknown) => {
      // It does not fit there either (more groups than the cap, an order the source does not
      // respect): the current one did, and the comparison says which one is missing.
      if (!isAppError(error) || error.details.problem !== "truncated_input") throw error;
      const { cause } = error.details;
      throw comparisonProblem(
        path,
        "comparison_truncated",
        typeof cause === "string" ? { cause } : {},
      );
    });
    const result = await input.shape(prepared.input, prepared.request);
    // Over a part of the rows, a gap cannot be told from what did not arrive.
    if (result.truncated) throw comparisonProblem(path, "comparison_truncated");
    return { result, keys: prepared.keys ?? [] };
  };

  const wide = otherRequest(compare, current);
  const groups = request.shape?.groupBy?.length;
  /** The queries that bring the rows of the shape. The totals of a share are still of everything. */
  const ownRows = ({ select }: PushdownQuery) =>
    select.kind === "rows" || (select.keys.length > 0 && select.keys.length === groups);
  const inView = onlyInView(input, pairing);
  const everything = () => shaped(wide, (query) => query);
  const other =
    inView === null
      ? await everything()
      : await shaped(wide, (query) =>
          ownRows(query) ? { ...query, filters: [...query.filters, inView] } : query,
        ).catch((error: unknown) => {
          // More values than the source takes: it is asked for whole.
          if (!hasTooManyValues(error)) throw error;
          return everything();
        });
  const { measures, values, paired } = await input.align(other.result);
  const { restRow } = current;
  if (restRow === null) return { measures, values };

  // The rest of the other period: what is not in any group in view.
  // Named as they were grouped: a date with a level is compared by its period.
  const cuts = cutsOf(pairing, other.result).map(({ column, at }) => ({
    column: other.keys.find((key) => key.name === column.name) ?? column,
    at,
  }));
  if (
    paired.length * cuts.length > REST_MAX_KEY_VALUES ||
    cuts.some(({ column }) => column.type === "float" || column.type === "binary")
  ) {
    throw cannotShapeInSource("rest_not_in_source");
  }
  const exclude = {
    keys: cuts.map(({ column }) => column),
    values: paired.map((index) =>
      cuts.map(({ column, at }): SourceValue => {
        const value = (other.result.rows[index]?.[at] ?? null) as CommonValue;
        return { type: column.type, value };
      }),
    ),
  };
  const { request: wanted, skipped } = restRequest(compare, pairing);
  const { result: total } = await shaped(wanted, (query) =>
    exclude.values.length === 0 ? query : { ...query, exclude },
  ).catch((error: unknown) => {
    throw hasTooManyValues(error) ? cannotShapeInSource("rest_not_in_source") : error;
  });
  const rest = measures.map((name): CommonValue => {
    const at = total.columns.findIndex((column) => column.name === name);
    return skipped.has(name) || at === -1 ? null : ((total.rows[0]?.[at] ?? null) as CommonValue);
  });
  return { measures, values: values.map((row, index) => (index === restRow ? rest : row)) };
}
