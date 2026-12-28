/**
 * Lo que comparten las herramientas que leen datos (ADR 0271): sus topes, cómo viaja una fila y qué
 * se le dice al agente cuando el motor no le entrega algo. Una herramienta no importa a otra, así
 * que lo común vive aquí.
 */
import { COMMON_TYPES, type CommonValue } from "@mixto/connectors";
import { type AgentOutputLevel, type DocumentProblem, isAppError, jsonPointer } from "@mixto/core";
import { closestNames, openValue, TOOL_MAX_ROWS, type ToolLimits, toolError } from "@mixto/tools";
import { z } from "zod";
import type { SavedReading } from "../query-run";

export const DATA_LIMITS: ToolLimits = {
  // Los límites de tiempo de la instalación y de la conexión valen adentro; este es el de toda la
  // llamada, con la espera por un lugar en la conexión.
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

/** Un valor de una fila. Los números exactos llegan como texto, sin perder decimales. */
export const cellOutput = z.union([z.string(), z.number(), z.boolean(), z.null()]);

/** Un documento guardado en una columna viaja como su texto: una fila es siempre una lista plana. */
export const cellOf = (value: CommonValue | undefined): z.output<typeof cellOutput> => {
  if (value === undefined || value === null) return null;
  return typeof value === "object" ? JSON.stringify(value) : value;
};

export const typeOutput = z.enum(COMMON_TYPES);

/** De cuándo son los datos, si salieron de la copia guardada del dataset (ADR 0269). */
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

/** Lo que dice una columna vacía a propósito. */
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

/** Lo que el agente puede corregir, por el motivo con que lo rechaza un servicio. */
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

/** Los problemas de los parámetros con la ruta que usa el agente. Nunca llevan un valor. */
function parameterProblems(value: unknown): DocumentProblem<string>[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) =>
    isRecord(entry) && typeof entry.parameter === "string" && typeof entry.problem === "string"
      ? [{ path: jsonPointer(["params", entry.parameter]), reason: entry.problem, params: {} }]
      : [],
  );
}

/** El problema de una forma: qué campo y por qué. Son nombres de la petición, no datos. */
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

/** El rechazo de un servicio, dicho para que el agente sepa qué hacer. Una falla sale igual. */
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
      hint: "Check the field names and types with get_dataset. With truncated_input, narrow the dataset with its parameters.",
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

/** Espera lo que pide un servicio y explica su rechazo. */
export async function readingData<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    throw explained(error);
  }
}

/** Las columnas pedidas, en su orden; todas si no se pidió ninguna. */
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
