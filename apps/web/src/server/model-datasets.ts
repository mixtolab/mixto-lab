/**
 * The datasets whoever edits a model can put as a table, with the columns of their published version
 * (F5a task 5). It only offers what can be saved afterwards: with a published version, over
 * connections the person sees whole and without a filter by who asks (ADR 0225, point 1). One that
 * reads from other datasets (ADR 0275) gets in if the person sees whole the connections of all its
 * origins (ADR 0289).
 */
import type { Actor } from "@mixto/core";
import { AppError, assertCan, can, datasetDefinitionDocument, isAppError } from "@mixto/core";
import { type DataModel, dataModelDatasetIds } from "@mixto/core/data-model";
import { connection, dataset, datasetVersion, findActor } from "@mixto/db";
import { parseTemplate } from "@mixto/query";
import { and, asc, eq, isNull, or, sql } from "drizzle-orm";
import type { ModelDataset } from "@/lib/model-editor/types";
import { hasFullConnectionAccess } from "./data-access";
import { connectionsOf, type DataModelDeps } from "./data-models";
import { type DatasetDeps, getDataset, publishedDefinition } from "./datasets";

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
      versionId: datasetVersion.id,
      query: datasetVersion.queryText,
      definition: datasetVersion.definition,
    })
    .from(dataset)
    .leftJoin(connection, eq(connection.id, dataset.connectionId))
    .innerJoin(datasetVersion, eq(datasetVersion.id, dataset.publishedVersionId))
    .where(
      and(
        eq(dataset.workspaceId, workspaceId),
        or(isNull(dataset.connectionId), isNull(connection.deletingAt)),
      ),
    )
    .orderBy(asc(sql`lower(${dataset.name})`), asc(dataset.id));

  const fullAccess = new Map<string, Promise<boolean>>();
  const sees = (connectionId: string) => {
    const known =
      fullAccess.get(connectionId) ??
      hasFullConnectionAccess(deps.db, current, { workspaceId, connectionId });
    fullAccess.set(connectionId, known);
    return known;
  };
  const found: ModelDataset[] = [];
  for (const row of rows) {
    if (!can(current, "query.edit", { type: "query", workspaceId, id: row.id })) continue;
    const definition = datasetDefinitionDocument.parse(row.definition).value;
    const connections = await connectionsOf(deps.db, workspaceId, {
      ...row,
      published: { versionId: row.versionId, query: row.query, definition },
    });
    if (connections === null || connections.length === 0) continue;
    let full = true;
    for (const connectionId of connections) full &&= await sees(connectionId);
    if (!full) continue;
    const dialect = deps.dialectOf(row.connectorId);
    if (dialect === null) continue;
    const template = parseTemplate(row.query, dialect);
    if (template.contextVariables.some((name) => name.startsWith("user."))) continue;
    const { columns, parameters } = definition;
    found.push({ id: row.id, name: row.name, columns, parameters });
  }
  return found;
}

/**
 * The tables of a published model with what they publish, for whoever uses it (ADR 0393). One that is
 * no longer there, or that they cannot use, is left out.
 */
export async function datasetsOfModel(
  deps: Pick<DatasetDeps, "db" | "registry">,
  actor: Actor,
  workspaceId: string,
  model: DataModel,
): Promise<ModelDataset[]> {
  const usable = dataModelDatasetIds(model).filter((id) =>
    can(actor, "query.use", { type: "query", workspaceId, id }),
  );
  const found = await Promise.all(
    usable.map(async (id) => {
      const target = { workspaceId, datasetId: id };
      try {
        const [{ name }, { columns, parameters }] = await Promise.all([
          getDataset(deps, actor, target),
          publishedDefinition(deps, actor, target),
        ]);
        return [{ id, name, columns, parameters }];
      } catch (error) {
        if (isAppError(error) && error.code === "not_found") return [];
        throw error;
      }
    }),
  );
  return found.flat();
}
