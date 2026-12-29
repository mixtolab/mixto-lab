/**
 * The prewarming rule (ADR 0116): a dataset with a mandatory parameter without a value is not
 * prewarmed. The prewarming runs with the default values (ADR 0043), and without a default value
 * every attempt fails.
 *
 * "Without a value" is decided by the engine, not by a copy of its rule: each parameter is resolved
 * with `resolveParameters` and without values from whoever asks, as the prewarming runs, and the
 * `required` problem counts. That way a null value, an empty list or whatever the engine treats
 * today as "without a value" counts the same as in a real run. The other problems of a default
 * value (one out of its range, for example) are not decided by this rule: they keep failing in the
 * run.
 *
 * The rule lives here, on the server, and three paths use it: turning on prewarming
 * (`setDatasetPrewarm`), the task that prewarms (`prewarm.ts`) and the cache sheet. The screen only
 * shows it. Today's published version is always looked at: the only thing that is prewarmed.
 */
import { datasetDefinitionDocument, isAppError, type QueryParameter } from "@mixto/core";
import { type DatabaseExecutor, dataset, datasetVersion, workspace } from "@mixto/db";
import { resolveParameters } from "@mixto/query";
import { and, eq } from "drizzle-orm";

/** Whether the engine's list of problems brings a `required`. */
function hasRequired(problems: unknown): boolean {
  return (
    Array.isArray(problems) &&
    problems.some(
      (problem: unknown) =>
        typeof problem === "object" &&
        problem !== null &&
        (problem as { problem?: unknown }).problem === "required",
    )
  );
}

/**
 * The names of the mandatory parameters that, without values from whoever asks, are left without a
 * value.
 */
export function parametersWithoutValue(
  parameters: readonly QueryParameter[],
  workspaceSettings: { timezone: string; weekStart: number },
  now: Date = new Date(),
): string[] {
  const context = { user: { email: "", groups: [] }, workspace: workspaceSettings, now };
  const names: string[] = [];
  // One by one: the engine's list of problems has a cap and this rule does not inherit it.
  for (const declaration of parameters) {
    if (!declaration.required) continue;
    try {
      resolveParameters([declaration], undefined, context);
    } catch (error) {
      if (!isAppError(error) || error.details?.reason !== "invalid_parameters") throw error;
      if (hasRequired(error.details.problems)) names.push(declaration.name);
    }
  }
  return names;
}

export interface PrewarmCheck {
  /** The published version that was looked at, or `null` if the dataset does not have one yet. */
  versionId: string | null;
  /** The mandatory parameters without a value. Empty: it can be prewarmed. */
  missing: string[];
}

/**
 * Looks at the published version of a dataset against the rule. Without a published version, nothing
 * is missing.
 */
export async function checkPrewarm(
  db: DatabaseExecutor,
  target: { workspaceId: string; datasetId: string },
  now: Date = new Date(),
): Promise<PrewarmCheck> {
  const [row] = await db
    .select({
      versionId: datasetVersion.id,
      definition: datasetVersion.definition,
      timezone: workspace.timezone,
      weekStart: workspace.weekStart,
    })
    .from(dataset)
    .innerJoin(
      datasetVersion,
      and(
        eq(datasetVersion.id, dataset.publishedVersionId),
        eq(datasetVersion.datasetId, dataset.id),
      ),
    )
    .innerJoin(workspace, eq(workspace.id, dataset.workspaceId))
    .where(and(eq(dataset.id, target.datasetId), eq(dataset.workspaceId, target.workspaceId)));
  if (!row) return { versionId: null, missing: [] };
  const { parameters } = datasetDefinitionDocument.parse(row.definition).value;
  return {
    versionId: row.versionId,
    missing: parametersWithoutValue(
      parameters,
      { timezone: row.timezone, weekStart: row.weekStart },
      now,
    ),
  };
}
