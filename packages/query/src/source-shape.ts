/**
 * A shape over a result that does not fit in the row cap (ADR 0226). The source filters, groups
 * and, if there are more groups than the cap, orders and cuts; the shape engine does the rest over
 * what comes back. That way what is drawn is the same the engine would give with all the rows: the
 * text order, the ties, the decimals of an average and the calculated ones come from it.
 *
 * What it asks, by the shape:
 * - With a date grouped by a level (ADR 0332): first its first and last value, to write the edges of
 *   the periods.
 * - With `groupBy` or `measures`: one row per group. If the groups pass the cap and the shape has
 *   `limit`, the first ones (with their ties), ordered at the source.
 * - Without them: the rows that pass the filters; with `limit`, the first ones.
 * - Apart, when needed: the totals of `share` and the rest row, which are counted from the rows and
 *   not from the groups.
 *
 * What the source cannot do the same as the engine is rejected with its cause (`SourceShapeCause`);
 * a similar number is never delivered.
 */
import {
  type CommonType,
  type CommonValue,
  isCommonValue,
  type Row,
  toCommonValue,
} from "@mixto/connectors";
import {
  calculatedInputs,
  filterOperand,
  groupField,
  groupLevel,
  isAppError,
  type PageShape,
  type PeriodLevel,
  withoutPadding,
  zoneClock,
} from "@mixto/core";
import {
  type FormulaCallNode,
  type FormulaType,
  namesIn,
  printFormula,
  readValue,
  writeValue,
} from "@mixto/core/formula";
import type { ResultColumn } from "./access";
import { hasTooManyValues } from "./compile";
import { needsRange, type PlacedDates, sourcePeriod } from "./date-levels";
import { addDays, dayNumber, isCalendarDate } from "./dates";
import {
  cannotShapeInSource,
  type PushdownQuery,
  type SourceColumnRef,
  type SourceCondition,
  type SourceMeasure,
  type SourceOrder,
  type SourceValue,
  withTruths,
} from "./pushdown";
import {
  formulasOf,
  resolveField,
  type ShapeContext,
  type ShapedResult,
  type ShapeRequest,
  shapeError,
  shapeResult,
} from "./shape";
import {
  type FormulaField,
  type FormulaFields,
  type FormulaLeaf,
  leafWidth,
  leavesOf,
} from "./shape-formulas";
import { averageExact, finite, formatExact, parseExact, valueKey } from "./shape-values";
import type { PushdownFormulas } from "./source-formulas";

type PageFilter = NonNullable<PageShape["filters"]>[number];
type PageMeasure = NonNullable<PageShape["measures"]>[number];

/** How many key values, at most, are sent back to count the rest row. */
export const REST_MAX_KEY_VALUES = 5000;

/** Whether a date and time column brings instants or clock times. */
export type DatetimeKind = "instant" | "wall";

/**
 * The class of each `datetime` column, looking at the rows that already arrived. One without any
 * value does not appear: it cannot be known.
 */
export function datetimeKinds(
  columns: readonly ResultColumn[],
  rows: readonly Row[],
): Record<string, DatetimeKind> {
  const out: [string, DatetimeKind][] = [];
  columns.forEach((column, at) => {
    if (column.type !== "datetime") return;
    for (const row of rows) {
      const value = row[at];
      if (typeof value !== "string") continue;
      out.push([column.name, value.endsWith("Z") ? "instant" : "wall"]);
      return;
    }
  });
  return Object.fromEntries(out);
}

export interface SourceShapeRows {
  readonly rows: readonly Row[];
  readonly truncated: boolean;
  /**
   * How many decimals whoever answered promises in an exact count, if they fix them (`exactNumbers`). It
   * writes it with those or with more, up to those it keeps: `1.5` arrives with 30 or with 38, and the zeros
   * it added are not of the data.
   */
  readonly exactDecimals?: number | undefined;
}

export interface SourceShapeInput {
  /** The columns of the dataset result, as whoever asks receives them. */
  readonly columns: readonly ResultColumn[];
  readonly datetimeKinds: Readonly<Record<string, DatetimeKind>>;
  readonly request: ShapeRequest;
  readonly context: ShapeContext;
  /** Runs a query at the source, with the permissions and limits of whoever asks. */
  readonly run: (query: PushdownQuery) => Promise<SourceShapeRows>;
  /** Applies a shape (the shape engine, wherever the caller runs it). */
  readonly shape: (input: ShapeInput, request: ShapeRequest) => Promise<ShapedResult>;
  /**
   * Of a limited shape, ask from the start only for the first groups. Without it all are asked for,
   * and only the first ones if they did not fit. It is for whoever reads a copy of its own (ADR
   * 0315): there what takes the time is what travels.
   */
  readonly cutsFirst?: boolean | undefined;
  /** For the other period of a comparison of a shape that groups its date by a level. */
  readonly placed?: PlacedPeriods | undefined;
}

export interface PlacedPeriods extends PlacedDates {
  readonly level: PeriodLevel;
  /** Looks at the first and last value of the date, before anything is grouped. */
  readonly check: (values: readonly CommonValue[]) => void;
}

export type ShapeInput = Parameters<typeof shapeResult>[0];

export interface SourceShapeOutput {
  /** What the shape engine receives instead of the whole result. */
  readonly input: ShapeInput;
  readonly request: ShapeRequest;
  /** How each grouping column was read at the source, to name its values again. */
  readonly keys?: readonly SourceColumnRef[] | undefined;
}

// ── Filters ────────────────────────────────────────────────────────────────────────────

