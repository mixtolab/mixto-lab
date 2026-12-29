/**
 * What the workspace home knows: which first steps are done, who works on each page and what was
 * done lately.
 *
 * Each step is a single `exists` query, without bringing rows. Only what the person can
 * see is counted: whoever does not have the permission of the step receives `null` (it is not
 * known), just as the connection and dataset lists give them "no permission".
 */
import { type Actor, can } from "@mixto/core";
import {
  auditLog,
  connection,
  type DatabaseExecutor,
  dataset,
  datasetCopy,
  datasetSaved,
  page,
  pageVersion,
  queryRun,
  user,
} from "@mixto/db";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";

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

export interface HomeCounts {
  /** How many connections there are, or `null` if the person cannot see them. */
  connections: number | null;
  /** How many datasets there are, or `null` if the person cannot see them. */
  datasets: number | null;
}

/** The figures at the top of the home page, with the same permission rules as the steps. */
export async function getHomeCounts(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
): Promise<HomeCounts> {
  const canSeeConnections = can(actor, "connection.manage", { type: "connection", workspaceId });
  const canSeeDatasets = can(actor, "query.edit", { type: "query", workspaceId });
  const [connections, datasets] = await Promise.all([
    canSeeConnections
      ? db.$count(
          connection,
          and(eq(connection.workspaceId, workspaceId), isNull(connection.deletingAt)),
        )
      : null,
    canSeeDatasets ? db.$count(dataset, eq(dataset.workspaceId, workspaceId)) : null,
  ]);
  return { connections, datasets };
}

/** What a row of the home says about a page, besides what the list of pages knows. */
export interface HomePageDetail {
  updatedAt: Date;
  /** Who saved its versions, the most recent first. */
  people: readonly string[];
}

/**
 * When each page changed and who works on it. Only for whoever edits pages, like the author of a
 * version (`listPageVersions`): the others receive nothing.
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
  const mine = and(
    eq(page.workspaceId, workspaceId),
    inArray(page.id, [...pageIds]),
    isNull(page.deletedAt),
  );
  const [pages, authors] = await Promise.all([
    db.select({ id: page.id, updatedAt: page.updatedAt }).from(page).where(mine),
    db
      .select({ pageId: pageVersion.pageId, name: user.name })
      .from(pageVersion)
      .innerJoin(page, eq(page.id, pageVersion.pageId))
      .innerJoin(user, eq(user.id, pageVersion.authorId))
      .where(mine)
      .groupBy(pageVersion.pageId, user.id, user.name)
      .orderBy(desc(sql`max(${pageVersion.createdAt})`), user.id),
  ]);
  return new Map(
    pages.map(({ id, updatedAt }) => [
      id,
      { updatedAt, people: authors.filter((a) => a.pageId === id).map((a) => a.name) },
    ]),
  );
}

/** The cap of datasets looked at, like that of their list. */
const MAX_DATASETS = 500;

export interface HomeDataset {
  id: string;
  name: string;
  /** `null` in a dataset that reads from other saved datasets. */
  connection: { name: string; connectorId: string } | null;
  /** The rows of its saved copy; `null` if it is read live. */
  rows: number | null;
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
  if (!can(actor, "query.edit", { type: "query", workspaceId })) return [];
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
      copyRows: datasetCopy.rowCount,
      liveAt: lastRun(sql`r."status" = 'succeeded' and not r."from_cache"`),
      brokenAt: lastRun(sql`r."status" = 'failed' and r."error_code" = 'source_error'`),
      updatedAt: dataset.updatedAt,
    })
    .from(dataset)
    .leftJoin(connection, eq(connection.id, dataset.connectionId))
    .leftJoin(datasetSaved, eq(datasetSaved.datasetId, dataset.id))
    .leftJoin(datasetCopy, eq(datasetCopy.id, datasetSaved.copyId))
    .where(eq(dataset.workspaceId, workspaceId))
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
        rows: saved ? row.copyRows : null,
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

