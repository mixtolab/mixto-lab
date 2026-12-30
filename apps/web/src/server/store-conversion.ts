/**
 * The step of the materialization store to the per-connection format (ADR 0064), on the app side.
 *
 * Before, file tables belonged to the workspace: one schema and one role per workspace, and a query
 * through any file connection saw the tables of all. Now each connection has its slot. The store
 * already moves the tables of a connection before any operation on it; this queue task, every hour,
 * does what is left for each workspace that still has its previous slot:
 *
 * 1. moves the tables no operation touched (`legacy.convert`);
 * 2. looks for the datasets that are left unable to run because they name tables of another
 *    connection;
 * 3. retires the previous slot, if there is nothing with an owner left or a table with two copies
 *    undecided (`legacy.retire`), and then warns of those datasets in the installation log, only
 *    once.
 *
 * A dataset that joined tables of two connections stops running: the database does not let one read
 * those of the other. It is not deleted or changed. What explains the failure to whoever runs it is
 * the failure itself (the reason `table_not_in_connection`, with its text on the screen); this
 * warning is for whoever operates the installation, and comes from a scan of the query text
 * (`namesTable`): it may count a dataset that names something else with the same name as a table.
 * It does not go to the audit log: the F1 list of actions is closed (ADR 0043). It comes out once
 * in the normal case; ADR 0064 says when not ("What it assumes, and what happens if it fails").
 *
 * Everything can be repeated and cut: what the store already moved is not moved again, and a pass
 * that is cut leaves each table in one place or another, whole. Two instances at once do not
 * collide either: the store orders itself with its locks, and the warning comes out with the
 * retirement, which only one does.
 *
 * Updating to this version requires first stopping every instance with the earlier code (ADR 0064).
 * If one is still running and appears again in an already retired workspace (its role exists again,
 * or it wrote in the workspace schema), the store touches nothing and the task ends with an error,
 * with the workspace in the log (`materialization.legacy_reappeared`): whoever operates resolves
 * it.
 */
import type { ConnectorRegistry } from "@mixto/connectors";
import { AppError, isAppError, type Logger } from "@mixto/core";
import {
  connection,
  type Database,
  dataset,
  datasetDraft,
  datasetVersion,
  materialization,
} from "@mixto/db";
import { LEGACY_REAPPEARED, type LegacyStoreFormat } from "@mixto/platform";
import { and, eq, inArray } from "drizzle-orm";

export const STORE_CONVERSION_KIND = "materialization.convert_shared";

export interface StoreConversionDeps {
  db: Database;
  legacy: LegacyStoreFormat;
  registry: ConnectorRegistry;
  logger: Logger;
}

export interface StoreConversionResult {
  /** The workspaces with their previous slot that were looked at. */
  workspaces: number;
  /** The tables that moved to their connection in this pass. */
  moved: number;
  /** Of those, the ones that replaced one their connection already had with that name. */
  replaced: number;
  /**
   * Those that were left with two copies without being able to know which holds: neither was
   * touched.
   */
  unsettled: number;
  /** The workspaces whose previous slot was retired in this pass. */
  retired: number;
  /**
   * Those that still have in their previous slot tables with an owner, or with two copies
   * undecided.
   */
  pending: number;
  /**
   * The already retired ones where the earlier code appeared again: nothing was touched, and the
   * task ends with an error (`reappearedFailure`) until whoever operates resolves it.
   */
  reappeared: number;
  /** Those that failed for something else: the next pass tries them again. */
  failed: number;
  /**
   * The datasets that were warned about: they name tables of another connection and no longer run.
   */
  splitDatasets: number;
}

/** A dataset that names file tables of another connection of the workspace. */
export interface SplitDataset {
  datasetId: string;
  connectionId: string;
  /** Of how many connections, besides its own, it names tables. */
  otherConnections: number;
}

/**
 * What the database accepts as a name without quotes: it starts with an ASCII letter, an underscore
 * or any character outside ASCII, and goes on with those, digits or `$`. Without quotes, the
 * database lowercases only the ASCII letters: a name with an ASCII uppercase letter is only written
 * in quotes.
 */
const UNQUOTED_NAME = /^[a-z_\u{80}-\u{10FFFF}][a-z0-9_$\u{80}-\u{10FFFF}]*$/u;
/** What is still part of a name without quotes (and the quote, which would close it). */
const NAME_CHAR = String.raw`[A-Za-z0-9_$"\u{80}-\u{10FFFF}]`;

/**
 * Whether the text of a query names the table: in quotes, as is; without quotes, if the name can be
 * written that way, ignoring case and as a whole word. It may say yes in excess (a column or an
 * alias with the same name, or an uppercase letter outside ASCII, which the database does not
 * change); it does not say no to a name written as is or without quotes. What it does not recognize
 * is a name written with escapes (`U&"…"`).
 */
export function namesTable(text: string, table: string): boolean {
  if (text.includes(`"${table.replaceAll('"', '""')}"`)) return true;
  if (!UNQUOTED_NAME.test(table)) return false;
  const escaped = table.replaceAll("$", "\\$");
  return new RegExp(`(?<!${NAME_CHAR})${escaped}(?!${NAME_CHAR})`, "iu").test(text);
}

/**
 * The datasets of the workspace that run over the store and whose query (the published version or
 * some draft) names a table of another file connection. They are those the earlier format let run
 * and today's does not.
 */