type Compare = Extract<SourceCondition, { kind: "compare" }>["op"];

const all = (...of: SourceCondition[]): SourceCondition => ({ kind: "all", of });
const any = (...of: SourceCondition[]): SourceCondition => ({ kind: "any", of });
const not = (of: SourceCondition): SourceCondition => ({ kind: "not", of });
const present = (column: SourceColumnRef): SourceCondition => ({
  kind: "null",
  column,
  negated: true,
});
const compare = (column: SourceColumnRef, op: Compare, to: SourceValue): SourceCondition => ({
  kind: "compare",
  column,
  op,
  to,
});

/**
 * The first instant of a day in the zone, written. `null` if it falls outside the years a value can
 * write: there the edge leaves nothing outside.
 */
function dayStart(day: string | null, timezone: string): string | null {
  if (day === null || !isCalendarDate(day)) return null;
  const text = new Date(zoneClock(timezone).startOfDay(dayNumber(day))).toISOString();
  return isCalendarDate(text.slice(0, 10)) ? String(toCommonValue("datetime", text)) : null;
}

const nextDay = (day: string): string | null => (day >= "9999-12-31" ? null : addDays(day, 1));

/** The operator of a comparison against a value of a column that is not of date and time. */
const OPERATORS = { eq: "=", gt: ">", gte: ">=", lt: "<", lte: "<=" } as const;

/**
 * A value as it travels to be compared with a column. The whole numbers go as decimals, whatever
 * their size. `null`: columns of this type are not compared in a source by a chart.
 */
export function sourceValueOf(
  column: Pick<SourceColumnRef, "name" | "type">,
  value: unknown,
): SourceValue | null {
  switch (column.type) {
    case "integer":
    case "decimal":
      return { type: "decimal", value: toCommonValue("decimal", value) };
    case "float":
      // Adding 0 leaves `-0` as `0`: a parameter carries no `-0`.
      return { type: "float", value: Number(value) + 0 };
    case "boolean":
    case "date":
    case "time":
    case "text":
      if (!isCommonValue(column.type, value)) {
        throw shapeError("invalid_value", { field: column.name });
      }
      return { type: column.type, value };
    default:
      return null;
  }
}

/**
 * The condition of a filter, or `null` if it is not applied. The values already went through the
 * shape engine (`validate`): here they are written, not judged again.
 */
export function filterCondition(
  filter: PageFilter,
  column: SourceColumnRef,
  input: Pick<SourceShapeInput, "context" | "datetimeKinds">,
): SourceCondition | null {
  if (!("value" in filter)) {
    return { kind: "null", column, negated: filter.op === "not_null" };
  }
  const chosen = filterOperand(filter.value, input.context.variables);
  if (chosen === null) return null;
  const raw = chosen.value;
  const { op } = filter;
  const list = Array.isArray(raw) ? (raw as readonly unknown[]) : [];
  const cannot = () => cannotShapeInSource("filter_not_in_source");

  if (column.type === "datetime") {
    const kind = input.datetimeKinds[column.name];
    if (kind === undefined) throw cannot();
    const zone = input.context.timezone;
    const write = (value: string): SourceValue => ({ type: "datetime", value });
    // A date alone is the whole day: in an instant, the day of the workspace's zone.
    const startOf = (day: string | null) =>
      kind === "instant" ? dayStart(day, zone) : day === null ? null : `${day}T00:00:00`;
    const exact = (value: unknown): string => {
      if (typeof value !== "string" || value.endsWith("Z") !== (kind === "instant")) {
        throw shapeError("invalid_value", { field: column.name });
      }
      return value;
    };
    const from = (value: unknown): SourceCondition => {
      if (!isCalendarDate(value)) return compare(column, ">=", write(exact(value)));
      const start = startOf(value);
      return start === null ? present(column) : compare(column, ">=", write(start));
    };
    const to = (value: unknown): SourceCondition => {
      if (!isCalendarDate(value)) return compare(column, "<=", write(exact(value)));
      const end = startOf(nextDay(value));
      return end === null ? present(column) : compare(column, "<", write(end));
    };
    const equal = (value: unknown) =>
      isCalendarDate(value)
        ? all(from(value), to(value))
        : compare(column, "=", write(exact(value)));
    switch (op) {
      case "eq":
        return equal(raw);
      case "ne":
        return all(present(column), not(equal(raw)));
      case "gte":
        return from(raw);
      case "lte":
        return to(raw);
      case "gt": {
        // After a whole day is from the next one. Without a next one to write, there is none.
        if (!isCalendarDate(raw)) return compare(column, ">", write(exact(raw)));
        const end = startOf(nextDay(raw));
        return end === null ? any() : compare(column, ">=", write(end));
      }
      case "lt": {
        if (!isCalendarDate(raw)) return compare(column, "<", write(exact(raw)));
        const start = startOf(raw);
        return start === null ? any() : compare(column, "<", write(start));
      }
      case "between":
        return all(from(list[0]), to(list[1]));
      case "in":
        return any(...list.map(equal));
      case "not_in":
        return all(present(column), not(any(...list.map(equal))));
    }
  }

  const sourceValue = (value: unknown): SourceValue => {
    const typed = sourceValueOf(column, value);
    if (typed === null) throw cannot();
    return typed;
  };
  const membership = (): SourceCondition => ({ kind: "in", column, values: list.map(sourceValue) });
  switch (op) {
    case "eq":
      return compare(column, "=", sourceValue(raw));
    case "ne":
      return all(present(column), not(compare(column, "=", sourceValue(raw))));
    case "in":
      return membership();
    case "not_in":
      return all(present(column), not(membership()));
    case "gt":
    case "gte":
    case "lt":
    case "lte":
      // The engine orders text with the workspace's language, and the source does not.
      if (column.type === "text") throw cannot();
      return compare(column, OPERATORS[op], sourceValue(raw));
    case "between":
      if (column.type === "text") throw cannot();
      return all(
        compare(column, ">=", sourceValue(list[0])),
        compare(column, "<=", sourceValue(list[1])),
      );
  }
}

