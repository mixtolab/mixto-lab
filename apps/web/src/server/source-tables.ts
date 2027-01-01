/**
 * The tables there are to bring (ADR 0391): what each source of the workspace has, and the query
 * that reads one of them as it is. It is for whoever can make datasets and sees the whole source,
 * the same as writing its query by hand; nothing here asks the source for anything.
 */
import { type ConnectorManifest, qualifiedName, type SqlDialect } from "@mixto/connectors";
import {
  type Actor,
  AppError,
  assertCan,
  DATASET_COLUMN_TYPES,
  type DatasetColumnType,
  isUuid,
} from "@mixto/core";
import {
  connection,
  type Database,
  dataset,
  datasetVersion,
  findActor,
  materialization,
} from "@mixto/db";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { type BringSource, type BringSources, SOURCE_TABLES_SHOWN } from "@/lib/bring/api";
import { catalogTable, catalogTables } from "./catalog";
import { fold } from "./catalog-search";
import { readsByOptions } from "./connector-form";
import { assertFullConnectionAccess, hasFullConnectionAccess } from "./data-access";
import type { DataModelDeps } from "./data-models";
import type { DatasetDeps } from "./datasets";

export type SourceTableDeps = Pick<DatasetDeps, "db" | "registry"> &
  Pick<DataModelDeps, "dialectOf">;

interface TableColumn {
  readonly name: string;
  readonly type: DatasetColumnType;
}

interface FoundTable {
  readonly path: readonly string[];
  readonly rows: number | null;
  readonly columns: readonly TableColumn[];
}

/** The query that reads a table as it is. */
export const wholeTable = (dialect: SqlDialect, path: readonly string[]): string =>
  `select * from ${qualifiedName(dialect, path)}`;

