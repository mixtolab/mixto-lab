/**
 * Lo que un agente recibe de un dataset publicado (ADR 0271). Las herramientas que leen datos piden
 * aquí y no a `runShapedQuery`, para que ninguna tenga que acordarse de estas reglas:
 *
 * - corre como agente: el motor le entrega vacías las columnas sensibles, y rechaza lo que el nivel
 *   de la conexión no cubre;
 * - con el nivel «solo cifras resumidas», una cifra con menos filas detrás que las que eligió quien
 *   administra la conexión no se entrega (si es solo una cifra del grupo, va en nulo), y se dice
 *   cuántas;
 * - con ese nivel, nada de la misma respuesta permite despejar lo que no se entregó: un calculado
 *   que mezcla grupos se rechaza si falta alguno, y lo que no se entrega se saca antes de ordenar y
 *   de cortar, para que su lugar no diga cuánto vale;
 * - con ese nivel, el menor y el mayor siguen lo que eligió quien administra: son el valor de una
 *   fila, sin resumir.
 *
 * Lo que no evita: deducir una fila restando dos respuestas, o acotando un filtro de a poco. Quien
 * no puede aceptar eso elige el nivel «ningún dato».
 */
import {
  type Actor,
  type AgentAnswer,
  type AgentOutputPolicy,
  type AgentSummaryRule,
  AppError,
  datasetDefinitionDocument,
  isUuid,
  type PageShape,
} from "@mixto/core";
import { connection, dataset, datasetVersion } from "@mixto/db";
import type { ShapedResult, ShapeRequest } from "@mixto/query";
import { and, eq } from "drizzle-orm";
import { chainAgentPolicy } from "./dataset-chain";
import { agentPolicyOf, type QueryRunDeps, type QueryRunResponse } from "./query-run";
import {
  runShapedQuery,
  type ShapedQueryRequest,
  type ShapedQueryResponse,
  type ShapeOutcome,
} from "./query-shape";

/** Si la forma junta filas. Sin agrupar ni medir, lo que entrega son filas. */
export const isSummary = ({ shape }: ShapeRequest): boolean =>
  shape?.groupBy !== undefined || shape?.measures !== undefined;

export type AgentShapeOutcome =
  | {
      readonly ok: true;
      readonly result: ShapedResult;
      /** Cuántos grupos no se entregan porque salen de menos filas que las que pide la conexión. */
      readonly withheld: number;
      /** Cuántas cifras van en nulo porque su columna tiene muy pocos valores en el grupo. */
      readonly withheldValues: number;
      /** La fila del resto no se entrega: juntaría los grupos que faltan. */
      readonly restWithheld: boolean;
    }
  | Extract<ShapeOutcome, { ok: false }>;

export interface AgentShapesRequest
  extends Omit<ShapedQueryRequest, "agent" | "page" | "limits" | "results"> {
  /** Qué son las formas pedidas: `aggregates` solo si todas juntan filas (`isSummary`). */
  answer: AgentAnswer["kind"];
  results: ShapedQueryRequest["results"];
}

export interface AgentShapesResponse extends Omit<ShapedQueryResponse, "results"> {
  /** Lo elegido en la conexión, con que se armó la respuesta. */
  readonly policy: AgentOutputPolicy;
  readonly results: ReadonlyMap<string, AgentShapeOutcome>;
}

/** Lo que vale hoy para un dataset: lo que eligió su conexión, o el nivel de la instalación. */
export async function agentOutputOf(
  deps: Pick<QueryRunDeps, "db" | "agentOutput">,
  target: { workspaceId: string; datasetId: string },
): Promise<AgentOutputPolicy> {
  const missing = () => new AppError("not_found", "Dataset not found");
  if (!isUuid(target.datasetId)) throw missing();
  const [row] = await deps.db
    .select({
      connectionId: dataset.connectionId,
      definition: datasetVersion.definition,
      agentOutput: connection.agentOutput,
      agentMinRows: connection.agentMinRows,
      agentExtremes: connection.agentExtremes,
      deletingAt: connection.deletingAt,
    })
    .from(dataset)
    .leftJoin(connection, eq(connection.id, dataset.connectionId))
    .leftJoin(datasetVersion, eq(datasetVersion.id, dataset.publishedVersionId))
    .where(and(eq(dataset.id, target.datasetId), eq(dataset.workspaceId, target.workspaceId)));
  if (!row) throw missing();
  if (row.connectionId === null) {
    const references =
      row.definition === null
        ? []
        : datasetDefinitionDocument.parse(row.definition).value.references;
    return chainAgentPolicy(
      deps.db,
      target.workspaceId,
      references,
      deps.agentOutput ?? "structure",
    );
  }
  const { agentOutput, agentMinRows, agentExtremes } = row;
  if (row.deletingAt !== null || agentMinRows === null || agentExtremes === null) throw missing();
  return agentPolicyOf(deps, { agentOutput, agentMinRows, agentExtremes });
}