// ── Values that come back ────────────────────────────────────────────────────────────────

/** The types the source orders the same as the shape engine. */
const ORDERED_IN_SOURCE: ReadonlySet<CommonType> = new Set([
  "integer",
  "decimal",
  "float",
  "boolean",
  "date",
  "datetime",
  "time",
]);

/** How many columns of the response a measure takes up. */
const widthOf = (measure: SourceMeasure) => (measure.agg === "avg" ? 2 : 1);

/**
 * The value of a measure as the shape engine would deliver it, from what the source brought. `type`
 * is the output type of the measure.
 */
export function sourceMeasureValue(
  measure: SourceMeasure,
  type: CommonType,
  cells: readonly CommonValue[],
): CommonValue {
  const [value = null, count = null] = cells;
  if (value === null) return measure.agg === "count_rows" ? 0 : null;
  if (measure.agg === "avg") {
    const rows = Number(count);
    if (rows === 0) return null;
    if (type === "float") return finite(Number(value) / rows);
    return formatExact(averageExact(parseExact("decimal", String(value)), rows));
  }
  // The sum of integers may come back as decimal.
  if (type === "integer") return toCommonValue("integer", String(value));
  if (type === "decimal") return toCommonValue("decimal", String(value));
  return value;
}

/** The measures of a row of the response, from column `from`. */
function measuresOf(
  row: Row,
  from: number,
  measures: readonly SourceMeasure[],
  types: readonly CommonType[],
): CommonValue[] {
  let at = from;
  return measures.map((measure, index) => {
    const width = widthOf(measure);
    const cells = row.slice(at, at + width) as CommonValue[];
    at += width;
    return sourceMeasureValue(measure, types[index] ?? "integer", cells);
  });
}

/** What each total of the formulas gave, by what it says (`printFormula`) or by its measure. */
type Totals = ReadonlyMap<string, readonly CommonValue[]>;
const measureKey = (name: string) => `[${name}]`;
const NO_PLAN: FormulaFields["plan"] = { groupings: [] };

/** Each summary once, even if several formulas ask for it. */
const distinct = (nodes: readonly FormulaCallNode[]): readonly FormulaCallNode[] => [
  ...new Map(nodes.map((node) => [printFormula(node), node])).values(),
];

/** The columns of those totals in what the shape engine receives, with names nobody else uses. */
function totalColumns(
  leaves: readonly FormulaLeaf[],
  taken: readonly ResultColumn[],
): readonly ResultColumn[] {
  let prefix = "t";
  while (taken.some(({ name }) => name.startsWith(prefix))) prefix = `_${prefix}`;
  const types = leaves.flatMap((leaf): CommonType[] => {
    // The type only says how it is packed: each value is read by whoever knows of which total it
    // is.
    const type = leaf.kind === "summary" ? leaf.type : "decimal";
    return leafWidth(leaf) === 2 ? [type, "integer"] : [type];
  });
  return types.map((type, at) => ({ name: `${prefix}${at}`, type }));
}

/** An exact summary, without the zeros the source added. It counts integers in decimal: `12.0000`. */
function exactTotal(
  value: CommonValue,
  type: FormulaType,
  exactDecimals: number | undefined,
): CommonValue {
  if (type !== "integer" && type !== "decimal") return value;
  const text = value === null ? null : String(value);
  // Without a point there is no padding: the final zeros are of the figure, also if zero decimals are
  // promised.
  const written = text?.split(".")[1]?.length ?? 0;
  const filled =
    exactDecimals !== undefined && text !== null && written > 0 && written >= exactDecimals;
  return writeValue(readValue(filled ? withoutPadding(text) : text, "decimal"), type);
}

// ── The plan ────────────────────────────────────────────────────────────────────────────

/** What a shape needs, already checked by the shape engine. */
function validate(input: SourceShapeInput) {
  const { request, columns, context } = input;
  const shape = request.shape ?? {};
  const names = [
    ...(shape.groupBy ?? []).map(groupField),
    ...(shape.measures ?? []).map((m) => m.name),
    ...(shape.calculated ?? []).flatMap((c) => (c.op === "formula" ? [c.name] : [])),
  ];
  // The shape engine without any row: it rejects the same it would reject with all, and says the
  // type and the emptiness of each output column.
  const empty = shapeResult(
    { columns, rows: [], truncated: false },
    { ...request, keep: [...(request.keep ?? []), ...names] },
    context,
  );
  const outputs = new Map(empty.columns.map((column) => [column.name, column]));
  const typed = [...outputs].map(
    ([name, { type, masked }]) => [name, { type, masked: masked === true }] as const,
  );
  return { shape, outputs, prepared: formulasOf(shape, columns, new Map(typed), context) };
}

