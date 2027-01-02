/**
 * What each column of a published dataset brings (ADR 0371): its range, how many different values it
 * has and which repeat the most. It is worked out once per reading and kept (`keptAnswer`): opening a
 * screen that shows it does not go to the source again.
 *
 * It comes from the shape engine (`runShapedQuery`), so it is said of the rows whoever asks can see,
 * with their access decision, their limits and their trace in the history. A column they do not
 * receive, or that arrives empty to them, is not named.
 */
import type { Actor, DatasetColumnType } from "@mixto/core";
import type { ShapedResult, ShapeRequest } from "@mixto/query";
import {
  type ColumnProfile,
  type DatasetProfile,
  datasetProfileDto,
  PROFILE_VALUES,
} from "@/lib/column-profile/profile";
import { keptAnswer } from "./kept-answers";
import type { QueryRunDeps, QueryRunRequest, QueryRunResponse } from "./query-run";
import { runShapedQuery, type ShapeOutcome } from "./query-shape";
import type { ShapeRunner } from "./shape-runner";

/** What is read: a published dataset, or a table of a connection that is not one yet. */
export type ReadTable =
  | { readonly kind: "dataset"; readonly datasetId: string }
  | { readonly kind: "loose"; readonly connectionId: string; readonly text: string };

/** What the shape engine is asked with to read it (`ShapedQueryRequest`). */
export const shapedFrom = (table: ReadTable) =>
  table.kind === "dataset"
    ? { datasetId: table.datasetId, params: {} }
    : {
        datasetId: `${table.connectionId} ${table.text}`,
        params: {},
        loose: { connectionId: table.connectionId, text: table.text },
      };

interface ProfileReading {
  /** The person asks for it: what costs, or does not fit in one reading, is read too. */
  readonly asked: boolean;
  readonly confirmRead?: QueryRunRequest["confirmRead"];
  readonly signal?: AbortSignal | undefined;
  /** `ShapedQueryRequest.limits`. */
  readonly limits?: QueryRunRequest["limits"];
  /** `ShapedQueryRequest.runner`. */
  readonly runner?: ShapeRunner | undefined;
}

export interface DatasetProfileRequest extends ProfileReading {
  readonly datasetId: string;
  /** What is kept is left, and it is worked out again. */
  readonly again?: boolean;
}

const RANGED: ReadonlySet<DatasetColumnType> = new Set([
  "integer",
  "decimal",
  "float",
  "date",
  "datetime",
  "time",
]);
const NAMED: ReadonlySet<DatasetColumnType> = new Set(["text", "boolean"]);

/** How many columns are summed up in one question: in a source, each one is another query. */
const COLUMNS_PER_SHAPE = 60;

type Columns = QueryRunResponse["columns"];

const summed = (columns: Columns) =>
  columns
    .map((column, at) => ({ ...column, at }))
    .filter(({ type, masked }) => masked !== true && (RANGED.has(type) || NAMED.has(type)));

/** A name for the count that no column has. */
export function countName(columns: readonly { readonly name: string }[]): string {
  let name = "rows";
  while (columns.some((column) => column.name === name)) name = `_${name}`;
  return name;
}

const facts = (part: number) => `facts:${part}`;
const names = (at: number) => `names:${at}`;

function shapesOf(columns: Columns): Map<string, ShapeRequest> {
  const all = summed(columns);
  const shapes = new Map<string, ShapeRequest>();
  // Without any column that can be summed up, how many rows there are is still known.
  for (let part = 0; part === 0 || part * COLUMNS_PER_SHAPE < all.length; part += 1) {
    const measures = [
      { name: "rows", agg: "count_rows" as const },
      ...all
        .slice(part * COLUMNS_PER_SHAPE, (part + 1) * COLUMNS_PER_SHAPE)
        .flatMap(({ name: field, type, at }) => [
          { name: `filled:${at}`, agg: "count" as const, field },
          { name: `distinct:${at}`, agg: "count_distinct" as const, field },
          ...(RANGED.has(type)
            ? [
                { name: `from:${at}`, agg: "min" as const, field },
                { name: `to:${at}`, agg: "max" as const, field },
              ]
            : []),
        ]),
    ];
    shapes.set(facts(part), {
      shape: { measures },
      slots: { all: measures.map((one) => one.name) },
    });
  }
  const count = countName(columns);
  for (const { name, type, at } of all) {
    if (!NAMED.has(type)) continue;
    shapes.set(names(at), {
      shape: {
        groupBy: [name],
        measures: [{ name: count, agg: "count_rows" }],
        sort: [{ field: count, direction: "desc" }],
        // One more: the rows without a value are a group, and not one of the names.
        limit: { count: PROFILE_VALUES + 1, rest: false },
      },
      slots: { all: [name, count] },
    });
  }
  return shapes;
}