/** Pide unas formas de un dataset para entregárselas a un agente. */
export async function runAgentShapes(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  { answer, results, ...request }: AgentShapesRequest,
): Promise<AgentShapesResponse> {
  const policy = await agentOutputOf(deps, { workspaceId, datasetId: request.datasetId });
  const { level, minRows, extremes } = policy;
  // Se protege con todo nivel que no sea «filas», leído aquí. Si lo elegido cambia entre medio, el
  // motor lo vuelve a mirar contra lo que se le dice que se va a entregar: algo más estricto
  // rechaza la consulta, y algo más abierto solo entrega de menos.
  const guards = new Map<string, Guard>();
  const refusals = new Map<string, AgentShapeOutcome>();
  const guarded = (shapes: ReadonlyMap<string, ShapeRequest>) => {
    if (answer !== "aggregates") return shapes;
    for (const [name, shape] of shapes) {
      if (!isSummary(shape)) throw new AppError("internal", `The shape ${name} delivers rows`);
      if (level === "rows") continue;
      // No se calcula: hasta que falle o no dice algo de los datos.
      if (hasFormula(shape)) refusals.set(name, refused("agent_output_formula"));
      else guards.set(name, guardOf(shape, minRows));
    }
    return level === "rows"
      ? shapes
      : new Map([...guards].map(([name, guard]) => [name, guard.request]));
  };
  const response = await runShapedQuery(deps, actor, workspaceId, {
    ...request,
    // Sin proteger, lo que se entrega cuenta como filas.
    agent: {
      answer:
        level === "rows" || answer === "rows"
          ? { kind: "rows" }
          : { kind: "aggregates", minRows, extremes },
    },
    results:
      typeof results === "function" ? (columns) => guarded(results(columns)) : guarded(results),
  });
  return {
    ...response,
    policy,
    results: new Map([
      ...refusals,
      ...[...response.results].map(([name, outcome]): [string, AgentShapeOutcome] => {
        if (!outcome.ok) return [name, outcome];
        const guard = guards.get(name);
        return [
          name,
          guard === undefined
            ? {
                ok: true,
                result: outcome.result,
                withheld: 0,
                withheldValues: 0,
                restWithheld: false,
              }
            : withoutSmallGroups(guard, policy, outcome.result),
        ];
      }),
    ]),
  };
}

// ── Los grupos de pocas filas ─────────────────────────────────────────────────────────────

type Measure = NonNullable<PageShape["measures"]>[number];
type CalculatedOp = NonNullable<PageShape["calculated"]>[number]["op"];

/**
 * De qué grupos sale el calculado de una fila: solo del suyo, de los que van antes, o de todos. Con
 * algo que no sea el suyo, lo que falta en la respuesta se despeja con una resta. Una operación
 * nueva no compila hasta que alguien diga aquí de qué grupos sale.
 */
const COMPUTED_FROM: Readonly<Record<CalculatedOp, "own" | "before" | "all">> = {
  ratio: "own",
  cumulative: "before",
  share: "all",
  // No llega aquí (`hasFormula`): puede resumir un grupo elegido por una condición, y ningún conteo de
  // los de abajo dice de cuántas filas sale. Si llegara, cuenta como la que más mezcla.
  formula: "all",
};

/** Con solo cifras resumidas, una fórmula se rechaza sin calcularla (ADR 0274). */
const hasFormula = ({ shape }: ShapeRequest): boolean =>
  (shape?.calculated ?? []).some(({ op }) => op === "formula");

/** Las que entregan un valor de la columna. Un conteo no dice ningún valor. */
const SHOWS_A_VALUE: ReadonlySet<Measure["agg"]> = new Set(["sum", "avg", "min", "max"]);
const PICKS_A_VALUE: ReadonlySet<Measure["agg"]> = new Set(["min", "max"]);
/** Los tipos cuyo menor y mayor dicen un rango (`AgentExtremes`, `ranges`). */
export const RANGE_TYPES: ReadonlySet<QueryRunResponse["columns"][number]["type"]> = new Set([
  "integer",
  "decimal",
  "float",
  "date",
  "datetime",
  "time",
]);

