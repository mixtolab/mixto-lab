/**
 * The data of an open page (F2 task 8, ADR 0183): the provider the batch data route passes to
 * `servePageData` (ADR 0166, point 6).
 *
 * What it promises:
 *
 * - **One query per dataset and parameters.** The widgets are joined by the dataset they name and
 *   the already resolved values of their parameters. Each group is **one** call to `runShapedQuery`:
 *   a query to the source (or a read of the cache) and **one** request in the thread group with all
 *   their shapes. Two widgets with the same shape ask for it only once.
 * - **Between instances, the result cache joins it.** Two identical requests, in the same process or
 *   in two instances, reach `runQuery` with the same key (ADR 0041): one wins the claim of the key
 *   and goes to the source, the other waits for what that one leaves. Here there is no memory of its
 *   own of what is in course, which would only hold inside a process.
 * - **A dataset read from a saved copy does not bring its rows** (ADR 0315). The copy calculates each
 *   shape of the group, all of them the same copy (`withSavedCopy`), and only the results travel.
 * - **Everything passes through the thread group** (`ShapeRunner`, ADR 0175), with whoever asks as
 *   owner: here no shape is applied and nothing is compared. The shapes with `compare` of a group go
 *   apart, through `runComparedQuery` (ADR 0162 and 0264), which compares them with the permissions
 *   of whoever looks; if the comparison fails, the current data arrive all the same.
 * - **A widget that fails does not bring down the others.** The error of a group is of its widgets;
 *   that of a shape, of its widget. Each part comes out as soon as its group finishes, in the order
 *   they finish.
 * - **What belongs to a model** (ADR 0246) is joined by question: two widgets that ask the same ask
 *   it once. Each statement of the engine passes through `runQuery` with the page, without cache
 *   yet.
 * - **What cuts:** the signal of whoever asks (closing the screen cuts the query and the thread).
 *   The groups run `parallel` at a time, the cap of queries of one person: a page with many datasets
 *   does not reject itself for filling the queue of its connection.
 * - **What does not fit in memory waits its turn** (ADR 0309). A group whose rows do not fit releases
 *   them and brings them back when there is room (`ShapeRunner.inTurn`). And the ones already known
 *   not to fit together are not asked for at once: that way the source does not answer twice.
 */
import { createHash } from "node:crypto";
import {
  type Actor,
  AppError,
  isAppError,
  PAGE_MAX_VARIABLES,
  PAGE_MAX_WIDGETS,
  type Page,
  type PageVariableValues,
  type PageWidget,
  pageComparisonRuleNames,
  pageVariableSchema,
  widgetDataVariables,
} from "@mixto/core";
import { type DataModel, type DataModelAnswer, measureDivides } from "@mixto/core/data-model";
import { formulaDivides } from "@mixto/core/formula";
import { workspace } from "@mixto/db";
import {
  type CalendarContext,
  calendarDateIn,
  type PageCompare,
  resolveDatePreset,
  resolveRangePreset,
  type ShapeContext,
  type ShapedResult,
  type ShapeRequest,
} from "@mixto/query";
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { eq } from "drizzle-orm";
import { z } from "zod";
import {
  DATA_PROTOCOL,
  DATA_SHAPE_CAUSES,
  DATA_SOURCE_CLASSES,
  type WidgetDataPart,
  type WithheldFromAgent,
} from "@/lib/viewer/protocol";
import { type AgentShapeOutcome, agentOutputOf, isSummary, runAgentShapes } from "./agent-data";
import { comparisonFailure } from "./comparison-failure";
import { older, runAsOf } from "./data-as-of";
import { variableTypesOf } from "./formula-context";
import { askDataModel } from "./model-query";
import type { OpenPageData, PageDataProvider } from "./page-viewer";
import { type ComparisonOutcome, runComparedQuery } from "./query-compare";
import {
  type ColumnSettings,
  type CopyReading,
  type QueryRunDeps,
  withSavedCopy,
} from "./query-run";
import { resultWeights, runShapedQuery, type ShapeOutcome } from "./query-shape";
import type { ShapeRunner } from "./shape-runner";
import { widgetFormulas } from "./widget-formulas";

/**
 * The longest the name of a variable in the request can be. A declared one is shorter
 * (`PAGE_NAME_PATTERN`, 40); 64 is the trim the engine uses for parameter names.
 */
export const VARIABLE_NAME_MAX = 64;
/**
 * The most the value of a variable can weigh, in characters of its JSON. The largest value a page
 * can declare is a list of 100 texts of 200 (about 20,400).
 */
export const VARIABLE_VALUE_MAX_CHARS = 32_768;
/** The deepest a value can be nested: no declarable one goes past an object or a list. */
export const VARIABLE_VALUE_MAX_DEPTH = 3;

/**
 * Whether the value fits in the caps: it walks at most `VARIABLE_VALUE_MAX_DEPTH` levels and adds
 * up its length until going past `VARIABLE_VALUE_MAX_CHARS`, and stops there. It does not call
 * `JSON.stringify` on what arrived: a value nested thousands of times does not make it walk it
 * whole.
 */
