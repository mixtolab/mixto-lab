/**
 * Los datasets que quien edita un modelo puede poner como tabla, con las columnas de su versión
 * publicada (F5a tarea 5). Solo ofrece lo que después se podrá guardar: con versión publicada,
 * sobre conexiones que la persona ve enteras y sin filtro por quien pregunta (ADR 0225, punto 1).
 */
import type { Actor } from "@mixto/core";
import { AppError, assertCan, can, datasetDefinitionDocument } from "@mixto/core";
import { connection, dataset, datasetVersion, findActor } from "@mixto/db";
import { parseTemplate } from "@mixto/query";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { ModelDataset } from "@/lib/model-editor/types";
import { hasFullConnectionAccess } from "./data-access";
import type { DataModelDeps } from "./data-models";

export async function listModelDatasets(
  deps: Pick<DataModelDeps, "db" | "dialectOf">,
  actor: Actor,
  workspaceId: string,
): Promise<ModelDataset[]> {
  const current = await findActor(deps.db, {
    userId: actor.userId,
    workspaceId: actor.workspaceId,
  });
  assertCan(current, "query.edit", { type: "query", workspaceId });
  if (current === null) throw new AppError("forbidden", "Not allowed: query.edit");

  const rows = await deps.db
    .select({
      id: dataset.id,
      name: dataset.name,
      connectionId: dataset.connectionId,
      connectorId: connection.connectorId,
      query: datasetVersion.queryText,
      definition: datasetVersion.definition,
    })
    .from(dataset)
    .innerJoin(connection, eq(connection.id, dataset.connectionId))
    .innerJoin(datasetVersion, eq(datasetVersion.id, dataset.publishedVersionId))
    .where(and(eq(dataset.workspaceId, workspaceId), isNull(connection.deletingAt)))
    .orderBy(asc(sql`lower(${dataset.name})`), asc(dataset.id));

  const fullAccess = new Map<string, boolean>();
  const found: ModelDataset[] = [];
  for (const row of rows) {
    if (!can(current, "query.edit", { type: "query", workspaceId, id: row.id })) continue;
    let full = fullAccess.get(row.connectionId);
    if (full === undefined) {
      full = await hasFullConnectionAccess(deps.db, current, {
        workspaceId,
        connectionId: row.connectionId,
      });
      fullAccess.set(row.connectionId, full);
    }
    if (!full) continue;
    const dialect = deps.dialectOf(row.connectorId);
    if (dialect === null) continue;
    const template = parseTemplate(row.query, dialect);
    if (template.contextVariables.some((name) => name.startsWith("user."))) continue;
    const { columns, parameters } = datasetDefinitionDocument.parse(row.definition).value;
    found.push({ id: row.id, name: row.name, columns, parameters });
  }
  return found;
}
