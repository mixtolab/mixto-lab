import type { CommonValue } from "@mixto/connectors";
import type { ShapedResult, ShapeRequest } from "@mixto/query";
import { defineTool, TOOL_MAX_ROWS } from "@mixto/tools";
import { z } from "zod";
import { type AgentShapeOutcome, RANGE_TYPES, runAgentShapes } from "../../agent-data";
import {
  cellOf,
  cellOutput,
  DATA_LIMITS,
  explained,
  maskedOutput,
  paramsInput,
  pickColumns,
  readingData,
  savedCopyOf,
  savedCopyOutput,
  typeOutput,
} from "../../agent-door/data";
import { idInput } from "../../agent-door/reading";
import type { AgentToolServices } from "../../agent-door/services";
import type { QueryRunResponse } from "../../query-run";

type Column = QueryRunResponse["columns"][number];
type Measures = NonNullable<NonNullable<ShapeRequest["shape"]>["measures"]>;

/** How many columns are described per call: each one may cost a query to the source. */
const COLUMNS_MAX = 20;
/** The most repeated values of each column. With all the columns, they do not exceed one call. */
const TOP_VALUES = TOOL_MAX_ROWS / COLUMNS_MAX;

/** Those not counted by value: a document or a file. */
const OPAQUE: ReadonlySet<Column["type"]> = new Set(["json", "binary"]);

const countable = (column: Column) => column.masked !== true && !OPAQUE.has(column.type);

const RANGE_SHAPES = ["range", "float range"] as const;

/**
 * The figures of all the columns come out together, and the most frequent values, from one shape
 * per column. If one cannot be calculated, the others still arrive: the range of the `float` ones
 * goes apart because there are sources that do not summarize it.
 */
function shapesFor(columns: readonly Column[]): Map<string, ShapeRequest> {
  const counts: Measures = [{ name: "rows", agg: "count_rows" }];
  const ranges: Record<(typeof RANGE_SHAPES)[number], Measures> = { range: [], "float range": [] };
  const shapes = new Map<string, ShapeRequest>();
  const add = (name: string, measures: Measures) => {
    if (measures.length === 0) return;
    shapes.set(name, { shape: { measures }, slots: { v: measures.map((m) => m.name) } });
  };
  columns.forEach((column, at) => {
    if (!countable(column)) return;
    const field = column.name;
    counts.push(
      { name: `filled ${at}`, agg: "count", field },
      { name: `distinct ${at}`, agg: "count_distinct", field },
    );
    if (RANGE_TYPES.has(column.type)) {
      ranges[column.type === "float" ? "float range" : "range"].push(
        { name: `min ${at}`, agg: "min", field },
        { name: `max ${at}`, agg: "max", field },
      );
    }
    // The name of the count cannot be that of the column.
    const times = field === "times" ? "times_seen" : "times";
    shapes.set(`top ${at}`, {
      shape: {
        groupBy: [field],
        measures: [{ name: times, agg: "count_rows" }],
        sort: [{ field: times, direction: "desc" }],
        limit: { count: TOP_VALUES, rest: false },
      },
      slots: { v: [field, times] },
    });
  });
  add("counts", counts);
  for (const name of RANGE_SHAPES) add(name, ranges[name]);
  return shapes;
}

const whole = (value: unknown): number | null => {
  const number = typeof value === "number" || typeof value === "string" ? Number(value) : null;
  return number !== null && Number.isSafeInteger(number) ? number : null;
};

export const tool = defineTool<AgentToolServices>()({
  manifest: {
    contract: 1,
    name: "profile_dataset",
    title: { es: "Describir los datos de un dataset", en: "Profile a dataset" },
    description: `Describes the values of a published dataset over all its rows: how many rows, and for each column how many are empty, how many distinct values, the range of numbers and dates, and the most frequent values. It describes up to ${COLUMNS_MAX} columns per call. A null figure could not be computed. Use it before choosing columns, filters or a chart.`,
    effect: "read_data",
    permissions: ["query.edit"],
    limits: DATA_LIMITS,
    list: null,
  },
  input: z.strictObject({
    dataset: idInput("a dataset", "list_datasets"),
    params: paramsInput,
    columns: z
      .array(z.string().min(1).max(200))
      .min(1)
      .max(COLUMNS_MAX)
      .describe(`Only these columns. Without it, the first ${COLUMNS_MAX}.`)
      .optional(),
  }),
  output: z.strictObject({
    rows: z.int().nullable().describe("Null: fewer rows than this connection allows."),
    columns: z.array(
      z.strictObject({
        name: z.string(),
        type: typeOutput,
        masked: maskedOutput,
        empty: z.int().nullable(),
        distinct: z.int().nullable(),
        min: cellOutput,
        max: cellOutput,
        top: z.array(z.strictObject({ value: cellOutput, rows: z.int() })).nullable(),
      }),
    ),
    otherColumns: z.array(z.string()).describe("Columns that were left out of this call."),
    savedCopy: savedCopyOutput,
    rareValues: z
      .boolean()
      .describe(
        "False: this connection gives agents summary figures only, so values and figures with too few rows behind them are left out.",
      ),
  }),
  async run({ dataset, params, columns: asked }, { actor, services, signal }) {
    let all: readonly Column[] = [];
    let picked: readonly Column[] = [];
    const { results, policy, run } = await readingData(
      runAgentShapes(services.query, actor, actor.workspaceId, {
        datasetId: dataset,
        params: params ?? {},
        answer: "aggregates",
        results: (columns) => {
          all = columns;
          picked = pickColumns(columns, asked)
            .slice(0, COLUMNS_MAX)
            .map(({ column }) => column);
          return shapesFor(picked);
        },
        variables: {},
        signal,
        runner: services.runner,
      }),
    );
    const resultOf = (outcome: AgentShapeOutcome | undefined): ShapedResult | null => {
      if (outcome === undefined) return null;
      if (outcome.ok) return outcome.result;
      // What cannot be calculated over this data comes out as null, the same as the range if the
      // connection does not give it; the rest is an error.
      if (outcome.error.code === "validation_failed") return null;
      if (outcome.error.details.reason === "agent_output_extremes") return null;
      throw explained(outcome.error);
    };
    const figures = new Map<string, CommonValue>();
    for (const name of ["counts", ...RANGE_SHAPES]) {
      const result = resultOf(results.get(name));
      result?.columns.forEach((column, at) => {
        figures.set(column.name, result.rows[0]?.[at] ?? null);
      });
    }
    const figure = (name: string) => cellOf(figures.get(name));
    const total = whole(figure("rows"));
    let shown = 0;
    const columns = picked.map((column, at) => {
      const top = resultOf(results.get(`top ${at}`));
      const values = top?.rows.map(([value, times]) => ({
        value: cellOf(value),
        rows: whole(times) ?? 0,
      }));
      shown += values?.length ?? 0;
      const full = whole(figure(`filled ${at}`));
      return {
        name: column.name,
        type: column.type,
        masked: column.masked === true,
        empty: total === null || full === null ? null : total - full,
        distinct: whole(figure(`distinct ${at}`)),
        min: figure(`min ${at}`),
        max: figure(`max ${at}`),
        top: values ?? null,
      };
    });
    const names = new Set(picked.map((column) => column.name));
    return {
      output: {
        rows: total,
        columns,
        otherColumns: all.map((column) => column.name).filter((name) => !names.has(name)),
        savedCopy: savedCopyOf(run.saved),
        rareValues: policy.level === "rows",
      },
      rows: shown,
      sources: [{ kind: "dataset", id: dataset }],
    };
  },
});
