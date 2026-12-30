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
  comparisonProblem,
  type DateRange,
  type PageCompare,
  type PeriodAlignment,
  pickRangeParam,
  planCalendar,
  planShift,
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
  type QueryRunDeps,
  type QueryRunRequest,
  type QueryRunResponse,
  runQuery,
} from "./query-run";
import { resultKey, SHAPED_RESULTS_MAX, type ShapeOutcome } from "./query-shape";
import type { AlignedComparison, ComparePlanSpec, CompareTask, ShapeJob } from "./shape-protocol";
import { type ShapePlace, type ShapeRunner, shapeRunner } from "./shape-runner";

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

/** An error of a comparison or of a shape. The rest (cut by whoever asks, internal failure) goes up. */
function outcomeError(error: unknown): AppError {
  if (!isAppError(error) || error.code === "internal" || error.details.reason === "cancelled") {
    throw error;
  }
  return error;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

interface Fetched {
  readonly run: RunInfo;
  readonly data: Pick<QueryRunResponse, "columns" | "rows" | "truncated">;
}

type Pending = ResolvedComparison | null | { readonly failed: AppError };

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
 * waits its turn and starts again from the beginning (`ShapeRunner.inTurn`, ADR 0309).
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
  return (request.runner ?? shapeRunner()).inTurn(turn, (place) =>
    compareRows(deps, actor, workspaceId, request, place),
  );
}

async function compareRows(
  deps: ComparedQueryDeps,
  actor: Actor,
  workspaceId: string,
  request: ComparedQueryRequest,
  place: ShapePlace,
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
  ): Promise<Fetched> => {
    const { columns, rows, ...info } = await runQuery(at, actor, workspaceId, {
      target: { kind: "dataset", datasetId, source: "published" },
      params,
      origin: request.agent === true ? "agent" : "page",
      ...(requireParameters === undefined ? {} : { requireParameters }),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      ...(request.limits === undefined ? {} : { limits: request.limits }),
      ...(request.page === undefined ? {} : { page: request.page }),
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
    return datasetAccessDecision(deps.db, current, { workspaceId, datasetId });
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

  /**
   * Brings the rows, plans each comparison and hands them to the shapes thread. What it brings does
   * not come out of here: when the group builds its tables, the rows are released (ADR 0189).
   */
  async function launch() {
    const current = await run(request.datasetId, given === null ? request.params : fixed);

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

    /** How a shape is compared: what is needed of the other period, asked for only once. */
    async function planOne(
      name: string,
      comparison: ResolvedComparison,
      path: string,
    ): Promise<CompareTask> {
      const picked = rangeParams.get(name);
      if (comparison.kind === "measure") {
        // The query already brings the column: it is neither shifted nor queried again.
        details.set(name, { against: comparison, periods: null, run: null });
        return { kind: "measure", field: comparison.field, path };
      }
      const param = picked?.name ?? "";
      const range = ranges.get(param) ?? null;
      if (range === null) throw comparisonProblem(path, "range_not_chosen", { name: param });
      const { alignment } = comparison;
      let plan: ComparePlanSpec;
      let fetch: DateRange | null;
      if (alignment.kind === "calendar") {
        const calendar = await calendarOf(alignment, range, path);
        plan = { kind: "calendar", calendar, current: range };
        fetch = planCalendar(calendar, range).fetch;
      } else {
        plan = { kind: "shift", alignment, current: range };
        fetch = planShift(alignment, range).fetch;
      }
      let other: Fetched | null = null;
      let at: number | null = null;
      if (fetch !== null) {
        const wanted = fetch;
        const key = JSON.stringify([param, wanted.from, wanted.to]);
        try {
          other = await memo(otherRuns, key, () =>
            // The range has to reach the source: if not, the two queries are the same and the
            // variation would come out 0 % without being so.
            run(request.datasetId, { ...fixed, [param]: { kind: "fixed", ...wanted } }, [param]),
          );
        } catch (error) {
          const failed = outcomeError(error);
          if (failed.details.reason === "parameter_not_applied") {
            throw comparisonProblem(path, "range_param_not_applied", { name: param });
          }
          const problems = failed.details.problems as
            | readonly { parameter?: string; problem?: string }[]
            | undefined;
          const rejected =
            failed.details.reason === "invalid_parameters"
              ? problems?.find((p) => p.parameter === param)
              : undefined;
          if (rejected === undefined) throw failed;
          throw comparisonProblem(path, "comparison_range_rejected", {
            problem: rejected.problem ?? "",
            from: wanted.from,
            to: wanted.to,
          });
        }
        usedRuns.add(other.run.runId);
        at = otherAt.get(key) ?? null;
        if (at === null) {
          at = others.push(other.data) - 1;
          otherAt.set(key, at);
        }
      }
      details.set(name, {
        against: alignment,
        periods: {
          current: range,
          comparison: fetch,
          inProgress: range.from <= today && today <= range.to,
        },
        run: other?.run ?? null,
      });
      return { kind: "period", plan, other: at, path, rangeColumn: picked?.column ?? null };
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
        tasks.set(name, await planOne(name, comparison, compare.path));
      } catch (error) {
        failures.set(name, outcomeError(error));
      }
    }
    const shapes = [...request.results].map(([name, { shape }]) => [name, shape] as const);
    // The promise goes inside an object so that this function ends, and releases its rows, without
    // waiting for the thread.
    const shaped: Promise<Map<string, ShapeOutcome>> =
      shapes.length === 0
        ? Promise.resolve(new Map())
        : (request.runner ?? shapeRunner()).run(
            {
              input: current.data,
              shapes,
              context: contextFor(current.data.columns),
              ...(tasks.size === 0 ? {} : { compare: { datasetMeasures, tasks, others } }),
            },
            actor.userId,
            request.signal,
            place,
          );
    return { run: current.run, shaped };
  }

  const started = await launch();
  const shaped = await started.shaped;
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
