/**
 * Lo que la credencial puede hacer, según el servidor (`connectionStatus` con sus permisos). No se
 * prueba escribiendo: se lee la lista que el servidor usa para decidir.
 */
import type { WriteAccess } from "@mixto/connectors";
import type { Document } from "mongodb";

/** Las acciones que no tocan los datos de nadie más. Otra es de escritura o desconocida. */
const READ_ACTIONS = new Set([
  "changeOwnCustomData",
  "changeOwnPassword",
  "changeStream",
  "checkFreeMonitoringStatus",
  "collStats",
  "connPoolStats",
  "dbHash",
  "dbStats",
  "find",
  "getClusterParameter",
  "getCmdLineOpts",
  "getDefaultRWConcern",
  "getLog",
  "getParameter",
  "getShardMap",
  "getShardVersion",
  "hostInfo",
  "indexStats",
  "inprog",
  "killCursors",
  "listCachedAndActiveUsers",
  "listClusterCatalog",
  "listCollections",
  "listDatabases",
  "listIndexes",
  "listSampledQueries",
  "listSearchIndexes",
  "listSessions",
  "listShards",
  "netstat",
  "planCacheIndexFilter",
  "planCacheRead",
  "queryStatsRead",
  "queryStatsReadTransformed",
  "replSetGetConfig",
  "replSetGetStatus",
  "serverStatus",
  "shardingState",
  "top",
  "useUUID",
  "validate",
  "viewRole",
  "viewUser",
]);

/** Las que cambian los datos o quién puede cambiarlos. */
const WRITE_ACTIONS = new Set([
  "anyAction",
  "applyOps",
  "bypassDocumentValidation",
  "bypassWriteBlockingMode",
  "cleanupStructuredEncryptionData",
  "collMod",
  "compactStructuredEncryptionData",
  "convertToCapped",
  "createCollection",
  "createIndex",
  "createRole",
  "createSearchIndexes",
  "createUser",
  "dropCollection",
  "dropDatabase",
  "dropIndex",
  "dropRole",
  "dropSearchIndex",
  "dropUser",
  "enableSharding",
  "grantRole",
  "insert",
  "internal",
  "moveChunk",
  "refineCollectionShardKey",
  "remove",
  "renameCollectionSameDB",
  "reshardCollection",
  "restore",
  "revokeRole",
  "shardedDataDistribution",
  "shutdown",
  "update",
  "updateSearchIndex",
]);

export interface Privilege {
  readonly resource: Document;
  readonly actions: readonly string[];
}

/** Los permisos de la respuesta, o `null` si el servidor no los dijo. */
export function privilegesOf(status: Document): Privilege[] | null {
  const info: unknown = status.authInfo;
  if (info === null || typeof info !== "object") return null;
  const listed: unknown = Reflect.get(info, "authenticatedUserPrivileges");
  if (!Array.isArray(listed)) return null;
  const privileges: Privilege[] = [];
  for (const one of listed) {
    if (one === null || typeof one !== "object" || !Array.isArray(one.actions)) return null;
    const { resource } = one;
    privileges.push({
      resource: resource !== null && typeof resource === "object" ? resource : {},
      actions: one.actions.map(String),
    });
  }
  return privileges;
}

function covers(resource: Document, database: string): boolean {
  if (resource.anyResource === true) return true;
  if (typeof resource.db !== "string") return false;
  // Las colecciones internas (`system.js`) no son las de quien pregunta.
  if (typeof resource.collection === "string" && resource.collection.startsWith("system.")) {
    return false;
  }
  return resource.db === "" || resource.db === database;
}

/** Si puede leer al menos una colección de la base. */
export function canRead(privileges: readonly Privilege[], database: string): boolean {
  return privileges.some(
    ({ resource, actions }) =>
      covers(resource, database) && (actions.includes("find") || actions.includes("anyAction")),
  );
}

/**
 * Si puede escribir en algún lugar del servidor. Se miran todos los permisos; una acción que este
 * conector no conoce (de una versión nueva) deja la respuesta en «no se sabe».
 */
export function writeAccessOf(privileges: readonly Privilege[]): WriteAccess {
  const actions = new Set(privileges.flatMap((privilege) => [...privilege.actions]));
  let unknown = false;
  for (const action of actions) {
    if (WRITE_ACTIONS.has(action)) return "detected";
    if (!READ_ACTIONS.has(action)) unknown = true;
  }
  return unknown ? "unknown" : "not_detected";
}
