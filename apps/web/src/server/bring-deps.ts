/** What the routes and the screens that bring a table need. */
import type { BringFiles } from "@/components/bring/use-bring-file";
import type { BringDeps } from "./bring";
import { toUploadForm } from "./connector-form";
import { getConnectionDeps, getConnectorRegistry } from "./connectors";
import { getDataModelDeps } from "./data-model-api";
import { getDatasetDeps } from "./dataset-api";
import { getFileDeps } from "./file-deps";
import { getQueryRunDeps } from "./query-run-deps";

export function getBringDeps(requestId?: string): BringDeps {
  const datasets = getDatasetDeps();
  const models = getDataModelDeps();
  return {
    datasets,
    models,
    sources: { db: models.db, registry: getConnectorRegistry(), dialectOf: models.dialectOf },
    runs: getQueryRunDeps(requestId),
    logger: getConnectionDeps(requestId).logger,
  };
}

/** How a file is brought here, or `null` if no connector of the installation takes them. */
export function getBringFiles(locale: string): BringFiles | null {
  for (const manifest of getConnectorRegistry().list()) {
    const form = toUploadForm(manifest, locale);
    if (form === null) continue;
    const { maxRows, maxUploadBytes } = getFileDeps().limits;
    return { connectorId: manifest.id, ...form, maxRows, maxBytes: maxUploadBytes };
  }
  return null;
}
