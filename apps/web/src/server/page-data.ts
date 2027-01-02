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
  filterOperand,
  GRANULARITIES,
  granularityVariable,
  isAppError,
  PAGE_MAX_VARIABLES,
  PAGE_MAX_WIDGETS,
  type Page,
  type PageModelField,
  type PageVariableValues,
  type PageWidget,
  pageComparisonRuleNames,
  pageVariableSchema,
  questionColumns,
  widgetDataVariables,
} from "@mixto/core";
import {
  DATA_MODEL_ERROR_CODES,
  type DataModel,
  type DataModelAnswer,
  type DataModelNotice,
  type OwnColumns,
  usesComparison,
  withOwnColumns,
} from "@mixto/core/data-model";
import { formulaDivides } from "@mixto/core/formula";
import { workspace } from "@mixto/db";
import {
  type CalendarContext,
  type ChosenPeriod,
  calendarDateIn,
  chosenPeriod,
  type PageCompare,
  resolveDatePreset,
  resolveRangePreset,
  type ShapeContext,
  type ShapedResult,
  type ShapeRequest,
} from "@mixto/query";
import { atOnce } from "@mixto/query/model";
import type { NeededWholes, WidgetColumn, WidgetResult } from "@mixto/widgets";
import { eq } from "drizzle-orm";
import { z } from "zod";
import {
  DATA_PROTOCOL,
  DATA_SHAPE_CAUSES,
  DATA_SOURCE_CLASSES,
  type DataErrorCause,
  SET_NOTICES,
  SPLIT_PERIODS,
  type SplitPeriod,
  type WidgetDataPart,
  type WithheldFromAgent,
} from "@/lib/viewer/protocol";
import { type AgentShapeOutcome, agentOutputOf, isSummary, runAgentShapes } from "./agent-data";
import { columnFormats } from "./column-formats";
import { comparisonFailure } from "./comparison-failure";
import { older, runAsOf } from "./data-as-of";
import { publishedDataModels } from "./data-models";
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
import { sharedAsks, turnsOf } from "./turns";
import {
  aggregationOf,
  type CutQuestion,
  chosenField,
  modelWholes,
  type Slots,
  shapeWholes,
  type WidgetWholes,
} from "./wholes";
import { widgetFormulas } from "./widget-formulas";

export type { WidgetWholes } from "./wholes";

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
  /** Whoever asks edits the page: a widget that fails says which field it is missing. */
  readonly naming?: boolean | undefined;
  /**
   * Nobody asked for these data: a screen opens with them (ADR 0359). From a source that charges for
   * each reading only what is already kept comes; the rest says `nothing_kept`.
   */
  readonly unasked?: boolean | undefined;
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
export function dataFingerprint(
  page: Page,
  widget: PageWidget,
  wholes?: NeededWholes | undefined,
): string {
  const { data, modelData } = widget;
  const asked = canonical([
    data,
    data && page.datasets[data.dataset],
    modelData,
    modelData && page.models[modelData.model],
    // With the formulas of the page it uses: changing one reads its data again.
    modelData && questionColumns(page, modelData),
    widgetDataVariables(widget).map((name) => page.variables[name]),
    [...pointFields(widget), ...optionFields(widget.options)].sort(),
    ...(wholes === undefined ? [] : [wholes]),
  ]);
  return createHash("sha256").update(asked).digest("base64url");
}

/** The fields of the chosen point that the widget interactions use. */
function pointFields(widget: Pick<PageWidget, "interactions">): string[] {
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

/** What a widget asks for: its main shape, its additional ones and its wholes, by key in the group. */
interface Ask {
  readonly widget: string;
  readonly main: string;
  readonly extra: ReadonlyMap<string, string>;
  /** What the rows of its main shape may not give added up (ADR 0403). */
  readonly wholes: ReadonlyMap<string, string>;
  /** What the page calls the field a variable has chosen, by its name (ADR 0423). */
  readonly chosen: ReadonlyMap<string, string>;
}

/** The fields those slots take from a variable, with the name its choice has in the page. */
export function chosenNames(
  slots: readonly NonNullable<PageWidget["data"]>["slots"][],
  variables: Variables,
  params: Readonly<Record<string, unknown>>,
): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const ref of slots.flatMap((one) => Object.values(one).flat())) {
    if (typeof ref === "string") continue;
    const variable = Object.hasOwn(variables, ref.name) ? variables[ref.name] : undefined;
    if (variable?.type !== "field") continue;
    const value = params[ref.name] ?? variable.default;
    const label = variable.choices.find((choice) => choice.field === value)?.label;
    if (label !== undefined) out.set(String(value), label);
  }
  return out;
}

