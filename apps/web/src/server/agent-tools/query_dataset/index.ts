import { defineTool, TOOL_MAX_ROWS } from "@mixto/tools";
import { z } from "zod";
import { dateSuggestionDto } from "@/lib/dataset-api";
import {
  cellOf,
  cellOutput,
  maskedOutput,
  paramsInput,
  pickColumns,
  ROW_LIMITS,
  readingData,
  savedCopyOf,
  savedCopyOutput,
  typeOutput,
} from "../../agent-door/data";
import { idInput } from "../../agent-door/reading";
import type { AgentToolServices } from "../../agent-door/services";
import { runWithDateReview } from "../../dataset-dates";

export const tool = defineTool<AgentToolServices>()({
  manifest: {
    contract: 1,
    name: "query_dataset",
    title: { es: "Consultar un dataset", en: "Query a dataset" },
    description: `Runs a published dataset with this person's permissions and returns its first rows, up to ${TOOL_MAX_ROWS}. Each row is an array in the order of columns. Exact numbers and JSON arrive as text. The rows shown are a sample, not a ranking: never add them up to get a total. Use profile_dataset or preview_widget_data for figures over every row.`,
    effect: "read_data",
    permissions: ["query.edit"],
    limits: ROW_LIMITS,
    list: {
      field: "rows",
      holds: "rows",
      more: "Narrow it with params, or ask for fewer columns. For figures over every row, use preview_widget_data.",
    },
  },
  input: z.strictObject({
    dataset: idInput("a dataset", "list_datasets"),
    params: paramsInput,
    reviewDates: z
      .boolean()
      .optional()
      .describe(
        "Check the full dataset once for daily or weekly dates. Suggestions are unconfirmed. Ask the user before declaring a dateUnit.",
      ),
    columns: z
      .array(z.string().min(1).max(200))
      .min(1)
      .max(200)
      .describe("Only these columns, in this order. Without it, all of them.")
      .optional(),
  }),
  output: z.strictObject({
    columns: z.array(z.strictObject({ name: z.string(), type: typeOutput, masked: maskedOutput })),
    rows: z.array(z.array(cellOutput)),
    savedCopy: savedCopyOutput,
    dateSuggestions: z.array(dateSuggestionDto).optional(),
  }),
  async run({ dataset, params, columns, reviewDates }, { actor, services, signal, maxItems }) {
    const result = await readingData(
      runWithDateReview(
        services.query,
        actor,
        actor.workspaceId,
        {
          target: { kind: "dataset", datasetId: dataset, source: "published" },
          params: params ?? {},
          origin: "agent",
          agentAnswer: { kind: "rows" },
          signal,
        },
        !reviewDates,
      ),
    );
    const picked = pickColumns(result.columns, columns);
    return {
      output: {
        columns: picked.map(({ column }) => ({
          name: column.name,
          type: column.type,
          masked: column.masked === true,
        })),
        rows: result.rows
          .slice(0, maxItems ?? TOOL_MAX_ROWS)
          .map((row) => picked.map(({ at }) => cellOf(row[at]))),
        savedCopy: savedCopyOf(result.saved),
        ...(result.dateSuggestions
          ? {
              dateSuggestions: result.dateSuggestions.filter((s) =>
                picked.some(({ column }) => column.name === s.column && !column.masked),
              ),
            }
          : {}),
      },
      // A result the engine cut has more rows, and it is not known how many.
      total: result.truncated ? null : result.rows.length,
      sources: [{ kind: "dataset", id: dataset }],
    };
  },
});
