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
 * A dataset read from a saved copy does not bring its rows either, whether they fit or not: the copy
 * calculates each shape and only the result travels (`withSavedCopy`, ADR 0315). What it cannot do
 * the same comes from all its rows, in the same run.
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
  shapeError,
  shapeInSource,
} from "@mixto/query";
import { eq } from "drizzle-orm";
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
  /**
   * A table of a connection that is not a dataset yet: this query is what runs, as a loose one, and
   * `datasetId` only tells it apart from others. Only the server writes it (ADR 0391).
   */
  loose?: { readonly connectionId: string; readonly text: string } | undefined;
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
  /** Nobody asked for this reading (`QueryRunRequest.unasked`, ADR 0359). */
  unasked?: boolean | undefined;
  /** It gives way to what the person is doing (`QueryRunRequest.beside`, ADR 0458). */
  beside?: boolean | undefined;
  /** What the person accepted to read (`QueryRunRequest.confirmRead`, ADR 0090). */
  confirmRead?: QueryRunRequest["confirmRead"];
  /**
   * Which shapes are worth asking the source again when the rows did not all fit (ADR 0226). Those
   * that are not end in `truncated_input`. Without it, all of them are. A saved copy is not asked: it
   * calculates whatever is asked of it.
   */
  worthAsking?: ((name: string) => boolean) | undefined;
  /** Who runs the shapes. Without it, the thread group of the process; tests pass their own. */
  runner?: ShapeRunner | undefined;
  /**
   * The saved copy whoever asks already opened (`withSavedCopy`), or `null` if they know the dataset
   * is not read from one. Without saying it, it is looked for here.
   */
  copy?: CopyReading | null | undefined;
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
 * How many things are asked at once of one saved copy: with nine widgets, a filter takes half of what
 * it takes one by one (ADR 0315). Each one takes a read connection of the store, which a workspace
 * shares.
 */
export const COPY_LANES = 4;

/** Does `work` with each item, `lanes` at a time. If one fails, it starts no more and fails like it. */
export async function inLanes<T>(
  items: Iterable<T>,
  lanes: number,
  work: (item: T) => Promise<void>,
): Promise<void> {
  const waiting = [...items];
  const lane = async () => {
    for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
      try {
        await work(next);
      } catch (error) {
        waiting.length = 0;
        throw error;
      }
    }
  };
  // Those in progress finish before going on: nothing is left running behind whoever asked.
  const ended = await Promise.allSettled(Array.from({ length: lanes }, lane));
  for (const one of ended) if (one.status === "rejected") throw one.reason;
}

/** Where the data of a request come from: the dataset, or its already open copy. */
interface ShapeSource {
  /** All the rows, with the format setting of their columns. */
  readonly rows: () => Promise<{
    readonly result: QueryRunResponse;
    readonly columnSettings: readonly ColumnSettings[];
  }>;
  /** The same with something on top, when the rows that arrived are not enough. */
  readonly group: SummarizedDataset["run"];
  /** How many of those are asked for at once. */
  readonly lanes: number;
  /** `SourceShapeInput.cutsFirst`. */
  readonly cutsFirst: boolean;
  /** What is remembered with it is what those weigh (`ShapeTurn.key`): nothing else will come. */
  readonly key?: string | undefined;
}

/**
 * Runs a dataset and applies the shapes to its rows. If the rows do not fit in memory now, it
 * releases them, waits its turn and runs the dataset again (`ShapeRunner.inTurn`, ADR 0309). If it is
 * read from a saved copy, the copy calculates the shapes and the rows do not come (ADR 0315).
 */
export async function runShapedQuery(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: ShapedQueryRequest,
): Promise<ShapedQueryResponse> {
  if (typeof request.results !== "function") assertShapeCount(request.results);
  const from = (copy: CopyReading | null) =>
    copy === null
      ? shapeFrom(
          deps,
          actor,
          workspaceId,
          request,
          datasetSource(deps, actor, workspaceId, request),
        )
      : shapeCopy(deps, actor, workspaceId, request, copy);
  // What is not a dataset has no saved copy.
  if (request.loose !== undefined) return from(null);
  if (request.copy !== undefined) return from(request.copy);
  const { datasetId, params, signal, limits, page } = request;
  const asked = { datasetId, params, signal, limits, page, ...askedBy(request) };
  return withSavedCopy(deps, actor, workspaceId, asked, from);
}

