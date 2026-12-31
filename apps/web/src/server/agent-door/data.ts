/**
 * What the tools that read data share (ADR 0271): their caps, how a row travels and what the agent
 * is told when the engine does not deliver something to it. A tool does not import another, so what
 * is common lives here.
 */
import { COMMON_TYPES, type CommonValue } from "@mixto/connectors";
import { type AgentOutputLevel, type DocumentProblem, isAppError, jsonPointer } from "@mixto/core";
import type { SourceShapeCause } from "@mixto/query";
import { closestNames, openValue, TOOL_MAX_ROWS, type ToolLimits, toolError } from "@mixto/tools";
import { z } from "zod";
import type { SavedReading } from "../query-run";

export const DATA_LIMITS: ToolLimits = {
  // The time limits of the installation and of the connection hold inside; this one is that of the
  // whole call, with the wait for a slot in the connection.
  timeoutMs: 120_000,
  perMinute: 60,
  maxInputBytes: 20_000,
  maxReplyBytes: 200_000,
  maxItems: null,
};

export const ROW_LIMITS: ToolLimits = { ...DATA_LIMITS, maxItems: TOOL_MAX_ROWS };

export const paramsInput = openValue(
  'A JSON object with one value per parameter of the dataset, by name. get_dataset lists them. A date is "YYYY-MM-DD"; a date range is {"kind":"fixed","from":"YYYY-MM-DD","to":"YYYY-MM-DD"}; a list is an array. Leave one out to use its default.',
).optional();

/** A value of a row. Exact numbers arrive as text, without losing decimals. */
export const cellOutput = z.union([z.string(), z.number(), z.boolean(), z.null()]);

/** A document saved in a column travels as its text: a row is always a flat list. */
export const cellOf = (value: CommonValue | undefined): z.output<typeof cellOutput> => {
  if (value === undefined || value === null) return null;
  return typeof value === "object" ? JSON.stringify(value) : value;
};

export const typeOutput = z.enum(COMMON_TYPES);

/** When the data is from, if it came out of the dataset's saved copy (ADR 0269). */
export const savedCopyOutput = z
  .strictObject({
    readAt: z.string().describe("When the source was read, in UTC."),
    late: z.boolean().describe("True: older than what the dataset promises."),
  })
  .nullable()
  .describe(
    "Null: read from the source. Otherwise the figures come from a saved copy: say how old it is.",
  );

export const savedCopyOf = (saved: SavedReading | null): z.output<typeof savedCopyOutput> =>
  saved === null ? null : { readAt: saved.readAt.toISOString(), late: saved.late };

/** What an intentionally empty column says. */
export const maskedOutput = z
  .boolean()
  .describe("True: the column is sensitive, so its values arrive empty for an agent.");

const LEVEL_MESSAGES: Readonly<Record<Exclude<AgentOutputLevel, "rows">, string>> = {
  aggregates: "The connection of this dataset gives agents summary figures only, never rows",
  structure: "The connection of this dataset gives agents no data, only its structure",
};
const WHO_DECIDES = "The person who manages the connection can change what agents receive.";
const LEVEL_HINTS: typeof LEVEL_MESSAGES = {
  aggregates: `Ask for figures instead: profile_dataset, or preview_widget_data with groupBy or measures. ${WHO_DECIDES}`,
  structure: `Tell the person. Do not try other tools for this dataset's values. ${WHO_DECIDES}`,
};

/** The causes of a cut result (ADR 0226) that another order gets around. */
const ORDER_CAUSES: ReadonlySet<unknown> = new Set([
  "order_not_in_source",
  "query_order_not_kept",
] satisfies SourceShapeCause[]);
const ORDER_HINT =
  "The source cannot give this order. Ask for an order by a figure: sort by one of the widget's measures and keep its limit. Or narrow the dataset with its parameters.";

