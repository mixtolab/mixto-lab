/**
 * The entry of the period comparison in the app (F2 task 7, ADR 0162): a published dataset, its
 * parameters and the shapes asked of it, each with its comparison or without it. It is what the
 * batch data route (task 8) is going to use.
 *
 * All the data come from `runQuery` with the actor of whoever asks: the current result, that of the
 * other period and the own calendar. That way each one passes through the workspace check, through
 * the access decision (ADR 0032) and through the cache key (ADR 0041). The other period is asked of
 * the same dataset, with the same request and only the range changed. The calendar is the one the
 * saved rule of the workspace names: no dataset id arrives from the request to compare.
 *
 * The range is resolved only once and travels fixed in the two queries: «this month» cannot be one
 * month in one and the next in the other. If between the queries another version was published, the
 * dataset changed connection or the person's access changed, it is not compared.
 *
 * A comparison that fails does not leave its shape without current data: it carries its error. It is
 * never replaced by another comparison, or comes out without its calendar.
 *
 * If the rows of a period do not fit under the row cap, the source summarizes both, as it does for a
 * widget that does not compare (ADR 0226 and 0312), and only the two summaries are paired. A dataset
 * read from a saved copy is always summarized there, whether its rows fit or not (ADR 0315).
 *
 * Here it is only asked and planned. Shaping and aligning the rows is synchronous work, and runs in
 * the shapes thread (ADR 0175 and 0264, `shape-compare.ts`), with its caps, its queue and its
 * sharing per person.
 */
import {
  type AccessDecision,
  type Actor,
  AppError,
  accessKey,
  type CalendarAlignmentRule,
  type ComparisonRule,
  type DatasetDefinition,
  isAppError,
} from "@mixto/core";
import { findActor, queryRun, workspace } from "@mixto/db";
import {
  type CalendarAlignment,
  calendarDateIn,
  cancelledError,
  compareInSource,
  comparesInSource,
  comparingFields,
  comparisonProblem,
  type DateRange,
  datetimeKinds,
  type PageCompare,
  type PeriodAlignment,
  pairedRequest,
  pickRangeParam,
  type QueryContext,
  type RangeParam,
  type ResolvedComparison,
  readCalendar,
  resolveComparison,
  resolveParameters,
  rowsHeldBack,
  type ShapeContext,
  type ShapedResult,
  type ShapeFormulaContext,
  type ShapeRequest,
  sameUpTo,
} from "@mixto/query";
import { and, eq, inArray } from "drizzle-orm";
import type { RequestInfo, SecurityLog } from "./auth/security-log";
import { loadComparisonRules } from "./comparison-rules";
import { datasetAccessDecision } from "./data-access";
import { older, runAsOf } from "./data-as-of";
import { resolveDataset } from "./datasets";
import { formulaColumns } from "./formula-context";
import {
  type ColumnSettings,
  type CopyReading,
  type QueryRunDeps,
  type QueryRunRequest,
  type QueryRunResponse,
  runQuery,
  withSavedCopy,
} from "./query-run";
import {
  bringsAllRows,
  COPY_LANES,
  failedInCopy,
  inLanes,
  needsAllRows,
  OF_ONE_SHAPE,
  resultKey,
  SHAPED_RESULTS_MAX,
  type ShapeOutcome,
  type SummarizedDataset,
  sourceShaping,
  summarize,
} from "./query-shape";
import { planOf } from "./shape-compare";
import type {
  AlignedComparison,
  ComparePlanSpec,
  CompareTask,
  ShapedHead,
  ShapeJob,
} from "./shape-protocol";
import { type ShapePlace, type ShapeRunner, shapeRunner } from "./shape-runner";
import { RoomFull } from "./worker-pool";

export interface ComparedShapeRequest {
  readonly shape: ShapeRequest;
  /**
   * `compare` of the document and its path, for the errors. Without it, the shape is not compared.
   */
  readonly compare?: { readonly spec: PageCompare; readonly path: string } | undefined;
}

export interface ComparedQueryRequest {
  /** A workspace dataset. Its published version runs. */
  datasetId: string;
  /** The values of its parameters, unchecked. */
  params: unknown;
  results: ReadonlyMap<string, ComparedShapeRequest>;
  variables: ShapeContext["variables"];
  fields?: ShapeContext["fields"];
  /** Of what type each variable is, if some formula names one (`variableTypesOf`, ADR 0274). */
  variableTypes?: ShapeFormulaContext["variables"] | undefined;
  /** The named rules the page names (`pageComparisonRuleNames`). */
  pageRules: ReadonlySet<string>;
  signal?: AbortSignal | undefined;
  limits?: QueryRunRequest["limits"];
  /** The page it is read through (ADR 0183): whoever only sees it runs its datasets through it. */
  page?: QueryRunRequest["page"];
  /** Nobody asked for this reading (`QueryRunRequest.unasked`, ADR 0359). */
  unasked?: boolean | undefined;
  /**
   * Who reads the rows is an agent (ADR 0271): sensitive columns come empty, and a connection that
   * does not give agents rows refuses.
   */
  agent?: boolean | undefined;
  /** The column settings of the dataset being compared, to write its figures. */
  onColumnSettings?: QueryRunRequest["onColumnSettings"];
  /** The request data, for the security log. */
  requestInfo?: RequestInfo | undefined;
  /** Who runs the shapes. Without it, the thread group of the process; tests pass their own. */
  runner?: ShapeRunner | undefined;
  /** The saved copy whoever asks already opened, as in `ShapedQueryRequest.copy`. */
  copy?: CopyReading | null | undefined;
}