export function variableValueFits(value: unknown): boolean {
  let size = 0;
  const visit = (node: unknown, depth: number): boolean => {
    if (depth > VARIABLE_VALUE_MAX_DEPTH) return false;
    if (node === null || typeof node !== "object") {
      size += typeof node === "string" ? node.length + 2 : 8;
      return size <= VARIABLE_VALUE_MAX_CHARS;
    }
    const entries = Array.isArray(node) ? node.map((v) => ["", v] as const) : Object.entries(node);
    for (const [key, child] of entries) {
      size += key.length + 4;
      if (size > VARIABLE_VALUE_MAX_CHARS || !visit(child, depth + 1)) return false;
    }
    return true;
  };
  return visit(value, 0);
}

/**
 * The body of the data request of a page (`POST …/pages/[pageId]/data`). The variables have a cap
 * on name, value and count (review, K10): the body already has its own (`MAX_BODY_BYTES`), but
 * inside it a 900 KB name reached the rejection.
 */
export const pageDataRequestSchema = z.strictObject({
  protocol: z.literal(DATA_PROTOCOL),
  versionId: z.uuid(),
  // The value of each variable the viewer draws with (ADR 0178). The door checks it against the
  // published version, with the schema of the variables: one it does not declare or a value that
  // does not fit is rejected saying which (ADR 0185).
  variables: z
    .record(
      z.string().min(1).max(VARIABLE_NAME_MAX),
      z.unknown().refine(variableValueFits, { message: "value_too_large" }),
    )
    .refine((variables) => Object.keys(variables).length <= PAGE_MAX_VARIABLES, {
      message: "too_many_variables",
    }),
  widgets: z.array(z.string().min(1).max(200)).max(PAGE_MAX_WIDGETS),
});

export interface PageDataOptions {
  /** How many groups run at once: the cap of queries per person (`QUERY_MAX_PER_PERSON`). */
  readonly parallel: number;
  readonly signal?: AbortSignal | undefined;
  /**
   * Notes in the security log a denied permission that comes out as a part, inside a 200 response
   * (SR-07, ADR 0122): the route passes `getSecurityLog().registerDenied`. It is mandatory so that
   * no caller can leave a 403 unnoted.
   */
  readonly registerDenied: (error: AppError) => void;
  /** Tests pass their thread group; without it, that of the process. */
  readonly runner?: ShapeRunner | undefined;
  /** The clock of «today» for relative dates. */
  readonly now?: (() => Date) | undefined;
  /**
   * The data go to an agent (ADR 0271): the analyst. Same person, same page and same variables;
   * sensitive columns come empty and each connection's level for agents applies.
   */
  readonly reader?: "agent" | undefined;
}

type Binding = NonNullable<PageWidget["data"]>;
type Variables = Page["variables"];

// ── The variables ──────────────────────────────────────────────────────────────────────

/**
 * The value of each variable for the shapes (a range is `[from, to]`) and for the dataset
 * parameters (a range is `{ kind: "fixed", from, to }`). `values` are those of the view, already
 * checked against the published version by the door (`openPageData`, ADR 0178 and 0185): those of
 * the web address or the preference, or that of the page for the one that did not arrive. A
 * relative date is resolved only once, with today's day in the workspace zone, and the same one
 * travels to the shape and to the query. One that goes out of the calendar is left unchosen.
 */
export function resolveVariables(
  variables: Variables,
  values: PageVariableValues,
  calendar: CalendarContext,
): { shape: Record<string, unknown>; param: Record<string, unknown> } {
  const shape: Record<string, unknown> = {};
  const param: Record<string, unknown> = {};
  for (const [name, declared] of Object.entries(variables)) {
    const given = Object.hasOwn(values, name) ? values[name] : declared.default;
    // The variable with the value of the view in its place: that way the type of the value comes
    // from that of the variable. The door already checked it; one that does not fit is left
    // unchosen.
    const parsed = pageVariableSchema.safeParse({ ...declared, default: given });
    const variable = parsed.success ? parsed.data : null;
    let forShape: unknown = null;
    let forParam: unknown = null;
    try {
      if (variable === null || variable.default === null) {
        // Nothing chosen: that way it travels to the shape and to the parameter.
      } else if (variable.type === "date") {
        const value =
          variable.default.kind === "fixed"
            ? variable.default.value
            : resolveDatePreset(variable.default.preset, calendar);
        forShape = value;
        forParam = value;
      } else if (variable.type === "date_range") {
        const range =
          variable.default.kind === "fixed"
            ? { from: variable.default.from, to: variable.default.to }
            : resolveRangePreset(variable.default, calendar);
        forShape = [range.from, range.to];
        forParam = { kind: "fixed", from: range.from, to: range.to };
      } else {
        forShape = variable.default;
        forParam = variable.default;
      }
    } catch (error) {
      if (!isAppError(error) || error.details.reason !== "date_out_of_range") throw error;
    }
    shape[name] = forShape;
    param[name] = forParam;
  }
  return { shape, param };
}

/**
 * The dates the page is showing: its date range variable, if it has exactly one and it holds a
 * value, resolved like the data's (ADR 0297).
 */
export function pagePeriodDates(
  variables: Variables,
  values: PageVariableValues,
  calendar: CalendarContext,
): { from: string; to: string } | null {
  const ranges = Object.entries(variables).filter(([, v]) => v.type === "date_range");
  const [only] = ranges;
  if (ranges.length !== 1 || only === undefined) return null;
  const range = resolveVariables(variables, values, calendar).shape[only[0]];
  if (!Array.isArray(range)) return null;
  const [from, to] = range;
  return typeof from === "string" && typeof to === "string" ? { from, to } : null;
}

