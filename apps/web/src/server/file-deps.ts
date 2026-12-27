/**
 * Lo que necesitan el servicio de archivos subidos (`files.ts`) y la carga de recursos
 * (`resource-load.ts`): lo de las conexiones, el almacén de archivos y el de materialización, y los
 * topes de la instalación (`UPLOAD_MAX_MB` y `MATERIALIZATION_MAX_ROWS`).
 */
import { getConfig } from "./config";
import { getConnectionDeps } from "./connectors";
import type { FileDeps } from "./files";
import { getFileStore, getMaterializationStore } from "./platform";
import type { ResourceDeps } from "./resource-load";

const MB = 1024 * 1024;

export function getFileDeps(requestId?: string): FileDeps {
  const config = getConfig();
  const { db, box, registry, network, logger } = getConnectionDeps(requestId);
  return {
    db,
    box,
    registry,
    network,
    logger,
    files: getFileStore(),
    store: getMaterializationStore(),
    limits: {
      maxUploadBytes: config.UPLOAD_MAX_MB * MB,
      maxRows: config.MATERIALIZATION_MAX_ROWS,
    },
  };
}

/**
 * Lo que necesita la carga de un recurso (`resource-load.ts`, ADR 0091): lo de las conexiones, el
 * almacén de materialización y los topes de la instalación. Lo más que lee de la fuente es el
 * techo de un archivo (`UPLOAD_MAX_MB`).
 */
export function getResourceDeps(requestId?: string): ResourceDeps {
  const config = getConfig();
  const { db, box, registry, network, logger } = getConnectionDeps(requestId);
  return {
    db,
    box,
    registry,
    network,
    logger,
    store: getMaterializationStore(),
    limits: { maxRows: config.MATERIALIZATION_MAX_ROWS, maxBytesRead: config.UPLOAD_MAX_MB * MB },
  };
}
