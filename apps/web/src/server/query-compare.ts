/**
 * La entrada de la comparación de período en la app (tarea 7 de F2, ADR 0162): un dataset
 * publicado, sus parámetros y las formas que se le piden, cada una con su comparación o sin ella.
 * Es lo que va a usar la ruta de datos en lote (tarea 8).
 *
 * Todos los datos salen de `runQuery` con el actor de quien pide: el resultado actual, el del otro
 * período y el calendario propio. Así cada uno pasa por la revisión del espacio, por la decisión de
 * acceso (ADR 0032) y por la llave de la caché (ADR 0041). El otro período se pide al mismo dataset,
 * con el mismo pedido y solo el rango cambiado. El calendario es el que nombra la regla guardada del
 * espacio: de la petición no llega ningún id de dataset para comparar.
 *
 * El rango se resuelve una sola vez y viaja fijo en las dos consultas: «este mes» no puede ser un
 * mes en una y el siguiente en la otra. Si entre las consultas se publicó otra versión, el dataset
 * cambió de conexión o cambió el acceso de la persona, no se compara.
 *
 * Una comparación que falla no deja sin datos actuales a su forma: lleva su error. Nunca se
 * reemplaza por otra comparación, ni sale sin su calendario.
 *
 * Aquí solo se pide y se planea. Dar forma y alinear las filas es trabajo sincrónico, y corre en el
 * hilo de formas (ADR 0175 y 0264, `shape-compare.ts`), con sus topes, su cola y su reparto por
 * persona.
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
import { SHAPED_RESULTS_MAX, type ShapeOutcome } from "./query-shape";
import type { AlignedComparison, ComparePlanSpec, CompareTask, ShapeJob } from "./shape-protocol";
import { type ShapeRunner, shapeRunner } from "./shape-runner";

export interface ComparedShapeRequest {
  readonly shape: ShapeRequest;
  /** `compare` del documento y su ruta, para los errores. Sin él, la forma no se compara. */
  readonly compare?: { readonly spec: PageCompare; readonly path: string } | undefined;
}

export interface ComparedQueryRequest {
  /** Un dataset del espacio. Corre su versión publicada. */
  datasetId: string;
  /** Los valores de sus parámetros, sin revisar. */
  params: unknown;
  results: ReadonlyMap<string, ComparedShapeRequest>;
  variables: ShapeContext["variables"];
  fields?: ShapeContext["fields"];
  /** De qué tipo es cada variable, si alguna fórmula nombra una (`variableTypesOf`, ADR 0274). */
  variableTypes?: ShapeFormulaContext["variables"] | undefined;
  /** Las reglas con nombre que la página nombra (`pageComparisonRuleNames`). */
  pageRules: ReadonlySet<string>;
  signal?: AbortSignal | undefined;
  limits?: QueryRunRequest["limits"];
  /** La página por la que se lee (ADR 0183): quien solo la ve corre sus datasets por ella. */
  page?: QueryRunRequest["page"];
  /**
   * Who reads the rows is an agent (ADR 0271): sensitive columns come empty, and a connection that
   * does not give agents rows refuses.
   */
  agent?: boolean | undefined;
  /** Los ajustes de columna del dataset que se compara, para escribir sus cifras. */
  onColumnSettings?: QueryRunRequest["onColumnSettings"];
  /** Los datos de la petición, para el registro de seguridad. */
  requestInfo?: RequestInfo | undefined;
  /** Quien corre las formas. Sin él, el grupo de hilos del proceso; las pruebas pasan uno propio. */
  runner?: ShapeRunner | undefined;
}

export interface ComparedQueryDeps extends QueryRunDeps {
  /**
   * Un permiso negado que sale como aviso de una forma, dentro de una respuesta que sí llega, no
   * pasa por `handleApi`: se anota aquí (SR-07, ADR 0122).
   */
  securityLog: Pick<SecurityLog, "registerDenied">;
}

export type RunInfo = Omit<QueryRunResponse, "columns" | "rows">;

export interface Comparison extends AlignedComparison {
  readonly against: PeriodAlignment | { readonly kind: "measure"; readonly field: string };
  /** `null` al comparar contra otra medida: no hay períodos. */
  readonly periods: {
    readonly current: DateRange;
    /** El rango que se pidió, o `null` si ninguna fecha tiene con qué compararse. */
    readonly comparison: DateRange | null;
    /** El período actual todavía no termina: la comparación es contra períodos enteros. */
    readonly inProgress: boolean;
  } | null;
  /** De dónde salieron los datos del otro período y qué edad tienen. `null` sin otra consulta. */
  readonly run: RunInfo | null;
}