/**
 * An agent is told apart what it gets, summaries or rows: a connection may give one and not the
 * other (ADR 0271).
 */
function askedByAnswer(shapes: ReadonlyMap<string, ShapeRequest>) {
  const summaries = new Map([...shapes].filter(([, shape]) => isSummary(shape)));
  const rows = new Map([...shapes].filter(([, shape]) => !isSummary(shape)));
  return [
    [summaries, "aggregates"],
    [rows, "rows"],
  ] as const;
}

/** The variables of type `field` with their candidates, for the slots and the order. */
export function fieldChoices(variables: Variables, values: Record<string, unknown>) {
  const fields: Record<string, { value: unknown; choices: string[] }> = {};
  for (const [name, variable] of Object.entries(variables)) {
    if (variable.type !== "field") continue;
    fields[name] = { value: values[name], choices: variable.choices.map((c) => c.field) };
  }
  return fields;
}

// ── The groups ─────────────────────────────────────────────────────────────────────────

/** A stable text for a JSON value: the keys of each object, sorted. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * The fields of the main shape that the widget options name: `{ kind: "field", field }`, the same
 * reading as the page check (`optionReferences` of `@mixto/widgets`, ADR 0157).
 */
export function optionFields(options: unknown): string[] {
  const out: string[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length === 2 && record.kind === "field" && typeof record.field === "string") {
      out.push(record.field);
      return;
    }
    if (keys.length === 2 && record.kind === "variable" && typeof record.name === "string") return;
    for (const key of keys) visit(record[key]);
  };
  visit(options);
  return out;
}

/**
 * What the data of a widget depend on, besides the values of its variables: two drafts with the same
 * one ask for the same, and moving a widget or renaming it does not read its data again (ADR 0329).
 */
export function dataFingerprint(page: Page, widget: PageWidget): string {
  const { data, modelData } = widget;
  const asked = canonical([
    data,
    data && page.datasets[data.dataset],
    modelData,
    modelData && page.models[modelData.model],
    widgetDataVariables(widget).map((name) => page.variables[name]),
    [...pointFields(widget), ...optionFields(widget.options)].sort(),
  ]);
  return createHash("sha256").update(asked).digest("base64url");
}

/** The fields of the chosen point that the widget interactions use. */
function pointFields(widget: PageWidget): string[] {
  const out: string[] = [];
  for (const action of widget.interactions ?? []) {
    if (action.action === "set_variable" && action.from) out.push(action.from.field);
    if (action.action === "open_page") {
      for (const value of Object.values(action.pass ?? {})) {
        if (value.kind === "point") out.push(value.field);
      }
    }
  }
  return out;
}

function shapeRequest(
  result: Pick<Binding, "shape" | "slots" | "compare">,
  keep: readonly string[],
): ShapeRequest {
  return {
    ...(result.shape === undefined ? {} : { shape: result.shape }),
    slots: result.slots,
    ...(result.compare === undefined ? {} : { compare: { against: result.compare.against } }),
    ...(keep.length === 0 ? {} : { keep: [...new Set(keep)].sort() }),
  };
}

/** What a widget asks for: its main shape and its additional ones, each with its key in the group. */
interface Ask {
  readonly widget: string;
  readonly main: string;
  readonly extra: ReadonlyMap<string, string>;
}

export interface Group {
  readonly datasetId: string;
  readonly params: Record<string, unknown>;
  /** Key → the shape. Two widgets with the same shape share a key. */
  readonly shapes: Map<string, ShapeRequest>;
  /** The keys of the shapes that are compared, with their whole `compare`. */
  readonly compares: Map<string, { readonly spec: PageCompare; readonly path: string }>;
  readonly asks: Ask[];
}

/** Joins the widgets by dataset and values of its parameters. */
export function groupWidgets(
  widgets: readonly PageWidget[],
  datasets: Page["datasets"],
  params: Record<string, unknown>,
): Group[] {
  const groups = new Map<string, Group>();
  for (const widget of widgets) {
    const data = widget.data;
    if (data === undefined) continue;
    const dataset = datasets[data.dataset];
    // The published document already validated that the alias exists.
    if (dataset === undefined) continue;
    const values: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(data.params)) {
      values[name] = value.kind === "variable" ? (params[value.name] ?? null) : value.value;
    }
    const key = canonical([dataset.id, values]);
    let group = groups.get(key);
    if (group === undefined) {
      group = {
        datasetId: dataset.id,
        params: values,
        shapes: new Map(),
        compares: new Map(),
        asks: [],
      };
      groups.set(key, group);
    }
    const add = (request: ShapeRequest, compare: PageCompare | undefined, path: string): string => {
      // The same shape compared in another way (another range parameter) is another one.
      const shapeKey = canonical(compare === undefined ? request : [request, compare]);
      group.shapes.set(shapeKey, request);
      if (compare !== undefined) group.compares.set(shapeKey, { spec: compare, path });
      return shapeKey;
    };
    const at = `/widgets/${widget.id}/data`;
    const main = add(
      shapeRequest(data, [...pointFields(widget), ...optionFields(widget.options)]),
      data.compare,
      `${at}/compare`,
    );
    const extra = new Map<string, string>();
    for (const [name, result] of Object.entries(data.extra ?? {})) {
      extra.set(name, add(shapeRequest(result, []), result.compare, `${at}/extra/${name}/compare`));
    }
    group.asks.push({ widget: widget.id, main, extra });
  }
  return [...groups.values()];
}