export interface ComparedQueryDeps extends QueryRunDeps {
  /**
   * A denied permission that comes out as a warning of a shape, inside a response that does arrive,
   * does not pass through `handleApi`: it is noted here (SR-07, ADR 0122).
   */
  securityLog: Pick<SecurityLog, "registerDenied">;
}

export type RunInfo = Omit<QueryRunResponse, "columns" | "rows">;

export interface Comparison extends AlignedComparison {
  readonly against: PeriodAlignment | { readonly kind: "measure"; readonly field: string };
  /** `null` on comparing against another measure: there are no periods. */
  readonly periods: {
    readonly current: DateRange;
    /** The range that was asked for, or `null` if no date has anything to compare with. */
    readonly comparison: DateRange | null;
    /** The current period has not ended yet: the comparison is against whole periods. */
    readonly inProgress: boolean;
    /** Or, if whoever builds the page chose it, only up to the day that corresponds to today. */
    readonly samePoint?: true | undefined;
  } | null;
  /**
   * Where the data of the other period came from and how old they are. `null` without another
   * query.
   */
  readonly run: RunInfo | null;
}

export type ComparisonOutcome =
  | { readonly ok: true; readonly comparison: Comparison }
  | { readonly ok: false; readonly error: AppError };

export type ComparedOutcome =
  | {
      readonly ok: true;
      readonly result: ShapedResult;
      /** `null` if the shape does not ask for a comparison or its variable is unchosen. */
      readonly comparison: ComparisonOutcome | null;
    }
  | { readonly ok: false; readonly error: AppError };

export interface ComparedQueryResponse {
  run: RunInfo;
  results: ReadonlyMap<string, ComparedOutcome>;
  /**
   * Something of what was read (the current, the other period or a calendar) is a late copy (ADR 0269).
   */
  late: boolean;
  /** The oldest moment any of what was read comes from (ADR 0296). */
  asOf: Date | null;
}

/**
 * An error of a comparison or of a shape. The rest goes up: cut by whoever asks, an internal failure,
 * or that there is no room now, which makes the whole request wait its turn (ADR 0309).
 */