const withNames = (result: WidgetResult, names: ReadonlyMap<string, string>): WidgetResult =>
  names.size === 0
    ? result
    : {
        ...result,
        columns: result.columns.map((column) => {
          const label = names.get(column.name);
          return label === undefined ? column : { ...column, label };
        }),
      };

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
  variables: Variables = {},
  needed: {
    readonly wholes?: WidgetWholes | undefined;
    readonly fields?: ShapeContext["fields"];
  } = {},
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
    const control = granularityVariable(data.params, variables);
    const unit =
      control === undefined ? undefined : GRANULARITIES.find((u) => u === params[control]);
    const add = (
      request: ShapeRequest,
      declared: PageCompare | undefined,
      path: string,
    ): string => {
      const compare =
        unit !== undefined && declared && !declared.unit && declared.against.kind !== "measure"
          ? { ...declared, unit }
          : declared;
      // The same shape compared in another way (another range parameter) is another one.
      const shapeKey = canonical(compare === undefined ? request : [request, compare]);
      group.shapes.set(shapeKey, request);
      if (compare !== undefined) group.compares.set(shapeKey, { spec: compare, path });
      return shapeKey;
    };
    const at = `/widgets/${widget.id}/data`;
    const request = shapeRequest(data, [...pointFields(widget), ...optionFields(widget.options)]);
    const main = add(request, data.compare, `${at}/compare`);
    const extra = new Map<string, string>();
    for (const [name, result] of Object.entries(data.extra ?? {})) {
      extra.set(name, add(shapeRequest(result, []), result.compare, `${at}/extra/${name}/compare`));
    }
    // One the page already asks for, with that name, is not asked for twice.
    const own = Object.entries(needed.wholes?.get(widget.id) ?? {}).filter(
      ([name]) => !Object.hasOwn(data.extra ?? {}, name),
    );
    const asked = shapeWholes(
      request,
      Object.fromEntries(own),
      columnAggregations(request, []),
      needed.fields,
      data.compare !== undefined,
    );
    const slots = [data, ...Object.values(data.extra ?? {})].map((result) => result.slots);
    group.asks.push({
      widget: widget.id,
      main,
      extra,
      wholes: new Map(
        [...asked].map(([name, whole]) => [name, add(whole, data.compare, `${at}/compare`)]),
      ),
      chosen: chosenNames(slots, variables, params),
    });
  }
  return [...groups.values()];
}

// `columnFormats` lives in `column-formats.ts`: the page check reads it too.
export { columnFormats };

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
 * average, a ratio, a share, a formula that divides and whatever is calculated with them. What is read from a
 * calculated column that already divides says it in its settings (ADR 0520); here, the formulas that name one.
 */
