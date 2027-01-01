/**
 * How much each published page is used (ADR 0401), from the openings the workspace notes. It asks for
 * `page.edit`: whoever builds the pages decides what to do with the ones nobody opens. It says how
 * many people opened a page, never who.
 */
import { type Actor, assertCan, pageIconOf } from "@mixto/core";
import { zoneClock } from "@mixto/core/zone-clock";
import { auditLog, type Database, page, pageOpen, user } from "@mixto/db";
import { sql } from "drizzle-orm";
import { dayNumber, type PageUsage, USAGE_DAYS } from "@/lib/usage/page-usage";
import { usageSinceOf } from "./workspaces";

interface Row extends Record<string, unknown> {
  id: string;
  name: string;
  slug: string;
  folder: string | null;
  icon: string | null;
  maker: string | null;
  last: string | null;
  opens: number;
  previous: number;
  people: number;
  ready: number | null;
  published: string | null;
}

export async function pageUsage(
  db: Database,
  actor: Actor,
  space: { id: string; timezone: string },
  now: Date,
): Promise<PageUsage> {
  assertCan(actor, "page.edit", { type: "page", workspaceId: space.id });
  const since = await usageSinceOf(db, space.id);
  const clock = zoneClock(space.timezone);
  const day = (at: Date) => dayNumber(clock.dateAt(at.getTime()));
  const today = day(now);
  // Whole days, and before them a stretch just as long to compare with.
  const from = new Date(clock.startOfDay(today - USAGE_DAYS));
  const before = new Date(2 * from.getTime() - now.getTime());
  const at = (date: Date) => sql`${date.toISOString()}::timestamptz`;
  const { rows } = await db.execute<Row>(sql`
    select p.id, p.name, p.slug, p.folder, p.icon, u.name as maker,
      last.opened_at as last, used.opens, earlier.opens as previous, used.people, used.ready,
      case when last.opened_at is null then (
        select min(a.at) from ${auditLog} a
        where a.workspace_id = p.workspace_id and a.at > ${at(since)}
          and a.action = 'page.published' and a.entity_id = p.id::text
          and a.before is null
      ) end as published
    from ${page} p
    left join ${user} u on u.id = p.created_by
    left join lateral (
      select o.opened_at from ${pageOpen} o where o.page_id = p.id
      order by o.opened_at desc limit 1
    ) last on true
    cross join lateral (
      select count(*)::int as opens, count(distinct o.user_id)::int as people,
        percentile_cont(0.5) within group (order by o.ready_ms) as ready
      from ${pageOpen} o where o.page_id = p.id and o.opened_at >= ${at(from)}
    ) used
    cross join lateral (
      -- On its own: counting only reads the index, and there is no need to sort these.
      select count(*)::int as opens
      from ${pageOpen} o
      where o.page_id = p.id and o.opened_at >= ${at(before)} and o.opened_at < ${at(from)}
    ) earlier
    where p.workspace_id = ${space.id} and p.deleted_at is null
      and p.published_version_id is not null
    order by used.opens desc, lower(p.name), p.id`);
  const iso = (value: string | null) => (value === null ? null : new Date(value).toISOString());
  return {
    since: since.toISOString(),
    sinceDays: today - day(since),
    previousOpens: since <= before ? rows.reduce((sum, row) => sum + row.previous, 0) : null,
    pages: rows.map((row) => ({
      id: row.id,
      name: row.name,
      slug: row.slug,
      folder: row.folder,
      icon: pageIconOf(row.icon) ?? null,
      maker: row.maker,
      opens: row.opens,
      people: row.people,
      readyMs: row.ready === null ? null : Math.round(row.ready),
      daysAgo: row.last === null ? null : Math.max(0, today - day(new Date(row.last))),
      lastOpenedAt: iso(row.last),
      publishedAt: iso(row.published),
    })),
  };
}