/** The published version of the dataset: each thing asked of it is a run of its own. */
function datasetSource(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: ShapedQueryRequest,
): ShapeSource {
  const run = (
    extra: Pick<
      QueryRunRequest,
      "pushdown" | "pushdownColumns" | "pushdownKinds" | "onDialect" | "onColumnSettings"
    >,
  ) =>
    runQuery(deps, actor, workspaceId, {
      target:
        request.loose === undefined
          ? { kind: "dataset", datasetId: request.datasetId, source: "published" }
          : { kind: "ad_hoc", ...request.loose, parameters: [] },
      params: request.params,
      ...askedBy(request),
      ...(request.unasked === undefined ? {} : { unasked: request.unasked }),
      ...(request.beside === undefined ? {} : { beside: request.beside }),
      ...(request.confirmRead === undefined ? {} : { confirmRead: request.confirmRead }),
      ...extra,
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      ...(request.limits === undefined ? {} : { limits: request.limits }),
      ...(request.page === undefined ? {} : { page: request.page }),
    });
  let pushdownColumns: QueryRunResponse["columns"] = [];
  let pushdownKinds: QueryRunRequest["pushdownKinds"];
  return {
    rows: async () => {
      let columnSettings: readonly ColumnSettings[] = [];
      const result = await run({
        onColumnSettings: (settings) => {
          columnSettings = settings;
        },
      });
      pushdownColumns = result.columns;
      pushdownKinds = datetimeKinds(result.columns, result.rows);
      return { result, columnSettings };
    },
    group: (pushdown, onDialect) => run({ pushdown, pushdownColumns, pushdownKinds, onDialect }),
    // Each query occupies a slot in the connection.
    lanes: 1,
    cutsFirst: false,
  };
}

/** What a query to an open copy needs of whoever summarizes it (`SummarizedDataset.run`). */
export const groupInCopy =
  (copy: CopyReading): SummarizedDataset["run"] =>
  (pushdown, onDialect) => {
    onDialect(copy.dialect);
    return copy.group(pushdown);
  };

/** The shapes of a dataset read from its saved copy (ADR 0315). */
async function shapeCopy(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: ShapedQueryRequest,
  copy: CopyReading,
): Promise<ShapedQueryResponse> {
  const { columns, columnSettings, datetimeKinds: kinds } = copy;
  const source: ShapeSource = {
    rows: async () => ({ result: await copy.rows(), columnSettings }),
    group: groupInCopy(copy),
    lanes: COPY_LANES,
    cutsFirst: true,
  };
  const shapes = shapesOf(request, columns);
  // If some shape brings all the rows, the others come from them: it is a single read.
  if ([...shapes.values()].some(bringsAllRows)) {
    return shapeFrom(deps, actor, workspaceId, { ...request, results: shapes }, source);
  }
  const context = await contextFor(deps, workspaceId, request, copy);
  const grouped = await shapeTruncated(
    actor,
    request,
    { run: copy.run(), results: new Map(), columnSettings },
    { columns, kinds, inSource: [...shapes], context },
    { ...source, key: resultKey(request.datasetId, request.params) },
  );
  const results = new Map(grouped.results);
  const left = new Map([...shapes].filter(([name]) => needsTheRows(results.get(name))));
  if (left.size > 0 && copy.fits) {
    const turn = turnOf(actor, request);
    const whole = await (request.runner ?? shapeRunner()).inTurn(turn, (place) =>
      shapeRows(deps, actor, workspaceId, { ...request, results: left }, source, place),
    );
    // Cut, they are not enough either: what the copy said stays.
    for (const [name, outcome] of whole.shaped.results) results.set(name, outcome);
  }
  return {
    run: copy.run(),
    results: new Map([...shapes.keys()].flatMap((name) => entryOf(results, name))),
    columnSettings,
  };
}

const entryOf = <T>(found: ReadonlyMap<string, T>, name: string): [string, T][] => {
  const one = found.get(name);
  return one === undefined ? [] : [[name, one]];
};

/** A shape without grouping, cutting or filtering: whoever calculates it, all its rows travel. */
export const bringsAllRows = (request: ShapeRequest): boolean => {
  const { groupBy, measures, limit, filters } = request.shape ?? {};
  return (
    !needsAllRows(request) ||
    (groupBy === undefined &&
      measures === undefined &&
      limit === undefined &&
      filters === undefined)
  );
};

/**
 * Whether what the copy answered about a shape can be another thing over its rows: that it cannot do
 * it the same (`truncated_input`), that it failed doing it, or a date and time written the way of the
 * other kind, which over a column without any value is not a mistake. The rest the shape engine
 * already said, and a deadline is not asked for twice.
 */
export const needsTheRows = (outcome: ShapeOutcome | undefined): boolean =>
  outcome?.ok === false && failedInCopy(outcome.error);