export function dividedColumns(
  request: ShapeRequest,
  settings: readonly ColumnSettings[] = [],
): Set<string> {
  const dividing = new Set(settings.flatMap(({ name, divided }) => (divided ? [name] : [])));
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
          ? formulaDivides(
              entry.formula,
              (name) => out.has(name),
              ({ name }) => dividing.has(name),
            )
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
        ...(divided.has(column.name) || found?.divided ? { divided: true as const } : {}),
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

/**
 * What a widget is compared with that is not in its question: another measure of the same answer, or
 * nothing, because what its page says could not be read.
 */
type ComparedApart =
  | { readonly kind: "measure"; readonly field: string }
  | { readonly kind: "failed"; readonly error: AppError };

/** A binding with what its variables chose: what is asked for, and what goes in each slot. */
type SettledBinding = Omit<ModelBinding, "slots" | "sort"> & {
  readonly slots: Slots;
  readonly sort: readonly (Omit<NonNullable<ModelBinding["sort"]>[number], "field"> & {
    readonly field: string;
  })[];
};

interface ModelAsk {
  readonly widget: string;
  readonly slots: Slots;
  /** What the page calls the measure a variable has chosen, by its name (ADR 0438). */
  readonly chosen: ReadonlyMap<string, string>;
  readonly apart?: ComparedApart | undefined;
  /** What its rows may not give added up (ADR 0403): which ones, the published model says. */
  readonly wholes?: NeededWholes | undefined;
}

type ModelWidgetQuestion = Readonly<Record<string, unknown>> &
  CutQuestion & { readonly columns?: OwnColumns; readonly compare: ChosenPeriod | null };

export interface ModelGroup {
  readonly modelId: string;
  readonly question: ModelWidgetQuestion;
  /**
   * The other period of its sets cannot be known: without it they would be others, so it is not asked.
   */
  readonly failed?: unknown;
  readonly asks: ModelAsk[];
}

/** What the page names and the values chosen on it: with that, a binding becomes a question. */
interface PageChoices {
  readonly variables: Record<string, unknown>;
  /** The named rules the page names (`pageComparisonRuleNames`). */
  readonly pageRules: ReadonlySet<string>;
  /** Those of type `field`, with what they can choose. */
  readonly fields?: ShapeContext["fields"];
}

/**
 * The binding of a widget with what its variables chose (ADR 0438). Of the measures one can choose, only
 * the chosen one is asked for: each of the others would be a figure nobody looks at, asked every time.
 */
function settle(
  { interactions, options }: PageWidget,
  data: ModelBinding,
  fields: ShapeContext["fields"],
): SettledBinding {
  const chosen = (ref: PageModelField) => chosenField(ref, fields) ?? [];
  const slots = Object.fromEntries(
    Object.entries(data.slots).map(([slot, refs]) => [slot, refs.flatMap(chosen)]),
  );
  // Two orders may end up going by the same measure, one of them with a variable: the first one says it.
  const ordered = new Set<string>();
  const sort = (data.sort ?? []).flatMap(({ field: ref, ...how }) => {
    const field = chosenField(ref, fields);
    const key = canonical([field, how.part]);
    if (field === null || ordered.has(key)) return [];
    ordered.add(key);
    return [{ ...how, field }];
  });
  const against = data.compare?.against;
  const named = new Set([
    ...Object.values(slots).flat(),
    ...sort.map((one) => one.field),
    ...(against?.kind === "measure" ? [against.field] : []),
    ...pointFields({ interactions }),
    ...optionFields(options),
  ]);
  const variables = [...Object.values(data.slots).flat(), ...(data.sort ?? []).map((s) => s.field)];
  const choices = new Set(
    variables.flatMap((ref) =>
      typeof ref === "string" ? [] : (fields?.[ref.name]?.choices ?? []),
    ),
  );
  const measures = data.measures.filter((name) => !choices.has(name) || named.has(name));
  return { ...data, slots, sort, measures };
}

/** What a widget over a model is compared with: a period goes in its question, the rest does not. */
function comparedOf(
  { compare }: ModelBinding,
  choices: PageChoices,
): { readonly period: ChosenPeriod | null; readonly apart?: ComparedApart } {
  if (compare === undefined) return { period: null };
  const { against } = compare;
  if (against.kind === "measure") return { period: null, apart: against };
  try {
    return { period: chosenPeriod(against, choices, "/compare/against") };
  } catch (error) {
    if (!isAppError(error)) throw error;
    return { period: null, apart: { kind: "failed", error } };
  }
}

/** The periods the sets of a widget are looked at in, as the question takes them. */
interface SetsPeriod {
  /** Whatever the variable is worth: what is not two days the contract of the question says. */
  readonly during: unknown;
  readonly against: ChosenPeriod | null;
  readonly until: "same_point" | null;
}

/** In which periods the sets of a widget are looked at, if it says them apart (ADR 0467). */
function setsPeriodOf(
  { setsPeriod, compare }: ModelBinding,
  choices: PageChoices,
  period: ChosenPeriod | null,
): { readonly ofSets: SetsPeriod | null; readonly failed?: unknown } {
  if (setsPeriod === undefined) return { ofSets: null };
  const { during, against } = setsPeriod;
  // With nothing chosen in its control, in the days of the widget, as a filter that is not applied.
  const days = during && (filterOperand(during, choices.variables)?.value ?? null);
  // What it does not say apart is as in its figures.
  const { until } = against === undefined ? { until: compare?.until } : setsPeriod;
  const said = (other: ChosenPeriod | null): SetsPeriod => ({
    during: days ?? null,
    against: other,
    until: other === null ? null : (until ?? null),
  });
  if (against === undefined) return { ofSets: said(period) };
  try {
    return { ofSets: said(chosenPeriod(against, choices, "/setsPeriod/against")) };
  } catch (error) {
    if (!isAppError(error)) throw error;
    return { ofSets: said(null), failed: error };
  }
}

/**
 * The question of a widget with the values of its variables. Which filters apply is decided as in
 * the shape of a dataset (`filterOperand`), and the sets in the same way.
 */
function questionOf(
  page: Pick<Page, "measures">,
  data: SettledBinding,
  variables: Record<string, unknown>,
  period: ChosenPeriod | null,
  setsPeriod: SetsPeriod | null,
): ModelWidgetQuestion {
  const columns = questionColumns(page, data);
  const filters = (data.filters ?? []).flatMap((filter): Record<string, unknown>[] => {
    if (!("value" in filter)) return [{ field: filter.field, op: filter.op }];
    const chosen = filterOperand(filter.value, variables);
    return chosen === null ? [] : [{ field: filter.field, op: filter.op, value: chosen.value }];
  });
  const sets = (data.sets ?? []).flatMap((set) => {
    const chosen = filterOperand(set, variables);
    return chosen === null ? [] : [chosen.value];
  });
  // Whatever does not fit the contract (a value of another type) the engine says on asking.
  return {
    ...(columns === undefined ? {} : { columns }),
    measures: data.measures,
    by: data.by ?? [],
    filters,
    relations: data.relations ?? [],
    currency: data.currency ?? null,
    // Two widgets may choose the same one, one of them with a variable.
    sets: [...new Set(sets)],
    setsPeriod,
    compare: period,
    until: period === null ? null : (data.compare?.until ?? null),
    before: data.before ?? null,
    sort: data.sort,
    limit: data.limit ?? null,
  };
}

/** Joins the widgets that ask the same thing to the same model. */
export function groupModelWidgets(
  widgets: readonly PageWidget[],
  page: Pick<Page, "models" | "measures" | "variables">,
  choices: PageChoices,
  wholes: WidgetWholes = new Map(),
): ModelGroup[] {
  const groups = new Map<string, ModelGroup>();
  for (const widget of widgets) {
    const data = widget.modelData;
    if (data === undefined) continue;
    const model = page.models[data.model];
    // The published document already validated that the alias exists.
    if (model === undefined) continue;
    const modelId = model.id.toLowerCase();
    const { period, apart } = comparedOf(data, choices);
    const settled = settle(widget, data, choices.fields);
    const { ofSets, failed } = setsPeriodOf(data, choices, period);
    const question = questionOf(page, settled, choices.variables, period, ofSets);
    const key = canonical([modelId, question, failed === undefined ? null : widget.id]);
    const group = groups.get(key) ?? {
      modelId,
      question,
      asks: [],
      ...(failed === undefined ? {} : { failed }),
    };
    groups.set(key, group);
    const needed = wholes.get(widget.id);
    group.asks.push({
      widget: widget.id,
      slots: settled.slots,
      chosen: chosenNames([data.slots], page.variables, choices.variables),
      ...(apart === undefined ? {} : { apart }),
      ...(needed === undefined ? {} : { wholes: needed }),
    });
  }
  return [...groups.values()];
}

/**
 * How a measure puts its rows together, like a column of a dataset: with it a widget knows whether it
 * may add up what it draws, and two of the same column (its lowest and its highest) are told apart. A
 * photo of each date says it apart, because its rows are not added up over the dates.
 */
function calculationOf(
  model: DataModel,
  { name, role }: DataModelAnswer["columns"][number],
): Pick<WidgetResult["columns"][number], "agg" | "perDate"> {
  const measure =
    role === "measure" && Object.hasOwn(model.measures, name) ? model.measures[name] : undefined;
  if (measure?.value.kind !== "aggregate") return {};
  const { agg } = measure.value;
  return measure.overTime === undefined ? { agg } : { perDate: agg };
}

/** The setting of a column according to the measure or dimension of the model it comes from. */
export function modelColumn(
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
    label: column.label ?? piece?.label ?? column.name,
    ...calculationOf(model, column),
    ...(column.masked === undefined ? {} : { masked: column.masked }),
    ...(column.divided === undefined ? {} : { divided: column.divided }),
    ...(column.format === undefined ? {} : { format: column.format }),
    ...(column.decimals === undefined ? {} : { decimals: column.decimals }),
    ...(column.currency === undefined ? {} : { currency: column.currency }),
    ...(column.unit === undefined ? {} : { unit: column.unit }),
    ...(column.ordered === undefined ? {} : { ordered: column.ordered }),
  };
}

