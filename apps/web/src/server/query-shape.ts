/**
 * The entry of the shape engine in the app (F2 task 6, ADR 0160): a published dataset, its
 * parameters and the shapes asked of it. It is what the batch data route (task 8) is going to use.
 *
 * The data come from a single place, `runQuery`: there it is checked who asks, their access
 * decision is taken (ADR 0032) and the cache is looked at with its key (ADR 0041). This file builds
 * no keys, does not read the cache on its own, receives from nobody the result or its key and saves
 * nothing. That is why a shape cannot see data from another workspace, another connection or
 * another person: it only sees what `runQuery` delivered to whoever asks, in this same call.
 *
 * Several shapes of the same request come from a single result: one query to the source. It is asked
 * again only if its rows did not fit in memory: they are released and brought back when it is its
 * turn (ADR 0309).
 *
 * A result that goes past the row cap is not enough to group, sort or cut. The shapes that need it
 * are calculated in the source (`shapeInSource`, ADR 0226): more queries, each through `runQuery`
 * and therefore with the same permission, the same access decision, cache and history.
 *
 * Shapes do not run in the process thread: a heavy shape would leave it almost 4 s without serving
 * anyone. They run in a fixed group of threads (`shape-runner.ts`, ADR 0175) with a cap on memory
 * and time, and are cut if whoever asks stops waiting.
 */
import { createHash } from "node:crypto";
import {
  type Actor,
  type AgentAnswer,
  AppError,
  isAppError,
  PAGE_MAX_EXTRA_RESULTS,
  PAGE_MAX_WIDGETS,
} from "@mixto/core";
import { workspace } from "@mixto/db";
import {
  calendarDateIn,
  datetimeKinds,
  type ShapeContext,
  type ShapedResult,
  type ShapeFormulaContext,
  type ShapeInput,
  type ShapeRequest,
  type SourceShapeRows,
  shapeInSource,
} from "@mixto/query";
import { eq } from "drizzle-orm";
import { formulaColumns } from "./formula-context";
import {
  type ColumnSettings,
  type QueryRunDeps,
  type QueryRunRequest,
  type QueryRunResponse,
  runQuery,
} from "./query-run";
import type { AlignedComparison } from "./shape-protocol";
import { type ShapePlace, type ShapeRunner, shapeRunner } from "./shape-runner";

/**
 * How many shapes fit in a request: all the widgets of a page, each with its main shape and its
 * additional ones (the document caps).
 */
export const SHAPED_RESULTS_MAX = PAGE_MAX_WIDGETS * (1 + PAGE_MAX_EXTRA_RESULTS);

/** The result columns as whoever asks receives them: without the hidden ones and with `masked`. */
export type ShapesFor = (columns: QueryRunResponse["columns"]) => ReadonlyMap<string, ShapeRequest>;

export interface ShapedQueryRequest {
  /** A workspace dataset. Its published version runs. */
  datasetId: string;
  /** The values of its parameters, unchecked. */
  params: unknown;
  /**
   * Name of whoever asks for each shape → the shape. Whoever builds them according to the columns
   * that arrive gives a function: that way they come from the same result, without asking for it
   * before to know it.
   */
  results: ReadonlyMap<string, ShapeRequest> | ShapesFor;
  /** The already resolved variables the filters and the metric selector name. */
  variables: ShapeContext["variables"];
  fields?: ShapeContext["fields"];
  /** Of what type each variable is, if some formula names one (`variableTypesOf`, ADR 0274). */
  variableTypes?: ShapeFormulaContext["variables"] | undefined;
  /**
   * Today's day with which the variables were resolved. Without it, that of now in the workspace zone.
   */
  today?: string | undefined;
  signal?: AbortSignal | undefined;
  /** The limits whoever asks wants to lower (`QueryRunRequest.limits`). */
  limits?: QueryRunRequest["limits"];
  /**
   * An agent asks for it, and this is what is going to be delivered to it
   * (`QueryRunRequest.agentAnswer`, ADR 0271). Without it, a page asks for it.
   */
  agent?: { answer: AgentAnswer } | undefined;
  /** The published page it is looked at from (`QueryRunRequest.page`, ADR 0183). */
  page?: QueryRunRequest["page"];
  /** Who runs the shapes. Without it, the thread group of the process; tests pass their own. */
  runner?: ShapeRunner | undefined;
}