/** What the home tells, with the permission that already shows it on another screen. */
const PAGE_ACTIONS = ["page.created", "page.version_saved", "page.published"] as const;
const DATASET_ACTIONS = ["dataset.created", "dataset.published"] as const;
const CONNECTION_ACTIONS = ["connection.created"] as const;
export type HomeAction =
  | (typeof PAGE_ACTIONS)[number]
  | (typeof DATASET_ACTIONS)[number]
  | (typeof CONNECTION_ACTIONS)[number];

export interface HomeActivity {
  id: string;
  at: Date;
  action: HomeAction;
  /** `null` if the account no longer exists. */
  person: { name: string; self: boolean } | null;
  /** The name it has today: what was deleted is not told. */
  target: { id: string; name: string };
}

/** How many rows are read to fill the list once repeated ones become a single one. */
const ACTIVITY_READ = 60;

/**
 * The last things done with the pages, the datasets and the connections. Each kind asks for its own
 * permission, and neither the values of a change nor the address it came from leave here: those are
 * in the audit log, with `audit.view`. What one person does in a row to the same thing is told once, with the last.
 */
export async function getHomeActivity(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
  limit: number,
): Promise<HomeActivity[]> {
  const kinds = [
    can(actor, "page.edit", { type: "page", workspaceId })
      ? and(eq(auditLog.entityType, "page"), inArray(auditLog.action, [...PAGE_ACTIONS]))
      : undefined,
    can(actor, "query.edit", { type: "query", workspaceId })
      ? and(eq(auditLog.entityType, "dataset"), inArray(auditLog.action, [...DATASET_ACTIONS]))
      : undefined,
    can(actor, "connection.manage", { type: "connection", workspaceId })
      ? and(
          eq(auditLog.entityType, "connection"),
          inArray(auditLog.action, [...CONNECTION_ACTIONS]),
        )
      : undefined,
  ].filter((kind) => kind !== undefined);
  if (kinds.length === 0) return [];
  const name = sql<string>`coalesce(${page.name}, ${dataset.name}, ${connection.name})`;
  const rows = await db
    .select({
      id: auditLog.id,
      at: auditLog.at,
      action: auditLog.action,
      personId: auditLog.actorId,
      person: user.name,
      targetId: auditLog.entityId,
      target: name,
    })
    .from(auditLog)
    .leftJoin(user, eq(user.id, auditLog.actorId))
    .leftJoin(
      page,
      and(
        eq(auditLog.entityType, "page"),
        eq(page.workspaceId, auditLog.workspaceId),
        sql`${page.id}::text = ${auditLog.entityId}`,
        isNull(page.deletedAt),
      ),
    )
    .leftJoin(
      dataset,
      and(
        eq(auditLog.entityType, "dataset"),
        eq(dataset.workspaceId, auditLog.workspaceId),
        sql`${dataset.id}::text = ${auditLog.entityId}`,
      ),
    )
    .leftJoin(
      connection,
      and(
        eq(auditLog.entityType, "connection"),
        eq(connection.workspaceId, auditLog.workspaceId),
        sql`${connection.id}::text = ${auditLog.entityId}`,
        isNull(connection.deletingAt),
      ),
    )
    .where(and(eq(auditLog.workspaceId, workspaceId), or(...kinds), sql`${name} is not null`))
    .orderBy(desc(auditLog.at), desc(auditLog.id))
    .limit(ACTIVITY_READ);
  const told: HomeActivity[] = [];
  let last = "";
  for (const row of rows) {
    const same = `${row.targetId} ${row.personId}`;
    if (same === last || row.targetId === null) continue;
    last = same;
    told.push({
      id: row.id,
      at: row.at,
      action: row.action as HomeAction,
      person:
        row.person === null ? null : { name: row.person, self: row.personId === actor.userId },
      target: { id: row.targetId, name: row.target },
    });
    if (told.length === limit) break;
  }
  return told;
}
