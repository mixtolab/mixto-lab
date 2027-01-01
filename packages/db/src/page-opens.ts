/**
 * The openings of the published pages (ADR 0401): noting one and forgetting the old ones. What is
 * counted from them is asked by the screen of use (`apps/web/src/server/page-usage.ts`).
 */
import { uuidv7 } from "@mixto/core";
import { sql } from "drizzle-orm";
import type { Database, DatabaseExecutor } from "./client";
import { page, pageOpen } from "./schema";

/** Reloading is not opening again: one opening per person and page in this time. */
export const PAGE_OPEN_AGAIN_MS = 60_000;

/**
 * Notes that a person opened a page, and says whether it can be opened. One that is not published, is
 * deleted or is of another workspace leaves nothing. Whoever calls has already checked the permission.
 */
export async function notePageOpen(
  db: DatabaseExecutor,
  open: { workspaceId: string; pageId: string; userId: string; readyMs: number | null },
): Promise<boolean> {
  const found = await db.execute(sql`
    with opened as (
      select p.id, p.workspace_id
      from ${page} p
      where p.id = ${open.pageId}::uuid
        and p.workspace_id = ${open.workspaceId}::uuid
        and p.deleted_at is null
        and p.published_version_id is not null
    ), noted as (
      insert into ${pageOpen} (id, workspace_id, page_id, user_id, ready_ms)
      select ${uuidv7()}::uuid, p.workspace_id, p.id, ${open.userId}::uuid, ${open.readyMs}::integer
      from opened p
      where not exists (
        select 1 from ${pageOpen} o
        where o.page_id = p.id
          and o.user_id = ${open.userId}::uuid
          and o.opened_at > now() - ${PAGE_OPEN_AGAIN_MS} * interval '1 millisecond'
      )
    )
    select 1 from opened`);
  return found.rows.length > 0;
}

/**
 * Deletes the openings from before `cutoff`. The last one of each page stays, without its person: it
 * says since when nobody opens it, and that is all it says.
 */
export async function prunePageOpens(db: Database, cutoff: Date): Promise<number> {
  const before = sql`${cutoff.toISOString()}::timestamptz`;
  const removed = await db.execute(sql`
    delete from ${pageOpen} o
    where o.opened_at < ${before}
      and exists (
        select 1 from ${pageOpen} later
        where later.page_id = o.page_id
          and (later.opened_at, later.id) > (o.opened_at, o.id)
      )`);
  await db.execute(sql`
    update ${pageOpen} set user_id = null where opened_at < ${before} and user_id is not null`);
  return removed.rowCount ?? 0;
}