// ── The format of each column ─────────────────────────────────────────────────────────

/** The aggregations whose result is still what the column was: a sum of amounts is an amount. */
const KEEPS_MEANING = new Set(["sum", "avg", "min", "max"]);

/**
 * The setting of each output column of a shape that keeps the meaning of the dataset column it
 * comes from (ADR 0166, «Format (task 8)»): the column itself (without grouping, in a grouping or
 * in `keep`), a sum, an average, a minimum or a maximum of it, and the running total of one of
 * those. A count, a share or a ratio do not keep it: without a setting, the type rules. The label
 * travels with the same rule (ADR 0193): the sum of «Ventas» is called «Ventas», and a count is
 * left without a label. A formula carries the currency or unit given by the columns it uses
 * (`ShapedColumn.magnitude`, ADR 0274), and nothing else: none lends it its label or its decimals.
 */
export function columnFormats(
  request: ShapeRequest,
  settings: readonly ColumnSettings[],
  columns: ShapedResult["columns"] = [],
): Map<string, ColumnSettings> {
  const byName = new Map(settings.map((s) => [s.name, s]));
  const out = new Map<string, ColumnSettings>();
  const inherit = (name: string, from: string, source: ReadonlyMap<string, ColumnSettings>) => {
    const found = source.get(from);
    if (found !== undefined) out.set(name, { ...found, name });
  };
  const shape = request.shape;
  if (shape?.groupBy === undefined && shape?.measures === undefined) {
    // Without grouping or aggregating, the result columns are the dataset's.
    for (const [name, found] of byName) out.set(name, found);
  }
  for (const field of [...(shape?.groupBy ?? []), ...(request.keep ?? [])]) {
    inherit(field, field, byName);
  }
  for (const measure of shape?.measures ?? []) {
    if (measure.agg !== "count_rows" && KEEPS_MEANING.has(measure.agg)) {
      inherit(measure.name, measure.field, byName);
    }
  }
  for (const { name, magnitude } of columns) {
    if (magnitude === undefined) continue;
    const money = magnitude.kind === "currency";
    out.set(name, {
      name,
      label: null,
      format: money ? "currency" : "number",
      decimals: null,
      currency: money ? magnitude.name : null,
      unit: money ? null : magnitude.name,
    });
  }
  for (const calculated of shape?.calculated ?? []) {
    if (calculated.op === "cumulative") inherit(calculated.name, calculated.field, out);
  }
  return out;
}

/**
 * Where each output column comes from (`WidgetColumn.agg`, ADR 0243): without grouping or
 * aggregating, the dataset's go as they are (`value`); with measures, each one carries its
 * aggregation. The group keys, the accompanying fields and the calculated ones do not carry it.
 * With a row cap without a row for the rest, none: the rows that arrive are only the first ones,
 * and adding them up does not give the total.
 */
export function columnAggregations(
  request: ShapeRequest,
  names: readonly string[],
): Map<string, NonNullable<WidgetColumn["agg"]>> {
  const shape = request.shape;
  if (shape?.limit !== undefined && !shape.limit.rest) return new Map();
  const calculated = new Set((shape?.calculated ?? []).map((entry) => entry.name));
  if (shape?.groupBy === undefined && shape?.measures === undefined) {
    return new Map(
      names.filter((name) => !calculated.has(name)).map((name) => [name, "value" as const]),
    );
  }
  return new Map((shape.measures ?? []).map((measure) => [measure.name, measure.agg]));
}

/**
 * The output columns whose figure comes from a division (`WidgetColumn.divided`, ADR 0261): an
 * average, a ratio, a share, a formula that divides and whatever is calculated with them.
 */
export function dividedColumns(request: ShapeRequest): Set<string> {
  const shape = request.shape;
  const calculated = shape?.calculated ?? [];
  const out = new Set(
    [
      ...(shape?.measures ?? []).filter((measure) => measure.agg === "avg"),
      ...calculated.filter((entry) => entry.op === "ratio" || entry.op === "share"),
    ].map((entry) => entry.name),
  );
  // A running total or a formula may name a calculated one declared later: it is repeated until
  // none is added.
  let before: number;
  do {
    before = out.size;
    for (const entry of calculated) {
      const divides =
        entry.op === "formula"
          ? formulaDivides(entry.formula, (name) => out.has(name))
          : entry.op === "cumulative" && out.has(entry.field);
      if (divides) out.add(entry.name);
    }
  } while (out.size > before);
  return out;
}