/** What the agent can correct, by the reason a service rejects it with. */
const EXPLAINED: Readonly<Record<string, { readonly message: string; readonly hint: string }>> = {
  not_published: {
    message: "That dataset is not published, so it has no data to read",
    hint: "Use a published dataset, or ask the person to publish this one.",
  },
  invalid_parameters: {
    message: "The dataset parameters are not valid",
    hint: "Fix each parameter listed in problems. get_dataset lists what each one accepts.",
  },
  agent_output_extremes: {
    message:
      "The smallest and largest value of a column are the value of one row, and this connection does not give agents the ones you asked for",
    hint: "Leave out min and max. Group by the column and count instead.",
  },
  agent_output_small_groups: {
    message:
      "Some groups come from fewer rows than this connection allows, and a share or a running total would reveal them",
    hint: "Group by something coarser, or leave out the share and the running total.",
  },
  agent_output_formula: {
    message:
      "This connection gives agents summary figures only, and a formula could single out one row",
    hint: "Leave out the formula. Ask for the sums, averages and counts it uses, and compute it from them.",
  },
  agent_output_changed: {
    message: "What this connection gives agents changed during the call",
    hint: "Call the tool again.",
  },
  saved_copy_missing: {
    message: "That dataset is read from a saved copy, and there is none that is up to date",
    hint: "Ask the person to refresh the dataset in the app.",
  },
  read_confirmation_required: {
    message: "This read is large enough that a person has to confirm it",
    hint: "Narrow it with the dataset's parameters, or ask the person to run it in the app.",
  },
  shape_too_heavy: {
    message: "That is too much data to compute at once",
    hint: "Narrow it with the dataset's parameters, or ask for fewer columns.",
  },
  unknown_connector: {
    message: "The connector of this dataset is not installed",
    hint: "Tell the person. This dataset cannot be read for now.",
  },
  not_a_query_source: {
    message: "The connection of this dataset cannot be queried",
    hint: "Tell the person. This dataset cannot be read for now.",
  },
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The parameter problems with the path the agent uses. They never carry a value. */
function parameterProblems(value: unknown): DocumentProblem<string>[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) =>
    isRecord(entry) && typeof entry.parameter === "string" && typeof entry.problem === "string"
      ? [{ path: jsonPointer(["params", entry.parameter]), reason: entry.problem, params: {} }]
      : [],
  );
}

/** The problem of a shape: which field and why. They are names of the request, not data. */
function shapeProblem(details: Readonly<Record<string, unknown>>): DocumentProblem<string> {
  const text = (key: string) => {
    const value = details[key];
    return typeof value === "string" ? { [key]: value } : {};
  };
  return {
    path: "",
    reason: typeof details.problem === "string" ? details.problem : "shape_not_applicable",
    params: { ...text("field"), ...text("variable"), ...text("cause") },
  };
}

/**
 * The rejection of a service, said so that the agent knows what to do. A failure comes out as is.
 */
export function explained(error: unknown): unknown {
  if (!isAppError(error)) return error;
  const { code, details } = error;
  if (code === "internal" || code === "config_invalid") return error;
  const reason = typeof details.reason === "string" ? details.reason : null;
  if (reason === "agent_output_restricted") {
    const level = details.level === "aggregates" ? "aggregates" : "structure";
    return toolError("forbidden", LEVEL_MESSAGES[level], { reason, hint: LEVEL_HINTS[level] });
  }
  if (reason === "shape_not_applicable") {
    return toolError(code, "That cannot be computed from this dataset", {
      reason,
      hint: ORDER_CAUSES.has(details.cause)
        ? ORDER_HINT
        : "Check the field names and types with get_dataset. With truncated_input, narrow the dataset with its parameters.",
      problems: [shapeProblem(details)],
    });
  }
  const known = reason !== null && Object.hasOwn(EXPLAINED, reason) ? EXPLAINED[reason] : undefined;
  if (known !== undefined && reason !== null) {
    const problems = parameterProblems(details.problems);
    return toolError(code, known.message, {
      reason,
      hint: known.hint,
      ...(problems.length === 0 ? {} : { problems }),
    });
  }
  if (code === "not_found") {
    return toolError("not_found", "There is no dataset with that id", {
      reason: "unknown_dataset",
      hint: "Call list_datasets and use one of its ids.",
    });
  }
  return error;
}

/** Waits for what a service asks for and explains its rejection. */
export async function readingData<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    throw explained(error);
  }
}

/** The requested columns, in their order; all if none was asked for. */
export function pickColumns<C extends { readonly name: string }>(
  columns: readonly C[],
  asked: readonly string[] | undefined,
): readonly { readonly column: C; readonly at: number }[] {
  const all = columns.map((column, at) => ({ column, at }));
  if (asked === undefined) return all;
  return [...new Set(asked)].map((name) => {
    const found = all.find(({ column }) => column.name === name);
    if (found) return found;
    throw toolError("validation_failed", "The dataset has no column with that name", {
      reason: "unknown_column",
      hint: "Use the column names that get_dataset returns. Hidden columns are never available.",
      suggestions: closestNames(
        name,
        columns.map((column) => column.name),
      ),
    });
  });
}