export async function splitDatasetsOf(
  deps: Pick<StoreConversionDeps, "db" | "registry">,
  workspaceId: string,
): Promise<SplitDataset[]> {
  const tables = await deps.db
    .select({ connectionId: materialization.connectionId, tableName: materialization.tableName })
    .from(materialization)
    .where(eq(materialization.workspaceId, workspaceId));
  if (tables.length === 0) return [];
  // Only those that ran over the store in the earlier format, that of per-workspace tables (ADR
  // 0064): those of the `tabular` family, the only one that loaded then. A SQL connection has its
  // database and never saw these tables, and an API one (ADR 0091) arrived when each connection
  // already had its own: it never had tables in the workspace slot. It is known by the connector.
  const onStoreConnectors = new Set(
    deps.registry
      .list()
      .filter((manifest) => manifest.family === "tabular")
      .map((manifest) => manifest.id),
  );
  const datasets = await deps.db
    .select({
      id: dataset.id,
      connectionId: connection.id,
      publishedVersionId: dataset.publishedVersionId,
    })
    .from(dataset)
    // One that reads from others has no connection and never had tables in the workspace slot.
    .innerJoin(connection, eq(connection.id, dataset.connectionId))
    .where(eq(dataset.workspaceId, workspaceId));
  const connections = await connectorsOf(deps.db, workspaceId);
  const onStore = datasets.filter((row) => {
    const connectorId = connections.get(row.connectionId);
    return connectorId !== undefined && onStoreConnectors.has(connectorId);
  });
  if (onStore.length === 0) return [];
  const ids = onStore.map((row) => row.id);
  const texts = new Map<string, string[]>();
  const add = (datasetId: string, text: string) => {
    const list = texts.get(datasetId);
    if (list) list.push(text);
    else texts.set(datasetId, [text]);
  };
  const published = onStore.flatMap((row) =>
    row.publishedVersionId === null ? [] : [row.publishedVersionId],
  );
  if (published.length > 0) {
    const versions = await deps.db
      .select({ datasetId: datasetVersion.datasetId, queryText: datasetVersion.queryText })
      .from(datasetVersion)
      .where(
        and(eq(datasetVersion.workspaceId, workspaceId), inArray(datasetVersion.id, published)),
      );
    for (const version of versions) add(version.datasetId, version.queryText);
  }
  const drafts = await deps.db
    .select({ datasetId: datasetDraft.datasetId, queryText: datasetDraft.queryText })
    .from(datasetDraft)
    .where(and(eq(datasetDraft.workspaceId, workspaceId), inArray(datasetDraft.datasetId, ids)));
  for (const draft of drafts) add(draft.datasetId, draft.queryText);

  const split: SplitDataset[] = [];
  for (const row of onStore) {
    const queries = texts.get(row.id) ?? [];
    const others = new Set<string>();
    for (const table of tables) {
      if (table.connectionId === row.connectionId || others.has(table.connectionId)) continue;
      if (queries.some((text) => namesTable(text, table.tableName))) others.add(table.connectionId);
    }
    if (others.size > 0) {
      split.push({
        datasetId: row.id,
        connectionId: row.connectionId,
        otherConnections: others.size,
      });
    }
  }
  return split;
}

async function connectorsOf(db: Database, workspaceId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ id: connection.id, connectorId: connection.connectorId })
    .from(connection)
    .where(eq(connection.workspaceId, workspaceId));
  return new Map(rows.map((row) => [row.id, row.connectorId]));
}

/** One pass of the task: each workspace with its previous slot, one by one. */
export async function convertSharedStore(
  deps: StoreConversionDeps,
  options: { signal?: AbortSignal } = {},
): Promise<StoreConversionResult> {
  const result: StoreConversionResult = {
    workspaces: 0,
    moved: 0,
    replaced: 0,
    unsettled: 0,
    retired: 0,
    pending: 0,
    reappeared: 0,
    failed: 0,
    splitDatasets: 0,
  };
  const workspaces = await deps.legacy.workspaces();
  for (const workspaceId of workspaces) {
    if (options.signal?.aborted) break;
    result.workspaces += 1;
    try {
      const converted = await deps.legacy.convert(workspaceId);
      result.moved += converted.moved;
      result.replaced += converted.replaced;
      result.unsettled += converted.unsettled;
      // It is looked for before retiring: if the search fails, it is not retired, and the next pass
      // searches again. Once the slot is retired, the workspace is not looked at again.
      const split = await splitDatasetsOf(deps, workspaceId);
      const retirement = await deps.legacy.retire(workspaceId);
      if (!retirement.retired) {
        result.pending += 1;
        continue;
      }
      result.retired += 1;
      // Between two instances retiring at once, the one that removed the slot warns.
      if (!retirement.removed) continue;
      for (const each of split) {
        deps.logger.warn("materialization.dataset_split", { workspaceId, ...each });
      }
      result.splitDatasets += split.length;
    } catch (error) {
      if (isAppError(error) && error.details.reason === LEGACY_REAPPEARED) {
        // An instance with the earlier code is still running: the two copies stay as they are.
        result.reappeared += 1;
        deps.logger.error("materialization.legacy_reappeared", {
          workspaceId,
          role: error.details.role,
          tables: error.details.tables,
        });
        continue;
      }
      result.failed += 1;
      deps.logger.error("materialization.convert_shared_failed", { workspaceId, error });
    }
  }
  return result;
}

/**
 * The error the task ends with if in some workspace the earlier code appeared again: that way it is
 * left failed in the queue and in the log (`jobs.run_failed`), every time, until it is resolved.
 */
export function reappearedFailure(result: StoreConversionResult): AppError | undefined {
  if (result.reappeared === 0) return undefined;
  return new AppError(
    "conflict",
    "An instance with the previous store format is still running: stop it before this version runs",
    { details: { reason: LEGACY_REAPPEARED, workspaces: result.reappeared } },
  );
}
