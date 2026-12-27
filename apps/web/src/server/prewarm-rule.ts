/**
 * La regla del precalentado (ADR 0116): un dataset con un parámetro obligatorio sin valor no
 * se precalienta. El precalentado corre con los valores por defecto (ADR 0043), y sin valor por
 * defecto cada intento falla.
 *
 * "Sin valor" lo decide el motor, no una copia de su regla: se resuelve cada parámetro con
 * `resolveParameters` y sin valores de quien pregunta, como corre el precalentado, y cuenta el
 * problema `required`. Así un valor nulo, una lista vacía o lo que el motor trate hoy como "sin
 * valor" cuenta igual que en una corrida de verdad. Los otros problemas de un valor por defecto
 * (uno fuera de su rango, por ejemplo) no los decide esta regla: siguen fallando en la corrida.
 *
 * La regla vive aquí, en el servidor, y la usan los tres caminos: encender el precalentado
 * (`setDatasetPrewarm`), la tarea que precalienta (`prewarm.ts`) y la ficha de la caché. La
 * pantalla solo la muestra. Se mira siempre la versión publicada de hoy: lo único que se
 * precalienta.
 */
import { datasetDefinitionDocument, isAppError, type QueryParameter } from "@mixto/core";
import { type DatabaseExecutor, dataset, datasetVersion, workspace } from "@mixto/db";
import { resolveParameters } from "@mixto/query";
import { and, eq } from "drizzle-orm";

/** Si la lista de problemas del motor trae un `required`. */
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

/** Los nombres de los parámetros obligatorios que, sin valores de quien pregunta, quedan sin valor. */
export function parametersWithoutValue(
  parameters: readonly QueryParameter[],
  workspaceSettings: { timezone: string; weekStart: number },
  now: Date = new Date(),
): string[] {
  const context = { user: { email: "", groups: [] }, workspace: workspaceSettings, now };
  const names: string[] = [];
  // Uno por uno: la lista de problemas del motor tiene un tope y esta regla no lo hereda.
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
  /** La versión publicada que se miró, o `null` si el dataset todavía no tiene una. */
  versionId: string | null;
  /** Los parámetros obligatorios sin valor. Vacío: se puede precalentar. */
  missing: string[];
}

/** Mira la versión publicada de un dataset contra la regla. Sin versión publicada, no falta nada. */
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