function withSettings(
  { notices: _notices, ...result }: ShapedResult,
  formats: ReadonlyMap<string, ColumnSettings>,
  aggregations: ReadonlyMap<string, NonNullable<WidgetColumn["agg"]>>,
  divided: ReadonlySet<string>,
): WidgetResult {
  return {
    ...result,
    columns: result.columns.map(({ magnitude: _magnitude, ...column }) => {
      const found = formats.get(column.name);
      const agg = aggregations.get(column.name);
      return {
        ...column,
        ...(agg === undefined ? {} : { agg }),
        ...(divided.has(column.name) ? { divided: true as const } : {}),
        ...(!found || found.label === null ? {} : { label: found.label }),
        ...(!found || found.format === null ? {} : { format: found.format }),
        ...(!found || found.decimals === null ? {} : { decimals: found.decimals }),
        ...(!found || found.currency === null ? {} : { currency: found.currency }),
        ...(!found || found.unit === null ? {} : { unit: found.unit }),
      };
    }),
  };
}

// ── What is asked to a model ─────────────────────────────────────────────────────

type ModelBinding = NonNullable<PageWidget["modelData"]>;

interface ModelAsk {
  readonly widget: string;
  readonly slots: ModelBinding["slots"];
}

export interface ModelGroup {
  readonly modelId: string;
  readonly question: Readonly<Record<string, unknown>>;
  readonly asks: ModelAsk[];
}

/**
 * The question of a widget with the values of its variables. A filter whose variable has nothing
 * chosen is not applied, as in the shape of a dataset.
 */
function questionOf(
  data: ModelBinding,
  variables: Record<string, unknown>,
): Readonly<Record<string, unknown>> {
  const filters = (data.filters ?? []).flatMap((filter): Record<string, unknown>[] => {
    if (!("value" in filter)) return [{ field: filter.field, op: filter.op }];
    const value =
      filter.value.kind === "variable" ? variables[filter.value.name] : filter.value.value;
    const empty =
      value === null ||
      value === undefined ||
      value === "" ||
      (Array.isArray(value) && value.length === 0);
    return empty ? [] : [{ field: filter.field, op: filter.op, value }];
  });
  // Whatever does not fit the contract (a value of another type) the engine says on asking.
  return {
    measures: data.measures,
    by: data.by ?? [],
    filters,
    relations: data.relations ?? [],
    currency: data.currency ?? null,
    compare: null,
    sort: data.sort ?? [],
    limit: data.limit ?? null,
  };
}

/** Joins the widgets that ask the same thing to the same model. */
export function groupModelWidgets(
  widgets: readonly PageWidget[],
  models: Page["models"],
  variables: Record<string, unknown>,
): ModelGroup[] {
  const groups = new Map<string, ModelGroup>();
  for (const widget of widgets) {
    const data = widget.modelData;
    if (data === undefined) continue;
    const model = models?.[data.model];
    // The published document already validated that the alias exists.
    if (model === undefined) continue;
    const modelId = model.id.toLowerCase();
    const question = questionOf(data, variables);
    const key = canonical([modelId, question]);
    const group = groups.get(key) ?? { modelId, question, asks: [] };
    groups.set(key, group);
    group.asks.push({ widget: widget.id, slots: data.slots });
  }
  return [...groups.values()];
}

/** The setting of a column according to the measure or dimension of the model it comes from. */
function modelColumn(
  model: DataModel,
  column: DataModelAnswer["columns"][number],
): WidgetResult["columns"][number] {
  const source = column.role === "measure" ? model.measures : model.dimensions;
  // The common date is not among the dimensions: its visible name is said by `time`.
  const piece = Object.hasOwn(source, column.name)
    ? source[column.name]
    : column.name === model.time?.dimension
      ? model.time
      : undefined;
  return {
    name: column.name,
    type: column.type,
    role: column.role,
    label: piece?.label ?? column.name,
    ...(column.masked === undefined ? {} : { masked: column.masked }),
    ...(column.role === "measure" && measureDivides(model, column.name)
      ? { divided: true as const }
      : {}),
    ...(column.format === undefined ? {} : { format: column.format }),
    ...(column.decimals === undefined ? {} : { decimals: column.decimals }),
    ...(column.currency === undefined ? {} : { currency: column.currency }),
    ...(column.unit === undefined ? {} : { unit: column.unit }),
  };
}

/** The answer of the engine as the result a widget draws. */
export function modelResult(
  model: DataModel,
  answer: DataModelAnswer,
  slots: ModelBinding["slots"],
): WidgetResult {
  const names = answer.columns.map((column) => column.name);
  // Without a chosen currency, a measure with several arrives in several columns of the same name:
  // a widget cannot know which to draw, and adding them up would be wrong.
  if (new Set(names).size !== names.length) {
    throw new AppError("conflict", "A measure comes in more than one currency", {
      details: { reason: "mixed_currencies" },
    });
  }
  return {
    columns: answer.columns.map((column) => modelColumn(model, column)),
    rows: answer.rows,
    slots,
    restRow: answer.restRow,
    rowsBeforeLimit: answer.rows.length,
    truncated: answer.notices.some((notice) => notice.code === "truncated"),
  };
}

// ── The parts ─────────────────────────────────────────────────────────────────────────

/**
 * The error says it did not fit: the rows arrived cut and nothing can be calculated over a part, or
 * the shapes ask for more memory than the installation gives them.
 */
function tooMuchData({ details }: AppError): boolean {
  return (
    details.problem === "truncated_input" ||
    details.problem === "comparison_truncated" ||
    (details.reason === "shape_too_heavy" && details.limit !== "time")
  );
}

/**
 * What is missing is a copy: that of the dataset, or those that join the tables of a model (ADR
 * 0272).
 */