/** A shape that could not be applied does not leave the others without data. */
export type ShapeOutcome =
  | {
      readonly ok: true;
      readonly result: ShapedResult;
      /**
       * Only in the shapes that are compared (ADR 0264): what was aligned, or why there is nothing.
       */
      readonly compared?:
        | { readonly ok: true; readonly aligned: AlignedComparison }
        | { readonly ok: false; readonly error: AppError }
        | undefined;
    }
  | { readonly ok: false; readonly error: AppError };

export interface ShapedQueryResponse {
  /** Where the result came from and how old it is: the same for all its shapes. */
  run: Omit<QueryRunResponse, "columns" | "rows">;
  results: ReadonlyMap<string, ShapeOutcome>;
  /**
   * The format setting of the result columns, from the published version that ran
   * (`QueryRunRequest.onColumnSettings`, ADR 0183). Empty if none has one.
   */
  columnSettings: readonly ColumnSettings[];
}

/**
 * What the result of a dataset with those parameters is called, to remember what it weighs
 * (`ShapeRunner.expectedWeight`). It does not say whose it is: it is only a hint, and two people with
 * different access to the rows can share it.
 */
export function resultKey(datasetId: string, params: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify([datasetId, params ?? null]))
    .digest("base64url");
}

/**
 * What the results of a page weighed the last time, for whoever decides which ones to ask for at once
 * (ADR 0309). It only says weights: the thread group is still used only from here.
 */
export function resultWeights(runner: ShapeRunner = shapeRunner()): {
  /** In bytes; 0 if it is not known or was light. */
  readonly of: (datasetId: string, params: unknown) => number;
  /** Whether one person can have both in progress. */
  readonly fitTogether: (inProgress: number, weight: number) => boolean;
} {
  return {
    of: (datasetId, params) => runner.expectedWeight(resultKey(datasetId, params)),
    fitTogether: (inProgress, weight) => runner.fitTogether(inProgress, weight),
  };
}

/**
 * Runs a dataset and applies the shapes to its rows. If the rows do not fit in memory now, it
 * releases them, waits its turn and runs the dataset again (`ShapeRunner.inTurn`, ADR 0309).
 */
export async function runShapedQuery(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: ShapedQueryRequest,
): Promise<ShapedQueryResponse> {
  if (typeof request.results !== "function") assertShapeCount(request.results);
  const turn = {
    owner: actor.userId,
    key: resultKey(request.datasetId, request.params),
    signal: request.signal,
  };
  const { shaped, truncated } = await (request.runner ?? shapeRunner()).inTurn(turn, (place) =>
    shapeRows(deps, actor, workspaceId, request, place),
  );
  if (truncated === null) return shaped;
  return shapeTruncated(deps, actor, workspaceId, request, shaped, truncated);
}

/** What is left to calculate in the source when the result came cut. */
interface Truncated {
  readonly columns: QueryRunResponse["columns"];
  readonly kinds: ReturnType<typeof datetimeKinds>;
  readonly inSource: readonly (readonly [string, ShapeRequest])[];
  readonly context: ShapeContext;
}

/**
 * The shapes that come from the rows of the query. What it returns does not name the rows, and
 * waits for the shapes without keeping them (ADR 0189).
 */