export function failedInCopy({ code, details }: AppError): boolean {
  if (code === "source_error") return details.limit === undefined;
  return details.problem === "truncated_input" || details.problem === "invalid_value";
}

const turnOf = (actor: Actor, request: ShapedQueryRequest) => ({
  owner: actor.userId,
  key: resultKey(request.datasetId, request.params),
  signal: request.signal,
});

/** The shapes from the rows and, if they came cut, from the source. */
async function shapeFrom(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: ShapedQueryRequest,
  source: ShapeSource,
): Promise<ShapedQueryResponse> {
  const { shaped, truncated } = await (request.runner ?? shapeRunner()).inTurn(
    turnOf(actor, request),
    (place) => shapeRows(deps, actor, workspaceId, request, source, place),
  );
  if (truncated === null) return shaped;
  const { worthAsking } = request;
  if (worthAsking === undefined) return shapeTruncated(actor, request, shaped, truncated, source);
  const inSource = truncated.inSource.filter(([name]) => worthAsking(name));
  const left = truncated.inSource.filter(([name]) => !worthAsking(name));
  const asked = await shapeTruncated(actor, request, shaped, { ...truncated, inSource }, source);
  const results = new Map(asked.results);
  for (const [name] of left) {
    results.set(name, { ok: false, error: shapeError("truncated_input") });
  }
  return { ...asked, results };
}

/** What is left to calculate in the source when the result came cut. */
interface Truncated {
  readonly columns: QueryRunResponse["columns"];
  readonly kinds: ReturnType<typeof datetimeKinds>;
  readonly inSource: readonly (readonly [string, ShapeRequest])[];
  readonly context: ShapeContext;
}

/** What the shapes need besides the rows. It is asked for once it is known who asks can read them. */
async function contextFor(
  deps: QueryRunDeps,
  workspaceId: string,
  request: ShapedQueryRequest,
  dataset: Pick<CopyReading, "columns" | "columnSettings">,
): Promise<ShapeContext> {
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
  return {
    timezone: settings.timezone,
    locale: settings.locale,
    weekStart: settings.weekStart,
    variables: request.variables,
    formulas: {
      today: request.today ?? calendarDateIn(settings.timezone, deps.now?.() ?? new Date()),
      weekStart: settings.weekStart,
      columns: formulaColumns(dataset.columns, dataset.columnSettings, settings.currency),
      variables: request.variableTypes ?? {},
    },
    ...(request.fields === undefined ? {} : { fields: request.fields }),
  };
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
  source: ShapeSource,
  place: ShapePlace,
): Promise<{ readonly shaped: ShapedQueryResponse; readonly truncated: Truncated | null }> {
  const { result, columnSettings } = await source.rows();
  const { columns } = result;
  const context = await contextFor(deps, workspaceId, request, { columns, columnSettings });
  const shapes = [...shapesOf(request, columns)];
  // With the result cut, the shapes that do not need all the rows run as always; the rest are
  // calculated in the source.
  const waits = ([, shape]: readonly [string, ShapeRequest]) =>
    result.truncated && needsAllRows(shape);
  const here = new Map(shapes.filter((shape) => !waits(shape)));
  const truncated: Truncated | null = !result.truncated
    ? null
    : {
        columns,
        kinds: datetimeKinds(columns, result.rows),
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
  columns: QueryRunResponse["columns"],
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
  /** `SourceShapeInput.cutsFirst`. */
  readonly cutsFirst: boolean;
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
  const { columns, kinds, context, cutsFirst } = dataset;
  const { run, shape } = sourceShaping(dataset);
  const asked = { columns, datetimeKinds: kinds, request, context, run, shape, cutsFirst };
  const prepared = await shapeInSource(asked);
  return shape(prepared.input, prepared.request);
}

/**
 * The shapes that need all the rows when they did not come: they are calculated in the source, and
 * each one waits its turn on its own.
 */
async function shapeTruncated(
  actor: Actor,
  request: ShapedQueryRequest,
  response: ShapedQueryResponse,
  { columns, kinds, inSource, context }: Truncated,
  { group, lanes, cutsFirst, key }: ShapeSource,
): Promise<ShapedQueryResponse> {
  const results = new Map(response.results);
  const runner = request.runner ?? shapeRunner();
  const { signal } = request;
  const owner = actor.userId;
  const dataset = { columns, kinds, context, runner, owner, signal, cutsFirst, run: group };
  const turn = { owner, key, signal };
  await inLanes(inSource, lanes, async ([name, shape]) => {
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
  });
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