export async function shapeInSource(input: SourceShapeInput): Promise<SourceShapeOutput> {
  const { request, columns, context } = input;
  const { shape, outputs, prepared } = validate(input);
  const floats = columns.filter((column) => column.type === "float").map((column) => column.name);
  const run = async (query: PushdownQuery): Promise<SourceShapeRows> => {
    const found = await input.run({ ...query, floats });
    const { select } = query;
    return {
      ...found,
      rows: withTruths(found.rows, select.kind === "rows" ? select.fields : select.keys),
    };
  };
  const byName = new Map(columns.map((column) => [column.name, column]));
  const sourceColumn = (name: string): ResultColumn => {
    const column = byName.get(name);
    if (column === undefined) throw shapeError("unknown_field", { field: name });
    return column;
  };
  const ref = (name: string): SourceColumnRef => ({ name, type: sourceColumn(name).type });
  const filters = (shape.filters ?? []).flatMap((filter) => {
    const condition = filterCondition(filter, ref(filter.field), input);
    return condition === null ? [] : [condition];
  });
  const sort = (shape.sort ?? []).map((s) => ({
    field: resolveField(s.field, context),
    direction: s.direction,
  }));
  const limit = shape.limit;
  const calculated = shape.calculated ?? [];

  /** The fields a calculated one comes from, through others. */
  const basesOf = (name: string): readonly string[] => {
    const spec = calculated.find((c) => c.name === name);
    if (spec === undefined) return [name];
    if (spec.op === "formula") return (prepared?.fields.get(name)?.inputs ?? []).flatMap(basesOf);
    return calculatedInputs(spec).flatMap(basesOf);
  };
  /** The fields the total of a `share` comes from: that of a formula is asked for whole. */
  const totalsFor = (name: string): readonly string[] => {
    const spec = calculated.find((c) => c.name === name);
    if (spec === undefined || spec.op === "formula") return [name];
    return calculatedInputs(spec).flatMap(totalsFor);
  };
  const shared = [
    ...new Set(calculated.flatMap((c) => (c.op === "share" ? totalsFor(c.field) : []))),
  ];
  /** What the formulas ask for in a query, with what they need to be written. */
  const formulasFor = (
    wanted: Partial<Pick<PushdownFormulas, "calculated" | "summaries">>,
  ): Pick<PushdownQuery, "formulas"> => {
    const { calculated: rows = [], summaries = [] } = wanted;
    if (prepared === null || (rows.length === 0 && summaries.length === 0)) return {};
    const used = namesIn(...rows.map((one) => one.formula), ...summaries);
    const { zone: _zone, today, weekStart } = prepared.settings;
    return {
      formulas: {
        calculated: rows,
        summaries,
        datetimes: Object.fromEntries(
          used.columns.flatMap(({ name }) => {
            const kind = input.datetimeKinds[name];
            return kind === undefined ? [] : [[name, kind] as const];
          }),
        ),
        variables: Object.fromEntries(
          used.variables.map(({ name }) => {
            const chosen = prepared.variables.get(name);
            if (chosen === undefined) throw shapeError("unknown_variable", { variable: name });
            return [name, { type: chosen.type, value: writeValue(chosen.value, chosen.type) }];
          }),
        ),
        today,
        weekStart,
        timezone: context.timezone,
      },
    };
  };

  /**
   * The order keys the source respects, from the first to the first that it does not. Cutting by
   * them, with the ties, leaves out no row the engine would have left in.
   */
  const orderOf = (
    outputOf: (field: string) => (Omit<SourceOrder, "direction"> & { rounded?: boolean }) | null,
  ): { order: SourceOrder[]; orderComplete: boolean } => {
    const order: SourceOrder[] = [];
    let skipped = 0;
    let rounded = false;
    for (const { field, direction } of sort) {
      const column = outputs.get(field) ?? byName.get(field);
      // An empty column is equal in all the rows: it orders nothing.
      if (column?.masked === true) {
        skipped += 1;
        continue;
      }
      const output = outputOf(field);
      if (output === null || column === undefined || !ORDERED_IN_SOURCE.has(column.type)) break;
      order.push({ output: output.output, index: output.index, direction });
      // The source rounds an average (MySQL, to four more decimals than the column): it joins
      // distinct values, it never inverts them. Nothing can break ties there; all come out.
      if (output.rounded) {
        rounded = true;
        break;
      }
    }
    if (order.length === 0 && sort.length > skipped) {
      throw cannotShapeInSource("order_not_in_source");
    }
    return { order, orderComplete: !rounded && order.length === sort.length - skipped };
  };
  const tooMany = (rows: number) =>
    cannotShapeInSource(
      limit !== undefined && rows > limit.count ? "too_many_ties" : "too_many_groups",
    );
  /** How many rows there were before cutting: the last column of each row. */
  const totalRows = (rows: readonly Row[]) => Number(rows[0]?.at(-1) ?? 0);

  if (shape.groupBy === undefined && shape.measures === undefined) {
    return shapeRows();
  }
  return shapeGroups((shape.groupBy ?? []).map(groupField), shape.measures ?? []);

  /**
   * The columns read by their period, by name: those the shape groups by with a level, and the one
   * of the other period of a comparison, also when nothing groups by it.
   */
  async function periodColumns(): Promise<ReadonlyMap<string, SourceColumnRef>> {
    const { placed } = input;
    const levels = new Map<string, PeriodLevel>();
    for (const entry of shape.groupBy ?? []) {
      const level = groupLevel(entry);
      if (level !== null) levels.set(groupField(entry), level);
    }
    if (placed !== undefined) levels.set(placed.field, placed.level);
    const found = new Map<string, SourceColumnRef>();
    const asked = [...levels].flatMap(([name, level]) => {
      const column = sourceColumn(name);
      found.set(name, { name, type: "date" });
      // One that arrives empty is not read: there is no period to write.
      if (column.masked === true) return [];
      // Without any value among the rows that arrived, the class of a date and time is not known.
      const from = column.type === "date" ? ("date" as const) : input.datetimeKinds[name];
      const own = placed?.field === name ? placed.day : undefined;
      return [{ name, level, from, placed: own }];
    });
    const ranged = asked.filter(
      ({ level, from, placed: own }) =>
        from === undefined || needsRange({ level, from, placed: own }),
    );
    const bounds =
      ranged.length === 0
        ? []
        : ((
            await run({
              filters: [...filters],
              select: {
                kind: "groups",
                keys: [],
                measures: ranged.flatMap(({ name }): SourceMeasure[] => [
                  { agg: "min", column: ref(name) },
                  { agg: "max", column: ref(name) },
                ]),
              },
              keepOrder: false,
            })
          ).rows[0] ?? []);
    for (const one of asked) {
      const at = ranged.indexOf(one);
      const range =
        at === -1
          ? null
          : ([
              (bounds[2 * at] ?? null) as CommonValue,
              (bounds[2 * at + 1] ?? null) as CommonValue,
            ] as const);
      const from = one.from ?? (String(range?.[0] ?? "").endsWith("Z") ? "instant" : "wall");
      if (range !== null && placed?.field === one.name) placed.check(range);
      const period = sourcePeriod({
        level: one.level,
        from,
        range,
        calendar: context,
        placed: one.placed,
      });
      found.set(one.name, { name: one.name, type: "date", ...(period === null ? {} : { period }) });
    }
    return found;
  }

  /** A date that arrived after its range was asked for is in no stretch: nothing is answered. */
  function assertCovered(rows: readonly Row[], keys: readonly SourceColumnRef[]): void {
    keys.forEach((key, at) => {
      const outside = key.period?.stretches?.outside;
      if (outside !== undefined && rows.some((row) => row[at] === outside)) {
        throw cannotShapeInSource("source_changed");
      }
    });
  }

  // ── Without grouping ──────────────────────────────────────────────────────────────────────

  async function shapeRows(): Promise<SourceShapeOutput> {
    const against = request.compare?.against;
    const wanted = new Set([
      ...Object.values(request.slots)
        .flat()
        .map((slot) => resolveField(slot, context)),
      ...(against?.kind === "measure" && against.field !== undefined ? [against.field] : []),
      ...(request.keep ?? []),
      ...sort.map((s) => s.field),
      ...calculated.flatMap((c) => basesOf(c.name)),
    ]);
    /** A formula per row the source can calculate: it comes out only of dataset columns. */
    const inSource = (name: string): FormulaField | undefined => {
      const field = prepared?.fields.get(name);
      return field?.inputs.every((one) => byName.has(one)) ? field : undefined;
    };
    // To cut by a formula, the source also calculates it. The value delivered is that of the engine.
    const sorted = [...new Set(sort.map((s) => s.field))].flatMap((name) => {
      const field = inSource(name);
      return field === undefined || field.masked ? [] : [{ name, formula: field.formula }];
    });
    // In the order of the result: the engine delivers the columns in that order.
    const picked = columns.filter((column) => wanted.has(column.name));
    const fields = picked.map((column) => ({ name: column.name, type: column.type }));
    const order = () => ({
      ...formulasFor({ calculated: sorted }),
      ...orderOf((field) => {
        const index = [...fields, ...sorted].findIndex((f) => f.name === field);
        return index === -1 ? null : { output: "field", index };
      }),
    });
    const plain = (rows: readonly Row[]) => rows.map((row) => row.slice(0, fields.length));
    const base = { filters, select: { kind: "rows" as const, fields } };

    let given: ShapeRequest["given"];
    let rows: readonly Row[];
    let truncated = false;
    if (limit !== undefined) {
      const found = await run({ ...base, ...order(), top: limit.count, keepOrder: true });
      if (found.truncated) throw tooMany(found.rows.length);
      given = { rowsBeforeLimit: totalRows(found.rows), prefix: true };
      rows = plain(found.rows);
    } else {
      let found = await run({ ...base, keepOrder: true });
      if (found.truncated && sort.length > 0) {
        // It still does not fit: the first ones in the requested order, marked as cut. With a part
        // of the order it is not known which are the first.
        const ordered = order();
        if (!ordered.orderComplete) throw cannotShapeInSource("order_not_in_source");
        found = await run({ ...base, ...ordered, keepOrder: true });
        given = { prefix: true };
      }
      truncated = found.truncated;
      rows = plain(found.rows);
    }
    // With all the rows, the engine counts the totals; with a part, they are asked for.
    const partial = given?.prefix === true || truncated;
    if (partial && shared.length > 0) {
      // First the columns, then the formulas: that is how they come in the response.
      const plainOnes = shared.filter((name) => !prepared?.fields.has(name));
      const calculatedOnes = shared.filter((name) => prepared?.fields.get(name)?.masked === false);
      const summaries = calculatedOnes.map((name): FormulaCallNode => {
        const field = inSource(name);
        if (field === undefined) throw cannotShapeInSource("measure_not_in_source");
        return { kind: "call", fn: "sum", args: [field.formula] };
      });
      const names = [...plainOnes, ...calculatedOnes];
      const measures: SourceMeasure[] = plainOnes.map((name) => ({
        agg: "sum",
        column: ref(name),
      }));
      const totals = await run({
        filters,
        select: { kind: "groups", keys: [], measures },
        keepOrder: false,
        ...formulasFor({ summaries }),
      });
      const typeOf = (name: string) => outputs.get(name)?.type ?? sourceColumn(name).type;
      const row = (totals.rows[0] ?? []) as readonly CommonValue[];
      const values = [
        ...measuresOf(row, 0, measures, plainOnes.map(typeOf)),
        ...calculatedOnes.map((name, at) =>
          exactTotal(row[measures.length + at] ?? null, typeOf(name), totals.exactDecimals),
        ),
      ];
      given = {
        ...given,
        totals: Object.fromEntries(names.map((n, i) => [n, values[i] ?? null])),
      };
    }
    const { filters: _applied, ...rest } = shape;
    return {
      input: { columns: picked, rows, truncated },
      request: { ...request, shape: rest, ...(given === undefined ? {} : { given }) },
    };
  }

  // ── Grouping ────────────────────────────────────────────────────────────────────────

  async function shapeGroups(
    groupBy: readonly string[],
    measures: readonly PageMeasure[],
  ): Promise<SourceShapeOutput> {
    const periods = await periodColumns();
    // The other period only counts the days that are compared with some.
    const paired = input.placed === undefined ? undefined : periods.get(input.placed.field);
    if (paired !== undefined && sourceColumn(paired.name).masked !== true) {
      filters.push(present(paired));
    }
    const keys = groupBy.map((name) => periods.get(name) ?? ref(name));
    const masked = (name: string) => outputs.get(name)?.masked === true;
    for (const key of keys) {
      if (key.type === "json" && !masked(key.name)) {
        throw cannotShapeInSource("measure_not_in_source");
      }
    }
    const counted = measures.map((measure): SourceMeasure => {
      if (measure.agg === "count_rows") return { agg: "count_rows", column: null };
      const column = ref(measure.field);
      const unsupported =
        measure.agg === "count_distinct"
          ? column.type === "json"
          : (measure.agg === "min" || measure.agg === "max") &&
            (column.type === "text" || column.type === "boolean");
      if (unsupported && !masked(measure.name)) {
        throw cannotShapeInSource("measure_not_in_source");
      }
      return { agg: measure.agg, column };
    });
    const names = measures.map((m) => m.name);
    const types = names.map((name) => outputs.get(name)?.type ?? "integer");
    const select = { kind: "groups" as const, keys, measures: counted };
    const groupColumns: ResultColumn[] = [...groupBy, ...names].map((name) => ({
      name,
      type: outputs.get(name)?.type ?? "integer",
      ...(masked(name) ? { masked: true as const } : {}),
    }));
    const rowOf = (row: Row): Row => [
      ...row.slice(0, keys.length),
      ...measuresOf(row, keys.length, counted, types),
    ];
    const named = (values: readonly CommonValue[]) =>
      Object.fromEntries(names.map((name, index) => [name, values[index] ?? null]));
    // The minimum is applied before ordering and cutting: if the source cuts, it applies it. Over
    // what comes back, the engine repeats it without changing anything: each group brings its
    // counts.
    const minimum: PushdownQuery["minimum"] = request.minimum && {
      rows: request.minimum.rows,
      values: names.flatMap((name, index) =>
        Object.hasOwn(request.minimum?.valueRows ?? {}, name) ? [index] : [],
      ),
      whole: request.minimum.whole,
    };
    const width = keys.length + counted.reduce((sum, m) => sum + widthOf(m), 0);
    const leaves = prepared === null ? [] : leavesOf(prepared);
    const ownSummaries = distinct(
      leaves.flatMap((leaf) =>
        leaf.kind === "summary" && leaf.grouping === prepared?.own ? [leaf.node] : [],
      ),
    );

    // With `sort`, the engine breaks ties of the groups by their keys; without it, they stay as
    // they appeared: only then does the arrival order matter, and not asking for it lets the source
    // group in parallel. With a minimum, without `sort` the engine orders them by the keys (ADR
    // 0282): the arrival order could follow a value that is not delivered, so it is not even asked
    // for.
    const byKeysOnly = sort.length === 0 && request.minimum !== undefined;
    const keepOrder = sort.length === 0 && keys.length > 0 && !byKeysOnly;
    const asked = { filters, select, ...formulasFor({ summaries: ownSummaries }) };
    /** The order the first groups are cut by. It fails if the source does not order them the same. */
    const cutOrder = (): SourceOrder[] => {
      const sorted = orderOf((field) => {
        const key = groupBy.indexOf(field);
        if (key !== -1) return { output: "key", index: key };
        // A formula that is a single summary, or a measure with another name, is also ordered
        // there.
        const formula = prepared?.fields.get(field)?.formula;
        const written = formula === undefined ? "" : printFormula(formula);
        const summary = ownSummaries.findIndex((node) => printFormula(node) === written);
        if (summary !== -1) {
          const rounded = ownSummaries[summary]?.fn === "average";
          return { output: "measure", index: counted.length + summary, rounded };
        }
        const measure = names.indexOf(formula?.kind === "measure" ? formula.name : field);
        if (measure === -1) return null;
        return { output: "measure", index: measure, rounded: counted[measure]?.agg === "avg" };
      });
      // The engine's tie break is by the keys, from smallest to largest. If the source orders them
      // the same, exactly the first ones come out; if any is text or the order goes through an
      // average, all the tied come out.
      const byKeys =
        sort.length > 0 &&
        sorted.orderComplete &&
        keys.every((key) => masked(key.name) || ORDERED_IN_SOURCE.has(key.type));
      // Ordered only by the keys, the source orders the first ones it knows how to order the same;
      // from the first text one, all the tied come out and the engine decides.
      const keyOrder: SourceOrder[] = [];
      for (const [index, key] of keys.entries()) {
        if (masked(key.name)) continue;
        if (!ORDERED_IN_SOURCE.has(key.type)) break;
        keyOrder.push({ output: "key", index, direction: "asc" });
      }
      const ties: SourceOrder[] = byKeys || byKeysOnly ? keyOrder : [];
      const order = [...sorted.order, ...ties];
      // Ordered only by empty columns, or only by the keys, the engine decides by them; if the
      // source does not order them the same (a text), it does not know which are the first.
      if (order.length === 0 && !keepOrder) throw cannotShapeInSource("order_not_in_source");
      return order;
    };
    const cutOrderIfKnown = (): SourceOrder[] | null => {
      try {
        return cutOrder();
      } catch (error) {
        if (isAppError(error) && error.details.problem === "truncated_input") return null;
        throw error;
      }
    };
    let order = input.cutsFirst === true && limit !== undefined ? cutOrderIfKnown() : null;
    let found = order === null ? await run({ ...asked, keepOrder }) : null;
    let groupCount: number | undefined;
    let withheld: NonNullable<ShapeRequest["given"]>["withheld"];
    if (found === null || found.truncated) {
      if (limit === undefined) throw cannotShapeInSource("too_many_groups");
      order ??= cutOrder();
      found = await run({ ...asked, order, top: limit.count, keepOrder, minimum });
      if (found.truncated) throw tooMany(found.rows.length);
      groupCount = totalRows(found.rows);
      if (minimum !== undefined) {
        const below = await run({
          filters,
          select,
          keepOrder: false,
          minimum: { ...minimum, countsBelow: true },
        });
        const [groups, ...incomplete] = (below.rows[0] ?? []).map(Number);
        withheld = {
          groups: groups ?? 0,
          measures: minimum.values.flatMap((at, i) => (incomplete[i] ? (names[at] ?? []) : [])),
        };
      }
    }
    assertCovered(found.rows, keys);
    const rows = found.rows.map((row) => rowOf(row.slice(0, width)));
    const wantsRest =
      limit?.rest === true &&
      (measures.length > 0 || prepared !== null) &&
      keys.length > 0 &&
      (groupCount ?? rows.length) > limit.count;

    /** The totals of the formulas a row of the response brings, by what each one says. */
    const totalsIn = (
      { exactDecimals }: SourceShapeRows,
      row: Row,
      from: number,
      summaries: readonly FormulaCallNode[],
    ): Totals => {
      const out = new Map<string, readonly CommonValue[]>();
      let at = from;
      for (const node of summaries) {
        const type = prepared?.kinds.get(node)?.type ?? "integer";
        const came = (row[at] ?? null) as CommonValue;
        const value = exactTotal(came, type, exactDecimals);
        out.set(printFormula(node), node.fn === "average" ? [value, row[at + 1] ?? null] : [value]);
        at += node.fn === "average" ? 2 : 1;
      }
      return out;
    };
    const withMeasures = (totals: Totals, values: Readonly<Record<string, CommonValue>>): Totals =>
      new Map([
        ...totals,
        ...Object.entries(values).map(([name, value]) => [measureKey(name), [value]] as const),
      ]);

    let totals: Record<string, CommonValue> | undefined;
    let whole: Totals = new Map();
    const { plan = NO_PLAN, others: apart = [] } = prepared ?? {};
    const cutsAt = (grouping: number) => plan.groupings[grouping]?.cuts ?? [];
    if (shared.length > 0 || apart.some((grouping) => wantsRest || cutsAt(grouping).length === 0)) {
      const summaries = distinct(plan.groupings.flatMap((one) => one.summaries));
      const sums = await run({
        filters,
        select: { kind: "groups", keys: [], measures: counted },
        keepOrder: false,
        ...formulasFor({ summaries }),
      });
      const row = sums.rows[0] ?? [];
      totals = named(measuresOf(row, 0, counted, types));
      whole = withMeasures(totalsIn(sums, row, width - keys.length, summaries), totals);
    }

    // A `TOTAL` that keeps some cut is another grouping: each group takes the value of its own.
    const byCuts = new Map<number, ReadonlyMap<string, Totals>>();
    const cutKey = (cuts: readonly number[], value: (at: number, place: number) => CommonValue) =>
      JSON.stringify(
        cuts.map((at, place) => {
          const key = keys[at];
          return key === undefined || masked(key.name)
            ? null
            : valueKey(key.type, value(at, place));
        }),
      );
    for (const grouping of apart) {
      const cuts = cutsAt(grouping);
      if (cuts.length === 0) continue;
      const { summaries = [], measures: named = [] } = plan.groupings[grouping] ?? {};
      const wanted = named.map(({ name }) => names.indexOf(name));
      const asked = wanted.flatMap((at) => counted[at] ?? []);
      const there = await run({
        filters,
        select: { kind: "groups", keys: cuts.flatMap((at) => keys[at] ?? []), measures: asked },
        keepOrder: false,
        ...formulasFor({ summaries }),
      });
      if (there.truncated) throw cannotShapeInSource("too_many_groups");
      assertCovered(
        there.rows,
        cuts.flatMap((at) => keys[at] ?? []),
      );
      const own = asked.reduce((sum, m) => sum + widthOf(m), cuts.length);
      const typesThere = wanted.map((at) => types[at] ?? "integer");
      byCuts.set(
        grouping,
        new Map(
          there.rows.map((row) => {
            const values = measuresOf(row, cuts.length, asked, typesThere);
            const measured = Object.fromEntries(
              named.map(({ name }, i) => [name, values[i] ?? null]),
            );
            return [
              cutKey(cuts, (_, place) => (row[place] ?? null) as CommonValue),
              withMeasures(totalsIn(there, row, own, summaries), measured),
            ];
          }),
        ),
      );
    }
    /** The totals in the order the shape engine reads them (`leavesOf`). */
    const inOrder = (from: (leaf: FormulaLeaf) => Totals | undefined): readonly CommonValue[] =>
      leaves.flatMap((leaf) => {
        const key = leaf.kind === "measure" ? measureKey(leaf.name) : printFormula(leaf.node);
        const found = from(leaf)?.get(key);
        // The warnings have no total of everything, and nobody reads it.
        return found ?? Array.from({ length: leafWidth(leaf) }, () => null);
      });
    const withTotals = rows.map((row, at): Row => {
      const own = withMeasures(
        totalsIn(found, found.rows[at] ?? [], width, ownSummaries),
        named(row.slice(keys.length) as CommonValue[]),
      );
      const totals = inOrder(({ grouping }) => {
        if (grouping === prepared?.own) return own;
        const cuts = cutsAt(grouping);
        if (cuts.length === 0) return whole;
        const same = byCuts.get(grouping)?.get(cutKey(cuts, (cut) => row[cut] as CommonValue));
        // Each query looks at the source at its moment: between one and another a new group could
        // arrive.
        if (same === undefined) throw cannotShapeInSource("source_changed");
        return same;
      });
      return [...row, ...totals];
    });

    // The shape engine receives one row per group: the maximum of a single value is that value.
    const { filters: _applied, ...kept } = shape;
    const rewritten: PageShape = {
      ...kept,
      // What comes back already has its periods: the engine groups by them as they are.
      ...(shape.groupBy === undefined ? {} : { groupBy: [...groupBy] }),
      ...(shape.measures === undefined
        ? {}
        : {
            measures: names.map((name) => ({ name, agg: "max" as const, field: name })),
          }),
    };
    const shaped: ShapeInput = {
      columns: [...groupColumns, ...totalColumns(leaves, groupColumns)],
      rows: withTotals,
      truncated: false,
    };
    const formulas = prepared && {
      columns,
      measures,
      at: groupColumns.length,
      all: inOrder(() => whole),
    };
    const given = {
      ...(totals === undefined ? {} : { totals }),
      ...(groupCount === undefined ? {} : { rowsBeforeLimit: groupCount }),
      ...(withheld === undefined ? {} : { withheld }),
      ...(formulas === null ? {} : { formulas }),
    };

    let rest: Record<string, CommonValue> | undefined;
    let restTotals: readonly CommonValue[] | undefined;
    if (wantsRest && limit !== undefined) {
      // Which are the first is said by the engine, with its order and its tie breaks.
      const first = await input.shape(shaped, {
        ...request,
        shape: { ...rewritten, limit: { count: limit.count, rest: false } },
        keep: [...(request.keep ?? []), ...groupBy],
        given,
      });
      // With a group that does not come out there is no rest, and that group does not count to pass
      // the limit either.
      const { groups: missing = 0 } = first.withheld ?? {};
      if (missing === 0 && first.rowsBeforeLimit > limit.count)
        rest = await restOf(first, limit.count);
    }

    const known = {
      ...given,
      ...(rest === undefined ? {} : { rest }),
      ...(formulas === null || restTotals === undefined
        ? {}
        : { formulas: { ...formulas, rest: restTotals } }),
    };
    return {
      input: shaped,
      request: { ...request, shape: rewritten, given: known },
      keys,
    };

    /** The measures of what is left outside the first ones. */
    async function restOf(
      first: ShapedResult,
      shown: number,
    ): Promise<Record<string, CommonValue>> {
      if (shown * keys.length > REST_MAX_KEY_VALUES) {
        throw cannotShapeInSource("rest_not_in_source");
      }
      const positions = groupBy.map((name) => first.columns.findIndex((c) => c.name === name));
      const exclude = first.rows.map((row) =>
        keys.map((key, index): SourceValue => {
          const value = (row[positions[index] ?? -1] ?? null) as CommonValue;
          if (!masked(key.name) && (key.type === "float" || key.type === "binary")) {
            throw cannotShapeInSource("rest_not_in_source");
          }
          return { type: key.type, value };
        }),
      );
      // If all the keys arrive empty there is a single group, and this is not reached.
      const others = await run({
        filters,
        select: { kind: "groups", keys: [], measures: counted },
        exclude: { keys, values: exclude },
        keepOrder: false,
        ...formulasFor({ summaries: ownSummaries }),
      }).catch((error: unknown) => {
        // The same question without the groups in view fit: those that do not fit in the source are
        // these.
        throw hasTooManyValues(error) ? cannotShapeInSource("rest_not_in_source") : error;
      });
      const row = others.rows[0] ?? [];
      const measured = named(measuresOf(row, 0, counted, types));
      const own = withMeasures(totalsIn(others, row, width - keys.length, ownSummaries), measured);
      // A `TOTAL` in the rest row is that of everything, as in the shape engine.
      restTotals = inOrder(({ grouping }) => (grouping === prepared?.own ? own : whole));
      return measured;
    }
  }
}
