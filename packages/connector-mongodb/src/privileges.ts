/**
 * What the credential can do, according to the server (`connectionStatus` with its permissions). It
 * is not tested by writing: the list the server uses to decide is read.
 */
import type { WriteAccess } from "@mixto/connectors";
import type { Document } from "mongodb";

/** The actions that do not touch anyone else's data. Another one is a write one or unknown. */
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

/** The ones that change the data or who can change it. */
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

/** The permissions of the response, or `null` if the server did not say them. */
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
  // The internal collections (`system.js`) are not those of whoever asks.
  if (typeof resource.collection === "string" && resource.collection.startsWith("system.")) {
    return false;
  }
  return resource.db === "" || resource.db === database;
}

/** Whether it can read at least one collection of the database. */
export function canRead(privileges: readonly Privilege[], database: string): boolean {
  return privileges.some(
    ({ resource, actions }) =>
      covers(resource, database) && (actions.includes("find") || actions.includes("anyAction")),
  );
}

/**
 * Whether it can write somewhere on the server. All permissions are looked at; an action this
 * connector does not know (of a new version) leaves the answer at "not known".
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
