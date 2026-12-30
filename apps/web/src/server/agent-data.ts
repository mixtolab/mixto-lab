/**
 * What an agent receives from a published dataset (ADR 0271). The tools that read data ask here and
 * not `runShapedQuery`, so that none has to remember these rules:
 *
 * - it runs as an agent: the engine delivers the sensitive columns empty, and rejects what the
 *   connection's level does not cover;
 * - with the level «solo cifras resumidas», a figure with fewer rows behind it than those chosen by
 *   whoever administers the connection is not delivered (if it is only one figure of the group, it
 *   goes as null), and it is said how many;
 * - with that level, nothing in the same answer allows solving for what was not delivered: a
 *   calculated one that mixes groups is rejected if any is missing, and what is not delivered is
 *   taken out before sorting and cutting, so that its place does not say how much it is worth;
 * - with that level, the lowest and the highest follow what the administrator chose: they are the
 *   value of one row, not summarized.
 *
 * What it does not prevent: deducing a row by subtracting two answers, or by narrowing a filter
 * little by little. Whoever cannot accept that chooses the level «ningún dato».
 */
import {
  type Actor,
  type AgentAnswer,
  type AgentOutputPolicy,
  type AgentSummaryRule,
  AppError,
  datasetDefinitionDocument,
  groupField,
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

/** Whether the shape gathers rows. Without grouping or measuring, what it delivers are rows. */
export const isSummary = ({ shape }: ShapeRequest): boolean =>
  shape?.groupBy !== undefined || shape?.measures !== undefined;

export type AgentShapeOutcome =
  | {
      readonly ok: true;
      readonly result: ShapedResult;
      /**
       * How many groups are not delivered because they come from fewer rows than the connection
       * asks for.
       */
      readonly withheld: number;
      /** How many figures go as null because their column has very few values in the group. */
      readonly withheldValues: number;
      /** The rest row is not delivered: it would gather the missing groups. */
      readonly restWithheld: boolean;
    }
  | Extract<ShapeOutcome, { ok: false }>;

export interface AgentShapesRequest
  extends Omit<ShapedQueryRequest, "agent" | "limits" | "results"> {
  /** What the requested shapes are: `aggregates` only if all gather rows (`isSummary`). */
  answer: AgentAnswer["kind"];
  results: ShapedQueryRequest["results"];
}

export interface AgentShapesResponse extends Omit<ShapedQueryResponse, "results"> {
  /** What was chosen in the connection, with which the answer was built. */
  readonly policy: AgentOutputPolicy;
  readonly results: ReadonlyMap<string, AgentShapeOutcome>;
}

/** What holds today for a dataset: what its connection chose, or the installation level. */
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

/** Asks for some shapes of a dataset to deliver them to an agent. */
export async function runAgentShapes(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  { answer, results, ...request }: AgentShapesRequest,
): Promise<AgentShapesResponse> {
  const policy = await agentOutputOf(deps, { workspaceId, datasetId: request.datasetId });
  const { level, minRows, extremes } = policy;
  // It is protected with any level other than «filas», read here. If what was chosen changes in
  // between, the engine looks at it again against what it is told is going to be delivered:
  // something stricter rejects the query, and something more open only delivers less.
  const guards = new Map<string, Guard>();
  const refusals = new Map<string, AgentShapeOutcome>();
  const guarded = (shapes: ReadonlyMap<string, ShapeRequest>) => {
    if (answer !== "aggregates") return shapes;
    for (const [name, shape] of shapes) {
      if (!isSummary(shape)) throw new AppError("internal", `The shape ${name} delivers rows`);
      if (level === "rows") continue;
      // It is not calculated: whether it fails or not already says something about the data.
      if (hasFormula(shape)) refusals.set(name, refused("agent_output_formula"));
      else guards.set(name, guardOf(shape, minRows));
    }
    return level === "rows"
      ? shapes
      : new Map([...guards].map(([name, guard]) => [name, guard.request]));
  };
  const response = await runShapedQuery(deps, actor, workspaceId, {
    ...request,
    // Unprotected, what is delivered counts as rows.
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

// ── The groups of few rows ─────────────────────────────────────────────────────────────

type Measure = NonNullable<PageShape["measures"]>[number];
type CalculatedOp = NonNullable<PageShape["calculated"]>[number]["op"];

/**
 * From which groups the calculated value of a row comes: only from its own, from those before it,
 * or from all. With something that is not its own, what is missing from the answer is solved with a
 * subtraction. A new operation does not compile until someone says here from which groups it comes.
 */
const COMPUTED_FROM: Readonly<Record<CalculatedOp, "own" | "before" | "all">> = {
  ratio: "own",
  cumulative: "before",
  share: "all",
  // It does not get here (`hasFormula`): it may summarize a group chosen by a condition, and none of
  // the counts below says from how many rows it comes. If it got here, it counts as the one that mixes
  // the most.
  formula: "all",
};

/** With only summarized figures, a formula is rejected without calculating it (ADR 0274). */
const hasFormula = ({ shape }: ShapeRequest): boolean =>
  (shape?.calculated ?? []).some(({ op }) => op === "formula");

/** Those that deliver a value of the column. A count says no value. */
const SHOWS_A_VALUE: ReadonlySet<Measure["agg"]> = new Set(["sum", "avg", "min", "max"]);
const PICKS_A_VALUE: ReadonlySet<Measure["agg"]> = new Set(["min", "max"]);
/** The types whose lowest and highest say a range (`AgentExtremes`, `ranges`). */
export const RANGE_TYPES: ReadonlySet<QueryRunResponse["columns"][number]["type"]> = new Set([
  "integer",
  "decimal",
  "float",
  "date",
  "datetime",
  "time",
]);

interface Guard {
  /** The requested shape plus the counts that say from how many rows each figure comes. */
  readonly request: ShapeRequest;
  readonly original: ShapeRequest;
  /** The counts that were added: they are not delivered. */
  readonly counts: ReadonlySet<string>;
}

/** A name the shape does not use. */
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
    ...(shape.groupBy?.map(groupField) ?? []),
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
  // A group of many rows with a single value in the column would deliver that value.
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
      // Before sorting and cutting: the place what is missing would take is also a piece of data.
      minimum: {
        rows: minRows,
        groupRows: rowCount,
        // With `fromEntries`, a name like `__proto__` is one more measure.
        valueRows: Object.fromEntries(valueRows),
        // A calculated one mixes figures: with one that cannot be given, the group is not given
        // either.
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
  // Every protected shape carries its minimum. Without the count of what was missing, it is not
  // known whether it is safe.
  if (withheld === undefined) throw new AppError("internal", "The shape came back without minimum");
  // With one group fewer, a calculated one that mixes groups lets exactly that one be solved.
  if (
    withheld.groups > 0 &&
    (shape.calculated ?? []).some(({ op }) => COMPUTED_FROM[op] !== "own")
  ) {
    return refused("agent_output_small_groups");
  }
  const shown = result.columns.flatMap(({ name }, position) =>
    guard.counts.has(name) ? [] : [position],
  );
  // A shape without measures brings the rest row only through the count here.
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