const COPY_CAUSES = ["saved_copy_missing", "needs_saved_copy"] as const;

export function errorPart(widget: string, error: AppError): WidgetDataPart {
  if (error.code === "forbidden") return { widget, status: "forbidden" };
  const sourceClass = DATA_SOURCE_CLASSES.find((c) => c === error.details.errorClass);
  const { problem, cause } = error.details;
  const shapeCause = DATA_SHAPE_CAUSES.find(
    // The cause of a formula that does not fit says what is wrong with it: that belongs to whoever
    // edits the page.
    (c) => c === (problem === "invalid_formula" ? problem : cause),
  );
  const copyCause = COPY_CAUSES.find((c) => c === error.details.reason);
  return {
    widget,
    status: "error",
    code: error.code,
    ...(error.code === "source_error" && sourceClass ? { sourceClass } : {}),
    ...(tooMuchData(error) ? { cause: "too_much_data" } : {}),
    ...(copyCause === undefined ? {} : { cause: copyCause }),
    ...(error.code === "validation_failed" && shapeCause ? { shapeCause } : {}),
  };
}

/** The comparison as a widget receives it: without what only serves the engine. */
function widgetComparison(outcome: ComparisonOutcome): NonNullable<WidgetResult["comparison"]> {
  if (!outcome.ok) {
    const cause = comparisonFailure(outcome.error);
    return { failed: true, ...(cause === undefined ? {} : { cause }) };
  }
  const { against, measures, values, periods } = outcome.comparison;
  // The engine delivers the previous year as a one-year shift: it is named for what it is, whether
  // the page or a saved rule asked for it that way.
  const aYear = against.kind === "shift" && against.unit === "year" && against.amount === 1;
  return {
    against: {
      kind: aYear ? "previous_year" : against.kind,
      ...("field" in against ? { field: against.field } : {}),
    },
    measures,
    values,
    periods,
  };
}

/** What an agent was not given of a result, or `null` if it has everything. */
function withheldIn(outcome: ShapeOutcome | AgentShapeOutcome): WithheldFromAgent | null {
  if (!outcome.ok || !("withheld" in outcome)) return null;
  const { withheld: groups, withheldValues: values, restWithheld: rest } = outcome;
  return groups > 0 || values > 0 || rest ? { groups, values, rest } : null;
}

function partsOf(
  group: Group,
  results: ReadonlyMap<string, ShapeOutcome>,
  settings: readonly ColumnSettings[],
  comparisons: ReadonlyMap<string, ComparisonOutcome>,
  withheld: ReadonlyMap<string, WithheldFromAgent>,
): WidgetDataPart[] {
  const toWidgetResult = (key: string, result: ShapedResult): WidgetResult => {
    const request = group.shapes.get(key);
    if (request === undefined) return result;
    const names = result.columns.map((column) => column.name);
    const written = withSettings(
      result,
      columnFormats(request, settings, result.columns),
      columnAggregations(request, names),
      dividedColumns(request),
    );
    const compared = comparisons.get(key);
    return compared === undefined
      ? written
      : { ...written, comparison: widgetComparison(compared) };
  };
  return group.asks.map((ask) => {
    const outcome = (key: string): ShapeOutcome =>
      results.get(key) ?? {
        ok: false,
        error: new AppError("internal", "The shape did not come back"),
      };
    const main = outcome(ask.main);
    if (!main.ok) return errorPart(ask.widget, main.error);
    const extra: Record<string, WidgetResult> = {};
    const shaped = [{ request: group.shapes.get(ask.main), result: main.result }];
    for (const [name, key] of ask.extra) {
      const got = outcome(key);
      // A widget draws all its shapes or none: a missing totals row would mislead.
      if (!got.ok) return errorPart(ask.widget, got.error);
      extra[name] = toWidgetResult(key, got.result);
      shaped.push({ request: group.shapes.get(key), result: got.result });
    }
    const mainWithheld = withheld.get(ask.main);
    const extraWithheld = Object.fromEntries(
      [...ask.extra].flatMap(([name, key]) => {
        const found = withheld.get(key);
        return found === undefined ? [] : [[name, found] as const];
      }),
    );
    return {
      widget: ask.widget,
      status: "ok",
      data: { main: toWidgetResult(ask.main, main.result), extra },
      ...remarksOf(shaped),
      ...(mainWithheld === undefined && Object.keys(extraWithheld).length === 0
        ? {}
        : { withheld: { main: mainWithheld, extra: extraWithheld } }),
    };
  });
}

/** What is said of a widget's formulas next to its figures (ADR 0274, point 5). */
function remarksOf(
  shaped: readonly { readonly request: ShapeRequest | undefined; readonly result: ShapedResult }[],
): Pick<Extract<WidgetDataPart, { status: "ok" }>, "notices" | "formulas" | "emptyVariables"> {
  const formulas = widgetFormulas(shaped.flatMap(({ request }) => request ?? []));
  const said = shaped.flatMap(({ result }) => result.notices ?? []);
  const emptyVariables = said.flatMap((one) =>
    one.code === "empty_variable" ? [one.variable] : [],
  );
  const notices = (["empty_operands", "comparison_required"] as const).filter((code) =>
    said.some((one) => one.code === code),
  );
  return {
    ...(notices.length === 0 ? {} : { notices }),
    ...(formulas.length === 0 ? {} : { formulas }),
    ...(emptyVariables.length === 0 ? {} : { emptyVariables: [...new Set(emptyVariables)] }),
  };
}

