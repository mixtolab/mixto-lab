/**
 * What the workspace home knows: which first steps are done, what is left to publish and how the
 * data are.
 *
 * Each step is a single `exists` query, without bringing rows. Only what the person can
 * see is counted: whoever does not have the permission of the step receives `null` (it is not
 * known), just as the connection and dataset lists give them "no permission".
 */
import { type Actor, can } from "@mixto/core";
import {
  connection,
  type DatabaseExecutor,
  dataset,
  datasetCopy,
  datasetSaved,
  page,
  pageVersion,
  queryRun,
} from "@mixto/db";
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";

export interface HomeProgress {
  /** The workspace has at least one connection, or `null` if the person cannot see them. */
  hasConnections: boolean | null;
  /** The workspace has at least one dataset, or `null` if the person cannot see them. */
  hasDatasets: boolean | null;
  /** The workspace has at least one page, or `null` if the person cannot edit pages. */
  hasPages: boolean | null;
}

export async function getHomeProgress(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
): Promise<HomeProgress> {
  const canSeeConnections = can(actor, "connection.manage", {
    type: "connection",
    workspaceId,
  });
  const canSeeDatasets = can(actor, "query.edit", { type: "query", workspaceId });
  const canEditPages = can(actor, "page.edit", { type: "page", workspaceId });
  const [hasConnections, hasDatasets, hasPages] = await Promise.all([
    canSeeConnections ? anyConnection(db, workspaceId) : null,
    canSeeDatasets ? anyDataset(db, workspaceId) : null,
    canEditPages ? anyPage(db, workspaceId) : null,
  ]);
  return { hasConnections, hasDatasets, hasPages };
}

async function anyConnection(db: DatabaseExecutor, workspaceId: string): Promise<boolean> {
  // A connection being removed (ADR 0056) no longer exists for anyone.
  const [row] = await db
    .select({
      found: sql<boolean>`exists (select 1 from ${connection} where ${and(
        eq(connection.workspaceId, workspaceId),
        isNull(connection.deletingAt),
      )})`,
    })
    .from(sql`(select 1) as one`);
  return row?.found === true;
}

async function anyDataset(db: DatabaseExecutor, workspaceId: string): Promise<boolean> {
  const [row] = await db
    .select({
      found: sql<boolean>`exists (select 1 from ${dataset} where ${eq(dataset.workspaceId, workspaceId)})`,
    })
    .from(sql`(select 1) as one`);
  return row?.found === true;
}

async function anyPage(db: DatabaseExecutor, workspaceId: string): Promise<boolean> {
  const [row] = await db
    .select({
      found: sql<boolean>`exists (select 1 from ${page} where ${eq(page.workspaceId, workspaceId)} and ${isNull(page.deletedAt)})`,
    })
    .from(sql`(select 1) as one`);
  return row?.found === true;
}

/** The last version of a page: when it was saved and which one it is, to publish it. */
export interface HomePageDetail {
  versionId: string;
  number: number;
  savedAt: Date;
}

/**
 * The last version of each page. Only for whoever edits pages: the others receive
 * nothing.
 */
export async function getHomePageDetails(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
  pageIds: readonly string[],
): Promise<ReadonlyMap<string, HomePageDetail>> {
  if (pageIds.length === 0 || !can(actor, "page.edit", { type: "page", workspaceId })) {
    return new Map();
  }
  const rows = await db
    .selectDistinctOn([pageVersion.pageId], {
      pageId: pageVersion.pageId,
      versionId: pageVersion.id,
      number: pageVersion.number,
      savedAt: pageVersion.createdAt,
    })
    .from(pageVersion)
    .innerJoin(page, eq(page.id, pageVersion.pageId))
    .where(
      and(
        eq(page.workspaceId, workspaceId),
        inArray(page.id, [...pageIds]),
        isNull(page.deletedAt),
      ),
    )
    .orderBy(pageVersion.pageId, desc(pageVersion.number));
  return new Map(rows.map(({ pageId, ...detail }) => [pageId, detail]));
}

/** The cap of datasets looked at, like that of their list. */
const MAX_DATASETS = 500;

export interface HomeDataset {
  id: string;
  name: string;
  /** `null` in a dataset that reads from other saved datasets. */
  connection: { name: string; connectorId: string } | null;
  /** It is served from a copy, which can be refreshed from here. */
  saved: boolean;
  /** When its data were last read from the source; `null` if they never were. */
  readAt: Date | null;
  /** `failed`: the last read did not work. `late`: its copy is older than what is expected of it. */
  state: "ok" | "failed" | "late";
}

/** The date of the last run of the published version, looked up by its index. */
const lastRun = (condition: ReturnType<typeof sql>) =>
  sql<Date | null>`(
    select ${sql.raw('r."created_at"')} from ${queryRun} r
    where r."dataset_id" = ${dataset.id} and r."dataset_version" is not null and ${condition}
    order by r."created_at" desc limit 1
  )`.mapWith((value: string | Date) => new Date(value));

/**
 * How the data of the datasets are: first the ones that need someone, then the last read. The runs
 * of a draft do not count: a query being written fails many times.
 */
export async function getHomeDatasets(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
  now: Date,
): Promise<HomeDataset[]> {
  if (!can(actor, "query.use", { type: "query", workspaceId })) return [];
  const writes = can(actor, "query.edit", { type: "query", workspaceId });
  const rows = await db
    .select({
      id: dataset.id,
      name: dataset.name,
      connectionName: connection.name,
      connectorId: connection.connectorId,
      saved: datasetSaved.enabled,
      failedAt: datasetSaved.failedAt,
      expectedSeconds: datasetSaved.expectedSeconds,
      copyAt: datasetCopy.readAt,
      liveAt: lastRun(sql`r."status" = 'succeeded' and not r."from_cache"`),
      brokenAt: lastRun(sql`r."status" = 'failed' and r."error_code" = 'source_error'`),
      updatedAt: dataset.updatedAt,
    })
    .from(dataset)
    .leftJoin(connection, eq(connection.id, dataset.connectionId))
    .leftJoin(datasetSaved, eq(datasetSaved.datasetId, dataset.id))
    .leftJoin(datasetCopy, eq(datasetCopy.id, datasetSaved.copyId))
    .where(
      and(
        eq(dataset.workspaceId, workspaceId),
        writes ? undefined : isNotNull(dataset.publishedVersionId),
      ),
    )
    .orderBy(desc(dataset.updatedAt), dataset.id)
    .limit(MAX_DATASETS);
  const list = rows.map((row) => {
    const saved = row.saved === true;
    const readAt = saved ? row.copyAt : row.liveAt;
    const failed = saved
      ? row.failedAt !== null
      : row.brokenAt !== null && (readAt === null || row.brokenAt > readAt);
    const late =
      saved &&
      readAt !== null &&
      row.expectedSeconds !== null &&
      now.getTime() - readAt.getTime() > row.expectedSeconds * 1000;
    return {
      at: (readAt ?? row.updatedAt).getTime(),
      dataset: {
        id: row.id,
        name: row.name,
        connection:
          row.connectionName === null || row.connectorId === null
            ? null
            : { name: row.connectionName, connectorId: row.connectorId },
        saved,
        readAt,
        state: failed ? "failed" : late ? "late" : "ok",
      } satisfies HomeDataset,
    };
  });
  const order = { failed: 0, late: 1, ok: 2 } as const;
  return list
    .sort((a, b) => order[a.dataset.state] - order[b.dataset.state] || b.at - a.at)
    .map((one) => one.dataset);
}