const resultOf = (outcome: ShapeOutcome | undefined): ShapedResult | null =>
  outcome?.ok === true ? outcome.result : null;

function topOf(result: ShapedResult | null): ColumnProfile["top"] {
  if (result === null) return undefined;
  return result.rows
    .flatMap(([value, count]) =>
      typeof value === "string" || typeof value === "boolean"
        ? [{ value, count: Number(count) }]
        : [],
    )
    .slice(0, PROFILE_VALUES);
}

/** The answer of the shapes, column by column. `null`: the table was not summed up. */
function profileOf(
  columns: Columns,
  results: ReadonlyMap<string, ShapeOutcome>,
): { readonly rows: number; readonly columns: ColumnProfile[] } | null {
  const said = new Map<string, unknown>();
  for (const [name, outcome] of results) {
    if (!name.startsWith("facts:")) continue;
    if (!outcome.ok) {
      if (outcome.error.details.problem === "truncated_input") return null;
      throw outcome.error;
    }
    const [row = []] = outcome.result.rows;
    outcome.result.columns.forEach((column, at) => {
      said.set(column.name, row[at]);
    });
  }
  const scalar = (value: unknown) =>
    typeof value === "string" || typeof value === "number" || typeof value === "boolean"
      ? value
      : null;
  return {
    rows: Number(said.get("rows") ?? 0),
    columns: summed(columns).map(({ name, type, at }): ColumnProfile => {
      const [from, to] = [scalar(said.get(`from:${at}`)), scalar(said.get(`to:${at}`))];
      const top = topOf(resultOf(results.get(names(at))));
      return {
        name,
        type,
        filled: Number(said.get(`filled:${at}`) ?? 0),
        distinct: Number(said.get(`distinct:${at}`) ?? 0),
        ...(from === null || to === null ? {} : { range: { from, to } }),
        ...(top === undefined ? {} : { top }),
      };
    }),
  };
}

/** What each column of a table brings, worked out now: nothing is kept. */
export async function tableProfile(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  table: ReadTable,
  { asked, confirmRead, signal, limits, runner }: ProfileReading,
): Promise<DatasetProfile> {
  let columns: Columns = [];
  const answer = await runShapedQuery(deps, actor, workspaceId, {
    ...shapedFrom(table),
    results: (found) => {
      columns = found;
      return shapesOf(found);
    },
    variables: {},
    unasked: !asked,
    beside: !asked,
    ...(confirmRead === undefined ? {} : { confirmRead }),
    // Which names repeat the most is another query for each column: of a table that does not fit,
    // only what a single one can say.
    worthAsking: (name) => asked && name.startsWith("facts:"),
    ...(signal === undefined ? {} : { signal }),
    ...(limits === undefined ? {} : { limits }),
    ...(runner === undefined ? {} : { runner }),
  });
  const found = profileOf(columns, answer.results);
  if (found === null) return { kind: "large" };
  const { saved, ageSeconds } = answer.run;
  const now = deps.now?.() ?? new Date();
  const readAt = saved?.readAt ?? new Date(now.getTime() - (ageSeconds ?? 0) * 1000);
  return { kind: "ready", ...found, readAt: readAt.toISOString() };
}

export async function datasetProfile(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  { datasetId, again = false, ...reading }: DatasetProfileRequest,
): Promise<DatasetProfile> {
  const { asked, signal } = reading;
  const { value } = await keptAnswer(deps, actor, workspaceId, {
    datasets: [{ datasetId, params: {} }],
    question: ["profile/v1"],
    calculate: () =>
      tableProfile(deps, actor, workspaceId, { kind: "dataset", datasetId }, reading),
    read: (kept) => datasetProfileDto.safeParse(kept).data ?? null,
    // Whoever asks for a table that does not fit accepts that it is read whole.
    enough: (kept) => !again && !(asked && kept.kind === "large"),
    signal,
  });
  return value;
}