const isCancelled = (error: unknown) => isAppError(error) && error.details.reason === "cancelled";

/**
 * The provider of a request. Each group asks for its data with the actor of whoever looks: the page
 * permission was already checked by `openPageData`, that of the dataset and the row and column
 * access are checked by `runQuery` on each call.
 */
export function pageDataProvider(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  options: PageDataOptions,
): PageDataProvider {
  return (open) => serve(deps, actor, workspaceId, options, open);
}

async function* serve(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  options: PageDataOptions,
  open: OpenPageData,
): AsyncGenerator<WidgetDataPart> {
  if (open.widgets.length === 0) return;
  const [space] = await deps.db
    .select({ timezone: workspace.timezone, weekStart: workspace.weekStart })
    .from(workspace)
    .where(eq(workspace.id, workspaceId));
  if (space === undefined) throw new AppError("not_found", "The workspace does not exist");
  const now = options.now?.() ?? new Date();
  const { variables } = open.page.document;
  const today = calendarDateIn(space.timezone, now);
  const values = resolveVariables(variables, open.page.variables, {
    today,
    weekStart: space.weekStart,
  });
  const variableTypes = variableTypesOf(variables);
  const fields: ShapeContext["fields"] = fieldChoices(variables, values.shape);
  const groups = groupWidgets(open.widgets, open.page.document.datasets, values.param);
  const modelGroups = groupModelWidgets(open.widgets, open.page.document.models, values.shape);

  /** The error of a group as that of its widgets. A cancellation cuts the whole request. */
  const failureOf = (error: unknown, context: Record<string, string>): AppError => {
    if (isCancelled(error) || options.signal?.aborted) throw error;
    if (!isAppError(error)) {
      deps.logger.error("page.data.failed", { ...context, error });
      return new AppError("internal", "The data could not be computed");
    }
    if (error.code === "forbidden") options.registerDenied(error);
    if (error.code === "internal") deps.logger.error("page.data.failed", { ...context, error });
    return error;
  };

  const pageRules = new Set(pageComparisonRuleNames({ variables, widgets: [...open.widgets] }));
  // Whoever only sees the page runs its datasets through it (ADR 0183): the engine checks that the
  // published version declares them.
  const via = { pageId: open.page.view.id };

  const forAgent = options.reader === "agent";
  const agentReadsRows = async (datasetId: string) =>
    (await agentOutputOf(deps, { workspaceId, datasetId })).level === "rows";

  /**
   * The shapes of a group: the compared ones go apart, with their two periods. Of a dataset read
   * from a saved copy, both come from the same one (ADR 0315). An agent asks for summaries and for
   * rows with different permissions: each request opens its own.
   */
  const shapesOf = (group: Group) => {
    if (forAgent) return shapesFrom(group, undefined);
    const { datasetId, params } = group;
    const asked = { datasetId, params, origin: "page", page: via, signal: options.signal } as const;
    return withSavedCopy(deps, actor, workspaceId, asked, (copy) => shapesFrom(group, copy));
  };
  const shapesFrom = async (group: Group, copy: CopyReading | null | undefined) => {
    const results = new Map<string, ShapeOutcome>();
    const comparisons = new Map<string, ComparisonOutcome>();
    const withheld = new Map<string, WithheldFromAgent>();
    let columnSettings: readonly ColumnSettings[] = [];
    // The saved copy went past the freshness its dataset declared: it is shown, and it is said.
    let late = false;
    let asOf: Date | null = null;
    // Two periods are compared over rows. A connection that gives an agent only summaries, or
    // nothing, is asked without comparing, through the rules for agents.
    const compares =
      forAgent && group.compares.size > 0 && !(await agentReadsRows(group.datasetId))
        ? new Map<string, never>()
        : group.compares;
    const plain = new Map([...group.shapes].filter(([key]) => !compares.has(key)));
    if (compares.size > 0) {
      const compared = await runComparedQuery(
        { ...deps, securityLog: { registerDenied: options.registerDenied } },
        actor,
        workspaceId,
        {
          datasetId: group.datasetId,
          params: group.params,
          results: new Map(
            [...compares].map(([key, compare]) => [
              key,
              { shape: group.shapes.get(key) ?? { slots: {} }, compare },
            ]),
          ),
          variables: values.shape,
          variableTypes,
          fields,
          pageRules,
          signal: options.signal,
          runner: options.runner,
          page: via,
          copy,
          agent: forAgent,
          onColumnSettings: (found) => {
            columnSettings = found;
          },
        },
      );
      late = compared.late;
      asOf = compared.asOf;
      for (const [key, outcome] of compared.results) {
        if (outcome.ok) {
          results.set(key, outcome);
          if (outcome.comparison !== null) comparisons.set(key, outcome.comparison);
          continue;
        }
        // It was already asked of the source, and it does not fit there either: asking for it as
        // without comparing would be the same query with the same answer.
        if (outcome.error.details.problem === "truncated_input") {
          results.set(key, outcome);
          continue;
        }
        // The current data could not be assembled along with the other period (both do not fit in
        // memory, for example): it is asked as without comparing, and only the comparison is left
        // failed.
        const shape = group.shapes.get(key);
        if (shape !== undefined) plain.set(key, shape);
        comparisons.set(key, { ok: false, error: outcome.error });
      }
    }
    for (const [shapes, ask] of forAgent ? askedByAnswer(plain) : [[plain, null] as const]) {
      if (shapes.size === 0) continue;
      const request = {
        datasetId: group.datasetId,
        params: group.params,
        results: shapes,
        variables: values.shape,
        variableTypes,
        today,
        fields,
        signal: options.signal,
        runner: options.runner,
        page: via,
        copy,
      };
      let shaped: Awaited<ReturnType<typeof runShapedQuery | typeof runAgentShapes>>;
      try {
        shaped =
          ask === null
            ? await runShapedQuery(deps, actor, workspaceId, request)
            : await runAgentShapes(deps, actor, workspaceId, { ...request, answer: ask });
      } catch (error) {
        // A connection may give an agent summaries and not rows: what it refuses does not take
        // the rest of the group with it.
        if (ask === null || !isAppError(error) || error.code !== "forbidden") throw error;
        options.registerDenied(error);
        for (const key of shapes.keys()) results.set(key, { ok: false, error });
        continue;
      }
      columnSettings = shaped.columnSettings;
      late ||= shaped.run.saved?.late === true;
      asOf = older(asOf, runAsOf(shaped.run, now));
      for (const [key, outcome] of shaped.results) {
        results.set(key, outcome);
        const missing = withheldIn(outcome);
        if (missing !== null) withheld.set(key, missing);
      }
    }
    return { results, comparisons, withheld, columnSettings, late, asOf };
  };

  const runGroup = async (group: Group): Promise<WidgetDataPart[]> => {
    try {
      const { results, comparisons, withheld, columnSettings, late, asOf } = await shapesOf(group);
      const marks = {
        ...(late ? { stale: true } : {}),
        ...(asOf === null ? {} : { asOf: asOf.toISOString() }),
      };
      return partsOf(group, results, columnSettings, comparisons, withheld).map((part) =>
        part.status === "ok" ? { ...part, ...marks } : part,
      );
    } catch (error) {
      const failure = failureOf(error, { datasetId: group.datasetId });
      return group.asks.map((ask) => errorPart(ask.widget, failure));
    }
  };

  const runModelGroup = async (group: ModelGroup): Promise<WidgetDataPart[]> => {
    try {
      const { answer, model, saved, asOf } = await askDataModel(deps, actor, workspaceId, {
        modelId: group.modelId,
        question: group.question,
        origin: forAgent ? "agent" : "page",
        page: { pageId: open.page.view.id },
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
      const notices = [...new Set(answer.notices.map((notice) => notice.code))].filter(
        (code) => code !== "truncated",
      );
      return group.asks.map((ask) => {
        try {
          return {
            widget: ask.widget,
            status: "ok",
            data: { main: modelResult(model, answer, ask.slots), extra: {} },
            ...(saved?.late === true ? { stale: true } : {}),
            ...(asOf === null ? {} : { asOf: asOf.toISOString() }),
            ...(notices.length === 0 ? {} : { notices }),
          };
        } catch (error) {
          if (!isAppError(error)) throw error;
          return errorPart(ask.widget, error);
        }
      });
    } catch (error) {
      const failure = failureOf(error, { modelId: group.modelId });
      return group.asks.map((ask) => errorPart(ask.widget, failure));
    }
  };

  // `parallel` groups at a time; each one delivers its parts as soon as it finishes. What each
  // result weighed the last time says which ones would only release each other's rows.
  const weights = groups.length === 0 ? null : resultWeights(options.runner);
  const waiting = [
    ...groups.map((group) => ({
      run: () => runGroup(group),
      weight: () => weights?.of(group.datasetId, group.params) ?? 0,
    })),
    ...modelGroups.map((group) => ({ run: () => runModelGroup(group), weight: () => 0 })),
  ];
  const running = new Map<
    number,
    { readonly weight: number; readonly parts: Promise<{ id: number; parts: WidgetDataPart[] }> }
  >();
  let next = 0;
  /** The first one that can start now: a light one does not wait for the heavy ones ahead. */
  const startable = () => {
    const inProgress = [...running.values()].reduce((sum, { weight }) => sum + weight, 0);
    for (const [at, group] of waiting.entries()) {
      const weight = group.weight();
      if (weight > 0 && weights?.fitTogether(inProgress, weight) === false) continue;
      waiting.splice(at, 1);
      return { run: group.run, weight };
    }
    return undefined;
  };
  const launch = () => {
    while (running.size < Math.max(1, options.parallel)) {
      const group = startable();
      if (group === undefined) break;
      const id = next++;
      running.set(id, {
        weight: group.weight,
        parts: group.run().then((parts) => ({ id, parts })),
      });
    }
  };
  try {
    launch();
    while (running.size > 0) {
      const { id, parts } = await Promise.race([...running.values()].map((group) => group.parts));
      running.delete(id);
      launch();
      yield* parts;
    }
  } finally {
    // If whoever reads left (or a group threw because of cancellation), those still in course
    // finish on their own with the signal: here it is only avoided that their rejection is left
    // unhandled.
    for (const pending of running.values()) pending.parts.catch(() => {});
  }
}