const isNumeric = ({ type }: DataModelAnswer["columns"][number]): boolean =>
  type === "integer" || type === "decimal" || type === "float";

const failed = (error: AppError): NonNullable<WidgetResult["comparison"]> => {
  const cause = comparisonFailure(error);
  return { failed: true, ...(cause === undefined ? {} : { cause }) };
};

/**
 * What the figures of an answer are compared with, as a widget reads that of a dataset (ADR 0264 and
 * 0431). `undefined`: it is not compared.
 */
function modelComparison(
  model: DataModel,
  answer: DataModelAnswer,
  apart: ComparedApart | undefined,
): WidgetResult["comparison"] {
  const { columns, rows, comparison, notices } = answer;
  if (apart?.kind === "failed") return failed(apart.error);
  if (apart?.kind === "measure") {
    const base = columns.findIndex((one) => one.name === apart.field && one.role === "measure");
    const against = columns[base];
    const measures = columns.filter((one) => one.role === "measure" && one !== against);
    const compared = measures.filter(isNumeric);
    if (against === undefined || !isNumeric(against) || compared.length === 0) {
      return { failed: true, cause: "nothing_to_compare" };
    }
    return {
      against: apart,
      periods: null,
      measures: compared.map((one) => one.name),
      values: rows.map((row) => compared.map(() => row[base] ?? null)),
    };
  }
  if (comparison === null) return undefined;
  const sides = columns.flatMap((one, at) =>
    one.part === "comparison" ? [{ name: one.name, at }] : [],
  );
  const lost = new Map(
    notices.flatMap((one) =>
      one.code === "measure_not_available" ? [[one.measure, one.reason] as const] : [],
    ),
  );
  if (sides.length > 0 && sides.every(({ name }) => lost.has(name))) {
    const late = [...lost.values()].includes("after_today");
    return { failed: true, ...(late ? { cause: "after_today" } : {}) };
  }
  // One that already looks at the other period brings only its own figure, and it is not an error.
  if (
    sides.length === 0 &&
    !columns.some((one) => one.role === "measure" && usesComparison(model, one.name))
  ) {
    return { failed: true, cause: "nothing_to_compare" };
  }
  const { against, shift, current, compared, inProgress, samePoint } = comparison;
  return {
    against: { kind: against, ...(shift === undefined ? {} : { shift }) },
    periods: {
      current,
      comparison: compared,
      inProgress,
      ...(samePoint === undefined ? {} : { samePoint }),
    },
    measures: sides.map(({ name }) => name),
    values: rows.map((row) => sides.map(({ at }) => row[at] ?? null)),
    ...allOfThen(answer),
  };
}

