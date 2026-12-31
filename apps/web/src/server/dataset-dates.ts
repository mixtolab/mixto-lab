/** One optional, source-side review during creation. It never writes a declaration (ADR 0335). */
import {
  type Actor,
  AppError,
  DATASET_COLUMN_NAME_MAX_LENGTH,
  DATASET_MAX_COLUMNS,
} from "@mixto/core";
import type { FormulaCallNode } from "@mixto/core/formula";
import { datasetVersion, queryRun } from "@mixto/db";
import { dayNumber, isCalendarDate, type SourceMeasure, todayOf } from "@mixto/query";
import { and, eq, isNull } from "drizzle-orm";
import type { DateSuggestion } from "@/lib/dataset-api";
import {
  type QueryRunDeps,
  type QueryRunRequest,
  type QueryRunResponse,
  queryContextOf,
  runQuery,
  type StoredTarget,
} from "./query-run";

const REVIEW_MS = 2000;
type Result = DateSuggestion["result"];
type Columns = QueryRunResponse["columns"];

function count(value: unknown): number | null {
  const n =
    typeof value === "number" || (typeof value === "string" && value !== "") ? Number(value) : NaN;
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/** Counting weekdays rules out an off-grid point replacing a missing week inside the same span. */
export function datePattern(
  rows: unknown,
  filled: unknown,
  distinct: unknown,
  first: unknown,
  last: unknown,
  weekdays: unknown,
): Result {
  const total = count(rows);
  const dates = count(distinct);
  const present = count(filled);
  if (total === null || dates === null || present === null || dates > present || present > total)
    return "unavailable";
  if (present < total) return "missing";
  if (dates < 4) return "tooFew";
  if (!isCalendarDate(first) || !isCalendarDate(last)) return "unavailable";
  const span = dayNumber(last) - dayNumber(first);
  const days = count(weekdays);
  if (span === dates - 1 && days === Math.min(7, dates)) return "day";
  if (span === 7 * (dates - 1) && days === 1) return "week";
  return "irregular";
}

function eligible(column: Columns[number], columns: Columns): Result | null {
  if (
    !column.name ||
    column.name.length > DATASET_COLUMN_NAME_MAX_LENGTH ||
    columns.some((other) => other !== column && other.name === column.name)
  )
    return "ambiguous";
  if (column.masked) return "unavailable";
  return column.type === "datetime" ? "time" : null;
}

async function firstDraftRun(deps: QueryRunDeps, actor: Actor, datasetId: string, runId: string) {
  const [version] = await deps.db
    .select({ id: datasetVersion.id })
    .from(datasetVersion)
    .where(eq(datasetVersion.datasetId, datasetId))
    .limit(1);
  if (version) return false;
  const [first] = await deps.db
    .select({ id: queryRun.id })
    .from(queryRun)
    .where(
      and(
        eq(queryRun.datasetId, datasetId),
        eq(queryRun.userId, actor.userId),
        isNull(queryRun.datasetVersion),
        eq(queryRun.status, "succeeded"),
      ),
    )
    .orderBy(queryRun.createdAt, queryRun.id)
    .limit(1);
  return first?.id === runId;
}

async function summarize(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: QueryRunRequest,
  source: StoredTarget,
  columns: Columns,
  dates: Columns,
  signal: AbortSignal,
): Promise<DateSuggestion[]> {
  // Never profile only the period that happened to be previewed. Respect parameter validation.
  const params: Record<string, unknown> = {};
  for (const p of source.parameters) {
    if (p.type !== "date_range" || p.validation.maxDays !== null) throw new Error("Limited draft");
    params[p.name] = { kind: "fixed", from: "0001-01-01", to: "9999-12-31" };
  }
  const context = await queryContextOf(deps, actor, workspaceId);
  const measures: SourceMeasure[] = [{ agg: "count_rows", column: null }];
  const summaries: FormulaCallNode[] = [];
  for (const column of dates) {
    for (const agg of ["count", "count_distinct", "min", "max"] as const)
      measures.push({ agg, column });
    summaries.push({
      kind: "call",
      fn: "countunique",
      args: [{ kind: "call", fn: "weekday", args: [{ kind: "column", name: column.name }] }],
    });
  }
  signal.throwIfAborted();
  const result = await runQuery(deps, actor, workspaceId, {
    target: request.target,
    origin: request.origin,
    agentAnswer: request.agentAnswer,
    params,
    signal,
    limits: {
      ...request.limits,
      maxRows: 1,
      timeoutMs: Math.min(REVIEW_MS, request.limits?.timeoutMs ?? REVIEW_MS),
    },
    onReviewSource: (current, allowed) => {
      if (!allowed || JSON.stringify(current) !== JSON.stringify(source)) {
        throw new AppError("validation_failed", "The dataset changed during date review");
      }
    },
    pushdownColumns: columns,
    pushdown: {
      filters: [],
      keepOrder: false,
      select: { kind: "groups", keys: [], measures },
      formulas: {
        distinctInputs: true,
        summaries,
        calculated: [],
        variables: {},
        datetimes: {},
        ...context.workspace,
        today: todayOf(context),
      },
    },
  });
  const row = result.rows[0];
  if (
    result.truncated ||
    !row ||
    result.rows.length !== 1 ||
    row.length !== measures.length + dates.length
  ) {
    throw new Error("Incomplete date summary");
  }
  return dates.map(({ name }, i) => {
    const at = 1 + i * 4;
    return {
      column: name,
      result: datePattern(
        row[0],
        row[at],
        row[at + 1],
        row[at + 2],
        row[at + 3],
        row[measures.length + i],
      ),
    };
  });
}

export async function runWithDateReview(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: QueryRunRequest,
  skip = false,
): Promise<QueryRunResponse & { dateSuggestions?: DateSuggestion[] }> {
  const { target } = request;
  if (
    skip ||
    target.kind !== "dataset" ||
    (target.source !== "draft" && request.origin !== "agent")
  ) {
    return runQuery(deps, actor, workspaceId, request);
  }
  let source: StoredTarget | undefined;
  const preview = await runQuery(deps, actor, workspaceId, {
    ...request,
    onReviewSource: (resolved, allowed) => {
      if (allowed) source = resolved;
    },
  });
  const { columns } = preview;
  if (columns.length > DATASET_MAX_COLUMNS) return preview;
  const dates = columns.filter((c) => c.type === "date" || c.type === "datetime");
  if (!dates.length) return preview;
  const candidates = dates.filter((c) => eligible(c, columns) === null);
  const timeout = AbortSignal.timeout(REVIEW_MS);
  const signal = request.signal ? AbortSignal.any([timeout, request.signal]) : timeout;
  const review = async () => {
    if (
      target.source === "draft" &&
      !(await firstDraftRun(deps, actor, target.datasetId, preview.runId))
    )
      return preview;
    const suggestions =
      source && candidates.length
        ? await summarize(deps, actor, workspaceId, request, source, columns, candidates, signal)
        : [];
    return answer(suggestions);
  };
  function answer(suggestions: DateSuggestion[]) {
    return {
      ...preview,
      dateSuggestions: dates.map((c) => ({
        column: c.name,
        result:
          eligible(c, columns) ??
          suggestions.find((s) => s.column === c.name)?.result ??
          "unavailable",
      })),
    };
  }
  // The engine cancels the source. Even cleanup or waiting for a slot must not hold the preview.
  const expired = new Promise<undefined>((resolve) => {
    signal.addEventListener("abort", () => resolve(undefined), { once: true });
  });
  return (await Promise.race([review().catch(() => undefined), expired])) ?? answer([]);
}
