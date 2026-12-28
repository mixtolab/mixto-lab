/**
 * La entrada del motor de forma en la app (tarea 6 de F2, ADR 0160): un dataset publicado, sus
 * parámetros y las formas que se le piden. Es lo que va a usar la ruta de datos en lote (tarea 8).
 *
 * Los datos salen de un solo lugar, `runQuery`: ahí se revisa quién pide, se toma su decisión de
 * acceso (ADR 0032) y se mira la caché con su llave (ADR 0041). Este archivo no arma llaves, no
 * lee la caché por su cuenta, no recibe de nadie el resultado ni su llave y no guarda nada. Por
 * eso una forma no puede ver datos de otro espacio, de otra conexión ni de otra persona: solo ve
 * lo que `runQuery` le entregó a quien pide, en esta misma llamada.
 *
 * Varias formas del mismo pedido salen de un solo resultado: a lo más una consulta a la fuente.
 *
 * Un resultado que pasa el tope de filas no alcanza para agrupar, ordenar ni cortar. Las formas que
 * lo necesitan se calculan en la fuente (`shapeInSource`, ADR 0226): más consultas, cada una por
 * `runQuery` y por lo tanto con el mismo permiso, la misma decisión de acceso, caché e historial.
 *
 * Las formas no corren en el hilo del proceso: una forma pesada lo dejaría casi 4 s sin atender a
 * nadie. Corren en un grupo fijo de hilos (`shape-runner.ts`, ADR 0175) con tope de
 * memoria y de tiempo, y se cortan si quien pide deja de esperar.
 */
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
import { type ShapeRunner, shapeRunner } from "./shape-runner";

/**
 * Cuántas formas entran en un pedido: todos los widgets de una página, cada uno con su forma
 * principal y sus adicionales (los topes del documento).
 */
export const SHAPED_RESULTS_MAX = PAGE_MAX_WIDGETS * (1 + PAGE_MAX_EXTRA_RESULTS);

/** Las columnas del resultado como las recibe quien pide: sin las ocultas y con `masked`. */
export type ShapesFor = (columns: QueryRunResponse["columns"]) => ReadonlyMap<string, ShapeRequest>;

export interface ShapedQueryRequest {
  /** Un dataset del espacio. Corre su versión publicada. */
  datasetId: string;
  /** Los valores de sus parámetros, sin revisar. */
  params: unknown;
  /**
   * Nombre de quien pide cada forma → la forma. Quien las arma según las columnas que llegan da una
   * función: así salen del mismo resultado, sin pedirlo antes para conocerlo.
   */
  results: ReadonlyMap<string, ShapeRequest> | ShapesFor;
  /** Las variables ya resueltas que nombran los filtros y el selector de métrica. */
  variables: ShapeContext["variables"];
  fields?: ShapeContext["fields"];
  /** De qué tipo es cada variable, si alguna fórmula nombra una (`variableTypesOf`, ADR 0274). */
  variableTypes?: ShapeFormulaContext["variables"] | undefined;
  /** El día de hoy con que se resolvieron las variables. Sin él, el de ahora en la zona del espacio. */
  today?: string | undefined;
  signal?: AbortSignal | undefined;
  /** Los límites que quien pide quiere bajar (`QueryRunRequest.limits`). */
  limits?: QueryRunRequest["limits"];
  /**
   * Lo pide un agente, y esto es lo que se le va a entregar (`QueryRunRequest.agentAnswer`, ADR
   * 0271). Sin él, lo pide una página.
   */
  agent?: { answer: AgentAnswer } | undefined;
  /** La página publicada desde la que se mira (`QueryRunRequest.page`, ADR 0183). */
  page?: QueryRunRequest["page"];
  /** Quien corre las formas. Sin él, el grupo de hilos del proceso; las pruebas pasan uno propio. */
  runner?: ShapeRunner | undefined;
}

/** Una forma que no se pudo aplicar no deja sin datos a las demás. */
export type ShapeOutcome =
  | {
      readonly ok: true;
      readonly result: ShapedResult;
      /** Solo en las formas que se comparan (ADR 0264): lo alineado, o por qué no hay. */
      readonly compared?:
        | { readonly ok: true; readonly aligned: AlignedComparison }
        | { readonly ok: false; readonly error: AppError }
        | undefined;
    }
  | { readonly ok: false; readonly error: AppError };

export interface ShapedQueryResponse {
  /** De dónde salió el resultado y qué edad tiene: lo mismo para todas sus formas. */
  run: Omit<QueryRunResponse, "columns" | "rows">;
  results: ReadonlyMap<string, ShapeOutcome>;
  /**
   * El ajuste de formato de las columnas del resultado, de la versión publicada que corrió
   * (`QueryRunRequest.onColumnSettings`, ADR 0183). Vacío si ninguna tiene.
   */
  columnSettings: readonly ColumnSettings[];
}