interface Guard {
  /** La forma pedida más los conteos que dicen de cuántas filas sale cada cifra. */
  readonly request: ShapeRequest;
  readonly original: ShapeRequest;
  /** Los conteos que se agregaron: no se entregan. */
  readonly counts: ReadonlySet<string>;
}

/** Un nombre que la forma no usa. */
function freeName(taken: Set<string>): string {
  let at = taken.size;
  while (taken.has(`rows_${at}`)) at += 1;
  const name = `rows_${at}`;
  taken.add(name);
  return name;
}

function guardOf(original: ShapeRequest, minRows: number): Guard {
  const { shape = {} } = original;
  const measures = shape.measures ?? [];
  const taken = new Set([
    ...(shape.groupBy ?? []),
    ...measures.map((measure) => measure.name),
    ...(shape.calculated ?? []).map((calculated) => calculated.name),
  ]);
  const byField = new Map<string, string[]>();
  for (const measure of measures) {
    if (measure.agg === "count_rows" || !SHOWS_A_VALUE.has(measure.agg)) continue;
    byField.set(measure.field, [...(byField.get(measure.field) ?? []), measure.name]);
  }
  const rowCount = freeName(taken);
  const extra: Measure[] = [{ name: rowCount, agg: "count_rows" }];
  const valueRows: [measure: string, count: string][] = [];
  // Un grupo de muchas filas con un solo valor en la columna entregaría ese valor.
  for (const [field, names] of byField) {
    const name = freeName(taken);
    extra.push({ name, agg: "count", field });
    for (const measure of names) valueRows.push([measure, name]);
  }
  return {
    original,
    counts: new Set(extra.map((measure) => measure.name)),
    request: {
      ...original,
      shape: { ...shape, measures: [...measures, ...extra] },
      keep: [...(original.keep ?? []), ...extra.map((measure) => measure.name)],
      // Antes de ordenar y de cortar: el lugar que ocuparía lo que falta también es un dato.
      minimum: {
        rows: minRows,
        groupRows: rowCount,
        // Con `fromEntries`, un nombre como `__proto__` es una medida más.
        valueRows: Object.fromEntries(valueRows),
        // Un calculado mezcla cifras: con una que no se puede dar, tampoco se da el grupo.
        whole: (shape.calculated ?? []).length > 0,
      },
    },
  };
}

const refused = (reason: string): AgentShapeOutcome => ({
  ok: false,
  error: new AppError("forbidden", "This connection gives agents summary figures only", {
    details: { reason },
  }),
});

function withoutSmallGroups(
  guard: Guard,
  { extremes }: AgentSummaryRule,
  result: ShapedResult,
): AgentShapeOutcome {
  const { shape = {} } = guard.original;
  const picks = new Set(
    (shape.measures ?? []).filter((m) => PICKS_A_VALUE.has(m.agg)).map((m) => m.name),
  );
  const given = (type: ShapedResult["columns"][number]["type"]) =>
    extremes === "all" || (extremes === "ranges" && RANGE_TYPES.has(type));
  if (result.columns.some(({ name, type }) => picks.has(name) && !given(type))) {
    return refused("agent_output_extremes");
  }
  const { withheld, ...delivered } = result;
  // Toda forma protegida lleva su mínimo. Sin la cuenta de lo que faltó, no se sabe si es segura.
  if (withheld === undefined) throw new AppError("internal", "The shape came back without minimum");
  // Con un grupo de menos, un calculado que mezcla grupos deja despejar justo ese.
  if (
    withheld.groups > 0 &&
    (shape.calculated ?? []).some(({ op }) => COMPUTED_FROM[op] !== "own")
  ) {
    return refused("agent_output_small_groups");
  }
  const shown = result.columns.flatMap(({ name }, position) =>
    guard.counts.has(name) ? [] : [position],
  );
  // Una forma sin medidas trae la fila del resto solo por el conteo de aquí.
  const hasRest = shape.measures !== undefined;
  const rows = result.rows.filter((_, index) => hasRest || index !== result.restRow);
  return {
    ok: true,
    withheld: withheld.groups,
    withheldValues: withheld.values,
    restWithheld: hasRest && shape.limit?.rest === true && withheld.groups > 0,
    result: {
      ...delivered,
      columns: shown.flatMap((position) => result.columns[position] ?? []),
      rows: rows.map((row) => shown.map((position) => row[position] ?? null)),
      restRow: hasRest ? result.restRow : null,
    },
  };
}