async function shapeRows(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: ShapedQueryRequest,
  place: ShapePlace,
): Promise<{ readonly shaped: ShapedQueryResponse; readonly truncated: Truncated | null }> {
  let columnSettings: readonly ColumnSettings[] = [];
  const result = await runQuery(deps, actor, workspaceId, {
    target: { kind: "dataset", datasetId: request.datasetId, source: "published" },
    params: request.params,
    ...askedBy(request),
    onColumnSettings: (settings) => {
      columnSettings = settings;
    },
    ...(request.signal === undefined ? {} : { signal: request.signal }),
    ...(request.limits === undefined ? {} : { limits: request.limits }),
    ...(request.page === undefined ? {} : { page: request.page }),
  });
  // After `runQuery`, which is what checks that whoever asks is of the workspace.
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
  const context: ShapeContext = {
    timezone: settings.timezone,
    locale: settings.locale,
    variables: request.variables,
    formulas: {
      today: request.today ?? calendarDateIn(settings.timezone, deps.now?.() ?? new Date()),
      weekStart: settings.weekStart,
      columns: formulaColumns(result.columns, columnSettings, settings.currency),
      variables: request.variableTypes ?? {},
    },
    ...(request.fields === undefined ? {} : { fields: request.fields }),
  };
  const shapes = [...shapesOf(request, result)];
  // With the result cut, the shapes that do not need all the rows run as always; the rest are
  // calculated in the source.
  const waits = ([, shape]: readonly [string, ShapeRequest]) =>
    result.truncated && needsAllRows(shape);
  const here = new Map(shapes.filter((shape) => !waits(shape)));
  const truncated: Truncated | null = !result.truncated
    ? null
    : {
        columns: result.columns,
        kinds: datetimeKinds(result.columns, result.rows),
        inSource: shapes.filter(waits),
        context,
      };
  // Without `await`: the rows do not stay in this function while the shapes run (ADR 0189).
  return shapeAll(request, here, result, context, actor.userId, columnSettings, place).then(
    (shaped) => ({ shaped, truncated }),
  );
}

function assertShapeCount(shapes: ReadonlyMap<string, ShapeRequest>): void {
  if (shapes.size <= SHAPED_RESULTS_MAX) return;
  throw new AppError("validation_failed", "Too many shapes in one request", {
    details: { reason: "too_many_shapes", max: SHAPED_RESULTS_MAX },
  });
}

function shapesOf(
  { results }: ShapedQueryRequest,
  { columns }: QueryRunResponse,
): ReadonlyMap<string, ShapeRequest> {
  if (typeof results !== "function") return results;
  const shapes = results(columns);
  assertShapeCount(shapes);
  return shapes;
}

/** Who is asking, for each query of this request. */
const askedBy = ({ agent }: ShapedQueryRequest): Pick<QueryRunRequest, "origin" | "agentAnswer"> =>
  agent === undefined ? { origin: "page" } : { origin: "agent", agentAnswer: agent.answer };

/** What a query to the source needs to know of the result it summarizes. */
export interface SummarizedDataset {
  readonly columns: QueryRunResponse["columns"];
  readonly kinds: ReturnType<typeof datetimeKinds>;
  readonly context: ShapeContext;
  readonly runner: ShapeRunner;
  /** Who asks: the threads are shared out between people. */
  readonly owner: string;
  readonly signal: AbortSignal | undefined;
  /** The room its attempt waited for (`ShapeRunner.inTurn`, ADR 0309). */
  readonly place?: ShapePlace | undefined;
  /** Runs the dataset with something on top, as whoever asks. */
  readonly run: (
    pushdown: NonNullable<QueryRunRequest["pushdown"]>,
    onDialect: NonNullable<QueryRunRequest["onDialect"]>,
  ) => Promise<QueryRunResponse>;
}

/** The two things `shapeInSource` asks of the app: a query and a shape in the threads. */
export function sourceShaping(dataset: SummarizedDataset): {
  readonly run: (pushdown: NonNullable<QueryRunRequest["pushdown"]>) => Promise<SourceShapeRows>;
  readonly shape: (input: ShapeInput, shape: ShapeRequest) => Promise<ShapedResult>;
} {
  const { context, runner, owner, signal, place } = dataset;
  return {
    run: async (pushdown) => {
      let exactDecimals: number | undefined;
      const answer = await dataset.run(pushdown, (dialect) => {
        exactDecimals = dialect.exactNumbers?.decimals;
      });
      return { ...answer, exactDecimals };
    },
    shape: async (input, shape) => {
      const job = { input, shapes: [["source", shape]] as const, context };
      const outcome = (await runner.run(job, owner, signal, place)).get("source");
      if (outcome === undefined) throw new AppError("internal", "The shape did not come back");
      if (!outcome.ok) throw outcome.error;
      return outcome.result;
    },
  };
}