export async function runShapedQuery(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: ShapedQueryRequest,
): Promise<ShapedQueryResponse> {
  if (typeof request.results !== "function") assertShapeCount(request.results);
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
  // Después de `runQuery`, que es quien revisa que quien pide sea del espacio.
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
  if (!result.truncated) {
    // Sin `await`: las filas no quedan en esta función mientras las formas corren (ADR 0189).
    return shapeAll(
      request,
      shapesOf(request, result),
      result,
      context,
      actor.userId,
      columnSettings,
    );
  }
  return shapeTruncated(deps, actor, workspaceId, request, result, context, columnSettings);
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

/** Quién pide, para cada consulta de este pedido. */
const askedBy = ({ agent }: ShapedQueryRequest): Pick<QueryRunRequest, "origin" | "agentAnswer"> =>
  agent === undefined ? { origin: "page" } : { origin: "agent", agentAnswer: agent.answer };

/**
 * Con el resultado cortado: las formas que no necesitan todas las filas corren como siempre; las
 * demás se calculan en la fuente, una por una (cada consulta ocupa un lugar en la conexión).
 */
async function shapeTruncated(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: ShapedQueryRequest,
  result: QueryRunResponse,
  context: ShapeContext,
  columnSettings: readonly ColumnSettings[],
): Promise<ShapedQueryResponse> {
  const shapes = [...shapesOf(request, result)];
  const inSource = shapes.filter(([, shape]) => needsAllRows(shape));
  const local = new Map(shapes.filter(([, shape]) => !needsAllRows(shape)));
  const columns = result.columns;
  const kinds = datetimeKinds(columns, result.rows);
  const response = await shapeAll(request, local, result, context, actor.userId, columnSettings);
  const results = new Map(response.results);
  const runner = request.runner ?? shapeRunner();
  const apply = async (input: ShapeInput, shape: ShapeRequest): Promise<ShapedResult> => {
    const outcome = (
      await runner.run(
        { input, shapes: [["source", shape]], context },
        actor.userId,
        request.signal,
      )
    ).get("source");
    if (outcome === undefined) throw new AppError("internal", "The shape did not come back");
    if (!outcome.ok) throw outcome.error;
    return outcome.result;
  };
  for (const [name, shape] of inSource) {
    try {
      const prepared = await shapeInSource({
        columns,
        datetimeKinds: kinds,
        request: shape,
        context,
        run: async (pushdown) => {
          let exactDecimals: number | undefined;
          const answer = await runQuery(deps, actor, workspaceId, {
            target: { kind: "dataset", datasetId: request.datasetId, source: "published" },
            params: request.params,
            ...askedBy(request),
            pushdown,
            pushdownColumns: columns,
            onDialect: (dialect) => {
              exactDecimals = dialect.exactNumbers?.decimals;
            },
            ...(request.signal === undefined ? {} : { signal: request.signal }),
            ...(request.limits === undefined ? {} : { limits: request.limits }),
            ...(request.page === undefined ? {} : { page: request.page }),
          });
          return { ...answer, exactDecimals };
        },
        shape: apply,
      });
      results.set(name, { ok: true, result: await apply(prepared.input, prepared.request) });
    } catch (error) {
      // Que una forma no se pueda calcular no deja sin datos a las demás. Lo que es de la petición
      // entera (dejar de esperar, perder el permiso) sale como siempre y se anota donde siempre.
      if (!isAppError(error) || !OF_ONE_SHAPE.has(error.code)) throw error;
      results.set(name, { ok: false, error });
    }
  }
  return { ...response, results };
}

/** Las fallas que son de una forma: que no se pueda calcular, o que la fuente falle con ella. */
const OF_ONE_SHAPE: ReadonlySet<string> = new Set(["validation_failed", "source_error"]);

/** Si el motor de forma no puede aplicarla a una parte de las filas, o le faltaría dar con algunas. */
function needsAllRows({ shape }: ShapeRequest): boolean {
  if (shape === undefined) return false;
  return (
    shape.groupBy !== undefined ||
    shape.measures !== undefined ||
    shape.sort !== undefined ||
    shape.limit !== undefined ||
    // Un filtro sobre una parte dejaría fuera filas que sí cumplen.
    shape.filters !== undefined ||
    // La fórmula de una forma que no agrupa sale de su fila, o de ella y las anteriores.
    (shape.calculated ?? []).some((c) => c.op === "share")
  );
}

/**
 * Las formas corren en un hilo aparte (ADR 0175): el proceso sigue atendiendo mientras tanto, quien
 * dejó de esperar (su señal) termina el hilo, y los hilos se reparten por persona. No es `async`:
 * el grupo pasa las filas a su tabla por columnas antes de devolver la promesa (`ShapeRunner.run`),
 * y lo que espera la promesa solo guarda de qué corrida salió (`run`), no las filas. Así las filas
 * se sueltan mientras las formas corren, también las que esperan su turno (ADR 0189).
 */
function shapeAll(
  request: ShapedQueryRequest,
  shapes: ReadonlyMap<string, ShapeRequest>,
  { columns, rows, ...run }: QueryRunResponse,
  context: ShapeContext,
  owner: string,
  columnSettings: readonly ColumnSettings[],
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
  );
  return results.then((shaped) => ({ run, results: shaped, columnSettings }));
}