export type ComparisonOutcome =
  | { readonly ok: true; readonly comparison: Comparison }
  | { readonly ok: false; readonly error: AppError };

export type ComparedOutcome =
  | {
      readonly ok: true;
      readonly result: ShapedResult;
      /** `null` si la forma no pide comparación o su variable está sin elegir. */
      readonly comparison: ComparisonOutcome | null;
    }
  | { readonly ok: false; readonly error: AppError };

export interface ComparedQueryResponse {
  run: RunInfo;
  results: ReadonlyMap<string, ComparedOutcome>;
  /** Algo de lo leído (lo actual, el otro período o un calendario) es una copia atrasada (ADR 0269). */
  late: boolean;
  /** The oldest moment any of what was read comes from (ADR 0296). */
  asOf: Date | null;
}

/** Un error de una comparación o de una forma. Lo demás (cortado por quien pide, falla interna) sube. */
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

/** Por qué se negó: la razón del primer problema, o la del error. */
function denialReason(error: AppError): string {
  const problems = error.details.problems as readonly { reason?: string }[] | undefined;
  return String(problems?.[0]?.reason ?? error.details.reason ?? "forbidden");
}

/**
 * El calendario propio de una regla para un rango, ya leído. `read` trae las filas de su dataset con
 * los permisos de quien pide, y `accessOf` dice qué le llega de él. Si no se puede leer, la razón va
 * con la ruta de la regla. A quien su acceso le esconde parte del calendario se le dice que no tiene
 * permiso: no que al calendario le faltan fechas.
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
  // El mismo instante para las dos consultas: «hoy» es uno solo.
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

  // Antes de leer nada más se mira que quien pide sea del espacio y que el dataset sea de él.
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

  // Qué compara cada forma. Las reglas se leen del espacio que se pide y solo las de la página.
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

  // Los rangos que se desplazan, resueltos una vez y fijos en el pedido.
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
      // Un pedido que no es un objeto lo rechaza `runQuery`, con su razón.
      if (given === null || ranges.has(param)) continue;
      const declaration = definition.parameters.filter((p) => p.name === param);
      const own = Object.hasOwn(given, param) ? { [param]: given[param] } : {};
      // Lo mismo que hará `runQuery`: si el valor no sirve, falla aquí igual que allá.
      const value = resolveParameters(declaration, own, calendarContext).get(param);
      const range = value?.kind === "range" ? { from: value.from, to: value.to } : null;
      ranges.set(param, range);
      if (range !== null) fixed[param] = { kind: "fixed", ...range };
    } catch (error) {
      if (isAppError(error) && error.details.reason === "invalid_parameters") throw error;
      pending.set(name, { failed: outcomeError(error) });
    }
  }

  /** Con las columnas que llegaron: de ellas salen la moneda y la unidad de cada fórmula. */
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
   * Trae las filas, planea cada comparación y se las entrega al hilo de formas. Lo que trae no sale
   * de aquí: cuando el grupo arma sus tablas, las filas se sueltan (ADR 0189).
   */
  async function launch() {
    const current = await run(request.datasetId, given === null ? request.params : fixed);

    // ── El otro período y los calendarios: una consulta por cada cosa distinta ──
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

    /** El calendario de una regla para un rango. Cada dataset de calendario se pide una sola vez. */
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

    /** Cómo se compara una forma: lo que hace falta del otro período, pedido una sola vez. */
    async function planOne(
      name: string,
      comparison: ResolvedComparison,
      path: string,
    ): Promise<CompareTask> {
      const picked = rangeParams.get(name);
      if (comparison.kind === "measure") {
        // La consulta ya trae la columna: ni se desplaza ni se consulta de nuevo.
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
            // El rango tiene que llegar a la fuente: si no, las dos consultas son la misma y la
            // variación saldría 0 % sin serlo.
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
    // La promesa va dentro de un objeto para que esta función termine, y suelte sus filas, sin
    // esperar al hilo.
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

  // ── Las dos consultas corrieron sobre lo mismo y con el mismo acceso ──
  if (usedRuns.size > 0) {
    // De cada ejecución queda escrito sobre qué versión y qué conexión corrió.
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
  // ── Lo que se negó queda en el registro: una línea por motivo y por pedido ──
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