/** The levels a date without its pair falls in all the same: it counts in their rows (ADR 0255). */
const WITH_ALL_DATES: ReadonlySet<string> = new Set(["month", "quarter", "year"]);

/** Whether all that the other period had is in some row; nothing if rows were left out. */
function allOfThen({
  columns,
  rows,
  restRow,
  rowsBeforeLimit,
  comparison,
  notices,
}: DataModelAnswer): { readonly complete?: boolean } {
  const cut =
    (restRow === null && rows.length < rowsBeforeLimit) ||
    notices.some(({ code }) => code === "truncated");
  if (cut || comparison === null) return {};
  const byDay = columns.some(({ level }) => level !== undefined && !WITH_ALL_DATES.has(level));
  return { complete: !byDay || comparison.unpaired.compared.length === 0 };
}

/** The answer of the engine as the result a widget draws. */
export function modelResult(
  model: DataModel,
  answer: DataModelAnswer,
  slots: Slots,
  apart?: ComparedApart,
): WidgetResult {
  // What comparing adds to each measure travels in `comparison`, as in a dataset.
  const own = answer.columns.flatMap((column, at) =>
    column.part === undefined ? [{ column, at }] : [],
  );
  const names = own.map(({ column }) => column.name);
  // Without a chosen currency, a measure with several arrives in several columns of the same name:
  // a widget cannot know which to draw, and adding them up would be wrong.
  if (new Set(names).size !== names.length) {
    throw new AppError("conflict", "A measure comes in more than one currency", {
      details: { reason: "mixed_currencies" },
    });
  }
  const comparison = modelComparison(model, answer, apart);
  return {
    columns: own.map(({ column }) => modelColumn(model, column)),
    rows:
      own.length === answer.columns.length
        ? answer.rows
        : answer.rows.map((row) => own.map(({ at }) => row[at] ?? null)),
    slots,
    restRow: answer.restRow,
    rowsBeforeLimit: answer.rowsBeforeLimit,
    truncated: answer.notices.some((notice) => notice.code === "truncated"),
    ...(comparison === undefined ? {} : { comparison }),
    ...(answer.before === undefined ? {} : { before: answer.before }),
  };
}

/**
 * A whole, with how each measure puts its rows together: also one the model declares, which in the
 * rows is only known by its name. With it a widget says «Average» or «Highest» and not «Total».
 */