/** The same query written in another way reads the same: with other quotes, spaces or capitals. */
const plain = (query: string): string =>
  query
    .replace(/["`[\]]/gu, "")
    .replace(/\s+/gu, " ")
    .replace(/[\s;]+$/u, "")
    .trim()
    .toLowerCase();

/** What was loaded from a source that is not queried, by connection. */
async function loadedTables(
  db: Database,
  workspaceId: string,
  connectionId?: string,
): Promise<ReadonlyMap<string, readonly FoundTable[]>> {
  const rows = await db
    .select({
      connectionId: materialization.connectionId,
      name: materialization.tableName,
      rows: materialization.rowCount,
      columns: materialization.columns,
    })
    .from(materialization)
    .where(
      and(
        eq(materialization.workspaceId, workspaceId),
        // One that failed on being loaded again still has what it had.
        sql`${materialization.refreshedAt} is not null`,
        ...(connectionId === undefined ? [] : [eq(materialization.connectionId, connectionId)]),
      ),
    )
    .orderBy(asc(sql`lower(${materialization.tableName})`), asc(materialization.id));
  const found = new Map<string, FoundTable[]>();
  for (const row of rows) {
    const list = found.get(row.connectionId) ?? [];
    list.push({ path: [row.name], rows: row.rows, columns: columnsIn(row.columns) });
    found.set(row.connectionId, list);
  }
  return found;
}

const isColumnType = (type: unknown): type is DatasetColumnType =>
  typeof type === "string" && (DATASET_COLUMN_TYPES as readonly string[]).includes(type);

function columnsIn(stored: unknown): TableColumn[] {
  const { columns } = (stored ?? {}) as { columns?: unknown };
  if (!Array.isArray(columns)) return [];
  return columns.flatMap((one: { name?: unknown; type?: unknown } | null) =>
    typeof one?.name === "string" && isColumnType(one.type)
      ? [{ name: one.name, type: one.type }]
      : [],
  );
}

/** The datasets that read a table as it is, by connection and by their query. */
async function broughtTables(db: Database, workspaceId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({
      id: dataset.id,
      connectionId: dataset.connectionId,
      query: datasetVersion.queryText,
    })
    .from(dataset)
    .innerJoin(datasetVersion, eq(datasetVersion.id, dataset.publishedVersionId))
    .where(eq(dataset.workspaceId, workspaceId))
    .orderBy(asc(dataset.createdAt), asc(dataset.id));
  const found = new Map<string, string>();
  for (const { id, connectionId, query } of rows) {
    const key = `${connectionId} ${plain(query)}`;
    if (connectionId !== null && !found.has(key)) found.set(key, id);
  }
  return found;
}

const hasCatalog = (manifest: ConnectorManifest): boolean =>
  manifest.family === "sql" && manifest.capabilities.includes("catalog");

const addsOf = (manifest: ConnectorManifest): BringSource["adds"] =>
  manifest.family === "sql"
    ? null
    : manifest.resource.upload !== undefined
      ? "upload"
      : readsByOptions(manifest)
        ? "screen"
        : null;

async function editorOf(db: Database, actor: Actor, workspaceId: string): Promise<Actor> {
  const current = await findActor(db, { userId: actor.userId, workspaceId });
  assertCan(current, "query.edit", { type: "query", workspaceId });
  if (current === null) throw new AppError("forbidden", "Not allowed: query.edit");
  return current;
}

/** What each source has, or what it has of what is looked for. */
export async function listSourceTables(
  deps: SourceTableDeps,
  actor: Actor,
  { workspaceId, q = "" }: { readonly workspaceId: string; readonly q?: string | undefined },
): Promise<BringSources> {
  const { db, registry } = deps;
  const current = await editorOf(db, actor, workspaceId);
  const [connections, loaded, brought] = await Promise.all([
    db
      .select({ id: connection.id, name: connection.name, connectorId: connection.connectorId })
      .from(connection)
      .where(and(eq(connection.workspaceId, workspaceId), isNull(connection.deletingAt)))
      .orderBy(asc(sql`lower(${connection.name})`), asc(connection.id)),
    loadedTables(db, workspaceId),
    broughtTables(db, workspaceId),
  ]);
  const wanted = fold(q).trim();
  const sources = await Promise.all(
    connections.map(async ({ id, name, connectorId }): Promise<BringSource> => {
      const manifest = registry?.get(connectorId)?.manifest;
      const dialect = deps.dialectOf(connectorId);
      const empty = {
        id,
        name,
        kind: manifest?.name ?? { es: connectorId, en: connectorId },
        family: manifest?.family ?? null,
        tables: [],
        total: 0,
        adds: manifest === undefined ? null : addsOf(manifest),
      };
      if (manifest === undefined || dialect === null) return { ...empty, state: "missing" };
      const target = { workspaceId, connectionId: id };
      if (!(await hasFullConnectionAccess(db, current, target))) {
        return { ...empty, state: "partial" };
      }
      const found = await (async () => {
        if (hasCatalog(manifest))
          return catalogTables(db, target, { q, limit: SOURCE_TABLES_SHOWN });
        const all = loaded.get(id) ?? [];
        const some = all.filter(
          ({ path }) => wanted === "" || fold(`${name} ${path.join(" ")}`).includes(wanted),
        );
        return { total: some.length, tables: some.slice(0, SOURCE_TABLES_SHOWN) };
      })();
      if (found === null) return { ...empty, state: "unread" };
      return {
        ...empty,
        state: "ready",
        total: found.total,
        tables: found.tables.map(({ path, rows }) => ({
          path: [...path],
          name: path.at(-1) ?? "",
          rows,
          datasetId: brought.get(`${id} ${plain(wholeTable(dialect, path))}`) ?? null,
        })),
      };
    }),
  );
  return { sources };
}

/** A table of a source and how it is read. */
export interface SourceTableFound {
  readonly path: readonly string[];
  /** The last part of its path. */
  readonly name: string;
  readonly text: string;
  readonly columns: readonly TableColumn[];
  readonly rows: number | null;
  /** Its columns are the ones it really has: it is in the store, and not in a source. */
  readonly loaded: boolean;
  /** The table it already is here. */
  readonly datasetId: string | null;
}

/** One of them, by its path. Throws `not_found` if the source does not have it. */
export async function findSourceTable(
  deps: SourceTableDeps,
  actor: Actor,
  target: {
    readonly workspaceId: string;
    readonly connectionId: string;
    readonly path: readonly string[];
  },
): Promise<SourceTableFound> {
  const { db, registry } = deps;
  const { workspaceId, connectionId, path } = target;
  const gone = () =>
    new AppError("not_found", "The source has no such table", {
      details: { reason: "no_such_resource" },
    });
  const current = await editorOf(db, actor, workspaceId);
  if (!isUuid(connectionId)) throw gone();
  const [row] = await db
    .select({ connectorId: connection.connectorId })
    .from(connection)
    .where(
      and(
        eq(connection.id, connectionId),
        eq(connection.workspaceId, workspaceId),
        isNull(connection.deletingAt),
      ),
    );
  const manifest = row === undefined ? undefined : registry?.get(row.connectorId)?.manifest;
  const dialect = row === undefined ? null : deps.dialectOf(row.connectorId);
  if (manifest === undefined || dialect === null) throw gone();
  await assertFullConnectionAccess(db, current, { workspaceId, connectionId });
  const catalogued = hasCatalog(manifest);
  const found = catalogued
    ? await catalogTable(db, { workspaceId, connectionId }, path)
    : ((await loadedTables(db, workspaceId, connectionId))
        .get(connectionId)
        ?.find((one) => one.path.length === path.length && one.path[0] === path[0]) ?? null);
  if (found === null) throw gone();
  const text = wholeTable(dialect, found.path);
  return {
    path: found.path,
    name: found.path.at(-1) ?? "",
    text,
    columns: found.columns,
    rows: found.rows,
    loaded: !catalogued,
    datasetId: (await broughtTables(db, workspaceId)).get(`${connectionId} ${plain(text)}`) ?? null,
  };
}
