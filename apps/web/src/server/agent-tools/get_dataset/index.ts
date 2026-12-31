import {
  AGENT_OUTPUT_LEVELS,
  DATASET_COLUMN_FORMATS,
  DATASET_COLUMN_ROLES,
  DATASET_COLUMN_TYPES,
  DATASET_DATE_UNITS,
} from "@mixto/core";
import { defineTool } from "@mixto/tools";
import { z } from "zod";
import { agentOutputOf } from "../../agent-data";
import { found, idInput, READ_LIMITS } from "../../agent-door/reading";
import type { AgentToolServices } from "../../agent-door/services";
import { getDataset, getVersion } from "../../datasets";

const column = z.strictObject({
  name: z.string(),
  type: z.enum(DATASET_COLUMN_TYPES),
  label: z.string().nullable(),
  role: z.enum(DATASET_COLUMN_ROLES),
  format: z.enum(DATASET_COLUMN_FORMATS).nullable(),
  decimals: z.int().nullable(),
  currency: z.string().nullable(),
  unit: z.string().nullable(),
  dateUnit: z.enum(DATASET_DATE_UNITS).optional(),
});

const parameter = z.strictObject({
  name: z.string(),
  type: z.enum(["text", "number", "boolean", "date", "date_range", "list", "choice"]),
  itemType: z.enum(["text", "number"]).nullable(),
  label: z.string().nullable(),
  /** The page has to deliver it: it is required and the dataset brings no value. */
  needsValue: z.boolean(),
  choices: z.array(z.strictObject({ value: z.string(), label: z.string().nullable() })),
});

export const tool = defineTool<AgentToolServices>()({
  manifest: {
    contract: 1,
    name: "get_dataset",
    title: { es: "Ver un dataset", en: "Read a dataset" },
    description:
      "Returns the columns and parameters of a published dataset: what a page can show and what it must pass in. It returns no rows and not the query. A dataset that is not published has no columns yet.",
    effect: "read_structure",
    permissions: ["query.edit"],
    limits: { ...READ_LIMITS, maxReplyBytes: 600_000 },
    list: null,
  },
  input: z.strictObject({ dataset: idInput("a dataset", "list_datasets") }),
  output: z.strictObject({
    id: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    published: z.boolean(),
    /** Chosen by whoever administers the connection (ADR 0271). */
    agentsReceive: z
      .enum(AGENT_OUTPUT_LEVELS)
      .describe(
        "What the tools that read data return from this dataset: its rows, only summary figures (aggregates), or no values (structure).",
      ),
    columns: z.array(column),
    parameters: z.array(parameter),
  }),
  async run({ dataset }, { actor, services }) {
    const deps = { db: services.db, registry: services.connectors };
    const target = { workspaceId: actor.workspaceId, datasetId: dataset };
    const summary = await found(getDataset(deps, actor, target), {
      reason: "unknown_dataset",
      message: "There is no dataset with that id",
      hint: "Call list_datasets and use one of its ids.",
    });
    const version = summary.published
      ? await getVersion(deps, actor, { ...target, versionId: summary.published.id })
      : null;
    return {
      output: {
        id: summary.id,
        name: summary.name,
        description: summary.description,
        published: version !== null,
        agentsReceive: (await agentOutputOf(services.query, target)).level,
        columns: version?.definition.columns ?? [],
        parameters: (version?.definition.parameters ?? []).map((p) => ({
          name: p.name,
          type: p.type,
          itemType: p.type === "list" ? p.itemType : null,
          label: p.label,
          needsValue: p.required && p.default === null,
          choices: p.type === "choice" ? p.options : [],
        })),
      },
      sources: [{ kind: "dataset", id: summary.id }],
    };
  },
});