/** A shape calculated in the source over the whole dataset, as the engine would with all its rows. */
export async function summarize(
  dataset: SummarizedDataset,
  request: ShapeRequest,
): Promise<ShapedResult> {
  const { columns, kinds, context } = dataset;
  const { run, shape } = sourceShaping(dataset);
  const asked = { columns, datetimeKinds: kinds, request, context, run, shape };
  const prepared = await shapeInSource(asked);
  return shape(prepared.input, prepared.request);
}

/**
 * With the result cut, the shapes that need all the rows: they are calculated in the source, one by
 * one (each query occupies a slot in the connection), and each one waits its turn on its own.
 */
async function shapeTruncated(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: ShapedQueryRequest,
  response: ShapedQueryResponse,
  { columns, kinds, inSource, context }: Truncated,
): Promise<ShapedQueryResponse> {
  const results = new Map(response.results);
  const runner = request.runner ?? shapeRunner();
  const dataset: SummarizedDataset = {
    columns,
    kinds,
    context,
    runner,
    owner: actor.userId,
    signal: request.signal,
    run: (pushdown, onDialect) =>
      runQuery(deps, actor, workspaceId, {
        target: { kind: "dataset", datasetId: request.datasetId, source: "published" },
        params: request.params,
        ...askedBy(request),
        pushdown,
        pushdownColumns: columns,
        onDialect,
        ...(request.signal === undefined ? {} : { signal: request.signal }),
        ...(request.limits === undefined ? {} : { limits: request.limits }),
        ...(request.page === undefined ? {} : { page: request.page }),
      }),
  };
  const turn = { owner: actor.userId, signal: request.signal };
  for (const [name, shape] of inSource) {
    try {
      const result = await runner.inTurn(turn, (place) => summarize({ ...dataset, place }, shape));
      results.set(name, { ok: true, result });
    } catch (error) {
      // That one shape cannot be calculated does not leave the others without data. What belongs to
      // the whole request (stopping waiting, losing the permission) comes out as always and is
      // noted where always.
      if (!isAppError(error) || !OF_ONE_SHAPE.has(error.code)) throw error;
      results.set(name, { ok: false, error });
    }
  }
  return { ...response, results };
}

/**
 * The failures that belong to one shape: that it cannot be calculated, or that the source fails
 * with it.
 */
export const OF_ONE_SHAPE: ReadonlySet<string> = new Set(["validation_failed", "source_error"]);

/** Whether the shape engine cannot apply it to a part of the rows, or would miss finding some. */
export function needsAllRows({ shape }: ShapeRequest): boolean {
  if (shape === undefined) return false;
  return (
    shape.groupBy !== undefined ||
    shape.measures !== undefined ||
    shape.sort !== undefined ||
    shape.limit !== undefined ||
    // A filter over a part would leave out rows that do match.
    shape.filters !== undefined ||
    // The formula of a shape that does not group comes from its row, or from it and the previous
    // ones.
    (shape.calculated ?? []).some((c) => c.op === "share")
  );
}

/**
 * Shapes run in a separate thread (ADR 0175): the process keeps serving meanwhile, whoever stopped
 * waiting (their signal) terminates the thread, and the threads are shared out per person. It is
 * not `async`: the group passes the rows to its column table before returning the promise
 * (`ShapeRunner.run`), and what awaits the promise only keeps which run it came from (`run`), not
 * the rows. That way the rows are released while the shapes run, also those waiting for their turn
 * (ADR 0189).
 */
function shapeAll(
  request: ShapedQueryRequest,
  shapes: ReadonlyMap<string, ShapeRequest>,
  { columns, rows, ...run }: QueryRunResponse,
  context: ShapeContext,
  owner: string,
  columnSettings: readonly ColumnSettings[],
  place: ShapePlace,
): Promise<ShapedQueryResponse> {
  if (shapes.size === 0) {
    return Promise.resolve({ run, results: new Map(), columnSettings });
  }
  const results = (request.runner ?? shapeRunner()).run(
    {
      input: { columns, rows, truncated: run.truncated },
      shapes: [...shapes],
      context,
    },
    owner,
    request.signal,
    place,
  );
  return results.then((shaped) => ({ run, results: shaped, columnSettings }));
}