function modelWhole(
  model: DataModel,
  answer: DataModelAnswer,
  slots: Slots,
  apart?: ComparedApart,
): WidgetResult {
  const result = modelResult(model, answer, slots, apart);
  return {
    ...result,
    columns: result.columns.map((column) => {
      const agg = column.role === "measure" ? aggregationOf(model, column.name) : undefined;
      return agg === undefined ? column : { ...column, agg };
    }),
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
 * What is missing is something kept: the copy of the dataset, those that join the tables of a model
 * (ADR 0272), or an earlier reading of what nobody asked for (ADR 0359).
 */
const KEPT_CAUSES = ["saved_copy_missing", "needs_saved_copy", "nothing_kept"] as const;

/** Asking in another way may be answered: nobody cut it, and nothing has to be waited for. */
const ofTheQuestion = ({ code, details }: AppError): boolean =>
  code !== "internal" &&
  code !== "rate_limited" &&
  details.reason !== "cancelled" &&
  !KEPT_CAUSES.some((cause) => cause === details.reason);

/**
 * The field a widget asks for and is not there, by the name it is asked with: a column of its
 * dataset, or a metric or a cut of its model. It is not told apart from one whoever asks cannot see.
 */
function missingField(error: AppError): string | null {
  if (error.code !== "validation_failed") return null;
  const { problem, reason, field, name, measure } = error.details;
  const missing =
    problem === "unknown_field" ? field : reason === "unknown_name" ? (measure ?? name) : null;
  return typeof missing === "string" ? missing : null;
}

/**
 * Why a model does not answer, when nothing above says it better. It knows why, and asking again gives
 * the same: it is never said as a failure of its own.
 */
function modelCause({
  details: { reason, grain },
}: AppError): { cause: DataErrorCause; period?: SplitPeriod } | null {
  if (!DATA_MODEL_ERROR_CODES.some((code) => code === reason)) return null;
  if (reason !== "grain_not_available") return { cause: "model_cannot_answer" };
  const period = SPLIT_PERIODS.find((one) => one === grain);
  return period ? { cause: "period_split", period } : { cause: "detail_not_available" };
}

/** `naming`: whoever asks edits the page, and is told which field is missing. */
export function errorPart(widget: string, error: AppError, naming = false): WidgetDataPart {
  if (error.code === "forbidden") return { widget, status: "forbidden" };
  const sourceClass = DATA_SOURCE_CLASSES.find((c) => c === error.details.errorClass);
  const { problem, cause } = error.details;
  const shapeCause = DATA_SHAPE_CAUSES.find(
    // The cause of a formula that does not fit says what is wrong with it: that belongs to whoever
    // edits the page.
    (c) => c === (problem === "invalid_formula" ? problem : cause),
  );
  const keptCause = KEPT_CAUSES.find((c) => c === error.details.reason);
  const missing = missingField(error);
  return {
    widget,
    status: "error",
    code: error.code,
    ...(error.code === "source_error" && sourceClass ? { sourceClass } : {}),
    ...modelCause(error),
    ...(tooMuchData(error) ? { cause: "too_much_data" } : {}),
    ...(keptCause === undefined ? {} : { cause: keptCause }),
    ...(missing === null ? {} : { cause: "missing_field", ...(naming ? { field: missing } : {}) }),
    ...(error.code === "validation_failed" && shapeCause ? { shapeCause } : {}),
  };
}

/** The comparison as a widget receives it: without what only serves the engine. */
function widgetComparison(outcome: ComparisonOutcome): NonNullable<WidgetResult["comparison"]> {
  if (!outcome.ok) return failed(outcome.error);
  const { against, measures, values, periods, complete } = outcome.comparison;
  // The engine delivers the previous year as a one-year shift: it is named for what it is, whether
  // the page or a saved rule asked for it that way.
  const aYear = against.kind === "shift" && against.unit === "year" && against.amount === 1;
  return {
    against: {
      kind: aYear ? "previous_year" : against.kind,
      ...("field" in against ? { field: against.field } : {}),
      ...(against.kind === "shift" && !aYear
        ? { shift: { amount: against.amount, unit: against.unit } }
        : {}),
    },
    measures,
    values,
    periods,
    ...(complete === undefined ? {} : { complete }),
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
  naming: boolean,
): WidgetDataPart[] {
  const toWidgetResult = (key: string, result: ShapedResult): WidgetResult => {
    const request = group.shapes.get(key);
    if (request === undefined) return result;
    const names = result.columns.map((column) => column.name);
    const written = withSettings(
      result,
      columnFormats(request, settings, result.columns),
      columnAggregations(request, names),
      dividedColumns(request, settings),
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
    if (!main.ok) return errorPart(ask.widget, main.error, naming);
    const extra: Record<string, WidgetResult> = {};
    const shaped = [{ request: group.shapes.get(ask.main), result: main.result }];
    for (const [name, key] of ask.extra) {
      const got = outcome(key);
      // A widget draws all its shapes or none: a missing totals row would mislead.
      if (!got.ok) return errorPart(ask.widget, got.error, naming);
      extra[name] = withNames(toWidgetResult(key, got.result), ask.chosen);
      shaped.push({ request: group.shapes.get(key), result: got.result });
    }
    // One that could not be calculated leaves the widget without its figure, never with another one.
    const wholes = [...ask.wholes].map(([name, key]) => {
      const got = outcome(key);
      return [name, got.ok ? toWidgetResult(key, got.result) : null] as const;
    });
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
      data: {
        main: withNames(toWidgetResult(ask.main, main.result), ask.chosen),
        extra,
        ...(wholes.length === 0 ? {} : { wholes: Object.fromEntries(wholes) }),
      },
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
): Pick<
  Extract<WidgetDataPart, { status: "ok" }>,
  "notices" | "emptyFigures" | "formulas" | "emptyVariables"
> {
  const formulas = widgetFormulas(shaped.flatMap(({ request }) => request ?? []));
  const said = shaped.flatMap(({ result }) => result.notices ?? []);
  const emptyVariables = said.flatMap((one) =>
    one.code === "empty_variable" ? [one.variable] : [],
  );
  const notices = (["empty_operands", "comparison_required"] as const).filter((code) =>
    said.some((one) => one.code === code),
  );
  const emptyFigures = said.flatMap((one) => (one.code === "empty_operands" ? [one.field] : []));
  return {
    ...(notices.length === 0 ? {} : { notices }),
    ...(emptyFigures.length === 0 ? {} : { emptyFigures: [...new Set(emptyFigures)] }),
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
  const forAgent = options.reader === "agent";
  // An agent does not get them: with the whole and its parts it would work out what it was not given.
  const wholes = forAgent ? undefined : open.page.wholes;
  const { datasets } = open.page.document;
  const groups = groupWidgets(open.widgets, datasets, values.param, variables, { wholes, fields });
  const pageRules = new Set(pageComparisonRuleNames({ variables, widgets: [...open.widgets] }));
  const choices = { variables: values.shape, pageRules, fields };
  const modelGroups = groupModelWidgets(open.widgets, open.page.document, choices, wholes);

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

  // Whoever only sees the page runs its datasets through it (ADR 0183): the engine checks that the
  // published version declares them.
  const via = { pageId: open.page.view.id };

  const naming = options.naming === true;
  /** What is published of the model of a group. One the page brings is known by its column or by its name (ADR 0368
   * and 0390). */
  const modelOf = async ({ modelId, question }: ModelGroup): Promise<DataModel | undefined> => {
    const published = (await publishedDataModels(deps.db, workspaceId, [modelId])).get(modelId);
    return published ? withOwnColumns(published, question.columns) : undefined;
  };

  /** The missing field of a model by the name the person gave it, while the model still says it. */
  const withModelLabels = async (
    group: ModelGroup,
    parts: WidgetDataPart[],
  ): Promise<WidgetDataPart[]> => {
    if (!parts.some((part) => part.status === "error" && part.field !== undefined)) return parts;
    // The label is a courtesy: if it cannot be read, the widget still says why it failed.
    const model = await modelOf(group).catch(() => undefined);
    const labelOf = (name: string) =>
      [model?.measures, model?.dimensions].flatMap((all) =>
        all !== undefined && Object.hasOwn(all, name) ? [all[name]?.label ?? name] : [],
      )[0] ?? name;
    return parts.map((part) =>
      part.status === "error" && part.field !== undefined
        ? { ...part, field: labelOf(part.field) }
        : part,
    );
  };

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
          unasked: options.unasked,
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
        unasked: options.unasked,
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
      return partsOf(group, results, columnSettings, comparisons, withheld, naming).map((part) =>
        part.status === "ok" ? { ...part, ...marks } : part,
      );
    } catch (error) {
      const failure = failureOf(error, { datasetId: group.datasetId });
      return group.asks.map((ask) => errorPart(ask.widget, failure, naming));
    }
  };

  // One question to a model is several to its source, asked at once: all those of the page share the
  // same turns, so a page never has more running than one person can (ADR 0437).
  const turns = turnsOf(options.parallel);
  const shared = sharedAsks();
  const askModel = (modelId: string, question: ModelWidgetQuestion) =>
    askDataModel(deps, actor, workspaceId, {
      modelId,
      question,
      origin: forAgent ? "agent" : "page",
      page: { pageId: open.page.view.id },
      unasked: options.unasked,
      turns,
      shared,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });

  /**
   * The answer to a question that compares. If it cannot be answered with the other period, it is asked
   * without it: the current figures arrive all the same, and only the comparison is left failed, as in a
   * dataset. What fails because of something else fails the same again, and that is what is told.
   */
  const askCompared = async (modelId: string, question: ModelWidgetQuestion) => {
    try {
      return { ...(await askModel(modelId, question)), failure: undefined };
    } catch (error) {
      if (question.compare === null || !isAppError(error) || !ofTheQuestion(error)) throw error;
      const plain = await askModel(modelId, { ...question, compare: null, until: null });
      return { ...plain, failure: { kind: "failed", error } as const };
    }
  };

  /** The wholes of the widgets of a group, each question once. */
  const wholesOf = async (group: ModelGroup, model: DataModel, comparable: boolean) => {
    // It is compared like its parts, as in a dataset (ADR 0404): with what could not be, neither is it.
    const whole = comparable ? group.question : { ...group.question, compare: null, until: null };
    /** What fails leaves its widget without the figure. */
    const without = (error: unknown): null => {
      // What nobody asked for and is not kept is calculated when the person asks for it.
      if (isAppError(error) && error.details.reason === "nothing_kept") throw error;
      failureOf(error, { modelId: group.modelId });
      return null;
    };
    const answers = new Map<string, Promise<Awaited<ReturnType<typeof askCompared>> | null>>();
    const answerTo = (question: ModelWidgetQuestion) => {
      const key = canonical(question);
      const answer = answers.get(key) ?? askCompared(group.modelId, question).catch(without);
      answers.set(key, answer);
      return answer;
    };
    const figure = async (
      ask: ModelAsk,
      { question, slots }: ReturnType<typeof modelWholes<ModelWidgetQuestion>>[number],
    ): Promise<WidgetResult | null> => {
      const got = await answerTo(question);
      if (got === null) return null;
      try {
        const result = modelWhole(got.model, got.answer, slots, ask.apart ?? got.failure);
        return withNames(result, ask.chosen);
      } catch (error) {
        return without(error);
      }
    };
    const found = await atOnce(
      group.asks.map((ask) => async () => {
        const wanted = modelWholes(model, whole, ask.slots, ask.wholes ?? {});
        const figures = await atOnce(
          wanted.map((one) => async () => [one.name, await figure(ask, one)] as const),
        );
        return figures.length === 0 ? [] : [[ask, Object.fromEntries(figures)] as const];
      }),
    );
    return new Map(found.flat());
  };

  /**
   * The answer of a group with the wholes of its widgets. They are other questions and do not need that one, so
   * they are asked at once (ADR 0481), supposing it can be compared: if it could not, they are asked again
   * without it. Of several failures the one of the group counts.
   */
  const answerOf = async (group: ModelGroup) => {
    const ask = () => askCompared(group.modelId, group.question);
    const model = group.asks.some(({ wholes }) => wholes !== undefined)
      ? await modelOf(group)
      : undefined;
    const [own, early] = await Promise.allSettled([
      ask(),
      model === undefined ? undefined : wholesOf(group, model, true),
    ]);
    if (own.status === "rejected") throw own.reason;
    const { failure } = own.value;
    if (failure !== undefined) {
      return { ...own.value, wholes: await wholesOf(group, own.value.model, false) };
    }
    if (early.status === "rejected") throw early.reason;
    return { ...own.value, wholes: early.value };
  };

  /** What is said of a notice: that of a set says what happened, and not only that there is no figure. */
  const saidAs = (notice: DataModelNotice): string =>
    (notice.code === "measure_not_available" &&
      SET_NOTICES.find((reason) => reason === notice.reason)) ||
    notice.code;

  /** The days of the photos, unless each date shows its own: then no day is that of all of them. */
  const photosOf = (said: readonly DataModelNotice[]): string[] => {
    const photos = said.flatMap((one) => (one.code === "photo_date" ? [one] : []));
    if (photos.some(({ period }) => period !== null)) return [];
    return [...new Set(photos.map(({ date }) => date.slice(0, 10)))].sort();
  };

  const runModelGroup = async (group: ModelGroup): Promise<WidgetDataPart[]> => {
    try {
      if (group.failed !== undefined) throw group.failed;
      const { answer, model, saved, asOf, failure, wholes } = await answerOf(group);
      // A figure without the one it is compared with is there: each chart says that of its own.
      const own = answer.notices.filter(
        (notice) => notice.code !== "truncated" && !("compared" in notice && notice.compared),
      );
      const notices = [...new Set(own.map(saidAs))];
      const photos = photosOf(own);
      const emptyFigures = [
        ...new Set(own.flatMap((one) => (one.code === "empty_operands" ? [one.measure] : []))),
      ];
      return group.asks.map((ask) => {
        const own = wholes?.get(ask);
        try {
          return {
            widget: ask.widget,
            status: "ok",
            data: {
              main: withNames(
                modelResult(model, answer, ask.slots, ask.apart ?? failure),
                ask.chosen,
              ),
              extra: {},
              ...(own === undefined ? {} : { wholes: own }),
            },
            ...(saved?.late === true ? { stale: true } : {}),
            ...(asOf === null ? {} : { asOf: asOf.toISOString() }),
            ...(notices.length === 0 ? {} : { notices }),
            ...(photos.length === 0 ? {} : { photos }),
            ...(emptyFigures.length === 0 ? {} : { emptyFigures }),
          };
        } catch (error) {
          if (!isAppError(error)) throw error;
          return errorPart(ask.widget, error, naming);
        }
      });
    } catch (error) {
      const failure = failureOf(error, { modelId: group.modelId });
      const parts = group.asks.map((ask) => errorPart(ask.widget, failure, naming));
      return naming ? await withModelLabels(group, parts) : parts;
    }
  };

  // `parallel` groups at a time; each one delivers its parts as soon as it finishes. What each
  // result weighed the last time says which ones would only release each other's rows.
  const weights = groups.length === 0 ? null : resultWeights(options.runner);
  const waiting = [
    ...groups.map((group) => ({
      run: () => turns(() => runGroup(group)),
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
