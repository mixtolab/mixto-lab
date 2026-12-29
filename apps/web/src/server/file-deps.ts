/**
 * What the uploaded files service (`files.ts`) and the resource load (`resource-load.ts`) need:
 * that of the connections, the file store and the materialization store, and the installation caps
 * (`UPLOAD_MAX_MB` and `MATERIALIZATION_MAX_ROWS`).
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
 * What the load of a resource needs (`resource-load.ts`, ADR 0091): that of the connections, the
 * materialization store and the installation caps. The most it reads from the source is the ceiling
 * of a file (`UPLOAD_MAX_MB`).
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