function outcomeError(error: unknown): AppError {
  if (!isAppError(error) || error.code === "internal" || error.details.reason === "cancelled") {
    throw error;
  }
  if (error instanceof RoomFull) throw error;
  return error;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

interface Fetched {
  readonly run: RunInfo;
  readonly data: Pick<QueryRunResponse, "columns" | "rows" | "truncated">;
  /** Which date and time columns bring instants, if it does not have to be found in the rows. */
  readonly kinds?: CopyReading["datetimeKinds"] | undefined;
}

type Pending = ResolvedComparison | null | { readonly failed: AppError };

/** How a shape is compared, without its rows: enough to calculate both periods in the source. */
interface SourceTask {
  readonly path: string;
  readonly rangeColumn: string | null;
  readonly against:
    | { readonly kind: "measure"; readonly field: string }
    | {
        readonly kind: "period";
        readonly plan: ComparePlanSpec;
        /** The range parameter that is shifted, and with which value it is asked for. */
        readonly param: string;
        readonly fetch: DateRange | null;
      };
}

/** The key of a shape calculated again without the other period. */
const withoutOther = (name: string): string => `${name}\u0000`;

const headOf = ({ rows: _rows, ...head }: ShapedResult): ShapedHead => head;

/**
 * Pairs two results the source summarized, in the shapes thread (ADR 0175): up to a hundred thousand
 * rows per side are the same work as always.
 */
async function pairShaped(
  dataset: SummarizedDataset,
  datasetMeasures: ReadonlySet<string>,
  request: ShapeRequest,
  { path, rangeColumn, against }: SourceTask,
  current: ShapedResult,
  other: ShapedResult | null,
): Promise<AlignedComparison> {
  const task: CompareTask = {
    kind: "shaped",
    request,
    current: headOf(current),
    against:
      against.kind === "measure"
        ? against
        : {
            kind: "period",
            plan: against.plan,
            other: other === null ? null : { at: 0, head: headOf(other) },
          },
    path,
    rangeColumn,
  };
  const { runner, context, owner, signal, place } = dataset;
  const rowsOf = ({ columns, rows }: ShapedResult) => ({ columns, rows, truncated: false });
  const outcome = (
    await runner.run(
      {
        input: rowsOf(current),
        shapes: [["pair", { slots: {} }]],
        context,
        compare: {
          datasetMeasures,
          tasks: new Map([["pair", task]]),
          others: other === null ? [] : [rowsOf(other)],
        },
      },
      owner,
      signal,
      place,
    )
  ).get("pair");
  if (outcome === undefined) throw new AppError("internal", "The shape did not come back");
  if (!outcome.ok) throw outcome.error;
  if (outcome.compared === undefined) throw new AppError("internal", "The shape was not compared");
  if (!outcome.compared.ok) throw outcome.compared.error;
  return outcome.compared.aligned;
}

/** The rows of the two periods did not fit in memory: summarized by the source, they do. */
const didNotFit = ({ details }: AppError): boolean =>
  details.reason === "shape_too_heavy" && details.limit !== "time";

/** Why it was denied: the reason of the first problem, or that of the error. */
function denialReason(error: AppError): string {
  const problems = error.details.problems as readonly { reason?: string }[] | undefined;
  return String(problems?.[0]?.reason ?? error.details.reason ?? "forbidden");
}

/**
 * The own calendar of a rule for a range, already read. `read` brings the rows of its dataset with
 * the permissions of whoever asks, and `accessOf` says what reaches them of it. If it cannot be
 * read, the reason goes with the path of the rule. Whoever has part of the calendar hidden by their
 * access is told they do not have permission: not that the calendar lacks dates.
 */
export async function readRuleCalendar(
  alignment: CalendarAlignmentRule,
  range: DateRange,
  path: string,
  read: () => Promise<Fetched["data"]>,
  accessOf: () => Promise<AccessDecision | null>,
): Promise<CalendarAlignment> {
  let data: Fetched["data"];
  try {
    data = await read();
  } catch (error) {
    const failed = outcomeError(error);
    const reason =
      failed.code === "forbidden"
        ? "calendar_forbidden"
        : failed.code === "not_found"
          ? "calendar_not_found"
          : "calendar_failed";
    throw comparisonProblem(
      `${path}/calendar`,
      reason,
      reason === "calendar_failed" ? { code: failed.code } : {},
    );
  }
  try {
    return readCalendar(data, alignment, range, path);
  } catch (error) {
    const failed = outcomeError(error);
    const access = await accessOf();
    const columns = [alignment.dateColumn, alignment.compareColumn];
    const kept =
      rowsHeldBack(access) ||
      columns.some((c) => access?.hidden.includes(c) || access?.masked.includes(c));
    if (kept) throw comparisonProblem(`${path}/calendar`, "calendar_forbidden");
    throw failed;
  }
}

/**
 * Runs a dataset and compares its shapes. If its rows do not fit in memory now, it releases them,
 * waits its turn and starts again from the beginning (`ShapeRunner.inTurn`, ADR 0309). If it is read
 * from a saved copy, the copy calculates what is compared and the rows do not come (ADR 0315).
 */
export async function runComparedQuery(
  deps: ComparedQueryDeps,
  actor: Actor,
  workspaceId: string,
  request: ComparedQueryRequest,
): Promise<ComparedQueryResponse> {
  if (request.results.size > SHAPED_RESULTS_MAX) {
    throw new AppError("validation_failed", "Too many shapes in one request", {
      details: { reason: "too_many_shapes", max: SHAPED_RESULTS_MAX },
    });
  }
  const turn = {
    owner: actor.userId,
    key: resultKey(request.datasetId, request.params),
    signal: request.signal,
  };
  /** With `summed`, the copy calculates; without it, what is compared comes from the rows. */
  const compare = (
    copy: CopyReading | null,
    summed: boolean,
    results: ComparedQueryRequest["results"] = request.results,
  ) =>
    (request.runner ?? shapeRunner()).inTurn(turn, (place) =>
      compareRows(deps, actor, workspaceId, { ...request, results }, place, copy, summed),
    );
  const from = async (copy: CopyReading | null): Promise<ComparedQueryResponse> => {
    const shapes = [...request.results.values()].map(({ shape }) => shape);
    if (copy !== null) request.onColumnSettings?.(copy.columnSettings);
    if (copy === null || shapes.some(bringsAllRows)) return compare(copy, false);
    const found = await compare(copy, true);
    // What the copy cannot do the same comes from all its rows, in this same run.
    const left = [...request.results].filter(([name]) =>
      comparedNeedsRows(found.results.get(name)),
    );
    if (left.length === 0 || !copy.fits) return found;
    const whole = await compare(copy, false, new Map(left));
    return { ...found, results: new Map([...found.results, ...whole.results]) };
  };
  if (request.copy !== undefined) return from(request.copy);
  const { datasetId, params, signal, limits, page } = request;
  const origin = originOf(request);
  return withSavedCopy(
    deps,
    actor,
    workspaceId,
    { datasetId, params, signal, limits, page, origin },
    from,
  );
}

const originOf = ({ agent }: ComparedQueryRequest) => (agent === true ? "agent" : "page");

/** Whether the figure or its comparison may come out over the rows and not in the copy. */
function comparedNeedsRows(outcome: ComparedOutcome | undefined): boolean {
  if (outcome === undefined) return false;
  if (!outcome.ok) return failedInCopy(outcome.error);
  return outcome.comparison?.ok === false && failedInCopy(outcome.comparison.error);
}

async function compareRows(
  deps: ComparedQueryDeps,
  actor: Actor,
  workspaceId: string,
  request: ComparedQueryRequest,
  place: ShapePlace,
  copy: CopyReading | null,
  summed: boolean,
): Promise<ComparedQueryResponse> {
  // The same instant for the two queries: «today» is a single one.
  const now = deps.now?.() ?? new Date();
  const at: QueryRunDeps = { ...deps, now: () => now };
  let late = false;
  let asOf: Date | null = null;
  let columnSettings: readonly ColumnSettings[] = [];
  const run = async (
    datasetId: string,
    params: unknown,
    requireParameters?: readonly string[],
    summary?: Pick<QueryRunRequest, "pushdown" | "pushdownColumns" | "pushdownKinds" | "onDialect">,
  ): Promise<Fetched> => {
    // A dataset with a copy has no parameters: nothing of it can be asked with another range.
    if (copy !== null && datasetId === request.datasetId && requireParameters === undefined) {
      return readCopied(copy, summary);
    }
    const { columns, rows, ...info } = await runQuery(at, actor, workspaceId, {
      target: { kind: "dataset", datasetId, source: "published" },
      params,
      origin: originOf(request),
      ...(requireParameters === undefined ? {} : { requireParameters }),
      ...summary,
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      ...(request.limits === undefined ? {} : { limits: request.limits }),
      ...(request.page === undefined ? {} : { page: request.page }),
      ...(request.unasked === undefined ? {} : { unasked: request.unasked }),
      ...(datasetId !== request.datasetId
        ? {}
        : {
            onColumnSettings: (found) => {
              columnSettings = found;
              request.onColumnSettings?.(found);
            },
          }),
    });
    if (info.saved?.late === true) late = true;
    asOf = older(asOf, runAsOf(info, now));
    return { run: info, data: { columns, rows, truncated: info.truncated } };
  };
  /** The same, asked of the copy that is already open. */
  const readCopied = async (
    from: CopyReading,
    summary?: Pick<QueryRunRequest, "pushdown" | "onDialect">,
  ): Promise<Fetched> => {
    const { columns: named, columnSettings: found, datetimeKinds: kinds, dialect } = from;
    columnSettings = found;
    const info = from.run();
    if (info.saved?.late === true) late = true;
    asOf = older(asOf, runAsOf(info, now));
    const { pushdown } = summary ?? {};
    // Without its rows, it is told as one that did not fit: the copy calculates everything.
    if (pushdown === undefined && summed) {
      return { run: info, data: { columns: named, rows: [], truncated: true }, kinds };
    }
    if (pushdown !== undefined) summary?.onDialect?.(dialect);
    const { columns, rows, ...run } = await (pushdown === undefined
      ? from.rows()
      : from.group(pushdown));
    return { run, data: { columns, rows, truncated: run.truncated }, kinds };
  };
  const compared = [...request.results.values()].filter((r) => r.compare !== undefined);

  // Before reading anything else it is checked that whoever asks is of the workspace and that the
  // dataset belongs to it.
  const published =
    compared.length === 0
      ? null
      : await resolveDataset(deps, actor, {
          workspaceId,
          datasetId: request.datasetId,
          source: "published",
        });
  const accessOf = async (datasetId: string) => {
    const current = await findActor(deps.db, {
      userId: actor.userId,
      workspaceId: actor.workspaceId,
    });
    if (current === null) throw new AppError("forbidden", "Not a member of this workspace");
    const target = { workspaceId, datasetId, columns: "published" } as const;
    return datasetAccessDecision(deps.db, current, target);
  };
  const accessBefore =
    published === null ? "" : JSON.stringify(accessKey(await accessOf(request.datasetId)));

  const [settings] = await deps.db
    .select({
      timezone: workspace.timezone,
      locale: workspace.locale,
      weekStart: workspace.weekStart,
      currency: workspace.currency,
    })
    .from(workspace)
    .where(eq(workspace.id, workspaceId));
  if (settings === undefined) throw new AppError("not_found", "The workspace does not exist");

  // What each shape compares. The rules are read from the requested workspace and only those of the
  // page.
  const rules: ReadonlyMap<string, ComparisonRule> = await loadComparisonRules(
    deps.db,
    workspaceId,
    [...request.pageRules],
  );
  const pending = new Map<string, Pending>();
  for (const [name, { compare }] of request.results) {
    if (compare === undefined) continue;
    try {
      pending.set(
        name,
        resolveComparison(
          compare.spec,
          { variables: request.variables, pageRules: request.pageRules, rule: (n) => rules.get(n) },
          compare.path,
        ),
      );
    } catch (error) {
      pending.set(name, { failed: outcomeError(error) });
    }
  }

  // The ranges that are shifted, resolved once and fixed in the request.
  const definition: DatasetDefinition | undefined = published?.definition;
  const calendarContext: QueryContext = {
    user: { email: "", groups: [] },
    workspace: { timezone: settings.timezone, weekStart: settings.weekStart },
    now,
  };
  const rangeParams = new Map<string, RangeParam>();
  const ranges = new Map<string, DateRange | null>();
  const given: Record<string, unknown> | null =
    request.params === undefined || request.params === null
      ? {}
      : isPlainObject(request.params)
        ? request.params
        : null;
  const fixed: Record<string, unknown> = { ...(given ?? {}) };
  for (const [name, comparison] of pending) {
    if (comparison === null || "failed" in comparison || comparison.kind !== "period") continue;
    const { compare } = request.results.get(name) ?? {};
    if (compare === undefined || definition === undefined) continue;
    try {
      const picked = pickRangeParam(definition.parameters, compare.spec.rangeParam, compare.path);
      const param = picked.name;
      rangeParams.set(name, picked);
      // A request that is not an object `runQuery` rejects, with its reason.
      if (given === null || ranges.has(param)) continue;
      const declaration = definition.parameters.filter((p) => p.name === param);
      const own = Object.hasOwn(given, param) ? { [param]: given[param] } : {};
      // The same as `runQuery` will do: if the value does not serve, it fails here the same as
      // there.
      const value = resolveParameters(declaration, own, calendarContext).get(param);
      const range = value?.kind === "range" ? { from: value.from, to: value.to } : null;
      ranges.set(param, range);
      if (range !== null) fixed[param] = { kind: "fixed", ...range };
    } catch (error) {
      if (isAppError(error) && error.details.reason === "invalid_parameters") throw error;
      pending.set(name, { failed: outcomeError(error) });
    }
  }

  /** With the columns that arrived: from them come the currency and the unit of each formula. */
  const contextFor = (columns: QueryRunResponse["columns"]): ShapeContext => ({
    timezone: settings.timezone,
    locale: settings.locale,
    weekStart: settings.weekStart,
    variables: request.variables,
    ...(request.fields === undefined ? {} : { fields: request.fields }),
    formulas: {
      today,
      weekStart: settings.weekStart,
      columns: formulaColumns(columns, columnSettings, settings.currency),
      variables: request.variableTypes ?? {},
    },
  });
  const datasetMeasures = new Set(
    definition?.columns.filter((c) => c.role === "measure").map((c) => c.name),
  );
  const today = calendarDateIn(settings.timezone, now);
  const failures = new Map<string, AppError>();
  const details = new Map<string, Pick<Comparison, "against" | "periods" | "run">>();
  const usedRuns = new Set<string>();
  /** The shapes that are compared, with what it takes to calculate them in the source. */
  const sourceTasks = new Map<string, SourceTask>();
  /**
   * Up to the same point (ADR 0312), the current range cut at today for each comparison: if the
   * figures are not the same over it, they count days the other period does not have.
   */
  const cuts = new Map<string, { readonly param: string; readonly days: DateRange }>();
  const requestOf = (name: string): ShapeRequest => {
    const { shape = { slots: {} } } = request.results.get(name) ?? {};
    const against = sourceTasks.get(name)?.against;
    if (against === undefined) return shape;
    return pairedRequest(shape, against.kind === "measure" ? against.field : undefined);
  };
  /** Whether a formula of the shape looks at the other period (ADR 0283). */
  const looksAtOther = (name: string) => comparingFields(requestOf(name).shape).size > 0;
  const shifted = (param: string, wanted: DateRange) => ({
    ...fixed,
    [param]: { kind: "fixed", ...wanted },
  });
  /** Why the other period could not be asked for, with the path of the comparison. */
  const otherFailed = (error: unknown, param: string, wanted: DateRange, path: string) => {
    const failed = outcomeError(error);
    if (failed.details.reason === "parameter_not_applied") {
      return comparisonProblem(path, "range_param_not_applied", { name: param });
    }
    const problems = failed.details.problems as
      | readonly { parameter?: string; problem?: string }[]
      | undefined;
    const rejected =
      failed.details.reason === "invalid_parameters"
        ? problems?.find((p) => p.parameter === param)
        : undefined;
    if (rejected === undefined) return failed;
    return comparisonProblem(path, "comparison_range_rejected", {
      problem: rejected.problem ?? "",
      from: wanted.from,
      to: wanted.to,
    });
  };

  /**
   * Brings the rows, plans each comparison and hands them to the shapes thread. What it brings does
   * not come out of here: when the group builds its tables, the rows are released (ADR 0189).
   */
  async function launch() {
    const current = await run(request.datasetId, given === null ? request.params : fixed);
    const { columns, truncated } = current.data;
    /** Which date and time columns bring instants: a query to the source has to write them. */
    let kinds = current.kinds ?? datetimeKinds(columns, current.data.rows);
    /** The comparisons whose rows do not fit under the cap: the source calculates them. */
    const inSource = new Set<string>();

    // ── The other period and the calendars: one query for each different thing ──
    const memo = <T>(cache: Map<string, Promise<T>>, key: string, make: () => Promise<T>) => {
      let found = cache.get(key);
      if (found === undefined) {
        found = make();
        cache.set(key, found);
      }
      return found;
    };
    const otherRuns = new Map<string, Promise<Fetched>>();
    const calendarRuns = new Map<string, Promise<Fetched>>();
    const others: ShapeJob["input"][] = [];
    const otherAt = new Map<string, number>();

    /** The calendar of a rule for a range. Each calendar dataset is asked for only once. */
    const calendarOf = (
      alignment: Extract<PeriodAlignment, { kind: "calendar" }>,
      range: DateRange,
      path: string,
    ): Promise<CalendarAlignment> =>
      readRuleCalendar(
        alignment,
        range,
        `${path}/against`,
        async () =>
          (await memo(calendarRuns, alignment.datasetId, () => run(alignment.datasetId, {}))).data,
        () => accessOf(alignment.datasetId),
      );

    /**
     * How a shape is compared: what is needed of the other period, asked for only once. `null` if
     * the source calculates it: with the current result cut, the rows of the other are not brought.
     */
    async function planOne(
      name: string,
      comparison: ResolvedComparison,
      path: string,
    ): Promise<CompareTask | null> {
      const picked = rangeParams.get(name);
      if (comparison.kind === "measure") {
        // The query already brings the column: it is neither shifted nor queried again.
        details.set(name, { against: comparison, periods: null, run: null });
        sourceTasks.set(name, { path, rangeColumn: null, against: comparison });
        if (truncated) return null;
        return { kind: "measure", field: comparison.field, path };
      }
      const param = picked?.name ?? "";
      const range = ranges.get(param) ?? null;
      if (range === null) throw comparisonProblem(path, "range_not_chosen", { name: param });
      const { alignment } = comparison;
      const rangeColumn = picked?.column ?? null;
      const inProgress = range.from <= today && today <= range.to;
      const spec = request.results.get(name)?.compare?.spec;
      const samePoint = spec?.until === "same_point" && today <= range.to;
      const until = samePoint && today < range.to ? { until: today } : {};
      // Page bindings have already resolved any granularity variable (ADR 0330).
      const unit = spec?.unit ?? definition?.columns.find((c) => c.name === rangeColumn)?.dateUnit;
      const period = { current: range, unit, ...until };
      let plan: ComparePlanSpec;
      if (samePoint && today < range.from) {
        // It has not started: no day has anything to be compared with, whatever the rule.
        plan = { kind: "shift", alignment: { kind: "previous_period" }, ...period };
      } else if (alignment.kind === "calendar") {
        // The calendar only has to bring the days that are compared.
        const days = { ...range, ...(samePoint ? { to: today } : {}) };
        const calendar = await calendarOf(alignment, days, path);
        plan = { kind: "calendar", calendar, ...period };
      } else {
        plan = { kind: "shift", alignment, ...period };
      }
      const { fetch } = planOf(plan);
      if (until.until !== undefined && fetch !== null) {
        cuts.set(name, { param, days: { from: range.from, to: today } });
      }
      let other: Fetched | null = null;
      let at: number | null = null;
      if (fetch !== null && !truncated) {
        const wanted = fetch;
        const key = JSON.stringify([param, wanted.from, wanted.to]);
        try {
          other = await memo(otherRuns, key, () =>
            // The range has to reach the source: if not, the two queries are the same and the
            // variation would come out 0 % without being so.
            run(request.datasetId, shifted(param, wanted), [param]),
          );
        } catch (error) {
          throw otherFailed(error, param, wanted, path);
        }
        usedRuns.add(other.run.runId);
        kinds = { ...datetimeKinds(other.data.columns, other.data.rows), ...kinds };
        at = otherAt.get(key) ?? null;
        if (at === null && !other.data.truncated) {
          at = others.push(other.data) - 1;
          otherAt.set(key, at);
        }
      }
      sourceTasks.set(name, {
        path,
        rangeColumn,
        against: { kind: "period", plan, param, fetch },
      });
      details.set(name, {
        against: alignment,
        periods: {
          current: range,
          comparison: fetch,
          inProgress,
          ...(samePoint && inProgress ? { samePoint: true } : {}),
        },
        run: other?.run ?? null,
      });
      if (truncated || other?.data.truncated === true) return null;
      return { kind: "period", plan, other: at, path, rangeColumn };
    }

    const tasks = new Map<string, CompareTask>();
    for (const [name, { compare }] of request.results) {
      if (request.signal?.aborted) throw cancelledError();
      const comparison = pending.get(name);
      if (compare === undefined || comparison === undefined || comparison === null) continue;
      if ("failed" in comparison) {
        failures.set(name, comparison.failed);
        continue;
      }
      try {
        const task = await planOne(name, comparison, compare.path);
        if (task === null) inSource.add(name);
        else tasks.set(name, task);
      } catch (error) {
        failures.set(name, outcomeError(error));
      }
    }
    const names = [...request.results.keys()];
    const shapes = names.map((name) => [name, requestOf(name)] as const);
    // If it turns out not to be comparable, its formulas have to arrive empty: that is calculated
    // here too, while the rows are at hand.
    const again = [...cuts.keys()].filter((name) => !truncated && looksAtOther(name));
    // A result that came cut is not enough to group or order: those the source calculates.
    const here = shapes.filter(([, shape]) => !truncated || !needsAllRows(shape));
    const context = contextFor(columns);
    const runner = request.runner ?? shapeRunner();
    // The promise goes inside an object so that this function ends, and releases its rows, without
    // waiting for the thread.
    const shaped: Promise<Map<string, ShapeOutcome>> =
      here.length === 0
        ? Promise.resolve(new Map())
        : runner.run(
            {
              input: current.data,
              shapes: [
                ...here,
                ...again.map((name) => [withoutOther(name), requestOf(name)] as const),
              ],
              context,
              ...(tasks.size === 0 ? {} : { compare: { datasetMeasures, tasks, others } }),
            },
            actor.userId,
            request.signal,
            place,
          );
    const dataset = {
      columns,
      kinds,
      context,
      runner,
      owner: actor.userId,
      signal: request.signal,
      place,
      cutsFirst: copy !== null,
    };
    /** What those formulas need to be calculated again with the range cut at today. */
    const kept =
      again.length === 0
        ? undefined
        : {
            datasetMeasures,
            tasks: new Map([...tasks].filter(([name]) => again.includes(name))),
            others,
          };
    return { run: current.run, shaped, dataset, inSource, truncated, kept };
  }

  const started = await launch();
  const shaped = new Map(await started.shaped);

  // ── What does not fit under the row cap: the source summarizes each period (ADR 0312) ──
  /** The dataset with those parameters, for the queries that summarize it. */
  const summarized = (params: unknown, onRun: (run: RunInfo) => void, require?: string) => ({
    ...started.dataset,
    run: async (
      pushdown: NonNullable<QueryRunRequest["pushdown"]>,
      onDialect: NonNullable<QueryRunRequest["onDialect"]>,
    ): Promise<QueryRunResponse> => {
      const { columns: pushdownColumns, kinds: pushdownKinds } = started.dataset;
      const required = require === undefined ? undefined : [require];
      const summary = { pushdown, pushdownColumns, pushdownKinds, onDialect };
      const got = await run(request.datasetId, params, required, summary);
      // Of an open copy everything is the same run.
      if (got.run.runId !== started.run.runId) usedRuns.add(got.run.runId);
      onRun(got.run);
      return { ...got.run, ...got.data };
    },
  });
  const currentParams = given === null ? request.params : fixed;
  const missing = [...request.results.keys()].filter((name) => !shaped.has(name));
  await inLanes(missing, copy === null ? 1 : COPY_LANES, async (name) => {
    try {
      const result = await summarize(
        summarized(currentParams, () => {}),
        requestOf(name),
      );
      shaped.set(name, { ok: true, result });
    } catch (error) {
      // The same as without comparing: a shape that cannot be calculated leaves the others alone.
      if (!isAppError(error) || !OF_ONE_SHAPE.has(error.code)) throw error;
      shaped.set(name, { ok: false, error });
    }
  });

  // ── Up to the same point: the current figures cannot count anything after today ──
  /** The shapes that share a range, calculated with it cut at today. */
  async function cutAtToday(
    names: readonly string[],
    param: string,
    days: DateRange,
  ): Promise<ReadonlyMap<string, ShapeOutcome>> {
    // Too many rows for the whole range: the source summarizes the cut one as well.
    if (started.truncated) return new Map();
    const cut = await run(request.datasetId, shifted(param, days), [param]);
    usedRuns.add(cut.run.runId);
    if (cut.data.truncated) return new Map();
    const { runner, context, owner, signal } = started.dataset;
    const { kept } = started;
    const input = cut.data;
    const shapes = names.map((name) => [name, requestOf(name)] as const);
    const compare = kept === undefined ? {} : { compare: kept };
    return runner.run({ input, shapes, context, ...compare }, owner, signal, place);
  }
  const cutParams = new Map([...cuts.values()].map(({ param, days }) => [param, days]));
  for (const [param, days] of cutParams) {
    const names = [...cuts].flatMap(([name, cut]) => {
      if (cut.param !== param) return [];
      const outcome = shaped.get(name);
      if (outcome?.ok !== true || failures.has(name)) return [];
      const { compared } = outcome;
      return compared?.ok === false && !didNotFit(compared.error) ? [] : [name];
    });
    if (names.length === 0) continue;
    if (request.signal?.aborted) throw cancelledError();
    let found: ReadonlyMap<string, ShapeOutcome> | { readonly failed: unknown };
    try {
      found = await cutAtToday(names, param, days);
    } catch (error) {
      found = { failed: error };
    }
    for (const name of names) {
      const current = shaped.get(name);
      const task = sourceTasks.get(name);
      if (current?.ok !== true || task === undefined) continue;
      try {
        if ("failed" in found) throw found.failed;
        const here = found.get(name);
        if (here?.ok === false && !didNotFit(here.error)) throw here.error;
        const cut =
          here?.ok === true
            ? here.result
            : await summarize(
                summarized(shifted(param, days), () => {}, param),
                requestOf(name),
              );
        const same = sameUpTo(requestOf(name), current.result, cut, {
          datasetMeasures,
          rangeColumn: task.rangeColumn,
          until: today,
          timezone: settings.timezone,
        });
        if (!same) throw comparisonProblem(task.path, "data_after_today", { date: today });
      } catch (error) {
        const failed = otherFailed(error, param, days, task.path);
        const { problem, cause } = failed.details;
        failures.set(
          name,
          problem === "truncated_input"
            ? comparisonProblem(
                task.path,
                "comparison_truncated",
                typeof cause === "string" ? { cause } : {},
              )
            : failed,
        );
        const empty = shaped.get(withoutOther(name));
        if (empty !== undefined) shaped.set(name, empty);
      }
    }
  }

  /** The comparison of a shape with both periods summarized by the source. */
  async function compareSummaries(
    name: string,
    task: SourceTask,
    result: ShapedResult,
  ): Promise<AlignedComparison> {
    const asked = requestOf(name);
    const { against, path, rangeColumn } = task;
    if (against.kind === "measure") {
      // A shape without grouping is compared row by row, also over the ones that arrived.
      const current = summarized(currentParams, () => {});
      return pairShaped(current, datasetMeasures, asked, task, result, null);
    }
    const { param, fetch, plan } = against;
    const wanted = fetch ?? plan.current;
    const other = summarized(
      shifted(param, wanted),
      (run) => {
        const detail = details.get(name);
        if (detail?.run === null) details.set(name, { ...detail, run });
      },
      param,
    );
    const { run: query, shape } = sourceShaping(other);
    return compareInSource({
      compare: { request: asked, context: other.context, datasetMeasures, path, rangeColumn },
      columns: other.columns,
      datetimeKinds: other.kinds,
      plan: planOf(plan),
      current: result,
      run: (pushdown) =>
        query(pushdown).catch((error: unknown) => {
          throw otherFailed(error, param, wanted, path);
        }),
      shape,
      align: async (rows) => {
        const aligned = await pairShaped(other, datasetMeasures, asked, task, result, rows);
        const { measures, values, paired } = aligned;
        if (paired === undefined) throw new AppError("internal", "The pairs did not come back");
        return { measures, values, paired };
      },
    });
  }
  for (const [name, task] of sourceTasks) {
    if (request.signal?.aborted) throw cancelledError();
    const outcome = shaped.get(name);
    if (outcome?.ok !== true || failures.has(name)) continue;
    const { compared } = outcome;
    const again =
      compared?.ok === false && didNotFit(compared.error) && comparesInSource(requestOf(name));
    if (!started.inSource.has(name) && !again) continue;
    try {
      const { measures, values } = await compareSummaries(name, task, outcome.result);
      shaped.set(name, { ...outcome, compared: { ok: true, aligned: { measures, values } } });
    } catch (error) {
      // Why it did not fit in memory says more than the second attempt.
      const failed = outcomeError(error);
      shaped.set(name, { ...outcome, compared: again ? compared : { ok: false, error: failed } });
    }
  }

  const results = new Map<string, ComparedOutcome>();
  for (const name of request.results.keys()) {
    const outcome = shaped.get(name);
    if (outcome === undefined) throw new AppError("internal", "The shape did not come back");
    if (!outcome.ok) {
      results.set(name, outcome);
      continue;
    }
    const failure = failures.get(name);
    const detail = details.get(name);
    let comparison: ComparisonOutcome | null = null;
    if (failure !== undefined) comparison = { ok: false, error: failure };
    else if (outcome.compared?.ok === false) comparison = outcome.compared;
    else if (outcome.compared !== undefined && detail !== undefined) {
      comparison = { ok: true, comparison: { ...outcome.compared.aligned, ...detail } };
    }
    results.set(name, { ok: true, result: outcome.result, comparison });
  }

  // ── The two queries ran over the same thing and with the same access ──
  if (usedRuns.size > 0) {
    // Of each run it stays written over which version and which connection it ran.
    const ran = await deps.db
      .select({ connectionId: queryRun.connectionId, version: queryRun.datasetVersion })
      .from(queryRun)
      .where(
        and(
          eq(queryRun.workspaceId, workspaceId),
          inArray(queryRun.id, [started.run.runId, ...usedRuns]),
        ),
      );
    const same =
      ran.length === usedRuns.size + 1 &&
      ran.every(
        (row) => row.version === published?.number && row.connectionId === ran[0]?.connectionId,
      );
    const sameAccess =
      accessBefore === JSON.stringify(accessKey(await accessOf(request.datasetId)));
    if (!same || !sameAccess) {
      for (const [name, outcome] of results) {
        const compare = request.results.get(name)?.compare;
        if (!outcome.ok || compare === undefined || outcome.comparison?.ok !== true) continue;
        if (outcome.comparison.comparison.run === null) continue;
        results.set(name, {
          ...outcome,
          comparison: {
            ok: false,
            error: comparisonProblem(compare.path, same ? "access_changed" : "dataset_changed"),
          },
        });
      }
    }
  }
  // ── What was denied stays in the log: one line per reason and per request ──
  const denied = new Set<string>();
  for (const outcome of results.values()) {
    const error = !outcome.ok
      ? outcome.error
      : outcome.comparison?.ok === false
        ? outcome.comparison.error
        : null;
    if (error?.code !== "forbidden") continue;
    const reason = denialReason(error);
    if (denied.has(reason)) continue;
    denied.add(reason);
    deps.securityLog.registerDenied(
      new AppError("forbidden", error.message, { details: { reason } }),
      { ...request.requestInfo, via: "api", userId: actor.userId, workspaceId },
    );
  }
  return { run: started.run, results, late, asOf };
}
