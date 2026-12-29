/** Lo que necesitan las rutas de modelos de datos además del servicio. */
import type { SqlDialect } from "@mixto/connectors";
import { getConnectorRegistry } from "./connectors";
import type {
  DataModelDeps,
  DataModelDraftState,
  DataModelSummary,
  DataModelVersionSummary,
} from "./data-models";
import { getDb } from "./db";
import { getMaterializationStore } from "./platform";

/**
 * En qué dialecto se escribe la consulta de un dataset: el del conector si la corre él, y si no
 * (archivos, una API, otros datasets), el del almacén donde quedan sus filas (igual que el motor de
 * consultas).
 */
function dialectOf(connectorId: string | null): SqlDialect | null {
  // Un dataset que lee de otros se escribe en el SQL del almacén (ADR 0275).
  if (connectorId === null) return getMaterializationStore().dialect;
  const manifest = getConnectorRegistry().get(connectorId)?.manifest;
  if (!manifest) return null;
  return manifest.family === "sql" ? manifest.dialect : getMaterializationStore().dialect;
}

export const getDataModelDeps = (): DataModelDeps => ({ db: getDb(), dialectOf });

const iso = (date: Date): string => date.toISOString();

export const dataModelDtoOf = (model: DataModelSummary) => ({
  ...model,
  published: model.published ? { ...model.published, at: iso(model.published.at) } : null,
  createdAt: iso(model.createdAt),
  updatedAt: iso(model.updatedAt),
});

export const dataModelDraftDtoOf = (draft: DataModelDraftState) => ({
  ...draft,
  problems: [...draft.problems],
  updatedAt: iso(draft.updatedAt),
});

export const dataModelVersionDtoOf = <T extends DataModelVersionSummary>(version: T) => ({
  ...version,
  createdAt: iso(version.createdAt),
});
